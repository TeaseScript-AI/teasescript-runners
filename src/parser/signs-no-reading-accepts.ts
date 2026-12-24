import type { Diagnostic } from "../diagnostics.js";
import { TokenKind, type Token } from "../token.js";
import { parserDiagnosticCode } from "./diagnostic-codes.js";

const COMMENT_END =
  "No comment is open here: a comment starts with '/*' outside a text and ends at the first '*/' after it. If one " +
  "'*/' is too many, remove it: an earlier one if the comment goes on up to here, otherwise this one.";
const RANGE_DOTS =
  "A range has exactly two dots, as in '1..3', which ends before 3, or '1..=3', which includes 3. Dots that belong to " +
  `a text stand between its double quotes and outside any '\${name}', as in 'say "Well... hello \${name}..."'.`;

const UNCLOSED_REGEX = "TSL009";
/** The codes that say of a sign only that no statement starts or goes on with it. */
const NO_STATEMENT: ReadonlySet<string> = new Set([
  parserDiagnosticCode.expectedStatement,
  parserDiagnosticCode.expectedStatementEnd,
]);

/**
 * The `diagnostics` of a finished reading, over its `tokens`, with the words for two signs. A `*` directly before a regex
 * that does not close is a comment's end, and a dot directly behind `..`, where a value is missing, is one dot too many.
 * Behind a division or a regex on their line both may belong to a regex, and keep their messages.
 */
export function withSignMessages(
  diagnostics: readonly Diagnostic[],
  tokens: readonly Token[],
): readonly Diagnostic[] {
  const offset = ({ span }: Diagnostic | Token) => span.start.offset;
  const placesOf = (wanted: string) =>
    new Set(diagnostics.filter(({ code }) => code === wanted).map(offset));
  const unclosedRegexes = placesOf(UNCLOSED_REGEX);
  const missingValues = placesOf(parserDiagnosticCode.expectedExpression);
  if (unclosedRegexes.size === 0 && missingValues.size === 0) return diagnostics;

  const commentEnds = new Set<number>();
  const stars = new Set<number>();
  const extraDots = new Set<number>();
  let lineOfSlash = -1;
  for (const [index, token] of tokens.entries()) {
    const at = offset(token);
    const { line } = token.span.start;
    const previous = tokens[index - 1];
    const touching = previous?.span.end.offset === at ? previous : undefined;
    if (token.kind === TokenKind.Slash || token.kind === TokenKind.RegexLiteral) {
      if (lineOfSlash !== line && touching?.kind === TokenKind.Star && unclosedRegexes.has(at)) {
        commentEnds.add(at);
        stars.add(offset(touching));
      }
      lineOfSlash = line;
    } else if (
      lineOfSlash !== line &&
      touching?.kind === TokenKind.RangeExclusive &&
      token.lexeme.startsWith(".") &&
      missingValues.has(at)
    )
      extraDots.add(at);
  }
  const inWords = (diagnostic: Diagnostic, message: string) =>
    Object.freeze({ ...diagnostic, message });
  return diagnostics.flatMap((diagnostic) => {
    const { code } = diagnostic;
    const at = offset(diagnostic);
    if (stars.has(at) && NO_STATEMENT.has(code)) return [];
    if (code === UNCLOSED_REGEX && commentEnds.has(at)) return [inWords(diagnostic, COMMENT_END)];
    if (code === parserDiagnosticCode.expectedExpression && extraDots.has(at))
      return [inWords(diagnostic, RANGE_DOTS)];
    return [diagnostic];
  });
}
