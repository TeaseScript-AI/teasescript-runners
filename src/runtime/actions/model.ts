import type {
  DelayDisplay,
  InteractionChoiceValue,
  InteractionKind,
  InteractionResultDomain,
  InteractionUiPayload,
  LockCall,
  PlanTag,
} from "../../plan/model.js";
import type { RuntimeTimerSnapshot, TimerCore } from "../background/timers.js";
import type { MediaCore, RuntimeMediaSnapshot } from "../background/media.js";
import type {
  PermanentButtonCore,
  RuntimePermanentButtonSnapshot,
} from "../background/permanent-buttons.js";
import type {
  SerializableRuntimeDict,
  SerializableRuntimeList,
  SerializableRuntimeObject,
  SerializableRuntimeValue,
} from "../../values/value-shapes.js";
import type { TemporalAnswer } from "../../interaction-answers.js";
import type { PresentationSettings } from "../../temporal.js";

export interface RuntimeDelayActionSnapshot {
  readonly kind: "delay";
  readonly actionId: number;
  readonly owningInstruction: number;
  readonly continuationInstruction: number;
  readonly ownerCallFrameId: number | null;
  readonly scopeDepth: number;
  readonly loopDepth: number;
  readonly createdAtMs: number;
  readonly deadlineMs: number;
  readonly expectedCompletion: "time";
  /** Copied from the owning instruction; Playrooms present only `visible` delays. */
  readonly display: DelayDisplay;
  /** Evaluated once from a blocking timer's label; always `null` for `wait`. */
  readonly label: string | null;
  readonly requestEventSequence: number;
}

/** A snapshot record's fields that name a foreground action's owner: its instruction, where it continues, its frame. */
export type ActionOwnerField =
  "owningInstruction" | "continuationInstruction" | "ownerCallFrameId" | "scopeDepth" | "loopDepth";

/** A snapshot record's fields that name a delay's or reading time's settlement's owner. */
type SettlementOwnerField = "owningInstruction" | "continuationInstruction";

/** A delay's fields that do not name its owner: what any session's delay record holds. */
export type DelayActionCore = Omit<RuntimeDelayActionSnapshot, ActionOwnerField>;

/** A delay's or reading time's fields that do not name its owner. */
export type TimedActionCore =
  DelayActionCore | Omit<RuntimeChatPacingGateActionSnapshot, ActionOwnerField>;

/** A settled delay's or reading time's fields that do not name its owner, in their order around the owner's. */
export interface TimedSettlementCore {
  readonly actionId: number;
  readonly actionKind: "delay" | "chatPacingGate";
  readonly settlementKind: "completed";
  readonly requestEventSequence: number;
  readonly completionEventSequence: number;
  readonly deadlineMs: number;
  readonly completedAtMs: number;
}

/** A delay or a reading time in a session's state, its owner's fields given by `Owner`. */
export type TimedAction<Owner extends object> = TimedActionCore & Owner;

/** A snapshot record's fields that name an interaction's owner: those of a delay, and its result's temporary. */
export type InteractionOwnerField = ActionOwnerField | "destinationTemporary";

/** A snapshot record's fields that name a settled interaction's owner, and those of its result's handoff. */
export type InteractionSettlementOwnerField =
  "owningInstruction" | "continuationInstruction" | "ownerCallFrameId" | "destinationTemporary";

/** An interaction's fields that do not name its owner: what any session's interaction record holds. */
export type InteractionActionCore = Omit<RuntimeInteractionActionSnapshot, InteractionOwnerField>;

/** A settled interaction's fields that do not name its owner. */
export type InteractionSettlementCore = Omit<
  RuntimeInteractionActionSettlementSnapshot,
  InteractionSettlementOwnerField
>;

/** An interaction of a session whose delays and reading times carry `Owner`'s fields. */
export type InteractionActionOf<Owner extends object> = InteractionActionCore & Owner;

/** `Snapshot`, a runtime snapshot's record, with `Owner`'s fields in place of its owner fields `Fields`. */
type OwnedOf<Owner extends object, Snapshot, Fields extends keyof Snapshot> = Omit<
  Snapshot,
  Fields
> &
  Owner;

