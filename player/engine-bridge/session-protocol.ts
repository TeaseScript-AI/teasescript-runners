import type { PublicationFacts } from "./instruction-facts.js";
import type { PlanMetadata } from "./player-ops.js";
import type { OpArgs, OpResult, WorkerOp } from "./op-catalogue.js";
import type { HistoryMarks } from "../debug/debug-history-marks.js";
import type { HistoryDelta } from "./ops/history.js";
import type { DebugExport, DebugOperation, DebugReplay } from "../debug/debug-export-file.js";
import type {
  ForegroundActionOf,
  InstructionPlan,
  InterruptibleActionOf,
  PendingActionOf,
  RuntimeCheckpoint,
  RuntimeFailureSnapshot,
  RuntimeSessionCallPath,
  RuntimeSnapshot,
} from "../../src/index.js";
import type { DiagnosticIdentity, ExportIncident } from "./recording/export-observation.js";
import type {
  PlayerEvent,
  PlayerInterruption,
  PlayerRuntimeState,
} from "../runtime/runtime-adapter.js";

/*
 * What a session op's reply carries in `view` (the reply contract). The host keeps one cursor per session: how many
 * of its events it has handed out, in replies or, in tests, through the in-process backend's facade. Every publication carries the events
 * after that cursor, so the main side's store applies them contiguously; a publication's identity is its revision.
 */

/**
 * What every publication shows (the critical view): the session's state without its active calls, which only Debug's
 * Now view and the error dialog read, and which a recursive script makes up to 1024 frames long. Its owned actions
 * carry their owner's fields, `Owner`; a session of generated code publishes its await's place (`PlaceOwner`). Where
 * an action is in the script is the publication's `facts`.
 */
export type PlayerCriticalState<Owner extends object = object> = Omit<
  PlayerRuntimeState,
  "calls" | "foregroundAction" | "backgroundActions" | "interruptions"
> & {
  readonly foregroundAction: ForegroundActionOf<Owner> | null;
  readonly backgroundActions: readonly PendingActionOf<Owner>[];
  readonly interruptions: readonly (Omit<PlayerInterruption, "suspendedAction"> & {
    readonly suspendedAction: InterruptibleActionOf<Owner> | null;
  })[];
};

/** The full view's addition to the critical one: the active calls, while the main side asks for them (`viewCalls`). */
export interface PlayerCallView {
  readonly calls: readonly RuntimeSessionCallPath[];
}

/**
 * The call view of a session's latest publication, as `viewCalls` answers it and `halt`'s acknowledgement carries it:
 * the main side merges it into the publication of the same revision, never into another.
 */
export interface CallViewReply {
  readonly revision: number;
  readonly facts: PublicationFacts;
  readonly callView: PlayerCallView | null;
}

/**
 * What a Playroom error stop's acknowledgement carries: the stopped publication's call view, its diagnostic identity with
 * the stop, and the run's committed incident.
 */
export interface StopReply extends CallViewReply {
  readonly diagnostic: DiagnosticIdentity;
  readonly incident: ExportIncident | null;
}

/** One publication of a session: its state, its revision, and its events after the cursor `from`. */
export interface Publication {
  readonly revision: number;
  readonly state: PlayerCriticalState;
  /** The cursor before this publication: how many of the session's events were handed out before. */
  readonly from: number;
  /** The cursor after it. */
  readonly eventsThrough: number;
  /** The session's events in `(from, eventsThrough]`, in order. */
  readonly events: readonly PlayerEvent[];
  /** Where in the script its live actions are, and with the call view its position and calls (`publicationFacts`). */
  readonly facts: PublicationFacts;
  /** The active calls while the session's calls are viewed (`viewCalls`), else `null`. */
  readonly callView: PlayerCallView | null;
  /** The session's marks for a debug export, as the host holds them (`HeldSession.marks`). */
  readonly marks: HistoryMarks;
  /** The diagnostic run the session belongs to, and no stop: a stop's identity comes with its acknowledgement. */
  readonly diagnostic: DiagnosticIdentity;
  /** The run's committed Playroom error incident (`ExportObservation`), or `null` while it has none. */
  readonly incident: ExportIncident | null;
  /** The changes of Debug's rewind history this publication made, oldest first; empty for most. */
  readonly history: readonly HistoryDelta[];
}

/** The first publication of a session the host now holds, from cursor 0, with what stays fixed for its lifetime. */
export interface Introduction extends Publication {
  readonly from: 0;
  /** The host's token for the plan instance the session runs. */
  readonly planToken: string;
  /** What the Playroom reads from that plan, when the session brought a plan of its own (a restore or a transfer). */
  readonly metadata: PlanMetadata | null;
  /** The first event sequence the session's own runs emitted; the events before it are restored history. */
  readonly liveEventSequence: number;
  /** The key Debug's rewind history names the session's event log by (`HistoryPosition.log`). */
  readonly historyKey: string;
}

