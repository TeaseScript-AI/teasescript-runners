// A literal element's kinds where its value's items hold no definite kind (#2266).
import type { PlaceId, SourceSite } from "../../../graph.js";
import type { Admission } from "../../admission.js";
import { stepsRest, type Rest } from "../../contract/key-ids.js";
import { withoutEmpty } from "../../exact-path.js";
import type { FlowNode } from "../../flow-graph.js";
import { REASON, type ItemTag } from "../../items.js";
import { fallbackSelection } from "../../values.js";
import { deciding } from "../kinds.js";
import type { Inheriting } from "../model.js";
import type { CellAnswer } from "./cell.js";
import { storesAt } from "./stores.js";

/**
 * What a value's evidence gives at a path (`decidedKinds`): its kinds there, whether it may be `null`, and per kind the
 * first expression that supplied it (`sites`, in evaluation order); `open` where a reached arm decides nothing that a
 * checked place could name; `stopped` where a stop left a nested cell undecided.
 */
export type Evidence =
  | {
      readonly kind: "kinds";
      readonly tags: readonly ItemTag[];
      readonly nullable: boolean;
      readonly sites: ReadonlyMap<ItemTag, SourceSite>;
    }
  | { readonly kind: "open" }
  | { readonly kind: "stopped" };

/**
 * The selection facts an evaluation shares across its paths (r4-485): each `otherwise` operand's whole value, and each
 * reached `otherwise`'s arms in evaluation order, an `otherwise` among them expanded; read once between the solver's
 * forgets (`forgets`, emptied at the next), whatever the path.
 */
export interface Selection {
  forgets: number;
  readonly wholes: Map<PlaceId, Whole>;
  readonly arms: Map<PlaceId, readonly PlaceId[]>;
}

export const selection = (admission: Admission): Selection => ({
  forgets: admission.pass.solver.forgets,
  wholes: new Map(),
  arms: new Map(),
});

/**
 * The kinds `value` decides at `path` where its items hold none (r4-485), one walk over the arms it reaches: an
 * `otherwise`'s by its left's whole value (`operandWhole`); a reached literal's by its one store at the path's next
 * step, or by its own cell there where it has more (`nested`); any other's, a variable's read included, by its items
 * there, then a read of outside data by its place's decision (`armOf`). An open arm leaves the value open.
 */
export function* decidedKinds(
  admission: Admission,
  value: PlaceId,
  node: FlowNode,
  path: readonly string[],
  nested: (literal: PlaceId, node: FlowNode, path: readonly string[]) => Inheriting<CellAnswer>,
  shared: Selection = selection(admission),
): Inheriting<Evidence> {
  const { program } = admission.pass;
  const kinds = new Set<ItemTag>();
  const sites = new Map<ItemTag, SourceSite>();
  let nullable = false;
  // (the reached values left to read, each with its node, the depth of the path's step it reads next and the
  // expression that supplies it: the value, else the literal's store it was reached by; an `otherwise`'s left on top,
  // so arms are read in evaluation order)
  const pending: [PlaceId, FlowNode, number, PlaceId][] = [[value, node, 0, value]];
  while (pending.length > 0) {
    program.work.charge("checks");
    const [at, from, depth, supplier] = pending.pop()!;
    if (program.opOf.get(at)?.kind === "fallback") {
      const arms = yield* reachedArms(admission, at, from, shared);
      for (let index = arms.length - 1; index >= 0; index -= 1)
        pending.push([arms[index]!, from, depth, supplier]);
      continue;
    }
    // (a literal's stores at the path's next step: one, a property or a singleton's element, read on at the step
    // below; more, the literal's own cell there, through its body's index)
    // (a read of a variable ends the walk at its occurrence: the stores are its literal's, not its own)
    const stores =
      depth < path.length && program.occurrenceOf.get(at) === undefined
        ? storesAt(admission, at, path[depth]!)
        : [];
    const one = stores.length === 1 ? stores[0]!.value : undefined;
    if (one !== undefined) {
      pending.push([one, stores[0]!.node ?? from, depth + 1, one]);
      continue;
    }
    const below = path.slice(depth);
    const found =
      stores.length > 1
        ? evidenceOfCell(yield* nested(at, from, below))
        : armOf(admission, at, from, stepsRest(below), below);
    if (found.kind !== "kinds") return found;
    const site = found.sites.values().next().value ?? program.place(supplier).site;
    for (const tag of found.tags) {
      kinds.add(tag);
      if (site !== null && !sites.has(tag)) sites.set(tag, site);
    }
    nullable ||= found.nullable;
  }
  return { kind: "kinds", tags: [...kinds], nullable, sites };
}

/** An `otherwise` operand's whole value: whether it may hold a value other than `null`, and whether it may be `null`. */
export interface Whole {
  readonly value: boolean;
  readonly nullable: boolean;
}

/**
 * An `otherwise`'s reached arms in evaluation order, none an `otherwise` (`Selection`): its left where the left's
 * whole value may hold one, its right where that may be `null`; once a selection.
 */
function* reachedArms(
  admission: Admission,
  value: PlaceId,
  node: FlowNode,
  shared: Selection,
): Inheriting<readonly PlaceId[]> {
  const { program, solver } = admission.pass;
  if (shared.forgets !== solver.forgets) {
    shared.wholes.clear();
    shared.arms.clear();
    shared.forgets = solver.forgets;
  }
  const known = shared.arms.get(value);
  if (known !== undefined) return known;
  const arms: PlaceId[] = [];
  const stack: PlaceId[] = [value];
  while (stack.length > 0) {
    program.work.charge("checks");
    const at = stack.pop()!;
    const op = program.opOf.get(at);
    if (op?.kind !== "fallback") {
      arms.push(at);
      continue;
    }
    const left = yield* operandWhole(
      admission,
      op.left,
      program.exprAt(op.site) ?? node,
      shared.wholes,
    );
    if (left.nullable) stack.push(op.right);
    if (left.value) stack.push(op.left);
  }
  shared.arms.set(value, arms);
  return arms;
}