/** A storage write of a session whose delays and reading times carry `Owner`'s fields. */
export type StorageWriteActionOf<Owner extends object> = OwnedOf<
  Owner,
  RuntimeStorageWriteActionSnapshot,
  ActionOwnerField
>;

/** A settled storage write of a session whose delays and reading times carry `Owner`'s fields. */
export type StorageWriteSettlementOf<Owner extends object> = OwnedOf<
  Owner,
  RuntimeStorageWriteSettlementSnapshot,
  SettlementOwnerField
>;

/** A capture of a session whose delays and reading times carry `Owner`'s fields. */
export type CaptureActionOf<Owner extends object> = OwnedOf<
  Owner,
  RuntimeCaptureActionSnapshot,
  InteractionOwnerField
>;

/** A settled capture of a session whose delays and reading times carry `Owner`'s fields. */
export type CaptureSettlementOf<Owner extends object> = OwnedOf<
  Owner,
  RuntimeCaptureActionSettlementSnapshot,
  InteractionSettlementOwnerField
>;

/** A file store of a session whose delays and reading times carry `Owner`'s fields. */
export type FileStoreActionOf<Owner extends object> = OwnedOf<
  Owner,
  RuntimeFileStoreActionSnapshot,
  InteractionOwnerField
>;

/** A settled file store of a session whose delays and reading times carry `Owner`'s fields. */
export type FileStoreSettlementOf<Owner extends object> = OwnedOf<
  Owner,
  RuntimeFileStoreActionSettlementSnapshot,
  InteractionSettlementOwnerField
>;

/** A lock of a session whose delays and reading times carry `Owner`'s fields. */
export type LockActionOf<Owner extends object> = OwnedOf<
  Owner,
  RuntimeLockActionSnapshot,
  InteractionOwnerField
>;

/** A settled step of a lock of a session whose delays and reading times carry `Owner`'s fields. */
export type LockSettlementOf<Owner extends object> = OwnedOf<
  Owner,
  RuntimeLockActionSettlementSnapshot,
  InteractionSettlementOwnerField
>;

/** A media wait of a session whose delays and reading times carry `Owner`'s fields. */
export type MediaPlaybackActionOf<Owner extends object> = OwnedOf<
  Owner,
  RuntimeMediaPlaybackActionSnapshot,
  ActionOwnerField
>;

/** A settled media wait of a session whose delays and reading times carry `Owner`'s fields. */
export type MediaPlaybackSettlementOf<Owner extends object> = OwnedOf<
  Owner,
  RuntimeMediaPlaybackSettlementSnapshot,
  SettlementOwnerField
>;

/**
 * Background media of a session: its core, whose blocks' creator the session keeps outside its plain state, and the
 * instruction that started it.
 */
export type SessionMediaAction = Omit<RuntimeMediaActionSnapshot, "media"> & {
  readonly media: MediaCore;
};

/** The foreground action of a session whose delays and reading times carry `Owner`'s fields. */
export type ForegroundActionOf<Owner extends object> =
  | TimedAction<Owner>
  | InteractionActionOf<Owner>
  | StorageWriteActionOf<Owner>
  | CaptureActionOf<Owner>
  | FileStoreActionOf<Owner>
  | LockActionOf<Owner>
  | MediaPlaybackActionOf<Owner>;

/**
 * A pending action of a session whose delays and reading times carry `Owner`'s fields. Timers, media and buttons keep
 * the instruction that started them, and the session keeps their creators beside them.
 */
export type PendingActionOf<Owner extends object> =
  | ForegroundActionOf<Owner>
  | SessionTimerAction
  | SessionMediaAction
  | SessionPermanentButtonAction;

/** A settled interaction of a session whose delays and reading times carry `Owner`'s fields. */
export type InteractionSettlementOf<Owner extends object> = InteractionSettlementCore & Owner;

/** The last settlement of a session whose delays and reading times carry `Owner`'s fields. */
export type SettlementOf<Owner extends object> =
  | (Omit<RuntimeDelayActionSettlementSnapshot, SettlementOwnerField> & Owner)
  | (Omit<RuntimeChatPacingGateSettlementSnapshot, SettlementOwnerField> & Owner)
  | InteractionSettlementOf<Owner>
  | StorageWriteSettlementOf<Owner>
  | CaptureSettlementOf<Owner>
  | FileStoreSettlementOf<Owner>
  | LockSettlementOf<Owner>
  | MediaPlaybackSettlementOf<Owner>;

