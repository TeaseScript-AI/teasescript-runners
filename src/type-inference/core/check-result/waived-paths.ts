// A store's check without the paths a cycle of copies that takes a step owes none at
// (docs/specifications/type-inference-accepted-record/admission.md#r4-478): the admission's waiver
// (`consumers/stores/stepped-copies.ts`) applied where the plan is published, its warnings with it.

import type { SourceSite } from "../../graph.js";
import type { TypePlan, TypePropertyPlan } from "../../../plan/model.js";
import type { Answers } from "../answers.js";
import { propertyStep } from "../program.js";
import type { CoreDiagnostic, Obligation } from "../result.js";

/** The paths left out below one level of a plan: each step's paths below it, and whether a path ends at the step. */
interface Trie {
  readonly next: Map<string, Trie>;
  leaf: boolean;
  matched: boolean;
  /** At a path's end in a waiver: the obligations of the warnings it waives there. */
  obligations?: ReadonlySet<Obligation>;
}

const trie = (): Trie => ({ next: new Map(), leaf: false, matched: false });

function trieOf(
  paths: Iterable<{
    readonly path: readonly string[];
    readonly obligations?: ReadonlySet<Obligation>;
  }>,
): { root: Trie; leaves: Trie[] } {
  const root = trie();
  const leaves: Trie[] = [];
  for (const { path, obligations } of paths) {
    let at = root;
    for (const step of path) {
      let next = at.next.get(step);
      if (next === undefined) at.next.set(step, (next = trie()));
      at = next;
    }
    at.leaf = true;
    if (obligations !== undefined) at.obligations = obligations;
    leaves.push(at);
  }
  return { root, leaves };
}

/** A store diagnostic's relative destination path, from its rule's steps, or `null` if it has no store rule. */
export function pathOf(diagnostic: CoreDiagnostic): readonly string[] | null {
  if (!("rule" in diagnostic) || diagnostic.rule.rule !== "store") return null;
  return diagnostic.rule.steps.map((step) =>
    "property" in step ? propertyStep(step.property) : "element",
  );
}

/** Whether any waiver can stand in the analysis's answers: not after a stop or a stopped decision. */
export function waiversStand(answers: Answers): boolean {
  return (
    answers.budget.exhausted === null && !answers.budget.decisions.some(({ stopped }) => stopped)
  );
}

/**
 * The store at `site`'s waiver, where it stands in its site's published diagnostics `atSite` (and `waiversStand`): its
 * paths and the warnings it leaves out, those the certified store made there. None where a path has none of them, or
 * where another store diagnostic at the site has a destination path at or below a path (a diagnostic of another rule
 * carries no such path and stays published as it is). One walk of the waiver's trie a diagnostic.
 */
export function standingWaiver(
  answers: Answers,
  site: SourceSite,
  atSite: readonly CoreDiagnostic[],
): {
  readonly paths: readonly (readonly string[])[];
  readonly waived: readonly CoreDiagnostic[];
} | null {
  const waiver = answers.waiverAt(site);
  if (waiver === undefined) return null;
  const { root, leaves } = trieOf(waiver.paths.values());
  const waived: CoreDiagnostic[] = [];
  for (const diagnostic of atSite) {
    const path = pathOf(diagnostic);
    if (path === null) continue;
    let at: Trie | undefined = root;
    for (const [depth, step] of path.entries()) {
      at = at.next.get(step);
      if (at === undefined) break;
      // (below a waived path: a check the waiver does not stand for)
      if (at.leaf && depth < path.length - 1) return null;
    }
    if (at === undefined || !at.leaf) continue;
    if (diagnostic.class !== "warning-runtime-check" || !at.obligations!.has(diagnostic.obligation))
      return null;
    at.matched = true;
    waived.push(diagnostic);
  }
  if (!leaves.every((leaf) => leaf.matched)) return null;
  const paths: (readonly string[])[] = [];
  for (const { path } of waiver.paths.values()) paths.push(path);
  return { paths, waived };
}

/**
 * `plan` without the properties `paths` end at, each path a chain of property steps from its root, in one walk that
 * reads each property list it reaches once: only the objects along the paths are made again, every other part shared.
 * `null` where a path ends at no property of the plan (the waiver then stands for nothing it checks, and is not
 * applied).
 */
export function withoutPaths(
  plan: TypePlan,
  paths: readonly (readonly string[])[],
): TypePlan | null {
  const { root, leaves } = trieOf(paths.map((path) => ({ path })));
  // (an explicit stack over the plan's levels the paths reach, each level's new parts made after its children's: an
  // object's kept properties stand in `properties` from its one scan, a union's members in `members`, each part to
  // make again holding its old self at its kid's slot until it is made)
  interface Kid {
    readonly plan: TypePlan;
    readonly trie: Trie;
    readonly slot: number;
    readonly property: TypePropertyPlan | null;
  }
  interface Frame {
    readonly plan: TypePlan;
    readonly members: TypePlan[];
    readonly properties: TypePropertyPlan[];
    readonly kids: readonly Kid[];
    next: number;
  }
  const open = (at: TypePlan, below: Trie): Frame => {
    const kids: Kid[] = [];
    const members: TypePlan[] = [];
    const properties: TypePropertyPlan[] = [];
    if (at.kind === "union")
      for (const member of at.members) {
        kids.push({ plan: member, trie: below, slot: members.length, property: null });
        members.push(member);
      }
    else if (at.kind === "object")
      for (const property of at.properties) {
        const step = below.next.get(propertyStep(property.name));
        if (step === undefined) properties.push(property);
        else if (step.leaf) step.matched = true;
        else {
          kids.push({ plan: property.type, trie: step, slot: properties.length, property });
          properties.push(property);
        }
      }
    return { plan: at, members, properties, kids, next: 0 };
  };
  const stack: Frame[] = [open(plan, root)];
  let result: TypePlan | null = null;
  while (stack.length > 0) {
    const top = stack.at(-1)!;
    if (top.next < top.kids.length) {
      const kid = top.kids[top.next++]!;
      stack.push(open(kid.plan, kid.trie));
      continue;
    }
    stack.pop();
    const at = top.plan;
    const made: TypePlan =
      at.kind === "union"
        ? { ...at, members: top.members }
        : at.kind === "object"
          ? { ...at, properties: top.properties }
          : at;
    const parent = stack.at(-1);
    if (parent === undefined) result = made;
    else {
      const kid = parent.kids[parent.next - 1]!;
      if (kid.property === null) parent.members[kid.slot] = made;
      else parent.properties[kid.slot] = { ...kid.property, type: made };
    }
  }
  return leaves.every((leaf) => leaf.matched) ? result : null;
}
