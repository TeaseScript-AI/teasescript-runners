import { frozenTemporalContext, roundToMillisecond, type TemporalContext } from "../../temporal.js";
import type { ClockFunctionName } from "../../language-facts.js";
import type { PlanSourceLocation } from "../../plan/model.js";
import { copySpan } from "../../plan/source-location.js";
import type { SourceSpan as RichSourceSpan } from "../../source.js";
import { temporalArgumentsProblem } from "../../temporal-builtins.js";
import { RuntimeFault } from "../errors.js";
import type {
  SerializableRuntimeTemporal,
  SerializableRuntimeValue,
} from "../../values/value-shapes.js";
import { clockReading } from "../values/temporal-operations.js";

/**
 * What the host recorded about the player for part of a session (V30 §35): the zone and presentation, and the wall
 * clock. Session start records the first capture, every Continue another, and so does a sleep of the device; each is in
 * force from its boundary scene time until the next one's, so saved catch-up before it keeps the earlier capture.
 */
export interface RuntimeTemporalCapture {
  /** The scene time from which this capture is in force. */
  readonly boundaryMs: number;
  /**
   * The session's next event sequence when the capture was recorded: an action whose request event is earlier was
   * shown with an earlier capture, also at the same scene time.
   */
  readonly sinceEventSequence: number;
  /** The UTC wall clock at the boundary in epoch milliseconds, or `null` when the host supplied no clock. */
  readonly epochMs: number | null;
  readonly context: TemporalContext;
}

/**
 * The capture in force at scene time `atMs`: the last one whose boundary is not later. A valid list's first capture is
 * in force at the current scene time, so execution always finds one.
 */
export function temporalCaptureAt(
  captures: readonly RuntimeTemporalCapture[],
  atMs: number,
): RuntimeTemporalCapture {
  for (let index = captures.length - 1; index >= 0; index -= 1)
    if (captures[index]!.boundaryMs <= atMs) return captures[index]!;
  return captures[0]!;
}

/**
 * The capture an action requested by event `eventSequence` at scene time `atMs` was shown with: the last one recorded
 * before that event whose boundary is not later, or `undefined` when the list no longer has it.
 */
export function temporalCaptureShownAt(
  captures: readonly RuntimeTemporalCapture[],
  atMs: number,
  eventSequence: number,
): RuntimeTemporalCapture | undefined {
  for (let index = captures.length - 1; index >= 0; index -= 1) {
    const capture = captures[index]!;
    if (capture.boundaryMs <= atMs && capture.sinceEventSequence <= eventSequence) return capture;
  }
  return undefined;
}

/**
 * The wall clock at scene time `atMs` in whole epoch milliseconds, or `undefined` when the capture has no clock. Scene
 * time never decreases, so within one capture the result never decreases either.
 */
export function wallClockAt(capture: RuntimeTemporalCapture, atMs: number): number | undefined {
  if (capture.epochMs === null) return undefined;
  return roundToMillisecond(capture.epochMs + (atMs - capture.boundaryMs));
}

/**
 * A clock read (V30 §35, see `ClockFunction`) at scene time `atMs`: the wall clock of the capture in force, read
 * through its zone for local values.
 */
export function temporalNow(
  name: ClockFunctionName,
  positional: readonly SerializableRuntimeValue[],
  named: Readonly<Record<string, SerializableRuntimeValue>>,
  capture: RuntimeTemporalCapture,
  atMs: number,
  span: RichSourceSpan | PlanSourceLocation,
): SerializableRuntimeTemporal {
  const problem = temporalArgumentsProblem(name, positional.length, Object.keys(named));
  if (problem !== undefined) throw new RuntimeFault("TSR028", problem.message, copySpan(span));
  const epochMilliseconds = wallClockAt(capture, atMs);
  if (epochMilliseconds === undefined)
    throw new RuntimeFault(
      "TSR064",
      `${name}() needs the current time, but this Playroom supplied no clock when the session started or continued.`,
      copySpan(span),
    );
  return clockReading(name, epochMilliseconds, capture.context, span);
}

/** Copies the capture records; their contexts are frozen and shared. */
export function frozenTemporalCaptures(
  captures: readonly RuntimeTemporalCapture[],
): RuntimeTemporalCapture[] {
  return captures.map((capture) => ({
    boundaryMs: capture.boundaryMs,
    sinceEventSequence: capture.sinceEventSequence,
    epochMs: capture.epochMs,
    context: frozenTemporalContext(capture.context),
  }));
}
