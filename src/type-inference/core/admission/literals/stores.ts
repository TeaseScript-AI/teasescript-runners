// A literal's stores at a step, and where an error inside one sits.
import type { PlaceId, SourceSite } from "../../../graph.js";
import type { Admission } from "../../admission.js";
import { operandsOf } from "../../carriers.js";
import type { Steps } from "../../contract/key-ids.js";
import { type Definition, sortCost } from "../../definitions.js";
import type { FlowNode } from "../../flow-graph.js";
import type { Item } from "../../items.js";
import { projectionKind, propertyName } from "../../program.js";

/**
 * A literal value's stores at one step, in evaluation order: a property's one store, a collection's every element, a
 * dict's values among them (its `element`, as its type has them). Every walk of a literal's children asks here with its
 * path's own step, so the step that reaches a child is read in this one place.
 */
export function literalChildren(admission: Admission, value: PlaceId, step: string): Definition[] {
  const { program, definitions } = admission.pass;
  const out: Definition[] = [];
  for (const has of program.hasOf.get(value) ?? []) {
    const term = admission.termAt(has.type, step);
    if (term?.kind === "ref")
      for (const d of definitions.cellDefs.get(term.place) ?? []) out.push(d);
  }
  program.work.charge("checks", sortCost(out.length));
  return out.sort(
    (a, b) =>
      (program.ownPlaces[a.value!]?.site?.start ?? 0) -
      (program.ownPlaces[b.value!]?.site?.start ?? 0),
  );
}

/**
 * What a projected value reads: the place below its property selections, names outermost first (`keyed`: as keys spell
 * them); a selection written on a record literal (`({box: a}).box`) read through its evaluated cell, found by its key,
 * the last where V30 §15's refused name is given twice (report 56032 clause 1). `literal` where it went through one;
 * null where a selection is not of a property.
 */
export function selectedRead(
  admission: Admission,
  value: PlaceId,
): {
  readonly at: PlaceId;
  readonly select: string[];
  readonly keyed: string[];
  readonly literal: boolean;
} | null {
  const { program } = admission.pass;
  const steps: string[] = [];
  const keyed: string[] = [];
  let at = value;
  let literal = false;
  for (;;) {
    for (let projection = program.projOf.get(at); projection !== undefined;) {
      program.work.charge("indexSteps");
      if (projectionKind(projection.step) !== "property") return null;
      steps.push(propertyName(projection.step.stored));
      keyed.push(projection.step.stored);
      at = projection.owner;
      projection = program.projOf.get(at);
    }
    const place = program.ownPlaces[at];
    if (steps.length === 0 || place?.kind.kind !== "value" || place.kind.node !== "objectLiteral")
      break;
    const cell = literalChildren(admission, at, keyed.at(-1)!).at(-1)?.value;
    if (cell === undefined) break;
    steps.pop();
    keyed.pop();
    at = cell;
    literal = true;
  }
  return { at, select: steps.reverse(), keyed: keyed.reverse(), literal };
}

/**
 * an error for a contribution inside literals sits at the innermost offending expression: the stored value
 * walked along the path through record fields, collection elements and dict values, in evaluation order, to the first
 * value at the path's end whose own items offend. `landing`: also through each fallback and default that lands where the
 * value does, as `landsIn` climbs them (V30 §18).
 */
export function offendingAt(
  admission: Admission,
  d: Definition,
  at: Steps,
  leaf: (items: readonly Item[]) => boolean,
  landing: boolean,
): Definition | null {
  const { program, definitions } = admission.pass;
  const pending: [PlaceId, FlowNode, number][] = [[d.value!, d.node, 0]];
  while (pending.length > 0) {
    const [value, node, index] = pending.pop()!;
    if (landing)
      for (const { operand } of operandsOf(program, value).toReversed()) {
        program.work.charge("checks");
        if (definitions.fallbackOf.get(operand) === value) pending.push([operand, node, index]);
      }
    const children = literalChildren(admission, value, at.at(index)!);
    if (index + 1 === at.length) {
      for (const child of children) {
        program.work.charge("checks");
        if (leaf(admission.items(child.value!, child.node ?? node, []))) return child;
      }
    } else
      for (let position = children.length - 1; position >= 0; position -= 1)
        pending.push([children[position]!.value!, children[position]!.node ?? node, index + 1]);
  }
  return null;
}

/** The site of an error for a store's contribution: the innermost offending expression inside literals, else the store's. */
export function siteAt(
  admission: Admission,
  d: Definition,
  at: Steps,
  leaf: (items: readonly Item[]) => boolean,
): SourceSite {
  const found =
    at.length > 0 && d.kind === "whole" ? offendingAt(admission, d, at, leaf, false) : null;
  return found === null ? d.site : (admission.pass.program.place(found.value!).site ?? d.site);
}

/** A literal value's stores at one step: a property's one store, a collection's every element. */
export function storesAt(
  admission: Admission,
  value: PlaceId,
  step: string,
): readonly Definition[] {
  const { program, definitions } = admission.pass;
  for (const has of program.hasOf.get(value) ?? []) {
    const at = admission.termAt(has.type, step);
    if (at?.kind === "ref") return definitions.cellDefs.get(at.place) ?? [];
  }
  return [];
}
