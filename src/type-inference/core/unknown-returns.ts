// A `return` into a function's result without a written type: what of its value owes nothing there (ADR 0021 rule 1.5;
// V30 §11), read by the result's admitted type (`admission/admitted.ts`) and its store check (`consumers/stores`).
import type { CorePass } from "./answers.js";
import { keyOf, type Definition } from "./definitions.js";
import type { PlaceId } from "../graph.js";
import type { Item } from "./items.js";

/** The literals whose value is a known scalar: a contribution that brings no item of unknown type and no mark. */
const SCALARS: ReadonlySet<string> = new Set([
  "numberLiteral",
  "stringLiteral",
  "booleanLiteral",
  "nullLiteral",
  "durationLiteral",
  "regexLiteral",
]);

/**
 * long-comment -- an operation is refused though the core may answer its kinds as unknown; the code cannot say why
 * The items of a `return`'s whole value that owe nothing at a result without a written type (`null`: none do), judged
 * by where each contribution to the value comes from: a host value, a load, or a scalar literal leave their items of
 * unknown type unchecked, ADR 0021 1.5. A read of a parameter without a written type that no test names and the body
 * never stores into leaves what its calls bring, V30 §11. Any other contribution leaves the whole return checked: an
 * operation, though the core may answer its kinds coarsely as unknown; a written, narrowed or reassigned parameter,
 * whose kinds are known.
 */
export function followsItsCall(pass: CorePass, d: Definition): ((item: Item) => boolean) | null {
  if (d.how !== "return" || d.value === undefined) return null;
  const { program, definitions, guards } = pass;
  const stores = (place: PlaceId): readonly Definition[] =>
    definitions.byKey.get(keyOf(place, [])) ?? [];
  // (a place seen again counts as qualifying: a cycle of copies brings no contribution of its own; a list of places
  // still to judge, not recursion, since a chain of copies is as long as its author writes it)
  const seen = new Set<PlaceId>();
  const pending: PlaceId[] = [d.value];
  let parameter = false;
  const qualifies = (value: PlaceId): boolean => {
    program.work.charge("checks");
    const made = program.opOf.get(value);
    if (made !== undefined) {
      if (made.kind === "fallback") pending.push(made.left, made.right);
      else if (made.kind !== "load") return false;
      else if (made.fallback !== null) pending.push(made.fallback);
      return true;
    }
    if (program.projOf.has(value)) return false;
    const binding = program.occurrenceOf.get(value);
    if (binding === undefined) {
      const kind = program.place(value).kind;
      return kind.kind === "value" && SCALARS.has(kind.node);
    }
    if (program.isHost(binding)) return true;
    const read = program.place(binding).kind;
    if (read.kind === "parameter") {
      if (
        read.written !== null ||
        !guards.untested(binding) ||
        stores(binding).some((s) => s.how !== "argument" && s.how !== "parameter default")
      )
        return false;
      parameter = true;
      return true;
    }
    if (
      read.kind !== "binding" ||
      (read.declared !== "let" && read.declared !== "global") ||
      read.written !== null
    )
      return false;
    if (seen.has(binding)) return true;
    seen.add(binding);
    const copies = stores(binding);
    if (copies.length === 0) return false;
    for (const s of copies) {
      if (s.kind !== "whole" || s.weak || s.value === undefined) return false;
      pending.push(s.value);
    }
    return true;
  };
  for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
    if (seen.has(next)) continue;
    seen.add(next);
    if (!qualifies(next)) return null;
  }
  return (item) =>
    item.tag === "unknown" ||
    (parameter && item.untypedParameter === true && item.guarded !== true);
}
