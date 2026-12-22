// Taps answered on the main thread while a script is prepared, the active-input cohort (the admission gate's
// specification): CDP `Input.dispatchTouchEvent` start/end pairs every 16 ms, never awaited, onto the probe's tap
// overlay, from the moment it is in the page until `until` resolves (the start page's Start enabled); the taps sent
// inside the window are counted. Tap n is touch point `id` n + 1, which the page reads back as `Touch.identifier`
// (checked on the Pixel), on a grid of 2 CSS px inside the overlay. Chromium and the Pixel only: Firefox and WebKit
// have no CDP input.
import { gateProbe, probeConfig } from "../lib/probe.mjs";
import { clearOrigin } from "../lib/cdp.mjs";
import { cdpSession, cannotRun } from "../lib/engines.mjs";
import { readGate } from "../lib/player.mjs";
import { summarize } from "../lib/measure.mjs";

export const TAP_SPACING = 2;
export const TAP_COLUMNS = 48;
export const TAP_ROWS = 24;
const CADENCE_MS = 16;
const DRAIN_MS = 10_000;
const INTERACTIVE =
  "button, input, textarea, select, a, label, summary, [role=button], [tabindex], [contenteditable]";

/**
 * Finds, on the start page `page` shows, a rectangle for the tap grid that lies inside the viewport and over no control
 * or element a control contains, checked with `elementFromPoint` at every grid point. Resolves with its geometry.
 */
export async function calibrate(page) {
  const rectangle = await page.evaluate(
    ({ spacing, columns, rows, interactive }) => {
      const width = spacing * columns;
      const height = spacing * rows;
      const free = (left, top) => {
        for (let row = 0; row < rows; row += 1)
          for (let column = 0; column < columns; column += 1) {
            const element = document.elementFromPoint(
              left + 1 + spacing * column,
              top + 1 + spacing * row,
            );
            if (element === null || element.closest(interactive) !== null) return false;
          }
        return true;
      };
      for (let top = Math.floor(innerHeight * 0.55); top + height < innerHeight - 8; top += 16)
        for (let left = 8; left + width < innerWidth - 8; left += 16)
          if (free(left, top)) return { left, top, width, height };
      return null;
    },
    { spacing: TAP_SPACING, columns: TAP_COLUMNS, rows: TAP_ROWS, interactive: INTERACTIVE },
  );
  if (rectangle === null) throw new Error("No free rectangle for the tap grid on the start page");
  return rectangle;
}

/**
 * A taps sample's numbers from its records alone, as the sample and the report both read them: `ledger` (each send's
 * ID, point and page time), `deliveries` (each decoded `touchstart`) and `window` (`fromMs`, `toMs`). A delivery off its
 * send's grid point counts as outside; the taps counted are those sent inside the window, answered by their first
 * delivery. `null` when a record is missing.
 */
export function tapCounts({ ledger, deliveries, window }) {
  if (!Array.isArray(ledger) || !Array.isArray(deliveries) || !(window?.toMs >= window?.fromMs))
    return null;
  const answered = new Map();
  let outside = 0;
  for (const tap of deliveries) {
    // A delivery whose ID no send has (read in range, so the strict reader sees no missing element).
    const sent = tap.id >= 1 && tap.id <= ledger.length ? ledger[tap.id - 1] : undefined;
    if (
      sent === undefined ||
      Math.abs(tap.x - sent.x) > TAP_SPACING / 2 ||
      Math.abs(tap.y - sent.y) > TAP_SPACING / 2
    )
      outside += 1;
    else if (!answered.has(tap.id)) answered.set(tap.id, tap);
  }
  const inWindow = ledger.filter(
    (send) => send.sentMs >= window.fromMs && send.sentMs <= window.toMs,
  );
  const delays = inWindow
    .map((send) => answered.get(send.id))
    .filter((tap) => tap !== undefined)
    .map((tap) => tap.t - tap.ts);
  const gaps = ledger.slice(1).map((send, index) => send.sentMs - ledger[index].sentMs);
  return {
    sent: inWindow.length,
    sentInAll: ledger.length,
    answered: delays.length,
    unanswered: inWindow.length - delays.length,
    outside,
    delay: summarize(delays),
    within16: delays.filter((delay) => delay <= 16).length,
    cadence: summarize(gaps),
  };
}

