import { isCalledProperty } from "../../list-methods.js";
import { callTarget, expressionPlanChildren } from "../expression-children.js";
import { instructionExpressions } from "../instruction-expressions.js";
import type { ExpressionPlan, InstructionPlan } from "../model.js";
import {
  hasExactKeys,
  isRecord,
  nonNegativeSafeInteger,
  type PlanValidationError,
  planError,
} from "../validation-support.js";
import { validateExpression } from "./expressions.js";

/** The shape of a plan's `fixed`: each a file of the plan and an expression. */
export function validateFixedShapes(
  value: unknown,
  fileCount: number,
  errors: PlanValidationError[],
): void {
  if (!Array.isArray(value)) {
    errors.push(planError("TSC002", "A plan's fixed values must be an array.", "$.fixed"));
    return;
  }
  value.forEach((fixed: unknown, index) => {
    const path = `$.fixed[${index}]`;
    if (!isRecord(fixed) || !hasExactKeys(fixed, ["file", "value"])) {
      errors.push(planError("TSC002", "A fixed value has a file and a value.", path));
      return;
    }
    if (!nonNegativeSafeInteger(fixed.file) || fixed.file >= fileCount)
      errors.push(planError("TSC002", "A fixed value's file is one of the plan's.", path));
    validateExpression(fixed.value, `${path}.value`, errors);
  });
}

/**
 * What the fixed values of a plan of right shapes may be: each reads nothing and refers only to values before it, so
 * none leads back to itself; and each is used.
 */
export function validateFixedValues(plan: InstructionPlan, errors: PlanValidationError[]): void {
  const used = new Set<number>();
  plan.instructions.forEach((instruction, index) => {
    for (const root of instructionExpressions(instruction))
      visit(root, (node) => {
        if (node.kind !== "fixed") return;
        used.add(node.index);
        if (node.index >= plan.fixed.length)
          errors.push(
            planError("TSC002", "The plan has no such fixed value.", `$.instructions[${index}]`),
          );
      });
  });
  plan.fixed.forEach(({ value }, index) => {
    visit(value, (node) => {
      if (node.kind === "fixed") used.add(node.index);
      if (node.kind === "fixed" ? node.index >= index : !isClosed(node))
        errors.push(
          planError(
            "TSC002",
            "A fixed value reads nothing but fixed values before it.",
            `$.fixed[${index}]`,
          ),
        );
    });
  });
  plan.fixed.forEach((_, index) => {
    if (!used.has(index))
      errors.push(planError("TSC002", "Nothing uses this fixed value.", `$.fixed[${index}]`));
  });
}

function visit(root: ExpressionPlan, each: (node: ExpressionPlan) => void): void {
  const pending = [root];
  for (let node = pending.pop(); node !== undefined; node = pending.pop()) {
    each(node);
    // (the name of the function a call calls is no variable)
    const called = node.kind === "call" ? callTarget(node.callee).fn : null;
    for (const child of expressionPlanChildren(node)) if (child !== called) pending.push(child);
  }
}

/** Whether `node` itself reads no variable and no state, draws nothing and never waits. */
function isClosed(node: ExpressionPlan): boolean {
  switch (node.kind) {
    case "literal":
    case "regex":
    case "duration":
    case "calendarDuration":
    case "fixed":
    case "list":
    case "set":
    case "object":
    case "dict":
    case "group":
    case "index":
    case "unary":
    case "unit":
    case "angleUnit":
    case "typeTest":
    case "testedPath":
    case "binary":
    case "range":
      return true;
    case "property":
      return !isCalledProperty(node.name);
    case "call":
      return callTarget(node.callee).fn?.name === "script";
    case "identifier":
    case "debugMode":
    case "playerProfileField":
    case "temporary":
    case "preparedReference":
    case "template":
    case "storageLoad":
    case "tagQuery":
      return false;
  }
  node satisfies never;
  return false;
}
