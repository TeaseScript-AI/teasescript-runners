import type { OwnedDiagnosticCode } from "./diagnostic-codes.js";
import { angleDegrees } from "./angle.js";
import type { Expression, InteractionExpression, RangeExpression, SwitchStatement } from "./ast.js";
import { DEFAULT_CHOICE_BUTTONS } from "./choice-rules.js";
import { durationLiteralValue, durationParts, isCalendar, negateDuration } from "./duration.js";
import {
  MAYBE_THREE_DOTS_FIX,
  RANGE_CASE_BOUNDS,
  rangeCode,
  threeDotsFix,
} from "./range-checks.js";
import type { SourceSpan } from "./source.js";
import {
  isKnown,
  isNumeric,
  members,
  resolved,
  valueKindOfType,
  type StaticType,
} from "./static-types.js";
import type { StaticScalar } from "./static-evaluation.js";
import { describeValue } from "./static-types/type-names.js";
import { staticText, unwrap } from "./expression-children.js";
import { writtenName } from "./operation-check-support.js";
import { mayEqualKinds, VALUE_KINDS, type ValueKind } from "./values/value-kinds.js";

const switchCaseCode = {
  invalidCaseValue: "TSV047",
  overlappingCase: "TSV048",
} as const satisfies Record<string, OwnedDiagnosticCode<"name pass", "error">>;

type SwitchCaseCode = (typeof switchCaseCode)[keyof typeof switchCaseCode];

export type SwitchCaseReport = (code: SwitchCaseCode, message: string, span: SourceSpan) => void;

/** A checked `case` value: a literal, or a number range that matches like `start <= x < end` (`<=` when inclusive). */
type CaseValue =
  | {
      readonly kind: "literal";
      /** The kind of the literal's value, which must be one a case may be (`case`). */
      readonly of: ValueKind;
      /** Equal for literals that compare equal with `==`, so `2` and `2.0` collide. */
      readonly key: string;
      readonly number: number | undefined;
      readonly text: string;
      readonly span: SourceSpan;
    }
  | {
      readonly kind: "range";
      readonly start: number;
      readonly end: number;
      readonly inclusive: boolean;
      readonly text: string;
      readonly span: SourceSpan;
    };

/**
 * Reports `case` values that are not literals, declared speakers, or number ranges, or that repeat or overlap an earlier
 * case value. Only the first matching case runs, so a later overlap could never be selected for the shared values.
 * `reported` reports a value that has an error of its own, and returns whether it did.
 */
export function validateSwitchCases(
  statement: SwitchStatement,
  isSpeaker: (name: string) => boolean,
  reported: (value: Expression) => boolean,
  report: SwitchCaseReport,
): void {
  const values: CaseValue[] = [];
  for (const switchCase of statement.cases) {
    for (const expression of switchCase.values) {
      if (reported(expression)) continue;
      const value = caseValue(expression, isSpeaker, report);
      if (value !== undefined) values.push(value);
    }
  }
  reportOverlaps(values, report);
}

/**
 * The message for a case value whose type can never match the switched value's known type, or `undefined` when it can.
 * `valueType` is the case value's own type; a range case matches only numbers. A value the compiler cannot know may
 * match anything.
 */
export function impossibleCaseMessage(
  subject: Expression,
  subjectType: StaticType,
  value: Expression,
  valueType: StaticType,
): string | undefined {
  const unwrapped = unwrap(value);
  const range = unwrapped.kind === "rangeExpression";
  // Name validation accepts an identifier case only for a declared speaker, which the type checker may not have seen
  // yet when it checks a function called before the declaration.
  const literal: StaticType =
    unwrapped.kind === "identifier" ? { kind: "speaker" } : resolved(valueType);
  const possible = members(subjectType).some((member) => {
    if (!isKnown(member)) return true;
    if (range) return isNumeric(member);
    // A value only ever equals one of its family (`mayEqualKinds`).
    const [kind, literalKind] = [valueKindOfType(member), valueKindOfType(literal)];
    return kind !== undefined && literalKind !== undefined
      ? mayEqualKinds(kind, literalKind)
      : member.kind === literal.kind;
  });
  if (possible) return undefined;
  const described = `${describeSubject(subject)} is ${describeValue(subjectType)}`;
  if (range)
    return `This range case can never match: ${described}, and a range matches only numbers. Compare with a value instead.`;
  const text =
    unwrapped.kind === "identifier" ? unwrapped.name : (literalValue(unwrapped)?.text ?? "it");
  return `This case can never match: ${described}, but ${text} is ${describeValue(literal)}. Use a case value of the same type.`;
}

function describeSubject(expression: Expression): string {
  expression = unwrap(expression);
  return expression.kind === "identifier" ? `'${writtenName(expression)}'` : "the switched value";
}

