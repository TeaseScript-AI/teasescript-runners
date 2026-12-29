import type { Expression, Statement } from "../ast.js";
import { isAskImageCall } from "../capture-call.js";

/**
 * Whether `node` shows a message whose operands read a `speaker` of their own: the one its `as` names, else the default
 * speaker, taken before any operand runs (V30 §37).
 */
export function hasOwnSpeaker(node: Statement | Expression): boolean {
  switch (node.kind) {
    case "sayStatement":
    case "showButtonStatement":
    case "sayExpression":
    case "showButtonExpression":
    case "interactionExpression":
      return true;
    case "callExpression":
      return isAskImageCall(node);
    default:
      return false;
  }
}
