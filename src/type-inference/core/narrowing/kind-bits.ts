import { VALUE_KINDS, type ValueKind } from "../../../values/value-kinds.js";
import type { ItemTag } from "../items.js";

/*
 * #4440: the value kinds a proof allows, as bits (`NarrowingProofs`): a fixed table made once when the module loads,
 * and lookups in it.
 */

/** The value kinds, each a bit of an `Allowed`; `number` stands for its numbers that are not whole. */
// EVIDENCE: invariant: `VALUE_KINDS` is keyed by exactly the value kinds (`ValueKind` is its key type).
export const KINDS = Object.keys(VALUE_KINDS) as ValueKind[];
const BIT = new Map<ValueKind, number>(KINDS.map((kind, index) => [kind, 1 << index]));
export const WHOLE = BIT.get("integer")!;
export const FRACTION = BIT.get("number")!;
export const NULL = BIT.get("null")!;
/** Every kind: a value nothing is known of. */
export const EVERY = (1 << KINDS.length) - 1;

/** A set of value kinds a proof allows, as bits (`BIT`). */
export type Allowed = number;

/** The kinds a value of kind `kind` may be: a `number` a whole one or not. */
export function kindBits(kind: ValueKind): Allowed {
  return kind === "number" ? WHOLE | FRACTION : BIT.get(kind)!;
}

/** The kinds an item may be. */
export function tagBits(tag: ItemTag): Allowed {
  return tag === "unknown" ? EVERY : tag === "empty" ? 0 : kindBits(tag);
}

/** Whether a proof at a read, `null` for none, leaves a value of kind `tag` possible there. */
export function leaves(allowed: Allowed | null, tag: ItemTag): boolean {
  return allowed === null || (tagBits(tag) & allowed) !== 0;
}
