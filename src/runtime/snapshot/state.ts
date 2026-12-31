import type { RuntimeRandomControlSnapshot } from "../random/random-control.js";
import type { TemporalContext } from "../../temporal.js";
import { temporalCaptureAt, type RuntimeTemporalCapture } from "../host-data/temporal-captures.js";
import type {
  RuntimeActionSettlementSnapshot,
  RuntimeForegroundActionSnapshot,
  RuntimePendingActionSnapshot,
  InteractionResultValue,
} from "../actions/model.js";
import type { ChatPacingSettings } from "../../chat-pacing.js";
import type {
  RuntimePlayerProfileFieldSnapshot,
  RuntimePlayerProfileInput,
} from "../host-data/player-profile.js";
import type { PlanTag } from "../../plan/model.js";
import { interactionStringFits } from "../../interaction-limits.js";
import type { SourceSpan } from "../../source.js";
import type { XorShift32State } from "../random/random.js";
import type {
  SerializableRuntimeProperty,
  SerializableRuntimeValue,
} from "../../values/value-shapes.js";
import type {
  RuntimeSettledTimerSnapshot,
  RuntimeTimerHandlerInvocationSnapshot,
} from "../background/timers.js";
import type {
  RuntimeMediaCueInvocationSnapshot,
  RuntimeSettledMediaSnapshot,
} from "../background/media.js";
import type {
  RuntimeAdmittedPressSnapshot,
  RuntimePermanentButtonInvocationSnapshot,
} from "../background/permanent-buttons.js";
import type { RuntimeScriptStorageEntrySnapshot } from "../host-data/script-storage.js";
import { RUNTIME_SNAPSHOT_FORMAT, RUNTIME_SNAPSHOT_VERSION } from "./snapshot-format.js";

export { RUNTIME_SNAPSHOT_FORMAT, RUNTIME_SNAPSHOT_VERSION } from "./snapshot-format.js";

export const DEFAULT_MAX_CALL_DEPTH = 1024;
export const MAX_SUPPORTED_CALL_DEPTH = 32768;
export const MAX_RUNTIME_SESSION_TIME_MS = Number.MAX_SAFE_INTEGER;
export type RuntimeStatus = "ready" | "running" | "waiting" | "halted" | "failed";

/**
 * A shown message a message handle can still reach: the ID of its `say` event, and the markup source of its current
 * text, as that `say` or the latest `.text` write gave it. Its events carry the parsed text. `removed` marks a message
 * that `remove()` took out of the conversation (#836): its text stays readable, and nothing changes it any more.
 */
export interface RuntimeLiveMessageSnapshot {
  readonly messageId: number;
  readonly sourceText: string;
  readonly removed?: true;
}

/**
 * The default camera's view: where it is shown, and whether it is shown now. It exists from the first `showCamera` on,
 * so camera view handles stay readable after `hideCamera`; whether the Playroom has a camera to show is not part of it.
 */
export interface RuntimeCameraViewSnapshot {
  placement: "window" | "stage";
  shown: boolean;
}

/** A captured photo in the image catalog: its opaque reference, which only the host store resolves, and its tags. */
export interface RuntimeCapturedImageSnapshot {
  readonly reference: string;
  readonly tags: readonly PlanTag[];
}

export interface RuntimeBindingSnapshot {
  readonly name: string;
  value: SerializableRuntimeValue;
}

export interface RuntimeSpeakerSnapshot {
  readonly id: number;
  readonly identifier: string;
  readonly properties: SerializableRuntimeProperty[];
}

export interface RuntimeFailureSnapshot {
  readonly code: string;
  readonly message: string;
  /** The project file whose source {@link span} is in. */
  readonly path: string;
  readonly span: SourceSpan;
}

/**
 * An expiry block running as an interrupt. The interrupted foreground action is inert and stands still from
 * `startedAtMs`, the scene time the block started; when the block returns normally it is restored with the time it had
 * left (owner decision on #829, 2026-10-11). Only a media wait still ends with its media meanwhile.
 */
export type TimerInterruptionOf<Action> =
  | {
      readonly timerId: number;
      readonly dueAtMs: number;
      readonly startedAtMs: number;
      readonly suspendedAction: Action | null;
      /**
       * Whether its timer's current round began when the block started or later, no time of it passed under a block
       * that ran over this one, for `TSW018`.
       */
      currentRoundInBlock: boolean;
      /**
       * The length of the last such round that ran out at its deadline while the block itself ran, for `TSW018`;
       * otherwise `null`.
       */
      endedRoundMs: number | null;
    }
  /** A media cue block owned by a media record instead of a timer. */
  | {
      readonly mediaId: number;
      readonly dueAtMs: number;
      readonly startedAtMs: number;
      readonly suspendedAction: Action | null;
    }
  /** The block of a clicked permanent button, which may have been removed since. */
  | {
      readonly buttonId: number;
      readonly dueAtMs: number;
      readonly startedAtMs: number;
      readonly suspendedAction: Action | null;
    };

