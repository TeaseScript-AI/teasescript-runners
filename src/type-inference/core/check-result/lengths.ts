import type { DurationUnit, Expression, RangeExpression, Statement } from "../../../ast.js";
import { withoutNegativeZero } from "../../../conversions.js";
import {
  isDelayLength,
  isRoundLength,
  isTimeoutLength,
  negativeDelayMessage,
  pacingMessage,
  reachesSceneTime,
  sceneTimeMessage,
  timeoutLengthMessage,
  timeoutSceneTimeMessage,
  zeroRoundMessage,
} from "../../../delay-rules.js";
import {
  type CheckedLength,
  checkedLength,
  DURATION_UNIT_MILLISECONDS,
} from "../../../duration.js";
import { showButtonOptions } from "../../../expression-children.js";
import { type HandleKind, handleProperty } from "../../../handle-members.js";
import {
  emptyRangeProblem,
  rangeStartProblem,
  rangeText,
  threeDotsFix,
  wholeRangeMessage,
} from "../../../range-checks.js";
import { describeShownValue } from "../../../runtime/values/value-types.js";
import type { SourceSpan } from "../../../source.js";
import { checkedKnownLength, type KnownValue } from "../../../static-evaluation.js";
import { NUMBER_TYPE } from "../../../static-types.js";
import { describeValue } from "../../../static-types/type-names.js";
import type { StaticErrorRule } from "../result.js";
import type { Answers } from "../answers.js";
import { withoutEmpty } from "../exact-path.js";
import { handleStore, type PropertyStore } from "../slice-syntax/handle-positions.js";
import type { WrittenValue } from "./argument-values.js";
import { handleValueRule, timerDisplayRule } from "./handle-values.js";
import { mediaValueProblems } from "./media-values.js";
import { nodeOf, type SliceIndex, unwrap } from "./slice-index.js";

// The lengths a wait, a timer, a say's pacing or a show button's timeout cannot have, where the compiler knows them:
// compile errors with the sentences of `delay-rules.ts` and `range-checks.ts`; a length not known keeps the run's check
// (`TSR050`). Beside them a play's known values (`media-values.ts`), and a handle property's and a timer's `display:`
// (`handle-values.ts`), each with its own run's check.

/**
 * A range bound's kinds by the core's answer at it, and those its place is written or decided by where it reads one
 * (`null` where it has none).
 */
interface BoundKinds {
  readonly kinds: readonly string[];
  readonly place: readonly string[] | null;
}

/**
 * The length reader's known values (`known`), and with one, in a single read, whether it folds from literals alone,
 * reading no variable (`read`).
 */
export interface TodayValues {
  readonly known: (expression: Expression) => KnownValue | undefined;
  readonly read: (expression: Expression) => {
    readonly value: KnownValue | undefined;
    readonly literal: boolean;
  };
}

/** A known value's error: `span`, an operand's or a play's `repeat`, in the file of `at`, the operand or the play. */
interface LengthProblem {
  readonly at: Statement | Expression;
  readonly span: SourceSpan;
  readonly rule: StaticErrorRule;
}

const problem = (at: Expression, code: "TSV010" | "TSV011", message: string): LengthProblem => ({
  at,
  span: at.span,
  rule: { rule: "length", code, message },
});

