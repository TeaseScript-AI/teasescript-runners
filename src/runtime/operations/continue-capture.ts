import type { ForegroundActionOf } from "../actions/model.js";
import type { RandomDrawPendingOutcome } from "../random/random-control.js";
import { captureExternalData } from "../../external-data-capture.js";
import {
  frozenTemporalContext,
  isValidEpochMilliseconds,
  temporalContextProblem,
  type TemporalContext,
} from "../../temporal.js";
import type { RuntimeSnapshot } from "../snapshot/state.js";
import {
  temporalCaptureAt,
  temporalCaptureShownAt,
  type RuntimeTemporalCapture,
} from "../host-data/temporal-captures.js";
import { isPlainRecord } from "../values/plain-data.js";
import { randomDrawPending } from "./model.js";

export type ContinueCaptureOutcome =
  | { readonly kind: "recorded"; readonly boundaryMs: number }
  | { readonly kind: "invalidCapture"; readonly message: string }
  | RandomDrawPendingOutcome;

/**
 * The session fields a Continue capture reads and writes, without frames, so that a session whose actions carry
 * another owner records it by the same rule. A `RuntimeSnapshot` is one.
 */
export interface ContinueCaptureState extends Pick<
  RuntimeSnapshot,
  | "status"
  | "randomControl"
  | "observedSessionTimeMs"
  | "currentSessionTimeMs"
  | "nextEventSequence"
  | "temporalCaptures"
> {
  readonly foregroundAction: ForegroundActionOf<object> | null;
}

/**
 * Records a Continue capture in `current`, a session state whose frames, if any, stay with its caller: `suspended` is
 * the foreground action a running block interrupted, or `null`. Only `temporalCaptures` changes.
 */
export function recordContinueCaptureIn(
  current: ContinueCaptureState,
  suspended: ForegroundActionOf<object> | null,
  capture: unknown,
): ContinueCaptureOutcome {
  const invalid = (message: string) => ({ kind: "invalidCapture", message }) as const;
  // A paused draw resumes in the date and time context it paused in.
  const paused = randomDrawPending(current);
  if (paused !== null) return paused;
  if (current.status === "failed") return invalid("A failed session accepts no Continue capture.");
  const input = captureExternalData(capture);
  if (
    !input.ok ||
    !isPlainRecord(input.value) ||
    Object.keys(input.value).some((key) => key !== "wallClockMs" && key !== "temporalContext")
  )
    return invalid("A Continue capture must be { wallClockMs, temporalContext? }.");
  const { wallClockMs, temporalContext } = input.value;
  if (typeof wallClockMs !== "number" || !isValidEpochMilliseconds(wallClockMs))
    return invalid("wallClockMs must be whole epoch milliseconds in the years 0000 to 9999.");
  if (temporalContext !== undefined) {
    const problem = temporalContextProblem(temporalContext);
    if (problem !== null) return invalid(`temporalContext is malformed: ${problem}`);
  }
  const boundaryMs = current.observedSessionTimeMs;
  let context = temporalCaptureAt(current.temporalCaptures, boundaryMs).context;
  if (temporalContext !== undefined) {
    // EVIDENCE: validation: temporalContextProblem accepted the captured context above.
    context = frozenTemporalContext(temporalContext as TemporalContext);
  }
  const sinceEventSequence = current.nextEventSequence;
  // A capture replaces the previous one only when nothing happened in between: same boundary, no new event.
  const captures = current.temporalCaptures.filter(
    (entry) => entry.boundaryMs < boundaryMs || entry.sinceEventSequence < sinceEventSequence,
  );
  captures.push({ boundaryMs, sinceEventSequence, epochMs: wallClockMs, context });
  // The list may be long while catch-up is held, so it is replaced element by element rather than spread into a call.
  const needed = neededCaptures(current, suspended, captures);
  current.temporalCaptures.length = 0;
  for (const capture of needed) current.temporalCaptures.push(capture);
  return { kind: "recorded", boundaryMs } as const;
}

/**
 * The captures a session can still use: the one in force now, every later one for saved catch-up, and the one each
 * open interaction was shown with, which validation needs to derive its buttons again.
 */
function neededCaptures(
  snapshot: ContinueCaptureState,
  suspended: ForegroundActionOf<object> | null,
  captures: readonly RuntimeTemporalCapture[],
): RuntimeTemporalCapture[] {
  const kept = new Set([temporalCaptureAt(captures, snapshot.currentSessionTimeMs)]);
  for (const action of [snapshot.foregroundAction, suspended])
    if (action?.kind === "interaction") {
      const shown = temporalCaptureShownAt(
        captures,
        action.createdAtMs,
        action.requestEventSequence,
      );
      if (shown !== undefined) kept.add(shown);
    }
  return captures.filter(
    (capture) => kept.has(capture) || capture.boundaryMs > snapshot.currentSessionTimeMs,
  );
}
