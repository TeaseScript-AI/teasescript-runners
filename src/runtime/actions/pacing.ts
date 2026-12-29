import { formatDuration } from "../../duration.js";
import { MAX_RUNTIME_SESSION_TIME_MS, validSessionTime } from "../snapshot/state.js";

export { calculateSmartPacingDurationMs } from "../../chat-pacing.js";

/** The exact pacing of a message, from the milliseconds of its duration; zero is immediate. */
export function exactPacingMilliseconds(milliseconds: unknown): number {
  if (typeof milliseconds !== "number" || !Number.isFinite(milliseconds) || milliseconds < 0) {
    throw new RangeError(`Say pacing must be a duration of at least ${formatDuration(0)}.`);
  }
  if (milliseconds === 0) return 0;
  if (milliseconds > MAX_RUNTIME_SESSION_TIME_MS) {
    throw new RangeError(
      `This say pacing of ${formatDuration(milliseconds)} is too long for scene time to reach. Use a shorter pause.`,
    );
  }
  return milliseconds;
}

/** `deadlineMs`, `durationMs` after the scene time unless a resumed reading time gives its own (#3449). */
export function calculatePacingDeadlineMs(
  currentSessionTimeMs: number,
  durationMs: number,
  deadlineMs = currentSessionTimeMs + durationMs,
): number {
  if (!validSessionTime(currentSessionTimeMs)) {
    throw new RangeError("Current session time must be within the supported range.");
  }
  if (
    typeof durationMs !== "number" ||
    !Number.isFinite(durationMs) ||
    durationMs < 0 ||
    durationMs > MAX_RUNTIME_SESSION_TIME_MS
  ) {
    throw new RangeError(
      "This say pacing is too long for scene time to reach. Use a shorter pause.",
    );
  }
  if (durationMs === 0) return currentSessionTimeMs;
  // At the last scene time, no positive pause has a later deadline.
  if (currentSessionTimeMs === MAX_RUNTIME_SESSION_TIME_MS) {
    throw new RangeError(
      "Scene time has reached its limit, so this say cannot pause. Use 'instant' instead.",
    );
  }

  // A pacing is whole milliseconds (a duration, or whole chat pacing settings), and a resumed deadline is later than
  // its scene time, so a positive pacing always has a later deadline (#4130).
  if (!validSessionTime(deadlineMs)) {
    throw new RangeError(
      "This say pacing is too long for scene time to reach. Use a shorter pause.",
    );
  }
  return deadlineMs;
}
