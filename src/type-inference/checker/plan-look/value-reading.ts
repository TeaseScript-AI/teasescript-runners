import {
  CORE_RUNTIME_BUILTINS,
  PLATFORM_STANDARD_LIBRARY_PRELUDE,
} from "../../../language-facts.js";
import { listMethod } from "../../../list-methods.js";
import { callTarget, expressionPlanChildren } from "../../../plan/expression-children.js";
import type {
  CallExpressionPlan,
  ExpressionPlan,
  PlanSourceLocation,
  TypeCheckPlan,
} from "../../../plan/model.js";
import { type At, type Found, spanKey, wordsOf } from "./places.js";
import { type AskOperand, isStop, type PlanFacts } from "./plan-facts.js";

/** Ends the look with a message about the line of `span`. */
export type Fail = (span: PlanSourceLocation, what: string) => never;

interface Ask {
  readonly kind: "cell" | "shown";
  readonly span: PlanSourceLocation;
  readonly at: At;
}

/**
 * What the expressions of one body take and give away: each value that goes into a collection or leaves the script, by
 * its place in the source. The check of a value can stand at an earlier instruction, which works it out.
 */
export class ValueReading {
  readonly #facts: PlanFacts;
  readonly #fail: Fail;
  readonly #checks = new Map<
    string,
    { readonly span: PlanSourceLocation; readonly check: TypeCheckPlan; readonly at: At }
  >();
  readonly #asks = new Map<string, Ask>();
  readonly #adds: Found[] = [];

  public constructor(facts: PlanFacts, fail: Fail) {
    this.#facts = facts;
    this.#fail = fail;
  }

  /** `operand`: what a question does with it, where the lowering made the list or the object itself. */
  public read(top: ExpressionPlan, at: At, operand: AskOperand | null = null): void {
    if (operand !== null) this.#asksOf(top, operand, at);
    const work = [{ expression: top, outside: at }];
    for (const { expression, outside } of work) {
      const own = isStop(expression) ? { ...outside, isInStop: true } : outside;
      const { cellCheck, span } = expression;
      if (cellCheck !== undefined) this.#checkAt(span, cellCheck, at);
      if (expression !== top || operand === null || operand === "prefill")
        this.#asksIn(expression, own);
      for (const child of expressionPlanChildren(expression))
        work.push({ expression: child, outside: own });
    }
  }

  /** The value goes into a collection, or into a field. */
  public takes(expression: ExpressionPlan, at: At): void {
    this.#ask("cell", expression, at);
  }

  /** The whole value leaves the script: a list in it is looked at there. */
  public leaves(expression: ExpressionPlan, at: At): void {
    const value = this.#source(expression);
    if (!holdsNoOthers(value)) this.#ask("shown", value, at);
  }

