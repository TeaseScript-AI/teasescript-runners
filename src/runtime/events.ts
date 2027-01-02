import type { MessagePresentation } from "../message-presentation.js";
import type { PlanSourceLocation } from "../plan/model.js";
import { copySpan } from "../plan/source-location.js";
import type { SourceSpan } from "../source.js";
import type { MessageMarkup } from "../message-markup.js";
import type {
  PendingActionOf,
  SettlementOf,
  RuntimeActionSettlementSnapshot,
  RuntimePendingActionSnapshot,
  RuntimeTimerSettlementSnapshot,
  RuntimeMediaSettlementSnapshot,
  RuntimePermanentButtonSettlementSnapshot,
} from "./actions/model.js";

export interface OutputSpeaker {
  readonly identifier: string;
  readonly displayName: string;
  readonly color: string | null;
  readonly font: string | null;
  readonly avatar: string | null;
}

export interface SayEvent {
  readonly presentation: MessagePresentation;
  readonly kind: "say";
  readonly sequence: number;
  readonly speaker: OutputSpeaker | null;
  /** Freshly parsed, deeply frozen markup that no state holds, so a session publishes it as it is. */
  readonly content: MessageMarkup;
  readonly text: string;
  readonly span: SourceSpan;
}

/**
 * A `.text` write gave a shown message new text: the message of the `say` event `messageId` now shows `content`, in
 * place, with its speaker and presentation unchanged.
 */
export interface MessageUpdatedEvent {
  readonly kind: "messageUpdated";
  readonly sequence: number;
  readonly messageId: number;
  /** Freshly parsed, deeply frozen markup that no state holds, like a say's. */
  readonly content: MessageMarkup;
  readonly text: string;
  readonly span: SourceSpan;
}

/** `remove()` took the message of the `say` event `messageId` out of the conversation (#836). */
export interface MessageRemovedEvent {
  readonly kind: "messageRemoved";
  readonly sequence: number;
  readonly messageId: number;
  readonly span: SourceSpan;
}

export interface ExitEvent {
  readonly kind: "exit";
  readonly sequence: number;
  readonly span: SourceSpan;
}

// The owner is invariant (`in out`) in the events and in catch-up's types: where a value is typed by one of them, also
// inside an array, a sink or a generic helper typed by them, another owner is refused. A structural copy of these types
// (`list[object]`, a mapped or picked shape at a wider owner) is not refused.

/** A request for an action; a foreground action carries `Owner`'s fields. */
export interface ActionRequestedEvent<in out Owner extends object> {
  readonly kind: "actionRequested";
  readonly sequence: number;
  readonly action: PendingActionOf<Owner>;
  readonly span: SourceSpan;
}

/** The `actionRequested` event of `action`, any session's, holding a copy of it. */
export function actionRequested<Action extends { readonly requestEventSequence: number }>(
  action: Action,
  span: SourceSpan | PlanSourceLocation,
): Omit<ActionRequestedEvent<object>, "action"> & { readonly action: Action } {
  return Object.freeze({
    kind: "actionRequested",
    sequence: action.requestEventSequence,
    action: { ...action },
    span: copySpan(span),
  });
}

/** A settled action; a foreground action's settlement carries `Owner`'s fields. */
export interface ActionCompletedEvent<in out Owner extends object> {
  readonly kind: "actionCompleted";
  readonly sequence: number;
  readonly settlement:
    | SettlementOf<Owner>
    | RuntimeTimerSettlementSnapshot
    | RuntimeMediaSettlementSnapshot
    | RuntimePermanentButtonSettlementSnapshot;
  readonly span: SourceSpan;
}

/** Canonical player-authored Standard-chat transcript output. */
export interface PlayerTranscriptEvent {
  readonly kind: "playerTranscript";
  readonly sequence: number;
  readonly target: "standardChat";
  readonly requestingSpeakerId: number | null;
  readonly text: string;
  /** The player's presentation when the answer completed, as for a message of `player` (V30 §37). */
  readonly presentation: MessagePresentation;
  readonly span: SourceSpan;
}

/** A click on a permanent button, whose block then runs; it adds no transcript text of its own. */
export interface PermanentButtonPressedEvent {
  readonly kind: "permanentButtonPressed";
  readonly sequence: number;
  readonly buttonId: number;
  readonly text: string;
  readonly span: SourceSpan;
}

export interface DeveloperWarningEvent {
  readonly kind: "developerWarning";
  readonly sequence: number;
  readonly severity: "warning";
  readonly code: string;
  readonly message: string;
  readonly span: SourceSpan;
}

export interface RuntimeFailureEvent {
  readonly kind: "runtimeFailure";
  readonly sequence: number;
  readonly code: string;
  readonly message: string;
  /** The project file whose source {@link span} is in. */
  readonly path: string;
  readonly span: SourceSpan;
}

/**
 * A debugging tool changed one key of the session's script-storage view (`applyExternalStorageEdit`); host-authored,
 * so it has no source location. The edited value is in the recorded input, not here.
 */
export interface ScriptStorageEditedEvent {
  readonly kind: "scriptStorageEdited";
  readonly sequence: number;
  readonly key: string;
  readonly operation: "set" | "delete";
  readonly currentSessionTimeMs: number;
  readonly observedSessionTimeMs: number;
}

/** An event of a session whose requests carry `RequestOwner`'s fields and whose settlements `SettlementOwner`'s. */
export type InterpreterEventOf<RequestOwner extends object, SettlementOwner extends object> =
  | SayEvent
  | MessageUpdatedEvent
  | MessageRemovedEvent
  | ExitEvent
  | ActionRequestedEvent<RequestOwner>
  | ActionCompletedEvent<SettlementOwner>
  | PlayerTranscriptEvent
  | PermanentButtonPressedEvent
  | DeveloperWarningEvent
  | RuntimeFailureEvent
  | ScriptStorageEditedEvent;

/**
 * An event in a runtime snapshot's record shapes, whose requests and settlements carry instruction owners: the shape of
 * the tests' frozen rows (#6066), and the kinds and fields the kept events' check lists (`event-validation.ts`).
 */
export type InterpreterEvent =
  | Exclude<
      InterpreterEventOf<object, object>,
      { readonly kind: "actionRequested" | "actionCompleted" }
    >
  | (Omit<ActionRequestedEvent<object>, "action"> & {
      readonly action: RuntimePendingActionSnapshot;
    })
  | (Omit<ActionCompletedEvent<object>, "settlement"> & {
      readonly settlement:
        | RuntimeActionSettlementSnapshot
        | RuntimeTimerSettlementSnapshot
        | RuntimeMediaSettlementSnapshot
        | RuntimePermanentButtonSettlementSnapshot;
    });