/**
 * A session's recording: its anchor snapshot, the operations recorded since, the state they reach where it could be
 * exported, and whether every one since the anchor is recorded (`complete`).
 */
export interface DebugRecording {
  readonly plan: InstructionPlan;
  readonly anchorSnapshot: RuntimeSnapshot;
  readonly operations: readonly DebugOperation[];
  /** The state the recorded calls reach; `null` when it could not be exported or rebuilt. */
  readonly endSnapshot: RuntimeSnapshot | null;
  /** How the session had failed at that state; `null` when it had not. */
  readonly endFailure: RuntimeFailureSnapshot | null;
  /** Whether every call since the anchor is recorded; otherwise `reason` says why not. */
  readonly complete: boolean;
  readonly reason: string | null;
}

/** How a recording ends: `live`, frozen where the session `failed`, before a call `thrown` or `skipped`, or `unavailable`. */
type DebugRecordingEnd = "live" | "failed" | "thrown" | "skipped" | "unavailable";

/** `exportPrepare`'s reply type, which the host refuses by name: the plan's hash, and with replay, its data and omissions. */
export interface PreparedExport {
  readonly contentHash: string | null;
  readonly checkpoint: RuntimeCheckpoint | null;
  readonly checkpointRole: DebugExport["checkpointRole"];
  readonly replay: DebugReplay | null;
  /** Whether checkpointing the replay's anchor threw; an export that keeps this replay data then fails. */
  readonly anchorRefused: boolean;
  /** Why parts of the replay data were left out, in the order the export lists them. */
  readonly omissions: readonly string[];
}

/**
 * A capture of a session's recording (`captureRecording`): kept under `ticket` when the recorder records that session,
 * with its `epoch`, how it ends and whether the recording is complete from its anchor; `stale` when it records another,
 * `none` before any recording.
 */
export type RecordingCaptureReply =
  | {
      readonly kind: "captured";
      readonly ticket: string;
      readonly epoch: number;
      readonly end: DebugRecordingEnd;
      readonly complete: boolean;
    }
  | { readonly kind: "stale" }
  | { readonly kind: "none" };

/** What a debug export's capture names as its session's observation: matched against the main side's store view. */
export interface ExportIdentity {
  readonly run: number | null;
  readonly session: string | null;
  readonly revision: number | null;
  readonly eventsThrough: number | null;
  /** The Playroom error stop that froze the session, or `null`. */
  readonly stop: number | null;
}

/**
 * A debug export's capture (`captureExport`): frozen under `ticket` with the shown session's state, marks and failure,
 * the run's incident and the selected recording; `pending` while a stop of the run commits (retry); `refused` with why.
 */
export type ExportCaptureReply =
  | {
      readonly kind: "captured";
      readonly ticket: string;
      readonly identity: ExportIdentity;
      readonly snapshot: RuntimeSnapshot | null;
      readonly failure: RuntimeFailureSnapshot | null;
      readonly marks: HistoryMarks | null;
      readonly incident: ExportIncident | null;
      readonly recording: DebugRecording | null;
    }
  | { readonly kind: "pending" }
  /**
   * The capture is no candidate: the host could not prove the current recording's provenance, or (on the main side,
   * `PlayerBridge.captureExport`) the store's view of the session is not the publication the host observed.
   */
  | { readonly kind: "refused"; readonly reason: "provenance" | "identity" };

/**
 * The host's session-free reads (`PlayerBridge.read`), by name, for their type (`ReadOp`): ops of no session
 * (`WorkerOp`), each of which reads the session its arguments name.
 */
const READ_OPS = {
  debugView: true,
  captureKeep: true,
  captureCheckpoint: true,
  randomTried: true,
  captureStorage: true,
  captureRecording: true,
} as const satisfies { readonly [O in WorkerOp]?: true };
export type ReadOp = keyof typeof READ_OPS;
/**
 * Each read op with its arguments and its result, from its definition (`op-catalogue.ts`): the arguments without the
 * `session` that `read` inserts. A read of another op, or with other arguments, does not compile. The arguments are
 * checked again by the host at run time; the result is the same build's, so it is not checked when it arrives.
 */
export type ReadOps = {
  readonly [O in ReadOp]: {
    readonly args: Omit<OpArgs<O>, "session">;
    readonly result: OpResult<O>;
  };
};
/**
 * `read`'s call after the session for each read op, distributed so that an op and its arguments stay paired: no
 * arguments for a read whose only argument is the session.
 */
export type ReadCall<O extends ReadOp> = O extends unknown
  ? ReadOps[O]["args"] extends Record<string, never>
    ? [op: O]
    : [op: O, args: ReadOps[O]["args"]]
  : never;
