/** What a step does to a variable, and where a block may run: the one place that says it of each kind of step. */
import type { Body, Put, Script, Step, Variable } from "./graph.js";

/**
 * `whole`: another value stands there. `part`: something goes in. `empties`: nothing is left in it. `takes`: something
 * goes out, or may, so that nobody knows whether anything is left.
 */
export type Change = "whole" | "part" | "empties" | "takes";
export interface Changed {
  readonly variable: Variable;
  readonly how: Change;
}
export function changedBy(step: Step): Changed | null {
  switch (step.kind) {
    case "store":
    case "each":
      return { variable: step.variable, how: "whole" };
    case "put":
      return step.variable === null ? null : { variable: step.variable, how: "part" };
    case "known": {
      const [of] = step.inputs;
      if (of?.kind !== "read") return null;
      const { change } = step.row;
      if (change === "clears") return { variable: of.variable, how: "empties" };
      return change === "takes" || change === "mayTake"
        ? { variable: of.variable, how: "takes" }
        : null;
    }
    default:
      return null;
  }
}
/** Whether the collection of a `put` surely has something in it then: a list that is added whole may be empty. */
export const putsItem = (step: Put): boolean => step.how !== "addAll" && step.depth === 1;

/** Whether the script waits at this step, so that a block may run; one may also run at the line that starts it (rule 8). */
export function isPause(step: Step): boolean {
  switch (step.kind) {
    case "ask":
    case "show":
    case "stir":
      return true;
    case "say":
      return !step.isInstant;
    case "wait":
      return !step.isNothing;
    default:
      return false;
  }
}
/** The bodies that wait, or call one that does. */
export function waitingIn({ bodies }: Script): ReadonlySet<Body> {
  const all = new Set(bodies.filter(({ steps }) => steps.some(isPause)));
  for (const { runBy } of all)
    for (const { body, kind } of runBy) if (kind === "call") all.add(body);
  return all;
}

/** For each body the variables that `of` gives for a step in it, or in what it calls or, with `andShown`, shows. */
export function variablesIn(
  { bodies }: Script,
  of: (step: Step) => Variable | null,
  andShown: boolean,
): ReadonlyMap<Body, ReadonlySet<Variable>> {
  const all = new Map(bodies.map((body) => [body, new Set<Variable>()]));
  const todo: [Body, Variable][] = [];
  const add = (body: Body, variable: Variable): void => {
    const own = all.get(body)!;
    if (own.has(variable)) return;
    own.add(variable);
    todo.push([body, variable]);
  };
  for (const body of bodies)
    for (const step of body.steps) {
      const variable = of(step);
      if (variable !== null) add(body, variable);
    }
  for (let next = todo.pop(); next !== undefined; next = todo.pop())
    for (const by of next[0].runBy) if (andShown || by.kind === "call") add(by.body, next[1]);
  return all;
}
