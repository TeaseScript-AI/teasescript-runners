import type { PlaceId } from "../../graph.js";
import { joinParts } from "../budget.js";
import type { Contract } from "../contract.js";
import { makeItem, REASON, type Item } from "../items.js";
import { Retained, retainedModule } from "../retained/retained.js";
import type { Work } from "../solver.js";
import { unknownItem } from "./kinds.js";
import type { IndexNode } from "./model.js";
import { writtenSource, type WrittenSource } from "./written-source.js";

// What the stores of a script leave of a menu a form field takes (V30 §20; #9797 has what this does not tell).

/** What a menu's buttons may return beside what their contract gives. */
export interface OptionEdits {
  /**
   * Whether a `null` among their kinds is an answer. It is not where no written button gives it, as it is then one that
   * a type only allows, nor where a store may have changed the menu and no written `null` surely stays in it: the form
   * then checks the answer as it opens, without a warning.
   */
  readonly givesNull: boolean;
  /** Whether a store may have put another `value` or `text` in a button than its object was written with. */
  readonly changed: boolean;
}

/** The edits of the options at `path` below a field's value. */
export function* optionEdits(
  contract: Contract,
  field: PlaceId,
  path: readonly string[],
): Work<OptionEdits> {
  const written = yield* writtenSource(contract, field, path);
  // #1668: a form's read: its includer records `opaque`
  const nulls =
    written === null ? [unknownItem(REASON.external)] : yield* writtenNulls(contract, written);
  if (nulls.length === 0) return { givesNull: false, changed: false };
  const changed = changedValues(contract).has(menuOf(contract, field, written));
  return { givesNull: !changed || nulls.every((item) => item.tag === "null"), changed };
}

/** The place that holds a field's menu: a written descriptor's `options:`, whose other properties do not count. */
function menuOf(contract: Contract, field: PlaceId, written: WrittenSource | null): PlaceId {
  const type =
    written === null ? undefined : contract.pass.program.hasOf.get(written.place)?.[0]?.type;
  if (type?.kind !== "object" || written?.path[0] !== "options") return field;
  const options = type.properties?.find(({ name }) => name === "options")?.type;
  return options?.kind === "ref" ? options.place : field;
}

/** `nullsAt` as a demand: once per written menu, however many fields take it. */
function* writtenNulls(contract: Contract, written: WrittenSource): Work<readonly Item[]> {
  const site = contract.pass.program.ownPlaces[written.place]?.site ?? null;
  // #1668: a form's read: its includer records `opaque`
  return yield {
    key: joinParts("fn", written.place, ...written.path),
    kind: "contract",
    file: site?.file ?? -1,
    offset: site?.start ?? -1,
    make: () => nullsAt(contract, written),
  };
}

/** `null` where a button written at a path surely gives it, none where none does, and an unknown where one may. */
function* nullsAt(contract: Contract, written: WrittenSource): Work<Item[]> {
  const { program } = contract.pass;
  const waiting: WrittenSource[] = [written];
  const met = new Map<IndexNode, boolean>();
  let unknown = false;
  for (let next = waiting.pop(); next !== undefined; next = waiting.pop()) {
    let node = contract.literalIndex(next.place).root;
    let depth = 0;
    for (; depth < next.path.length; depth += 1) {
      const below = node.children.get(next.path[depth]!);
      if (below === undefined) break;
      node = below;
    }
    program.work.charge("invSteps");
    const rest = next.path.slice(depth);
    const before = met.get(node);
    if (before !== undefined) {
      // (met again on the way to another path below it)
      if (before || rest.length > 0) unknown = true;
      continue;
    }
    met.set(node, rest.length > 0);
    if (rest.length === 0 && node.terms.has("null")) return [makeItem("null")];
    if (node.others.length > 0 || node.reference) unknown = true;
    for (const { value } of node.exact) {
      program.work.charge("invSteps");
      const source = yield* writtenSource(contract, value, rest);
      // #1668: a form's read: its includer records `opaque`
      const nulls = source === null ? null : yield* writtenNulls(contract, source);
      if (nulls === null || nulls.some((item) => item.tag === "unknown")) unknown = true;
      else if (nulls.length > 0) return [makeItem("null")];
    }
    if (rest.length > 0) {
      if (node.exact.length === 0) unknown = true;
      continue;
    }
    for (const { selected } of node.objects?.list ?? []) {
      program.work.charge("invSteps");
      if (selected?.type.kind === "ref") waiting.push({ place: selected.type.place, path: [] });
      else unknown = true;
    }
  }
  return unknown ? [unknownItem(REASON.external)] : [];
}

/** The values of each pass that a store after they were built may have changed, or a part of them. */
const CHANGED = retainedModule<Contract, ReadonlySet<PlaceId>>("option-edits.CHANGED", "weakMap");

/**
 * Found in one walk of the graph, whatever the order of the stores: on from each store that is no declaration, a removal
 * and a clear included, to what holds the value, each copy and each read or result of it.
 */
function changedValues(contract: Contract): ReadonlySet<PlaceId> {
  const known = CHANGED().get(contract);
  if (known !== undefined) return known;
  const { program, definitions } = contract.pass;
  const changed = Retained.set<PlaceId>("option-edits.CHANGED[]");
  CHANGED().set(contract, changed);
  const waiting: PlaceId[] = [];
  for (const d of definitions.storeDefs) {
    program.work.charge("invSteps");
    if (d.kind === "weaken" || d.kind === "clear") waiting.push(d.place);
    else if (d.kind === "whole" && d !== definitions.declOf.get(d.place)) waiting.push(d.place);
  }
  if (waiting.length === 0) return changed;
  const results = new Map<PlaceId, PlaceId[]>();
  for (const c of program.constraints) {
    program.work.charge("invSteps");
    if (c.kind !== "operation" || c.receiver === null) continue;
    const of = results.get(c.receiver);
    if (of === undefined) results.set(c.receiver, [c.result]);
    else of.push(c.result);
  }
  for (let place = waiting.pop(); place !== undefined; place = waiting.pop()) {
    program.work.charge("invSteps");
    if (changed.has(place)) continue;
    changed.add(place);
    const owner = program.cellOwner.get(place)?.owner;
    if (owner !== undefined) waiting.push(owner);
    for (const result of results.get(place) ?? []) waiting.push(result);
    for (const d of definitions.byValue.get(place) ?? []) {
      program.work.charge("invSteps");
      waiting.push(d.place);
    }
    for (const use of program.consumersOf.get(place) ?? []) {
      program.work.charge("invSteps");
      if (use.kind === "read") waiting.push(use.occurrence);
      else if (use.kind === "access") waiting.push(use.step.into);
      else if (use.kind === "operand") waiting.push(use.operation.result);
      else if (use.kind === "part") waiting.push(use.result);
    }
  }
  return changed;
}
