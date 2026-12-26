import type { DiagnosticCode } from "../diagnostic-codes.js";
import type { Diagnostic } from "../diagnostics.js";
import { KEYWORD_TOKENS, STATEMENT_WORDS } from "../language-facts.js";
import type { Parser } from "../parser.js";
import { createSourceSpan, type SourceSpan } from "../source.js";
import { createToken, TokenKind, type Token } from "../token.js";
import { CLOSE_YOURS } from "./blocks.js";
import { parserDiagnosticCode } from "./diagnostic-codes.js";
import { COLON_FOR_EQUALS, equalsMessage, orCompare } from "./name-and-value.js";
import { isBinaryOperatorKind, isExpressionStart, isWord, OPENING_TOKENS } from "./tokens.js";

/** One token that is missing, or that stands where another belongs. */
export interface Slip {
  /** The token of the file before which `insert` belongs, or in whose place it does. */
  readonly at: Token;
  readonly replaces: boolean;
  readonly insert: Token;
  /** Where the name before a `:` starts, or `null` without one. */
  readonly name: number | null;
  /** What the repair does to the source: `code` in place of what stands from `start` to `end`. */
  readonly paste: { readonly start: number; readonly end: number; readonly code: string };
  readonly code: DiagnosticCode;
  readonly span: SourceSpan;
  /** What it says where the creator's own line is not shown repaired. */
  readonly message: string;
  /** What it says before and after that line where it is shown, or `null` where another repair is as likely. */
  readonly aroundLine: readonly [before: string, after: string] | null;
}

/**
 * The slips that may explain `error` in what `parser` read: a closed list. Each is only an offer, which reading on with
 * it proves or not (see `readPastSlips`).
 */
export function slipsAt(parser: Parser, error: Diagnostic): readonly Slip[] {
  const { tokens } = parser;
  let at = firstAtLeast(tokens, ({ span }) => span.start.offset, error.span.start.offset);
  // (a comma that an earlier slip put in has no width, and the error stands behind it)
  while (isInserted(tokens[at])) at += 1;
  const slips = [
    equalsForColon(parser, error, at),
    missingComma(parser, error, at),
    missingBrace(parser, at),
  ];
  // `[[1, 2] [3, 4]]`, where the second list was read as an index, and the error stands at its comma.
  const opener = parser.shared.openers[at];
  if (tokens[at]!.kind === TokenKind.Comma && opener !== undefined)
    slips.push(missingComma(parser, error, opener));
  return slips.filter((slip) => slip !== null);
}

/** `size = 1` where `size: 1` belongs. The error stands at the `=`, at the name, or at the comma before it. */
function equalsForColon(parser: Parser, error: Diagnostic, at: number): Slip | null {
  const { tokens, shared } = parser;
  const name = tokens[at]!.kind === TokenKind.Comma ? pastNewlines(parser, at + 1) : at;
  const equal = tokens[at]!.kind === TokenKind.Equal ? at : name + 1;
  const token = tokens[equal];
  const start = nameStart(parser, equal - 1);
  if (token?.kind !== TokenKind.Equal || start === undefined) return null;
  const rule = shared.equalsReports.get(error) ?? COLON_FOR_EQUALS;
  const onOwnLines = rule.onOwnLines === true;
  const inGroup = onOwnLines || isGroup(parser, shared.openers[equal]);
  // Outside brackets a line of its own is an assignment, and `let = 5` lacks its name wherever it stands.
  if (
    tokens[start - 1]?.kind === TokenKind.Newline &&
    (!inGroup || startsStatement(tokens[start]!))
  )
    return null;
  const before = tokens[lineEnd(parser, start) - 1]?.kind;
  if (!onOwnLines && before !== TokenKind.Comma && !(inGroup && OPENING_TOKENS.has(before)))
    return null;
  const { end } = token.span;
  return {
    at: token,
    replaces: true,
    name: tokens[start]!.span.start.offset,
    insert: createToken({ kind: TokenKind.Colon, lexeme: ":", span: token.span }),
    paste: {
      start: tokens[equal - 1]!.span.end.offset,
      end: end.offset,
      code: tokens[equal + 1]!.span.start.offset === end.offset ? ": " : ":",
    },
    code: parserDiagnosticCode.expectedColon,
    span: token.span,
    message: equalsMessage(rule),
    aroundLine: [rule.says, orCompare(rule)],
  };
}

