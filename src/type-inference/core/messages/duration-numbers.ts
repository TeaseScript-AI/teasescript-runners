import type { ItemTag } from "../items.js";
import type { DiagnosticRule } from "../result.js";
import type { MessageSource } from "./site.js";
import { ownText, parsedExpression } from "./words.js";

// An operator between a number and a duration (V30 §13, §27): the test its code (TSV035) and its fix share, and the fix.

type OperatorRule = Extract<DiagnosticRule, { rule: "operator" }>;

const NUMBERS: readonly ItemTag[] = ["integer", "number"];

/** Whether an operation offends as a whole because one operand is a number and the other a duration. */
export function numberBesideDuration(rule: OperatorRule): boolean {
  const [a, b] = rule.pair;
  if (rule.operand || rule.pair.length !== 2 || a === undefined || b === undefined) return false;
  return (a === "duration" && NUMBERS.includes(b)) || (b === "duration" && NUMBERS.includes(a));
}

/** Which number the unit of a duration written with one (`n s`, `2 min`) belongs to; "" for another duration. */
function unitOwner(duration: string): string {
  const parsed = parsedExpression(duration);
  if (parsed === null || !ownText(duration)) return "";
  const { expression, at } = parsed;
  if (expression.kind !== "durationLiteral" && expression.kind !== "unitExpression") return "";
  const start = expression.unitSpan.start.offset - at;
  const unit = duration.slice(start, expression.unitSpan.end.offset - at);
  return ` The unit '${unit}' belongs to '${duration.slice(0, start).trimEnd()}' alone.`;
}

/**
 * The fix of an operator between a number and a duration: what a unit does, with examples of its own. It directs no
 * edit: whether the number, the sum or the place it goes to should change depends on what was meant (#8114). Whose the
 * unit is, only where the duration stands last, as in `15 + n s`: `1 min - n` has no sum its unit could be meant for.
 */
export function unitFix(rule: OperatorRule, source: MessageSource): string {
  const duration = rule.pair[1] === "duration" ? rule.operands[1] : undefined;
  return (
    `${duration === undefined ? "" : unitOwner(source.text(duration))} A number counts as a time only with a unit ` +
    "after it, as in '5 s' or '(5 + 10) s'."
  );
}
