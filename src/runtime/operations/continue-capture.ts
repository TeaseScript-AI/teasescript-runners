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
  wallClockAt,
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
 * Records a Continue capture, or the time the device slept (`recordSleepIn`), in `current`, a session state whose
 * frames, if any, stay with its caller: `suspended` are the foreground actions the running blocks interrupted.
 * Only `temporalCaptures` changes.
 */
export function recordContinueCaptureIn(
  current: ContinueCaptureState,
  suspended: readonly ForegroundActionOf<object>[],
  capture: unknown,
): ContinueCaptureOutcome {
  const invalid = (message: string) => ({ kind: "invalidCapture", message }) as const;
  // A paused draw resumes in the date and time context it paused in.
  const paused = randomDrawPending(current);
  if (paused !== null) return paused;
  const input = captureExternalData(capture);
  if (input.ok && isPlainRecord(input.value) && Object.hasOwn(input.value, "sleptMs"))
    return recordSleepIn(current, suspended, input.value);
  if (current.status === "failed") return invalid("A failed session accepts no Continue capture.");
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
  return addCapture(current, suspended, wallClockMs, context);
}

/**
 * Records `{ sleptMs }`, how far the wall clock ran on while scene time stood still: the moment moves on by it from the
 * observed time. Where in the gap before the next observation the sleep lay is not known; counted from its start, work
 * due in it reads a moment too late rather than one before the sleep, whose time lock would open too early (#8560).
 */
function recordSleepIn(
  current: ContinueCaptureState,
  suspended: readonly ForegroundActionOf<object>[],
  input: Readonly<Record<string, unknown>>,
): ContinueCaptureOutcome {
  const { sleptMs } = input;
  const invalid = (message: string) => ({ kind: "invalidCapture", message }) as const;
  // Checked before the addition, which rounds a small fraction away.
  if (
    Object.keys(input).length !== 1 ||
    typeof sleptMs !== "number" ||
    !Number.isSafeInteger(sleptMs) ||
    sleptMs < 0
  )
    return invalid("A capture after sleep must be { sleptMs }, whole milliseconds from 0.");
  const boundaryMs = current.observedSessionTimeMs;
  const inForce = temporalCaptureAt(current.temporalCaptures, boundaryMs);
  const stoodAtMs = wallClockAt(inForce, boundaryMs);
  // Without a clock there is no moment to move, and a failed session reads none any more.
  if (stoodAtMs === undefined || current.status === "failed")
    return { kind: "recorded", boundaryMs };
  const epochMs = stoodAtMs + sleptMs;
  if (!isValidEpochMilliseconds(epochMs))
    return invalid("sleptMs must give a moment in the years 0000 to 9999.");
  return addCapture(current, suspended, epochMs, inForce.context);
}

/** Adds the capture in force from the observed time on, and drops those the session can no longer use. */
function addCapture(
  current: ContinueCaptureState,
  suspended: readonly ForegroundActionOf<object>[],
  epochMs: number,
  context: TemporalContext,
): ContinueCaptureOutcome {
  const boundaryMs = current.observedSessionTimeMs;
  const sinceEventSequence = current.nextEventSequence;
  // A capture replaces the previous one only when nothing happened in between: same boundary, no new event.
  const captures = current.temporalCaptures.filter(
    (entry) => entry.boundaryMs < boundaryMs || entry.sinceEventSequence < sinceEventSequence,
  );
  captures.push({ boundaryMs, sinceEventSequence, epochMs, context });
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
  suspended: readonly ForegroundActionOf<object>[],
  captures: readonly RuntimeTemporalCapture[],
): RuntimeTemporalCapture[] {
  const kept = new Set([temporalCaptureAt(captures, snapshot.currentSessionTimeMs)]);
  for (const action of [snapshot.foregroundAction, ...suspended])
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
