import { angleDegrees, angleValue, type StoredAngle } from "../../angle.js";
import type { AngleUnit, CalendarDurationUnit, DurationUnit } from "../../ast.js";
import { dictKeyMessage } from "../../dict-operations.js";
import { durationParts, unitValue, type AnyDuration } from "../../duration.js";
import { notNumberFix, UNIT_AMOUNT_RULE, unitAmountFix } from "../../operand-rules.js";
import type { PlanSourceLocation } from "../../plan/model.js";
import { rangeBoundRule } from "../../range-checks.js";
import type { SourceSpan as RichSourceSpan } from "../../source.js";
import { describeValue, isDictKey } from "../../values/value-kinds.js";
import { fault } from "../errors.js";
import { notNumberKind, operandText, type OperandContext } from "./operator-rules.js";
import type { SerializableRuntimeValue } from "../../values/value-shapes.js";
import { isAngle, isAnyDuration } from "../../values/value-predicates.js";
import { describeShownValue } from "./value-types.js";

// The checks of the literals whose parts are evaluated, from a context that says how the source spells each part and
// where it is. The runtime library builds it from generated code's constants and
// places; the rules read no plan.

/** `value` as the key of a dict literal's entry, a key the source spells `label` at `span`. */
export function dictKeyValue(
  value: SerializableRuntimeValue,
  label: string | null,
  span: SourceSpan,
): string {
  if (!isDictKey(value))
    throw fault(
      "TSR062",
      dictKeyMessage(describeValue(value), typeof value === "number", label),
      span,
    );
  return value;
}

/** A duration literal's unit, its amount's place, and the literal's place. */
export type UnitContext = (
  | { readonly calendar: false; readonly unit: DurationUnit }
  | { readonly calendar: true; readonly unit: CalendarDurationUnit }
) & { readonly amount: SourceSpan; readonly span: SourceSpan };

export function unitAmountValue(
  context: UnitContext,
  value: SerializableRuntimeValue,
): AnyDuration {
  const unit = context.calendar ? `calendar ${context.unit}` : context.unit;
  if (typeof value !== "number")
    throw fault(
      "TSR027",
      `${UNIT_AMOUNT_RULE}, but this is ${describeShownValue(value)}.${unitAmountFix(unit, isAnyDuration(value))}`,
      context.amount,
    );
  const duration = unitValue(value, context);
  if (typeof duration === "string")
    throw fault("TSR009", `${duration}. Use a whole number before the '${unit}'.`, context.span);
  // Calendar parts must stay whole numbers that a value can store, like the milliseconds' finite range.
  const parts = durationParts(duration);
  if (
    !Number.isSafeInteger(parts.months) ||
    !Number.isSafeInteger(parts.days) ||
    !Number.isFinite(parts.milliseconds)
  )
    throw fault(
      "TSR036",
      `The number ${operandText(value)} before the '${unit}' gives a duration too long to represent. Use a smaller number.`,
      context.span,
    );
  return duration;
}

/** An angle literal's unit, its amount's place, and the literal's place. */
export interface AngleContext {
  readonly unit: AngleUnit;
  readonly amount: SourceSpan;
  readonly span: SourceSpan;
}

export function angleAmountValue(
  context: AngleContext,
  value: SerializableRuntimeValue,
): StoredAngle {
  if (typeof value !== "number")
    throw fault(
      "TSR027",
      `${UNIT_AMOUNT_RULE}, but this is ${describeShownValue(value)}.${unitAmountFix(context.unit, isAngle(value))}`,
      context.amount,
    );
  const degrees = angleDegrees(value, context.unit);
  if (degrees === undefined)
    throw fault(
      "TSR036",
      `The number ${operandText(value)} before the '${context.unit}' gives an angle too large to represent. Use a smaller number.`,
      context.span,
    );
  return angleValue(degrees);
}

/** A range literal's bounds as the source spells them, and whether it includes its end. */
export interface RangeContext {
  readonly inclusive: boolean;
  readonly start: OperandContext;
  readonly end: OperandContext;
}

/** `value` as the range's `bound`, which must be a number. */
export function rangeBoundValue(
  range: RangeContext,
  bound: "start" | "end",
  value: SerializableRuntimeValue,
): number {
  if (typeof value === "number") return value;
  const { start, end } = range;
  const rule = rangeBoundRule(start.label, end.label, range.inclusive, bound);
  throw fault(
    "TSR027",
    `${rule}, but this is ${describeShownValue(value)}. ${notNumberFix(range[bound].label, notNumberKind(value))}`,
    range[bound].span,
  );
}

type SourceSpan = RichSourceSpan | PlanSourceLocation;