/**
 * A `,` missing before the token `at`, between two parts of a list, an object, a dict, a call, or the parameters of a
 * function, or between the two names of a loop.
 */
function missingComma(parser: Parser, { code }: Diagnostic, at: number): Slip | null {
  const { tokens, shared } = parser;
  // `5 mins` and `1 h 30 min`: the error on a unit names its own repair.
  if (code === parserDiagnosticCode.unsupportedDurationUnit) return null;
  const place = lineEnd(parser, at);
  const before = tokens[place - 1];
  const next = pastNewlines(parser, place);
  const following = tokens[next]!;
  const opener = isGroup(parser, shared.openers[place]) ? shared.openers[place]! : null;
  if (opener === null && code !== parserDiagnosticCode.expectedIn) return null;
  if (before === undefined || !endsPart(before)) return null;
  if (!isExpressionStart(following) && !isWord(following)) return null;
  const isName = isWord(following) && tokens[next + 1]?.kind !== TokenKind.Colon;
  const inParentheses = opener !== null && tokens[opener]!.kind === TokenKind.LeftParenthesis;
  // A line that starts with a word may be a statement, and the call lacks its closer.
  if (next > place && isName && inParentheses) return null;
  const { end } = before.span;
  const { start } = tokens[place]!.span;
  const isDeclared = opener === null || tokens[opener - 2]?.kind === TokenKind.KeywordFunction;
  const unclear = next === place && isName && isWord(before) && !isDeclared;
  const example = exampleOf(tokens, opener);
  return {
    at: tokens[place]!,
    replaces: false,
    name: null,
    insert: createToken({ kind: TokenKind.Comma, lexeme: ",", span: createSourceSpan(end, end) }),
    paste: { start: end.offset, end: end.offset, code: "," },
    code: parserDiagnosticCode.expectedDelimiter,
    span: createSourceSpan(start, start),
    message: unclear
      ? `A ',' or an operator is missing between '${before.lexeme}' and '${following.lexeme}'. ${example} An operator makes one value of two, as in 'score + bonus'.`
      : `A ',' is missing here. ${example}`,
    aroundLine: unclear ? null : ["A ',' is missing here.", ""],
  };
}

/**
 * What stands behind the `}` of a block on its line: the `else` of an `if`, or the next clause of a `switch`. On a line of
 * its own the parser knows them (see `followerHere`).
 */
const BEHIND_A_BLOCK: ReadonlySet<string> = new Set(["else", "case", "default"]);

/**
 * A `}` missing in a block before its `} else` or `} case`: the `}` there closed something inside that block, and the
 * word stands behind a finished statement. The `}` is put in right before that one; `nameBlockByIndentation` says where
 * the indentation shows its place.
 */
function missingBrace(parser: Parser, at: number): Slip | null {
  const { tokens, shared } = parser;
  const closer = at - 1;
  const opener = shared.openers[closer];
  const follower = tokens[at]!;
  if (!BEHIND_A_BLOCK.has(follower.lexeme) || opener === undefined) return null;
  if (tokens[closer]!.kind !== TokenKind.RightBrace) return null;
  const place = lineEnd(parser, closer);
  const { end } = tokens[place - 1]!.span;
  const span = createSourceSpan(end, end);
  const line = tokens[opener]!.span.start.line + 1;
  // Each `}` goes to the innermost open `{`, so one inside may have taken the `}` of this one in place of its own.
  const isOnly = !tokens.slice(opener + 1, closer).some(({ kind }) => kind === TokenKind.LeftBrace);
  return {
    at: tokens[place]!,
    replaces: false,
    name: null,
    insert: createToken({ kind: TokenKind.RightBrace, lexeme: "}", span }),
    paste: { start: end.offset, end: end.offset, code: "}" },
    code: parserDiagnosticCode.expectedRightBrace,
    span,
    message: isOnly
      ? `The '{' on line ${line} lacks its own '}', so the '}' before the '${follower.lexeme}' on line ${follower.span.start.line + 1} closes it. Write its '}' after the last line or value that belongs to it.`
      : `A '}' is missing. Check the block that starts on line ${line} and any block inside it. ${CLOSE_YOURS}`,
    aroundLine: null,
  };
}

