import { FOREIGN_FORMS, type RESERVED_WORDS, STATEMENT_WORDS } from "../language-facts.js";
import type { Parser } from "../parser.js";
import { TokenKind, type Token } from "../token.js";
import { parserDiagnosticCode } from "./diagnostic-codes.js";
import { statementEndMessage } from "./statement-end.js";
import { isWord } from "./tokens.js";

/**
 * Whether what stands here follows the block being read: `certain`, as an `else` follows the block of its `if`, or a
 * `word` that does unless the parser reads it as the start of a statement, as it does with `case` in `case = 2`.
 */
export type AtFollower = (parser: Parser) => "certain" | "word" | null;

/** What the braces of a file tell, paired without its `(` and `[`, so that a `)` forgotten on the way changes nothing. */
export interface Braces {
  /** The first `{` that no `}` closes. */
  readonly unclosed: Token | undefined;
  /** For each `{`, the one after it. */
  readonly next: ReadonlyMap<Token, Token>;
}

/**
 * Words that other languages write before a block, each with a block that does without it. They may be names here, as in
 * `if ready then {` with an `and` forgotten, so nobody is told to leave one out.
 */
const WORDS_BEFORE_A_BLOCK: ReadonlyMap<string, string> = new Map([
  ["then", "if score > 3 {"],
  ["do", "while score < 3 {"],
  ["times", "repeat 3 {"],
]);

/** What to do where it is not certain which block lacks its `}`. */
const CLOSE_YOURS =
  "Write '}' on its own line after the last line of the block you meant to close.";

/** The words that start a statement or a clause, where the search for a block's `{` ends: a `{` after one is its own. */
const STARTING_WORDS: ReadonlySet<string> = new Set([
  ...STATEMENT_WORDS,
  ...[...FOREIGN_FORMS].flatMap(([word, { statement }]) => (statement === undefined ? [] : [word])),
  ...(["else", "case", "default"] satisfies (keyof typeof RESERVED_WORDS)[]),
]);

/**
 * Goes to the `{` of the statement block that must start here. Where something stands before it, that is reported, with
 * `missing` unless it is one of `WORDS_BEFORE_A_BLOCK` or `statementEndMessage` knows the slip, and the block is still
 * read, so that its lines and its `}` report nothing more. Without a `{` that can be the block's, reports that and
 * stays. With `onItsLine`, the `{` of this block may not open the next line, so such a word above one is not the slip.
 */
export function findBlock(parser: Parser, missing: string, onItsLine = false): boolean {
  if (parser.check(TokenKind.LeftBrace)) return true;
  const brace = blockAhead(parser);
  const word = parser.peek().lexeme;
  const next = parser.current + 1;
  const alone = brace === (onItsLine ? next : parser.shared.newlineRuns.ends[next]);
  const example = alone ? WORDS_BEFORE_A_BLOCK.get(word) : undefined;
  const known =
    example === undefined
      ? statementEndMessage({
          tokens: parser.tokens,
          at: parser.current,
          start: null,
          startsStatement: false,
        })
      : `The '{' of a block needs no '${word}' before it, as in '${example}'.`;
  parser.reportInsertion(parserDiagnosticCode.expectedBlock, known ?? missing);
  if (brace === undefined) return false;
  parser.current = brace;
  return true;
}

/**
 * The index of a block's `{` further on in the line than token `from`, or at the start of the next line. An object or
 * dict on the way, or what could be one, ends the search.
 */
export function blockAhead(parser: Parser, from = parser.current): number | undefined {
  const walked: number[] = [];
  const brace = searchBlock(parser, from, walked);
  for (const index of walked) parser.shared.blocksAhead.set(index, brace);
  return brace;
}

/** The answer of `blockAhead`, which holds from each token `walked` to it as well. */
function searchBlock(parser: Parser, from: number, walked: number[]): number | undefined {
  const { tokens } = parser;
  const { blocksAhead } = parser.shared;
  for (let index = from; ; index += 1) {
    if (blocksAhead.has(index)) return blocksAhead.get(index);
    walked.push(index);
    const token = tokens[index]!;
    switch (token.kind) {
      case TokenKind.LeftBrace:
        return mayStartLiteral(parser, index) ? undefined : index;
      case TokenKind.Newline: {
        const next = parser.shared.newlineRuns.ends[index]!;
        return tokens[next]!.kind === TokenKind.LeftBrace && !mayStartLiteral(parser, next)
          ? next
          : undefined;
      }
      case TokenKind.EndOfFile:
      case TokenKind.RightBrace:
        return undefined;
      case TokenKind.LeftParenthesis:
      case TokenKind.LeftBracket: {
        const closer = parser.closerOf(index);
        if (closer === undefined) return undefined;
        index = closer;
        break;
      }
      default:
        if (
          isWord(token) &&
          STARTING_WORDS.has(token.lexeme) &&
          tokens[index - 1]?.kind !== TokenKind.Dot
        )
          return undefined;
    }
  }
}

