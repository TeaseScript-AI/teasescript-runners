import type {
  ForegroundActionOf,
  InteractionSettlementOwnerField,
  PendingActionOf,
  SettlementOf,
  TimedActionCore,
  TimedSettlementCore,
} from "../actions/model.js";
import type { ActionCompletedEvent } from "../events.js";
import type { RuntimeTimerHandlerInvocationSnapshot } from "../background/timers.js";
import type {
  RuntimeAdmittedPressSnapshot,
  RuntimePermanentButtonInvocationSnapshot,
} from "../background/permanent-buttons.js";
import type { RuntimeMediaCueInvocationSnapshot } from "../background/media.js";
import type {
  RuntimeInteractionResultHandoffSnapshot,
  RuntimeSnapshot,
} from "../snapshot/state.js";

// The state catch-up runs over: the session fields it reads and writes, without frames, so that a session whose
// delays and reading times carry another owner (`Owner`) runs the same catch-up. A `RuntimeSnapshot` is one.

/** The session fields catch-up reads and writes; a running block and its parked action come from its positions. */
export interface CatchUpState<in out Owner extends object> extends Pick<
  RuntimeSnapshot,
  | "status"
  | "observedSessionTimeMs"
  | "currentSessionTimeMs"
  | "nextEventSequence"
  | "randomControl"
> {
  foregroundAction: ForegroundActionOf<Owner> | null;
  readonly backgroundActions: PendingActionOf<Owner>[];
  lastSettlement: SettlementOf<Owner> | null;
  interactionResultHandoff: HandoffOf<Owner> | null;
  readonly pendingTimerHandlers: QueuedBlock[];
  readonly admittedPresses: RuntimeAdmittedPressSnapshot[];
}

/**
 * A queued block of any session: a snapshot's, naming who started it, or a timer's, a button's or a media's without who
 * started it, which a session of generated code keeps beside its state (`../chain/creators.ts`).
 */
export type QueuedBlock = RuntimeSnapshot["pendingTimerHandlers"][number] | GeneratedQueuedBlock;

/** A timer's or a media's queued block or a button's click in a session of generated code, without who started it. */
export type GeneratedQueuedBlock =
  | Omit<RuntimeTimerHandlerInvocationSnapshot, "rootScopeId" | "captures">
  | Omit<RuntimePermanentButtonInvocationSnapshot, "rootScopeId" | "captures">
  | Omit<RuntimeMediaCueInvocationSnapshot, "rootScopeId" | "captures">;

/** A result handed to the instruction that consumes it, without the fields that name its owner. */
export type HandoffCore = Omit<
  RuntimeInteractionResultHandoffSnapshot,
  InteractionSettlementOwnerField
>;

/** The handoff of a session whose delays and reading times carry `Owner`'s fields: its core and `Owner`'s fields. */
export type HandoffOf<Owner extends object> = HandoffCore & Owner;

/** Where catch-up puts the completion events it makes itself: a session's event list. */
export interface CompletionSink<in out Owner extends object> {
  push(event: ActionCompletedEvent<Owner>): void;
}

/** A reading time's fields that do not name its owner. */
type ReadingTimeActionCore = Extract<TimedActionCore, { readonly kind: "chatPacingGate" }>;

/**
 * The owner fields a reading time requested in a session of state `S` carries: its reading-time action without that
 * action's own core (a snapshot's: the instruction, where it continues, and its frame).
 */
export type RequestOwnerOf<S> = S extends { readonly foregroundAction: infer Action }
  ? Omit<Extract<Action, { readonly kind: "chatPacingGate" }>, keyof ReadingTimeActionCore>
  : never;

/**
 * The owner fields a settled delay or reading time of a session of state `S` records: its reading time's settlement
 * without the settlement's core (a snapshot's: the instruction and where it continues).
 */
export type SettlementOwnerOf<S> = S extends { readonly lastSettlement: infer Settlement }
  ? Omit<Extract<Settlement, { readonly actionKind: "chatPacingGate" }>, keyof TimedSettlementCore>
  : never;

/** A state an action can be requested in: catch-up's, and the next action's number. */
export type ActionRequestState<Owner extends object> = CatchUpState<Owner> &
  Pick<RuntimeSnapshot, "nextActionId">;

/**
 * What the library's entries but `exit` read and write of a session of state `S`: no frames and no plan. A
 * `RuntimeSnapshot` is one.
 */
export type EntryState<S> = ActionRequestState<SettlementOwnerOf<S>> &
  Pick<
    RuntimeSnapshot,
    | "nextSpeakerId"
    | "warnedSpeakerIds"
    | "defaultSpeaker"
    | "contextualSpeaker"
    | "temporalCaptures"
    | "currentSessionTimeMs"
    | "rng"
    | "chatPacingSettings"
    | "playerProfile"
    | "liveMessages"
    | "settledMedia"
    | "stageImage"
    | "capturedImages"
    | "cameraView"
    | "settledTimers"
    | "nextTimerId"
    | "debugMode"
    | "lastVersion"
  >;
