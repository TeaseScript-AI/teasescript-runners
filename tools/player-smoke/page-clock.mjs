// The page's clock as a scenario owns it (#3349, #3361): installed with `addInitScript` before a visit, it gives the
// Playroom a clock that the scenario moves past a fixture's timer once the state that timer should meet holds, instead
// of a wall clock that runs from Start. A Vue update reads one time, so a pass shows nothing of what the Playroom does
// when real time passes between a row's admission and its entrance (`answers.mjs`).
import { HOST_ANSWER_WAIT_MS } from "../../dist/playground/package-catalog.js";
import { evaluate } from "./driver.mjs";

/**
 * Holds each timer the page sets for the host answer's limit (`HOST_ANSWER_WAIT_MS`) until `__answerWaitsEnd()`, which
 * gives the page its own timers back, runs those not cleared and counts them; `__answerWaitsPending()` counts those
 * not cleared. A Worker's timers are out of its reach.
 */
export const ANSWER_WAITS = `{
  const setTimer = window.setTimeout;
  const clearTimer = window.clearTimeout;
  const waits = new Map();
  let next = -1;
  window.setTimeout = (handler, ms, ...rest) => {
    if (ms !== ${HOST_ANSWER_WAIT_MS}) return setTimer(handler, ms, ...rest);
    waits.set(next, () => handler(...rest));
    return next--;
  };
  window.clearTimeout = (id) => void (waits.delete(id) || clearTimer(id));
  window.__answerWaitsPending = () => waits.size;
  window.__answerWaitsEnd = () => {
    window.setTimeout = setTimer;
    window.clearTimeout = clearTimer;
    const due = [...waits.values()];
    waits.clear();
    for (const run of due) run();
    return due.length;
  };
}`;

/**
 * `performance.now()` and every event's `timeStamp`, shifted by `window.__timeShift`; the composer takes a press as
 * fresh only after the interaction appeared (`freshAfter`), so both read the same clock. A reading of `performance.now()`
 * holds until a microtask queued at it runs: the rest of the microtask that took it (all of a Vue update) and the
 * microtasks queued before it read the same time.
 */
export const PAGE_CLOCK = `(() => {
  const now = performance.now.bind(performance);
  let reading;
  window.__timeShift = 0;
  performance.now = () => {
    if (reading === undefined) {
      reading = now();
      queueMicrotask(() => { reading = undefined; });
    }
    return reading + window.__timeShift;
  };
  const timeStamp = Object.getOwnPropertyDescriptor(Event.prototype, "timeStamp").get;
  Object.defineProperty(Event.prototype, "timeStamp", {
    get() {
      return timeStamp.call(this) + window.__timeShift;
    },
  });
})();`;

/**
 * Moves the page's clock `milliseconds` on, then gives the Playroom's scene clock an observation opportunity (a
 * `visibilitychange` of the visible page, `useRuntimeSceneClock.ts`), so a timer the move made due falls due now
 * without input. Throws on a hidden page, whose `visibilitychange` observes nothing.
 */
export async function advanceClock(cdp, milliseconds) {
  const visibility = await evaluate(
    cdp,
    `window.__timeShift += ${milliseconds}; document.dispatchEvent(new Event('visibilitychange')); return document.visibilityState;`,
  );
  if (visibility !== "visible")
    throw new Error(`The page clock moved on a ${visibility} page, which observes nothing`);
}
