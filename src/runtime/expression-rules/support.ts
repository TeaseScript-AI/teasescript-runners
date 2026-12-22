import type { PlanSourceLocation, TypeCheckPlan } from "../../plan/model.js";
import type { LazyDefaultOperation } from "../../lazy-defaults.js";
import {
  CONVERSIONS,
  defaultDescription,
  fitsDefault,
  isConversion,
  type Conversion,
} from "../../conversions.js";
import { describeValue } from "../../values/value-kinds.js";
import { assertFallbackType, assertValueType } from "../values/value-types.js";
import type { SourceSpan as RichSourceSpan } from "../../source.js";
import { fault } from "../errors.js";
import { rangeLength, rangeText, wholeRangeMessage } from "../../range-checks.js";
import type {
  SerializableRuntimeRange,
  SerializableRuntimeValue,
} from "../../values/value-shapes.js";

export type SourceSpan = RichSourceSpan | PlanSourceLocation;

/**
 * What a call gives when it needs its `default:`, which runs only then (owner decision, 2026-10-16).
 */
export const USE_DEFAULT: unique symbol = Symbol("use the default");

/** `TSR045` unless `range` has whole-number bounds and a length that a number counts exactly. */
export function assertIntegerRange(
  range: SerializableRuntimeRange,
  subject: string,
  span: SourceSpan,
): void {
  const length = rangeLength(range);
  if (
    !Number.isSafeInteger(range.start) ||
    !Number.isSafeInteger(range.end) ||
    !Number.isSafeInteger(length)
  ) {
    throw fault(
      "TSR045",
      !Number.isInteger(range.start) || !Number.isInteger(range.end)
        ? wholeRangeMessage(subject, `this range is ${rangeText(range)}`)
        : Number.isSafeInteger(range.start) && Number.isSafeInteger(range.end)
          ? `${subject} needs a range it can count, but ${rangeText(range)} holds too many numbers. Use a smaller range.`
          : `${subject} needs a range of whole numbers, but the bounds of ${rangeText(range)} are too large. Use bounds closer to 0.`,
      span,
    );
  }
}

/**
 * The default a call uses, checked as the call checks it: a `get` default that decided an empty collection's types
 * fits them wholly (ADR 0021 rule 1.7); a `fallbackCheck` replaces the `typeCheck` and lets `null` through (rule 7.1);
 * a conversion's other default is also what its `CONVERSIONS` entry takes (V30 §13), no other call's.
 */
export function acceptedDefault(
  operation: LazyDefaultOperation,
  value: SerializableRuntimeValue,
  typeCheck: TypeCheckPlan | undefined,
  span: SourceSpan,
  fallbackCheck?: TypeCheckPlan,
): SerializableRuntimeValue {
  if (fallbackCheck !== undefined) assertFallbackType(value, fallbackCheck, span);
  else if (typeCheck !== undefined) assertValueType(value, typeCheck, span);
  if (isConversion(operation) && !(fallbackCheck !== undefined && value === null)) {
    const conversion: Conversion = CONVERSIONS[operation];
    const description = defaultDescription(conversion);
    if (description !== undefined && !fitsDefault(conversion, value))
      throw fault(
        "TSR058",
        `${operation}(...) needs ${description} as its default:, not ${describeValue(value)}.`,
        span,
      );
  }
  return value;
}
