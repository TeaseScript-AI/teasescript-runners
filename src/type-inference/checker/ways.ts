/** Goes through ways, whatever can run of them. */
import type { Body, Sides, Step, Turn, Way } from "./graph.js";

/** The ways that a turn holds, in the order of the source. */
function waysIn(turn: Turn): readonly Way[] {
  switch (turn.kind) {
    case "fork":
      return [...turn.branches.flatMap(({ head, way }) => [head, way]), turn.last];
    case "loop":
      return [turn.head, turn.body];
    case "either":
      return [turn.way];
    case "logic":
      return waysOf(turn.step.sides);
    case "step":
    case "line":
    case "break":
    case "continue":
      return [];
  }
}
// DEPTH: conditions in conditions, which `compiler.checker-nesting` bounds.
const waysOf = (sides: Sides): readonly Way[] =>
  sides.kind === "plain"
    ? [sides.way]
    : sides.kind === "not"
      ? waysOf(sides.of)
      : sides.parts.flatMap(waysOf);

// DEPTH: ways in ways, which `compiler.checker-nesting` bounds.
function eachTurn(way: Way, take: (turn: Turn) => void): void {
  for (const turn of way) {
    take(turn);
    for (const own of waysIn(turn)) eachTurn(own, take);
  }
}
export function eachStep(way: Way, take: (step: Step) => void): void {
  eachTurn(way, (turn) => {
    if (turn.kind === "step") take(turn.step);
  });
}
/** Whether a `break` of the loop itself stands in its body. */
// DEPTH: forks in forks, which `compiler.checker-nesting` bounds.
export const breaksIn = (way: Way): boolean =>
  way.some(
    (turn) => turn.kind === "break" || (turn.kind === "fork" && waysIn(turn).some(breaksIn)),
  );

/**
 * Whether the text reaches the end of these lines: no test is weighed and no value is followed (V30 §17). Behind a
 * function that never comes back nothing is reached.
 */
// DEPTH: ways in ways, which `compiler.checker-nesting` bounds.
export const reachesEnd = (way: Way): boolean =>
  way.every((turn) => {
    switch (turn.kind) {
      case "step": {
        const { step } = turn;
        if (step.kind === "call") return comesBack(step.callee);
        return step.kind !== "return" && step.kind !== "exit";
      }
      case "fork":
        return (
          turn.branches.every(({ head }) => reachesEnd(head)) &&
          (reachesEnd(turn.last) || turn.branches.some((branch) => reachesEnd(branch.way)))
        );
      case "loop":
        return reachesEnd(turn.head) && (turn.runs !== "endlessly" || breaksIn(turn.body));
      case "break":
      case "continue":
        return false;
      case "line":
      case "logic":
      case "either":
        return true;
    }
  });
const back = new WeakMap<Body, boolean>();
/** Whether the lines behind a call of it are reached. A function that calls itself counts as one that comes back. */
function comesBack(body: Body): boolean {
  let own = back.get(body);
  if (own === undefined) {
    back.set(body, true);
    own = body.steps.some(({ kind }) => kind === "return") || reachesEnd(body.way);
    back.set(body, own);
  }
  return own;
}
