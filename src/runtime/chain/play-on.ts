import type { CapturedMediaAdmission } from "../actions/capture.js";
import { recordUndisturbedProgress, undisturbedEndMs } from "../background/media.js";
import type { PermanentButtonProjection } from "../background/permanent-buttons.js";
import { randomDrawPending } from "../operations/model.js";
import { recordObservation } from "../operations/observe-time.js";
import { type RuntimeTimedWork, runtimeTimedWork } from "../operations/timed-work.js";
import { MAX_RUNTIME_SESSION_TIME_MS } from "../snapshot/state.js";
import { copyPlainData } from "../values/plain-data.js";
import { type GeneratedState, runningBlock } from "./chain.js";
import { generatedButtonProjection, type GeneratedSessionView } from "./host-operations.js";
import type {
  GeneratedCompletion,
  GeneratedMediaReport,
  GeneratedObservation,
  GeneratedRunResult,
  PlayedSession,
} from "./session.js";

// What `playOn` (`session.ts`) does inside its operation: `docs/runtime/EXECUTION.md#playing-on-without-playback`.

/** Detached from the session (ADR 0025), and no whole view: copying one at each stop cost much of the gain (#7751). */
export interface GeneratedPlayPoint extends Pick<
  GeneratedSessionView,
  "status" | "failure" | "currentSessionTimeMs" | "foregroundAction" | "forcedRandomChoices"
> {
  readonly timedWork: readonly RuntimeTimedWork[];
  readonly sounds: readonly GeneratedSound[];
  readonly buttons: readonly PermanentButtonProjection[];
}

export interface GeneratedSound {
  readonly mediaId: number;
  readonly loaded: boolean;
  /** For the next move alone: the whole millisecond to observe that covers its end if nothing changes how it plays. */
  readonly endsAtMs: number | null;
}

export type GeneratedHostMove =
  | { readonly kind: "observe"; readonly nowMs: number }
  | { readonly kind: "load"; readonly mediaId: number; readonly report: unknown }
  | { readonly kind: "complete"; readonly request: unknown };

/** The outcomes of a move's single operation that change nothing. */
export type GeneratedMoveRefusal = Exclude<
  (GeneratedObservation | GeneratedMediaReport | GeneratedCompletion)["outcome"],
  { readonly kind: "observed" | "accepted" | "completed" }
>;

/** Its `events` are always empty. */
export interface GeneratedPlay extends GeneratedRunResult {
  /** Why the host's last move, or the whole call at a paused draw, was refused; `null` where the host ended the call. */
  readonly refusal: GeneratedMoveRefusal | null;
}

export function playThrough(
  inside: PlayedSession,
  host: (point: GeneratedPlayPoint) => GeneratedHostMove | null,
  capturedMedia: CapturedMediaAdmission | undefined,
): GeneratedPlay {
  const paused = randomDrawPending(inside.state());
  if (paused !== null) return { events: [], refusal: paused };
  for (;;) {
    const { unadmitted } = inside.drive();
    if (unadmitted !== undefined) return { events: [], unadmitted, refusal: null };
    const move = host(pointOf(inside.state(), inside.chain));
    if (move === null) return { events: [], refusal: null };
    const refusal = doMove(inside, move, capturedMedia);
    if (refusal !== null) return { events: [], refusal };
  }
}

function pointOf(state: GeneratedState, chain: PlayedSession["chain"]): GeneratedPlayPoint {
  const { status, failure, currentSessionTimeMs, foregroundAction, backgroundActions } = state;
  const forcedRandomChoices = state.randomControl?.forcedChoices ?? 0;
  return {
    ...copyPlainData(
      { status, failure, currentSessionTimeMs, foregroundAction, forcedRandomChoices },
      "publish",
    ),
    timedWork: runtimeTimedWork({
      status,
      foregroundAction,
      backgroundActions,
      queuedBlocks: state.pendingTimerHandlers.length,
      suspendedAtMs: runningBlock(chain)?.interruption.startedAtMs ?? null,
    }),
    sounds: backgroundActions.flatMap((action) =>
      action.kind === "media"
        ? [
            {
              mediaId: action.media.mediaId,
              loaded: action.media.loaded,
              endsAtMs:
                status === "failed"
                  ? null
                  : undisturbedEndMs(
                      action.media,
                      state.observedSessionTimeMs,
                      MAX_RUNTIME_SESSION_TIME_MS,
                    ),
            },
          ]
        : [],
    ),
    buttons: generatedButtonProjection(state, chain),
  };
}

/** Gives why the move was refused, or `null`. */
function doMove(
  inside: PlayedSession,
  move: GeneratedHostMove,
  capturedMedia: CapturedMediaAdmission | undefined,
): GeneratedMoveRefusal | null {
  switch (move.kind) {
    case "observe": {
      const state = inside.state();
      const { nowMs } = move;
      const refusal = recordObservation(state, nowMs, []);
      if (refusal !== null) return refusal;
      // A failed session records the time but no playback, as `recordObservation` with reports.
      if (state.status !== "failed")
        for (const action of state.backgroundActions)
          if (action.kind === "media") recordUndisturbedProgress(action.media, nowMs);
      inside.catchUp();
      return null;
    }
    case "load": {
      const { outcome } = inside.load(move.mediaId, move.report);
      return outcome.kind === "accepted" ? null : outcome;
    }
    case "complete": {
      const { outcome } = inside.answer(move.request, capturedMedia);
      return outcome.kind === "completed" ? null : outcome;
    }
  }
}
