import type { InteractionExpression } from "../../ast.js";
import { unwrap } from "../../expression-children.js";
import { selectsElement } from "./method-categories.js";

/**
 * Whether an `askForm`, as its author wrote it, has fields written in place as an object (through parentheses) with one
 * named as a selection (`first`, `last`, `random`): the only asks whose answer the ownership table reads as an object,
 * and the asks `heldForm` may refuse under the base dispatch (r4-518).
 */
export function namesSelectionField(ask: InteractionExpression): boolean {
  if (ask.interactionKind !== "form") return false;
  const fields = ask.formArguments.find((argument) => argument.name.name === "fields")?.value;
  const object = fields === undefined ? undefined : unwrap(fields);
  return (
    object?.kind === "objectLiteral" &&
    object.properties.some((field) => selectsElement(field.name.name))
  );
}
