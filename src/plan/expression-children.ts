import { lazyDefaultOperation, type LazyDefaultOperation } from "../lazy-defaults.js";
import type {
  ExpressionPlan,
  IdentifierExpressionPlan,
  IndexExpressionPlan,
  PreparedReferenceExpressionPlan,
  PropertyExpressionPlan,
  StorageLoadExpressionPlan,
} from "./model.js";

export function expressionPlanChildren(expression: ExpressionPlan): readonly ExpressionPlan[] {
  switch (expression.kind) {
    case "literal":
    case "regex":
    case "duration":
    case "calendarDuration":
    case "identifier":
    case "debugMode":
    case "lastVersion":
    case "playerProfileField":
    case "temporary":
    case "preparedReference":
      return [];
    case "list":
    case "set":
      return expression.elements;
    case "object":
      return expression.properties.map((p) => p.value);
    case "dict":
      return expression.entries.flatMap((entry) => [entry.key, entry.value]);
    case "group":
      return [expression.expression];
    case "template":
      return expression.parts.flatMap((p) => (p.kind === "expression" ? [p.expression] : []));
    case "property":
      return [expression.object];
    case "index":
      return [expression.object, expression.index];
    case "call":
      return [expression.callee, ...expression.arguments.map((a) => a.value)];
    case "unary":
    case "unit":
    case "angleUnit":
      return [expression.operand];
    case "typeTest":
    case "testedPath":
      return [expression.value];
    case "binary":
      return [expression.left, expression.right];
    case "range":
      return [expression.start, expression.end];
    case "storageLoad":
      return expression.default === null ? [expression.key] : [expression.key, expression.default];
    case "tagQuery":
      return expression.operands;
  }
}

/** A step of a path: it selects a part of its `object`'s own value, so that a change made below it changes that value. */
export type PathStepPlan = PropertyExpressionPlan | IndexExpressionPlan;

/** `expression` where it is a step of a path, or `null` where a path starts at it. */
export function pathStep(expression: ExpressionPlan): PathStepPlan | null {
  switch (expression.kind) {
    case "property":
    case "index":
      return expression;
    case "literal":
    case "regex":
    case "duration":
    case "calendarDuration":
    case "identifier":
    case "debugMode":
    case "lastVersion":
    case "playerProfileField":
    case "temporary":
    case "preparedReference":
    case "list":
    case "set":
    case "object":
    case "dict":
    case "group":
    case "template":
    case "call":
    case "unary":
    case "unit":
    case "angleUnit":
    case "typeTest":
    case "testedPath":
    case "binary":
    case "range":
    case "storageLoad":
    case "tagQuery":
      return null;
  }
  expression satisfies never;
  return null;
}

/**
 * `root`, the start of a path, where it names a value held elsewhere, which a change through the path must reach: a
 * variable or a prepared reference. `null` for a root that gives a value of its own, which is evaluated.
 */
export function heldRoot(
  root: ExpressionPlan,
): IdentifierExpressionPlan | PreparedReferenceExpressionPlan | null {
  switch (root.kind) {
    case "identifier":
    case "preparedReference":
      return root;
    case "literal":
    case "regex":
    case "duration":
    case "calendarDuration":
    case "debugMode":
    case "lastVersion":
    case "playerProfileField":
    case "temporary":
    case "list":
    case "set":
    case "object":
    case "dict":
    case "group":
    case "template":
    case "property":
    case "index":
    case "call":
    case "unary":
    case "unit":
    case "angleUnit":
    case "typeTest":
    case "testedPath":
    case "binary":
    case "range":
    case "storageLoad":
    case "tagQuery":
      return null;
  }
  root satisfies never;
  return null;
}

/** `expression` where it reads a prepared reference, or `null`: a `heldRoot` that is no variable. */
export function preparedReference(
  expression: ExpressionPlan,
): PreparedReferenceExpressionPlan | null {
  const held = heldRoot(expression);
  return held === null || held.kind === "identifier" ? null : held;
}

/** The temporary that `expression` reads itself, apart from its children, or `null`. */
export function temporaryRead(expression: ExpressionPlan): number | null {
  switch (expression.kind) {
    case "temporary":
    case "preparedReference":
      return expression.temporaryId;
    case "literal":
    case "regex":
    case "duration":
    case "calendarDuration":
    case "identifier":
    case "debugMode":
    case "lastVersion":
    case "playerProfileField":
    case "list":
    case "set":
    case "object":
    case "dict":
    case "group":
    case "template":
    case "property":
    case "index":
    case "call":
    case "unary":
    case "unit":
    case "angleUnit":
    case "typeTest":
    case "testedPath":
    case "binary":
    case "range":
    case "storageLoad":
    case "tagQuery":
      return null;
  }
  expression satisfies never;
  return null;
}

/** What a call calls: a function by its name, or a method by its name on a receiver; both `null` for anything else. */
interface CallTarget {
  readonly fn: IdentifierExpressionPlan | null;
  readonly method: PropertyExpressionPlan | null;
}

const NO_CALL_TARGET: CallTarget = { fn: null, method: null };

