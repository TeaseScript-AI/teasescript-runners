/**
 * Holds what goes into a place against its type. The whole of a list literal is held against a type that is written for it,
 * item by item: so an item that nobody knows leaves open which of two written lists it is, and one that fits neither is told
 * where it stands.
 */
import type { Fact, Facts } from "./facts.js";
import { type Fit, fits, into, misfitsOf, takesAll, wrongIn } from "./fitting.js";
import type { Step } from "./graph.js";
import { ITEM, sizeOf, type Value } from "./values.js";

/** What is wrong with a value. An empty list goes right, but it may be a list of something else than what is asked. */
export type Wrong = Exclude<Fit, "always"> | "empty";
/** What of a value does not fit or is not known, where it stands, and what is asked there. */
interface Off {
  /** Null for the `null` of a function that gives nothing. */
  readonly at: Step | null;
  readonly is: Wrong;
  readonly type: Value;
  readonly wrong: Value;
}
export interface Held {
  readonly is: Fit;
  /** What goes on from the place. */
  readonly value: Value;
  readonly off: readonly Off[];
}
/** `from` is the step that gives it. */
export function held(
  facts: Facts,
  from: Step | null,
  given: Fact,
  type: Value,
  isWritten: boolean,
  givenBy: (step: Step) => Fact,
): Held {
  return isWritten && from?.kind === "list"
    ? heldLiteral(facts, from, type, givenBy)
    : heldWhole(facts, from, given, type);
}
// DEPTH: compiler.checker-statement-nesting.
function heldLiteral(facts: Facts, step: Step, type: Value, givenBy: (step: Step) => Fact): Held {
  const { values } = facts;
  const rows = values.lists(type).arms.map((arm) => values.of([arm]));
  const given = givenBy(step);
  if (step.kind !== "list" || rows.length === 0 || takesAll(type))
    return heldWhole(facts, step, given, type);
  const found = rows.map((row) => {
    const item = values.part(row, ITEM);
    const cells = step.cells.map((cell) => heldLiteral(facts, cell, item, givenBy));
    const isNever = cells.some(({ is }) => is === "never");
    const isSure = cells.every(({ is }) => is === "always");
    return {
      is: isNever ? ("never" as const) : isSure ? ("always" as const) : ("perhaps" as const),
      value: values.list(values.sum(cells.map(({ value }) => value)), sizeOf(cells.length)),
      off: cells.flatMap((cell) => cell.off),
    };
  });
  const [only] = found;
  if (found.length === 1)
    return { ...only!, value: only!.is === "never" ? values.none : only!.value };
  const possible = found.filter(({ is }) => is !== "never");
  if (possible.length === 0) return heldWhole(facts, step, given, type, "never");
  const value = values.sum(possible.map((each) => each.value));
  if (possible.some(({ is }) => is === "always")) return { is: "always", value, off: [] };
  return possible.length === 1
    ? { ...possible[0]!, value }
    : { ...heldWhole(facts, step, given, type, "perhaps"), value };
}
/** One value against a type. Two lists that take turns may each fit where their items together do not. */
function heldWhole(
  facts: Facts,
  at: Step | null,
  given: Fact,
  type: Value,
  is: Fit = fits(given.now, type),
): Held {
  const { values } = facts;
  const { now } = given;
  const value = is === "never" ? values.none : into(values, now, type);
  if (is === "always") {
    const named = facts.named(given);
    const wrong = named === now ? values.none : misfitsOf(values, named, type);
    return { is, value, off: wrong === values.none ? [] : [{ at, is: "empty", type, wrong }] };
  }
  const wrong = wrongIn(values, now, type);
  return { is, value, off: [{ at, is, type, wrong: wrong === values.none ? now : wrong }] };
}
