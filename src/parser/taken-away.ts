import type { Statement } from "../ast.js";
import { createDiagnostic, DiagnosticSeverity, type Diagnostic } from "../diagnostics.js";
import type { Parser } from "../parser.js";
import { TokenKind, type Token } from "../token.js";
import { attemptsOf, clausesIn, isMisread, keyOf, partsOf, type Told } from "./accounted.js";
import { parserDiagnosticCode } from "./diagnostic-codes.js";
import { BRACE_BESIDE_CLOSER, changesBraces, isBrace, repaired, type Slip } from "./slips.js";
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
  /** Its other errors, each of which has one of the file as written in its place. */
  readonly left: readonly Diagnostic[];
}

const offsetOf = ({ span }: Diagnostic | Token) => span.start.offset;

/**
 * What is told where `second` takes errors away from the answer of `first`, or without one from `shown`, the errors of the
 * file as written; `null` where it does not tell fewer, or takes one away at another place than `mayGo` lists. An error that
 * it repairs is none of those. What `first` says of a repair stays, but where `second` has words for its own; beside a `}`
 * behind a head it names no edit for another brace.
 */
export function takenAway(
  file: Told,
  shown: readonly Diagnostic[],
  first: Answer | null,
  second: Answer,
): readonly Diagnostic[] | null {
  if (second.diagnostics.length >= (first?.diagnostics ?? shown).length) return null;
  const isDisputed = second.slips.some(({ atCloser }) => atCloser !== null);
  const words = new Map(
    first?.slips.map((slip, index) => {
      const { explains, atCloser, code, span } = slip;
      const isGeneral = isDisputed && isBrace(slip) && atCloser === null;
      const general = createDiagnostic(DiagnosticSeverity.Error, code, BRACE_BESIDE_CLOSER, span);
      return [keyOf(explains), isGeneral ? general : first.reports[index]!];
    }),
  );
  const own = new Set(second.reports.filter((_, index) => second.slips[index]!.own === null));
  const before = first === null ? null : toldBy(first);
  const after = toldBy(second);
  const gone = shown.filter(
    (each) => before?.has(keyOf(each)) !== false && !after.has(keyOf(each)),
  );
  if (!gone.every(mayGo(file, second))) return null;
  return second.diagnostics.map((each) =>
    own.has(each) ? each : (words.get(keyOf(each)) ?? each),
  );
}

/** The keys of the errors that `answer` tells or repairs. */
const toldBy = ({ diagnostics, slips }: Answer): ReadonlySet<string> =>
  new Set([...diagnostics, ...slips.map(({ explains }) => explains)].map(keyOf));

/**
 * Whether an error may go: where the first reading took the `{` of a block for an object, or skipped a line in a switch, at
 * a clause, in what the second one repairs, and in a bracket that it closes. An error at a closer goes only where that
 * closes the same bracket in both.
 */
function mayGo(file: Told, second: Answer): (error: Diagnostic) => boolean {
  const { parser, attempts } = file;
  const { tokens, shared } = second.parser;
  const own = new Map(parser.tokens.map((token) => [offsetOf(token), token]));
  // (a `}` read as another closer may end what it stands in after all, and one below it be too many)
  const written = matesOf(repaired(parser.tokens, second.slips.filter(changesBraces)));
  const isPaired = new Set(
    tokens.filter((token, index) => {
      const opener = tokens[shared.openers[index] ?? -1];
      return opener !== undefined && written.get(token) === opener;
    }),
  );
  const clauses = new Set(clausesIn(second));
  const owners = new Set(second.reports.map((each) => attempts.around(offsetOf(each))));
  const reading = { ...second, errors: second.left };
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
      error.code === parserDiagnosticCode.invalidSwitchForm ||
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
