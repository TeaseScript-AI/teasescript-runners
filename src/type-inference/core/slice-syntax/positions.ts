import type { Expression, Statement } from "../../../ast.js";
import { expressionParts, statementExpressions } from "../../../expression-children.js";
import type { SliceIndex } from "../check-result/slice-index.js";

export type PositionNode = Expression | Statement;
export type PositionKind = PositionNode["kind"];
export type NodeOf<K extends PositionKind> = Extract<PositionNode, { readonly kind: K }>;

/**
 * One position of a node kind in a table of where the route takes a value of one kind (`HANDLE_POSITIONS`,
 * `SPEAKER_POSITIONS`): the expressions standing there, read with the table's context, and whether it takes one there.
 */
export interface PositionArm<N extends PositionNode, C> {
  readonly takes: boolean;
  readonly of: (node: N, context: C) => readonly (Expression | null)[];
}
export type PositionRow<A> = Readonly<Record<string, A>>;

/** A row for every node kind: a kind added to the AST does not compile until its table classes it. */
export type PositionTable<C, Mark = unknown> = {
  readonly [K in PositionKind]: PositionRow<PositionArm<NodeOf<K>, C> & Mark>;
};

export const takes = <N extends PositionNode, C>(
  of: PositionArm<N, C>["of"],
): PositionArm<N, C> => ({ takes: true, of });
export const refuses = <N extends PositionNode, C>(
  of: PositionArm<N, C>["of"],
): PositionArm<N, C> => ({ takes: false, of });
export const NONE: PositionRow<never> = {};
export const EVERY_OPERAND: PositionRow<PositionArm<Expression, unknown>> = {
  operands: refuses((node) => expressionParts(node)),
};
export const EVERY_STATEMENT_OPERAND: PositionRow<PositionArm<Statement, unknown>> = {
  operands: refuses((node) => statementExpressions(node)),
};

/**
 * The expressions at the positions of `table` whose arm `chosen` picks (each that takes, by default) over the statements
 * and expressions of `index`, each through its parentheses.
 */
export function positionsTaken<C, Mark>(
  table: PositionTable<C, Mark>,
  index: SliceIndex,
  context: C,
  chosen: (arm: PositionArm<PositionNode, C> & Mark) => boolean = (arm) => arm.takes,
): ReadonlySet<Expression> {
  const taken = new Set<Expression>();
  const take = (node: PositionNode): void => {
    // EVIDENCE: invariant: a table's row of a node's kind takes a node of that kind (its type, keyed by kind).
    const row = table[node.kind] as PositionRow<PositionArm<PositionNode, C> & Mark>;
    for (const arm of Object.values(row))
      if (chosen(arm))
        for (const child of arm.of(node, context))
          for (
            let at = child;
            at !== null;
            at = at.kind === "parenthesizedExpression" ? at.expression : null
          )
            taken.add(at);
  };
  for (const statement of index.statements) take(statement);
  for (const expression of index.expressions) take(expression);
  return taken;
}
