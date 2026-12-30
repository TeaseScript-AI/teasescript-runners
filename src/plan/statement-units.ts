import type { FlowEdge, PlanControlFlow } from "./control-flow.js";
import { instructionDrawFacts } from "./instruction-draws.js";

// An author's unit in a session of generated code (#3027, step 6): what a statement stop or a unit row of the Debug form
// stands before.

/**
 * The unit a position starts, a statement stop's or a unit row's, when the instruction it stands before can draw: that
 * instruction alone, so that the state at the position is the state before it (#3027). A
 * draw of an instruction no position stands before is no unit's.
 */
export interface StatementUnit {
  /** The drawing instruction, the position's own. */
  readonly instruction: number;
  /**
   * Whether a timer's next round drawn while the unit runs is the unit's: the drawing instruction may draw by what its
   * effects say (`drawsByEffect`, which counts every draw as a possible round), and no other instruction the region can
   * run before its next position may.
   */
  readonly rounds: boolean;
  /**
   * Whether undoing it takes a copy of the session's state: the drawing instruction may change state before a draw of
   * its own (`mayChangeBeforeDraw`). Otherwise the counters, the frame's place and slots and the registry's length do.
   */
  readonly copy: boolean;
}

/** The ways a region takes itself; the others leave it for the driver (a call, a transfer, a return, the end). */
const OWN_WAYS: ReadonlySet<FlowEdge["kind"]> = new Set<FlowEdge["kind"]>([
  "next",
  "true",
  "false",
  "jump",
  "iterate",
  "exhausted",
  "continue",
  "break",
  "supplied",
  "omitted",
]);

/** A statement stop's mark, with its phase, or a unit row, before the instruction it stands at. */
export interface UnitPosition {
  readonly instruction: number;
  readonly phase?: "statement" | "test" | "entry" | "round";
}

/**
 * The unit of each of `positions`, every mark and unit row of a debug build of `flow`'s plan; `null` at a loop's round
 * stop and where the position's instruction cannot draw.
 */
export function statementUnits(
  flow: PlanControlFlow,
  positions: readonly UnitPosition[],
): readonly (StatementUnit | null)[] {
  const stops = new Set(positions.map((position) => position.instruction));
  const facts = new Map<number, ReturnType<typeof instructionDrawFacts>>();
  const factsOf = (index: number): ReturnType<typeof instructionDrawFacts> => {
    let fact = facts.get(index);
    if (fact === undefined)
      facts.set(index, (fact = instructionDrawFacts(flow.plan.instructions[index]!)));
    return fact;
  };
  return Object.freeze(
    positions.map(({ instruction: start, phase }): StatementUnit | null => {
      // A round's arrival at its loop runs the next round's advance, which draws nothing: a `for` source and a `repeat`
      // count are drawn once, after the loop's entry mark, and a `while` has a test mark instead.
      if (phase === "round" || !factsOf(start).draws) return null;
      // What the region can run before it reaches another position or hands over to the driver: a timer's round is the
      // unit's only where none of that but the position's own instruction can draw one.
      const reached = new Set<number>([start]);
      const work = [start];
      while (work.length > 0) {
        const at = work.pop()!;
        for (const { edge, target } of flow.successors(at)) {
          if (target === null || !OWN_WAYS.has(edge.kind)) continue;
          if (stops.has(target) || reached.has(target)) continue;
          reached.add(target);
          work.push(target);
        }
      }
      const own = factsOf(start);
      return Object.freeze({
        instruction: start,
        rounds:
          own.rounds && [...reached].every((index) => index === start || !factsOf(index).rounds),
        copy: own.changesBeforeDraw,
      });
    }),
  );
}
