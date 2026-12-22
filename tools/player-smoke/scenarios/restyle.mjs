// The browser smoke's restyle of a tap (#1801), taking the driver's `cdp`, on `tap-restyle`. A style rule whose
// subject lies below a `:has()` anchor made each insertion or removal of a tap restyle the whole page; the Playroom marks
// a drag and a resize on the root instead of `body:has()` (`PlayerToolsShell.vue`, `style.css`).
import { addInitScript, delay, navigate, removeInitScript, value, waitFor } from "../driver.mjs";

/**
 * The most elements one style recalculation of a tap may restyle. #1801's page (109599) measured 154 to 189 with such a
 * rule and 1 to 20 without, on the Pixel 4a and in the queue's Chromium alike.
 */
const MOST_ELEMENTS = 60;
const CHOICE = `[...document.querySelectorAll('[data-foreground-controls] button')].find((b) => b.textContent.trim() === 'Left')`;
const said = (text) =>
  `[...document.querySelectorAll('.transcript-entry')].some((row) => row.textContent.includes(${JSON.stringify(text)}))`;
// Each request the page posts to the engine's Worker, as a User Timing mark the trace holds.
const MARK_REQUESTS = `(() => {
  const Base = window.Worker;
  window.Worker = class extends Base {
    constructor(url, options) {
      super(url, options);
      if (!/engine/.test(String(url))) return;
      const post = this.postMessage;
      this.postMessage = (...args) => {
        if (args[0]?.kind === "request") performance.mark("restyle-request " + args[0].op);
        return post.apply(this, args);
      };
    }
  };
})()`;