function caseValue(
  expression: Expression,
  isSpeaker: (name: string) => boolean,
  report: SwitchCaseReport,
): CaseValue | undefined {
  const unwrapped = unwrap(expression);
  if (unwrapped.kind === "rangeExpression") {
    const start = numberLiteral(unwrapped.start);
    const end = numberLiteral(unwrapped.end);
    if (start === undefined || end === undefined) {
      report(switchCaseCode.invalidCaseValue, RANGE_CASE_BOUNDS, expression.span);
      return undefined;
    }
    const text = `${start.text}${unwrapped.inclusive ? "..=" : ".."}${end.text}`;
    if (start.value > end.value || (start.value === end.value && !unwrapped.inclusive)) {
      const threeDots = threeDotsIn(unwrapped);
      const written = rangeCode(start.text, end.text, unwrapped.inclusive);
      const maybe =
        !unwrapped.inclusive &&
        unwrapped.end.kind === "numberLiteral" &&
        unwrapped.end.raw.startsWith(".")
          ? MAYBE_THREE_DOTS_FIX
          : null;
      const lowerFirst = `the lower bound first, as in ${rangeCode(end.text, start.text, false)} or ${rangeCode(end.text, start.text, true)}.`;
      report(
        switchCaseCode.invalidCaseValue,
        threeDots !== null
          ? `This range contains no numbers. ${threeDots}`
          : start.value === end.value
            ? `The range ${written} excludes its end, so it contains no numbers. Write case ${start.text}, or ` +
              `${rangeCode(start.text, end.text, true)} to include the end.${maybe === null ? "" : ` ${maybe}`}`
            : maybe === null
              ? `The range ${written} contains no numbers: a range never counts down. Put ${lowerFirst}`
              : `The range ${written} contains no numbers. ${maybe} Otherwise, a range never counts down: put ${lowerFirst}`,
        expression.span,
      );
      return undefined;
    }
    return {
      kind: "range",
      start: start.value,
      end: end.value,
      inclusive: unwrapped.inclusive,
      text,
      span: expression.span,
    };
  }
  // Speakers compare by identity (V30 §37), and a declared speaker name always refers to the same speaker.
  const literal =
    unwrapped.kind === "identifier" && isSpeaker(unwrapped.name)
      ? {
          of: "speaker" as const,
          key: `speaker:${unwrapped.name}`,
          number: undefined,
          text: unwrapped.name,
        }
      : literalValue(unwrapped);
  if (literal === undefined || !VALUE_KINDS[literal.of].case) {
    report(
      switchCaseCode.invalidCaseValue,
      'A case value must be a literal such as "open", 3, true, or null, a declared speaker, or a number range ' +
        "such as 1..5. To compare with a computed value, use if and ==.",
      expression.span,
    );
    return undefined;
  }
  return { kind: "literal", ...literal, span: expression.span };
}

function literalValue(
  expression: Expression,
): Omit<Extract<CaseValue, { kind: "literal" }>, "kind" | "span"> | undefined {
  const { negative, operand } = signed(expression);
  if (operand.kind === "durationLiteral") {
    const text = `${negative ? "-" : ""}${operand.amount.raw} ${operand.calendar ? "calendar " : ""}${operand.unit}`;
    const literal = durationLiteralValue(operand);
    // A calendar amount that is not whole is reported where the literal is typed.
    if (typeof literal === "string")
      return {
        of: operand.calendar ? "calendarDuration" : "duration",
        key: `duration:${text}`,
        number: undefined,
        text,
      };
    return { ...scalarKey(negative ? negateDuration(literal) : literal), number: undefined, text };
  }
  // `==` compares angles by size, so `180 deg` and `pi rad` are the same case.
  if (operand.kind === "angleExpression" && operand.operand.kind === "numberLiteral") {
    const amount = operand.operand.value;
    const degrees = angleDegrees(negative ? -amount : amount, operand.unit);
    const text = `${negative ? "-" : ""}${operand.operand.raw} ${operand.unit}`;
    // An angle too large to represent is reported where the literal is checked.
    return degrees === undefined
      ? { of: "angle", key: `angle:${text}`, number: undefined, text }
      : { ...scalarKey({ kind: "angle", degrees }), number: undefined, text };
  }
  const number = numberLiteral(expression);
  if (number !== undefined)
    return { ...scalarKey(number.value), number: number.value, text: number.text };
  switch (expression.kind) {
    case "stringLiteral": {
      const value = staticText(expression);
      if (value === undefined) return undefined;
      return { ...scalarKey(value), number: undefined, text: JSON.stringify(value) };
    }
    case "booleanLiteral":
      return { ...scalarKey(expression.value), number: undefined, text: String(expression.value) };
    case "nullLiteral":
      return { ...scalarKey(null), number: undefined, text: "null" };
    default:
      return undefined;
  }
}

