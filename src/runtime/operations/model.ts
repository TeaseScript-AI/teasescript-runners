import type { RuntimeActionSettlementSnapshot, SettlementOf } from "../actions/model.js";
import type {
  ActionCompletedEvent,
  DeveloperWarningEvent,
  PlayerTranscriptEvent,
} from "../events.js";
import type { RuntimeSnapshot } from "../snapshot/state.js";
import type { RandomDrawPendingOutcome } from "../random/random-control.js";

export type TimeObservationOutcome =
  | { readonly kind: "observed"; readonly currentSessionTimeMs: number }
  | { readonly kind: "invalidObservation"; readonly message: string }
  | RandomDrawPendingOutcome;

export type ActionCompletionOutcome =
  | { readonly kind: "completed"; readonly settlement: RuntimeActionSettlementSnapshot }
  | { readonly kind: "alreadySettled"; readonly settlement: RuntimeActionSettlementSnapshot }
  | { readonly kind: "staleAction"; readonly actionId: number }
  | { readonly kind: "unknownAction"; readonly actionId: number }
  /** The action belongs to a path interrupted by a running timer expiry block. */
  | { readonly kind: "suspendedAction"; readonly actionId: number }
  | {
      readonly kind: "wrongActionKind";
      readonly actionId: number;
      readonly expectedActionKind:
        "interaction" | "chatPacingGate" | "storageWrite" | "capture" | "fileStore" | "lock";
      readonly receivedActionKind: string;
    }
  | { readonly kind: "invalidPayload"; readonly message: string }
  /**
   * Scene time has not caught up with the observed time, or a due expiry block must run first. The host runs the
   * engine and then retries with the same action ID if that action is still active.
   */
  | { readonly kind: "executionPending"; readonly actionId: number }
  | RandomDrawPendingOutcome;

/** `completeAction`'s outcome in a session whose settlements are `Settlement`s (`RuntimeActionSettlementSnapshot`). */
export type ActionCompletionOutcomeOf<Settlement> =
  | { readonly kind: "completed"; readonly settlement: Settlement }
  | { readonly kind: "alreadySettled"; readonly settlement: Settlement }
  | Exclude<ActionCompletionOutcome, { readonly kind: "completed" | "alreadySettled" }>;

/** What a completion on any session's state gives: its events and its outcome. */
export interface Completed<Owner extends object> {
  readonly events: readonly (
    PlayerTranscriptEvent | DeveloperWarningEvent | ActionCompletedEvent<Owner>
  )[];
  readonly outcome: ActionCompletionOutcomeOf<SettlementOf<Owner>>;
}

/** The refusal of a host operation while a draw is paused: it changes nothing until the host resolves the draw. */
export function randomDrawPending(
  current: Pick<RuntimeSnapshot, "randomControl">,
): RandomDrawPendingOutcome | null {
  const pending = current.randomControl?.pending ?? null;
  return pending === null
    ? null
    : Object.freeze({ kind: "randomDrawPending", drawId: pending.draw.drawId } as const);
}