export interface RuntimeInteractionResultHandoffSnapshot {
  /** Which foreground action produced the result: an interaction, a capture, or a file store. */
  readonly actionKind: "interaction" | "capture" | "fileStore" | "lock";
  readonly actionId: number;
  readonly owningInstruction: number;
  readonly continuationInstruction: number;
  readonly ownerCallFrameId: number | null;
  readonly destinationTemporary: number;
  /**
   * A capture's result is its captured-media reference, or `null` when its camera was unavailable. A file store's is the
   * Playroom's answer, a list of the stored files' references or of the read files' Base64, or `null` when it failed; its
   * instruction runs again with it, and its destination stays empty until then.
   */
  readonly result: InteractionResultValue;
}

export type { ChatPacingSettings };

/**
 * The fields of every form of a session's state: all but its speakers, its actions and its queued blocks. A type
 * literal, so that a session's state is read as a plain record (`withSpeakers`, `chain/session.ts`).
 */
export type SessionFields = {
  readonly format: typeof RUNTIME_SNAPSHOT_FORMAT;
  readonly version: typeof RUNTIME_SNAPSHOT_VERSION;
  /**
   * The session's globals, which every file sees (ADR 0022 §6): those the host gives, then the globals and speakers of
   * the script as the start of `main.tease` sets them up.
   */
  readonly globals: RuntimeBindingSnapshot[];
  defaultSpeaker: number | null;
  contextualSpeaker: number | null;
  readonly rng: XorShift32State;
  readonly warnedSpeakerIds: number[];
  nextEventSequence: number;
  nextSpeakerId: number;
  /** Scene time at which execution currently stands; engine operations read it as "now". */
  currentSessionTimeMs: number;
  /**
   * Latest observed scene time. Execution catches up to it event by event: at each due deadline scene time stands at
   * that deadline while the script or expiry block runs, so late and on-time observation produce the same result.
   */
  observedSessionTimeMs: number;
  readonly chatPacingSettings: ChatPacingSettings;
  /**
   * The player's zone, date and time presentation, and wall clock: captured when the session started and again at each
   * Continue, each in force from its boundary scene time.
   */
  readonly temporalCaptures: RuntimeTemporalCapture[];
  nextActionId: number;
  /**
   * Finished or stopped timers that a handle or a queued or running expiry block still reaches; a public operation drops
   * the others before it returns. Active timers are background actions.
   */
  readonly settledTimers: RuntimeSettledTimerSnapshot[];
  nextTimerId: number;
  /**
   * Clicks taken behind a held catch-up, in the order taken, each waiting for catch-up to queue its block at its
   * observed time after the work due by then, work due at that time included.
   */
  readonly admittedPresses: RuntimeAdmittedPressSnapshot[];
  /** The persistent Stage image reference, or `null` for an empty Stage. */
  stageImage: string | null;
  /**
   * Photos taken with `takePhoto(tags: …)`, in capture order, each by its captured reference with its tags in name
   * order. Tag queries search them after the plan's images (ADR 0023).
   */
  readonly capturedImages: RuntimeCapturedImageSnapshot[];
  /**
   * The references of the files in the Playroom's file store that this session knows, in ascending order: those the host
   * named at Start, photos, image answers, and files the script stored. `toJson` writes these, and only these, as data
   * URLs, and `fileToBase64` reads only these.
   */
  readonly storedFiles: string[];
  /** This session's view of script storage: loaded from the host at start, changed by `save` and `delete`. */
  readonly scriptStorage: RuntimeScriptStorageEntrySnapshot[];
  /** Whether a host provider persists script storage, so `save` and `delete` wait for its acknowledgement. */
  readonly scriptStoragePersistent: boolean;
  /**
   * Finished or stopped media that a handle or a queued or running cue block still reaches; a public operation drops the
   * others before it returns. Active media are background actions.
   */
  readonly settledMedia: RuntimeSettledMediaSnapshot[];
  nextMediaId: number;
  /** The default camera's view, or `null` before the first `showCamera`. */
  cameraView: RuntimeCameraViewSnapshot | null;
  /** Shown permanent buttons are background actions; this issues their identifiers. */
  nextPermanentButtonId: number;
  /**
   * The current text of each shown message that a message handle in this state reaches, by message ID in ascending
   * order. A public operation drops the messages no handle reaches anymore before it returns.
   */
  readonly liveMessages: RuntimeLiveMessageSnapshot[];
  /** What the protected `debugMode` reads: whether the host runs the session in Debug. Only the host changes it. */
  debugMode: boolean;
  /** The player profile the host gave at the start: the person fields `playerProfile` reads (V30 §37). */
  readonly playerProfile: RuntimePlayerProfileFieldSnapshot[];
  /** What the protected `lastVersion` reads: the version of the player's save at the start, which nothing changes. */
  readonly lastVersion: string;
  /**
   * Controlled randomness (docs/runtime/DEBUGGING.md#controlled-randomness): how many chosen outcomes this state's
   * history accepted, and a draw the engine paused at; `null` until a host chooses an outcome or pauses.
   */
  randomControl: RuntimeRandomControlSnapshot | null;
  readonly maxCallDepth: number;
  status: RuntimeStatus;
  failure: RuntimeFailureSnapshot | null;
};

