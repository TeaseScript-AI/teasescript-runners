import { type CheckedLength, formatDuration, formatShortDuration } from "./duration.js";
import { ASK_NAMES } from "./language-facts.js";

/**
 * The rules of a wait's or timer's length, a `say` pacing, and an interaction's timeout, each with one message: compile
 * error `TSV011` where the compiler knows the value, and otherwise runtime error `TSR050` (`TSR052` for an askForm). A
 * message takes the value as the runtime shows it (`shown`), which the compiler gives for a value it knows.
 */

/**
 * Scene time is at most `Number.MAX_SAFE_INTEGER` milliseconds, so the compiler knows that a longer length can never be
 * reached; the runtime checks the deadline from the current scene time.
 */
export function reachesSceneTime(milliseconds: number): boolean {
  return milliseconds <= Number.MAX_SAFE_INTEGER;
}

/** Whether a wait, timer, or say pacing can last `milliseconds`: no length is below zero. */
export function isDelayLength(milliseconds: number): boolean {
  return !(milliseconds < 0);
}

/** Whether a round of a repeating timer can last `milliseconds`. */
export function isRoundLength(milliseconds: number): boolean {
  return milliseconds > 0;
}

/** Whether an interaction can time out after `milliseconds`. */
export function isTimeoutLength(milliseconds: number): boolean {
  return Number.isFinite(milliseconds) && milliseconds > 0;
}

/**
 * Why a wait or a timer, or a round of a repeating timer when `repeat`, cannot last `length`: below zero, or zero for
 * a round. Whether scene time can reach the length is a check of its own, against the clock where there is one.
 */
export function delayLengthProblem(
  command: "wait" | "timer",
  repeat: boolean,
  { milliseconds, shown }: CheckedLength,
): string | undefined {
  if (!isDelayLength(milliseconds)) return negativeDelayMessage(command, shown);
  return repeat && !isRoundLength(milliseconds) ? zeroRoundMessage(shown) : undefined;
}

export function negativeDelayMessage(command: "wait" | "timer", shown: string): string {
  return `${command === "timer" ? "Timer" : "Wait"} duration must not be negative, but this is ${shown}.`;
}

export function zeroRoundMessage(shown: string): string {
  return `A repeating timer needs every round to last longer than zero, but this round can be ${shown}. Use a duration of at least 1 second.`;
}

export function sceneTimeMessage(command: "wait" | "timer"): string {
  return `This ${command} is too long for scene time to reach. Use a shorter duration.`;
}

/**
 * The shortest length the scene clock can measure at `sceneTimeMs`: the step from it to the next later time a session
 * time can hold. A deadline is the scene time plus the length, so a shorter positive length ends at that next time or
 * at `sceneTimeMs` itself.
 */
function clockStepMilliseconds(sceneTimeMs: number): number {
  const time = new Float64Array([sceneTimeMs]);
  const bits = new BigUint64Array(time.buffer);
  bits[0] = bits[0]! + 1n;
  return time[0]! - sceneTimeMs;
}

/**
 * A positive length whose deadline is the scene time it starts at, because late in a scene the clock measures only
 * longer ones: `subject`, such as "This wait", lasts `milliseconds` from `sceneTimeMs`, and `longer` names what to
 * make longer.
 */
export function unmeasurableLengthMessage(
  subject: string,
  milliseconds: number,
  sceneTimeMs: number,
  longer: "duration" | "timeout" | "pause",
): string {
  return `${subject} of ${formatShortDuration(milliseconds)} is too short to measure this late in the scene, where the shortest duration the clock can measure is ${formatShortDuration(clockStepMilliseconds(sceneTimeMs))}. Use a longer ${longer}.`;
}

export function pacingMessage(shown: string): string {
  return `Say pacing must be a duration of at least ${formatDuration(0)}, but this is ${shown}.`;
}

/**
 * Why a pacing cannot be a value that gives nothing; `commaLine`, the line its comma ends, or `null` where the comma may
 * stand on the pacing's own line. It names no edit: removing the comma or the value can change what the script does.
 */
export function noPacingMessage(commaLine: number | null): string {
  const comma =
    commaLine === null
      ? "The comma before this makes it"
      : `The comma that ends line ${commaLine} makes this`;
  return `${comma} the say's pacing, but it gives nothing. A pacing is a duration such as '3 s'.`;
}

/** What a player's time limit can end, with its name in a script. */
export const TIMED_COMMANDS = { button: "showButton", form: ASK_NAMES.form } as const;

export function timeoutLengthMessage(kind: keyof typeof TIMED_COMMANDS, shown: string): string {
  return kind === "button"
    ? `A ${TIMED_COMMANDS.button} timeout must be a duration greater than zero, but this is ${shown}. Remove the timeout to wait for the click without a time limit.`
    : `An ${TIMED_COMMANDS.form} timeout must be a duration greater than zero, but this is ${shown}. Remove 'timeout:' and 'onTimeout:' to wait without a time limit.`;
}

export function timeoutSceneTimeMessage(kind: keyof typeof TIMED_COMMANDS): string {
  return `This ${TIMED_COMMANDS[kind]} timeout is too long for scene time to reach. Use a shorter timeout, or remove ${kind === "form" ? "'timeout:' and 'onTimeout:'" : "the timeout"} to wait without a time limit.`;
}