function exampleOf(tokens: readonly Token[], opener: number | null): string {
  if (opener === null)
    return "A comma stands between the two names of a loop, as in 'for name, score in scores {'.";
  const { kind } = tokens[opener]!;
  if (kind === TokenKind.LeftBracket)
    return "A comma stands between two parts of a list, as in '[1, 2]'.";
  if (kind === TokenKind.LeftParenthesis)
    return `A comma stands between two parts in parentheses, as in 'greet("Bo", 3)'.`;
  return tokens[opener - 1]?.lexeme === "dict"
    ? `A comma stands between two parts of a dict, as in 'dict{ "tea": 2, "cake": 1 }'.`
    : "A comma stands between two parts of an object, as in '{ size: 1, weight: 4 }'.";
}

/** Whether `opener` is a bracket, or the brace of an object or a dict and not that of a block. */
function isGroup({ tokens, shared }: Parser, opener: number | undefined): opener is number {
  if (opener === undefined) return false;
  const { kind } = tokens[opener]!;
  if (kind === TokenKind.LeftBrace) return shared.literalBraces.has(opener);
  return kind === TokenKind.LeftParenthesis || kind === TokenKind.LeftBracket;
}

/** Where the name that ends with token `last` starts: a word, a text in quotes, or a dict's `[key]`. */
function nameStart({ tokens, shared }: Parser, last: number): number | undefined {
  const token = tokens[last];
  if (token === undefined) return undefined;
  if (isWord(token)) return last;
  if (token.kind === TokenKind.RightBracket) return shared.openers[last];
  if (token.kind !== TokenKind.StringEnd) return undefined;
  const start = tokens[last - 1]?.kind === TokenKind.StringText ? last - 2 : last - 1;
  return tokens[start]?.kind === TokenKind.StringStart ? start : undefined;
}

function startsStatement({ kind, lexeme }: Token): boolean {
  // (an engine name such as `goto` may name a property, whose `=` starts no statement)
  return STATEMENT_WORDS.has(lexeme) && KEYWORD_TOKENS.get(lexeme) === kind;
}

/** Whether `token` can be the last one of a value or a name. */
function endsPart(token: Token): boolean {
  switch (token.kind) {
    case TokenKind.NumberLiteral:
    case TokenKind.StringEnd:
    case TokenKind.RegexLiteral:
    case TokenKind.RightParenthesis:
    case TokenKind.RightBracket:
    case TokenKind.RightBrace:
      return true;
    case TokenKind.KeywordNot:
    case TokenKind.KeywordIn:
    case TokenKind.KeywordAs:
      return false;
    default:
      return isWord(token) && !isBinaryOperatorKind(token.kind);
  }
}

/** The index behind the last token before `index` that is no newline. */
function lineEnd({ tokens, shared }: Parser, index: number): number {
  const before = tokens[index - 1];
  return before?.kind === TokenKind.Newline ? shared.newlineRuns.starts[index - 1]! : index;
}

function pastNewlines({ shared }: Parser, index: number): number {
  return shared.newlineRuns.ends[index] ?? index;
}

function isInserted(token: Token | undefined): boolean {
  return token?.kind === TokenKind.Comma && token.span.start.offset === token.span.end.offset;
}

/** The first index of the ascending `list` whose value is at least `value`. */
export function firstAtLeast<T>(
  list: readonly T[],
  valueOf: (each: T) => number,
  value: number,
): number {
  let low = 0;
  let high = list.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (valueOf(list[middle]!) < value) low = middle + 1;
    else high = middle;
  }
  return low;
}
