import type { Expression, FunctionParameter } from "./ast.js";
import { conversionTo } from "./conversions.js";
import { UNIT_OPERANDS } from "./duration.js";
import { unwrap } from "./expression-children.js";
import { memberText } from "./operation-check-support.js";
import { expressionLabel } from "./operation-check-support.js";
import { ROUND_FIX } from "./prefill-rules.js";
import {
  isNumeric,
  isScalar,
  nonNullType,
  resolved,
  type StaticType,
  union,
} from "./static-types.js";
import { describeValue, isAnnotatable, typeName } from "./static-types/type-names.js";
import { isTemporalKind } from "./temporal-builtins.js";

/**
 * Where a fix writes another type for a place: the `let` or `global` of a variable, a parameter in its function's
 * parameter list, or for a property, whose type cannot be written, its first value. `null` for a place without any,
 * such as a loop variable or an element.
 */
export type Declared =
  | { readonly kind: "let" | "global"; readonly name: string }
  | { readonly kind: "parameter"; readonly parameter: FunctionParameter }
  | { readonly kind: "property"; readonly label: string }
  | null;

/** The text of a one-line string literal without interpolation, as it is written between its quotes. */
function plainText(expression: Expression): string | null {
  const literal = unwrap(expression);
  if (literal.kind !== "stringLiteral" || literal.form !== "singleLine") return null;
  let text = "";
  for (const part of literal.parts) {
    if (part.kind !== "stringText") return null;
    text += part.raw;
  }
  return text;
}

/** Give a number a unit: `'5 s'`, `'count s'`, or `'(count + 1) s'`, or an angle unit, as in `'90 deg'`. */
function unitFix(
  number: Expression | null,
  unit: "s" | "deg" | "rad" = "s",
  visits?: Visits,
): string {
  const form =
    number === null ? (unit === "s" ? "5 s" : `90 ${unit}`) : unitForm(number, unit, visits);
  return form === null
    ? "Put the expression in parentheses with a unit after them."
    : `Give the number a unit, such as '${form}'.`;
}

/**
 * An expression with `unit` after it as the source would need it: directly after a number literal, a name, a member,
 * a call, or parentheses, and otherwise after added parentheses. `null` when the expression is too long to show.
 */
function unitForm(expression: Expression, unit = "s", visits?: Visits): string | null {
  const text = expressionText(expression, 0, visits);
  if (text === null) return null;
  return expression.kind === "numberLiteral" || UNIT_OPERANDS.has(expression.kind)
    ? `${text} ${unit}`
    : `(${text}) ${unit}`;
}

/** The expressions a printer visits, counted where a caller charges them (the type core's, #4016). */
export interface Visits {
  count: number;
}

/**
 * An expression as source text, for a fix that shows it: literals, names, members, calls, and operators. `null` for
 * any other expression, and for one longer than a message can show (60 characters). A call, index, binary or range
 * stops before printing its next part once its own text so far, its fixed punctuation included, passes 60; a part
 * counts from its own start, so a long part is printed before its parent's whole is refused.
 */
