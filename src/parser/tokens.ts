import { KEYWORD_TOKENS } from "../language-facts.js";
import { createSourceSpan, type SourceSpan } from "../source.js";
import { TokenKind, type Token } from "../token.js";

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

/** An identifier, or a word the lexer reads as a token of its own (`KEYWORD_TOKENS`), as a property name may be. */
export function isWord(token: Token): boolean {
  return token.kind === TokenKind.Identifier || KEYWORD_TOKENS.get(token.lexeme) === token.kind;
}

/** `=`, `+=` or `-=`, which after a target makes an assignment. */
export function isAssignmentOperator({ kind }: Token): boolean {
  return kind === TokenKind.Equal || kind === TokenKind.PlusEqual || kind === TokenKind.MinusEqual;
}

export function spanFrom(start: SourceSpan, end: SourceSpan): SourceSpan {
  return createSourceSpan(start.start, end.end);
}

export function copySpan(span: SourceSpan): SourceSpan {
  return createSourceSpan(span.start, span.end);
}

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