export interface RuntimeInteractionActionSnapshot {
  readonly kind: "interaction";
  readonly interactionKind: InteractionKind;
  readonly actionId: number;
  readonly owningInstruction: number;
  readonly continuationInstruction: number;
  readonly ownerCallFrameId: number | null;
  readonly scopeDepth: number;
  readonly loopDepth: number;
  readonly destinationTemporary: number | null;
  readonly expectedResult: InteractionResultDomain;
  readonly target: "standardChat";
  readonly speakerId: number | null;
  readonly ui: InteractionUiPayload;
  /**
   * Scene time when the interaction appeared; a button's or popup's elapsed time counts from here, and its buttons show
   * the date and time presentation in force then.
   */
  readonly createdAtMs: number;
  /**
   * The scene time the interaction stood still while blocks interrupted it, present once positive. Its timeout and a
   * button's or popup's elapsed time leave it out (owner decision on #829, 2026-10-11).
   */
  readonly pausedMs?: number;
  /**
   * How often an expiry block interrupted this password field and it asked again afterwards, present once positive and
   * only for `askPassword`: the Playroom shows the field anew, without what was typed, also after a block that returned at
   * once.
   */
  readonly resumes?: number;
  /**
   * A button's timeout or a form's time limit; it times out at `createdAtMs + pausedMs + timeoutMs`. Always `null` for
   * other interactions.
   */
  readonly timeoutMs: number | null;
  readonly requestEventSequence: number;
  /** The answers of a form so far; present exactly for a form. */
  readonly form?: RuntimeFormStateSnapshot;
  /**
   * The text an `importText`'s field holds that the player has not imported, as the Playroom last stored it, or `null`
   * before it stored any (the field then shows the prefill); present exactly for an `importText`.
   */
  readonly importDraft?: string | null;
}

/**
 * The answers of an open form, which change with each edit until it is submitted. `values` holds one value per field,
 * in field order: a toggle's boolean, the index of a cycle's selected option, or a typed field's value, `null` while it
 * has none. `editor` is the field the composer edits with its unsubmitted text, or `null`.
 */
export interface RuntimeFormStateSnapshot {
  readonly values: readonly RuntimeFormValue[];
  readonly editor: { readonly fieldId: string; readonly text: string } | null;
}

export type RuntimeFormValue = boolean | number | string | TemporalAnswer | null;

/** What an interaction returns: a choice value, or a form's object, dict, or list of answers. */
export type InteractionResultValue =
  | InteractionChoiceValue
  | SerializableRuntimeObject
  | SerializableRuntimeDict
  | SerializableRuntimeList;

/** The scene time at which a button with a timeout times out, or `null`. */
export function interactionDeadlineMs(
  action: Pick<InteractionActionCore, "createdAtMs" | "pausedMs" | "timeoutMs">,
): number | null {
  return action.timeoutMs === null ? null : interactionStartMs(action) + action.timeoutMs;
}

/** The scene time an interaction's timeout and elapsed time count from: when it appeared, plus the time it stood still. */
export function interactionStartMs(
  action: Pick<InteractionActionCore, "createdAtMs" | "pausedMs">,
): number {
  return action.createdAtMs + (action.pausedMs ?? 0);
}

/**
 * The reading time of a paced message, which the script waits for at its `say` as at a `wait`, until it is up or the
 * player skips it.
 */
export interface RuntimeChatPacingGateActionSnapshot {
  readonly kind: "chatPacingGate";
  readonly actionId: number;
  readonly owningInstruction: number;
  readonly continuationInstruction: number;
  readonly ownerCallFrameId: number | null;
  readonly scopeDepth: number;
  readonly loopDepth: number;
  readonly createdAtMs: number;
  readonly deadlineMs: number;
  readonly skippable: boolean;
  readonly requestEventSequence: number;
}