function expressionText(expression: Expression, depth = 0, visits?: Visits): string | null {
  if (visits !== undefined) visits.count += 1;
  if (depth > 6) return null;
  const child = (node: Expression): string | null => expressionText(node, depth + 1, visits);
  // (the pieces in order after `fixed` characters of punctuation; none once one has no text or this node's text so far
  // passes 60)
  const pieces = (
    fixed: number,
    makers: readonly (() => string | null)[],
  ): readonly string[] | null => {
    const made: string[] = [];
    let length = fixed;
    for (const make of makers) {
      if (length > 60) return null;
      const piece = make();
      if (piece === null) return null;
      length += piece.length;
      made.push(piece);
    }
    return length > 60 ? null : made;
  };
  let text: string | null = null;
  switch (expression.kind) {
    case "numberLiteral":
      text = expression.raw;
      break;
    case "identifier":
      text = expression.name;
      break;
    case "durationLiteral":
      text = `${expression.amount.raw} ${expression.calendar ? "calendar " : ""}${expression.unit}`;
      break;
    case "stringLiteral": {
      const plain = plainText(expression);
      text = plain === null ? null : `"${plain}"`;
      break;
    }
    case "propertyAccessExpression": {
      const object = child(expression.object);
      text = object === null ? null : `${object}.${memberText(expression)}`;
      break;
    }
    case "parenthesizedExpression": {
      const inner = child(expression.expression);
      text = inner === null ? null : `(${inner})`;
      break;
    }
    case "indexExpression": {
      const parts = pieces(2, [() => child(expression.object), () => child(expression.index)]);
      text = parts === null ? null : `${parts[0]}[${parts[1]}]`;
      break;
    }
    case "unitExpression": {
      const operand = child(expression.operand);
      text =
        operand === null
          ? null
          : `${operand} ${expression.calendar ? "calendar " : ""}${expression.unit}`;
      break;
    }
    case "unaryExpression": {
      const operand = child(expression.operand);
      text =
        operand === null
          ? null
          : `${expression.operator === "not" ? "not " : expression.operator}${operand}`;
      break;
    }
    case "binaryExpression": {
      const parts = pieces(expression.operator.length + 2, [
        () => child(expression.left),
        () => child(expression.right),
      ]);
      text = parts === null ? null : `${parts[0]} ${expression.operator} ${parts[1]}`;
      break;
    }
    case "rangeExpression": {
      const parts = pieces(expression.inclusive ? 3 : 2, [
        () => child(expression.start),
        () => child(expression.end),
      ]);
      text = parts === null ? null : `${parts[0]}${expression.inclusive ? "..=" : ".."}${parts[1]}`;
      break;
    }
    case "callExpression": {
      if (expression.arguments.length > 6) return null;
      // (the parentheses, the separators between the arguments and each named argument's `name: `)
      const label = (argument: (typeof expression.arguments)[number]): string =>
        argument.kind === "positionalArgument" ? "" : `${argument.name.name}: `;
      let fixed = 2 + 2 * Math.max(0, expression.arguments.length - 1);
      for (const argument of expression.arguments) fixed += label(argument).length;
      const parts = pieces(fixed, [
        () => child(expression.callee),
        ...expression.arguments.map((argument) => () => child(argument.value)),
      ]);
      text =
        parts === null
          ? null
          : `${parts[0]}(${expression.arguments.map((argument, at) => label(argument) + parts[at + 1]).join(", ")})`;
      break;
    }
  }
  return text !== null && text.length <= 60 ? text : null;
}

/** How to turn a value into the kind a place needs, when a conversion is the likely intent. */
function conversionFix(
  target: StaticType,
  value: StaticType,
  expression: Expression | null,
  visits?: Visits,
): string | undefined {
  const kept = resolved(nonNullType(target));
  if (isScalar(kept, "integer") && isScalar(value, "number")) return `${ROUND_FIX}.`;
  if (isScalar(kept, "duration") && isNumeric(value)) return ` ${unitFix(expression, "s", visits)}`;
  if (isScalar(kept, "angle") && isNumeric(value)) return ` ${unitFix(expression, "deg", visits)}`;
  // Date and time values are written as ISO text and converted.
  const conversion =
    kept.kind === "scalar" && isTemporalKind(kept.name) ? conversionTo(kept.name) : undefined;
  if (conversion !== undefined && isScalar(value, "string"))
    return ` Convert the text with ${conversion}(...).`;
  if (isScalar(kept, "string") && (isNumeric(value) || isScalar(value, "boolean"))) {
    const label =
      expression === null ? null : (expressionLabel(expression) ?? literalText(expression));
    return ` To show it as text, write "\${${label ?? "value"}}".`;
  }
  return undefined;
}

