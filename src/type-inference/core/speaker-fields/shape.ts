import type { PlaceId } from "../../graph.js";
import type { CorePass } from "../answers.js";
import { keptText, keptSteps } from "../budget.js";
import { SLICE_DEPTH } from "../contract-descriptors.js";
import { REASON, type ItemTag } from "../items.js";
import { propertyStep } from "../projection-steps.js";
import { propertyNames } from "../property-names.js";

/** What a speaker's own field holds, by every store into it (ADR 0021 rule 1.2), or what one value holds. */
export interface Shape {
  /** The decided kinds at each path of its value, `""` where none is decided, as beside `null` and in an empty list. */
  readonly kinds: ReadonlyMap<string, string>;
  /** It may hold a value the analysis does not know. */
  readonly unknown: boolean;
  /** It may hold a speaker, itself or in a part. */
  readonly speaker: boolean;
  /** It may hold outside data, itself or in a part, or what a calculation makes of it. */
  readonly outside: boolean;
}

/** The reasons of an unknown that decides no type: outside data, and a parameter of several calls. */
const UNDECIDING = REASON.external | REASON.deferred;

export function shapeOf(
  pass: CorePass,
  of: { readonly field: PlaceId } | { readonly value: PlaceId },
): Shape {
  const { contract, solver, program } = pass;
  const kinds = new Map<string, string>();
  let unknown = false;
  let speaker = false;
  let outside = false;
  const paths: (readonly string[])[] = [[]];
  for (let path = paths.pop(); path !== undefined; path = paths.pop()) {
    const task = "field" in of ? { key: contract.keyAt(of.field, path) } : { ...of, path };
    const items = solver.run(
      "key" in task
        ? contract.contractOf(task.key)
        : contract.contractOfValueAt(task.value, task.path),
    );
    const tags = new Set<ItemTag>();
    for (const item of items) {
      outside ||= item.tag === "unknown" || (item.reasons & REASON.external) !== 0;
      if (item.tag === "unknown") unknown ||= (item.reasons & ~UNDECIDING) !== 0;
      else if (item.tag !== "null" && item.tag !== "empty") tags.add(item.tag);
    }
    speaker ||= tags.has("speaker");
    // (a whole number is a number: one beside a fraction decides `number`)
    if (tags.has("number")) tags.delete("integer");
    const names = tags.has("object")
      ? [...propertyNames(pass, (work) => solver.run(work), task)].sort()
      : [];
    const parts = tags.has("list") || tags.has("set") || tags.has("dict");
    program.work.charge("indexSteps", tags.size + names.length);
    kinds.set(
      keptText(program.work, path),
      [...tags].sort().join("|") + names.map((name) => ` ${name}`).join(""),
    );
    if (path.length >= SLICE_DEPTH) {
      unknown ||= parts || names.length > 0;
      continue;
    }
    if (parts) paths.push(keptSteps(program.work, path, ["element"]));
    for (const name of names) paths.push(keptSteps(program.work, path, [propertyStep(name)]));
  }
  return { kinds, unknown, speaker, outside };
}

/** Whether the fields have one decided type: no path at which two of them decide different kinds. */
export function sameType(shapes: readonly Shape[]): boolean {
  if (shapes.some((shape) => shape.unknown)) return false;
  const decided = new Map<string, string>();
  for (const { kinds } of shapes)
    for (const [path, own] of kinds) {
      if (own === "") continue;
      const known = decided.get(path);
      if (known === undefined) decided.set(path, own);
      else if (known !== own) return false;
    }
  return true;
}
