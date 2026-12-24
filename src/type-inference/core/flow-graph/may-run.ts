import type { Expression, Identifier } from "../../../ast.js";
import { compileChild, type CompileTask } from "../../../compile-continuation.js";
import { compareDurations } from "../../../duration.js";
import { expressionParts } from "../../../expression-children.js";
import { binaryValues } from "../../../runtime/values/operator-rules.js";
import { literalScalar, type StaticScalar } from "../../../static-evaluation.js";
import { unwrapParentheses } from "../../../static-number.js";
import { orderedFamily, ordersWith, valueKindOf } from "../../../values/value-kinds.js";
import { isAnyDuration } from "../../../values/value-predicates.js";
import type { BuildNode, FlowGraphBuilder } from "../flow-graph.js";
import { edgeKey } from "./keys.js";
import { literalTruth, type TruthRule } from "./literals.js";

/**
 * Where the analysis's view reads a call as its argument (`identity-view.ts`): the node of the source a node of the view
 * stands for. The list reads the source, where such a call is no literal.
 */
export type SourceOf = (node: Expression) => Expression;

/**
 * The value ADR 0021 rule 1.11's list gives a condition, or `null`: where the source writes the whole condition with
 * literals and switch names alone (`admitted`), what `literalTruth` folds of it, each switch name as its written start
 * (`switchValue`) and its comparisons by `compared`.
 */
export function listedTruth(
  condition: Expression,
  admitted: (expression: Expression) => boolean,
  known: Map<Expression, boolean | null>,
  switchValue: (name: Identifier) => boolean | null,
): boolean | null {
  if (!admitted(condition)) return null;
  const rule: TruthRule = function* (expression, truth) {
    const node = unwrapParentheses(expression);
    if (node.kind === "identifier") return switchValue(node);
    return yield* compileChild(compared(expression, truth));
  };
  return literalTruth(condition, known, rule);
}

const COMPARISONS: ReadonlySet<string> = new Set(["==", "!=", "<", "<=", ">", ">="]);

/**
 * A comparison of literals, each side as the shared fold gives its value (`literalScalar`) or as a condition among
 * them, by the runtime's own operator (`binaryValues`); `null` for any other part, and for an order the runtime
 * refuses, which decides no branch.
 */
const compared: TruthRule = function* (expression, truth) {
  const node = unwrapParentheses(expression);
  if (node.kind !== "binaryExpression" || !COMPARISONS.has(node.operator)) return null;
  const operand = function* (side: Expression): CompileTask<StaticScalar | undefined> {
    const value = literalScalar(side);
    if (value !== undefined) return value;
    return (yield* compileChild(truth(side))) ?? undefined;
  };
  const left = yield* compileChild(operand(node.left));
  const right = yield* compileChild(operand(node.right));
  if (left === undefined || right === undefined) return null;
  if (node.operator !== "==" && node.operator !== "!=") {
    const kind = valueKindOf(left);
    if (orderedFamily(kind) === undefined || !ordersWith(kind, valueKindOf(right))) return null;
    if (
      isAnyDuration(left) &&
      isAnyDuration(right) &&
      typeof compareDurations(left, right) !== "number"
    )
      return null;
  }
  const operands = {
    left: { span: node.left.span, label: null },
    right: { span: node.right.span, label: null },
  };
  const value = binaryValues(
    { operator: node.operator, span: node.span, ...operands },
    left,
    right,
  );
  return typeof value === "boolean" ? value : null;
};

/**
 * The kinds of a part written with literals alone: a literal, a pattern, a collection, an object, a range, or an
 * operator over such parts.
 */
const LITERAL_PARTS: ReadonlySet<string> = new Set([
  "numberLiteral",
  "stringLiteral",
  "booleanLiteral",
  "nullLiteral",
  "regexLiteral",
  "durationLiteral",
  "unitExpression",
  "angleExpression",
  "unaryExpression",
  "binaryExpression",
  "parenthesizedExpression",
  "listLiteral",
  "setLiteral",
  "dictLiteral",
  "objectLiteral",
  "rangeExpression",
]);
const SIGNS: ReadonlySet<string> = new Set(["+", "-", "not"]);
const OPERATORS: ReadonlySet<string> = new Set([
  "+",
  "-",
  "*",
  "/",
  "%",
  "==",
  "!=",
  "<",
  "<=",
  ">",
  ">=",
  "and",
  "or",
]);

/**
 * Whether the source writes `root` with literals and switch names alone (owner decision 140125 on #7663): read where
 * the view stands for it (`sourceOf`), it and every part, an interpolation, an operand, a bound, a key or an element,
 * are listed literals and operators, or names `switchName` takes. Each node is decided once across the calls that
 * share `seen`.
 */
export function admittedSource(
  root: Expression,
  sourceOf: SourceOf,
  seen: Map<Expression, boolean>,
  switchName: (name: Identifier) => boolean,
): boolean {
  const written = sourceOf(root);
  // (by an explicit stack, each part before its whole: an expression nests as deep as its author writes it)
  const stack: (readonly [Expression, boolean])[] = [[written, false]];
  for (let top = stack.pop(); top !== undefined; top = stack.pop()) {
    const [node, partsDone] = top;
    if (seen.has(node)) continue;
    if (node.kind === "identifier") {
      seen.set(node, switchName(node));
      continue;
    }
    const listed =
      LITERAL_PARTS.has(node.kind) &&
      (node.kind !== "unaryExpression" || SIGNS.has(node.operator)) &&
      (node.kind !== "binaryExpression" || OPERATORS.has(node.operator));
    const parts = listed ? expressionParts(node) : [];
    if (listed && !partsDone) {
      stack.push([node, true]);
      for (const part of parts) if (!seen.has(part)) stack.push([part, false]);
      continue;
    }
    seen.set(node, listed && parts.every((part) => seen.get(part) === true));
  }
  return seen.get(written) === true;
}

/** What rule 1.11's list says of the code behind an edge liveness drops, which each maker of a dead edge states. */
export type ListedWord = "cannot-run" | "may-run";

/**
 * Which nodes may run by rule 1.11's list: a way from the session's start over the edges liveness keeps and those it
 * drops the list does not name (`passedEdges`: a call no callee returns from; a default every call supplies; a
 * literal-ruled lazy default or `otherwise` fallback; a view's literal where the source has a call), never over one the
 * list's own decisions leave out (`parkedEdges`).
 */
export function decideMayRun(builder: FlowGraphBuilder): void {
  const mayRun = new Uint8Array(builder.nodes.length);
  const work: BuildNode[] = [builder.program.entry];
  mayRun[builder.program.entry.id] = 1;
  while (work.length > 0) {
    const node = work.pop()!;
    for (const next of node.successors) {
      if (mayRun[next.id] === 1) continue;
      const key = edgeKey(node, next);
      if (builder.parkedEdges.has(key)) continue;
      if (builder.deadEdges.has(key) && !builder.passedEdges.has(key)) continue;
      mayRun[next.id] = 1;
      work.push(next);
    }
  }
  for (const node of builder.nodes) node.mayRun = mayRun[node.id] === 1;
}