/** A touch held 120 ms at the centre of `expression`'s element, as a finger's. */
async function touch(cdp, expression) {
  const [x, y] = await value(
    cdp,
    `(() => { const r = ${expression}.getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; })()`,
  );
  await cdp.call("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
  await delay(120);
  await cdp.call("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
}

/** Chrome's trace of `act`: the timeline and the User Timing marks. */
export async function traced(cdp, act) {
  const events = [];
  const stop = cdp.on("Tracing.dataCollected", ({ value: chunk }) => events.push(...chunk));
  await cdp.call("Tracing.start", {
    traceConfig: { includedCategories: ["devtools.timeline", "blink.user_timing"] },
    transferMode: "ReportEvents",
  });
  try {
    await act();
  } finally {
    const complete = new Promise((done) => {
      const off = cdp.on("Tracing.tracingComplete", () => (off(), done()));
    });
    await cdp.call("Tracing.end");
    await complete;
    stop();
  }
  return events;
}

/**
 * A choice touched at a phone's size with touch emulated: every style recalculation from the release (the page's
 * `pointerup`) to the Playroom's first request to the engine restyles at most `MOST_ELEMENTS` elements, and the click,
 * which removes the choice, makes the page lay nothing out before its frame (#7130).
 */
export async function tapRestyleScenario(cdp, origin) {
  const marks = await addInitScript(cdp, MARK_REQUESTS);
  await cdp.call("Emulation.setDeviceMetricsOverride", {
    width: 392,
    height: 745,
    deviceScaleFactor: 1,
    mobile: true,
  });
  await cdp.call("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 1 });
  try {
    await navigate(cdp, `${origin}/player/?package=tap-restyle`);
    await waitFor(cdp, "!!document.querySelector('[data-session-start]')", 15_000, "No Start");
    await touch(cdp, "document.querySelector('[data-session-start]')");
    await waitFor(cdp, `!!${CHOICE}`, 15_000, "No choice");
    await delay(500);
    const events = await traced(cdp, async () => {
      await touch(cdp, CHOICE);
      await waitFor(cdp, said("Picked."), 15_000, "No reply to the choice");
    });
    const release = events.find(
      (e) => e.name === "EventDispatch" && e.args?.data?.type === "pointerup",
    );
    if (!release) throw new Error("The trace holds no pointerup of the choice");
    const thread = (e) => e.pid === release.pid && e.tid === release.tid;
    const request = events
      .filter((e) => e.name.startsWith("restyle-request ") && e.ts >= release.ts)
      .sort((a, b) => a.ts - b.ts)[0];
    if (!request) throw new Error("The trace holds no engine request after the choice's release");
    const recalculations = events.filter(
      (e) =>
        e.name === "UpdateLayoutTree" &&
        thread(e) &&
        e.ts >= release.ts &&
        e.ts <= request.ts &&
        typeof e.args?.elementCount === "number",
    );
    if (recalculations.length === 0)
      throw new Error("The trace holds no style recalculation with its element count in the tap");
    const counts = recalculations.map((e) => e.args.elementCount);
    if (Math.max(...counts) > MOST_ELEMENTS)
      throw new Error(
        `A style recalculation of the choice's tap restyled more than ${MOST_ELEMENTS} elements: ${counts.join(", ")}`,
      );
    const click = events.find(
      (e) =>
        e.name === "EventDispatch" &&
        e.args?.data?.type === "click" &&
        thread(e) &&
        e.ts >= release.ts,
    );
    if (!click) throw new Error("The trace holds no click of the choice");
    const layouts = events.filter(
      (e) => e.name === "Layout" && thread(e) && e.ts >= click.ts && e.ts < click.ts + click.dur,
    );
    if (layouts.length > 0)
      throw new Error(`The choice's click laid the page out ${layouts.length} times`);
    return { elements: counts };
  } finally {
    await cdp.call("Emulation.setTouchEmulationEnabled", { enabled: false });
    await cdp.call("Emulation.clearDeviceMetricsOverride");
    await removeInitScript(cdp, marks);
  }
}

// A tooltip content as Reka portals one onto `body`, to read its visibility.
const TOOLTIP = `(() => { const t = document.createElement("div"); t.id = "restyle-tooltip"; t.textContent = "tip"; t.dataset.slot = "tooltip-content"; document.body.append(t); return 0; })()`;
const STATE = `({ cursor: getComputedStyle(document.querySelector("[data-player-top-bar] button")).cursor, tooltip: getComputedStyle(document.querySelector("#restyle-tooltip")).visibility })`;

async function state(cdp) {
  await delay(100);
  return value(cdp, STATE);
}

function expect(actual, expected, when) {
  if (actual.cursor !== expected.cursor || actual.tooltip !== expected.tooltip)
    throw new Error(`${when}: ${JSON.stringify(actual)}, not ${JSON.stringify(expected)}`);
}

/**
 * At a desktop's size with the menu docked: while a drag's copy is on `body` (`.reorder-dragging`, as Sortable's fallback
 * appends it), every element shows the grabbing cursor and a tooltip is hidden; while the menu is resized by its edge, a
 * tooltip is hidden; after each, both are as before.
 */
export async function rootMarksScenario(cdp, origin) {
  await cdp.call("Emulation.setDeviceMetricsOverride", {
    width: 1280,
    height: 800,
    deviceScaleFactor: 1,
    mobile: false,
  });
  try {
    await navigate(cdp, `${origin}/player/?package=tap-restyle`);
    await waitFor(cdp, "!!document.querySelector('[data-session-start]')", 15_000, "No Start");
    await value(cdp, "(document.querySelector('[data-session-start]').click(), 0)");
    await waitFor(cdp, `!!${CHOICE}`, 15_000, "No choice");
    if (!(await value(cdp, "!!document.querySelector('.menu-resize-edge')"))) {
      await value(cdp, "(document.querySelector('[data-sidebar=trigger]').click(), 0)");
      await waitFor(cdp, "!!document.querySelector('.menu-resize-edge')", 5_000, "No menu edge");
    }
    await value(cdp, TOOLTIP);
    const idle = await state(cdp);
    if (idle.cursor === "grabbing" || idle.tooltip !== "visible")
      throw new Error(`Before a drag: ${JSON.stringify(idle)}`);
    await value(
      cdp,
      `(document.body.append(Object.assign(document.createElement("div"), { className: "reorder-dragging", id: "restyle-drag" })), 0)`,
    );
    expect(await state(cdp), { cursor: "grabbing", tooltip: "hidden" }, "During a drag");
    await value(cdp, `(document.querySelector("#restyle-drag").remove(), 0)`);
    expect(await state(cdp), idle, "After a drag");
    const [x, y] = await value(
      cdp,
      "(() => { const r = document.querySelector('.menu-resize-edge').getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; })()",
    );
    await cdp.call("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
    await cdp.call("Input.dispatchMouseEvent", {
      type: "mousePressed",
      x,
      y,
      button: "left",
      buttons: 1,
      clickCount: 1,
    });
    try {
      await cdp.call("Input.dispatchMouseEvent", {
        type: "mouseMoved",
        x: x + 20,
        y,
        button: "left",
        buttons: 1,
      });
      const resizing = await state(cdp);
      if (resizing.tooltip !== "hidden")
        throw new Error(`During a resize: ${JSON.stringify(resizing)}`);
    } finally {
      await cdp.call("Input.dispatchMouseEvent", {
        type: "mouseReleased",
        x: x + 20,
        y,
        button: "left",
        buttons: 0,
        clickCount: 1,
      });
    }
    const resized = await state(cdp);
    if (resized.tooltip !== "visible")
      throw new Error(`After a resize: ${JSON.stringify(resized)}`);
    await value(cdp, `(document.querySelector("#restyle-tooltip").remove(), 0)`);
    return null;
  } finally {
    await cdp.call("Emulation.clearDeviceMetricsOverride");
  }
}