/**
 * A session's state in the removed interpreter's record shapes: speakers in the state, actions and settlements that
 * name their instruction and frame, and queued blocks that name their creator's activation and captures. A session of
 * generated code keeps a `GeneratedState` instead. Only the tests' projection (#6066) still reads the whole shape;
 * other code picks single fields of it.
 */
export interface RuntimeSnapshot extends SessionFields {
  readonly speakers: RuntimeSpeakerSnapshot[];
  foregroundAction: RuntimeForegroundActionSnapshot | null;
  readonly backgroundActions: RuntimePendingActionSnapshot[];
  lastSettlement: RuntimeActionSettlementSnapshot | null;
  interactionResultHandoff: RuntimeInteractionResultHandoffSnapshot | null;
  /**
   * Queued interrupt blocks: timer expiry blocks, media cue blocks, and clicked permanent buttons. They run one at a
   * time in due order; entries with equal due times keep their queue order.
   */
  readonly pendingTimerHandlers: (
    | RuntimeTimerHandlerInvocationSnapshot
    | RuntimeMediaCueInvocationSnapshot
    | RuntimePermanentButtonInvocationSnapshot
  )[];
}

export interface FreshRuntimeOptions {
  readonly seed?: number;
  readonly globals?: Readonly<Record<string, SerializableRuntimeValue>>;
  /** The host's stored values for this script. */
  readonly scriptStorage?: readonly RuntimeScriptStorageEntrySnapshot[];
  /**
   * Whether the host persists script storage. Then `save` and `delete` wait for the host's acknowledgement before the
   * session sees the change; otherwise storage is session-local.
   */
  readonly persistentScriptStorage?: boolean;
  /** What the protected `debugMode` reads at first; `false` without one. `setDebugMode` changes it later. */
  readonly debugMode?: boolean;
  /** The person fields of the player's profile, which `playerProfile` reads (V30 §37); without them it has none. */
  readonly playerProfile?: RuntimePlayerProfileInput;
  /**
   * The version of the Tease that the player's saved values are up to date with, as the host's record holds it; left
   * out where the host has no record (`lastVersionAtStart`).
   */
  readonly lastVersion?: string;
  /**
   * The references of stored files that the stored values hold, which the host's file store vouches for, so that
   * `toJson` and `fileToBase64` know them as files (V30 §33).
   */
  readonly storedFiles?: readonly string[];
  readonly maxCallDepth?: number;
  readonly initialSessionTimeMs?: number;
  readonly baseDelayMs?: number;
  readonly delayPerWordMs?: number;
  readonly delayPerCharacterMs?: number;
  /**
   * The player's zone rules and numeric presentation, as `captureTemporalContext` returns them. Without one the
   * session uses UTC and locale-neutral text such as `2026-10-04 18:30`.
   */
  readonly temporalContext?: TemporalContext;
  /**
   * The UTC wall clock in whole epoch milliseconds when the session starts, at `initialSessionTimeMs`. Without one the
   * current-time getters fail.
   */
  readonly wallClockMs?: number;
}

/** The zone and presentation in force at the scene time where execution stands. */
export function currentTemporalContext(
  snapshot: Pick<RuntimeSnapshot, "temporalCaptures" | "currentSessionTimeMs">,
): TemporalContext {
  return temporalCaptureAt(snapshot.temporalCaptures, snapshot.currentSessionTimeMs).context;
}

export function validSessionTime(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isFinite(value) &&
    value >= 0 &&
    value <= MAX_RUNTIME_SESSION_TIME_MS
  );
}

/** A reference to a stored file, as a capture or file store gives it: non-empty text that fits an answer. */
export function isStoredFileReference(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && interactionStringFits(value);
}
