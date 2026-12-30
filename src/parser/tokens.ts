import type { MediaCue } from "../ast.js";
import { KEYWORD_TOKENS } from "../language-facts.js";
import { createSourceSpan, type SourceSpan } from "../source.js";
import { createToken, TokenKind, type Token } from "../token.js";

const OPENING_DELIMITERS: ReadonlySet<TokenKind> = new Set([
  TokenKind.LeftParenthesis,
  TokenKind.LeftBracket,
  TokenKind.LeftBrace,
]);
const CLOSING_DELIMITERS: ReadonlySet<TokenKind> = new Set([
  TokenKind.RightParenthesis,
  TokenKind.RightBracket,
  TokenKind.RightBrace,
]);

/** The modes of a message, which may stand before the text of a `say` or an ask. */
export const PRESENTATION_MODES: ReadonlySet<string> = new Set(["bubble", "prose"]);

/** The words on skipping a message, which may stand right before the text of a `say`. */
export const SKIP_WORDS: ReadonlySet<string> = new Set(["skippable", "unskippable"]);

/** The words that start a cue, which stands only in the block of a sound or a video. */
const CUES: Readonly<Record<MediaCue["kind"], true>> = { at: true, beforeEnd: true, finish: true };
export const CUE_WORDS: ReadonlySet<string> = new Set(Object.keys(CUES));

export function isExpressionStart(token: Token): boolean {
  return (
    token.kind === TokenKind.Identifier ||
    token.kind === TokenKind.NumberLiteral ||
    token.kind === TokenKind.StringStart ||
    token.kind === TokenKind.RegexLiteral ||
    token.kind === TokenKind.KeywordSpeaker ||
    token.kind === TokenKind.KeywordSay ||
    token.kind === TokenKind.KeywordWait ||
    token.kind === TokenKind.KeywordTrue ||
    token.kind === TokenKind.KeywordFalse ||
    token.kind === TokenKind.KeywordNull ||
    token.kind === TokenKind.KeywordSet ||
    token.kind === TokenKind.KeywordNot ||
    // `!`, which the parser reads as `not` once it reported it.
    token.kind === TokenKind.Bang ||
    token.kind === TokenKind.LeftParenthesis ||
    token.kind === TokenKind.LeftBracket ||
    token.kind === TokenKind.LeftBrace ||
    token.kind === TokenKind.Plus ||
    token.kind === TokenKind.Minus
  );
}

/** Tokens that start a value but cannot go on from a name before them, as an operator or a call can. */
export const OPERAND_STARTS: ReadonlySet<TokenKind> = new Set([
  TokenKind.Identifier,
  TokenKind.NumberLiteral,
  TokenKind.StringStart,
  TokenKind.KeywordTrue,
  TokenKind.KeywordFalse,
  TokenKind.KeywordNull,
  TokenKind.KeywordNot,
  TokenKind.Bang,
]);

/** An identifier, or a word the lexer reads as a token of its own (`KEYWORD_TOKENS`), as a property name may be. */
export function isWord(token: Token): boolean {
  return token.kind === TokenKind.Identifier || KEYWORD_TOKENS.get(token.lexeme) === token.kind;
}

/** The token of the word that `token` is but for its capital first letter, as `say` for `Say`, or `null`. */
export function withSmallLetter({ kind, lexeme, span }: Token): Token | null {
  const word = lexeme.charAt(0).toLowerCase() + lexeme.slice(1);
  if (kind !== TokenKind.Identifier || word === lexeme) return null;
  const keyword = KEYWORD_TOKENS.get(word);
  return createToken(
    keyword === undefined
      ? { kind, lexeme: word, value: word, span }
      : { kind: keyword, lexeme: word, span },
  );
}

/** `=`, `+=` or `-=`, which after a target makes an assignment. */
export function isAssignmentOperator({ kind }: Token): boolean {
  return kind === TokenKind.Equal || kind === TokenKind.PlusEqual || kind === TokenKind.MinusEqual;
}

export function isComparisonKind(kind: TokenKind): boolean {
  return (
    kind === TokenKind.EqualEqual ||
    kind === TokenKind.BangEqual ||
    kind === TokenKind.Less ||
    kind === TokenKind.LessEqual ||
    kind === TokenKind.Greater ||
    kind === TokenKind.GreaterEqual
  );
}