/** The known-value errors of the program's waits, timers, plays, handle properties, pacings and show button timeouts. */
export function knownLengthProblems(
  answers: Answers,
  index: SliceIndex,
  today: TodayValues,
  written: WrittenValue,
): LengthProblem[] {
  const { known } = today;
  const found: LengthProblem[] = [];
  // (an exact duration's length as its check reads it; a calendar duration has none)
  const exact = (operand: Expression): CheckedLength | undefined =>
    checkedKnownLength(operand, known(operand));
  const kinds = (bound: Expression): BoundKinds => {
    const answer = answers.at(nodeOf(answers, index, bound));
    const read = answer?.place ?? null;
    const admitted = read === null ? null : answers.place(read.id, read.path).admitted;
    return {
      kinds: withoutEmpty(answer?.items ?? []).map((item) => item.tag),
      place: admitted === null || admitted.by === "undecided" ? null : admitted.kinds,
    };
  };
  /** The advice for `1...3` (`threeDotsFix`), where a bound is right after the range's two dots. */
  const threeDots = (bound: Expression): string | null => {
    const { source } = answers.identity.source.files[index.fileOf(bound)]!;
    const start = bound.span.start.offset;
    return source.slice(start - 2, start) === ".."
      ? threeDotsFix(source.slice(start, bound.span.end.offset))
      : null;
  };
  for (const statement of index.statements)
    if (statement.kind === "waitStatement")
      found.push(
        ...delayProblems(statement.duration, statement.unit, WAIT, today, exact, kinds, threeDots),
      );
    else if (statement.kind === "timerStatement")
      found.push(
        ...delayProblems(
          statement.duration,
          statement.unit,
          { command: "timer", repeat: statement.repeat },
          today,
          exact,
          kinds,
          threeDots,
        ),
      );
    else if (statement.kind === "playMediaStatement")
      for (const media of mediaValueProblems(statement, today, (operand) => kinds(operand).kinds))
        found.push({ at: statement, ...media });
    else if (handleStore(statement))
      found.push(
        ...handleStoreProblems(
          statement,
          known,
          written,
          exact,
          answers.handleKind(nodeOf(answers, index, statement)),
          answers.holdsTypeTest(),
        ),
      );
  // (a play's value, as the statement)
  for (const command of index.commands)
    if (command.kind === "playMediaExpression")
      for (const media of mediaValueProblems(command, today, (operand) => kinds(operand).kinds))
        found.push({ at: command, ...media });
  for (const timer of [...index.statements, ...index.commands]) {
    if (timer.kind !== "timerStatement" && timer.kind !== "timerExpression") continue;
    if (timer.display === null || typeof timer.display === "string") continue;
    const rule = timerDisplayRule(timer.display, written);
    if (rule !== null) found.push({ at: timer.display, span: timer.display.span, rule });
  }
  // a `say`'s pacing, a statement's and a value's alike
  for (const say of [...index.statements, ...index.says]) {
    if (say.kind !== "sayStatement" && say.kind !== "sayExpression") continue;
    const pacing = say.pacing;
    if (pacing === null || pacing === "instant") continue;
    const length = exact(pacing);
    if (length !== undefined && !isDelayLength(length.milliseconds))
      found.push(problem(pacing, "TSV011", pacingMessage(length.shown)));
  }
  for (const button of [...index.statements, ...index.buttons]) {
    if (button.kind !== "showButtonStatement" && button.kind !== "showButtonExpression") continue;
    for (const option of showButtonOptions(button)) {
      const length = option.name === "timeout" ? exact(option.value) : undefined;
      if (length === undefined) continue;
      if (!isTimeoutLength(length.milliseconds))
        found.push(
          problem(option.value, "TSV011", timeoutLengthMessage("showButton", length.shown)),
        );
      else if (!reachesSceneTime(length.milliseconds))
        found.push(problem(option.value, "TSV011", timeoutSceneTimeMessage("showButton")));
    }
  }
  return found;
}

/** The command a length belongs to: a wait, or a timer, whose `repeat:` needs a round longer than zero. */
interface Delay {
  readonly command: "wait" | "timer";
  readonly repeat: boolean;
}

const WAIT: Delay = { command: "wait", repeat: false };
const ROUND: Delay = { command: "timer", repeat: true };

/** The error of `operand`'s length where a wait or a timer cannot have it. */
function lengthProblems(
  operand: Expression,
  { command, repeat }: Delay,
  { milliseconds, shown }: CheckedLength,
): LengthProblem[] {
  return !isDelayLength(milliseconds)
    ? [problem(operand, "TSV011", negativeDelayMessage(command, shown))]
    : repeat && !isRoundLength(milliseconds)
      ? [problem(operand, "TSV011", zeroRoundMessage(shown))]
      : !reachesSceneTime(milliseconds)
        ? [problem(operand, "TSV011", sceneTimeMessage(command))]
        : [];
}

/**
 * A known value a store gives the property of a handle of `kind` that it cannot hold (V30 §22, §27): a later round's
 * length with `=` (V30 §35), or a value outside the property's domain.
 */
