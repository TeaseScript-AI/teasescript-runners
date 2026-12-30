import type { Expression, Statement, TypeAnnotation } from "../../ast.js";
import { unitValue } from "../../duration.js";
import { literalScalar } from "../../static-evaluation.js";
import { expressionParts, unwrap } from "../../expression-children.js";
import type { SourceSpan } from "../../source.js";
import { TypeAnalysisRefused } from "../backend.js";
import {
  BOOLEAN,
  LIST,
  NONE,
  NULL,
  NUMBER,
  TEXT,
  WHOLE,
  join,
  listOf,
  type Value,
} from "./values.js";

export class NotTaken extends Error {
  constructor(
    readonly span: SourceSpan,
    form: string,
    readonly file = 0,
  ) {
    super("The checker does not yet take " + form + ".");
  }
}

// A form cannot be admitted without saying what it produces and what it
// requires. The switches over these two columns are exhaustive.
export type Result = "read" | "item" | "list" | "call" | "copy" | "+" | "-" | Value;
export type Demand =
  | "none"
  | "add"
  | "numbers"
  | "compare"
  | "index"
  | "items"
  | "arguments"
  | "text"
  | "show"
  | "message"
  | "button"
  | "boolean"
  | "count"
  | "list"
  | "duration";
export interface Form {
  readonly inputs: readonly Expression[];
  readonly give: Result;
  readonly ask: Demand;
  readonly waits: boolean;
}
export function form(
  inputs: readonly Expression[],
  give: Result,
  ask: Demand,
  waits = false,
): Form {
  return { inputs, give, ask, waits };
}

export function expression(node: Expression): Form {
  const parts = () => expressionParts(node);
  switch (node.kind) {
    case "identifier":
      return form([], "read", "none");
    case "numberLiteral":
      return form([], node.numericType === "integer" ? WHOLE : NUMBER, "none");
    case "nullLiteral":
      return form([], NULL, "none");
    case "booleanLiteral":
      return form([], BOOLEAN, "none");
    case "stringLiteral":
      return form(parts(), TEXT, "show");
    case "listLiteral":
      return form(node.elements, "list", "items");
    case "indexExpression":
      return form([node.object, node.index], "item", "index");
    case "interactionExpression":
      if (
        node.interactionKind !== "boolean" ||
        !node.question ||
        node.speaker ||
        node.presentation ||
        node.formArguments.length
      )
        throw new NotTaken(node.span, "ask" + node.interactionKind + " with these arguments");
      return form([node.question], BOOLEAN, "message", true);
    case "callExpression":
      if (node.callee.kind !== "identifier")
        throw new NotTaken(node.span, "a method or indirect call");
      if (node.presentation || node.speaker)
        throw new NotTaken(node.span, "presentation options on a call");
      if (node.arguments.some((x) => x.kind !== "positionalArgument"))
        throw new NotTaken(node.span, "a named argument");
      return form(
        node.arguments.map((x) => x.value),
        "call",
        "arguments",
      );
    case "binaryExpression":
      switch (node.operator) {
        case "+":
          return form(parts(), "+", "add");
        case "-":
          return form(parts(), "-", "numbers");
        case "<":
        case ">":
        case "<=":
        case ">=":
          return form(parts(), BOOLEAN, "compare");
        case "==":
        case "!=":
          if (parts().every((x) => unwrap(x).kind !== "nullLiteral"))
            throw new NotTaken(node.span, "a comparison between two values");
          return form(parts(), BOOLEAN, "none");
        default:
          throw new NotTaken(node.operatorSpan, node.operator);
      }
    default:
      throw new NotTaken(node.span, node.kind);
  }
}

export function statement(node: Statement): Form {
  switch (node.kind) {
    case "exitStatement":
      return form([], NONE, "none");
    case "expressionStatement":
      return form([node.expression], NONE, "none");
    case "sayStatement":
      if (
        node.speaker ||
        node.presentation ||
        node.skipPolicy ||
        (node.pacing !== null && node.pacing !== "instant")
      )
        throw new NotTaken(node.span, "say with options");
      return form([node.value], NONE, "show", node.pacing !== "instant");
    case "waitStatement": {
      const duration = unwrap(node.duration);
      const delay = (amount: Expression, unit: NonNullable<typeof node.unit>) => {
        const value = literalScalar(amount);
        const length = typeof value === "number" && unitValue(value, { calendar: false, unit });
        return form(
          [amount],
          NONE,
          "duration",
          !length || typeof length === "string" || length.milliseconds !== 0,
        );
      };
      if (duration.kind === "durationLiteral" && !duration.calendar)
        return delay(duration.amount, duration.unit);
      if (duration.kind === "unitExpression" && !duration.calendar)
        return delay(duration.operand, duration.unit);
      if (!node.unit) throw new NotTaken(node.span, "wait without a unit");
      return delay(node.duration, node.unit);
    }
    case "showPermanentButtonStatement":
      if (node.persist) throw new NotTaken(node.span, "persist on a button");
      return form([node.text], NONE, "button");
    case "letStatement":
      return form([node.initializer], "copy", "none");
    case "globalStatement":
      if (node.constant || node.assignment)
        throw new NotTaken(node.span, "global const or default");
      return form([node.initial], "copy", "none");
    case "assignmentStatement":
      if (node.target.kind !== "identifier")
        throw new NotTaken(node.target.span, "a store into a part");
      switch (node.operator) {
        case "=":
          return form([node.value], "copy", "none");
        case "+=":
          return form([node.target, node.value], "+", "add");
        case "-=":
          return form([node.target, node.value], "-", "numbers");
      }
      break;
    case "returnStatement":
      return node.value ? form([node.value], "copy", "none") : form([], NULL, "none");
    case "ifStatement":
    case "whileStatement":
      return form([node.condition], NONE, "boolean");
    case "repeatStatement":
      return form([node.count], NONE, "count");
    case "forStatement":
      if (node.valueVariable) throw new NotTaken(node.span, "two loop variables");
      return form([node.iterable], "item", "list");
    default:
      throw new NotTaken(node.span, node.kind);
  }
  throw new NotTaken(node.span, node.operator satisfies never);
}

// DEPTH: compiler.core-value-depth. Parentheses are absent from annotations.
export function written(type: TypeAnnotation, depth = 0): Value {
  if (depth > 255) throw new TypeAnalysisRefused("value-depth", 0, type.span, "file");
  switch (type.kind) {
    case "listType":
      return listOf(written(type.element, depth + 1), true);
    case "optionalType":
      return join(NULL, written(type.value, depth + 1));
    case "unionType":
      return type.members.reduce<Value>((v, t) => join(v, written(t, depth + 1), true), NONE);
    case "namedType":
      switch (type.name) {
        case "integer":
          return WHOLE;
        case "number":
          return NUMBER;
        case "string":
          return TEXT;
        case "boolean":
          return BOOLEAN;
        case "null":
          return NULL;
        case "list":
          return LIST;
        default:
          throw new NotTaken(type.span, type.name);
      }
    default:
      throw new NotTaken(type.span, type.kind);
  }
}
