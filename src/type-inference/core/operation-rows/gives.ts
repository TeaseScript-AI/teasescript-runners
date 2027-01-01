import type { ContractFamily, PlaceId } from "../../graph.js";
import type { HandleKind } from "../../../handle-members.js";
import { LIST_FUNCTION_CONTRACTS, isListFunction } from "../../../list-function-rules.js";
import {
  isNumericFunction,
  NUMERIC_CONTRACTS,
  type NumericFunction,
} from "../../../numeric-functions.js";
import {
  isRandomFunction,
  RANDOM_CONTRACTS,
  type RandomFunction,
} from "../../../random-functions.js";
import { PERSON_FIELDS, SPEAKER_NAME_LISTS } from "../../../speaker-terms.js";
import { TAG_QUERY_MATCHES, type TagQueryName } from "../../../tag-query.js";
import { CLOCK_CONTRACTS, isClockFunction } from "../../../temporal-builtins.js";
import type { ValueKind } from "../../../values/value-kinds.js";
import {
  builtinResult,
  conversionCategory,
  interactionCategory,
  type ConversionCategory,
} from "../method-categories.js";
import type { Operator } from "../operator-table.js";
import type { ValueConstraint } from "../program.js";

/*
 * What each built-in operation gives: one row per operation, which both dispatches (`contractOfOp`, `Values.#operation`),
 * the carriers (`operandsOf`), the element levels (`rowLevel`) and the moment table (`moments/expressions.ts`) read. A
 * new family, a new kind of row, or a new word for a result in the language's own contracts fails to compile here or in
 * a reader until it is answered; what has no answer says so (`open`).
 */

/** An operation of the graph: a built-in with its contract, never a script's function. */
export type OperationConstraint = Extract<ValueConstraint, { readonly kind: "operation" }>;

/** A method's call, with its receiver. */
export type MethodConstraint = OperationConstraint & { readonly receiver: PlaceId };

export type Gives =
  /** A value made anew, of the first kind, or of another where the call may give that (`null`); nothing stands below it. */
  | { readonly kind: "value"; readonly kinds: readonly ValueKind[] }
  /** A handle; below it, its own properties (`HANDLE_MEMBERS`). */
  | { readonly kind: "handle"; readonly handle: HandleKind }
  /** A new list of values made anew, which holds at least one or may hold none. */
  | { readonly kind: "list"; readonly element: ValueKind; readonly mayBeEmpty: boolean }
  /** What a function the host gives returns: outside data, at its root and below it. */
  | { readonly kind: "outside" }
  /**
   * No answer: a name that is no person field of the profile; a tag query's pick that the transfer takes; a call in a
   * shape its contract lacks, which the screen refuses.
   */
  | { readonly kind: "open" }
  /** By the operator's rows; a list's `+` joins its operands' elements. */
  | { readonly kind: "operator"; readonly operator: Operator }
  /** By the call's rows, as an operator (`kindedCallOf`). */
  | { readonly kind: "rows" }
  /** A weighted pick, a line or a line's value (`weightedOrLineOf`). */
  | { readonly kind: "weighted or line" }
  | { readonly kind: "conversion"; readonly to: Extract<ConversionCategory, { kind: "converts" }> }
  /** `fromJson`: outside data, typed by the place it lands in or its default. */
  | { readonly kind: "parse" }
  /** A built-in with one result, or the `default:` it has. */
  | { readonly kind: "builtin"; readonly result: ValueKind }
  /** `askForm`. */
  | { readonly kind: "form" }
  /** `askChoice`: one of its options' values. */
  | { readonly kind: "options" }
  /** `askChoices`: a new list of its options' values. */
  | { readonly kind: "choices" }
  /** A method: by its receiver's kind (`methodCategory`, `declaredMethod`). */
  | { readonly kind: "method"; readonly call: MethodConstraint };

const OPEN: Gives = { kind: "open" };
const ROWS: Gives = { kind: "rows" };
const WEIGHTED_OR_LINE: Gives = { kind: "weighted or line" };
const value = (...kinds: readonly ValueKind[]): Gives => ({ kind: "value", kinds });
const BOOLEAN = value("boolean");
const TEXT_OR_NULL = value("string", "null");

/** Whether a call has the arguments of its contract: these positional ones, and no named one but `names`. */
function takes(c: OperationConstraint, positional: number, names: readonly string[] = []): boolean {
  const named = c.named.map((argument) => argument.name);
  return (
    c.arguments.length === positional &&
    new Set(named).size === named.length &&
    named.every((name) => names.includes(name))
  );
}

function numericGives(c: OperationConstraint): Gives {
  const { name } = c.contract;
  if (!isNumericFunction(name)) return OPEN;
  const { parameters, named, result }: NumericFunction = NUMERIC_CONTRACTS[name];
  if (result === "widest") return ROWS;
  if (!takes(c, parameters.length, named)) return OPEN;
  return value(result === "decimals" ? (c.named.length === 0 ? "integer" : "number") : result);
}

function randomGives(c: OperationConstraint): Gives {
  const { name } = c.contract;
  if (!isRandomFunction(name)) return OPEN;
  const contract: RandomFunction = RANDOM_CONTRACTS[name];
  switch (contract.takes) {
    case "choices":
      return WEIGHTED_OR_LINE;
    case "range":
      return takes(c, contract.parameters.length) ? value(contract.result) : OPEN;
    case "numbers":
      return takes(c, contract.parameters.length, contract.named) ? value(contract.result) : OPEN;
    default:
      return contract satisfies never;
  }
}

