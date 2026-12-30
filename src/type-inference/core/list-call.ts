import { unknownNamedArgumentMessage } from "../../argument-rules.js";
import type { CallExpression, Expression } from "../../ast.js";
import { expressionChildren, staticText } from "../../expression-children.js";
import {
  isListMethod,
  LIST_METHODS,
  listMethodNames,
  type ListMethod,
  receiverChangingMethodNames,
} from "../../list-methods.js";
import type { SourceSpan } from "../../source.js";
import {
  isListOnlyMethod,
  isTextMethod,
  methodArgumentCountMessage,
  takesArgumentCount,
} from "../../text-operations.js";

/** Why a call does not have the shape of its callee's contract, and where. */
export interface ShapeError {
  readonly code: "TSV020" | "TSV022" | "TSV043";
  readonly message: string;
  readonly span: SourceSpan;
}

/** A call of a method that only lists and sets have, as its contract alone reads it (V30 §16). */
export type ListCall =
  | { readonly problem: ShapeError }
  | {
      readonly problem: null;
      /** The property of the list's objects that its `by:` names. */
      readonly by: WrittenProperty | null;
    };

/** A property's name, written in a call as text. */
export interface WrittenProperty {
  readonly name: string;
  readonly span: SourceSpan;
}

/**
 * `call` read by the contract of a method that only lists and sets have, whatever its receiver; `null` for another
 * call. Its problem is the first name the method does not take, else its number of positional arguments, else a
 * property's name that is not written there, whose misspelling the analysis could not tell.
 */
export function listCall(call: CallExpression): ListCall | null {
  if (call.callee.kind !== "propertyAccessExpression") return null;
  const name = call.callee.property.name;
  if (!isListOnlyMethod(name)) return null;
  const method: ListMethod = LIST_METHODS[name];
  let positional = 0;
  let by: WrittenProperty | null = null;
  let unwritten: ShapeError | null = null;
  for (const argument of call.arguments) {
    if (argument.kind === "positionalArgument") {
      positional += 1;
      continue;
    }
    const { name: given, value } = argument;
    const option = method.options?.find((each) => each.name === given.name);
    if (option === undefined) {
      const message = unknownNamedArgumentMessage(
        name,
        given.name,
        listMethodNames(method),
        method.parameters.length > 0,
      );
      return { problem: { code: "TSV022", message, span: given.span } };
    }
    if (option.kind !== "property") continue;
    const property = staticText(value);
    if (property !== undefined) by = { name: property, span: value.span };
    else
      unwritten = {
        code: "TSV043",
        message: `${name}(...) needs the name of a property as its ${given.name}:, written in the call as text, as in '${given.name}: "level"'.`,
        span: value.span,
      };
  }
  if (!takesArgumentCount(method, positional)) {
    const message = methodArgumentCountMessage(method, positional);
    return { problem: { code: "TSV020", message, span: call.span } };
  }
  if (unwritten !== null) return { problem: unwritten };
  return { problem: null, by };
}

/** The expressions that only read or calculate, their parts aside; a call only as `readsOnly` says. */
const READS: ReadonlySet<Expression["kind"]> = new Set([
  "identifier",
  "booleanLiteral",
  "nullLiteral",
  "numberLiteral",
  "durationLiteral",
  "unitExpression",
  "angleExpression",
  "stringLiteral",
  "regexLiteral",
  "listLiteral",
  "objectLiteral",
  "setLiteral",
  "dictLiteral",
  "parenthesizedExpression",
  "propertyAccessExpression",
  "indexExpression",
  "unaryExpression",
  "binaryExpression",
  "rangeExpression",
  "typeTestExpression",
]);

const CHANGING = new Set(receiverChangingMethodNames());

/**
 * Whether `call` is of a built-in method that only reads. No other call is taken for one: a function of the script may
 * change any list, a handle's method may start its code, and some built-in functions wait, while its blocks may run.
 */
function readsOnly({ callee }: CallExpression): boolean {
  if (callee.kind !== "propertyAccessExpression") return false;
  const { name } = callee.property;
  return (isTextMethod(name) || isListMethod(name)) && !CHANGING.has(name);
}

/**
 * Whether the arguments of `call` surely leave its receiver as it was when they started, as they only read. The method
 * works on what the receiver holds after them (V30 §5).
 */
export function argumentsOnlyRead(call: CallExpression): boolean {
  const pending = call.arguments.map((argument) => argument.value);
  for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
    if (next.kind === "callExpression" ? !readsOnly(next) : !READS.has(next.kind)) return false;
    for (const child of expressionChildren(next)) pending.push(child);
  }
  return true;
}
