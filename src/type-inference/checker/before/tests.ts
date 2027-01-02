/** What the tests say of each variable on the way to a line, until something is stored into it. */
import { Allowed } from "../allowed.js";
import type { Test, Variable } from "../graph.js";

export type Tests = ReadonlyMap<Variable, Allowed>;
export const NO_TESTS: Tests = new Map();

/** With what a test says where it comes out as `side`. */
export function behindTest(tests: Tests, test: Test | null, side: boolean): Tests {
  if (test?.tested.kind !== "read") return tests;
  const { variable } = test.tested;
  const says = side ? test.onTrue : test.onFalse;
  return new Map(tests).set(variable, (tests.get(variable) ?? Allowed.all).and(says));
}
/** Where ways meet: what every one of them says. */
export function whereMet([first, ...others]: readonly Tests[]): Tests {
  if (first === undefined) return NO_TESTS;
  return others.reduce((all, each) => {
    if (all === each) return all;
    const met = new Map<Variable, Allowed>();
    for (const [variable, says] of all) {
      const other = each.get(variable);
      if (other !== undefined) met.set(variable, says.or(other));
    }
    return met;
  }, first);
}
export function without(tests: Tests, gone: ReadonlySet<Variable>): Tests {
  if (![...tests.keys()].some((each) => gone.has(each))) return tests;
  return new Map([...tests].filter(([variable]) => !gone.has(variable)));
}
