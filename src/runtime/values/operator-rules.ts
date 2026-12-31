// The rules of the binary and unary operators over values, from a context that says how the source spells each operand
// and where it is, which the runtime library builds from generated code's constants and places. They read no plan.

import { compareCodePoints } from "../../code-points.js";
import { numberArithmetic } from "../../deterministic-math.js";
import type { RuntimeErrorCode } from "../../diagnostic-codes.js";
import { compareTemporal, temporalBinary } from "./temporal-operations.js";
import type {
  BinaryExpressionPlan,
  PlanSourceLocation,
  UnaryExpressionPlan,
} from "../../plan/model.js";
import {
  ANGLE_ARITHMETIC_ROUTE,
  angleArithmetic,
  angleValue,
  compareAngles,
  formatAngle,
  type StoredAngle,
} from "../../angle.js";
import { compareReleases } from "../../release.js";
import { fault, ownFault, RuntimeFault } from "../errors.js";
import { joinedItems, joinText } from "./pure-operations.js";
import { serializableEquals } from "./serializable-values.js";
import { nativeReadEquality } from "../native/values/equality.js";
import {
  isNativeComposite,
  type NativeView,
  type NativeValue,
} from "../native/values/native-value.js";
import { toCanonical } from "../native/values/codec.js";
import { notNumberFix, orderRule } from "../../operand-rules.js";
import {
  addDurations,
  compareDurations,
  divideDuration,
  durationFamily,
  durationParts,
  durationQuotient,
  formatDuration,
  isCalendar,
  negateDuration,
  scaleDuration,
  ZERO_DIVISOR,
  type AnyDuration,
} from "../../duration.js";
import type { SerializableRuntimeValue } from "../../values/value-shapes.js";
import {
  isAngle,
  isAnyDuration,
  isDict,
  isList,
  isRange,
  isSet,
  isTemporal,
} from "../../values/value-predicates.js";
import { describeShownValue } from "./value-types.js";
import { numberFromText, withoutNegativeZero } from "../../conversions.js";
import {
  describeValue,
  orderedFamily,
  ordersWith,
  valueKindOf,
  type OrderedFamily,
} from "../../values/value-kinds.js";
import type { SourceSpan as RichSourceSpan } from "../../source.js";

/**
 * What a binary operator's rules read of its expression: the operator, its place, and each operand's label and place.
 */
export interface BinaryContext {
  readonly operator: BinaryExpressionPlan["operator"];
  /** Whether the two values are versions as text (`BinaryExpressionPlan.versions`). */
  readonly versions?: true;
  readonly span: SourceSpan;
  readonly left: OperandContext;
  readonly right: OperandContext;
}

/** An operand as the rules name it: how the source spells it (`operandLabel`), or `null`, and where it is. */
export interface OperandContext {
  readonly label: string | null;
  readonly span: SourceSpan;
}

/** After equality and list joins, a composite reaches only a fault that describes it. */
function leafOrFaultCopy(value: NativeView): SerializableRuntimeValue {
  return isNativeComposite(value) ? toCanonical(value) : value;
}

/**
 * `a operator b` for two numbers, an order or an equality too; `undefined` where it has no finite result or `operator`
 * takes no two numbers, which `binaryValues` gives its fault.
 */
export function numbersResult(
  operator: BinaryContext["operator"],
  a: number,
  b: number,
): number | boolean | undefined {
  switch (operator) {
    case "==":
      return a === b;
    case "!=":
      return a !== b;
    case "<":
      return a < b;
    case "<=":
      return a <= b;
    case ">":
      return a > b;
    case ">=":
      return a >= b;
    default: {
      const result = numberArithmetic(operator, a, b);
      return result !== undefined && Number.isFinite(result) ? result : undefined;
    }
  }
}

