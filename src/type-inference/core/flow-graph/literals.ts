import type { Expression } from "../../../ast.js";
import { compileChild, runCompileTask, type CompileTask } from "../../../compile-continuation.js";
import { isEmptyLiteral, isNonEmptyLiteral } from "../../../static-evaluation.js";
import { staticNumber, unwrapParentheses } from "../../../static-number.js";
import { conditionShape } from "../../narrowing-shapes.js";

export const NON_NULL_LITERALS: ReadonlySet<Expression["kind"]> = new Set([
  "numberLiteral",
  "stringLiteral",
  "booleanLiteral",
  "regexLiteral",
  "listLiteral",
  "objectLiteral",
  "setLiteral",
  "dictLiteral",
  "durationLiteral",
]);

/**
 * The value a condition always has by its literals (`conditionShape`): a boolean literal, `not` of one, or `and` and
 * `or` that their literal operands decide; `null` when a run decides it.
 */
export function literalTruth(
  expression: Expression,
  known: Map<Expression, boolean | null> = new Map(),
): boolean | null {
  return runCompileTask(literalTruthTask(expression, known));
}

/** The fold of {@link literalTruth}, each expression once: an `and` chain's operands are asked again by each prefix. */
function* literalTruthTask(
  expression: Expression,
  known: Map<Expression, boolean | null>,
): CompileTask<boolean | null> {
  const found = known.get(expression);
  if (found !== undefined) return found;
  const shape = conditionShape(expression);
  let value: boolean | null = null;
  switch (shape.kind) {
    case "literal":
      value = shape.node.value;
      break;
    case "not": {
      const operand = yield* compileChild(literalTruthTask(shape.operand, known));
      value = operand === null ? null : !operand;
      break;
    }
    case "and":
    case "or": {
      // `false` decides an `and` and `true` an `or`, whichever operand has it.
      const decides = shape.kind === "or";
      const left = yield* compileChild(literalTruthTask(shape.left, known));
      const right = yield* compileChild(literalTruthTask(shape.right, known));
      value =
        left === decides || right === decides
          ? decides
          : left === null || right === null
            ? null
            : !decides;
      break;
    }
    case "null":
    case "type":
    case "other":
      break;
  }
  known.set(expression, value);
  return value;
}

/** A `repeat` count or a list index that its literals give, or `null`. */
export function literalCount(expression: Expression): number | null {
  return staticNumber(expression) ?? null;
}

/** How often a body runs by its literals: never, exactly once, at least once, or `null` when a run decides. */
export type LiteralRounds = "none" | "one" | "some" | null;

/** The rounds of a `repeat` whose count its literals give. */
export function literalRounds(count: Expression): LiteralRounds {
  const value = literalCount(count);
  if (value === null) return null;
  return value <= 0 ? "none" : value === 1 ? "one" : value > 1 ? "some" : null;
}

/** The rounds of a `for` over a literal collection or a range of constant numbers. */
export function literalCollectionRounds(iterable: Expression): LiteralRounds {
  if (isEmptyLiteral(iterable)) return "none";
  return isSingleLiteral(iterable) ? "one" : isNonEmptyLiteral(iterable) ? "some" : null;
}

/**
 * A literal list, set or dict of one element or entry, or a range of one whole number: safe integer bounds, equal when
 * inclusive, one apart when exclusive.
 */
function isSingleLiteral(iterable: Expression): boolean {
  const node = unwrapParentheses(iterable);
  if (node.kind === "listLiteral" || node.kind === "setLiteral") return node.elements.length === 1;
  if (node.kind === "dictLiteral") return node.entries.length === 1;
  if (node.kind !== "rangeExpression") return false;
  const start = staticNumber(node.start);
  const end = staticNumber(node.end);
  if (start === undefined || end === undefined) return false;
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end)) return false;
  return node.inclusive ? end === start : end === start + 1;
}
