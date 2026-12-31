import type { Program } from "../ast.js";
import type { Diagnostic } from "../diagnostics.js";
import type { SourceSpan } from "../source.js";
import { syntaxNodes } from "./syntax-nodes.js";
import type { Parser } from "./statement-parser.js";

/**
 * Code that a message offers in place of the source from `start` up to `end`, and with `expression` one that must be one
 * expression there, which keeps a reading from changing how the code around it groups (see `Parser.offerFix`).
 */
export interface FixPaste {
  readonly start: number;
  readonly end: number;
  readonly code: string;
  readonly expression: boolean;
}

/** Whether `program` has a node from offset `start` up to `end`, which then holds all of that source. */
function spansNode(program: Program, start: number, end: number): boolean {
  for (const node of syntaxNodes(program)) {
    // EVIDENCE: invariant: a record of the parser's tree with a string `kind` and a `span` is a node over that span.
    const { kind, span } = node as { kind?: unknown; span?: SourceSpan };
    if (typeof kind === "string" && span?.start.offset === start && span.end.offset === end)
      return true;
  }
  return false;
}

/** A fix that `Parser.offerFix` offers for the error at `index`, which waits for its statement to end. */
export interface FixOffer {
  readonly index: number;
  readonly error: Diagnostic;
  readonly quoted: string;
  readonly pastes: readonly FixPaste[];
}

/**
 * Settles the fixes offered for the statement that starts at token `start`, whose errors begin at `diagnosticCount`.
 * A statement inside a block, such as a media cue, may not parse on its own, so a fix that fails there although the
 * statement has no other error is tried again in the statement around it, up to one of the file (`outermost`).
 */
export function settleFixOffers(
  parser: Parser,
  offers: FixOffer[],
  start: number,
  diagnosticCount: number,
  outermost: boolean,
): void {
  let first = offers.length;
  while (first > 0 && offers[first - 1]!.index >= diagnosticCount) first -= 1;
  if (first === offers.length) return;
  const source = parser.shared.source!;
  const from = parser.tokens[start]!.span.start.offset;
  const to = parser.lastEnd();
  const alone = parser.diagnostics.length === diagnosticCount + 1;
  const retried: typeof offers = [];
  for (const offer of offers.splice(first)) {
    if (
      !alone ||
      parser.diagnostics.get(offer.index) !== offer.error ||
      offer.pastes.some(({ start, end }) => start < from || end > to)
    )
      continue;
    const pasted = offer.pastes.map(
      ({ start, end, code }) => `${source.slice(from, start)}${code}${source.slice(end, to)}`,
    );
    const cost = pasted.reduce((sum, text) => sum + text.length, 0);
    if (cost > parser.shared.proofBudget) continue;
    parser.shared.proofBudget -= cost;
    const proved = offer.pastes.every(({ start, code, expression }, index) => {
      const result = parser.shared.readPart!(pasted[index]!);
      return (
        result.diagnostics.length === 0 &&
        (!expression || spansNode(result.program, start - from, start - from + code.length))
      );
    });
    if (proved)
      parser.diagnostics.set(offer.index, Object.freeze({ ...offer.error, message: offer.quoted }));
    else if (!outermost) retried.push(offer);
  }
  for (const offer of retried) offers.push(offer);
}
