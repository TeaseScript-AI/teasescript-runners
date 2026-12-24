import type { Expression } from "../ast.js";
import type { Parser } from "../parser.js";
import { TokenKind, type Token } from "../token.js";
import { isCalleeName } from "./ask-surroundings.js";
import { isWord, OPENERS, PRESENTATION_MODES, SKIP_WORDS, startsBinaryOperator } from "./tokens.js";

/**
 * The brackets of a script, each closed only by a closer of its own kind. They tell whether a bracket is closed at all,
 * as recovery asks; for where a group ends when looking ahead, whatever its closer, use `Parser.closerOf`.
 */
export interface OwnBrackets {
  /** For each token, the index of its innermost enclosing opener, `${` included, if any. */
  readonly openers: readonly (number | undefined)[];
  /** For each opener that is closed, the index of its closer. */
  readonly ownClosers: ReadonlyMap<number, number>;
}

export function ownBrackets(tokens: readonly Token[]): OwnBrackets {
  const openers: (number | undefined)[] = [];
  const ownClosers = new Map<number, number>();
  const open: number[] = [];
  for (const [index, { kind }] of tokens.entries()) {
    const innermost = open.at(-1);
    openers.push(innermost);
    if (
      kind === TokenKind.LeftParenthesis ||
      kind === TokenKind.LeftBracket ||
      kind === TokenKind.LeftBrace ||
      kind === TokenKind.InterpolationStart
    )
      open.push(index);
    else if (innermost !== undefined && tokens[innermost]!.kind === OPENERS[kind]) {
      open.pop();
      ownClosers.set(innermost, index);
    }
  }
  return { openers, ownClosers };
}

/**
 * Where the bracket around token `from` goes on after a part with an error, so that nothing calls its closer missing: at
 * that closer, or with `atComma` at a comma that ends a line, below which the next part of a list, an object or a call
 * starts. `null` outside brackets, and where the closer is missing: there is none, or before it a line starts a statement
 * or a bracket around this one is closed.
 */
export function endOfBracketPart(
  parser: Parser,
  from: number,
  atComma: boolean,
  stopAtRightBrace = false,
): number | null {
  const { tokens, shared } = parser;
  const opener = shared.openers[from];
  const closer = opener === undefined ? undefined : shared.ownClosers.get(opener);
  if (opener === undefined || closer === undefined) return null;
  const bracket = tokens[opener]!.kind;
  const namesParts =
    bracket === TokenKind.LeftBrace ||
    (bracket === TokenKind.LeftParenthesis && isCalleeName(tokens[opener - 1]));
  let last = from - 1;
  for (let index = from; index < closer; index += 1) {
    if (shared.openers[index] !== opener) continue;
    const { kind } = tokens[index]!;
    if (stopAtRightBrace && kind === TokenKind.RightBrace) return index;
    if (kind !== TokenKind.Newline) {
      const closed = OPENERS[kind];
      if (closed !== undefined && isAround(parser, opener, (at) => tokens[at]!.kind === closed))
        return null;
      last = index;
      continue;
    }
    const next = shared.newlineRuns.ends[index]!;
    if (next === closer) return closer;
    // A `name:` below a comma is a part of an object or a call. In a list it belongs to the part with the error.
    const named = isWord(tokens[next]!) && tokens[next + 1]!.kind === TokenKind.Colon;
    if (
      atComma &&
      tokens[last]!.kind === TokenKind.Comma &&
      (namesParts || (bracket === TokenKind.LeftBracket && !named))
    )
      return Math.max(last, from);
    const goesOn =
      tokens[last]!.kind === TokenKind.Colon ||
      parser.continuesAfter(last) ||
      tokens[next]!.kind === TokenKind.Comma ||
      startsBinaryOperator(tokens, next);
    if (!goesOn || (parser.atStatementStart(tokens[next]) && !named)) return null;
    index = next - 1;
  }
  return closer;
}

/** Whether a bracket around the one at `opener` passes `test`, which gets its index. */
function isAround({ shared }: Parser, opener: number, test: (around: number) => boolean): boolean {
  for (let at = shared.openers[opener]; at !== undefined; at = shared.openers[at])
    if (test(at)) return true;
  return false;
}

/**
 * Whether a `[` after `value` may start a text instead of an index: after a mode, also with its options, or a skip word,
 * as in `say prose []`. `Parser.canParseCompleteSayValue` tells the two apart by where an index with an error ends.
 */
export function mayLeadText(value: Expression): boolean {
  const word = value.kind === "callExpression" ? value.callee : value;
  return (
    word.kind === "identifier" && (PRESENTATION_MODES.has(word.name) || SKIP_WORDS.has(word.name))
  );
}

/**
 * After an error inside the bracket at `opener`, skips past its closer. Returns `false`, and skips nothing, where that
 * closer is missing (see `endOfBracketPart`), may be the one of a bracket around it that is open, as in `[tags[0, 1]`,
 * or stands before the token here.
 */
export function skipPastCloser(parser: Parser, opener: number): boolean {
  const { tokens, shared } = parser;
  const closer = shared.ownClosers.get(opener);
  if (closer === undefined || closer < parser.current) return false;
  const { kind } = tokens[opener]!;
  if (isAround(parser, opener, (at) => tokens[at]!.kind === kind && !shared.ownClosers.has(at)))
    return false;
  // The caller may have read line breaks up to here, below which a statement may start.
  const start =
    parser.previous().kind === TokenKind.Newline
      ? shared.newlineRuns.starts[parser.current - 1]!
      : parser.current;
  // From a bracket inside this one, the search goes on behind that bracket.
  for (let from = start; from <= closer;) {
    const end = endOfBracketPart(parser, from, false);
    if (end === null) return false;
    from = end + 1;
  }
  parser.skipTo(closer);
  parser.advance();
  return true;
}