function listFunctionGives(name: string): Gives {
  if (!isListFunction(name)) return OPEN;
  const contract = LIST_FUNCTION_CONTRACTS[name];
  switch (contract.takes) {
    case "values":
      return ROWS;
    case "points":
    case "line":
      return WEIGHTED_OR_LINE;
    default:
      return contract satisfies never;
  }
}

/** By a tag query's catalog and what it selects (V30 §41). */
const TAG_QUERIES: Readonly<Record<TagQueryName, Gives>> = {
  "images.list": { kind: "list", element: TAG_QUERY_MATCHES.images, mayBeEmpty: true },
  "scripts.list": { kind: "list", element: TAG_QUERY_MATCHES.scripts, mayBeEmpty: true },
  "images.random": value(TAG_QUERY_MATCHES.images),
  // (the file a `goto tagged` or `call tagged` picks, which the transfer takes and the runtime answers)
  "scripts.random": OPEN,
};
const TAG_QUERY_ROWS: ReadonlyMap<string, Gives> = new Map(Object.entries(TAG_QUERIES));

/** What is shown beside the script, and `takePhoto` (V30 §33), by the collector's names; another name has no answer. */
const SHOWN: ReadonlyMap<string, Gives> = new Map([
  ["showButton", value("duration")],
  ["showPopup", value("duration")],
  ["showPermanentButton", { kind: "handle", handle: "permanentButton" }],
  ["showCamera", { kind: "handle", handle: "camera" }],
  ["takePhoto", TEXT_OR_NULL],
]);

function interactionGives(c: OperationConstraint): Gives {
  const interaction = interactionCategory(c.contract.name);
  if (interaction === undefined) return OPEN;
  switch (interaction.kind) {
    case "asks":
      return value(interaction.result);
    case "image":
      return c.evidence?.kind === "image" && !c.evidence.skippable ? value("string") : TEXT_OR_NULL;
    case "import":
      return TEXT_OR_NULL;
    case "form":
    case "options":
    case "choices":
      return interaction;
    default:
      return interaction satisfies never;
  }
}

/** The operator of an operation that the runtime's table has rows for, by the collector's names; `null` for another. */
export function operatorOf(constraint: ValueConstraint): Operator | null {
  if (constraint.kind !== "operation") return null;
  const { family, name } = constraint.contract;
  if (family === "unary") return name === "-" ? "neg" : name === "+" ? "pos" : null;
  if (family !== "operator" && family !== "comparison") return null;
  return OPERATORS.get(name) ?? null;
}

const OPERATORS: ReadonlyMap<string, Operator> = new Map(
  (["+", "-", "*", "/", "%", "<", "<=", ">", ">="] as const).map((name) => [name, name]),
);

function hasReceiver(c: OperationConstraint): c is MethodConstraint {
  return c.receiver !== null;
}

/** The row of an operation. */
export function givesOf(c: OperationConstraint): Gives {
  const { name } = c.contract;
  const family: ContractFamily = c.contract.family;
  switch (family) {
    case "method":
      return hasReceiver(c) ? { kind: "method", call: c } : OPEN;
    case "operator":
    case "unary": {
      const operator = operatorOf(c);
      return operator === null ? OPEN : { kind: "operator", operator };
    }
    case "comparison": {
      // (equality has no rows: it takes any two values)
      const operator = operatorOf(c);
      return operator === null ? BOOLEAN : { kind: "operator", operator };
    }
    case "logic":
    case "typeTest":
      return BOOLEAN;
    case "interpolation":
      return value("string");
    case "unit":
      return value(name.startsWith("calendar ") ? "calendarDuration" : "duration");
    case "angle":
      return value("angle");
    case "range":
      return value("range");
    case "say":
      return { kind: "handle", handle: "messageHandle" };
    case "timer":
    case "media":
      return { kind: "handle", handle: family };
    case "showButton":
    case "popup":
    case "camera":
    case "capture":
      return SHOWN.get(name) ?? OPEN;
    case "conversion": {
      const conversion = conversionCategory(name);
      if (conversion === undefined) return OPEN;
      return conversion.kind === "parses"
        ? { kind: "parse" }
        : { kind: "conversion", to: conversion };
    }
    case "random":
      return randomGives(c);
    case "numeric":
      return numericGives(c);
    case "listFunction":
      return listFunctionGives(name);
    case "clock":
      return isClockFunction(name) ? value(CLOCK_CONTRACTS[name].result) : OPEN;
    case "interaction":
      return interactionGives(c);
    case "tagQuery":
      return TAG_QUERY_ROWS.get(name) ?? OPEN;
    case "builtin": {
      const result = builtinResult(name);
      return result === undefined ? { kind: "outside" } : { kind: "builtin", result };
    }
    case "speakerField":
      // (V30 §37; the session's start refuses a profile whose name list holds no text)
      if (!PERSON_FIELDS.has(name)) return OPEN;
      return SPEAKER_NAME_LISTS.has(name)
        ? { kind: "list", element: "string", mayBeEmpty: false }
        : value("string");
    default:
      return family satisfies never;
  }
}
