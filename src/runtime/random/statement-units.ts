import { byFrame, type DebugPlace, type ResumePlace } from "../../plan/instruction-places.js";
import { PlanControlFlow, type FlowEdge } from "../../plan/control-flow.js";
import type { InstructionPlan } from "../../plan/model.js";
import type { DebugMarks } from "../chain/debug-marks.js";
import type { RandomDrawKind } from "./random-kinds.js";
import { instructionDrawFacts } from "./random-control.js";

// An author's unit in a session of generated code (#3027, step 6): what a statement stop or a unit row of the Debug form
// stands before. The one rule for which draws of such a unit may pause, and what undoing it takes.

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

const known = new WeakMap<DebugMarks, readonly (StatementUnit | null)[]>();

/**
 * The unit of each position of `debug`, a debug build of `plan`'s marks and unit rows, by its index (`positionAt`,
 * `rowPosition`); `null` at a loop's round stop and where the position's instruction cannot draw.
 */
export function statementUnits(
  plan: InstructionPlan,
  debug: DebugMarks,
): readonly (StatementUnit | null)[] {
  let units = known.get(debug);
  if (units !== undefined) return units;
  const flow = new PlanControlFlow(plan);
  const positions = [
    ...debug.marks,
    ...debug.units.map(({ instruction }) => ({ instruction, phase: "unit" })),
  ];
  const stops = new Set(positions.map((position) => position.instruction));
  const facts = new Map<number, ReturnType<typeof instructionDrawFacts>>();
  const factsOf = (index: number): ReturnType<typeof instructionDrawFacts> => {
    let fact = facts.get(index);
    if (fact === undefined) facts.set(index, (fact = instructionDrawFacts(plan, index)));
    return fact;
  };
  units = Object.freeze(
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
  known.set(debug, units);
  return units;
}

// A position's index: a mark's is its own, a unit row's follows the marks.

/** The index in `statementUnits` of unit row `row`. */
export function rowPosition(debug: DebugMarks, row: number): number {
  return debug.marks.length + row;
}

/** The index in `statementUnits` of the position at a frame's `place`, a mark's or a unit row's; else `undefined`. */
export function positionAt(debug: DebugMarks, place: ResumePlace | DebugPlace): number | undefined {
  const mark = byFrame(debug.byPlace).get(place);
  if (mark !== undefined) return mark;
  const row = byFrame(debug.unitsByPlace).get(place);
  return row === undefined ? undefined : rowPosition(debug, row);
}

/**
 * The position before a session's first instruction, `main.tease`'s first mark where no startup runs before it: the one
 * place a session's first unit can begin with nothing run (#4637); else `undefined`.
 */
export function firstPosition(plan: InstructionPlan, debug: DebugMarks): number | undefined {
  const start = plan.files[0]!.startInstruction;
  const mark = debug.marks.findIndex((row) => row.instruction === start);
  return mark < 0 ? undefined : mark;
}

/**
 * Whether `unit` admits a draw of `kind` made while instruction `instruction` runs: one of the unit's own instruction,
 * or a timer's round where the unit can draw one (`rounds`). The one rule for which draws of an author's unit may pause.
 */
export function unitAdmits(
  unit: StatementUnit,
  instruction: number,
  kind: RandomDrawKind,
): boolean {
  return kind === "timerRepeat" ? unit.rounds : instruction === unit.instruction;
}