  public found(): readonly Found[] {
    const ofAsks = [...this.#asks].map(([key, { kind, span, at }]): Found => ({
      kind,
      span,
      name: null,
      check: this.#checks.get(key)?.check ?? null,
      written: null,
      at,
    }));
    const ofChecks = [...this.#checks]
      .filter(([key]) => !this.#asks.has(key))
      .map(([, { span, check, at }]): Found => ({
        kind: "cell",
        span,
        name: null,
        check,
        written: null,
        at,
      }));
    return [...ofAsks, ...ofChecks, ...this.#adds];
  }

  #checkAt(span: PlanSourceLocation, check: TypeCheckPlan, at: At): void {
    const before = this.#checks.get(spanKey(span))?.check;
    if (before !== undefined && wordsOf(before) !== wordsOf(check))
      this.#fail(span, "the plan checks one value in two ways");
    this.#checks.set(spanKey(span), { span, check, at });
  }

  #ask(kind: Ask["kind"], expression: ExpressionPlan, at: At): void {
    const { span } = this.#source(expression);
    const key = spanKey(span);
    if (this.#asks.has(key)) this.#fail(span, "the plan takes one value twice");
    this.#asks.set(key, { kind, span, at });
  }

  /** The expression of the source that gives a value, through the temporaries that it alone fills. */
  #source(expression: ExpressionPlan): ExpressionPlan {
    let value = expression;
    for (;;) {
      const next =
        value.kind === "temporary" || value.kind === "preparedReference"
          ? this.#facts.filledWith(value.temporaryId)
          : value.kind === "group"
            ? value.expression
            : null;
      if (next === null) return value;
      value = next;
    }
  }

  #asksOf(top: ExpressionPlan, operand: AskOperand, at: At): void {
    if (operand === "prefill") this.leaves(top, at);
    else if (operand === "options" && top.kind === "list")
      for (const option of top.elements) this.leaves(option, at);
    else if (operand === "request" && top.kind === "object") {
      // (a question's own words take no list: the play stops there with a message)
      for (const { name, value } of top.properties) if (name !== "message") this.leaves(value, at);
    } else
      this.#fail(top.span, `a question takes its ${operand} in a way that the look does not know`);
  }

  #asksIn(expression: ExpressionPlan, at: At): void {
    const { span } = expression;
    switch (expression.kind) {
      case "list":
      case "set":
        for (const element of expression.elements) this.takes(element, at);
        return;
      case "dict":
        for (const { value } of expression.entries) this.takes(value, at);
        return;
      case "object":
        for (const { value } of expression.properties) this.takes(value, at);
        return;
      case "template":
        for (const part of expression.parts)
          if (part.kind === "expression") this.leaves(part.expression, at);
        return;
      case "call":
        this.#call(expression, at);
        return;
      case "binary":
        this.refuse(span, { fallbackCheck: expression.fallbackCheck });
        return;
      case "storageLoad":
        this.refuse(span, { type: expression.type ?? undefined, repair: expression.repair });
        return;
      case "literal":
      case "regex":
      case "duration":
      case "calendarDuration":
      case "fixed":
      case "identifier":
      case "debugMode":
      case "playerProfileField":
      case "temporary":
      case "preparedReference":
      case "group":
      case "property":
      case "index":
      case "unary":
      case "unit":
      case "angleUnit":
      case "typeTest":
      case "testedPath":
      case "range":
      case "tagQuery":
        return;
    }
    expression satisfies never;
    this.#fail(span, `the plan has '${kindOf(expression)}', which the look does not know`);
  }

  #call(call: CallExpressionPlan, at: At): void {
    const { span, typeCheck, indexCheck, fallbackCheck, constantWrite, expected } = call;
    this.refuse(span, { indexCheck, fallbackCheck, constantWrite, expected });
    const { fn, method } = callTarget(call.callee);
    const contract = method === null ? undefined : listMethod(method.name);
    const isAdd = contract?.changes === "adds" && contract.decides !== "elements";
    if (isAdd)
      this.#adds.push({
        kind: "add",
        span,
        name: null,
        check: typeCheck ?? null,
        written: null,
        at,
      });
    else this.refuse(span, { typeCheck });
    if (contract?.changes === "adds" && !isAdd)
      for (const { value } of call.arguments) this.takes(value, at);
    if (method?.name === "join") this.leaves(method.object, at);
    if (fn !== null && (fn.name === "toJson" || !BUILT_INS.has(fn.name)))
      for (const { value } of call.arguments) this.leaves(value, at);
  }

  /** Ends the look where the plan has a check that no list of a body can give. */
  public refuse(span: PlanSourceLocation, checks: Readonly<Record<string, unknown>>): void {
    for (const [name, check] of Object.entries(checks))
      if (check !== undefined)
        this.#fail(span, `the plan has a '${name}', which the look does not know`);
  }
}

const BUILT_INS: ReadonlySet<string> = new Set([
  ...CORE_RUNTIME_BUILTINS,
  ...PLATFORM_STANDARD_LIBRARY_PRELUDE,
]);

/** A kind that no type names, which a plan from outside the model can still hold at run time. */
export const kindOf = ({ kind }: { readonly kind: string }): string => kind;

/**
 * Whether the form alone shows that no list leaves, or that it is written out there, where each of its items has its
 * own check.
 */
function holdsNoOthers(expression: ExpressionPlan): boolean {
  switch (expression.kind) {
    case "literal":
    case "regex":
    case "duration":
    case "calendarDuration":
    case "debugMode":
    case "playerProfileField":
    case "list":
    case "set":
    case "object":
    case "dict":
    case "template":
    case "unary":
    case "unit":
    case "angleUnit":
    case "typeTest":
    case "range":
    // (the engine makes its list of paths)
    case "tagQuery":
      return true;
    case "binary":
      return expression.operator !== "+" && expression.operator !== "otherwise";
    case "identifier":
    case "fixed":
    case "temporary":
    case "preparedReference":
    case "group":
    case "property":
    case "index":
    case "call":
    case "testedPath":
    case "storageLoad":
      return false;
  }
  expression satisfies never;
  return false;
}
