import type { DebugPlace } from "../../plan/instruction-places.js";
import type { PlanSourceLocation } from "../../plan/model.js";
import type { ChainFrame, SlotValue } from "../chain/chain.js";

declare const statementStop: unique symbol;

/** What a region returns at a statement stop: the session's own value, recognized by identity. */
export type StatementStop = { readonly [statementStop]: true };

/**
 * The statement stops of a session of the debug form (ADR 0027 decision 3; #4082), `d` in `program(rt, d)`. At each
 * visit of mark `M` (its number in `DebugMarks.marks`, where a loop's row of the table gives two) a region calls `ask(M)` once, and at `true` returns `stop(fr, M, V())`
 * unchanged, `V()` its slots as `rt.save` takes them; at unit row `U` (`debug.units`, #3027), `unit` and `keep` alike.
 */
export interface StatementStops {
  /** Whether to stop at `mark`; it changes no state of the session that the play observes. */
  ask(mark: number): boolean;
  /**
   * Writes each index present in `values` into `frame.slots`, as `rt.save` does, sets `frame.place` to the mark's
   * `place`, and returns the session's stop. Entered again there, the region goes on after the mark without asking.
   */
  stop(frame: ChainFrame, mark: number, values: readonly SlotValue[]): StatementStop;
  /** Whether to stand at unit row `unit`; it changes no state of the session that the play observes. */
  unit(unit: number): boolean;
  /**
   * Stands the running frame at unit row `unit`, its slots `values`, and returns the session's stop; entered again
   * there, the region goes on after the row without asking.
   */
  keep(frame: ChainFrame, unit: number, values: readonly SlotValue[]): StatementStop;
}

/**
 * A mark, which a row of the debug form's table gives (`debug.marks`): where a stop stands, before a statement, before an `if`'s or a
 * `while`'s test, before a `repeat` or `for` loop's count or source (`entry`), or before each later round's admission
 * (`round`); the instruction it stands before (a round's: its `loopStart`); its span; and `place`, the negative address
 * a stop there saves, apart from every resume place.
 */
export interface DebugMarkRow {
  readonly phase: "statement" | "test" | "entry" | "round";
  readonly instruction: number;
  readonly span: PlanSourceLocation;
  readonly place: DebugPlace;
}

/**
 * What a unit row of the debug form's table gives (`debug.units`, #3027): `instruction`, one that can draw and that no mark stands
 * before at its position `4i + 1`, and `place`, `-1 - (4i + 1)`, the negative address of that position, a mark's.
 */
export interface DebugUnitRow {
  readonly instruction: number;
  readonly place: DebugPlace;
}