export function callTarget(callee: ExpressionPlan): CallTarget {
  switch (callee.kind) {
    case "identifier":
      return { fn: callee, method: null };
    case "property":
      return { fn: null, method: callee };
    case "literal":
    case "regex":
    case "duration":
    case "calendarDuration":
    case "debugMode":
    case "lastVersion":
    case "playerProfileField":
    case "temporary":
    case "preparedReference":
    case "list":
    case "set":
    case "object":
    case "dict":
    case "group":
    case "template":
    case "index":
    case "call":
    case "unary":
    case "unit":
    case "angleUnit":
    case "typeTest":
    case "testedPath":
    case "binary":
    case "range":
    case "storageLoad":
    case "tagQuery":
      return NO_CALL_TARGET;
  }
  callee satisfies never;
  return NO_CALL_TARGET;
}

/**
 * The children that the runtime evaluates only on some ways: the right side of `and`, `or`, and `otherwise`, which
 * runs only when the left side does not decide the result (V30 §18), the default of a `load`, which runs only when
 * the key has no value, and the `default:` of a call, which runs only when the call needs it.
 */
export function conditionalExpressionPlanChildren(
  expression: ExpressionPlan,
): readonly ExpressionPlan[] {
  switch (expression.kind) {
    case "binary":
      return expression.operator === "and" ||
        expression.operator === "or" ||
        expression.operator === "otherwise"
        ? [expression.right]
        : [];
    case "storageLoad":
      return expression.default === null ? [] : [expression.default];
    case "call": {
      const index = lazyDefaultArgumentIndex(expression);
      return index === -1 ? [] : [expression.arguments[index]!.value];
    }
    case "literal":
    case "regex":
    case "duration":
    case "calendarDuration":
    case "identifier":
    case "debugMode":
    case "lastVersion":
    case "playerProfileField":
    case "temporary":
    case "preparedReference":
    case "list":
    case "set":
    case "object":
    case "dict":
    case "group":
    case "template":
    case "property":
    case "index":
    case "unary":
    case "unit":
    case "angleUnit":
    case "typeTest":
    case "testedPath":
    case "range":
    case "tagQuery":
      return [];
  }
  expression satisfies never;
  return [];
}

/** The plan of a call, as far as the rule of a `default:` that runs only when it is used reads it. */
interface CallShape {
  readonly callee: { readonly kind?: unknown; readonly name?: unknown };
  readonly arguments: readonly { readonly kind?: unknown; readonly name?: unknown }[];
}

/** The operation of a call whose `default:` runs only when the call needs it, or `null` (see `LazyDefaultOperation`). */
export function lazyDefaultCallOperation(call: CallShape): LazyDefaultOperation | null {
  const { name } = call.callee;
  if (typeof name !== "string") return null;
  // EVIDENCE: `callTarget` reads only the kind of a callee not validated yet, and a kind no plan has calls nothing.
  const { fn, method } = callTarget(call.callee as ExpressionPlan);
  return fn === null && method === null ? null : lazyDefaultOperation(name, method !== null);
}

/**
 * The position of a call's `default:` among its arguments when it runs only when the call needs it, after the other
 * arguments and the call's own work, or -1 when every argument runs before the call. It reads only kinds and names, so
 * plan validation may ask it about a call it has not validated yet.
 */
export function lazyDefaultArgumentIndex(call: CallShape): number {
  if (lazyDefaultCallOperation(call) === null) return -1;
  return call.arguments.findIndex(
    (argument) => argument.kind === "named" && argument.name === "default",
  );
}

/** `expression` where it is a load, or `null`. Every kind has its case, so a second kind of load must decide here. */
export function storedLoad(expression: ExpressionPlan): StorageLoadExpressionPlan | null {
  switch (expression.kind) {
    case "storageLoad":
      return expression;
    case "literal":
    case "regex":
    case "duration":
    case "calendarDuration":
    case "identifier":
    case "debugMode":
    case "lastVersion":
    case "playerProfileField":
    case "temporary":
    case "preparedReference":
    case "list":
    case "set":
    case "object":
    case "dict":
    case "group":
    case "template":
    case "property":
    case "index":
    case "call":
    case "unary":
    case "unit":
    case "angleUnit":
    case "typeTest":
    case "testedPath":
    case "binary":
    case "range":
    case "tagQuery":
      return null;
  }
  expression satisfies never;
  return null;
}

/**
 * The prepared reference that `expression` calls a method on, or `null`. Every kind has its case, so a second kind of
 * call must decide here.
 */
export function methodReceiver(expression: ExpressionPlan): PreparedReferenceExpressionPlan | null {
  switch (expression.kind) {
    case "call": {
      const { method } = callTarget(expression.callee);
      return method === null ? null : preparedReference(method.object);
    }
    case "literal":
    case "regex":
    case "duration":
    case "calendarDuration":
    case "identifier":
    case "debugMode":
    case "lastVersion":
    case "playerProfileField":
    case "temporary":
    case "preparedReference":
    case "list":
    case "set":
    case "object":
    case "dict":
    case "group":
    case "template":
    case "property":
    case "index":
    case "unary":
    case "unit":
    case "angleUnit":
    case "typeTest":
    case "testedPath":
    case "binary":
    case "range":
    case "storageLoad":
    case "tagQuery":
      return null;
  }
  expression satisfies never;
  return null;
}