/** Binary operators, and the symbols `|` and `&` that the parser reads as `or` and `and`. */
export function isBinaryOperatorKind(kind: TokenKind): boolean {
  return (
    isComparisonKind(kind) ||
    kind === TokenKind.KeywordIs ||
    kind === TokenKind.KeywordOr ||
    kind === TokenKind.KeywordAnd ||
    kind === TokenKind.KeywordOtherwise ||
    kind === TokenKind.Pipe ||
    kind === TokenKind.Ampersand ||
    kind === TokenKind.RangeExclusive ||
    kind === TokenKind.RangeInclusive ||
    kind === TokenKind.Plus ||
    kind === TokenKind.Minus ||
    kind === TokenKind.Star ||
    kind === TokenKind.Slash ||
    kind === TokenKind.Percent
  );
}

/** Whether an operand may stand right behind a token of `kind`; the words of commands are the caller's to know. */
export function mayLeadValue(kind: TokenKind): boolean {
  return (
    isBinaryOperatorKind(kind) ||
    kind === TokenKind.InterpolationStart ||
    kind === TokenKind.LeftParenthesis ||
    kind === TokenKind.LeftBracket ||
    kind === TokenKind.LeftBrace ||
    kind === TokenKind.Comma ||
    kind === TokenKind.Colon ||
    kind === TokenKind.KeywordNot ||
    // Symbols the parser names a word for, as in `"${won ? "a" : "b"}"`.
    kind === TokenKind.Bang ||
    kind === TokenKind.Question
  );
}

export function spanFrom(start: SourceSpan, end: SourceSpan): SourceSpan {
  return createSourceSpan(start.start, end.end);
}

export function copySpan(span: SourceSpan): SourceSpan {
  return createSourceSpan(span.start, span.end);
}

interface Closer {
  readonly kind:
    typeof TokenKind.RightParenthesis | typeof TokenKind.RightBracket | typeof TokenKind.RightBrace;
  readonly lexeme: string;
}

/** For the kind of each opening bracket or brace, the token that closes it. */
export const CLOSERS: ReadonlyMap<TokenKind, Closer> = new Map<TokenKind, Closer>([
  [TokenKind.LeftParenthesis, { kind: TokenKind.RightParenthesis, lexeme: ")" }],
  [TokenKind.LeftBracket, { kind: TokenKind.RightBracket, lexeme: "]" }],
  [TokenKind.LeftBrace, { kind: TokenKind.RightBrace, lexeme: "}" }],
]);

/** For each closing delimiter, the kind of the opening one that it closes. */
export const OPENERS: Readonly<Partial<Record<TokenKind, TokenKind>>> = {
  ...Object.fromEntries([...CLOSERS].map(([opener, { kind }]) => [kind, opener])),
  [TokenKind.InterpolationEnd]: TokenKind.InterpolationStart,
};
export const OPENING_TOKENS: ReadonlySet<TokenKind | undefined> = new Set(Object.values(OPENERS));
export const CLOSING_TOKENS: ReadonlySet<TokenKind> = new Set([
  TokenKind.RightParenthesis,
  TokenKind.RightBracket,
  TokenKind.RightBrace,
  TokenKind.InterpolationEnd,
]);

export function delimiterClosers(tokens: readonly Token[]): Map<number, number> {
  const closers = new Map<number, number>();
  const open: number[] = [];
  tokens.forEach((token, index) => {
    if (OPENING_DELIMITERS.has(token.kind)) open.push(index);
    else if (CLOSING_DELIMITERS.has(token.kind)) {
      const opener = open.pop();
      if (opener !== undefined) closers.set(opener, index);
    }
  });
  return closers;
}

/** Whether a line of `---` alone, which opens or closes a header, starts at `index`. */
export function isDelimiterLine(tokens: readonly Token[], index: number): boolean {
  return hyphenLine(tokens, index) === 3;
}

/** How many hyphens the line that starts at `index` has, together and as its only tokens; otherwise 0. */
export function hyphenLine(tokens: readonly Token[], index: number): number {
  if (index > 0 && tokens[index - 1]!.kind !== TokenKind.Newline) return 0;
  let end = index;
  while (tokens[end]?.kind === TokenKind.Minus) {
    if (end > index && tokens[end - 1]!.span.end.offset !== tokens[end]!.span.start.offset)
      return 0;
    end += 1;
  }
  const after = tokens[end]?.kind;
  return after === TokenKind.Newline || after === TokenKind.EndOfFile ? end - index : 0;
}

export function tokenValue(token: Token): string {
  return "value" in token ? token.value : "";
}
