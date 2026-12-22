import assert from "node:assert/strict";
import { test } from "node:test";
import { stepUntil } from "./debug-steps.mjs";

/**
 * Debug's Steps section over `shown`, the [line, place] each press leads to: a press takes the session one entry on,
 * which the page shows only `lagMs` later, the earlier entry meanwhile; an entry that is no stop (the session runs)
 * goes on to the next by itself, as the wait's timer fires. `presses` counts the presses.
 */
function steps(shown, lagMs) {
  const page = { at: 0, shownAt: 0, since: 0, presses: 0 };
  const now = () => {
    if (page.shownAt < page.at && Date.now() - page.since >= lagMs) page.shownAt = page.at;
    const running = !shown[page.shownAt]?.[0].startsWith("Stopped before");
    if (running && page.at === page.shownAt && page.at < shown.length - 1) {
      page.at += 1;
      page.since = Date.now();
    }
    return shown[Math.min(page.shownAt, shown.length - 1)];
  };
  page.cdp = {
    call(_method, { expression }) {
      const [line, place] = now();
      const text = (content) => (content === null ? null : { textContent: content });
      const document = {
        querySelector: (selector) =>
          selector === "[data-debug-steps-line]"
            ? text(line)
            : selector === "[data-debug-steps-place]"
              ? text(place)
              : null,
      };
      return Promise.resolve({
        result: { result: { value: new Function("document", `return ${expression}`)(document) } },
      });
    },
  };
  page.press = async () => {
    page.presses += 1;
    page.at += 1;
    page.since = Date.now();
  };
  return page;
}

/** Runs the mocked clock in steps of 50 ms until `promise` settles; its outcome. */
async function settle(t, promise) {
  let outcome = null;
  promise.then(
    (value) => (outcome = { value }),
    (error) => (outcome = { error }),
  );
  while (outcome === null && Date.now() < 300_000) {
    await new Promise((resolve) => setImmediate(resolve));
    t.mock.timers.tick(50);
  }
  return outcome;
}

const TO_THE_BLOCK = [
  ["Stopped before the statement", "main.tease:8:1"],
  ["Stopped before the statement", "main.tease:11:1"],
  ["Step stops before the next statement.", null],
  ["Stopped before the statement", "main.tease:9:3"],
];
const BLOCK = `(document.querySelector('[data-debug-steps-place]')?.textContent.trim() ?? null) === "main.tease:9:3"`;

test("Step is pressed once a stop on a page that shows each step 3 s late, and stops at the timer's block", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 0 });
  const page = steps(TO_THE_BLOCK, 3_000);
  const outcome = await settle(t, stepUntil(page.cdp, BLOCK, "the timer's block", page.press));
  assert.equal(outcome.error, undefined);
  assert.equal(page.presses, 2);
});

test("Step that never reaches its place stops the run by name", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 0 });
  const page = steps([["Stopped before the statement", "main.tease:8:1"]], 0);
  const outcome = await settle(t, stepUntil(page.cdp, BLOCK, "the timer's block", page.press));
  assert.match(outcome.error?.message ?? "", /^Step .* the timer's block/u);
});
