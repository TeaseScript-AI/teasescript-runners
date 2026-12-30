import { byFrame, type DebugPlace, type ResumePlace } from "../../plan/instruction-places.js";
import type { ProgramFacts } from "../../plan/program-facts.js";
import type { StatementUnit } from "../../plan/statement-units.js";
import type { DebugMarks } from "../chain/debug-marks.js";
import type { RandomDrawKind } from "./random-kinds.js";

// An author's unit in a session of generated code (`StatementUnit`): the one rule for which of its draws may pause, and
// where one starts.

/** The unit that position `position` of `debug` starts, or `null`. */
export function unitOf(debug: DebugMarks, position: number): StatementUnit | null {
  return debug.starts[position] ?? null;
}

// A position's index: a mark's is its own, a unit row's follows the marks.

/** The index of unit row `row`'s position. */
export function rowPosition(debug: DebugMarks, row: number): number {
  return debug.marks.length + row;
}

/** The index of the position at a frame's `place`, a mark's or a unit row's; else `undefined`. */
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
export function firstPosition(facts: ProgramFacts, debug: DebugMarks): number | undefined {
  const start = facts.files[0]!.startInstruction;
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
