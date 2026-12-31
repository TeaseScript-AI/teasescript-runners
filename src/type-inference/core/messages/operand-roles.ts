import type {
  AssignmentStatement,
  BinaryExpression,
  Block,
  Expression,
  FunctionParameter,
  GlobalStatement,
  Identifier,
  IfStatement,
  Program,
  Statement,
} from "../../../ast.js";
import { askArguments, isAsk } from "../../../capture-call.js";
import { expressionParts, statementExpressions, unwrap } from "../../../expression-children.js";
import type { SyntaxNode } from "../../../parser/syntax-nodes.js";
import { operandRules, positionsOf, runCheckedPosition } from "../slice-syntax/operand-rules.js";

// What a value is to the code around it: a read of a variable, or a part of an ask's question. Both are told from the
// values that code evaluates, never from every word below a node: a key or an option's name is no value, and a block in
// a value, as a timer's, runs apart. The walk of the whole program (`someNode`) comes by each block and each ask, so it
// asks here at every node, and where a role starts and ends is decided here alone (#5689).

/** A read of a variable by its name. */
export interface ValueRead {
  readonly at: Identifier;
  /** Whether it is shown as text there, as any value that can be shown is. */
  readonly shown: boolean;
}

type Holder =
  AssignmentStatement | Block | FunctionParameter | GlobalStatement | IfStatement | Program;

/** The reads at `node` itself: those of a block's statements, and of the values that stand in no block's statement. */
export function valueReads(node: SyntaxNode): readonly ValueRead[] {
  // EVIDENCE: invariant: a parser-owned node of one of these kinds is its interface; another kind meets no case.
  const holder = node as Holder;
  switch (holder.kind) {
    case "program":
    case "block":
      return holder.statements.flatMap((statement) =>
        readsIn(statementExpressions(statement), statement),
      );
    // (an `else if`)
    case "ifStatement":
      return holder.elseBlock?.kind === "ifStatement" ? readsIn([holder.elseBlock.condition]) : [];
    case "functionParameter":
      return holder.defaultValue === null ? [] : readsIn([holder.defaultValue]);
    // (its start value names globals alone)
    case "globalStatement":
      return holder.assignment === null ? [] : readsIn([holder.assignment.value]);
    case "assignmentStatement":
      return holder.operator !== "=" && holder.target.kind === "identifier"
        ? readsIn([holder.target])
        : [];
  }
  return [];
}

/** The operations in the question of `expression`; none where it is no ask, and none of an ask within the question. */
export function questionOperations(expression: Expression): readonly BinaryExpression[] {
  if (!isAsk(expression)) return [];
  const operations: BinaryExpression[] = [];
  const question = askArguments(expression).find(({ name }) => name === "message");
  if (question !== undefined)
    visitValues([question.value], (value) => {
      if (value.kind === "binaryExpression") operations.push(value);
      return !isAsk(value);
    });
  return operations;
}

function readsIn(roots: readonly Expression[], statement?: Statement): readonly ValueRead[] {
  const reads: ValueRead[] = [];
  const shown = new Set<Expression>(statement === undefined ? [] : shownBy(statement, roots));
  visitValues(roots, (value, parts) => {
    if (value.kind === "identifier") reads.push({ at: value, shown: shown.has(value) });
    else for (const part of shownBy(value, parts)) shown.add(part);
    return true;
  });
  return reads;
}

/** The variables among the operands of `node`, `parts`, that it shows as text (`OPERAND_POSITIONS`). */
function shownBy(
  node: Statement | Expression,
  parts: readonly Expression[],
): readonly Expression[] {
  const rules = operandRules(node.kind);
  if (rules === undefined || !parts.some((part) => unwrap(part).kind === "identifier")) return [];
  // (a position may also be one within an operand, as a form's field)
  const direct = new Set(parts);
  return positionsOf(node).flatMap(([position, value]) =>
    direct.has(value) &&
    rules[position]?.checked === "shown" &&
    runCheckedPosition(node.kind, position)
      ? [unwrap(value)]
      : [],
  );
}

/** Visits `roots` and the values within each that `visit` enters, with its own parts, with a list, as source may nest. */
function visitValues(
  roots: readonly Expression[],
  visit: (value: Expression, parts: readonly Expression[]) => boolean,
): void {
  const pending = [...roots];
  for (let value = pending.pop(); value !== undefined; value = pending.pop()) {
    const parts = expressionParts(value);
    if (visit(value, parts)) for (const part of parts) pending.push(part);
  }
}
