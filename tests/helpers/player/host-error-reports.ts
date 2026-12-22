import type { TestContext } from "node:test";

/** Collects into `reported` each error the Playroom reports as a host failure (its `[playroom] host error` line). */
export function reportsInto(context: TestContext, reported: unknown[]) {
  const write = console.error.bind(console);
  context.mock.method(console, "error", (...args: unknown[]) => {
    if (args[0] === "[playroom] host error") reported.push(args[1]);
    else write(...args);
  });
}
