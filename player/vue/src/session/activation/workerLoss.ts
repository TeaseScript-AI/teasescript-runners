import { BridgeLostError } from "../../../../engine-bridge/client.js";
import type { PlayerDebugCall } from "../../../../runtime/runtime-view.js";

/**
 * What the Playroom still knew when the engine's Worker was lost, for the stop dialog's Technical details, as times
 * before the loss; each fact `null` where the page lacks it.
 */
export interface WorkerLoss {
  readonly place: { readonly path: string; readonly line: number } | null;
  /** How long before the loss the shown place was published; `null` unless it is the last publication received. */
  readonly placeAgeMs: number | null;
  readonly calls: readonly PlayerDebugCall[] | null;
  readonly unanswered: { readonly op: string; readonly waitedMs: number } | null;
  /** How long before the loss the Worker last answered; `null` where the place's age gives the time. */
  readonly lastAnswerMs: number | null;
}

/** What the loss reads of the session the host last published: its identity, place and calls. */
export interface LostSession {
  readonly id: string;
  readonly revision: number;
  readonly place: WorkerLoss["place"];
  readonly calls: WorkerLoss["calls"];
}

/** The `WorkerLoss` of a loss's `error` with the session `shown` the host last published, or `null` without its facts. */
export function workerLossOf(error: unknown, shown: LostSession | null): WorkerLoss | null {
  const facts = error instanceof BridgeLostError ? error.facts : null;
  if (facts === null) return null;
  const place = shown?.place ?? null;
  const published = facts.lastPublication;
  // The place's age, where the shown place is the last publication received.
  const current =
    place !== null &&
    published !== null &&
    published.session === shown?.id &&
    published.revision === shown.revision;
  const placeAgeMs = current ? facts.at - published.at : null;
  return Object.freeze({
    place,
    placeAgeMs,
    calls: shown?.calls ?? null,
    unanswered:
      facts.unanswered === null
        ? null
        : { op: facts.unanswered.op, waitedMs: facts.at - facts.unanswered.since },
    lastAnswerMs:
      placeAgeMs !== null || facts.lastAnswer === null ? null : facts.at - facts.lastAnswer,
  });
}
