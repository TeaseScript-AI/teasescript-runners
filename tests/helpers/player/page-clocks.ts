import type { TestContext } from "node:test";

/** What `context.mock` offers a test and a subtest alike. */
type MockContext = Pick<TestContext, "mock">;

/**
 * Holds the page's two clocks for the rest of the test: the running one, `performance.now()`, gives `now()`, and the
 * wall clock keeps its distance to `at()`, that time read without moving it on. So real time that passes under a clock
 * a test holds is no sleep to the Playroom (#8560); only `sleep` is, which moves the wall clock alone.
 */
export function holdClocks(context: MockContext, now: () => number, at: () => number = now) {
  let aheadMs = Date.now() - performance.now();
  context.mock.method(performance, "now", now);
  context.mock.method(Date, "now", () => Math.round(aheadMs + at()));
  return { sleep: (ms: number) => void (aheadMs += ms) };
}
