import {
  type AnyDuration,
  compareDurations,
  divideDuration,
  durationLiteralValue,
  durationQuotient,
  isCalendar,
  scaleDuration,
  ZERO_DIVISOR,
} from "../../../duration.js";
import type { BinaryExpression, DurationLiteral, Expression } from "../../../ast.js";
import { type KnownValue, isStaticDuration } from "../../../static-evaluation.js";
import type { ItemTag } from "../items.js";
import type { StaticDiagnostic } from "../result.js";
import type { SliceIndex } from "./slice-index.js";

const ORDERINGS: ReadonlySet<string> = new Set(["<", "<=", ">", ">="]);

/**
 * V30 §35: the known durations' errors over the core's known values (non-whole calendar parts, a literal's too, two
 * families divided or ordered), decided by the runtime's predicates; a zero divisor is not this check's. It folds only
 * an operand that may be a calendar duration and the other beside one, so it reads no other operation's values; work
 * spent before it leaves a value unknown (#4961).
 */
export function knownDurationErrors(
  index: SliceIndex,
  known: (expression: Expression) => KnownValue | undefined,
  kinds: (expression: Expression) => readonly ItemTag[],
): StaticDiagnostic[] {
  const found: StaticDiagnostic[] = [];
  for (const expression of index.expressions) {
    if (expression.kind === "durationLiteral") {
      const problem = literalProblem(expression);
      if (problem !== undefined)
        found.push({
          class: "compile-error",
          kind: "static",
          code: "TSV043",
          site: index.site(expression),
          at: expression,
          rule: { rule: "operand", code: "TSV043", message: problem },
        });
      continue;
    }
    if (expression.kind !== "binaryExpression") continue;
    const problem = durationProblem(expression, known, kinds);
    if (problem === undefined || problem === ZERO_DIVISOR) continue;
    found.push({
      class: "compile-error",
      kind: "static",
      code: "TSV043",
      site: index.site(expression),
      at: expression,
      rule: { rule: "operand", code: "TSV043", message: `'${expression.operator}': ${problem}.` },
    });
  }
  return found;
}

/**
 * Why a calendar literal gives no whole days or months, with the fix: whole calendar units, or exact hours for days
 * and weeks, shown where three decimals keep the amount (V30 §35).
 */
function literalProblem(literal: DurationLiteral): string | undefined {
  const reason = durationLiteralValue(literal);
  if (typeof reason !== "string") return undefined;
  if (literal.unit !== "d" && literal.unit !== "w") return `${reason}. Use whole calendar months.`;
  const hours = Number((literal.amount.value * (literal.unit === "d" ? 24 : 168)).toFixed(3));
  return hours === 0
    ? `${reason}. Use whole calendar days, or exact hours.`
    : `${reason}. Use whole calendar days, or exact hours such as '${hours} h'.`;
}

function durationProblem(
  { operator, left, right }: BinaryExpression,
  known: (expression: Expression) => KnownValue | undefined,
  kinds: (expression: Expression) => readonly ItemTag[],
): string | undefined {
  const problem = (answer: AnyDuration | number | string): string | undefined =>
    typeof answer === "string" ? answer : undefined;
  const calendar = (operand: Expression): AnyDuration | undefined => {
    if (!kinds(operand).includes("calendarDuration")) return undefined;
    const value = known(operand);
    return isStaticDuration(value) && isCalendar(value) ? value : undefined;
  };
  const number = (operand: Expression): number | undefined => {
    const value = known(operand);
    return typeof value === "number" ? value : undefined;
  };
  if (operator === "*") {
    const [scaled, factor] = kinds(left).includes("calendarDuration")
      ? [left, right]
      : [right, left];
    const value = calendar(scaled);
    if (value === undefined) return undefined;
    const by = number(factor);
    return by === undefined ? undefined : problem(scaleDuration(value, by));
  }
  if (operator !== "/" && !ORDERINGS.has(operator)) return undefined;
  const value = calendar(left);
  if (value === undefined) return undefined;
  const other = known(right);
  if (operator === "/" && typeof other === "number") return problem(divideDuration(value, other));
  // (a calendar duration beside an exact one is a type error of its own)
  if (!isStaticDuration(other) || !isCalendar(other)) return undefined;
  return problem(
    operator === "/" ? durationQuotient(value, other) : compareDurations(value, other),
  );
}
