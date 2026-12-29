import type { Expression, PropertyAccessExpression, Statement } from "../../../ast.js";
import { binaryValues } from "../../../runtime/values/operator-rules.js";
import type { KnownValue } from "../../../static-evaluation.js";
import { placeKey, type WayFacts } from "../../../way-facts.js";
import type { Answers } from "../answers.js";
import type { FlowNode } from "../flow-graph.js";
import { ruledOutBranches } from "./no-value-ways.js";
import { reachedNodes } from "./reached.js";
import { flowNodeAt, type SliceIndex } from "./slice-index.js";
import type { AddedWays } from "./ways.js";

const COMPARISONS: ReadonlySet<string> = new Set(["<", "<=", ">", ">=", "==", "!="]);

/**
 * What a list the fold knows empty decides (`AddedWays`): a comparison of its `.length`, through parentheses, with a
 * number the fold knows, on either side, by the runtime's operator rule; and a `for` over it, which runs no round.
 */
export function emptyListWays(
  answers: Answers,
  known: (expression: Expression) => KnownValue | undefined,
): AddedWays {
  const { work } = answers;
  const empty = (expression: Expression): boolean => {
    work.charge("indexSteps");
    const value = known(expression);
    return (
      typeof value === "object" &&
      value !== null &&
      value.kind === "list" &&
      value.items.length === 0
    );
  };
  const unwrapped = (expression: Expression): Expression => {
    let node = expression;
    while (node.kind === "parenthesizedExpression") {
      work.charge("indexSteps");
      node = node.expression;
    }
    return node;
  };
  const isEmptyLength = (expression: Expression): boolean => {
    work.charge("indexSteps");
    const node = unwrapped(expression);
    return (
      node.kind === "propertyAccessExpression" &&
      node.property.name === "length" &&
      empty(node.object)
    );
  };
  return {
    condition: (node) => {
      work.charge("indexSteps");
      if (node.kind !== "binaryExpression" || !COMPARISONS.has(node.operator)) return undefined;
      const left = isEmptyLength(node.left);
      const right = isEmptyLength(node.right);
      if (!left && !right) return undefined;
      const a = left ? 0 : known(node.left);
      const b = right ? 0 : known(node.right);
      if (typeof a !== "number" || typeof b !== "number") return undefined;
      const value = binaryValues(
        {
          operator: node.operator,
          span: node.span,
          left: { span: node.left.span, label: null },
          right: { span: node.right.span, label: null },
        },
        a,
        b,
      );
      return typeof value === "boolean" ? [value, !value] : undefined;
    },
    empty,
  };
}

/**
 * The selections among `reads` that no run reaches (V30 §13, §16; #7135): reached over the flow graph's live edges
 * (`reachedNodes`), and no longer once the ways `ways` rule out are cut as well: a branch of an `if` or a `while`, the
 * body of a `for`, and the right side of an `and`, an `or` or an `otherwise` that never runs.
 */
export function ruledOutSelections(
  answers: Answers,
  index: SliceIndex,
  ways: Omit<WayFacts, "cannotRun">,
  reads: readonly PropertyAccessExpression[],
): Set<PropertyAccessExpression> {
  const { graph, work } = answers;
  const walked = () => work.charge("indexSteps");
  const tested = new Map<Statement, readonly boolean[]>();
  for (const [statement, paths] of ways.paths) {
    walked();
    if (statement.kind === "ifStatement" || statement.kind === "whileStatement")
      tested.set(statement, paths);
  }
  const ruled = ruledOutBranches(answers, index, { paths: tested, operands: ways.operands });
  for (const loop of graph.loops) {
    walked();
    if (loop.statement.kind === "forStatement" && ways.paths.get(loop.statement)?.[0] === false)
      ruled.add(loop.body);
  }
  // (from the node that ends a lazy operator's left side, only the way past its right side, where that never runs)
  const past = new Map<FlowNode, FlowNode>();
  for (const expression of index.expressions) {
    walked();
    if (
      expression.kind !== "binaryExpression" ||
      (expression.operator !== "and" &&
        expression.operator !== "or" &&
        expression.operator !== "otherwise") ||
      ways.operands.get(placeKey(index.fileOf(expression), expression.span))?.[0] !== false
    )
      continue;
    const from = flowNodeAt(answers, index, expression.left);
    const join = flowNodeAt(answers, index, expression);
    if (from !== undefined && join !== undefined && graph.successors(from).includes(join))
      past.set(from, join);
  }
  const before = reachedNodes(answers, undefined, walked);
  const after = reachedNodes(
    answers,
    (from, to) => ruled.has(to) || (past.get(from) ?? to) !== to,
    walked,
  );
  const withheld = new Set<PropertyAccessExpression>();
  for (const read of reads) {
    walked();
    const node = flowNodeAt(answers, index, read);
    if (node !== undefined && before.has(node) && !after.has(node)) withheld.add(read);
  }
  return withheld;
}