function handleStoreProblems(
  statement: PropertyStore,
  known: TodayValues["known"],
  written: WrittenValue,
  exact: (operand: Expression) => CheckedLength | undefined,
  kind: HandleKind | null,
  holdsTypeTest: boolean,
): LengthProblem[] {
  if (kind === null) return [];
  const property = handleProperty(kind, statement.target.property.name)!;
  const { value } = statement;
  if (property.roundLength === true) {
    const length = statement.operator === "=" ? exact(value) : undefined;
    return length === undefined ? [] : lengthProblems(value, ROUND, length);
  }
  const domain = property.assign!.domain;
  const rule =
    domain === undefined
      ? null
      : handleValueRule(statement, kind, domain, known, written, holdsTypeTest);
  return rule === null ? [] : [{ at: value, span: value.span, rule }];
}

/** A wait's or a timer's length: a duration, an amount of `unit`s, or a range of them that a run draws from. */
function delayProblems(
  operand: Expression,
  unit: DurationUnit | null,
  delay: Delay,
  today: TodayValues,
  exact: (operand: Expression) => CheckedLength | undefined,
  kinds: (bound: Expression) => BoundKinds,
  threeDots: (bound: Expression) => string | null,
): LengthProblem[] {
  if (unit === null) {
    const length = exact(operand);
    return length === undefined ? [] : lengthProblems(operand, delay, length);
  }
  const range = unwrap(operand);
  if (range.kind === "rangeExpression")
    return rangeProblems(range, unit, delay, today, kinds, threeDots);
  const amount = today.known(operand);
  return typeof amount === "number"
    ? lengthProblems(
        operand,
        delay,
        checkedLength(amount * DURATION_UNIT_MILLISECONDS[unit], describeShownValue(amount)),
      )
    : [];
}

/**
 * A wait's or a timer's range of `unit`s, in today's order: a start that gives no length (below zero, or zero for a
 * repeating timer's round), then each bound of type `number` (V30 §6: by its type, not its value), then a range that
 * holds no whole number, then a start beyond scene time. A bound that may hold another kind fails the run first:
 * nothing is said of such a range.
 */
function rangeProblems(
  range: RangeExpression,
  unit: DurationUnit,
  { command, repeat }: Delay,
  { read }: TodayValues,
  kinds: (bound: Expression) => BoundKinds,
  threeDots: (bound: Expression) => string | null,
): LengthProblem[] {
  const subject = command === "wait" ? "A wait" : "A timer";
  const sides = [
    [range.start, "start"],
    [range.end, "end"],
  ] as const;
  if (
    sides.some(([bound]) =>
      kinds(bound).kinds.some(
        (kind) => kind !== "integer" && kind !== "number" && kind !== "unknown",
      ),
    )
  )
    return [];
  const reads = sides.map(([bound]) => read(bound));
  const start = reads[0]!.value;
  const end = reads[1]!.value;
  const bounds =
    typeof start === "number" && typeof end === "number"
      ? { start, end, inclusive: range.inclusive }
      : undefined;
  if (typeof start === "number") {
    const below = rangeStartProblem(
      command,
      repeat,
      start,
      unit,
      bounds === undefined
        ? `this range starts at ${withoutNegativeZero(start)}`
        : `this range is ${rangeText(bounds)}`,
    );
    if (below !== null) return [problem(range, "TSV010", below)];
  }
  // (a bound whose type today is its value's: one folded from literals alone, or outside data of no place written or
  // decided a `number`; a read may be narrowed, or widened by a store today's message names)
  const settled = sides.every(([bound], at) => {
    if (reads[at]!.literal) return true;
    const { kinds: tags, place } = kinds(bound);
    return (
      !place?.includes("number") && tags.length > 0 && tags.every((kind) => kind === "unknown")
    );
  });
  if (!settled) return [];
  const numbers = sides.filter(([bound]) => kinds(bound).kinds.includes("number"));
  if (numbers.length > 0)
    return numbers.every(([bound]) => kinds(bound).kinds.every((kind) => kind === "number"))
      ? numbers.map(([bound, side]) =>
          problem(
            bound,
            "TSV010",
            wholeRangeMessage(
              subject,
              `its ${side} is ${describeValue(NUMBER_TYPE)}`,
              "",
              threeDots(bound) ?? undefined,
            ),
          ),
        )
      : [];
  const empty = bounds === undefined ? null : emptyRangeProblem(subject, bounds);
  if (empty !== null) return [problem(range, "TSV010", empty)];
  return typeof start === "number" && !reachesSceneTime(start * DURATION_UNIT_MILLISECONDS[unit])
    ? [problem(range, "TSV011", sceneTimeMessage(command))]
    : [];
}