/**
 * An operand's whole value (`Whole`), as its `otherwise` selects by it: an `otherwise`'s by its reached arms, its left's
 * value and its right's where the left may be `null`; any other's by its items at its node (`fallbackSelection`), a
 * checked read of outside data by its place's decision. Inner operands first, on an explicit stack, each once.
 */
function* operandWhole(
  admission: Admission,
  value: PlaceId,
  node: FlowNode,
  wholes: Map<PlaceId, Whole>,
): Inheriting<Whole> {
  const { program, values } = admission.pass;
  const stack: [PlaceId, FlowNode][] = [[value, node]];
  while (stack.length > 0) {
    program.work.charge("checks");
    const [at, from] = stack.at(-1)!;
    if (wholes.has(at)) {
      stack.pop();
      continue;
    }
    const op = program.opOf.get(at);
    if (op?.kind === "fallback") {
      const evaluated = program.exprAt(op.site) ?? from;
      const left = wholes.get(op.left);
      if (left === undefined) {
        stack.push([op.left, evaluated]);
        continue;
      }
      const right = left.nullable ? wholes.get(op.right) : { value: false, nullable: false };
      if (right === undefined) {
        stack.push([op.right, evaluated]);
        continue;
      }
      wholes.set(at, { value: left.value || right.value, nullable: right.nullable });
      stack.pop();
      continue;
    }
    const items = withoutEmpty(yield* admission.runRead(() => values.valueItems(at, from, [])));
    let { left: held, fallback: absent } = fallbackSelection(items);
    // (outside data a checked read decides: its place's decision, which checks every store into it)
    const binding = program.occurrenceOf.get(at);
    if (
      binding !== undefined &&
      items.some((item) => item.tag === "unknown" && (item.reasons & REASON.external) !== 0)
    ) {
      const tags = admission.admitted(binding, []);
      if (tags.length > 0 && !tags.includes("unknown")) {
        held = tags.some((tag) => tag !== "null");
        absent = tags.includes("null") || items.some((item) => item.tag === "null");
      }
    }
    wholes.set(at, { value: held, nullable: absent });
    stack.pop();
  }
  return wholes.get(value)!;
}

/**
 * A read's evidence at `path` where it is neither an `otherwise` nor a literal with stores there (`decidedKinds`' leaf,
 * asked without its walk): its items, then its place's decision; each kind supplied by the read.
 */
export function leafKinds(
  admission: Admission,
  value: PlaceId,
  node: FlowNode,
  path: readonly string[],
): Evidence {
  const found = armOf(admission, value, node, stepsRest(path), path);
  const site = admission.pass.program.place(value).site;
  if (found.kind !== "kinds" || site === null) return found;
  return { ...found, sites: new Map(found.tags.map((tag) => [tag, site])) };
}

/**
 * A reached literal's evidence by its cell at the path: a fit's kinds, a conflict's earliest kinds (the nested
 * literal's own check rejects the rest), none where no element stands there, open where an open one does.
 */
function evidenceOfCell(answer: CellAnswer): Evidence {
  const at = (
    site: SourceSite | null,
    tags: readonly ItemTag[],
  ): ReadonlyMap<ItemTag, SourceSite> =>
    new Map(site === null ? [] : tags.map((tag) => [tag, site]));
  switch (answer.kind) {
    case "stopped":
      return answer;
    case "none":
      return answer.host
        ? { kind: "open" }
        : { kind: "kinds", tags: [], nullable: answer.nullable, sites: new Map() };
    case "fit":
      return answer.tags.includes("unknown")
        ? { kind: "open" }
        : {
            kind: "kinds",
            tags: answer.tags,
            nullable: answer.nullable,
            sites: at(answer.site, answer.tags),
          };
    case "conflict":
      return {
        kind: "kinds",
        tags: answer.earliest.tags,
        nullable: answer.nullable,
        sites: at(answer.earliest.site, answer.earliest.tags),
      };
  }
}

/**
 * An arm's evidence: its items' definite kinds; a read whose items hold outside data's unknown, its place's decision,
 * which checks every store into the place; `open` where it is open (an unknown no decision names, or a place every
 * kind fits). `null` and emptiness alone decide nothing.
 */
function armOf(
  admission: Admission,
  value: PlaceId,
  node: FlowNode,
  rest: Rest,
  path: readonly string[],
): Evidence {
  const items = admission.items(value, node, rest);
  const nullable = items.some((item) => item.tag === "null");
  const own = deciding(items).map((item) => item.tag);
  if (own.length > 0) return { kind: "kinds", tags: own, nullable, sites: new Map() };
  const unknown = items.filter((item) => item.tag === "unknown");
  if (unknown.length === 0) return { kind: "kinds", tags: [], nullable, sites: new Map() };
  const binding = admission.pass.program.occurrenceOf.get(value);
  if (binding === undefined || unknown.some((item) => (item.reasons & REASON.external) === 0))
    return { kind: "open" };
  const tags = admission.admitted(binding, path);
  if (tags.length === 0 || tags.includes("unknown")) return { kind: "open" };
  return {
    kind: "kinds",
    tags: tags.filter((tag) => tag !== "null"),
    nullable: tags.includes("null"),
    sites: new Map(),
  };
}
