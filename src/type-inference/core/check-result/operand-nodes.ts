import type { CallExpression, Expression, Statement } from "../../../ast.js";
import type { OperandRow } from "../slice-syntax/operand-rules.js";
import type { SliceIndex } from "./slice-index.js";

// The program's nodes whose operands the table judges (`OPERAND_POSITIONS`), for every reader of them.

/**
 * The index's list that holds each expression row's nodes, in the order the lists are read; a row added to the table
 * fails to compile until it has one. The statement rows' nodes are all in `statements`.
 */
const LISTED = {
  unitExpression: "units",
  angleExpression: "units",
  callExpression: "calls",
  interactionExpression: "asks",
  showButtonExpression: "buttons",
  showPopupExpression: "commands",
  importTextExpression: "commands",
  showPermanentButtonExpression: "commands",
  timerExpression: "commands",
  playMediaExpression: "commands",
  sayExpression: "says",
  stringLiteral: "interpolated",
  tagQueryExpression: "tagQueries",
  loadExpression: "loads",
} as const satisfies Readonly<Record<Exclude<OperandRow, Statement["kind"]>, keyof SliceIndex>>;

const LISTS = [...new Set(Object.values(LISTED))];

/** Every node whose operands the table lists, but a call that passes an argument to a function the script declares. */
export function operandNodes(index: SliceIndex): readonly (Statement | Expression)[] {
  return [
    ...index.units,
    ...index.calls.filter((call) => !callsAuthor(index, call)),
    ...statementOperandNodes(index),
  ];
}

/** The statements and expressions, no unit and no call, whose operands the table lists. */
export function statementOperandNodes(index: SliceIndex): readonly (Statement | Expression)[] {
  return [
    ...index.statements,
    ...LISTS.flatMap((list): readonly Expression[] =>
      list === "units" || list === "calls" ? [] : index[list],
    ),
  ];
}

/**
 * Whether an argument of `call` is a store into a parameter of a function the script declares: its check is the stores'
 * rule, and no built-in reads it.
 */
export function callsAuthor(index: SliceIndex, call: CallExpression): boolean {
  return call.arguments.some((argument) => index.calleeOf(argument) !== undefined);
}
