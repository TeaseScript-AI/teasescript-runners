import { pathStep } from "./expression-children.js";
import type { ExpressionPlan } from "./model.js";

// A tested path: what `is`, `==`, `!=` and a `switch` do where nothing is there (V30 §13, "Type tests and narrowing";
// ADR 0021 rule 4.6). The path is the tested expression step by step, with each key that is itself a path; a
// calculation on it, a call included, is not, and fails as anywhere. Its plan is a `testedPath`.

/** Whether `expression`, on a tested path, reads a place that may hold nothing, and so ends the path there. */
export function mayFindNothing(expression: ExpressionPlan): boolean {
  return (
    pathStep(expression) !== null ||
    expression.kind === "playerProfileField" ||
    expression.kind === "preparedReference"
  );
}

/** `expression` as the value of a tested path, itself where each read on it finds something or fails. */
export function testedPathPlan(expression: ExpressionPlan): ExpressionPlan {
  return mayFindNothing(expression)
    ? { kind: "testedPath", value: expression, span: expression.span }
    : expression;
}
