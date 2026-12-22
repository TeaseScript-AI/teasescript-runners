import type { RuntimeScriptStorageEntrySnapshot } from "../../../src/index.js";
import type { PlayerEvent } from "../../runtime/runtime-adapter.js";
import type { HistoryMarks } from "../../debug/debug-history-marks.js";
import type { PlayerForegroundPresentation } from "../../presentation/model.js";
import { exactly, isEventLog, isRecord } from "../argument-checks.js";
import { refusedOp } from "../refused-op.js";
import type { BridgeOps } from "../worker-host.js";

/*
 * The ops of Debug's rewind (DEBUGGER.md "Rewind"), whose senders the Playroom's Debug presentation has. The host
 * checks each request, then refuses it by name (`refusedOp`); no history is kept. The request and reply types, which
 * the presentation reads, stay. Debug on generated code is #3027.
 */

/**
 * A state Debug can restore: its snapshot under `id`, and the events that led to it, named by the event log of its
 * lineage and the fixed count of that log's events.
 */
export interface HistoryPosition {
  readonly id: number;
  readonly log: string;
  readonly eventCount: number;
  readonly sceneTimeMs: number;
  readonly marks: HistoryMarks;
}

/** How the session answered a point's interaction: its transcript row (`null` for a timed-out button) and its text. */
interface HistoryResponse {
  readonly rowId: string | null;
  readonly text: string | null;
}

/** A rewind point: the state when an interaction was newly presented, under its stable ID. */
interface HistoryPoint extends HistoryPosition {
  readonly actionId: number;
  readonly foreground: PlayerForegroundPresentation;
  readonly response: HistoryResponse | null;
}

/** While a restored state is shown: how many points lead to it, the state shown, and Forward's states. */
interface HistoryInspection {
  readonly points: number;
  readonly shown: HistoryPosition;
  readonly future: HistoryPosition | null;
  readonly canForward: boolean;
  readonly adopting: boolean;
}

/** The whole timeline, as `historyRenew` and a resync send it. */
export interface HistoryTimeline {
  readonly history: number;
  readonly enrollment: number;
  readonly revision: number;
  readonly points: readonly HistoryPoint[];
  readonly inspection: HistoryInspection | null;
  readonly complete: boolean;
  readonly memoryChars: number;
  readonly spilledCount: number;
}

/** A change of the timeline from revision `from` to `to`; the main side applies it only at its own revision. */
export interface HistoryDelta {
  readonly history: number;
  readonly enrollment: number;
  readonly from: number;
  readonly to: number;
  readonly appended: readonly HistoryPoint[];
  readonly responses: readonly { readonly point: number; readonly response: HistoryResponse }[];
  /** How many points remain after a truncation (an adoption), or `null` when none were removed. */
  readonly retained: number | null;
  readonly inspection: HistoryInspection | null;
  readonly complete: boolean;
  readonly memoryChars: number;
  readonly spilledCount: number;
}

/** What a rewind adoption replaces the saved values with: the shown state's script storage, at its revision. */
export interface StorageCapture {
  readonly revision: number;
  readonly entries: readonly RuntimeScriptStorageEntrySnapshot[];
  /** Whether the state's saved values are persistent: only then does an adoption write them. */
  readonly persistent: boolean;
}

/**
 * The result of a rewind or history op as the protocol states it: the delta of the history's timeline, a step prepared
 * for the page to commit or drop (with its candidate session's introduction), or why it was refused.
 */
export type HistoryOpResult =
  | { readonly kind: "refused"; readonly reason: string }
  | { readonly kind: "prepared"; readonly history: number; readonly step: number }
  | {
      readonly kind: "done";
      readonly delta: HistoryDelta | null;
      /** The host session made live (Return, an adoption, Debug off's reinstatement), or `null`. */
      readonly live: string | null;
      /** The host sessions the change released. */
      readonly released: readonly string[];
    };

/**
 * What `historyRenew` replies: the new history's whole timeline, after its enrollment; that its owner or its intent is
 * no longer current (`stale`); that a close failed, now or earlier for this Playroom (`closeFailed`: nothing opened); or
 * why it did not open after its closes (`refused`). Each but `stale` names the host sessions its closes released.
 */
export type HistoryRenewed =
  | { readonly kind: "stale" }
  | {
      readonly kind: "renewed";
      readonly timeline: HistoryTimeline;
      readonly released: readonly string[];
    }
  | {
      readonly kind: "closeFailed" | "refused";
      readonly reason: string;
      readonly released: readonly string[];
    };

const CLOSE_REASONS: readonly string[] = ["debugOff", "replacement", "import", "clear", "disposal"];
const OBLIGATION_REASONS: readonly string[] = ["debugOff", "import", "clear"];
const isSerial = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value > 0;
const isOwner = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
// A close a renewal carries: a retirement's, or Debug off's after an adoption that succeeded.
const isObligation = (value: unknown): value is HistoryCloseObligation =>
  isRecord(value) &&
  exactly(value, ["history", "by"], ["adoptionSucceeded"]) &&
  isSerial(value.history) &&
  typeof value.by === "string" &&
  OBLIGATION_REASONS.includes(value.by) &&
  (value.by === "debugOff"
    ? value.adoptionSucceeded === true
    : value.adoptionSucceeded === undefined);

/** A close a renewal carries: the history, why it closes, and the outcome of an adoption Debug off waited for. */
export interface HistoryCloseObligation {
  readonly history: number;
  readonly by: "debugOff" | "import" | "clear";
  readonly adoptionSucceeded?: boolean | undefined;
}

