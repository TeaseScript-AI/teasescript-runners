import type { PlaceId } from "../../graph.js";
import type { CoreProgram } from "../program.js";
import { EACH } from "./values.js";

/** The step in what a place takes of each step to a part, `""` for a property's own name; other members are no part. */
export const STEPS: ReadonlyMap<string, string> = new Map([
  ["property", ""],
  ["index", "element"],
  ["entry", "element"],
  ["element", "element"],
  ["selection", "element"],
  ["iteration", EACH],
]);

/** The variable or part of one that a value is read from; `null` for any other value. */
export function pathOf(
  program: CoreProgram,
  value: PlaceId,
): { readonly root: PlaceId; readonly path: readonly string[] } | null {
  const path: string[] = [];
  let at = value;
  for (let step = program.projOf.get(at); step !== undefined; step = program.projOf.get(at)) {
    const down = STEPS.get(step.step.op);
    if (down === undefined) return null;
    path.unshift(down === "" ? step.step.stored : down);
    at = step.owner;
  }
  const root = program.occurrenceOf.get(at);
  return root === undefined ? null : { root, path };
}