/**
 * The page's clock against this process's: `pageEpoch − nodeEpoch`, from one round trip, with its uncertainty (half
 * the round trip). The Pixel's clock is not the LXC's, so a send's page time needs it.
 */
async function clockOffset(page) {
  const before = Date.now();
  const pageEpoch = await page.evaluate(() => performance.timeOrigin + performance.now());
  const after = Date.now();
  return { offsetMs: pageEpoch - (before + after) / 2, uncertaintyMs: (after - before) / 2 };
}

/**
 * One taps sample: opens `url` in a fresh page with the overlay at `rectangle`, sends taps until `until(page)` resolves
 * with the window (`fromMs`, `toMs` on the page clock: from the navigation to Start enabled), and drains the
 * outstanding taps for up to 10 s. Counted are the taps sent inside the window; the row keeps the send ledger, every
 * delivery and every CDP error. `before(page)` runs after the page is open.
 */
export async function tapsSample({ opened, url, rectangle, until, before = async () => {} }) {
  if (!opened.cdp) cannotRun(`${opened.engine} has no CDP touch input`);
  const { page, close } = await opened.page({ touch: true });
  const sends = [];
  const pending = [];
  let sending = true;
  let done = null;
  try {
    const cdp = await cdpSession(opened, page);
    await page.addInitScript(gateProbe, probeConfig({ taps: rectangle }));
    await before(page, cdp);
    await page.goto(url, { waitUntil: "commit" });
    await page.waitForFunction(
      () => document.querySelector("[data-gate-taps]")?.isConnected === true,
      undefined,
      { polling: 10 },
    );
    const timeOrigin = await page.evaluate(() => performance.timeOrigin);
    const clock = await clockOffset(page);
    const capacity = TAP_COLUMNS * TAP_ROWS;
    let overflow = false;
    // Its rejection is handled from the start: the sender may be sleeping when it settles.
    done = until(page).then(
      (window) => ({ window }),
      (error) => ({ error }),
    );
    void done.finally(() => (sending = false));
    while (sending) {
      const n = sends.length;
      if (n >= capacity) {
        overflow = true;
        break;
      }
      const x = rectangle.left + 1 + TAP_SPACING * (n % TAP_COLUMNS);
      const y = rectangle.top + 1 + TAP_SPACING * Math.floor(n / TAP_COLUMNS);
      sends.push({ id: n + 1, x, y, sentMs: Date.now() + clock.offsetMs - timeOrigin });
      for (const type of ["touchStart", "touchEnd"])
        pending.push(
          cdp
            .send("Input.dispatchTouchEvent", {
              type,
              touchPoints: type === "touchStart" ? [{ x, y, id: n + 1 }] : [],
            })
            .then(
              () => null,
              (error) => ({ id: n + 1, type, error: error.message }),
            ),
        );
      await new Promise((resolve) => setTimeout(resolve, CADENCE_MS));
    }
    const settled = await done;
    if (settled.error !== undefined) throw settled.error;
    const { window } = settled;
    const drainBy = Date.now() + DRAIN_MS;
    let gate = await readGate(page);
    while (new Set(gate.taps.map((tap) => tap.id)).size < sends.length && Date.now() < drainBy) {
      await page.waitForTimeout(100);
      gate = await readGate(page);
    }
    const errors = (await Promise.all(pending)).filter(Boolean);
    const counts = tapCounts({ ledger: sends, deliveries: gate.taps, window });
    return {
      ok: !overflow && counts.outside === 0 && errors.length === 0 && counts.sent > 0,
      rectangle,
      window,
      clock,
      ...counts,
      overflow,
      cdpErrors: errors,
      ledger: sends,
      deliveries: gate.taps,
    };
  } finally {
    sending = false;
    await done?.catch(() => {});
    await Promise.all(pending);
    if (opened.engine === "pixel")
      await cdpSession(opened, page)
        .then((cdp) => clearOrigin(cdp, new URL(page.url()).origin))
        .catch(() => {});
    await close();
  }
}
