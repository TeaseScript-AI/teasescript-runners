import type { PlanSourceLocation } from "../../plan/model.js";
import { copySpan } from "../../plan/source-location.js";
import type { RuntimeErrorInfo } from "../errors.js";
import type { ExitEvent, RuntimeFailureEvent } from "../events.js";
import type { RuntimeSnapshot } from "../snapshot/state.js";
import {
  type ActionKind,
  owedCompletionEvents,
  type OwingState,
  type ParkedActions,
  takeSequenceOwing,
} from "./support.js";

// How a session ends, by `exit` or by a fault, on the fields every session's state shares: a runtime snapshot's and a
// session of generated code's. What each keeps of its own position is the caller's.

/** The fields a session's end changes. */
type EndingState = OwingState &
  Pick<
    RuntimeSnapshot,
    | "status"
    | "failure"
    | "nextEventSequence"
    | "defaultSpeaker"
    | "contextualSpeaker"
    | "cameraView"
  > & {
    foregroundAction: ActionKind;
    readonly backgroundActions: { length: number };
    readonly admittedPresses: { length: number };
  };

/**
 * `exit`'s end of a session at `span`, its timers and media stopped by the caller: the camera hides, no background
 * action stays, the default and contextual speakers clear, status `halted`, and its exit event, the last, is published.
 * No block runs after it, so no parked action stays owed. It sets the status before it numbers the exit event, so a
 * `TSR101` there leaves the session halted with no exit event.
 */
export function haltSession(
  state: EndingState,
  events: { push(event: ExitEvent): void },
  span: PlanSourceLocation,
): void {
  if (state.cameraView !== null) state.cameraView.shown = false;
  state.backgroundActions.length = 0;
  state.admittedPresses.length = 0;
  state.defaultSpeaker = null;
  state.contextualSpeaker = null;
  state.status = "halted";
  events.push(
    Object.freeze({
      kind: "exit",
      sequence: takeSequenceOwing(state, owedCompletionEvents(state, [])),
      span: copySpan(span),
    } satisfies ExitEvent),
  );
}

/**
 * Fails a session with `failure`, `path` the project file its span is in, `parked` the actions the running blocks
 * interrupted (their completions stay owed): status `failed`, no foreground action pending, the failure recorded and its
 * event published. Nothing else changes; the caller keeps the failing position.
 */
export function failSession(
  state: EndingState,
  failure: RuntimeErrorInfo,
  path: string,
  events: { push(event: RuntimeFailureEvent): void },
  parked: ParkedActions,
): void {
  const failureSequence = takeSequenceOwing(state, owedCompletionEvents(state, parked));
  state.status = "failed";
  // A failed session is terminal; no foreground action stays pending.
  state.foregroundAction = null;
  state.failure = {
    code: failure.code,
    message: failure.message,
    path,
    span: copySpan(failure.span),
  };
  events.push(
    Object.freeze({
      kind: "runtimeFailure",
      sequence: failureSequence,
      code: failure.code,
      message: failure.message,
      path,
      span: copySpan(failure.span),
    } satisfies RuntimeFailureEvent),
  );
}
