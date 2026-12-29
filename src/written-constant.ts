import type { Expression } from "./ast.js";
import type { ValueKind } from "./values/value-kinds.js";

export type ConstantKind = Extract<
  ValueKind,
  | "integer"
  | "number"
  | "duration"
  | "calendarDuration"
  | "angle"
  | "string"
  | "boolean"
  | "null"
  | "regex"
>;

/**
 * The kind of a value the source writes out as a constant: a number, duration or angle with any signs, a text without
 * `${…}`, `true`, `false`, `null` or a regex, with parentheses anywhere. `null` for any other value says "not written
 * out", never "of no known kind": a name, a sum and a text with a part have a kind, which the analysis gives.
 */
export function writtenConstant(
  expression: Expression,
  /** Told each expression the walk looks at, `expression` first. */
  visited: (at: Expression) => void = () => {},
): ConstantKind | null {
  let at = expression;
  let signed = false;
  let quantity: ConstantKind | null = null;
  for (;;) {
    visited(at);
    if (at.kind === "parenthesizedExpression") at = at.expression;
    else if (at.kind === "unaryExpression" && at.operator !== "not") {
      signed = true;
      at = at.operand;
    } else if (quantity === null && at.kind === "unitExpression") {
      quantity = at.calendar ? "calendarDuration" : "duration";
      at = at.operand;
    } else if (quantity === null && at.kind === "angleExpression") {
      quantity = "angle";
      at = at.operand;
    } else break;
  }
  if (at.kind === "numberLiteral") return quantity ?? at.numericType;
  // (a unit takes a number, V30 §13 and §35)
  if (quantity !== null) return null;
  if (at.kind === "durationLiteral") return at.calendar ? "calendarDuration" : "duration";
  // (no other constant takes a sign)
  if (signed) return null;
  switch (at.kind) {
    case "stringLiteral":
      return at.parts.every((part) => part.kind === "stringText") ? "string" : null;
    case "booleanLiteral":
      return "boolean";
    case "nullLiteral":
      return "null";
    case "regexLiteral":
      return "regex";
    // (each other form by name, so that a new one does not compile until it is decided here)
    case "identifier":
    case "unaryExpression":
    case "unitExpression":
    case "angleExpression":
    case "binaryExpression":
    case "rangeExpression":
    case "typeTestExpression":
    case "listLiteral":
    case "setLiteral":
    case "dictLiteral":
    case "objectLiteral":
    case "propertyAccessExpression":
    case "indexExpression":
    case "callExpression":
    case "interactionExpression":
    case "sayExpression":
    case "showButtonExpression":
    case "showPopupExpression":
    case "timerExpression":
    case "playMediaExpression":
    case "showCameraExpression":
    case "showPermanentButtonExpression":
    case "loadExpression":
    case "importTextExpression":
    case "tagQueryExpression":
      return null;
  }
}
