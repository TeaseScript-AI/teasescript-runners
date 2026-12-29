// A `return` of a variable without a written type into a result without one: the type the variable gives there, whatever
// outside data was stored into it (V30 §§12, 17; accepted record r4-556), read by the result's store check
// (`consumers/stores`).
import type { PlaceId } from "../../graph.js";
import type { Admission } from "../admission.js";
import { keyAt } from "../contract/key-ids.js";
import { keyOf, type Definition } from "../definitions.js";
import { makeItem, type Item, type ItemTag } from "../items.js";
import { concrete, fits, isExternal } from "./kinds.js";

/** The scalar kinds a returned variable's stores prove whole: one that fits owes its `return` no check. */
const PROVED: ReadonlySet<string> = new Set(["boolean", "integer", "string"]);

/** The variable without a written type whose whole value `value` reads, else `null`. */
function variableOf({ program }: Admission["pass"], value: PlaceId): PlaceId | null {
  if (program.opOf.has(value) || program.projOf.has(value)) return null;
  const place = program.occurrenceOf.get(value);
  if (place === undefined || program.isHost(place)) return null;
  const { kind } = program.place(place);
  return kind.kind === "binding" && kind.written === null ? place : null;
}

/**
 * Whether a value's kinds are all known, whatever a call passes, and one is not `null`. What outside data holds counts
 * as not known, also where a test proved its kind.
 */
const known = (items: readonly Item[]): boolean =>
  items.some(concrete) &&
  items.every(
    (item) =>
      item.tag !== "unknown" &&
      item.untypedParameter !== true &&
      item.extOnly !== true &&
      item.fromExternal !== true,
  );

/**
 * The kinds of the variable a `return` gives as its whole value (V30 §12), where a store of a `known` value proves its
 * type, into it or into a variable copied into it: a value that may be unknown decides nothing. Else `null`. A place is
 * decided in source order, so one declared after the function's first `return` is decided here (`decide`, `lazily`).
 * A store that cannot run proves nothing: `returnsMustAgree` has left out a function whose result may rest on one.
 */
function variableKinds(admission: Admission, value: PlaceId): readonly ItemTag[] | null {
  const { program, definitions, contract } = admission.pass;
  const variable = variableOf(admission.pass, value);
  if (variable === null || admission.decisionStopped(variable, [])) return null;
  const seen = new Set<PlaceId>([variable]);
  let proved = false;
  for (const place of seen) {
    for (const d of definitions.byKey.get(keyOf(place, [])) ?? []) {
      program.work.charge("checks");
      if (d.weak || d.value === undefined) continue;
      const copied = variableOf(admission.pass, d.value);
      if (copied !== null) seen.add(copied);
      else if (known(admission.valueAt(d, []))) proved = true;
      if (proved) break;
    }
    if (proved) break;
  }
  if (!proved) return null;
  const key = keyAt(contract, variable, []);
  if (!admission.attempted.has(key)) admission.decide({ root: variable, path: [] }, true);
  return (admission.decided.get(key)?.length ?? 0) > 0 ? admission.admitted(variable, []) : null;
}

/**
 * What a `return` of a variable gives where outside data was stored into it: the kinds its stores check (V30 §12), where
 * these settle it against the type another `return` decided, not by a call's argument: none fits, or each scalar does.
 * Else `null`, also where the function's returns need not agree (`FunctionSummaries.returnsMustAgree`).
 */
export function decidedReturn(
  admission: Admission,
  d: Definition,
  stored: readonly Item[],
  decider: Definition | null,
  tags: readonly ItemTag[],
  nullable: boolean,
): readonly Item[] | null {
  if (d.how !== "return" || d.value === undefined || decider === null || decider === d) return null;
  const outside = (item: Item): boolean => item.tag === "unknown" && isExternal(item);
  if (!stored.some(outside)) return null;
  const { program, summaries } = admission.pass;
  const result = program.place(d.place).kind;
  if (result.kind !== "result" || !summaries.returnsMustAgree(result.fn)) return null;
  if (!known(admission.valueAt(decider, []))) return null;
  const kinds = variableKinds(admission, d.value);
  if (kinds === null) return null;
  const own = stored.filter((item) => !outside(item));
  if (own.some((item) => item.tag === "unknown" || item.untypedParameter === true)) return null;
  const items = [
    ...own.filter((item) => item.tag === "null" || !kinds.includes(item.tag)),
    ...kinds.filter((tag) => tag !== "null").map((tag) => makeItem(tag)),
  ];
  const valued = items.filter(concrete);
  const apart = valued.every((item) => !tags.some((tag) => fits(item.tag, tag, false)));
  const settled =
    (nullable || !(kinds.includes("null") || own.some((item) => item.tag === "null"))) &&
    valued.every((item) => PROVED.has(item.tag) && tags.includes(item.tag));
  return apart || settled ? items : null;
}