/**
 * One running or paused asynchronous timer as background timed work. Its action identity spans every round; the
 * script-visible handle uses the separate `timerId`. Only time and script operations settle it; the Playroom cannot.
 */
export interface TimerActionOf<Timer extends TimerCore> {
  readonly kind: "timer";
  readonly actionId: number;
  /** The `startTimer` instruction, for provenance and source location. */
  readonly owningInstruction: number;
  readonly createdAtMs: number;
  readonly requestEventSequence: number;
  readonly timer: Timer;
}

/** A timer of a runtime snapshot as background work, its record naming who started it. */
export type RuntimeTimerActionSnapshot = TimerActionOf<RuntimeTimerSnapshot>;

/** A timer of a session, whose record names no creator: the session keeps it beside the record. */
export type SessionTimerAction = TimerActionOf<TimerCore>;

/**
 * One audio or video playback as background work. Its action identity spans every pass; the script-visible handle
 * uses the separate `mediaId`. Playroom load and progress reports target the media ID; `completeAction` cannot.
 */
export interface RuntimeMediaActionSnapshot {
  readonly kind: "media";
  readonly actionId: number;
  /** The `playMedia` instruction, for provenance and source location. */
  readonly owningInstruction: number;
  readonly createdAtMs: number;
  readonly requestEventSequence: number;
  readonly media: RuntimeMediaSnapshot;
}

/**
 * One shown permanent button as background work, which waits for clicks until it is removed. Its action identity
 * spans every click; the script-visible identifier uses the separate `buttonId`. A Playroom click targets the button ID
 * through `pressPermanentButton`; `completeAction` cannot.
 */
export interface PermanentButtonActionOf<Button extends PermanentButtonCore> {
  readonly kind: "permanentButton";
  readonly actionId: number;
  /** The `showPermanentButton` instruction, for provenance and source location. */
  readonly owningInstruction: number;
  readonly createdAtMs: number;
  readonly requestEventSequence: number;
  readonly button: Button;
}

/** A button of a runtime snapshot as background work, its record naming who showed it. */
export type RuntimePermanentButtonActionSnapshot =
  PermanentButtonActionOf<RuntimePermanentButtonSnapshot>;

/** A button of a session, whose record names no creator: the session keeps it beside the record. */
type SessionPermanentButtonAction = PermanentButtonActionOf<PermanentButtonCore>;

/**
 * The script waits on media: an async play until the Playroom reports the load result, a blocking play until playback
 * finishes, stops, or fails. Like a delay it is interruptible and settles through runtime work, never through
 * `completeAction`.
 */
export interface RuntimeMediaPlaybackActionSnapshot {
  readonly kind: "mediaPlayback";
  readonly actionId: number;
  readonly owningInstruction: number;
  readonly continuationInstruction: number;
  readonly ownerCallFrameId: number | null;
  readonly scopeDepth: number;
  readonly loopDepth: number;
  readonly createdAtMs: number;
  readonly mediaId: number;
  readonly until: "loaded" | "ended";
  readonly requestEventSequence: number;
}

/**
 * A `save` or `delete` waits for the host to acknowledge persisting it; the session's storage view changes only after
 * a `stored` acknowledgement. Timer and media blocks wait until it settles.
 */
export interface RuntimeStorageWriteActionSnapshot {
  readonly kind: "storageWrite";
  readonly actionId: number;
  readonly owningInstruction: number;
  readonly continuationInstruction: number;
  readonly ownerCallFrameId: number | null;
  readonly scopeDepth: number;
  readonly loopDepth: number;
  readonly createdAtMs: number;
  readonly key: string;
  /** The value to store, or `null` to remove the key. */
  readonly value: SerializableRuntimeValue;
  readonly requestEventSequence: number;
}

/**
 * `takePhoto()` waits for the Playroom to capture a still from the session camera. The Playroom completes it with the
 * captured image reference or reports the camera unavailable, which yields `null`. Expiry blocks wait until its result
 * is taken, so it is never suspended.
 */