/** A binary operator other than `and`, `or`, `otherwise` and `in`. Only list joins can borrow mutable parts. */
export function binaryValues(
  expression: BinaryContext,
  a: NativeValue,
  b: NativeValue,
): NativeValue {
  if (expression.versions === true) return comparedVersions(expression, a, b);
  if (typeof a === "number" && typeof b === "number") {
    const result = numbersResult(expression.operator, a, b);
    if (result !== undefined) return result;
  }
  if (expression.operator === "==" || expression.operator === "!=") {
    let equal: boolean;
    if (a === null || b === null || typeof a !== "object" || typeof b !== "object") equal = a === b;
    else if (!isNativeComposite(a) && !isNativeComposite(b)) equal = serializableEquals(a, b);
    else equal = nativeReadEquality()(a, b);
    return expression.operator === "==" ? equal : !equal;
  }
  if (expression.operator === "+" && Array.isArray(a) && Array.isArray(b))
    return joinedItems(a, b, expression.span);
  const left = leafOrFaultCopy(a);
  const right = leafOrFaultCopy(b);
  if (
    expression.operator === "+" &&
    (typeof left === "string" || typeof right === "string" || isList(left) || isList(right))
  )
    return joinText(left, right, expression.span);
  if (["<", "<=", ">", ">="].includes(expression.operator)) return ordered(expression, left, right);
  const temporal = temporalBinary(expression.operator, left, right, expression.span);
  if (temporal !== undefined) return Object.freeze(temporal);
  if (isAngle(left) || isAngle(right)) return Object.freeze(angleBinary(expression, left, right));
  if (isAnyDuration(left) || isAnyDuration(right))
    return Object.freeze(durationBinary(expression, left, right));
  const leftNumber = operandNumber(expression, "left", left);
  const rightNumber = operandNumber(expression, "right", right);
  if (numberArithmetic(expression.operator, leftNumber, rightNumber) === undefined)
    throw ownFault(
      "TSR035",
      `The engine has no arithmetic for the operator '${expression.operator}'.`,
      expression.span,
    );
  throw noArithmeticResult(expression, left, right);
}

/** A comparison of two versions as text (`isRelease`), by the one rule that orders them (V30 §41). */
function comparedVersions(expression: BinaryContext, a: NativeValue, b: NativeValue): boolean {
  const result =
    typeof a === "string" && typeof b === "string"
      ? numbersResult(expression.operator, compareReleases(a, b), 0)
      : undefined;
  if (typeof result !== "boolean")
    throw ownFault("TSR035", "Only two texts are compared as versions.", expression.span);
  return result;
}

/**
 * Duration arithmetic (ADR 0026); mixing with plain numbers is explicit only. A calendar duration stays one, its months
 * and days stay whole, and calendar durations divide only within one family, never with an exact duration.
 */
function durationBinary(
  expression: BinaryContext,
  left: SerializableRuntimeValue,
  right: SerializableRuntimeValue,
): AnyDuration | number {
  const span = expression.span;
  const operator = expression.operator;
  const result = (duration: AnyDuration | string): AnyDuration => {
    // An exact duration divided by zero has no result like a number; a calendar one keeps its parts' error code.
    if (duration === ZERO_DIVISOR)
      throw isAnyDuration(left) && isCalendar(left)
        ? noArithmeticResult(expression, left, right, "TSR009")
        : noArithmeticResult(expression, left, right);
    if (typeof duration === "string")
      throw fault("TSR009", `Operator '${operator}': ${duration}.`, span);
    // Calendar parts must stay whole numbers that a value can store, like the milliseconds' finite range.
    const parts = durationParts(duration);
    if (
      !Number.isSafeInteger(parts.months) ||
      !Number.isSafeInteger(parts.days) ||
      !Number.isFinite(parts.milliseconds)
    )
      throw noArithmeticResult(expression, left, right);
    return duration;
  };
  if (isAnyDuration(left) && isAnyDuration(right)) {
    switch (operator) {
      case "+":
        return result(addDurations(left, right));
      case "-":
        return result(addDurations(left, right, -1));
      case "/": {
        const ratio = durationQuotient(left, right);
        // An exact zero divisor has no result like a number's; a calendar one has no family to divide in.
        if (ratio === ZERO_DIVISOR)
          throw isCalendar(left)
            ? noArithmeticResult(expression, left, right, "TSR009")
            : noArithmeticResult(expression, left, right);
        if (typeof ratio === "string")
          throw fault(
            "TSR009",
            `${formatDuration(left)} cannot be divided by ${formatDuration(right)}: ${ratio}.`,
            span,
          );
        if (!Number.isFinite(ratio)) throw noArithmeticResult(expression, left, right);
        return ratio;
      }
    }
  } else if (isAnyDuration(left) && typeof right === "number") {
    if (operator === "*") return result(scaleDuration(left, right));
    if (operator === "/") return result(divideDuration(left, right));
  } else if (typeof left === "number" && isAnyDuration(right) && operator === "*") {
    return result(scaleDuration(right, left));
  }
  throw fault(
    "TSR009",
    `'${operator}' cannot combine ${kindAndValue(left)} and ${kindAndValue(right)}. Add or subtract two durations, or multiply or divide a duration by a number.`,
    span,
  );
}

