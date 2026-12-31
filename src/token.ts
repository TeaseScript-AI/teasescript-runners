import { createSourceSpan, type SourceSpan } from "./source.js";

export const TokenKind = {
  Identifier: "identifier",
  NumberLiteral: "numberLiteral",
  StringStart: "stringStart",
  StringText: "stringText",
  InterpolationStart: "interpolationStart",
  InterpolationEnd: "interpolationEnd",
  StringEnd: "stringEnd",
  RegexLiteral: "regexLiteral",
  /** What stands behind `version:` in a header, as it is written: `2.0.0` is no literal of TeaseScript. */
  HeaderVersion: "headerVersion",

  KeywordSpeaker: "keywordSpeaker",
  KeywordSay: "keywordSay",
  KeywordWait: "keywordWait",
  KeywordAs: "keywordAs",
  KeywordExit: "keywordExit",
  KeywordLet: "keywordLet",
  KeywordConst: "keywordConst",
  KeywordIf: "keywordIf",
  KeywordElse: "keywordElse",
  KeywordTrue: "keywordTrue",
  KeywordFalse: "keywordFalse",
  KeywordNull: "keywordNull",
  KeywordNot: "keywordNot",
  KeywordAnd: "keywordAnd",
  KeywordOr: "keywordOr",
  KeywordSet: "keywordSet",
  KeywordRepeat: "keywordRepeat",
  KeywordFor: "keywordFor",
  KeywordIn: "keywordIn",
  KeywordWhile: "keywordWhile",
  KeywordBreak: "keywordBreak",
  KeywordContinue: "keywordContinue",
  KeywordFunction: "keywordFunction",
  KeywordReturn: "keywordReturn",
  KeywordIs: "keywordIs",
  KeywordOtherwise: "keywordOtherwise",

  LeftBrace: "leftBrace",
  RightBrace: "rightBrace",
  LeftBracket: "leftBracket",
  RightBracket: "rightBracket",
  LeftParenthesis: "leftParenthesis",
  RightParenthesis: "rightParenthesis",
  Colon: "colon",
  Comma: "comma",
  Dot: "dot",
  RangeExclusive: "rangeExclusive",
  RangeInclusive: "rangeInclusive",
  Question: "question",
  Pipe: "pipe",
  Ampersand: "ampersand",
  Plus: "plus",
  Minus: "minus",
  PlusEqual: "plusEqual",
  MinusEqual: "minusEqual",
  Star: "star",
  Slash: "slash",
  Percent: "percent",
  Equal: "equal",
  EqualEqual: "equalEqual",
  Bang: "bang",
  BangEqual: "bangEqual",
  Less: "less",
  LessEqual: "lessEqual",
  Greater: "greater",
  GreaterEqual: "greaterEqual",
  Newline: "newline",
  EndOfFile: "endOfFile",
} as const;

export type TokenKind = (typeof TokenKind)[keyof typeof TokenKind];

/**
 * A regex literal's value is its pattern, the text between its slashes, and its flags follow the closing slash. A
 * literal without a closing slash, which the lexer reports, has a lexeme of only `/` and its pattern.
 */
type TokenWithValueKind =
  | typeof TokenKind.Identifier
  | typeof TokenKind.NumberLiteral
  | typeof TokenKind.StringText
  | typeof TokenKind.RegexLiteral;

type TokenWithoutValueKind = Exclude<TokenKind, TokenWithValueKind>;

/**
 * A `~` with the signs behind it, right or not (`isLastingId`), as a source has them behind the word `name`. The lexer
 * makes one for each place, which the word's token, the declared name and the program share, so that whose it is follows
 * from which record it is, not from where it stands.
 */
export interface WrittenLastingId {
  readonly name: string;
  readonly id: string;
  /** Of the `~` and the signs. */
  readonly span: SourceSpan;
}

interface TokenBase {
  /** For a word with a lasting ID behind it, as `score~k3x9m`, the word alone; the span is of both. */
  readonly lexeme: string;
  readonly span: SourceSpan;
  /** What stands behind a word and its `~`. */
  readonly lastingId?: WrittenLastingId;
}

interface TokenWithValue extends TokenBase {
  readonly kind: TokenWithValueKind;
  readonly value: string;
}

interface TokenWithoutValue extends TokenBase {
  readonly kind: TokenWithoutValueKind;
}

export type Token = TokenWithValue | TokenWithoutValue;

export function createToken(token: Token): Token {
  const span = createSourceSpan(token.span.start, token.span.end);
  // (`lastingIdOf` does this too, but the Playroom's page loads this module and is to load no more for it)
  const { lastingId } = token;
  const id = lastingId === undefined ? {} : { lastingId };

  if ("value" in token) {
    return Object.freeze({
      kind: token.kind,
      lexeme: token.lexeme,
      value: token.value,
      span,
      ...id,
    });
  }

  return Object.freeze({ kind: token.kind, lexeme: token.lexeme, span, ...id });
}
