import type { DurationUnit } from "./ast.js";
import { withoutNegativeZero } from "./conversions.js";
import { DURATION_UNIT_MILLISECONDS, formatDuration } from "./duration.js";

/**
 * The rules of a range that `for` goes through, `randomInteger` draws from, `toList` gives, or a wait or timer counts in
 * units (V30 §6), each with one message: compile error `TSV010` where the compiler knows the problem, and otherwise the
 * runtime error named at each rule.
 */
export interface RangeBounds {
  readonly start: number;
  readonly end: number;
  readonly inclusive: boolean;
}

/** What a range as a `case` value needs (V30 §32), also where one side is missing. */
export const RANGE_CASE_BOUNDS =
  "A range case needs a number literal on each side, such as 1..5 or 1..=5.";

/** A range as the source writes it, such as `1..=6`. */
export function rangeText(range: RangeBounds): string {
  return `${withoutNegativeZero(range.start)}${range.inclusive ? "..=" : ".."}${withoutNegativeZero(range.end)}`;
}

/**
 * A range bound is a number (runtime error `TSR027`), as a rule that names the range and the bound where the source
 * spells both bounds, such as "'low..=3' needs a number for 'low'", and otherwise the bound's place.
 */
export function rangeBoundRule(
  start: string | null,
  end: string | null,
  inclusive: boolean,
  bound: "start" | "end",
): string {
  const label = bound === "start" ? start : end;
  return `${start === null || end === null ? "A range" : `'${start}${inclusive ? "..=" : ".."}${end}'`} needs a number ${label === null ? `as its ${bound}` : `for '${label}'`}`;
}

const TWO_DOTS = "as in '1..3', which ends before 3, or '1..=3', which includes 3.";

/**
 * What three dots are, where `end`, right after a range's two dots, starts with the `.3` of `1...3` (V30 §3), and how to
 * write a range; `null` for another end.
 */
export function threeDotsFix(end: string): string | null {
  if (!/^\.\d/.test(end)) return null;
  const value = Number(end);
  return `Three dots are read as the two dots of a range and a decimal point${Number.isNaN(value) ? "" : `, so this range ends at ${value}`}. Write two dots, ${TWO_DOTS}`;
}

/** The same, where a range's end is a number such as `.3` and nothing tells whether it is right after the two dots. */
export const MAYBE_THREE_DOTS_FIX = `If you wrote three dots, the third is read as a decimal point: write two, ${TWO_DOTS}`;

/** The range from `low` to `high`, each as written, as code: `.5` as `0.5` and `2.` as `2.0`, which give no third dot. */
export function rangeCode(low: string, high: string, inclusive: boolean): string {
  const [start, end] = [low, high].map((bound) =>
    bound.replace(/^(-?)(?=\.)/, (sign) => `${sign}0`).replace(/\.$/, ".0"),
  );
  return `${start}${inclusive ? "..=" : ".."}${end}`;
}

/** How many whole numbers a range of whole numbers holds. */
export function rangeLength(range: RangeBounds): number {
  return Math.max(0, range.end - range.start + (range.inclusive ? 1 : 0));
}

/**
 * `subject` counts whole numbers, but `shown` says what it got, such as "this range is 1.5..=3" (runtime error
 * `TSR045`). `why` explains it, from a space, and `fix` says what to do.
 */
export function wholeRangeMessage(
  subject: string,
  shown: string,
  why = "",
  fix = "Round the bounds with the floor, round or ceil function first.",
): string {
  return `${subject} needs a range of whole numbers, but ${shown}.${why} ${fix}`;
}

/** Why `subject` cannot draw from a range of whole numbers that holds none, or `null` (runtime error `TSR041`). */
export function emptyRangeProblem(subject: string, range: RangeBounds): string | null {
  return rangeLength(range) >= 1
    ? null
    : `${subject} needs a range that holds at least one whole number, but ${rangeText(range)} holds none. Check that the range is not empty first.`;
}

/**
 * Why a wait or timer cannot count `unit`s from `start`, the start of the range that `shown` describes, such as "this
 * range is -1..=3", or `null` (runtime error `TSR050`): no length is below zero, and no round of a repeating timer is
 * zero long.
 */
export function rangeStartProblem(
  command: "wait" | "timer",
  repeat: boolean,
  start: number,
  unit: DurationUnit,
  shown: string,
): string | null {
  if (repeat)
    return start < 1
      ? `A repeating timer needs every round to last longer than zero, but this range can draw ${formatDuration(start * DURATION_UNIT_MILLISECONDS[unit])}. Start the range at 1 or more.`
      : null;
  return start < 0 ? `A ${command} range must not start below 0, but ${shown}.` : null;
}
