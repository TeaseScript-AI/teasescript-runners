/**
 * The variables of which it matters which value stands in them at a line, for what comes in there is not all of one
 * side: `null` and a text, the sides of a written union, or a value from outside. Every other one holds the same from
 * its first line on.
 */
import { changedBy, variablesIn } from "../changes.js";
import { isChoice } from "../fitting.js";
import type { Body, Script, Step, Variable } from "../graph.js";
import type { Kinds } from "../kinds.js";

/** `asked` are the ones that can be left empty, which the pass for the kinds follows as well. */
export function followedOf(script: Script, asked: ReadonlySet<Variable>): Set<Variable> {
  const { bodies, variables } = script;
  const changes = new Map<Variable, number>();
  const returns = new Set<Body>();
  const open = new Set(asked);
  const isMore = (own: Kinds): boolean => own.isOpen || own.has("null") || isChoice(own);
  for (const each of variables)
    if (each.parameter !== null || (each.written !== null && isMore(each.written.kinds)))
      open.add(each);
  // DEPTH: an `otherwise` in another one, which the parser bounds.
  const canBeMore = (step: Step | null): boolean => {
    switch (step?.kind) {
      case "host":
      case "part":
      case "ask":
        return true;
      case "known":
        return step.row.isOutside || step.row.waits || step.row.other !== null;
      case "read":
        return open.has(step.variable);
      case "either":
        return canBeMore(step.other) || canBeMore(step.of);
      case "call":
        return returns.has(step.callee);
      default:
        return false;
    }
  };
  for (let before = -1; before !== open.size + returns.size;) {
    before = open.size + returns.size;
    for (const body of bodies)
      for (const step of body.steps)
        if (step.kind === "return" && canBeMore(step.value)) returns.add(body);
        else if (step.kind === "store" && canBeMore(step.value)) open.add(step.variable);
  }
  for (const { steps } of bodies)
    for (const step of steps) {
      const changed = changedBy(step)?.variable;
      if (changed !== undefined) changes.set(changed, (changes.get(changed) ?? 0) + 1);
    }
  // (what has one store holds what that brings; a parameter starts with what a call gives it)
  const isMoved = (each: Variable): boolean =>
    (changes.get(each) ?? 0) + (each.parameter === null ? 0 : 1) > 1;
  return new Set(variables.filter((each) => asked.has(each) || (open.has(each) && isMoved(each))));
}

/** The variables of a file that a line can use before their own line has run: in what a line above it calls or shows. */
export function earlyOf(script: Script): ReadonlySet<Variable> {
  const reads = variablesIn(
    script,
    (step) => (step.kind === "read" && step.variable.owner.kind === "file" ? step.variable : null),
    true,
  );
  const starts = new Map<Variable, number>();
  for (const { stores } of script.variables)
    for (const store of stores)
      if (store.kind === "store" && store.isDeclaration) starts.set(store.variable, store.number);
  const early = new Set<Variable>();
  const first = new Set<Body>();
  for (const step of script.main.steps) {
    if (step.kind !== "call" && step.kind !== "show") continue;
    const to = step.kind === "call" ? step.callee : step.block;
    if (first.has(to)) continue;
    first.add(to);
    for (const each of reads.get(to)!)
      if (each.owner === script.main && (starts.get(each) ?? -1) > step.number) early.add(each);
  }
  return early;
}