export interface RuntimeCaptureActionSnapshot {
  readonly kind: "capture";
  readonly capture: "photo";
  /**
   * The validated tags of `takePhoto(tags: …)`, in name order, which a captured photo joins the image catalog with;
   * `null` without `tags:`.
   */
  readonly tags: readonly PlanTag[] | null;
  readonly actionId: number;
  readonly owningInstruction: number;
  readonly continuationInstruction: number;
  readonly ownerCallFrameId: number | null;
  readonly scopeDepth: number;
  readonly loopDepth: number;
  readonly destinationTemporary: number;
  readonly createdAtMs: number;
  readonly requestEventSequence: number;
}

/** A file the Playroom's file store keeps: its type, from its first bytes, and its bytes as standard Base64. */
export interface RuntimeFileToStore {
  readonly type: string;
  readonly base64: string;
}

/**
 * A `fileStore` instruction waits while the Playroom stores files, reads stored ones, or hashes one (V30 §13 and §33).
 * The Playroom completes it with the references of the stored files, the Base64 of the read ones, the SHA-256 of the
 * hashed one, or a failure; the instruction then runs again with that answer, so its continuation is itself. Expiry
 * blocks wait until its result is taken, so it is never suspended.
 */
export interface RuntimeFileStoreActionSnapshot {
  readonly kind: "fileStore";
  readonly actionId: number;
  readonly owningInstruction: number;
  readonly continuationInstruction: number;
  readonly ownerCallFrameId: number | null;
  readonly scopeDepth: number;
  readonly loopDepth: number;
  /** Where the instruction puts its result once it runs again. */
  readonly destinationTemporary: number;
  readonly createdAtMs: number;
  readonly requestEventSequence: number;
  /** Whether the Playroom stores `files`, or reads or hashes `references`; the other list is empty. */
  readonly operation: "store" | "read" | "hash";
  /** The files to store, each kept once. */
  readonly files: readonly RuntimeFileToStore[];
  /** The stored files to read or hash, each named once. */
  readonly references: readonly string[];
}

/**
 * Why the unlock dialog asks again: the typed password or key did not open, or the passed time lock could not be
 * fetched.
 */
export type RuntimeLockNotice = "wrongPassword" | "wrongKey" | "unreachable";

/** An opener the player chooses in the lock dialog: written `true`, or each without any written (V30 §13). */
export type RuntimeLockChoice = "timeLock" | "password" | "publicKey";

/**
 * How a step of a lock ended: `locked` or `opened` with the result, `notOpened` (the default), `unreadable` or `failed`
 * (a runtime error), `ask` (the Playroom must ask the player), or, for a dialog, `submitted` or `cancelled` (the default).
 */
export type RuntimeLockOutcome =
  "locked" | "opened" | "notOpened" | "unreadable" | "failed" | "ask" | "submitted" | "cancelled";

/**
 * In its `work` phase the Playroom locks or opens with what it has, without the player; nothing interrupts it, so a due block
 * runs once its result is taken. In its `ask` phase the Playroom's dialog asks the player first, like an interaction: a due block
 * interrupts it, and it is presented again afterwards. Each answer is handed off to the instruction, which runs again,
 * either to give the result or to wait in the next phase, so its continuation is itself.
 */
export interface RuntimeLockActionSnapshot {
  readonly kind: "lock";
  readonly actionId: number;
  readonly owningInstruction: number;
  readonly continuationInstruction: number;
  readonly ownerCallFrameId: number | null;
  readonly scopeDepth: number;
  readonly loopDepth: number;
  /** Where the instruction puts its result once it runs again with the last answer. */
  readonly destinationTemporary: number;
  readonly createdAtMs: number;
  readonly requestEventSequence: number;
  readonly call: LockCall;
  readonly phase: "work" | "ask";
  /** `encryptText`'s text, `decryptText`'s lock as standard Base64, or the stored file of the file calls. */
  readonly value: string;
  /** The password text written in `password:`, or `null`. */
  readonly password: string | null;
  /**
   * An encrypt call's time lock: the moment written in `timeLock:`, when it opens by itself, in epoch milliseconds, or
   * `null`; while the lock dialog asks for a time lock, the moment it suggests, 7 days from now. `null` for a decrypt
   * call and for a time lock that the player chose in the dialog before this step.
   */
  readonly timeLockMs: number | null;
  /**
   * The openers of an encrypt call that the player chooses in its lock dialog, which asks in the `ask` step, and whose
   * answer the `work` step after it locks with; empty for any other step.
   */
  readonly choices: readonly RuntimeLockChoice[];
  /** The `ask` action whose dialog or password field the player answered just before this `work` step, or `null`. */
  readonly dialogActionId: number | null;
  /**
   * The call's `password: askPassword(...)`: the Playroom's password field, with its `hint:` or none, asks in the `ask`
   * step, and the `work` step uses what was typed in it. `null` for any other call.
   */
  readonly passwordField: { readonly hint: string | null } | null;
  /** An encrypt call's written public keys, each trimmed; empty for any other call. */
  readonly publicKeys: readonly string[];
  /** A decrypt call's written `key:`, the unlock key sent back for a public key opener, or `null`. */
  readonly key: string | null;
  /** Why the unlock dialog asks again, or `null`. */
  readonly notice: RuntimeLockNotice | null;
  /**
   * How often an expiry block interrupted this `ask` step and its dialog asked again afterwards, which the Playroom shows
   * anew, without what was typed; always 0 for a `work` step.
   */
  readonly resumes: number;
}

