import { sceneTimeMessage } from "../../delay-rules.js";
import type { PlanSourceLocation } from "../../plan/model.js";
import { copySpan } from "../../plan/source-location.js";
import type { SourceSpan } from "../../source.js";
import { RuntimeFault } from "../errors.js";
import {
  MAX_RUNTIME_SESSION_TIME_MS,
  type RuntimeSnapshot,
  validSessionTime,
} from "../snapshot/state.js";

/**
 * Absolute deadline for a positive duration; `0` stays immediate. `deadlineMs` is the one to check, `durationMs` after
 * the scene time unless a resumed action gives its own (#3449).
 */
export function futureDeadline(
  snapshot: Pick<RuntimeSnapshot, "currentSessionTimeMs">,
  durationMs: number,
  command: "wait" | "timer",
  span: SourceSpan | PlanSourceLocation,
  repeat = false,
  deadlineMs = snapshot.currentSessionTimeMs + durationMs,
): number {
  // At the last scene time, no positive duration has a later deadline. A timer of 0 s keeps its handle, but a
  // repeating timer cannot have one.
  if (durationMs > 0 && snapshot.currentSessionTimeMs === MAX_RUNTIME_SESSION_TIME_MS) {
    throw new RuntimeFault(
      "TSR050",
      `Scene time has reached its limit, so this ${command} cannot run. ${command === "wait" || repeat ? "Remove it." : "Remove it, or set its duration to 0 s."}`,
      copySpan(span),
    );
  }
  if (!validSessionTime(deadlineMs)) {
    throw new RuntimeFault("TSR050", sceneTimeMessage(command), copySpan(span));
  }
  // A whole length of at least 1 ms is measurable at every scene time below the limit (#4130), and a resumed deadline
  // is later than its scene time (`checkResumed`), so a positive length always has a later deadline.
  return deadlineMs;
}
