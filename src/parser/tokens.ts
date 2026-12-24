import { commandFacts, KEYWORD_TOKENS } from "../language-facts.js";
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

/**
 * Whether the token at `index` starts a binary operator, also a symbol that the parser reads as a word operator, such
 * as `&&`, `||`, or `??`. After a value, `-` and `+` subtract and add; `not` and `!` only negate the value after them.
 * A single `|` only separates the types of a union, which the type's own context continues (see `TypeContext`).
 */
export function startsBinaryOperator(tokens: readonly Token[], index: number): boolean {
  const token = tokens[index]!;
  const next = tokens[index + 1];
  if (token.kind === TokenKind.Question || token.kind === TokenKind.Pipe)
    return next?.kind === token.kind && next.span.start.offset === token.span.end.offset;
  return isBinaryOperatorKind(token.kind);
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

/** `say`, `showButton` or another command that starts a statement and can also be a value (V30 §37). */
export function isValueCommand({ kind, lexeme }: Token): boolean {
  return kind === TokenKind.KeywordSay || commandFacts(lexeme)?.value === true;
}

/** For each closing delimiter, the kind of the opening one that it closes. */
export const OPENERS: Readonly<Partial<Record<TokenKind, TokenKind>>> = {
  [TokenKind.RightParenthesis]: TokenKind.LeftParenthesis,
  [TokenKind.RightBracket]: TokenKind.LeftBracket,
  [TokenKind.RightBrace]: TokenKind.LeftBrace,
  [TokenKind.InterpolationEnd]: TokenKind.InterpolationStart,
};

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
