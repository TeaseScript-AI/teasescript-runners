import type { PlayerDebugCall } from "../../../runtime/runtime-view.js";
import type { RuntimeFailureSnapshot } from "../../../../src/index.js";

/** Where a session failed, as the stop dialog and its report name it: "main.tease, line 12". */
export function failurePlace(failure: Pick<RuntimeFailureSnapshot, "path" | "span">): string {
  return `${failure.path}, line ${failure.span.start.line + 1}`;
}

/**
 * A time in the stop and wait dialogs' Technical details (docs/ui/playroom-ui/START-RESUME-AND-END-A-SESSION.md "Session end and failure"):
 * "less than a second", whole seconds to 119, then whole minutes.
 */
export function technicalDuration(ms: number): string {
  if (ms < 1000) return "less than a second";
  const seconds = Math.floor(ms / 1000);
  if (seconds < 120) return `${seconds} ${seconds === 1 ? "second" : "seconds"}`;
  return `${Math.floor(seconds / 60)} minutes`;
}

const SHOWN_CALLS = 10;
const callLabels: Record<PlayerDebugCall["kind"], (name: string) => string> = {
  function: (name) => `${name}()`,
  file: (name) => name,
  timer: () => "a timer block",
  media: () => "a media cue block",
  button: () => "a button block",
};
/**
 * The calls a session was in, innermost first, as one sentence: "in punish(), called from main.tease:7", or `null`
 * without calls. A deep recursion lists its innermost calls.
 */
export function technicalCallPath(calls: readonly PlayerDebugCall[]): string | null {
  if (calls.length === 0) return null;
  const label = (call: PlayerDebugCall) => callLabels[call.kind](call.name);
  const parts = [`in ${label(calls[0]!)}`];
  calls.slice(0, SHOWN_CALLS).forEach((call, index) => {
    const outer = calls[index + 1];
    const how =
      call.kind === "function" || call.kind === "file" ? "called from" : "which interrupted";
    parts.push(
      `${how} ${call.from.path}:${call.from.line}${outer === undefined ? "" : ` in ${label(outer)}`}`,
    );
  });
  if (calls.length > SHOWN_CALLS) parts.push(`and ${calls.length - SHOWN_CALLS} more calls`);
  return parts.join(", ");
}
