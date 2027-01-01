import type { BinaryExpression, Expression, InteractionExpression, Program } from "../../../ast.js";
import { askArguments, isAsk } from "../../../capture-call.js";
import { expressionParts } from "../../../expression-children.js";
import { ASK_NAMES } from "../../../language-facts.js";
import { someNode } from "../../../project-globals.js";
import type { SourceSpan } from "../../../source.js";

// An ask without parentheses takes the rest of its expression (V30 §20), so what its author meant to do with the answer
// became a part of the ask.

/** An ask without parentheses. */
export interface CompactAsk {
  /** The comparison, type test, `and` or `or` it took into its question, an option or a named argument, if any. */
  readonly took: SourceSpan | null;
  readonly kind: AskKind;
}

type AskKind = InteractionExpression["interactionKind"];

/**
 * What an operation is to the ask it stands in: `taken`, the `+` or comparison an ask without parentheses took into its
 * question, where it could be meant for the answer; `inside`, any other in a question, and a comparison such an ask took
 * into another of its parts. No operand of either is the ask's answer.
 */
export type AskPlace = "taken" | "inside";

/**
 * A program's asks without parentheses, each by its own site's offsets, and one that took an `and` or `or` also by the
 * offsets of that operation's first operand, where the operand's error stands; and, by theirs, the operations in an
 * ask's question and the conditions an ask without parentheses took into another of its parts.
 */
export interface ProgramAsks {
  readonly asks: ReadonlyMap<string, CompactAsk>;
  readonly places: ReadonlyMap<string, AskPlace>;
}

/**
 * A condition with the answer of an ask of each kind, for a message to show: a comparison some answers make true and
 * others false. An answered `askText` is never empty, and `askPassword` answers with a hash (V30 §20). An ask of a kind
 * not listed gets no example: which comparison tells a choice's answers apart, its buttons' values decide (V30 §19), and
 * they are not known here.
 */
const COMPARED: Readonly<Partial<Record<AskKind, string>>> = {
  text: `(${ASK_NAMES.text} "Name?") == "Ada"`,
  password: `(${ASK_NAMES.password} "Code?") == hashText("rose")`,
  number: `(${ASK_NAMES.number} "How many?") > 0`,
  integer: `(${ASK_NAMES.integer} "How many?") > 0`,
};
export const comparedAsk = (ask: CompactAsk): string | null => COMPARED[ask.kind] ?? null;
/** The same for an ask that `operator` joins with another: only an answer of true or false can be joined as it is. */
export const joinedAsks = (ask: CompactAsk, operator: string): string | null =>
  ask.kind === "boolean"
    ? `(${ASK_NAMES.boolean} "Ready?") ${operator} (${ASK_NAMES.boolean} "Sure?")`
    : null;

/** The operators whose result is true or false; any other, as in `"Hi " + name`, can make the question itself. */
const CONDITIONS: ReadonlySet<string> = new Set(["==", "!=", "<", "<=", ">", ">=", "and", "or"]);

/** The asks whose answer a `+` after them could have been meant for, and those for a comparison by size. */
const ADDED: ReadonlySet<AskKind> = new Set(["text", "number", "integer"]);
const ORDERED: ReadonlySet<AskKind> = new Set([...ADDED, "password", "date", "time", "datetime"]);

const siteKey = ({ start, end }: SourceSpan): string => `${start.offset}:${end.offset}`;

export function programAsks(program: Program): ProgramAsks {
  const found = new Map<string, CompactAsk>();
  const places = new Map<string, AskPlace>();
  someNode(program, (node) => {
    // EVIDENCE: invariant: a parser-owned node is read here only by the kind of an ask, which names its interface.
    const ask = node as Expression;
    if (!isAsk(ask)) return false;
    for (const { value } of askArguments(ask).filter(({ name }) => name === "message"))
      for (const { span } of operationsIn(value)) places.set(siteKey(span), "inside");
    // (an `askImage(...)` has its parentheses)
    if (ask.kind !== "interactionExpression") return false;
    const { question } = ask;
    const parts = expressionParts(ask);
    let end = (ask.speaker?.span ?? ask.commandSpan).end.offset;
    for (const part of parts) end = Math.max(end, part.span.end.offset);
    // (a `)` ends it after its last part)
    if (end < ask.span.end.offset) return false;
    const taken = parts.filter(
      (part) =>
        part.kind === "typeTestExpression" ||
        (part.kind === "binaryExpression" && CONDITIONS.has(part.operator)),
    );
    // (a choice of one option that took a condition, into it or into a setting, is told of as a yes/no question)
    const kind =
      ask.interactionKind === "choice" && ask.options.length === 1 && taken.length > 0
        ? "boolean"
        : ask.interactionKind;
    found.set(siteKey(ask.span), { took: taken[0]?.span ?? null, kind });
    for (const part of taken) {
      if (parts.length === 1 && ask.options[0]?.value === null)
        found.set(siteKey(part.span), { took: part.span, kind });
      let first = part;
      while (
        first.kind === "binaryExpression" &&
        (first.operator === "and" || first.operator === "or")
      )
        first = first.left;
      if (first !== part) found.set(siteKey(first.span), { took: part.span, kind });
      places.set(siteKey(first.span), part === question && ORDERED.has(kind) ? "taken" : "inside");
    }
    if (
      question?.kind === "binaryExpression" &&
      question.operator === "+" &&
      ADDED.has(kind) &&
      ask.prefill === null
    )
      places.set(siteKey(question.span), "taken");
    return false;
  });
  return { asks: found, places };
}

/**
 * The operations that make `question`, the question of one ask: those of the values it evaluates, so none in a block,
 * as a timer's, and none of another ask within it.
 */
function operationsIn(question: Expression): readonly BinaryExpression[] {
  const operations: BinaryExpression[] = [];
  const pending = [question];
  for (let value = pending.pop(); value !== undefined; value = pending.pop()) {
    if (value.kind === "binaryExpression") operations.push(value);
    if (!isAsk(value)) for (const part of expressionParts(value)) pending.push(part);
  }
  return operations;
}
