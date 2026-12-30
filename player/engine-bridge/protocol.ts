/**
 * The versioned bridge between the Playroom and the engine Worker that owns its builds and sessions. Messages are plain
 * structured-clone data, which `transport.ts` carries at any depth. Each side checks the envelope of every message it
 * receives; the Worker also checks each op's arguments. Reply payloads come from the same build (`ready.build`) and are not checked again.
 */

import { isPlainRecord } from "./argument-checks.js";

export const BRIDGE_VERSION = 1;

/** Which build a side belongs to; every field is `null` where it is unknown, such as in tests. */
export interface BuildIdentity {
  readonly commit: string | null;
  readonly dirty: boolean | null;
  readonly mode: string | null;
  readonly appVersion: string | null;
}

export interface BridgeRequest {
  readonly v: typeof BRIDGE_VERSION;
  readonly kind: "request";
  /** Increases with every request a client sends. */
  readonly id: number;
  /** The session the op works on, or `null` for an op on the Worker itself. */
  readonly session: string | null;
  /** The session revision the caller acted on; `null` where the op reads no session. */
  readonly basis: number | null;
  readonly op: string;
  readonly args: unknown;
  /**
   * Present where the page records the request for Debug's recording: its reply then carries the host's evidence
   * (`BridgeEvidence`), and the Worker's save of the session may follow it (`BridgeSave`).
   */
  readonly saves?: true;
}

/**
 * What the host tells Debug's recording of a request it answered (`BridgeRequest.saves`, #3040 design round 10): its
 * connection-local serials at dispatch and settlement (for `halt`, at receipt and acknowledgement), each load of a
 * plan's debug form the op made, in order, with its effective outcome, and where a catch-up's step returned.
 */
export interface BridgeEvidence {
  readonly serials: readonly [number, number];
  readonly loads?: readonly DebugLoadNote[];
  readonly boundary?: "yield" | "terminal" | "throw";
}

/**
 * A debug form load's effective outcome for the op that asked for it: the form, by its artifact reference and whether
 * a sidecar came with it (`artifact-reference.ts`); unavailable, with why; or a load that rejected, with its error's
 * class and message, which the form's cell does not keep.
 */
export type DebugLoadNote =
  | { readonly kind: "available"; readonly reference: string; readonly sidecar: boolean }
  | { readonly kind: "unavailable"; readonly reason: string }
  | { readonly kind: "rejected"; readonly class: string; readonly message: string };

export type BridgeReply =
  | {
      readonly v: typeof BRIDGE_VERSION;
      readonly kind: "reply";
      readonly id: number;
      readonly session: string | null;
      readonly ok: true;
      /** The session's revision after the op, or `null` for an op on the Worker itself. */
      readonly revision: number | null;
      /** How many of the session's events the reply's data includes, or `null` where it includes none. */
      readonly eventsThrough: number | null;
      readonly result: unknown;
      /** The session's view after the op, where the op returns one. */
      readonly view: unknown;
      /** How many steps a catch-up's step took (`stepCatchUp`), where the op made any: what its replay repeats. */
      readonly progress?: number;
      readonly evidence?: BridgeEvidence;
    }
  | {
      readonly v: typeof BRIDGE_VERSION;
      readonly kind: "reply";
      readonly id: number;
      readonly session: string | null;
      readonly ok: false;
      readonly error: BridgeError;
      readonly evidence?: BridgeEvidence;
    };

/** The only message the Worker sends unasked: its module loaded. */
export interface BridgeReady {
  readonly v: typeof BRIDGE_VERSION;
  readonly kind: "ready";
  readonly build: BuildIdentity;
}

/**
 * A session's save for Debug's recording (`SaveSpacing`), which the Worker sends right after the success reply `id`
 * whose publication it saves: the session's revision then, how many of its events the host had handed out, the save's
 * SHA-256, the save and its context.
 */
