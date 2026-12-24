import type { Expression, MediaParts } from "../../../ast.js";
import type { SourceSpan } from "../../../source.js";
import { type CheckedLength, checkedLength, formatDuration } from "../../../duration.js";
import {
  blockingRepeatMessage,
  FINISH_NEVER_RUNS_MESSAGE,
  isMediaPosition,
  isMediaRange,
  isMediaRepeatCount,
  isMediaVolume,
  isRepeatBudget,
  MEDIA_REPEAT_COUNT_RULE,
  MEDIA_REPEAT_RULE,
  mediaPositionMessage,
  mediaRangeMessage,
  mediaVolumeMessage,
} from "../../../handle-rules.js";
import { describeShownValue } from "../../../runtime/values/value-types.js";
import { checkedKnownLength } from "../../../static-evaluation.js";
import type { StaticErrorRule } from "../result.js";
import type { TodayValues } from "./lengths.js";
import { unwrap } from "./slice-index.js";

// The values a play's options cannot have, where the compiler knows them: compile errors (TSV036) with the sentences of
// `handle-rules.ts`; a value not known keeps the run's check.

/** A known value's error at its operand, or at the `repeat` that makes the play repeat for ever. */
interface MediaProblem {
  readonly span: SourceSpan;
  readonly rule: StaticErrorRule;
}

const problem = (at: { readonly span: SourceSpan }, message: string): MediaProblem => ({
  span: at.span,
  rule: { rule: "media", message },
});

/**
 * The known-value errors of one play, in the order today's checker checks them. `kinds` gives the kinds of the values
 * an operand may hold: a volume or a count is judged only where it may hold a number, or a whole one, as today's
 * checker judges one only of that type (none, in an arm whose test no value of it passes).
 */
export function mediaValueProblems(
  play: MediaParts,
  { known }: TodayValues,
  kinds: (operand: Expression) => readonly string[],
): MediaProblem[] {
  const found: MediaProblem[] = [];
  // (an exact duration's length as its check reads it; a calendar duration has none)
  const checked = (operand: Expression): CheckedLength | undefined =>
    checkedKnownLength(operand, known(operand));
  const repeat = play.repeat;
  const count = repeat?.kind === "times" ? repeat.count : null;
  const budget = repeat?.kind === "value" ? repeat.value : null;
  for (const operand of [count, budget, play.volume]
    .filter((written): written is Expression => written !== null)
    .sort((a, b) => a.span.start.offset - b.span.start.offset)) {
    if (operand === budget) {
      const length = checked(operand);
      if (length !== undefined && !isRepeatBudget(length.milliseconds))
        found.push(problem(operand, `${MEDIA_REPEAT_RULE}, but this is ${length.shown}.`));
      continue;
    }
    const held = kinds(operand);
    const value =
      held.includes("integer") || (operand === play.volume && held.includes("number"))
        ? known(operand)
        : undefined;
    if (typeof value !== "number") continue;
    if (operand === play.volume) {
      if (!isMediaVolume(value))
        found.push(problem(operand, mediaVolumeMessage(describeShownValue(value))));
    } else if (!isMediaRepeatCount(value))
      found.push(
        problem(operand, `${MEDIA_REPEAT_COUNT_RULE}, but this is ${describeShownValue(value)}.`),
      );
  }
  // (`repeat` before the file, or `repeat: true` written, in parentheses or not)
  const written = repeat?.kind === "value" ? unwrap(repeat.value) : null;
  const indefinite =
    repeat?.kind === "indefinite" || (written?.kind === "booleanLiteral" && written.value);
  if (indefinite && !play.async && repeat !== null)
    found.push(
      problem(repeat, blockingRepeatMessage(play.media === "audio" ? "playAudio" : "playVideo")),
    );
  // (V30 §22: `finish` "is a compile error on media that repeats indefinitely"; blocking media has the error above)
  const finish =
    play.handlers?.kind === "cues" && play.handlers.cues.find((cue) => cue.kind === "finish");
  if (indefinite && play.async && finish)
    found.push(problem({ span: finish.keywordSpan }, FINISH_NEVER_RUNS_MESSAGE));
  const position = (operand: Expression, subject: string): CheckedLength | undefined => {
    const length = checked(operand);
    if (length === undefined || isMediaPosition(length.milliseconds)) return length;
    found.push(problem(operand, mediaPositionMessage(subject, length.shown)));
    return undefined;
  };
  // (a play without `startAt:` starts at the file's start)
  const start =
    play.startAt === null ? checkedLength(0, formatDuration(0)) : position(play.startAt, "startAt");
  const endAt = play.endAt;
  const end = endAt === null ? undefined : position(endAt, "endAt");
  if (
    endAt !== null &&
    start !== undefined &&
    end !== undefined &&
    !isMediaRange(start.milliseconds, end.milliseconds)
  )
    found.push(problem(endAt, mediaRangeMessage(end.shown, start.shown)));
  return found;
}
