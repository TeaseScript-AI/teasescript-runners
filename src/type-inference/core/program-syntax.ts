import type {
  BinaryExpression,
  CallExpression,
  Expression,
  InteractionExpression,
  Program,
  SwitchStatement,
  TypeTestExpression,
} from "../../ast.js";
import {
  expressionParts,
  testedPathSteps,
  testsBothSides,
  unwrap,
} from "../../expression-children.js";
import { listDraw } from "../../list-methods.js";
import {
  changesAnything,
  type EffectFacts,
  functionEffects,
  methodEffects,
} from "../../plan/effect-facts.js";
import type { SourceSpan } from "../../source.js";
import { NESTING_LIMIT } from "./budget.js";
import { namesSelectionField } from "./named-forms.js";
import { retainedModule } from "./retained/retained.js";

/**
 * A call as V30 §5 reads it (#3706, r4-519): parentheses group without making a value, so a method's callee in
 * parentheses is that method, `(x.m)(a)` read as `x.m(a)`; any other call is itself. The screen, the call shapes, the
 * analysis's view and the messages read a call through it, so the analysis meets a grouped method's call as its
 * ungrouped twin.
 */
export function ungroupedCall(call: CallExpression): CallExpression {
  if (call.callee.kind !== "parenthesizedExpression") return call;
  const callee = unwrap(call.callee);
  return callee.kind === "propertyAccessExpression" ? { ...call, callee } : call;
}

/**
 * Whether evaluating `node` itself may change or draw anything (with `changes`, a draw aside), as `effect-facts.ts`
 * decides it for the runtime: a call by its function or method, a read of a list's `random`, a text with values in it,
 * a tag query; an ask, a say or another command; anything else, a read, is pure.
 */
export function acts(node: Expression, changes = false): boolean {
  const effects = (facts: EffectFacts): boolean =>
    changesAnything(facts) || (facts.draws && !changes);
  switch (node.kind) {
    case "callExpression": {
      // (a grouped method's call as its ungrouped twin: V30 §5)
      const { callee } = ungroupedCall(node);
      return callee.kind === "identifier"
        ? effects(functionEffects(callee.name))
        : callee.kind === "propertyAccessExpression"
          ? effects(methodEffects(callee.property.name))
          : true;
    }
    case "propertyAccessExpression":
      return !changes && listDraw(node.property.name, "property") !== undefined;
    case "stringLiteral":
      return !changes && node.parts.some((part) => part.kind === "stringInterpolation");
    case "identifier":
    case "numberLiteral":
    case "booleanLiteral":
    case "nullLiteral":
    case "durationLiteral":
    case "regexLiteral":
    case "parenthesizedExpression":
    case "listLiteral":
    case "setLiteral":
    case "objectLiteral":
    case "dictLiteral":
    case "indexExpression":
    case "unaryExpression":
    case "unitExpression":
    case "angleExpression":
    case "binaryExpression":
    case "rangeExpression":
    case "typeTestExpression":
    case "loadExpression":
      return false;
    default:
      return true;
  }
}

/**
 * Whether a part of the method call `call` may change something before the method runs. A receiver that is a call
 * itself, as in `f().sort()`, does not count, but its own parts do: it has run once there is a receiver.
 */
export function partsChange(call: CallExpression): boolean {
  const { callee } = ungroupedCall(call);
  const receiver = callee.kind === "propertyAccessExpression" ? unwrap(callee.object) : null;
  const pending = [...expressionParts(call)];
  for (let part = pending.pop(); part !== undefined; part = pending.pop()) {
    if (part !== receiver && acts(part, true)) return true;
    for (const child of expressionParts(part)) pending.push(child);
  }
  return false;
}

/** A program's parsed nodes as the analysis measures them (`measureSyntax` in `program.ts`). */
export interface ProgramSyntax {
  /** Every node with a kind, so formatting and comments do not count. */
  readonly nodes: number;
  /** The deepest nesting of its blocks: a function's body, a block's, a branch's or a loop's body and an `else if`. */
  readonly nesting: number;
  /** The outermost blocks nested past the nesting limit, for which the analysis is refused (#2801). */
  readonly deep: readonly { readonly start: number; readonly end: number }[];
  /** Whether it holds a call `ungroupedCall` reads as another, which the analysis's view reads so (r4-519). */
  readonly grouped: boolean;
  /** Whether a written type holds a union `A | B`, which a read of a written root union needs (`screenReads`). */
  readonly union: boolean;
  /** Whether it holds a type test, `is T` in an expression or after `case`, wherever it stands (r4-577). */
  readonly typeTest: boolean;
  /** The steps on the tested paths (`testedPathSteps`) of `is`, `==`, `!=` and `switch`, by their spans. */
  readonly tested: readonly { readonly start: number; readonly end: number }[];
  /** The asks that name a selection field (`namesSelectionField`), by their spans. */
  readonly named: readonly { readonly start: number; readonly end: number }[];
}