/** How the source spells `left operator right`, when it spells both operands, or `null`. */
function binaryLabel(expression: BinaryContext): string | null {
  const { left, right } = expression;
  return left.label === null || right.label === null
    ? null
    : `${left.label} ${expression.operator} ${right.label}`;
}

/** An operand of `expression` as a number, or `TSR027`, which names the operand where the source spells it. */
function operandNumber(
  expression: BinaryContext,
  side: "left" | "right",
  value: SerializableRuntimeValue,
): number {
  if (typeof value === "number") return value;
  const label = binaryLabel(expression);
  throw notNumber(
    label === null ? `'${expression.operator}'` : `'${label}'`,
    expression[side].label,
    ` on its ${side} side`,
    value,
    expression[side].span,
  );
}

/** `TSR027`: `subject` needs a number for the operand the source spells `operand`, or else `place`, but got `value`. */
function notNumber(
  subject: string,
  operand: string | null,
  place: string,
  value: SerializableRuntimeValue,
  span: SourceSpan,
): RuntimeFault {
  return fault(
    "TSR027",
    `${subject} needs a number${operand === null ? place : ` for '${operand}'`}, but received ${describeShownValue(value)}. ${notNumberFix(operand, notNumberKind(value))}`,
    span,
  );
}

/** What a value that is not a number is, for its fix (`notNumberFix`). */
export function notNumberKind(value: SerializableRuntimeValue): "null" | "numeric text" | "other" {
  return value === null
    ? "null"
    : typeof value === "string" && numberFromText(value) !== undefined
      ? "numeric text"
      : "other";
}

/** `notBoolean` for an operand the source spells `label`, or `null` where it spells none. */
export function notBooleanValue(
  rule: string,
  label: string | null,
  value: SerializableRuntimeValue,
  span: SourceSpan,
): RuntimeFault {
  let fix = "";
  if (value === null || typeof value === "number" || typeof value === "string")
    fix = ` Compare it instead${label === null ? "" : `, such as '${label} ${value === null ? "== true" : typeof value === "number" ? "> 0" : '!= ""'}'`}.`;
  else if (isList(value) || isSet(value) || isDict(value))
    fix = ` Check its length instead${label === null ? "" : `, such as '${label}.length > 0'`}.`;
  return fault(
    "TSR026",
    `${rule}, but ${label === null ? "this" : `'${label}'`} is ${describeShownValue(value)}.${fix}`,
    span,
  );
}

/**
 * Why an arithmetic step has no finite result: a division or remainder by zero, or a number or duration too large. It
 * names the operands as the source spells them, where the plan still does, and shows their values.
 */
function noArithmeticResult(
  expression: BinaryContext,
  left: SerializableRuntimeValue,
  right: SerializableRuntimeValue,
  code: RuntimeErrorCode = "TSR036",
): RuntimeFault {
  const { operator } = expression;
  const label = binaryLabel(expression);
  const values = `${operandText(left)} ${operator} ${operandText(right)}`;
  const subject = label === null ? values : `'${label}'`;
  if ((operator === "/" || operator === "%") && isZero(right)) {
    const divisor = expression.right.label;
    const zero = operandText(right);
    const cause = divisor === null ? "" : ` because '${divisor}' is ${zero}`;
    return fault(
      code,
      `${operator === "/" ? "Division" : "Remainder"} by zero: ${subject} has no result${cause}. Check that ${divisor === null ? "the divisor" : `'${divisor}'`} is not ${zero} first.`,
      expression.span,
    );
  }
  // A duration or an angle divided by one of its kind is a number, and any other step with one gives one of its kind.
  const what =
    operator === "/" &&
    ((isAnyDuration(left) && isAnyDuration(right)) || (isAngle(left) && isAngle(right)))
      ? "a number too large"
      : isAnyDuration(left) || isAnyDuration(right)
        ? "a duration too long"
        : isAngle(left) || isAngle(right)
          ? "an angle too large"
          : "a number too large";
  return fault(
    code,
    `${label === null ? values : `${subject} is ${values}, which`} gives ${what} to represent. Use smaller values.`,
    expression.span,
  );
}

/**
 * An operand's kind, with the value of a duration or an angle, such as `a duration (1 s)`, or a number as `the number 5`.
 */
