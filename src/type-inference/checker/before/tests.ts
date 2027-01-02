/** What the tests say of each variable and item on the way to a line, until something is stored into it. */
import { Allowed } from "../allowed.js";
import { changedBy } from "../changes.js";
import type { Call, Part, Read, Step, Test, Variable } from "../graph.js";

/** An item that is read with the same indexes each time. */
export interface Item {
  readonly root: Variable;
  /** The variables that it hangs on: what holds it, and those of its indexes. */
  readonly variables: readonly Variable[];
}
export type Tests = ReadonlyMap<Variable | Item, Allowed>;
export const NO_TESTS: Tests = new Map();

export class Items {
  readonly #all = new Map<Variable, Map<string, Item>>();

  /** Null where its index is worked out, so that nobody knows whether it is the same one. */
  of(part: Part): Item | null {
    const variables = new Set<Variable>();
    let key = "";
    let at: Step = part;
    for (; at.kind === "part"; at = at.of) {
      if (at.other !== null) return null;
      const name = at.by.kind === "index" ? indexName(at.by.index, variables) : `.${at.by.name}`;
      if (name === null || name === ".random") return null;
      key += `${name} `;
    }
    if (at.kind !== "read") return null;
    const root = at.variable;
    let own = this.#all.get(root);
    if (own === undefined) this.#all.set(root, (own = new Map()));
    let item = own.get(key);
    if (item === undefined) own.set(key, (item = { root, variables: [root, ...variables] }));
    return item;
  }
}
function indexName(index: Step, variables: Set<Variable>): string | null {
  if (index.kind === "literal") return JSON.stringify(index.value);
  if (index.kind !== "read") return null;
  variables.add(index.variable);
  return `${[...variables].indexOf(index.variable)}:${index.variable.name}`;
}

/** What a condition tests: also through a function that only gives back a test on what it is given. */
export function testIn(condition: Step, own: Test | null): Test | null {
  return own === null && condition.kind === "call" ? testBehind(condition) : own;
}
function testBehind({ callee, args }: Call): Test | null {
  const last = callee.steps.at(-1);
  if (last?.kind !== "return" || callee.steps.length !== 3) return null;
  const { value } = last;
  if (value?.kind !== "kindTest" && value?.kind !== "nullTest") return null;
  const index = value.of.kind === "read" ? value.of.variable.parameter?.index : undefined;
  const arg = index === undefined ? undefined : args[index];
  return arg?.kind === "read" || arg?.kind === "part" ? { tested: arg, ...value.says } : null;
}

/** With what a test says where it comes out as `side`. */
export function behindTest(tests: Tests, test: Test | null, side: boolean, items: Items): Tests {
  const of = test === null ? null : testedBy(test.tested, items);
  if (test === null || of === null) return tests;
  const says = side ? test.onTrue : test.onFalse;
  return new Map(tests).set(of, (tests.get(of) ?? Allowed.all).and(says));
}
const testedBy = (tested: Read | Part, items: Items): Variable | Item | null =>
  tested.kind === "read" ? tested.variable : items.of(tested);
/** Where ways meet: what every one of them says. */
export function whereMet([first, ...others]: readonly Tests[]): Tests {
  if (first === undefined) return NO_TESTS;
  return others.reduce((all, each) => {
    if (all === each) return all;
    const met: [Variable | Item, Allowed][] = [];
    for (const [of, says] of all) {
      const other = each.get(of);
      if (other !== undefined) met.push([of, says.or(other)]);
    }
    return new Map(met.filter(([, says]) => !says.isAll));
  }, first);
}
/** `stored` are the variables that have another value, and `changed` also those into whose collection something went. */
export interface Gone {
  readonly stored: ReadonlySet<Variable>;
  readonly changed: ReadonlySet<Variable>;
}
const NO_VARIABLES: ReadonlySet<Variable> = new Set();
/** What a step itself takes away of the tests. */
export function goneBy(step: Step): Gone {
  const change = changedBy(step);
  if (change === null) return { stored: NO_VARIABLES, changed: NO_VARIABLES };
  const changed = new Set([change.variable]);
  return { stored: change.how === "whole" ? changed : NO_VARIABLES, changed };
}
export function without(tests: Tests, { stored, changed }: Gone): Tests {
  const isGone = (of: Variable | Item): boolean =>
    "variables" in of ? of.variables.some((each) => changed.has(each)) : stored.has(of);
  if (![...tests.keys()].some(isGone)) return tests;
  return new Map([...tests].filter(([of]) => !isGone(of)));
}