const MEASURED = retainedModule<Program, ProgramSyntax>("program-syntax.MEASURED", "weakMap");

/** The expressions whose paths `node` tests (V30 §13), so that the Tease goes on where one finds nothing. */
export function testedBy(
  node: TypeTestExpression | BinaryExpression | SwitchStatement,
): readonly Expression[] {
  switch (node.kind) {
    case "typeTestExpression":
      return [node.value];
    case "switchStatement":
      return [node.subject];
    case "binaryExpression":
      return testsBothSides(node.operator) ? [node.left, node.right] : [];
  }
}

/**
 * A program's syntax by one walk of its parsed nodes, once per program: the walk whose nodes the analysis charges
 * (`syntaxNodes`), which the analysis's view reads before the analysis charges it.
 */
export function programSyntax(program: Program): ProgramSyntax {
  const known = MEASURED().get(program);
  if (known !== undefined) return known;
  let nodes = 0;
  let nesting = 0;
  let grouped = false;
  let union = false;
  let typeTest = false;
  const deep: { readonly start: number; readonly end: number }[] = [];
  const named: { readonly start: number; readonly end: number }[] = [];
  const tested: { readonly start: number; readonly end: number }[] = [];
  const pending: {
    readonly value: unknown;
    readonly depth: number;
    /** Inside a block already counted as too deep. */
    readonly inside: boolean;
  }[] = [{ value: program, depth: 0, inside: false }];
  while (pending.length > 0) {
    const { value, depth, inside } = pending.pop()!;
    if (value === null || typeof value !== "object") continue;
    if (Array.isArray(value)) {
      for (const entry of value) pending.push({ value: entry, depth, inside });
      continue;
    }
    // EVIDENCE: invariant: a non-array object of the parsed program, read by key.
    const fields = value as Readonly<Record<string, unknown>>;
    const kinded = typeof fields["kind"] === "string";
    if (kinded) nodes += 1;
    // EVIDENCE: invariant: a parsed node of the kind `callExpression` is a call.
    const call = fields["kind"] === "callExpression" ? (value as CallExpression) : null;
    if (call !== null && ungroupedCall(call) !== call) grouped = true;
    if (fields["kind"] === "unionType") union = true;
    if (fields["kind"] === "typeTestExpression" || fields["kind"] === "switchTypeTest")
      typeTest = true;
    if (
      fields["kind"] === "typeTestExpression" ||
      fields["kind"] === "binaryExpression" ||
      fields["kind"] === "switchStatement"
    )
      // EVIDENCE: invariant: a parsed node of one of these kinds is that node.
      for (const path of testedBy(value as TypeTestExpression | BinaryExpression | SwitchStatement))
        for (const { span } of testedPathSteps(path))
          tested.push({ start: span.start.offset, end: span.end.offset });
    // EVIDENCE: invariant: a parsed node of this kind is an interaction expression with its span.
    const ask =
      fields["kind"] === "interactionExpression" ? (value as InteractionExpression) : null;
    if (ask !== null && namesSelectionField(ask))
      named.push({ start: ask.span.start.offset, end: ask.span.end.offset });
    const inner = fields["kind"] === "block" ? depth + 1 : depth;
    nesting = Math.max(nesting, inner);
    const outermost = kinded && !inside && inner > NESTING_LIMIT;
    if (outermost) {
      // EVIDENCE: invariant: a parsed node with a kind has its span.
      const span = fields["span"] as SourceSpan;
      deep.push({ start: span.start.offset, end: span.end.offset });
    }
    for (const key of Object.keys(fields)) {
      if (key === "span" || key === "site") continue;
      const field = fields[key];
      if (field === null || typeof field !== "object") continue;
      // an `else if` is an `if` nested in its predecessor's `else`: one level more
      const elseIf = key === "elseBlock" && "kind" in field && field.kind === "ifStatement";
      pending.push({
        value: field,
        depth: elseIf ? inner + 1 : inner,
        inside: inside || outermost,
      });
    }
  }
  const measured: ProgramSyntax = { nodes, nesting, deep, grouped, union, typeTest, tested, named };
  MEASURED().set(program, measured);
  return measured;
}