/** Why the Playroom had no usable camera for a capture; every reason yields `null` and the script continues. */
export type CaptureUnavailableReason =
  "unconfigured" | "denied" | "notFound" | "busy" | "unsupported" | "revoked" | "failed";

export const CAPTURE_UNAVAILABLE_REASONS: readonly CaptureUnavailableReason[] = [
  "unconfigured",
  "denied",
  "notFound",
  "busy",
  "unsupported",
  "revoked",
  "failed",
];

/** Timers and media are background work; a media wait blocks the foreground path. */
export type RuntimeForegroundActionSnapshot =
  | RuntimeDelayActionSnapshot
  | RuntimeInteractionActionSnapshot
  | RuntimeChatPacingGateActionSnapshot
  | RuntimeMediaPlaybackActionSnapshot
  | RuntimeStorageWriteActionSnapshot
  | RuntimeCaptureActionSnapshot
  | RuntimeFileStoreActionSnapshot
  | RuntimeLockActionSnapshot;

export type RuntimePendingActionSnapshot =
  | RuntimeDelayActionSnapshot
  | RuntimeInteractionActionSnapshot
  | RuntimeChatPacingGateActionSnapshot
  | RuntimeMediaPlaybackActionSnapshot
  | RuntimeStorageWriteActionSnapshot
  | RuntimeCaptureActionSnapshot
  | RuntimeFileStoreActionSnapshot
  | RuntimeLockActionSnapshot
  | RuntimeTimerActionSnapshot
  | RuntimeMediaActionSnapshot
  | RuntimePermanentButtonActionSnapshot;

/**
 * The completion events that an active action must still be able to publish, by kind: an interaction its transcript
 * entry and its completion, a storage write or a capture the warning of a failed write or an unavailable camera and its
 * completion, any other action its completion. Every kind has its entry, so a new kind must decide. The instruction that
 * starts an action makes room for them as it does, and active actions reserve them until they settle.
 */
export const ACTION_COMPLETION_EVENTS: {
  readonly [K in RuntimePendingActionSnapshot["kind"]]: number;
} = {
  delay: 1,
  interaction: 2,
  chatPacingGate: 1,
  mediaPlayback: 1,
  storageWrite: 2,
  capture: 2,
  fileStore: 1,
  lock: 1,
  timer: 1,
  media: 1,
  permanentButton: 1,
};

export function requiredActionCompletionEvents(
  action: { readonly kind: RuntimePendingActionSnapshot["kind"] } | null,
): number {
  return action === null ? 0 : ACTION_COMPLETION_EVENTS[action.kind];
}

/**
 * Published with `actionCompleted` when a timer finishes or stops. It is not retained as `lastSettlement` because no
 * Playroom completion can target a timer, so there is nothing to replay.
 */
export interface RuntimeTimerSettlementSnapshot {
  readonly actionId: number;
  readonly actionKind: "timer";
  readonly settlementKind: "finished" | "stopped";
  readonly timerId: number;
  readonly owningInstruction: number;
  readonly requestEventSequence: number;
  readonly completionEventSequence: number;
  readonly completedAtMs: number;
}

