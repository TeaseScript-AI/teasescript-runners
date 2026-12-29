import type { Statement } from "../ast.js";
import type { Diagnostic } from "../diagnostics.js";
import type { Parser } from "../parser.js";
import { TokenKind, type Token } from "../token.js";
import { attemptsOf, clausesIn, isMisread, keyOf, partsOf, type Told } from "./accounted.js";
import { parserDiagnosticCode } from "./diagnostic-codes.js";
import { isBrace, repaired, type Slip } from "./slips.js";
import { OPENERS, OPENING_TOKENS } from "./tokens.js";

/**
 * Which errors a second reading of a file, with a `{` at which a statement started as that of a block, may take away from
 * its first answer. It is a closed list of places, since which of two repairs the creator meant, no reading shows.
 */

/** What a reading of the whole file with `slips` repaired tells. */
export interface Answer {
  readonly parser: Parser;
  readonly statements: readonly Statement[];
  readonly diagnostics: readonly Diagnostic[];
  readonly slips: readonly Slip[];
  /** What it tells of each of `slips`, in their order. */
  readonly reports: readonly Diagnostic[];
  /** For each other error, which is one of the file as written, the one that this reading has in its place. */
  readonly again: ReadonlyMap<Diagnostic, Diagnostic>;
}

const offsetOf = ({ span }: Diagnostic | Token) => span.start.offset;

/**
 * What is told where `second` takes errors away from the answer of `first`, or without one from `shown`, the errors of the
 * file as written; `null` where it takes none away, tells one that is not there, loses what `first` says of a repair, or
 * takes one away at another place than `mayGo` lists.
 */
export function takenAway(
  file: Told,
  shown: readonly Diagnostic[],
  first: Answer | null,
  second: Answer,
): readonly Diagnostic[] | null {
  const words =
    first === null ? new Map<Diagnostic, Diagnostic>() : wordsOf(file, shown, first, second);
  if (words === null) return null;
  const gone = withoutThose(first?.diagnostics ?? shown, second, words);
  if (gone === null || gone.length === 0 || !gone.every(mayGo(file, first, second))) return null;
  return second.diagnostics.map((each) => words.get(each) ?? each);
}

/**
 * What `first` says of a repair, for each error of `second` that says less there: the error for which `first` put a
 * separator in, which `second` left as it was. `null` where `second` loses what `first` says of another one.
 */
function wordsOf(
  { parser }: Told,
  shown: readonly Diagnostic[],
  first: Answer,
  second: Answer,
): ReadonlyMap<Diagnostic, Diagnostic> | null {
  const told = new Set(second.diagnostics);
  const places = [second.diagnostics, shown, first.diagnostics].map((errors) =>
    Map.groupBy(errors, keyOf),
  );
  const slipsAt = Map.groupBy(second.slips, ({ at }) => at);
  const words = new Map<Diagnostic, Diagnostic>();
  for (const [index, report] of first.reports.entries()) {
    const slip = first.slips[index]!;
    if (told.has(report) || slipsAt.get(slip.at)?.some((each) => isSameSlip(slip, each))) continue;
    const error = slip.separates;
    // (two errors at one place may each mean another bracket)
    if (error === null || !places.every((errors) => errors.get(keyOf(report))?.length === 1))
      return null;
    const again = second.again.get(error);
    const isAgain =
      again !== undefined &&
      keyOf(error) === keyOf(report) &&
      error.span.end.offset === again.span.end.offset &&
      openerOf(parser, error) === openerOf(second.parser, again);
    if (!isAgain) return null;
    words.set(error, report);
  }
  return words;
}

/** Whether two slips of one file repair it in the same way. What they say can differ with the brackets around them. */
function isSameSlip(left: Slip, right: Slip): boolean {
  return (
    left.at === right.at &&
    left.insert?.kind === right.insert?.kind &&
    left.leavesOut.length === right.leavesOut.length &&
    left.leavesOut.every((token, index) => token === right.leavesOut[index]) &&
    (left.own === null) === (right.own === null)
  );
}

/** The opener of the bracket whose closer `error` calls missing. */
function openerOf({ tokens, shared }: Parser, error: Diagnostic): Token | undefined {
  return tokens[shared.closerReports.get(error)?.opener ?? -1];
}

/** Those of `before` that `second` does not tell, or `null` where it tells one that is none of them. */
function withoutThose(
  before: readonly Diagnostic[],
  { diagnostics, reports }: Answer,
  words: ReadonlyMap<Diagnostic, Diagnostic>,
): readonly Diagnostic[] | null {
  const left = Map.groupBy(before, keyOf);
  const repaired = new Set(reports);
  // (those that are not repaired first, since each is itself one of `before`)
  const isRaw = (error: Diagnostic) => !repaired.has(error);
  for (const error of [...diagnostics.filter(isRaw), ...reports]) {
    const there = left.get(keyOf(error)) ?? [];
    const same = there.indexOf(words.get(error) ?? error);
    if (there.length === 0 || (same < 0 && isRaw(error))) return null;
    there.splice(Math.max(same, 0), 1);
  }
  return [...left.values()].flat();
}

/**
 * Whether an error may go: where the first reading took the `{` of a block for an object, at a clause, in what the second
 * one repairs, and in a bracket that it closes. An error at a closer goes only where that closes the same bracket in both.
 */
function mayGo(file: Told, first: Answer | null, second: Answer): (error: Diagnostic) => boolean {
  const { parser, attempts } = file;
  const { tokens, shared } = second.parser;
  const own = new Map(parser.tokens.map((token) => [offsetOf(token), token]));
  const written = matesOf(repaired(parser.tokens, first?.slips.filter(isBrace) ?? []));
  const isPaired = new Set(
    tokens.filter((token, index) => {
      const opener = tokens[shared.openers[index] ?? -1];
      return opener !== undefined && written.get(token) === opener;
    }),
  );
  const clauses = new Set(clausesIn(second));
  const owners = new Set(second.reports.map((each) => attempts.around(offsetOf(each))));
  const reading = { ...second, errors: [...second.again.values()] };
  const { isPart } = partsOf(parser, reading, attemptsOf(second.parser), 0, Infinity);
  return (error) => {
    const offset = offsetOf(error);
    const token = own.get(offset);
    if (token !== undefined && OPENERS[token.kind] !== undefined) {
      if (!isPaired.has(token)) return false;
      if (ENDS_STATEMENT.has(error.code)) return true;
    }
    const owner = attempts.around(offset);
    return (
      isMisread(file, second.parser, owner) ||
      clauses.has(offset) ||
      (owner !== undefined && owners.has(owner)) ||
      isPart(offset)
    );
  };
}

/** What is told of a closer that closes nothing. */
const ENDS_STATEMENT: ReadonlySet<string> = new Set([
  parserDiagnosticCode.expectedStatement,
  parserDiagnosticCode.expectedStatementEnd,
]);

/** For each closer the opener of its kind that it closes, whatever brackets of another kind stand between them. */
function matesOf(tokens: readonly Token[]): ReadonlyMap<Token, Token | undefined> {
  const open = new Map<TokenKind, Token[]>();
  const mates = new Map<Token, Token | undefined>();
  for (const token of tokens) {
    const kind = OPENERS[token.kind];
    if (kind !== undefined) mates.set(token, open.get(kind)?.pop());
    if (!OPENING_TOKENS.has(token.kind)) continue;
    const same = open.get(token.kind);
    if (same === undefined) open.set(token.kind, [token]);
    else same.push(token);
  }
  return mates;
}
