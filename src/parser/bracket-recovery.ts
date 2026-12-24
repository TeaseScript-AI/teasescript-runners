import type { Parser } from "../parser.js";
import { TokenKind, type Token } from "../token.js";
import { namesParts } from "./ask-surroundings.js";
import {
  isAssignmentOperator,
  isValueCommand,
  isWord,
  OPENERS,
  startsBinaryOperator,
} from "./tokens.js";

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
 * starts. `null` outside brackets, and where the closer may be missing: there is none, or before it a line may start a
 * statement (see `mayStartStatement`), or a bracket around this one is closed.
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
  const { ends } = shared.newlineRuns;
  let last = from - 1;
  for (let index = from; index < closer; index += 1) {
    const inner = shared.openers[index]!;
    const { kind } = tokens[index]!;
    if (inner !== opener) {
      // Lines between the braces of a value can be the statements of a block.
      if (
        kind === TokenKind.Newline &&
        OPENS_VALUES.has(tokens[inner]!.kind) &&
        mayStartStatement(parser, ends[index]!, true)
      )
        return null;
      continue;
    }
    if (stopAtRightBrace && kind === TokenKind.RightBrace) return index;
    if (kind !== TokenKind.Newline) {
      const closed = OPENERS[kind];
      if (closed !== undefined && isInside(parser, opener, closed)) return null;
      last = index;
      continue;
    }
    const next = ends[index]!;
    if (next === closer) return closer;
    // V30 §1 does not list `${...}`, so what it holds ends at the line.
    if (tokens[opener]!.kind === TokenKind.InterpolationStart) return null;
    const afterComma = tokens[last]!.kind === TokenKind.Comma;
    // A `name:` below a comma is a part of an object or a call. In a list it belongs to the part with the error.
    if (
      atComma &&
      afterComma &&
      (namesParts(tokens, opener) ||
        (tokens[opener]!.kind === TokenKind.LeftBracket && !isNamed(tokens, next)))
    )
      return last;
    const goesOn =
      tokens[last]!.kind === TokenKind.Colon ||
      parser.continuesAfter(last) ||
      tokens[next]!.kind === TokenKind.Comma ||
      startsBinaryOperator(tokens, next);
    if (!goesOn || mayStartStatement(parser, next, !afterComma)) return null;
    index = next - 1;
  }
  return closer;
}

const OPENS_VALUES: ReadonlySet<TokenKind> = new Set([
  TokenKind.LeftParenthesis,
  TokenKind.LeftBracket,
]);

/** Whether `name:` stands at token `index`. */
function isNamed(tokens: readonly Token[], index: number): boolean {
  return isWord(tokens[index]!) && tokens[index + 1]!.kind === TokenKind.Colon;
}

/**
 * Whether the line that starts at token `index` inside a bracket can be a statement: a statement's word, an assignment,
 * or a call that is the whole line. Where a value is `expected`, as below a `:`, a call and a command such as `say` are
 * that value.
 */
function mayStartStatement(parser: Parser, index: number, expected: boolean): boolean {
  const { tokens } = parser;
  const token = tokens[index]!;
  if (isNamed(tokens, index)) return false;
  if (parser.atStatementStart(token) || token.kind === TokenKind.KeywordWait)
    return !(expected && isValueCommand(token));
  const end = afterPath(parser, index);
  if (end === undefined) return false;
  return (
    isAssignmentOperator(tokens[end]!) ||
    (!expected &&
      tokens[end - 1]!.kind === TokenKind.RightParenthesis &&
      tokens[end]!.kind === TokenKind.Newline)
  );
}

/** The index after the names, members, indexes and calls at `index`, as in `row.title` and `tags[0]`; none, `index`. */
export function afterPath(parser: Parser, index: number): number | undefined {
  let at: number | undefined = index;
  while (at !== undefined) {
    const token: Token = parser.tokens[at]!;
    if (OPENS_VALUES.has(token.kind)) at = parser.closerOf(at);
    else if (!isWord(token) && token.kind !== TokenKind.Dot) return at;
    if (at !== undefined) at += 1;
  }
  return undefined;
}

/** Whether a bracket of `kind` stands around the one at `opener`. */
function isInside({ tokens, shared }: Parser, opener: number, kind: TokenKind): boolean {
  for (let at = shared.openers[opener]; at !== undefined; at = shared.openers[at])
    if (tokens[at]!.kind === kind) return true;
  return false;
}

/** Whether the closer of the bracket at `opener` may be the one of a bracket around it, as in `[tags[0, 1]`. */
function mayCloseOuter({ tokens, shared }: Parser, opener: number): boolean {
  const { kind } = tokens[opener]!;
  for (let at = shared.openers[opener]; at !== undefined; at = shared.openers[at])
    if (tokens[at]!.kind === kind && !shared.ownClosers.has(at)) return true;
  return false;
}

/**
 * After a part with an error directly inside the bracket at `opener`, skips what is left of it on its line, as the `+ 1`
 * of `a: (askChoice("A")) + 1`, unless the next part follows here or the closer may be missing (see `endOfBracketPart`
 * and `mayCloseOuter`).
 */
export function skipRestOfPart(parser: Parser, opener: number): void {
  if (
    parser.shared.openers[parser.current] !== opener ||
    parser.check(TokenKind.Comma) ||
    parser.check(TokenKind.Newline) ||
    mayCloseOuter(parser, opener)
  )
    return;
  parser.current = endOfBracketPart(parser, parser.current, true) ?? parser.current;
}

/**
 * After an error inside the bracket at `opener`, skips past its closer. Returns `false`, and skips nothing, where that
 * closer may be missing (see `endOfBracketPart` and `mayCloseOuter`) or stands before the token here.
 */
export function skipPastCloser(parser: Parser, opener: number): boolean {
  const { shared } = parser;
  const closer = shared.ownClosers.get(opener);
  if (closer === undefined || closer < parser.current) return false;
  if (mayCloseOuter(parser, opener)) return false;
  // The value with the error may have read line breaks up to here, below which a statement may start.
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
  parser.current = closer + 1;
  return true;
}