export interface BridgeSave {
  readonly v: typeof BRIDGE_VERSION;
  readonly kind: "save";
  readonly id: number;
  readonly session: string;
  readonly revision: number;
  readonly delivered: number;
  readonly digest: string;
  /** The work of the session's requests since its previous save, in ms (`SaveSpacing.work`). */
  readonly work: number;
  /** The work of the last of them, whose reply the save follows, in ms: at most `work`. */
  readonly closing: number;
  readonly save: string;
  readonly context: Record<string, unknown>;
}

/** Why the bridge refused a request, before any effect. */
export type BridgeRefusal =
  "version" | "envelope" | "unknownOp" | "arguments" | "order" | "session" | "basis" | "halted";

/**
 * A failed request. `bridge` errors are refusals (`code` names which); `engine` errors are what the op threw, with the
 * class name, code and details it had, and whether its session ended (`ended`: no later op may use it); `worker` errors
 * are a part of the Worker's own code that failed to load (`worker-part.ts`), with the load error's class and message.
 */
export interface BridgeError {
  readonly kind: "bridge" | "engine" | "worker";
  readonly class: string;
  readonly code: string | null;
  readonly message: string;
  readonly info?: unknown;
  readonly ended: boolean;
}

const REQUEST_KEYS = ["v", "kind", "id", "session", "basis", "op", "args"] as const;
const REPLY_OK_KEYS = [
  "v",
  "kind",
  "id",
  "session",
  "ok",
  "revision",
  "eventsThrough",
  "result",
  "view",
] as const;
const REPLY_ERROR_KEYS = ["v", "kind", "id", "session", "ok", "error"] as const;
const SAVE_KEYS = [
  "v",
  "kind",
  "id",
  "session",
  "revision",
  "delivered",
  "digest",
  "work",
  "closing",
  "save",
  "context",
] as const;
const BUILD_KEYS = ["commit", "dirty", "mode", "appVersion"] as const;

/** Whether `value` has exactly `required` own keys, plus any of `optional`. */
function hasKeys(
  value: Record<string, unknown>,
  required: readonly string[],
  optional: readonly string[] = [],
): boolean {
  const keys = Object.keys(value);
  return (
    required.every((key) => Object.hasOwn(value, key)) &&
    keys.every((key) => required.includes(key) || optional.includes(key))
  );
}

const isId = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value > 0;
const isRevision = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
const isNullableString = (value: unknown): value is string | null =>
  value === null || typeof value === "string";

const isDigest = (value: unknown): value is string =>
  typeof value === "string" && /^[0-9a-f]{64}$/u.test(value);

function isLoadNote(value: unknown): value is DebugLoadNote {
  if (!isPlainRecord(value)) return false;
  if (value.kind === "available")
    return (
      hasKeys(value, ["kind", "reference", "sidecar"]) &&
      isDigest(value.reference) &&
      typeof value.sidecar === "boolean"
    );
  if (value.kind === "unavailable")
    return hasKeys(value, ["kind", "reason"]) && typeof value.reason === "string";
  return (
    value.kind === "rejected" &&
    hasKeys(value, ["kind", "class", "message"]) &&
    typeof value.class === "string" &&
    typeof value.message === "string"
  );
}

function isEvidence(value: unknown): value is BridgeEvidence {
  if (!isPlainRecord(value) || !hasKeys(value, ["serials"], ["loads", "boundary"])) return false;
  const { serials, loads, boundary } = value;
  return (
    Array.isArray(serials) &&
    serials.length === 2 &&
    isId(serials[0]) &&
    isId(serials[1]) &&
    serials[0] < serials[1] &&
    (loads === undefined || (Array.isArray(loads) && loads.every(isLoadNote))) &&
    (boundary === undefined ||
      boundary === "yield" ||
      boundary === "terminal" ||
      boundary === "throw")
  );
}

