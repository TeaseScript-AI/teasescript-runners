import type { InteractionExpression, Program } from "../../../ast.js";
import { expressionParts, staticText } from "../../../expression-children.js";
import { someNode } from "../../../project-globals.js";
import type { SourceSpan } from "../../../source.js";

// An ask without parentheses takes the rest of its expression (V30 §20), so what its author meant to do with the answer
// became a part of the ask.

/** An ask without parentheses. */
export interface CompactAsk {
  /** The comparison, type test, `and` or `or` it took into its question, an option or a named argument, if any. */
  readonly took: SourceSpan | null;
  readonly kind: AskKind | "namedChoice" | "textChoice";
}

type AskKind = InteractionExpression["interactionKind"];

/**
 * A condition with the answer of an ask of each kind, for a message to show: a comparison some answers make true and
 * others false. An answered `askText` is never empty, and `askPassword` answers with a hash (V30 §20). An ask of a kind
 * not listed gets no example. A choice gets one only where each button has a name before it, or each is a text written
 * there: another button can give a value it does not show, or a number, which equals no text (V30 §19).
 */
const COMPARED: Readonly<Partial<Record<CompactAsk["kind"], string>>> = {
  text: `(askText "Name?") == "Ada"`,
  password: `(askPassword "Code?") == hashText("rose")`,
  number: `(askNumber "How many?") > 0`,
  integer: `(askInteger "How many?") > 0`,
  textChoice: `(askChoice "Yes", "No") == "Yes"`,
  namedChoice: `(askChoice yes: "Yes", no: "No") == "yes"`,
};
export const comparedAsk = (ask: CompactAsk): string | null => COMPARED[ask.kind] ?? null;
/** The same for an ask that `operator` joins with another: only an answer of true or false can be joined as it is. */
export const joinedAsks = (ask: CompactAsk, operator: string): string | null =>
  ask.kind === "boolean" ? `(askBoolean "Ready?") ${operator} (askBoolean "Sure?")` : null;

/** The operators whose result is true or false; any other, as in `"Hi " + name`, can make the question itself. */
const CONDITIONS: ReadonlySet<string> = new Set(["==", "!=", "<", "<=", ">", ">=", "and", "or"]);

const siteKey = ({ start, end }: SourceSpan): string => `${start.offset}:${end.offset}`;

function kindOf({ interactionKind, options }: InteractionExpression): CompactAsk["kind"] {
  if (interactionKind !== "choice" || options.length === 0) return interactionKind;
  if (options.every(({ value }) => value?.kind === "identifier")) return "namedChoice";
  return options.every(
    ({ value, expression }) => value === null && staticText(expression) !== undefined,
  )
    ? "textChoice"
    : "choice";
}

/**
 * A program's asks without parentheses, each by its own site's offsets, and one that took an `and` or `or` also by the
 * offsets of that operation's first operand, where the operand's error stands.
 */
export function compactAsks(program: Program): ReadonlyMap<string, CompactAsk> {
  const found = new Map<string, CompactAsk>();
  someNode(program, (node) => {
    if (node.kind !== "interactionExpression") return false;
    // EVIDENCE: invariant: a parser-owned node whose kind is `interactionExpression` is one.
    const ask = node as InteractionExpression;
    const parts = expressionParts(ask);
    let end = (ask.speaker?.span ?? ask.commandSpan).end.offset;
    for (const part of parts) end = Math.max(end, part.span.end.offset);
    // (a `)` ends it after its last part)
    if (end < ask.span.end.offset) return false;
    const kind = kindOf(ask);
    const taken = parts.filter(
      (part) =>
        part.kind === "typeTestExpression" ||
        (part.kind === "binaryExpression" && CONDITIONS.has(part.operator)),
    );
    found.set(siteKey(ask.span), { took: taken[0]?.span ?? null, kind });
    for (const part of taken) {
      let first = part;
      while (
        first.kind === "binaryExpression" &&
        (first.operator === "and" || first.operator === "or")
      )
        first = first.left;
      if (first !== part) found.set(siteKey(first.span), { took: part.span, kind });
    }
    return false;
  });
  return found;
}
