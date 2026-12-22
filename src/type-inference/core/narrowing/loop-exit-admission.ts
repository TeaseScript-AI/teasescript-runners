import type { Expression } from "../../../ast.js";
import type { WorkLedger } from "../budget.js";
import { some, steps } from "../charged-iteration.js";
import { peel, shapeOf } from "./narrowings.js";

type LiteralForm = "scalar" | "null" | "text" | "aggregate";

/**
 * r4-473's literal forms (V30 §§2–3, §8, §13, §32, §35), `undefined` for any other: a numeric form takes one `+` or
 * `-`, on the quantity or on its amount; a unit after anything but a number is a computation.
 */
export function literalForm(expression: Expression, work: WorkLedger): LiteralForm | undefined {
  work.charge("indexSteps");
  let node = peel(expression, work);
  let signed = false;
  let unit = false;
  let more = true;
  for (const _ of steps(work, "indexSteps", () => more)) {
    if (
      node.kind === "unaryExpression" &&
      !signed &&
      (node.operator === "-" || node.operator === "+")
    ) {
      signed = true;
      node = peel(node.operand, work);
    } else if ((node.kind === "angleExpression" || node.kind === "unitExpression") && !unit) {
      unit = true;
      node = peel(node.operand, work);
    } else more = false;
  }
  if (node.kind === "numberLiteral") return "scalar";
  if (unit) return undefined;
  if (node.kind === "durationLiteral") return "scalar";
  if (signed) return undefined;
  switch (node.kind) {
    case "booleanLiteral":
    case "regexLiteral":
      return "scalar";
    case "nullLiteral":
      return "null";
    case "stringLiteral":
      return "text";
    case "listLiteral":
    case "setLiteral":
    case "dictLiteral":
    case "objectLiteral":
      return "aggregate";
    default:
      return undefined;
  }
}

/**
 * A text's interpolations and an aggregate's elements run before the whole store, and what lands is the literal's own
 * kind, never `null`.
 */
export function storesNonNull(expression: Expression, work: WorkLedger): boolean {
  work.charge("indexSteps");
  const form = literalForm(expression, work);
  return form !== undefined && form !== "null";
}

export function inertLiteral(expression: Expression, work: WorkLedger): boolean {
  work.charge("indexSteps");
  const node = peel(expression, work);
  const form = literalForm(node, work);
  if (form === "scalar" || form === "null") return true;
  if (form !== "text") return false;
  return (
    node.kind === "stringLiteral" &&
    !some(work, "indexSteps", node.parts, (part) => part.kind !== "stringText")
  );
}

export function pureTestOperand(expression: Expression, work: WorkLedger): boolean {
  work.charge("indexSteps");
  const node = peel(expression, work);
  return node.kind === "identifier" || inertLiteral(node, work);
}

/** r4-473's pure condition; both sides of `and` and `or` are read, whatever runs. */
export function pureCondition(condition: Expression, work: WorkLedger): boolean {
  work.charge("indexSteps");
  const pending = [condition];
  let clean = true;
  for (const _ of steps(work, "indexSteps", () => pending.length > 0 && clean)) {
    const root = peel(pending.pop()!, work);
    const shape = shapeOf(root, work);
    switch (shape.kind) {
      case "literal":
        break;
      case "not":
        pending.push(shape.operand);
        break;
      case "and":
      case "or":
        pending.push(shape.left, shape.right);
        break;
      case "null":
      case "type":
        clean = pureTestOperand(shape.tested, work);
        break;
      case "other":
        clean =
          root.kind === "binaryExpression" &&
          (root.operator === "==" || root.operator === "!=") &&
          inertLiteral(root.left, work) &&
          inertLiteral(root.right, work);
    }
  }
  return clean;
}
