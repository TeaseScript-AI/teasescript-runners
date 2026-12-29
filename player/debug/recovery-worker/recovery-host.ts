import type { BuildIdentity } from "../../engine-bridge/protocol.js";
import { isViewRequest } from "../../engine-bridge/ops/trace.js";
import type { HostPort } from "../../engine-bridge/worker-host.js";
import { isRecord } from "../../../src/values/records.js";
import type { RecordingSnapshot } from "../../persistence/debug-recording/recording-facts.js";
import { debugViewOf } from "../debug-view.js";
import { recover } from "../recovery.js";
import type { ArtifactSource, ReplayCandidate } from "../replay-host.js";
import { SeekRead, type Sought } from "../seek.js";
import type { FromRecovery } from "./recovery-protocol.js";

/** What the recovery Worker's host reads with: a lent cut of a recording, this build, and its artifacts. */
export interface RecoveryHostDeps {
  /** Reads recording `name` through row `through`, its read closed before it resolves; `signal` ends it early. */
  readonly read: (name: string, through: number, signal: AbortSignal) => Promise<RecordingSnapshot>;
  readonly build: BuildIdentity;
  readonly artifacts: ArtifactSource;
}

/**
 * The recovery Worker's host (#3040 design round 11, steps 2 to 4): one lease, read in this Worker and closed before
 * recovery proves or replays anything (`returned`), then the recovered point, whose runner stays here; its only surface
 * is Debug's view of it, untraced. A lease to seek in (Debug's rewind) is read the same way and kept for every seek; each
 * point found is an engine host of its own on the seek's channel. A second lease and anything else are not read.
 */
export function startRecoveryHost(port: HostPort, deps: RecoveryHostDeps): void {
  const post = (message: FromRecovery) => port.post(message);
  let leased = false;
  const lease = new AbortController();
  let candidate: ReplayCandidate | null = null;
  // The read a seek lease gave, once read; else why it could not be read.
  let sought: Promise<SeekRead | string> | null = null;
  // Each channel's listener, by the seek that opened it.
  const channels = new Map<number, (data: unknown) => void>();
  port.listen((message) => {
    if (!isRecord(message)) return;
    if (message["kind"] === "return") lease.abort();
    else if (message["kind"] === "lease" && !leased) {
      const { name, through, activation } = message;
      if (
        typeof name !== "string" ||
        !Number.isSafeInteger(through) ||
        !isRecord(activation) ||
        typeof activation["connection"] !== "string" ||
        !Number.isSafeInteger(activation["id"])
      )
        return;
      leased = true;
      // EVIDENCE: validation: both are safe integers, checked above.
      const [id, last] = [activation["id"] as number, through as number];
      const pinned = { connection: activation["connection"], id };
      if (message["seek"] === true) {
        sought = deps.read(name, last, lease.signal).then(
          (snapshot) => {
            post({ kind: "returned", read: true });
            try {
              return new SeekRead(snapshot, pinned, deps.build, deps.artifacts);
            } catch (error) {
              return `the recording could not be read: ${String(error)}`;
            }
          },
          (error: unknown) => {
            post({ kind: "returned", read: false });
            return `the lease's read failed: ${String(error)}`;
          },
        );
        return;
      }
      void deps.read(name, last, lease.signal).then(
        (snapshot) => {
          post({ kind: "returned", read: true });
          return recover(snapshot, pinned, deps.build, deps.artifacts).then(
            ({ point }) => {
              candidate = point?.candidate ?? null;
              post({
                kind: "recovered",
                point:
                  point === null
                    ? null
                    : { witness: point.witness, revision: point.candidate.revision },
              });
            },
            (error: unknown) => {
              console.error("[playroom] recovery failed", error);
              post({ kind: "recovered", point: null });
            },
          );
        },
        () => post({ kind: "returned", read: false }),
      );
    } else if (message["kind"] === "seek" && Number.isSafeInteger(message["id"])) {
      // EVIDENCE: validation: checked a safe integer above.
      const id = message["id"] as number;
      const witness = message["witness"];
      const answer = (found: Extract<FromRecovery, { kind: "sought" }>["found"], reason?: string) =>
        post(
          reason === undefined
            ? { kind: "sought", id, found }
            : { kind: "sought", id, found, reason },
        );
      if (sought === null) return answer("failed", "no lease to seek in");
      if (!Number.isSafeInteger(witness)) return answer("failed", "no witness row");
      // EVIDENCE: validation: checked a safe integer above.
      const row = witness as number;
      void sought
        .then<string | Sought>((read) => (typeof read === "string" ? read : read.seek(row)))
        .then(
          (result) => {
            if (typeof result === "string") return answer("failed", result);
            if (result.kind !== "found") return answer(result.kind, result.reason);
            const channel: HostPort = {
              post: (data) => port.post({ kind: "bridge", channel: id, data }),
              listen: (listener) => void channels.set(id, listener),
            };
            answer(result.pass.inspect(result.target, channel));
          },
          (error: unknown) => {
            console.error("[playroom] the rewind's seek failed", error);
            answer("failed", String(error));
          },
        );
    } else if (message["kind"] === "bridge" && Number.isSafeInteger(message["channel"])) {
      // EVIDENCE: validation: checked a safe integer above.
      channels.get(message["channel"] as number)?.(message["data"]);
    } else if (message["kind"] === "close" && Number.isSafeInteger(message["channel"])) {
      // EVIDENCE: validation: checked a safe integer above.
      channels.delete(message["channel"] as number);
    } else if (message["kind"] === "view" && Number.isSafeInteger(message["id"])) {
      // EVIDENCE: validation: checked a safe integer above.
      const id = message["id"] as number;
      const request = message["request"];
      post({
        kind: "view",
        id,
        view:
          candidate === null || !isViewRequest(request)
            ? null
            : debugViewOf(candidate.runner, null, 0, request),
      });
    }
  });
  post({ kind: "ready" });
}
