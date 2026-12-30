import type { ExpressionPlan, Instruction } from "../../plan/model.js";
import { mayFindNothing } from "../../plan/tested-paths.js";
import type { StoppingUse } from "../../runtime/values/access-rules.js";

/** The use of `root`, the whole expression of `instruction`'s code: a bare condition, or none that a message names. */
export function rootUse(
  instruction: Instruction | undefined,
  root: ExpressionPlan,
): StoppingUse | undefined {
  const condition =
    instruction?.kind === "jumpIfFalse"
      ? instruction.condition
      : instruction?.kind === "loopStart" && instruction.loopKind === "while"
        ? instruction.expression
        : instruction?.kind === "storeTemporary" && instruction.expectBoolean
          ? instruction.value
          : null;
  return condition === root ? "condition" : undefined;
}

/** The use of `parent`'s operands; a path's steps have the path's own, `own`. */
export function operandUse(
  parent: ExpressionPlan,
  own: StoppingUse | undefined,
): StoppingUse | undefined {
  if (mayFindNothing(parent)) return own;
  if (parent.kind === "unary") return parent.operator === "not" ? "condition" : undefined;
  if (parent.kind !== "binary") return undefined;
  switch (parent.operator) {
    case "and":
    case "or":
      return "condition";
    case "<":
    case "<=":
    case ">":
    case ">=":
      return parent.operator;
    default:
      return undefined;
  }
}
