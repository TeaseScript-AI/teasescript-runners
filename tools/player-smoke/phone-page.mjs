// What a change's measuring script on the test phone shares, run by `phone-run.mjs` (which sets `PIXEL_SERIAL`): a
// fresh Chrome tab over CDP on a smoke server's origin, a finger's touch, Gboard's letter keys, Android's keyboard
// state and a picture of the screen. What a change measures stays its own script.
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { openEngine } from "../player-gate/lib/engines.mjs";
import { noteLoads, value } from "./driver.mjs";

const serial = () => {
  const named = process.env.PIXEL_SERIAL;
  if (!named)
    throw new Error("PIXEL_SERIAL is not set: run under tools/player-smoke/phone-run.mjs");
  return named;
};
const adb = (...args) => execFileSync("adb", ["-s", serial(), ...args], { encoding: "utf8" });

/**
 * A new tab in the phone's Chrome on `server`'s origin, reached through `adb reverse` as `http://localhost:<port>`,
 * its site data cleared first: `cdp` is the driver's connection to it, `page` Playwright's, `version` Chrome's, and
 * `done()` closes the tab and removes the reverse.
 */
export async function openPhonePage(server) {
  const port = server.address().port;
  adb("reverse", `tcp:${port}`, `tcp:${port}`);
  const origin = `http://localhost:${port}`;
  const engine = await openEngine("pixel");
  await engine.clearOrigins([origin]);
  const { page, close } = await engine.page();
  const session = await page.context().newCDPSession(page);
  const cdp = noteLoads({
    call: (method, params = {}) => session.send(method, params).then((result) => ({ result })),
    on(method, listener) {
      session.on(method, listener);
      return () => session.off(method, listener);
    },
  });
  await cdp.call("Page.enable");
  await cdp.call("Runtime.enable");
  return {
    cdp,
    page,
    origin,
    version: engine.version,
    async done() {
      await cdp.call("Page.navigate", { url: "about:blank" }).catch(() => {});
      await close();
      await engine.close();
      adb("reverse", "--remove", `tcp:${port}`);
    },
  };
}

/** A touch at the centre of the element `expression` evaluates to, held `hold` ms as a finger's is (120 by default). */
export async function touchCentre(cdp, expression, hold = 120) {
  const [x, y] = await value(
    cdp,
    `(() => { const r = ${expression}.getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; })()`,
  );
  await cdp.call("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
  if (hold > 0) await new Promise((done) => setTimeout(done, hold));
  await cdp.call("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
}

// Gboard's letter rows on the Pixel 4a's 1080 x 2340 screen (the #2504 record's): the first key's centre and the step.
const ROWS = [
  ["qwertyuiop", 59, 1573],
  ["asdfghjkl", 111, 1740],
  ["zxcvbnm", 219, 1910],
];
/** Types the lowercase letters of `word` by taps on Gboard's keys; anything else throws. */
export function typeOnGboard(word) {
  for (const letter of word) {
    const row = ROWS.find(([keys]) => keys.includes(letter));
    if (row === undefined)
      throw new Error(`Gboard's letter rows have no key ${JSON.stringify(letter)}`);
    const [keys, x, y] = row;
    adb("shell", "input", "tap", String(Math.round(x + keys.indexOf(letter) * 106.2)), String(y));
  }
}

/** Types `text` through `adb shell input text`, for what Gboard's letter rows do not hold. */
export const typeText = (text) => adb("shell", "input", "text", text.replaceAll(" ", "%s"));

/** Whether Android shows a software keyboard now, as its input method service reports. */
export const keyboardShown = () =>
  /mInputShown=true/u.test(adb("shell", "dumpsys", "input_method"));

/** Writes the screen as a PNG to `file` (`screencap`: the display only, never the camera). */
export function screenPicture(file) {
  writeFileSync(
    file,
    execFileSync("adb", ["-s", serial(), "exec-out", "screencap", "-p"], { maxBuffer: 64 << 20 }),
  );
}