function literalText(expression: Expression): string | null {
  const literal = unwrap(expression);
  if (literal.kind === "numberLiteral") return literal.raw;
  if (literal.kind === "booleanLiteral") return String(literal.value);
  return null;
}

/**
 * How a fix gives a place the type written as `type` where `declared` says: as in `declare it as 'let items: string[] =
 * ...'`, `declare the parameter as 'count: number = 1'`, or for a property, through its first value.
 */
function declareAs(declared: NonNullable<Declared>, type: string): string {
  switch (declared.kind) {
    case "parameter": {
      const { name, defaultValue } = declared.parameter;
      const start = defaultValue === null ? "" : ` = ${sourceText(defaultValue) ?? "..."}`;
      return `declare the parameter as '${name.name}: ${type}${start}'`;
    }
    case "property":
      return `give '${declared.label}' a first value of type ${type}, such as a variable declared with that type`;
    default:
      return `declare it as '${declared.kind} ${declared.name}: ${type} = ...'`;
  }
}

/** Like {@link typeFix}, for an argument or default of a parameter: a declaration in the function's parameter list. */
export function parameterFix(
  parameter: FunctionParameter,
  target: StaticType,
  value: StaticType,
  expression: Expression | null,
  visits?: Visits,
): string {
  const declared: Declared = { kind: "parameter", parameter };
  const kept = resolved(nonNullType(target));
  if (isScalar(kept, "integer") && isScalar(value, "number"))
    return `${ROUND_FIX}, or ${declareAs(declared, "number")}.`;
  const conversion = conversionFix(target, value, expression, visits);
  if (conversion !== undefined) return conversion;
  const both = union([target, value]);
  if (!isAnnotatable(both)) return " Use a value of the parameter's type.";
  return ` To allow both, ${declareAs(declared, typeName(both))}.`;
}

function sourceText(expression: Expression): string | null {
  const literal = unwrap(expression);
  if (literal.kind === "numberLiteral") return literal.raw;
  if (literal.kind === "booleanLiteral") return String(literal.value);
  return null;
}

/** Whether {@link declareAs} writes a parameter's declaration with no `...`: it has no default, or a number or a boolean. */
export function declaredWhole(parameter: FunctionParameter): boolean {
  return parameter.defaultValue === null || sourceText(parameter.defaultValue) !== null;
}

/** How a function with a declared result may also return null. */
function optionalResultFix(declared: StaticType): string {
  return isAnnotatable(declared)
    ? ` To allow null, declare the result as '${typeName(declared)}?'.`
    : "";
}

/** How an error at a function's transfer names its place, and the verb it stores by (V30 §§11, 17). */
export interface TransferPlace {
  readonly subject: string;
  readonly verb: string;
}

export function argumentPlace(fn: string, parameter: string, type: StaticType): TransferPlace {
  return { subject: `'${fn}' takes '${parameter}' as ${describeValue(type)}`, verb: "take" };
}

export function defaultPlace(parameter: string, type: StaticType): TransferPlace {
  return {
    subject: `Parameter '${parameter}' is declared as ${typeName(type)}`,
    verb: "default to",
  };
}

export function resultPlace(fn: string, type: StaticType): TransferPlace {
  return { subject: `'${fn}' returns ${typeName(type)}`, verb: "return" };
}

/** A returned value's fix: a conversion, or for null an optional result. */
export function returnFix(declared: StaticType, rejected: StaticType): string {
  return resolved(rejected).kind === "null"
    ? optionalResultFix(declared)
    : (conversionFix(declared, rejected, null) ?? "");
}

export function bareReturnMessage(fn: string, declared: StaticType): string {
  return `'${fn}' returns ${typeName(declared)}, so it cannot return without a value.${optionalResultFix(declared)}`;
}

export function endMessage(fn: string, declared: StaticType): string {
  return `'${fn}' returns ${typeName(declared)}, but it can end without returning a value. Add a 'return' at the end.${optionalResultFix(declared)}`;
}