/** A scalar's kind and its `==` key: values that `==` finds equal share one key, and others never do. */
export interface ScalarKey {
  readonly of: ValueKind;
  readonly key: string;
}

/**
 * The one key of a scalar value, for a case value and for a value the compiler knows alike: `==` compares integers and
 * numbers by value (`2` and `2.0`, and `-0` and `0`, are one), an angle by its size, an exact duration by its length,
 * and a calendar duration by its parts, never equal to an exact one (`1 calendar day` against `24 h`).
 */
export function scalarKey(value: StaticScalar): ScalarKey {
  if (value === null) return { of: "null", key: "null" };
  if (typeof value === "boolean") return { of: "boolean", key: `boolean:${value}` };
  if (typeof value === "string") return { of: "string", key: `string:${value}` };
  if (typeof value === "number")
    return {
      of: Number.isInteger(value) ? "integer" : "number",
      key: `number:${value === 0 ? 0 : value}`,
    };
  if (value.kind === "angle")
    return { of: "angle", key: `angle:${value.degrees === 0 ? 0 : value.degrees}` };
  const of = isCalendar(value) ? "calendarDuration" : "duration";
  const parts = durationParts(value);
  return { of, key: `${of}:${parts.months}:${parts.days}:${parts.milliseconds}` };
}

/**
 * A key of a literal case value or `switch` subject, equal for literals that compare equal with `==` (`2` and `2.0`), or
 * `undefined` for another value.
 */
export function caseValueKey(expression: Expression): string | undefined {
  return literalValue(unwrap(expression))?.key;
}

/** A literal case value's kind (`duration` for `2 s`, `integer` for `2.0`) and key (`caseValueKey`), or `undefined`. */
export function caseLiteral(
  expression: Expression,
): { readonly of: ValueKind; readonly key: string } | undefined {
  const literal = literalValue(unwrap(expression));
  return literal === undefined ? undefined : { of: literal.of, key: literal.key };
}

/** The advice for `1...3` (`threeDotsFix`), where nothing parts the two dots from the bounds; else `null`. */
function threeDotsIn({ start, end, inclusive }: RangeExpression): string | null {
  return !inclusive &&
    end.kind === "numberLiteral" &&
    end.span.start.offset === start.span.end.offset + 2
    ? threeDotsFix(end.raw)
    : null;
}

/**
 * The bounds of a range with a number literal on each side, such as `1..=5` or `-2..0`, as numbers and as written, or
 * `undefined` for another value.
 */
export function literalRange(
  expression: Expression,
):
  | {
      readonly start: number;
      readonly end: number;
      readonly inclusive: boolean;
      readonly startText: string;
      readonly endText: string;
    }
  | undefined {
  const range = unwrap(expression);
  if (range.kind !== "rangeExpression") return undefined;
  const start = numberLiteral(range.start);
  const end = numberLiteral(range.end);
  return start === undefined || end === undefined
    ? undefined
    : {
        start: start.value,
        end: end.value,
        inclusive: range.inclusive,
        startText: start.text,
        endText: end.text,
      };
}

/** A number literal with an optional sign, such as `3`, `-2.5`, or `+1`. */
function numberLiteral(expression: Expression): { value: number; text: string } | undefined {
  const { negative, operand } = signed(expression);
  if (operand.kind !== "numberLiteral") return undefined;
  return {
    value: negative ? -operand.value : operand.value,
    text: `${negative ? "-" : ""}${operand.raw}`,
  };
}

/** The expression without one leading `+` or `-`, as in `-2.5` or `-500 ms`. */
function signed(expression: Expression): { negative: boolean; operand: Expression } {
  expression = unwrap(expression);
  if (
    expression.kind === "unaryExpression" &&
    (expression.operator === "-" || expression.operator === "+")
  ) {
    return { negative: expression.operator === "-", operand: unwrap(expression.operand) };
  }
  return { negative: false, operand: expression };
}

/**
 * Reports case values that repeat or overlap an earlier one, on the later value. Non-numbers compare by key; numbers and
 * ranges are intervals swept in order of their lower bound, so the check stays near-linear in the number of cases. Every
 * overlap produces an error; a value that overlaps several others names one of them.
 */