function kindAndValue(value: SerializableRuntimeValue): string {
  if (typeof value === "number") return `the number ${operandText(value)}`;
  return isAnyDuration(value) || isAngle(value)
    ? `${describeValue(value)} (${operandText(value)})`
    : describeValue(value);
}

/** A number, duration, or angle operand as a message shows it. */
export function operandText(value: SerializableRuntimeValue): string {
  if (typeof value === "number") return String(withoutNegativeZero(value));
  if (isAngle(value)) return formatAngle(value);
  return isAnyDuration(value) ? formatDuration(value) : describeValue(value);
}

function isZero(value: SerializableRuntimeValue): boolean {
  return (
    value === 0 ||
    (isAnyDuration(value) && durationFamily(durationParts(value)) === "zero") ||
    (isAngle(value) && value.degrees === 0)
  );
}

/**
 * Angle arithmetic (V30 §13): angles add and subtract, divide into a number, and multiply or divide by a number. Any
 * other operand or operator is an error that names what works.
 */
function angleBinary(
  expression: BinaryContext,
  left: SerializableRuntimeValue,
  right: SerializableRuntimeValue,
): StoredAngle | number {
  const operator = expression.operator;
  const operand = (value: SerializableRuntimeValue): number | StoredAngle | undefined =>
    typeof value === "number" || isAngle(value) ? value : undefined;
  const a = operand(left);
  const b = operand(right);
  const result = a === undefined || b === undefined ? undefined : angleArithmetic(operator, a, b);
  if (result !== undefined) {
    if (!Number.isFinite(typeof result === "number" ? result : result.degrees))
      throw noArithmeticResult(expression, left, right);
    return result;
  }
  throw fault(
    "TSR009",
    `'${operator}' cannot combine ${kindAndValue(left)} and ${kindAndValue(right)}. ${ANGLE_ARITHMETIC_ROUTE}`,
    expression.span,
  );
}

/**
 * `<`, `<=`, `>`, or `>=` (V30 §5): two values of one family that orders (`ordersWith`), numbers as JavaScript orders
 * them, texts by code point as `sort()` does, and durations, angles, and date and time values by their own order. Any
 * other pair fails with `TSR009`.
 */
function ordered(
  expression: BinaryContext,
  left: SerializableRuntimeValue,
  right: SerializableRuntimeValue,
): boolean {
  const kind = valueKindOf(left);
  const family = orderedFamily(kind);
  if (family === undefined || !ordersWith(kind, valueKindOf(right)))
    throw unordered(expression, left, right);
  const order = orderWithin(family, left, right, expression.span);
  switch (expression.operator) {
    case "<":
      return order < 0;
    case "<=":
      return order <= 0;
    case ">":
      return order > 0;
    default:
      return order >= 0;
  }
}

/**
 * The order of two values of the ordered `family`: -1, 0, or 1. Two calendar durations of different families, such as
 * months and days, have none (`TSR009`).
 */
function orderWithin(
  family: OrderedFamily,
  left: SerializableRuntimeValue,
  right: SerializableRuntimeValue,
  span: SourceSpan,
): number {
  switch (family) {
    case "number":
      // Two numbers are ordered by `numbersResult`.
      break;
    case "string":
      if (typeof left === "string" && typeof right === "string")
        return Math.sign(compareCodePoints(left, right));
      break;
    case "duration":
    case "calendarDuration":
      if (isAnyDuration(left) && isAnyDuration(right)) {
        const order = compareDurations(left, right);
        if (typeof order === "number") return order;
        throw fault(
          "TSR009",
          `${formatDuration(left)} and ${formatDuration(right)} cannot be compared: ${order}.`,
          span,
        );
      }
      break;
    case "angle":
      if (isAngle(left) && isAngle(right)) return compareAngles(left, right);
      break;
    case "date":
    case "time":
    case "datetime":
    case "absoluteDateTime":
      if (isTemporal(left) && isTemporal(right)) return compareTemporal(left, right);
      break;
    default: {
      const unhandled: never = family;
      throw new Error(`The values of '${String(unhandled)}' have no order.`);
    }
  }
  throw new Error(`Only two values of the family '${family}' are ordered.`);
}

/**
 * `TSR009` for `<`, `<=`, `>`, or `>=` with values of different families or of a family without order: the rule of the
 * operands' family, a date or time value's first, then an angle's, then a duration's.
 */