/**
 * What `historyClose`'s check admits: the history, why it closes, an adoption's outcome, and the Playroom claim generation
 * that sends it (`PlayerBridge.claim`). A close by `disposal` names every history of the connection.
 */
export interface HistoryCloseArguments {
  readonly history: number;
  readonly by: "debugOff" | "replacement" | "import" | "clear" | "disposal";
  readonly adoptionSucceeded?: boolean | undefined;
  readonly owner: number;
}

/**
 * What `historyRenew`'s check admits: the new history's intent, the Playroom claim generation that sends it, the session
 * it enrolls (or none), and the closes it carries.
 */
export interface HistoryRenewArguments {
  readonly intent: number;
  readonly owner: number;
  readonly session: string | null;
  readonly closes: readonly HistoryCloseObligation[];
}

/** What `rewindBack`'s check admits: the history, its point, the live session, and the point's events. */
export interface RewindBackArguments {
  readonly history: number;
  readonly point: number;
  readonly live: string;
  readonly events: readonly PlayerEvent[];
}

/** What `rewindAdopt`'s check admits: an adoption begun, or ended as it succeeded or failed. */
type RewindAdoptArguments = { readonly history: number } & (
  | { readonly phase: "begin"; readonly succeeded?: undefined }
  | { readonly phase: "end"; readonly succeeded: boolean }
);

export function historyOps() {
  return {
    captureStorage: refusedOp<{ readonly session: string }, StorageCapture, "none">(
      "captureStorage",
      {
        session: "none",
        checkArguments: (args): args is { readonly session: string } =>
          isRecord(args) && exactly(args, ["session"]) && typeof args.session === "string",
      },
    ),
    historyRenew: refusedOp<HistoryRenewArguments, HistoryRenewed, "none">("historyRenew", {
      session: "none",
      checkArguments: (args): args is HistoryRenewArguments =>
        isRecord(args) &&
        exactly(args, ["intent", "owner", "session", "closes"]) &&
        isSerial(args.intent) &&
        isOwner(args.owner) &&
        (args.session === null || typeof args.session === "string") &&
        Array.isArray(args.closes) &&
        args.closes.every(isObligation),
    }),
    historyClose: refusedOp<HistoryCloseArguments, HistoryOpResult, "none">("historyClose", {
      session: "none",
      checkArguments: (args): args is HistoryCloseArguments =>
        isRecord(args) &&
        exactly(args, ["history", "by", "owner"], ["adoptionSucceeded"]) &&
        isSerial(args.history) &&
        typeof args.by === "string" &&
        CLOSE_REASONS.includes(args.by) &&
        (args.adoptionSucceeded === undefined || typeof args.adoptionSucceeded === "boolean") &&
        isOwner(args.owner),
    }),
    historyTimeline: refusedOp<{ readonly history: number }, HistoryTimeline | null, "none">(
      "historyTimeline",
      {
        session: "none",
        checkArguments: (args): args is { readonly history: number } =>
          isRecord(args) && exactly(args, ["history"]) && isSerial(args.history),
      },
    ),
    rewindBack: refusedOp<RewindBackArguments, HistoryOpResult, "none">("rewindBack", {
      session: "none",
      checkArguments: (args): args is RewindBackArguments =>
        isRecord(args) &&
        exactly(args, ["history", "point", "live", "events"]) &&
        isSerial(args.history) &&
        isSerial(args.point) &&
        typeof args.live === "string" &&
        isEventLog(args.events),
    }),
    rewindForward: refusedOp<
      { readonly history: number; readonly events: readonly PlayerEvent[] },
      HistoryOpResult,
      "none"
    >("rewindForward", {
      session: "none",
      checkArguments: (
        args,
      ): args is { readonly history: number; readonly events: readonly PlayerEvent[] } =>
        isRecord(args) &&
        exactly(args, ["history", "events"]) &&
        isSerial(args.history) &&
        isEventLog(args.events),
    }),
    rewindCommit: refusedOp<
      { readonly history: number; readonly step: number },
      HistoryOpResult,
      "none"
    >("rewindCommit", {
      session: "none",
      checkArguments: (args): args is { readonly history: number; readonly step: number } =>
        isRecord(args) &&
        exactly(args, ["history", "step"]) &&
        isSerial(args.history) &&
        isSerial(args.step),
    }),
    rewindDrop: refusedOp<
      { readonly history: number; readonly step: number },
      HistoryOpResult,
      "none"
    >("rewindDrop", {
      session: "none",
      checkArguments: (args): args is { readonly history: number; readonly step: number } =>
        isRecord(args) &&
        exactly(args, ["history", "step"]) &&
        isSerial(args.history) &&
        isSerial(args.step),
    }),
    rewindReturn: refusedOp<{ readonly history: number }, HistoryOpResult, "none">("rewindReturn", {
      session: "none",
      checkArguments: (args): args is { readonly history: number } =>
        isRecord(args) && exactly(args, ["history"]) && isSerial(args.history),
    }),
    rewindAdopt: refusedOp<RewindAdoptArguments, HistoryOpResult, "none">("rewindAdopt", {
      session: "none",
      checkArguments: (args): args is RewindAdoptArguments =>
        isRecord(args) &&
        exactly(args, ["history", "phase"], ["succeeded"]) &&
        isSerial(args.history) &&
        (args.phase === "begin"
          ? args.succeeded === undefined
          : args.phase === "end" && typeof args.succeeded === "boolean"),
    }),
  } satisfies BridgeOps;
}
