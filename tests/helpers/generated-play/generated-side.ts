import type { ActionCompletionOptions } from "../../../src/runtime/operations/complete-action.js";
import type { UnadmittedOutcome } from "../../../src/runtime/entries/unadmitted.js";
import type { SideRecord } from "./record.js";

/** A media progress report as `observeTime` takes it. */
export interface MediaProgressReport {
  readonly mediaId: number;
  readonly segment: number;
  readonly progressMs: number;
}

/**
 * What an operation gave: its events and semantic outcome (`null` for `run`); on the generated side, `unadmitted` when
 * generated code reached a form the generator does not admit yet, which ended the session, its events those before it.
 */
export interface OperationResult<Event = unknown> {
  readonly events: readonly Event[];
  readonly outcome: unknown;
  readonly unadmitted?: UnadmittedOutcome;
}

/**
 * The session operations a play uses, and the state after them in today's snapshot shape: generated code's, through
 * `waitingSide`.
 */
export interface ComparedSession<Event = unknown> {
  run(): OperationResult<Event>;
  observeTime(nowMs: number, reports: readonly MediaProgressReport[]): OperationResult<Event>;
  completeAction(request: unknown, options: ActionCompletionOptions): OperationResult<Event>;
  updateInteraction(request: unknown): OperationResult<Event>;
  reportMediaLoad(mediaId: number, report: unknown): OperationResult<Event>;
  pressPermanentButton(buttonId: number): OperationResult<Event>;
  state(): Pick<SideRecord, "snapshot" | "interrupt">;
  /** The session's `callStack()`. */
  calls?(): readonly unknown[];
}
