/** Goes through ways, whatever can run of them. */
import type { Sides, Step, Turn, Way } from "./graph.js";

/** The ways that a turn holds, in the order of the source. */
export function waysIn(turn: Turn): readonly Way[] {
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
export function eachTurn(way: Way, take: (turn: Turn) => void): void {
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
