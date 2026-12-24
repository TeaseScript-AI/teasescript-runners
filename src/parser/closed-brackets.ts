import type { Diagnostic } from "../diagnostics.js";
import type { Parser } from "../parser.js";
import { TokenKind, type Token } from "../token.js";
import { OPENERS, OPENING_TOKENS } from "./tokens.js";

/** What the parser knew where it reported that a bracket lacks its closer. */
export interface CloserReport {
  /** The index of the bracket's opener. */
  readonly opener: number;
  /** The index of the token before which it is reported missing. */
  readonly at: number;
  /** The error reported right before it, wherever that one stands. */
  readonly cause: Diagnostic;
}

/**
 * The diagnostics of a file's parse without the reports of a missing closer that are certainly wrong: the closer is
 * there, and after an earlier error the parser skipped it or stopped before it. Only where error, closer and report
 * stand on one line: whether a line below belongs to the bracket or is a statement, the source does not tell.
 */
export function withoutClosedBrackets(
  { tokens, shared: { openers, closerReports } }: Parser,
  diagnostics: readonly Diagnostic[],
): readonly Diagnostic[] {
  if (!diagnostics.some((each) => closerReports.has(each))) return diagnostics;
  const closers = certainClosers(tokens, openers);
  const kept: Diagnostic[] = [];
  // What is shown for each: itself, or for a report left out the error that it follows from.
  const shown = new Map<Diagnostic, Diagnostic>();
  for (const each of diagnostics) {
    const report = closerReports.get(each);
    const cause = report && shown.get(report.cause);
    if (
      cause !== undefined &&
      each.span.start.line === cause.span.start.line &&
      follows(tokens, openers, closers, report!, cause)
    )
      shown.set(each, cause);
    else {
      shown.set(each, each);
      kept.push(each);
    }
  }
  return kept.length === diagnostics.length ? diagnostics : Object.freeze(kept);
}

/** Whether the bracket of the report is closed on the line of `cause`, and the parser did not reach that closer. */
function follows(
  tokens: readonly Token[],
  openers: Parser["shared"]["openers"],
  closers: ReadonlyMap<number, number>,
  { opener, at }: CloserReport,
  { span: { start: error } }: Diagnostic,
): boolean {
  const closer = closers.get(opener);
  if (closer === undefined || tokens[closer]!.span.start.line !== error.line) return false;
  // It skipped the closer,
  if (at > closer) return true;
  // or stopped at the error itself, a comma, where commas separate the parts: `(stats., 2)` has a mistake there too,
  const { kind, span } = tokens[at]!;
  const around = openers[at];
  if (kind === TokenKind.Comma)
    return (
      around === opener &&
      tokens[opener]!.kind === TokenKind.LeftBrace &&
      span.start.offset === error.offset
    );
  // or at the closer of a bracket inside it that the error stands in.
  return (
    around !== undefined &&
    closers.get(around) === at &&
    tokens[around]!.span.end.offset <= error.offset
  );
}

/**
 * For each opener whose closer is certain, the index of that closer: no closer of another kind stands crosswise between
 * them, and no opener of its kind before it is left open, which might own the closer.
 */
function certainClosers(
  tokens: readonly Token[],
  openers: Parser["shared"]["openers"],
): ReadonlyMap<number, number> {
  const closers = new Map<number, number>();
  const crossed = new Set<number>();
  let crossing = -1;
  for (const [index, { kind }] of tokens.entries()) {
    const own = OPENERS[kind];
    if (own === undefined) continue;
    const opener = openers[index];
    if (opener === undefined || tokens[opener]!.kind !== own) crossing = index;
    else {
      closers.set(opener, index);
      if (opener < crossing) crossed.add(opener);
    }
  }
  const open = new Set<TokenKind>();
  for (const [index, { kind }] of tokens.entries()) {
    if (!OPENING_TOKENS.has(kind)) continue;
    if (!closers.has(index)) open.add(kind);
    else if (open.has(kind)) crossed.add(index);
  }
  for (const opener of crossed) closers.delete(opener);
  return closers;
}
