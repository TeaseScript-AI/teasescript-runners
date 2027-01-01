/**
 * Which returns of a function have to agree: all that one call can reach. Where nobody knows what a call passes, a test of it
 * says of which kind it is, and a call that takes the one side never gets what the other gives (V30 §17). One on a side that no
 * call takes is not held against the others either.
 */
import { LEFT_OUT, NOTHING_LOST, type Source, type When } from "./choices.js";
import type { Here } from "./here.js";
import { LONG_AGO } from "./times.js";
import { isOpen, ITEM, type Value } from "./values.js";

/**
 * What a call passed for a value, or for a list that it is an item of, and where it left the argument out what the default gave
 * in its place; nothing where the value came to be inside (ADR 0033, "Code that cannot run", rule 6).
 */
// DEPTH: a value is made in at most `MOST_OPERATIONS` operations.
export function passedFor(here: Here, { is }: Source): Value {
  const { values, kind, stands } = here;
  if (is.kind === "made" && is.how === "[]") return values.part(passedFor(here, is.of[0]!), ITEM);
  if (is.kind !== "held" || is.by !== LONG_AGO || is.variable.owner !== kind.body)
    return values.none;
  const { parameter, written } = is.variable;
  if (parameter === null) return values.none;
  const arg = written === null ? kind.args[parameter.index] : null;
  return arg?.now ?? stands.passedInto(is.variable);
}
/**
 * What sets a way out apart: the choices on it that hang on the kind of an argument which nobody knows, and those that the kind of
 * an argument closes, by which no call comes there.
 */
export function apartIn(here: Here, chosen: When, leftOut: When): When {
  const { choices } = here;
  const { all } = choices.without(chosen, (taken) => {
    const { asks, of } = choices.of(taken);
    return asks !== "null" || !passedFor(here, of).arms.some(isOpen);
  });
  const own = choices.when(all);
  if (leftOut.all.length === 0) return own;
  return choices.losing(choices.both(own, leftOut) ?? leftOut, LEFT_OUT);
}
/** Whether no call comes to a way out that is set apart by this: then none that gives it can give another. */
export const isLeftOut = (apart: When): boolean => apart.lost > NOTHING_LOST;
