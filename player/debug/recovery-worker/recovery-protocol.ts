import type { DebugView, DebugViewRequest } from "../debug-view.js";
import { isRecord } from "../../../src/values/records.js";
import type { Activation } from "../../persistence/debug-recording/recording-reader.js";
import type { Introduction } from "../../engine-bridge/session-protocol.js";

/*
 * The messages between the page and its recovery Worker (#3040 design round 11, steps 2 to 4): the page lends one
 * committed cut of the recording it holds. After a lost engine Worker, once recovery found a point, it reads Debug's view
 * of it. For Debug's rewind (`seek`), it asks for points, and each point found is served as an engine host of its own on
 * a channel (`bridge`).
 */

/**
 * What the page sends: the lease of a cut, to recover from or, with `seek`, to seek in; its early return; a Debug view of
 * the point recovered; a seek; and a channel's messages and its close.
 */
export type ToRecovery =
  | {
      readonly kind: "lease";
      /** The recording's database, which the page holds. */
      readonly name: string;
      /** Its last committed row the read takes. */
      readonly through: number;
      readonly activation: Activation;
      readonly seek?: true;
    }
  | { readonly kind: "return" }
  | { readonly kind: "view"; readonly id: number; readonly request: DebugViewRequest }
  /** Seeks the witness on row `witness`; a point found is served on channel `id`. */
  | { readonly kind: "seek"; readonly id: number; readonly witness: number }
  | { readonly kind: "bridge"; readonly channel: number; readonly data: unknown }
  | { readonly kind: "close"; readonly channel: number };

/**
 * What the Worker sends: that it holds the lock of its life (`openRecoveryWorker`); that it listens, before which a
 * message to it is lost (its entry loads its host first); the lease returned, its read closed; the point recovered; a
 * view; a seek's answer, with the session and introduction its channel serves where it found the point; and a channel's
 * messages.
 */
export type FromRecovery =
  | { readonly kind: "alive" }
  | { readonly kind: "ready" }
  | { readonly kind: "returned"; readonly read: boolean }
  | { readonly kind: "recovered"; readonly point: RecoveredAt | null }
  | { readonly kind: "view"; readonly id: number; readonly view: DebugView | null }
  | {
      readonly kind: "sought";
      readonly id: number;
      readonly found: SoughtPoint | "gone" | "failed";
      /** Why none was found, for the page's console. */
      readonly reason?: string;
    }
  | { readonly kind: "bridge"; readonly channel: number; readonly data: unknown };

/** A point a seek found: its session on the seek's channel, and that session's introduction there. */
export interface SoughtPoint {
  readonly session: string;
  readonly introduction: Introduction;
}

/** A recovered point, by its witness's row and the revision it stands at. */
export interface RecoveredAt {
  readonly witness: number;
  readonly revision: number;
}

const isCount = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0;

/** `value` read as a message from the recovery Worker; `null` where it is none. */
export function readFromRecovery(value: unknown): FromRecovery | null {
  if (!isRecord(value)) return null;
  switch (value["kind"]) {
    case "alive":
      return { kind: "alive" };
    case "ready":
      return { kind: "ready" };
    case "returned":
      return typeof value["read"] === "boolean" ? { kind: "returned", read: value["read"] } : null;
    case "recovered": {
      const point = value["point"];
      if (point === null) return { kind: "recovered", point: null };
      return isRecord(point) && isCount(point["witness"]) && isCount(point["revision"])
        ? { kind: "recovered", point: { witness: point["witness"], revision: point["revision"] } }
        : null;
    }
    case "view": {
      if (!isCount(value["id"]) || (value["view"] !== null && !isRecord(value["view"])))
        return null;
      // EVIDENCE: invariant: the Worker's view is `debugViewOf`'s, made from this build's modules, as the host's is.
      const view = value["view"] as DebugView | null;
      return { kind: "view", id: value["id"], view };
    }
    case "sought": {
      const found = value["found"];
      if (!isCount(value["id"])) return null;
      if (found === "gone" || found === "failed") {
        const reason = value["reason"];
        return typeof reason === "string"
          ? { kind: "sought", id: value["id"], found, reason }
          : { kind: "sought", id: value["id"], found };
      }
      if (
        !isRecord(found) ||
        typeof found["session"] !== "string" ||
        !isRecord(found["introduction"])
      )
        return null;
      const given: unknown = found["introduction"];
      // EVIDENCE: invariant: the introduction is `HeldSession.introduce`'s, made from this build's modules.
      const introduction = given as Introduction;
      return {
        kind: "sought",
        id: value["id"],
        found: { session: found["session"], introduction },
      };
    }
    case "bridge":
      return isCount(value["channel"])
        ? { kind: "bridge", channel: value["channel"], data: value["data"] }
        : null;
    default:
      return null;
  }
}