/** The request in `value`, or why it is not one: a different version, or another envelope. */
export function readRequest(value: unknown): BridgeRequest | "version" | "envelope" {
  if (!isPlainRecord(value)) return "envelope";
  if (value.v !== BRIDGE_VERSION) return "version";
  const { kind, id, session, basis, op, args, saves } = value;
  if (
    !hasKeys(value, REQUEST_KEYS, ["saves"]) ||
    kind !== "request" ||
    !isId(id) ||
    !isNullableString(session) ||
    !(basis === null || isRevision(basis)) ||
    typeof op !== "string" ||
    op === "" ||
    !(saves === undefined || saves === true)
  )
    return "envelope";
  return { v: BRIDGE_VERSION, kind, id, session, basis, op, args, ...(saves ? { saves } : {}) };
}

function isBridgeError(value: unknown): value is BridgeError {
  return (
    isPlainRecord(value) &&
    hasKeys(value, ["kind", "class", "code", "message", "ended"], ["info"]) &&
    (value.kind === "bridge" || value.kind === "engine" || value.kind === "worker") &&
    typeof value.class === "string" &&
    isNullableString(value.code) &&
    typeof value.message === "string" &&
    typeof value.ended === "boolean"
  );
}

export function isBuildIdentity(value: unknown): value is BuildIdentity {
  return (
    isPlainRecord(value) &&
    hasKeys(value, BUILD_KEYS) &&
    isNullableString(value.commit) &&
    (value.dirty === null || typeof value.dirty === "boolean") &&
    isNullableString(value.mode) &&
    isNullableString(value.appVersion)
  );
}

export function sameBuild(left: BuildIdentity, right: BuildIdentity): boolean {
  return BUILD_KEYS.every((key) => left[key] === right[key]);
}

/** The Worker's message in `value`, a reply, a save or `ready`, or `null` when it is none of these. */
export function readWorkerMessage(value: unknown): BridgeReply | BridgeReady | BridgeSave | null {
  if (!isPlainRecord(value) || value.v !== BRIDGE_VERSION) return null;
  const v = BRIDGE_VERSION;
  if (value.kind === "ready") {
    const { build } = value;
    return hasKeys(value, ["v", "kind", "build"]) && isBuildIdentity(build)
      ? { v, kind: "ready", build }
      : null;
  }
  if (value.kind === "save") {
    const { id, session, revision, delivered, digest, work, closing, save, context } = value;
    return hasKeys(value, SAVE_KEYS) &&
      isId(id) &&
      typeof session === "string" &&
      isRevision(revision) &&
      isRevision(delivered) &&
      typeof digest === "string" &&
      /^[0-9a-f]{64}$/u.test(digest) &&
      typeof work === "number" &&
      Number.isFinite(work) &&
      typeof closing === "number" &&
      closing >= 0 &&
      closing <= work &&
      typeof save === "string" &&
      isPlainRecord(context)
      ? { v, kind: "save", id, session, revision, delivered, digest, work, closing, save, context }
      : null;
  }
  const { id, session } = value;
  if (value.kind !== "reply" || !isId(id) || !isNullableString(session)) return null;
  const { evidence } = value;
  if (evidence !== undefined && !isEvidence(evidence)) return null;
  const withEvidence = evidence === undefined ? {} : { evidence };
  if (value.ok === true) {
    const { revision, eventsThrough, result, view, progress } = value;
    return hasKeys(value, REPLY_OK_KEYS, ["progress", "evidence"]) &&
      (revision === null || isRevision(revision)) &&
      (eventsThrough === null || isRevision(eventsThrough)) &&
      (progress === undefined || isRevision(progress))
      ? {
          v,
          kind: "reply",
          id,
          session,
          ok: true,
          revision,
          eventsThrough,
          result,
          view,
          ...(progress === undefined ? {} : { progress }),
          ...withEvidence,
        }
      : null;
  }
  if (value.ok === false) {
    const { error } = value;
    return hasKeys(value, REPLY_ERROR_KEYS, ["evidence"]) && isBridgeError(error)
      ? { v, kind: "reply", id, session, ok: false, error, ...withEvidence }
      : null;
  }
  return null;
}

export function refusal(code: BridgeRefusal, message: string): BridgeError {
  return { kind: "bridge", class: "BridgeRefusal", code, message, ended: false };
}
