import type { PlaceId, TypeTerm } from "../../../graph.js";
import type { Consumers } from "../../consumers.js";
import { typeTags } from "../../contract.js";
import { keptKey, type Definition } from "../../definitions.js";
import { STOPPED } from "../../items.js";
import { unrestricted } from "../../admission/permitted.js";
import { markNames, storeMark, type MarkNames } from "./fresh.js";
import { storeWarning } from "../reports/warnings.js";

// The stores at a key a stop left undecided (#1416, #1440, #2289): each checked against the complete type, or marked.

/**
 * The stores into `place` at `path`, a key a stop at or above it or a literal's stopped element left undecided
 * (`Consumers.stoppedStores`): each checked against the destination's complete type there, the written type else the
 * one the start value copies (`storeRequirement`), carried into the plan whole (`requirements`), else marked with its
 * type undecided; a store the pass rejected keeps its error alone. Once a destination and pass, by its caller.
 */
export function requiredStores(
  walk: Consumers,
  place: PlaceId,
  path: readonly string[],
  stores: readonly Definition[],
): void {
  if (stores.length === 0) return;
  walk.pass.program.work.charge("checks", stores.length);
  const requirement = walk.admission.storeRequirement(place, path);
  // (an unrestricted written part, or a copy's, admits every value: no store owes it anything)
  if (requirement !== null && unrestricted(requirement)) return;
  if (requirement !== null)
    walk.requirements.set(keptKey(walk.pass.program.work, place, path), requirement);
  // (a store at or below the stop names its destination per store from the contract, as #1310's marks did, so the
  // stops a later decision meets are unchanged)
  const named = (): MarkNames => markNames(walk, place, path);
  for (const d of stores)
    // (a store this pass rejected has its error, which stands)
    if (d.value === undefined || walk.admission.refused.has(d.uid)) continue;
    else if (requirement === null) storeMark(walk, d, path, named);
    else requiredMark(walk, d, requirement, named);
}

/** A store at a stop checked when the script runs against its destination's complete type, once. */
function requiredMark(
  walk: Consumers,
  d: Definition,
  requirement: TypeTerm,
  names: () => MarkNames,
): void {
  if (walk.required.has(d.uid)) return;
  walk.required.add(d.uid);
  const { label, into, root, steps } = names();
  const tags = [...new Set(typeTags(requirement))];
  storeWarning(
    walk,
    d.site,
    label,
    STOPPED[0]!,
    tags,
    { rule: "store", into, type: tags, written: true, decider: null, brought: null, root, steps },
    [],
  );
}