/**
 * Published with `actionCompleted` when media finishes or stops. Like a timer settlement it is not retained as
 * `lastSettlement`.
 */
export interface RuntimeMediaSettlementSnapshot {
  readonly actionId: number;
  readonly actionKind: "media";
  readonly settlementKind: "finished" | "stopped";
  readonly mediaId: number;
  readonly owningInstruction: number;
  readonly requestEventSequence: number;
  readonly completionEventSequence: number;
  readonly completedAtMs: number;
}

/**
 * Published with `actionCompleted` when a permanent button is removed. Like a timer settlement it is not retained as
 * `lastSettlement`.
 */
export interface RuntimePermanentButtonSettlementSnapshot {
  readonly actionId: number;
  readonly actionKind: "permanentButton";
  readonly settlementKind: "removed";
  readonly buttonId: number;
  readonly owningInstruction: number;
  readonly requestEventSequence: number;
  readonly completionEventSequence: number;
  readonly completedAtMs: number;
}

/** A settled media wait; `outcome` records why the script continued. */
export interface RuntimeMediaPlaybackSettlementSnapshot {
  readonly actionId: number;
  readonly actionKind: "mediaPlayback";
  readonly settlementKind: "completed";
  readonly outcome: "loaded" | "finished" | "stopped" | "failed";
  readonly mediaId: number;
  readonly owningInstruction: number;
  readonly continuationInstruction: number;
  readonly requestEventSequence: number;
  readonly completionEventSequence: number;
  readonly completedAtMs: number;
}

/** A settled storage write; `failed` kept the previous stored value. */
export interface RuntimeStorageWriteSettlementSnapshot {
  readonly actionId: number;
  readonly actionKind: "storageWrite";
  readonly settlementKind: "completed";
  readonly outcome: "stored" | "failed";
  readonly key: string;
  readonly owningInstruction: number;
  readonly continuationInstruction: number;
  readonly requestEventSequence: number;
  readonly completionEventSequence: number;
  readonly completedAtMs: number;
}

export interface RuntimeDelayActionSettlementSnapshot {
  readonly actionId: number;
  readonly actionKind: "delay";
  readonly settlementKind: "completed";
  readonly owningInstruction: number;
  readonly continuationInstruction: number;
  readonly requestEventSequence: number;
  readonly completionEventSequence: number;
  readonly deadlineMs: number;
  readonly completedAtMs: number;
}

/**
 * A completed interaction, or a button or form that reached its timeout. A timeout, and the completion of a popup,
 * `exportText`, `importText`, or `askPassword`, publishes no player transcript, so its transcript sequence and text are
 * `null`.
 */
export interface RuntimeInteractionActionSettlementSnapshot {
  readonly actionId: number;
  readonly actionKind: "interaction";
  readonly interactionKind: InteractionKind;
  readonly settlementKind: "completed" | "timedOut";
  readonly owningInstruction: number;
  readonly continuationInstruction: number;
  readonly ownerCallFrameId: number | null;
  readonly destinationTemporary: number | null;
  readonly requestEventSequence: number;
  readonly transcriptEventSequence: number | null;
  readonly completionEventSequence: number;
  /**
   * `null` for a button or popup used as a statement; a choice may also return `null` as an option's value, and a
   * button or popup used as a value records its elapsed waiting time.
   */
  readonly result: InteractionResultValue;
  readonly transcriptText: string | null;
  /** The UI the player answered, so the settlement validates against what was presented. */
  readonly ui: InteractionUiPayload;
  /**
   * Only a form's: for each field, the position of the option a cycle showed, or `0` for a checked button of
   * `askChoices`, else `null`; `null` as a whole for a form that returned `null`. Options may share a value, so the
   * result alone cannot tell which one was shown or checked.
   */
  readonly shownOptions?: readonly (number | null)[] | null;
  /**
   * Only a form's: the date and time presentation its transcript showed the answers in; `null` for a form that sent no
   * answers. A later capture may replace the session's presentation, so the summary is shown again in this one.
   */
  readonly temporalPresentation?: PresentationSettings | null;
}

