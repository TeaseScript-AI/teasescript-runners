import type { Diagnostic } from "../diagnostics.js";
import type { ParseResult } from "../parser.js";
import type { Parser } from "./statement-parser.js";
import { createSourceSpan } from "../source.js";
import { TokenKind } from "../token.js";
import { firstAtLeast, lineEnd } from "./slips.js";

/**
 * `result` with each error about something missing at the end of a line or of the file told behind the last token there,
 * where a comment or blanks follow that token. The readings of a file with slips compare where its errors stand, so only
 * the errors that are published move. `parser` read the file as it is written.
 */
export function beforeComments(result: ParseResult, parser: Parser): ParseResult {
  const { diagnostics, repair } = result;
  if (diagnostics.length === 0) return result;
  const shown = new Map<Diagnostic, Diagnostic>();
  const moved = diagnostics.map((error) => {
    const told = beforeComment(error, parser);
    const line = repair?.shown.get(error);
    if (line !== undefined) shown.set(told, beforeComment(line, parser));
    return told;
  });
  return Object.freeze({
    ...result,
    diagnostics: Object.freeze(moved),
    repair: repair && { ...repair, shown },
  });
}

function beforeComment(error: Diagnostic, parser: Parser): Diagnostic {
  const { tokens } = parser;
  const { start, end } = error.span;
  if (end.offset !== start.offset) return error;
  const at = firstAtLeast(tokens, ({ span }) => span.start.offset, start.offset);
  const token = tokens[at];
  if (token?.span.start.offset !== start.offset) return error;
  if (token.kind !== TokenKind.Newline && token.kind !== TokenKind.EndOfFile) return error;
  if (tokens[at - 1]?.span.end.offset === start.offset) return error;
  // (a comment over several lines holds their line breaks)
  const place = tokens[lineEnd(parser, at) - 1]?.span.end;
  if (place === undefined) return error;
  return Object.freeze({ ...error, span: createSourceSpan(place, place) });
}
