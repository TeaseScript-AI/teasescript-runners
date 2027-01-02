/**
 * The variables of which it matters what was put in before a read: those without a written type that some line can leave
 * empty. `null`, an empty list, what something is taken out of, or a copy of one of these (ADR 0044, rule 10).
 */
import { changedBy } from "../changes.js";
import { type Body, isCalled, type Script, type Step, type Variable } from "../graph.js";

export function askedOf({ bodies, variables }: Script): ReadonlySet<Variable> {
  const empty = new Set<Variable>();
  const results = new Set<Body>();
  for (const body of bodies) {
    const isSilent = !body.steps.some((step) => step.kind === "return" && step.value !== null);
    if (isCalled(body) && isSilent) results.add(body);
    for (const step of body.steps) {
      const changed = changedBy(step);
      if (changed?.how === "empties" || changed?.how === "takes") empty.add(changed.variable);
      for (const variable of takenFrom(step)) empty.add(variable);
    }
  }
  // DEPTH: a list literal, and an `otherwise`, in another one, which the parser bounds.
  const canBeEmpty = (step: Step | null): boolean => {
    switch (step?.kind) {
      case undefined:
      case "part":
        return true;
      case "literal":
        return step.value === null;
      case "list":
        return step.cells.every(canBeEmpty);
      case "read":
        return step.variable.parameter !== null || empty.has(step.variable);
      case "either":
        return canBeEmpty(step.other);
      case "call":
        return results.has(step.callee);
      default:
        return false;
    }
  };
  for (let before = -1; before !== empty.size + results.size;) {
    before = empty.size + results.size;
    for (const body of bodies)
      for (const step of body.steps)
        if (step.kind === "return" && canBeEmpty(step.value)) results.add(body);
        else if (step.kind === "store" && canBeEmpty(step.value)) empty.add(step.variable);
  }
  return new Set(
    variables.filter((each) => empty.has(each) && each.written === null && each.parameter === null),
  );
}
/** The variables of whose contents a part goes elsewhere: what stands in them at that line is asked (`cellOf`). */
function takenFrom(step: Step): readonly Variable[] {
  const given = step.kind === "store" ? [step.value] : step.kind === "call" ? step.args : [];
  const roots = given.flatMap((each) => (each?.kind === "part" ? [rootOf(each)] : []));
  const own = roots.flatMap((root) => (root.kind === "read" ? [root.variable] : []));
  if (step.kind !== "part" || step.of.kind !== "read") return own;
  const { stores, puts } = step.of.variable;
  const [store] = stores;
  const isWritten = stores.length === 1 && store?.kind === "store" && store.value.kind === "list";
  return isWritten && puts.length === 0 ? [...own, step.of.variable] : own;
}
/** What a part is a part of, however deep. */
export function rootOf(step: Step): Step {
  let root = step;
  while (root.kind === "part") root = root.of;
  return root;
}