function unordered(
  expression: BinaryContext,
  left: SerializableRuntimeValue,
  right: SerializableRuntimeValue,
): RuntimeFault {
  const operator = expression.operator;
  if (isTemporal(left) || isTemporal(right))
    return fault(
      "TSR009",
      `'${operator}' orders two values of the same kind, such as two dates or two absolute dates and times, but these are ${describeValue(left)} and ${describeValue(right)}.`,
      expression.span,
    );
  if (isAngle(left) || isAngle(right))
    return fault(
      "TSR009",
      `'${operator}' cannot compare ${kindAndValue(left)} with ${kindAndValue(right)}. Use an angle on both sides.`,
      expression.span,
    );
  // An exact and a calendar duration never have an order, so their comparison gives the reason.
  if (isAnyDuration(left) && isAnyDuration(right)) {
    const order = compareDurations(left, right);
    if (typeof order === "string")
      return fault(
        "TSR009",
        `${formatDuration(left)} and ${formatDuration(right)} cannot be compared: ${order}.`,
        expression.span,
      );
  }
  if (isAnyDuration(left) || isAnyDuration(right))
    return fault(
      "TSR009",
      `'${operator}' cannot compare ${kindAndValue(left)} with ${kindAndValue(right)}. Use a duration on both sides.`,
      expression.span,
    );
  return notComparable(expression, left, right);
}

/**
 * `TSR009`: `<`, `<=`, `>`, or `>=` with operands of no family that orders (`orderRule`), with the values and, for null
 * or numeric text, the fix.
 */
function notComparable(
  expression: BinaryContext,
  left: SerializableRuntimeValue,
  right: SerializableRuntimeValue,
): RuntimeFault {
  let fix = "";
  if (left === null || right === null) {
    // `planLabel` and `operandLabel` differ only for number and text literals, which are never null.
    const label = (left === null ? expression.left : expression.right).label;
    fix = ` Check that ${label === null ? "the value" : `'${label}'`} is not null first.`;
  } else if (
    (typeof left === "number" &&
      typeof right === "string" &&
      numberFromText(right) !== undefined) ||
    (typeof right === "number" && typeof left === "string" && numberFromText(left) !== undefined)
  )
    fix = " Convert the text with the toNumber function.";
  return fault(
    "TSR009",
    `${orderRule(expression.operator)}, but these are ${describeShownValue(left)} and ${describeShownValue(right)}.${fix}`,
    expression.span,
  );
}

/** What a unary operator's rule reads of its expression: the operator, and its operand's label and place. */
export interface UnaryContext {
  readonly operator: UnaryExpressionPlan["operator"];
  /**
   * How the source spells the operand for the operator's rule: for `not`, as a condition names it (`notBoolean`), for
   * `+` and `-`, as an arithmetic operand (`operandLabel`); `null` where it spells none.
   */
  readonly label: string | null;
  readonly span: SourceSpan;
}

/**
 * `left in right`: whether `left` is a number inside the range `right`. A right side that is no range is `TSR035` at
 * `span`, the expression's: a plan the compiler did not make.
 */
export function inRange(left: unknown, right: SerializableRuntimeValue, span: SourceSpan): boolean {
  if (!isRange(right))
    throw ownFault(
      "TSR035",
      `The plan applies 'in' to ${describeShownValue(right)}, but 'in' needs a range on its right side.`,
      span,
    );
  return (
    typeof left === "number" &&
    left >= right.start &&
    (right.inclusive ? left <= right.end : left < right.end)
  );
}

export function unaryValue(expression: UnaryContext, input: NativeView): NativeValue {
  const value = leafOrFaultCopy(input);
  if (expression.operator === "not") {
    if (typeof value !== "boolean")
      throw notBooleanValue(
        "'not' needs true or false (boolean)",
        expression.label,
        value,
        expression.span,
      );
    return !value;
  }
  if (isAnyDuration(value))
    return expression.operator === "+" ? value : Object.freeze(negateDuration(value));
  if (isAngle(value))
    return expression.operator === "+" ? value : Object.freeze(angleValue(-value.degrees));
  if (typeof value !== "number")
    throw notNumber(
      `'${expression.operator}${expression.label ?? ""}'`,
      expression.label,
      "",
      value,
      expression.span,
    );
  // Negating a finite number gives a finite number.
  return expression.operator === "+" ? value : -value;
}

type SourceSpan = RichSourceSpan | PlanSourceLocation;