export interface RuntimeChatPacingGateSettlementSnapshot {
  readonly actionId: number;
  readonly actionKind: "chatPacingGate";
  /** A reading time ends when its time is up or when the player skips it. */
  readonly settlementKind: "completed" | "skipped";
  readonly owningInstruction: number;
  readonly continuationInstruction: number;
  readonly requestEventSequence: number;
  readonly completionEventSequence: number;
  readonly deadlineMs: number;
  readonly completedAtMs: number;
}

/** A settled capture, retained so a repeated Playroom completion replays instead of capturing twice. */
export interface RuntimeCaptureActionSettlementSnapshot {
  readonly actionId: number;
  readonly actionKind: "capture";
  readonly capture: "photo";
  readonly settlementKind: "completed";
  readonly owningInstruction: number;
  readonly continuationInstruction: number;
  readonly ownerCallFrameId: number | null;
  readonly destinationTemporary: number;
  readonly requestEventSequence: number;
  /** The developer warning of an unavailable camera; `null` for a captured photo. */
  readonly warningEventSequence: number | null;
  readonly completionEventSequence: number;
  readonly completedAtMs: number;
  /** The captured image reference, or `null` when the camera was unavailable. */
  readonly result: string | null;
  readonly unavailableReason: CaptureUnavailableReason | null;
}

/**
 * A settled file store, retained so a repeated Playroom completion replays instead of storing or reading twice. The
 * answer itself is handed off to the instruction, which runs again; only the references of stored files are kept here.
 */
export interface RuntimeFileStoreActionSettlementSnapshot {
  readonly actionId: number;
  readonly actionKind: "fileStore";
  readonly settlementKind: "completed";
  /** `stored`, `read`, or `hashed` as asked, or `failed` when the Playroom could not. */
  readonly outcome: "stored" | "read" | "hashed" | "failed";
  readonly owningInstruction: number;
  readonly continuationInstruction: number;
  readonly ownerCallFrameId: number | null;
  readonly destinationTemporary: number;
  readonly requestEventSequence: number;
  readonly completionEventSequence: number;
  readonly completedAtMs: number;
  /** The references of the stored files, in the order of the request; empty unless `stored`. */
  readonly references: readonly string[];
}

/**
 * A settled step of a lock, retained so a repeated Playroom completion replays instead of locking or opening twice. Its
 * answer is handed off to the instruction, which runs again; only the stored file it kept is recorded here.
 */
export interface RuntimeLockActionSettlementSnapshot {
  readonly actionId: number;
  readonly actionKind: "lock";
  readonly settlementKind: "completed";
  readonly outcome: RuntimeLockOutcome;
  readonly owningInstruction: number;
  readonly continuationInstruction: number;
  readonly ownerCallFrameId: number | null;
  readonly destinationTemporary: number;
  readonly requestEventSequence: number;
  readonly completionEventSequence: number;
  readonly completedAtMs: number;
  /** The stored file a lock or an opening kept: the locked file, or the opened one; `null` otherwise. */
  readonly file: string | null;
}

export type RuntimeActionSettlementSnapshot =
  | RuntimeDelayActionSettlementSnapshot
  | RuntimeInteractionActionSettlementSnapshot
  | RuntimeChatPacingGateSettlementSnapshot
  | RuntimeMediaPlaybackSettlementSnapshot
  | RuntimeStorageWriteSettlementSnapshot
  | RuntimeCaptureActionSettlementSnapshot
  | RuntimeFileStoreActionSettlementSnapshot
  | RuntimeLockActionSettlementSnapshot;

const LOCK_NOTICES: readonly RuntimeLockNotice[] = ["wrongPassword", "wrongKey", "unreachable"];

export function isLockNotice(value: unknown): value is RuntimeLockNotice {
  return LOCK_NOTICES.some((notice) => notice === value);
}

const LOCK_OUTCOMES: readonly RuntimeLockOutcome[] = [
  "locked",
  "opened",
  "notOpened",
  "unreadable",
  "failed",
  "ask",
  "submitted",
  "cancelled",
];

export function isLockOutcome(value: unknown): value is RuntimeLockOutcome {
  return LOCK_OUTCOMES.some((outcome) => outcome === value);
}