function reportOverlaps(values: readonly CaseValue[], report: SwitchCaseReport): void {
  const firstByKey = new Map<string, { readonly value: CaseValue; readonly order: number }>();
  const intervals: { readonly value: CaseValue; readonly order: number }[] = [];
  /** The earlier value that each later, overlapping value is reported against, by the later value's order. */
  const overlaps = new Map<number, CaseValue>();
  const reportPair = (
    first: CaseValue,
    second: CaseValue,
    firstOrder: number,
    secondOrder: number,
  ) => {
    const [earlier, laterOrder] =
      firstOrder < secondOrder ? [first, secondOrder] : [second, firstOrder];
    if (!overlaps.has(laterOrder)) overlaps.set(laterOrder, earlier);
  };
  values.forEach((value, order) => {
    if (value.kind === "range" || value.number !== undefined) {
      intervals.push({ value, order });
      return;
    }
    const earlier = firstByKey.get(value.key);
    if (earlier === undefined) firstByKey.set(value.key, { value, order });
    else reportPair(earlier.value, value, earlier.order, order);
  });

  // Every interval includes its lower bound. Sorting by it, an interval overlaps an earlier-sorted one exactly when it
  // starts inside the one reaching furthest so far.
  intervals.sort(
    (left, right) => lowerBound(left.value) - lowerBound(right.value) || left.order - right.order,
  );
  let reach: (typeof intervals)[number] | undefined;
  for (const current of intervals) {
    if (reach !== undefined) {
      const [end, inclusive] = upperBound(reach.value);
      const start = lowerBound(current.value);
      if (start < end || (start === end && inclusive)) {
        reportPair(reach.value, current.value, reach.order, current.order);
      }
    }
    if (reach === undefined || reachesFurther(current.value, reach.value)) reach = current;
  }

  for (const [order, earlier] of [...overlaps].sort(([left], [right]) => left - right)) {
    const later = values[order]!;
    report(
      switchCaseCode.overlappingCase,
      earlier.kind === "literal" && later.kind === "literal"
        ? `The case value ${later.text} already appears on line ${earlier.span.start.line + 1}. Remove one of them.`
        : `The case value ${later.text} overlaps ${earlier.text} on line ${earlier.span.start.line + 1}. ` +
            "Each value may match only one case. Change or remove one of them.",
      later.span,
    );
  }
}

function lowerBound(value: CaseValue): number {
  return value.kind === "range" ? value.start : value.number!;
}

function upperBound(value: CaseValue): readonly [number, boolean] {
  return value.kind === "range" ? [value.end, value.inclusive] : [value.number!, true];
}

function reachesFurther(candidate: CaseValue, current: CaseValue): boolean {
  const [candidateEnd, candidateInclusive] = upperBound(candidate);
  const [currentEnd, currentInclusive] = upperBound(current);
  return (
    candidateEnd > currentEnd ||
    (candidateEnd === currentEnd && candidateInclusive && !currentInclusive)
  );
}

/**
 * How `choiceButtons` reads an option's parts: a scalar it knows, whether a collection certainly holds nothing, and a
 * step for each option, element, property and parenthesis layer it visits (an analysis's work).
 */
export interface ButtonFold {
  readonly scalar: (expression: Expression) => StaticScalar | undefined;
  readonly empty: (expression: Expression) => boolean;
  readonly step: () => void;
}

/**
 * What a button returns, and its text or the expression that gives it: of an option's computed collection, the
 * collection.
 */
export interface ChoiceButton {
  readonly value: StaticScalar;
  readonly text: Expression | string | undefined;
}

/**
 * Every button an `askChoice` can show (V30 §19), as `fold` knows it: the default yes/no ones, or with the value written
 * before `:` (none for an empty list or set, one for a computed collection), or the value that gives the button, a
 * choice object's `value` or else its `text`; `undefined` when a button's value is not known, or for another ask, so the
 * list is complete or none.
 */
export function choiceButtons(
  choice: InteractionExpression,
  fold: ButtonFold,
): ChoiceButton[] | undefined {
  if (choice.interactionKind === "boolean") return [...DEFAULT_CHOICE_BUTTONS];
  if (choice.interactionKind !== "choice") return undefined;
  const buttons: ChoiceButton[] = [];
  // (the parentheses around an option or a button, each a step)
  const bare = (expression: Expression): Expression => {
    while (expression.kind === "parenthesizedExpression") {
      fold.step();
      expression = expression.expression;
    }
    return expression;
  };
  for (const option of choice.options) {
    fold.step();
    const content = bare(option.expression);
    const literal = content.kind === "listLiteral" || content.kind === "setLiteral";
    const written = option.value?.kind === "identifier" ? option.value.name : option.value?.value;
    // (an empty list or set gives no button, so its written value is never returned)
    if (written !== undefined && !literal && fold.empty(content)) continue;
    for (const button of literal ? content.elements : [content]) {
      fold.step();
      const node = bare(button);
      let given: Expression | undefined = node;
      let text: Expression | undefined = node;
      if (node.kind === "objectLiteral") {
        // (a choice object's `value`, or else its `text`)
        given = undefined;
        text = undefined;
        for (const property of node.properties) {
          fold.step();
          if (property.name.name === "value") given = property.value;
          else if (property.name.name === "text") text ??= property.value;
        }
        given ??= text;
      }
      const value = written ?? (given === undefined ? undefined : fold.scalar(given));
      if (value === undefined) return undefined;
      buttons.push({ value, text });
    }
  }
  return buttons;
}
