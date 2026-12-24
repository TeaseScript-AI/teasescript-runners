import type { PlaceId } from "../../graph.js";
import type { DefinitionIndex } from "../definitions.js";
import { siteKey } from "../program.js";
import type { AnalysisInput } from "../region/input.js";
import { Retained } from "../retained/retained.js";

/**
 * The places whose type may rest on code that cannot run (ADR 0021 rule 1.11, by the node's own answer, in a region's
 * request too): each that a store, a `return` or a removal there writes, whatever else is stored into it, as it may
 * widen the type or add `null` (#7492); and each that place's value reaches, by copies, calls, parts and operations.
 */
export function restingOnDeadCode(
  program: AnalysisInput,
  definitions: DefinitionIndex,
): ReadonlySet<PlaceId> {
  const { work } = program;
  const resting = Retained.set<PlaceId>("DefinitionIndex.#resting[]");
  for (const stores of definitions.byKey.values()) {
    work.charge("indexSteps", stores.length);
    for (const d of stores) if (!d.node.mayRun) resting.add(d.place);
  }
  const reach = (place: PlaceId | undefined): void => {
    if (place !== undefined) resting.add(place);
  };
  // (a set is walked in the order it grows: each place once)
  for (const place of resting) {
    const stores = definitions.byValue.get(place) ?? [];
    const consumptions = program.consumersOf.get(place) ?? [];
    work.charge("indexSteps", 1 + stores.length + consumptions.length);
    reach(program.cellOwner.get(place)?.owner);
    for (const d of stores) reach(d.place);
    for (const consumption of consumptions)
      switch (consumption.kind) {
        case "read":
          reach(consumption.occurrence);
          break;
        case "access":
          reach(consumption.step.into);
          break;
        case "operand":
          reach(consumption.operation.result);
          break;
        case "part":
          reach(consumption.result);
          break;
        case "method":
          reach(program.placeBySite.get(siteKey(consumption.site)));
          break;
        // (a store, an argument and a `return` are definitions; a saved value and a speaker's field decide no type)
        default:
          break;
      }
  }
  return resting;
}