/** Whether the `{` at index `brace` may start an object or dict: it is empty, or a key and its `:` follow. */
function mayStartLiteral(parser: Parser, brace: number): boolean {
  const { tokens } = parser;
  const { ends } = parser.shared.newlineRuns;
  const first = ends[brace + 1]!;
  const token = tokens[first]!;
  let keyEnd: number | undefined = first;
  if (token.kind === TokenKind.RightBrace) return true;
  if (token.kind === TokenKind.LeftBracket) keyEnd = parser.closerOf(first);
  else if (token.kind === TokenKind.StringStart) keyEnd = stringEnd(tokens, first);
  else if (!isWord(token) && token.kind !== TokenKind.NumberLiteral) return false;
  return keyEnd === undefined || tokens[ends[keyEnd + 1]!]!.kind === TokenKind.Colon;
}

/** The index of the end of the text that starts at `start`, past the texts in its interpolations. */
function stringEnd(tokens: readonly Token[], start: number): number | undefined {
  let depth = 0;
  for (let index = start; index < tokens.length; index += 1) {
    const { kind } = tokens[index]!;
    if (kind === TokenKind.StringStart) depth += 1;
    else if (kind === TokenKind.StringEnd && (depth -= 1) === 0) return index;
  }
  return undefined;
}

/**
 * What `atFollower` tells, where the block of `leftBrace` can lack its `}`. A file whose braces around this place all
 * close has another mistake, such as an `else` apart from its `if`.
 */
export function followerHere(
  parser: Parser,
  leftBrace: Token,
  atFollower: AtFollower,
): ReturnType<AtFollower> {
  const follower = atFollower(parser);
  if (follower === null) return null;
  const { unclosed } = bracesOf(parser);
  return unclosed !== undefined && unclosed.span.start.offset <= leftBrace.span.start.offset
    ? follower
    : null;
}

/** The error for the `}` missing before the follower here. */
export function missingBeforeFollower(parser: Parser, leftBrace: Token): string {
  const word = parser.peek().lexeme;
  const line = lineOf(leftBrace);
  return isLastBrace(parser, leftBrace)
    ? `The block that starts on line ${line} has no '}' before this '${word}'. Write '}' on a line of its own before '${word}'.`
    : `Check the block that starts on line ${line} and any block inside it. A '}' is missing before this '${word}'. ${CLOSE_YOURS}`;
}

/**
 * The error for a block or switch that starts at `start` and is still open at the end of the file. A switch whose `{` is
 * missing as well has no `leftBrace`.
 */
export function openAtEnd(
  parser: Parser,
  what: "block" | "switch",
  start: Token,
  leftBrace: Token | null,
): string {
  const line = lineOf(start);
  return leftBrace !== null && isLastBrace(parser, leftBrace)
    ? `The ${what} that starts on line ${line} is still open at the end of the file. Write its '}' after the last line that belongs to the ${what}.`
    : `A '}' is missing. Check the ${what} that starts on line ${line} and any block inside it. ${CLOSE_YOURS}`;
}

/**
 * Whether no other `{` stands between `leftBrace` and here. Each `}` goes to the innermost open block, so a block inside
 * may have taken the `}` of this one in place of its own; only without one is it certain which block lacks it.
 */
function isLastBrace(parser: Parser, leftBrace: Token): boolean {
  const next = bracesOf(parser).next.get(leftBrace);
  return next === undefined || next.span.start.offset >= parser.peek().span.start.offset;
}

function bracesOf({ shared, tokens }: Parser): Braces {
  if (shared.braces === null) {
    const open: Token[] = [];
    const next = new Map<Token, Token>();
    let last: Token | undefined;
    for (const token of tokens) {
      if (token.kind === TokenKind.RightBrace) open.pop();
      if (token.kind !== TokenKind.LeftBrace) continue;
      open.push(token);
      if (last !== undefined) next.set(last, token);
      last = token;
    }
    shared.braces = { unclosed: open[0], next };
  }
  return shared.braces;
}

function lineOf(token: Token): number {
  return token.span.start.line + 1;
}
