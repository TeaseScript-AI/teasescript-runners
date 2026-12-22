import { captureExternalData } from "../../external-data-capture.js";
import type { InstructionPlan } from "../../plan/model.js";
import { positiveSafeInteger } from "../../plan/validation-support.js";
import { loadMedia } from "../background/media.js";
import { type RuntimeSnapshot, validSessionTime } from "../snapshot/state.js";
import { isPlainRecord } from "../values/plain-data.js";
import {
  activeMediaAction,
  type MediaEvents,
  type MediaHooks,
  type MediaState,
  type MediaWarnings,
  mediaSpan,
  releaseMediaWait,
  stopMediaAction,
  warnMedia,
  warnUnreachableCues,
} from "./media-lifecycle.js";
import type { RandomDrawPendingOutcome } from "../random/random-control.js";
import { blockMayStart } from "./timer-lifecycle.js";
import type { SettlementOwnerOf } from "./catch-up-state.js";
import { randomDrawPending } from "./model.js";

/**
 * The Playroom's report for one media ID: its initial load result, `loaded` or `failed`, and after a `loaded` report at most
 * one later `failed`, when playback fails after the source loaded.
 */
export type MediaLoadReport =
  | { readonly kind: "loaded"; readonly durationMs: number }
  | { readonly kind: "failed"; readonly message?: string };

export type MediaReportOutcome =
  /** The report changed canonical state. */
  | { readonly kind: "accepted" }
  /**
   * The media is not active, a `loaded` report names already loaded media, or the report names an older segment or no new
   * progress.
   */
  | { readonly kind: "ignored" }
  | { readonly kind: "unknownMedia"; readonly mediaId: number }
  /** Scene time has not caught up with the observed time, or a due block runs first; run the engine and retry. */
  | { readonly kind: "executionPending"; readonly mediaId: number }
  | { readonly kind: "invalidReport"; readonly message: string }
  | RandomDrawPendingOutcome;

/**
 * A load report on any session's state, before its catch-up: the outcome, and for `accepted` the report recorded at
 * the observed time, `events` given what it published. Every other outcome changes nothing. `blockRunning` says whether
 * a block runs now in the state it is given.
 */
export function mediaLoadReport<S extends MediaState<SettlementOwnerOf<S>>>(
  plan: InstructionPlan,
  current: S & Pick<RuntimeSnapshot, "nextMediaId">,
  mediaId: unknown,
  report: unknown,
  events: MediaEvents<S> & MediaWarnings,
  hooks: MediaHooks<S>,
  blockRunning: (state: S) => boolean,
): MediaReportOutcome {
  const paused = randomDrawPending(current);
  if (paused !== null) return paused;
  const parsed = parseLoadReport(report);
  if (!positiveSafeInteger(mediaId) || parsed === null) {
    return {
      kind: "invalidReport",
      message:
        "A media load report needs a media ID and plain data { kind: 'loaded', durationMs } with a finite non-negative duration, or { kind: 'failed' }.",
    };
  }
  if (mediaId >= current.nextMediaId) {
    return { kind: "unknownMedia", mediaId };
  }
  const action = activeMediaAction(current, mediaId);
  // A playback failure after load stops active media as a load failure does; a second load result changes nothing.
  if (
    current.status === "failed" ||
    action === undefined ||
    (action.media.loaded && parsed.kind === "loaded")
  ) {
    return { kind: "ignored" };
  }
  // A load result is host input at the observed time: scene time must have caught up, and a due block runs first.
  if (
    current.currentSessionTimeMs < current.observedSessionTimeMs ||
    blockMayStart(current, blockRunning)
  ) {
    return { kind: "executionPending", mediaId };
  }
  const span = mediaSpan(plan, action.owningInstruction);
  if (parsed.kind === "failed") {
    warnMedia(
      current,
      events,
      "TSW013",
      `Media "${action.media.source}" could not be played${parsed.message === undefined ? "" : `: ${parsed.message}`}.`,
      span,
      hooks,
    );
    stopMediaAction(plan, current, action, events, span, hooks);
  } else {
    const emptyRange = loadMedia(action.media, parsed.durationMs, current.currentSessionTimeMs);
    if (emptyRange !== null) {
      warnMedia(current, events, "TSW013", emptyRange, span, hooks);
      stopMediaAction(plan, current, action, events, span, hooks);
    } else {
      warnUnreachableCues(current, action, span, events, hooks);
      releaseMediaWait(plan, current, mediaId, "loaded", events, span, hooks);
    }
  }
  return { kind: "accepted" } as const;
}

/** Parses the captured plain data of a host report; capture refuses accessors and retains no proxy. */
function parseLoadReport(value: unknown): MediaLoadReport | null {
  const captured = captureExternalData(value);
  if (!captured.ok || !isPlainRecord(captured.value)) return null;
  const record = captured.value;
  if (record.kind === "loaded" && validSessionTime(record.durationMs)) {
    return { kind: "loaded", durationMs: record.durationMs };
  }
  if (
    record.kind === "failed" &&
    (record.message === undefined || typeof record.message === "string")
  ) {
    return record.message === undefined
      ? { kind: "failed" }
      : { kind: "failed", message: record.message };
  }
  return null;
}
