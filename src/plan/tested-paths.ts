import { pathStep } from "./expression-children.js";
import type { ExpressionPlan, TypePlan } from "./model.js";

// The tested path of `is`: what a type test does where nothing is there (V30 §13, "Type tests and narrowing"; ADR 0021
// rule 4.6). The path is the test's operand step by step, with each key that is itself a path; a calculation on it, a
// call included, is not, and fails as anywhere.

/** Whether `expression`, on a tested path, reads a place that may hold nothing, and so tells its test. */
export function mayFindNothing(expression: ExpressionPlan): boolean {
  return (
    pathStep(expression) !== null ||
    expression.kind === "playerProfileField" ||
    expression.kind === "preparedReference"
  );
}

/** What `is type`, or `is not type` where `negated`, answers where nothing is there: what it answers for `null`. */
export function answerForNothing(type: TypePlan | null, negated: boolean): boolean {
  return (type === null || takesNull(type)) !== negated;
}

/** Whether `type` lets `null` through. */
// DEPTH: a type's union nesting, flat in the plans `typePlan` and `kindsPlan` make
export function takesNull(type: TypePlan): boolean {
  return type.kind === "null" || (type.kind === "union" && type.members.some(takesNull));
}
