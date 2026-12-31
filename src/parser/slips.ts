import type { EnumDeclaration } from "../ast.js";
import type { DiagnosticCode } from "../diagnostic-codes.js";
import type { Diagnostic } from "../diagnostics.js";
import { KEYWORD_TOKENS, STATEMENT_WORDS } from "../language-facts.js";
import type { Parser } from "./statement-parser.js";
import { createSourceSpan, type SourceSpan } from "../source.js";
import { createToken, TokenKind, type Token } from "../token.js";
import { CLOSER_AT_HEAD, type NamedEdit } from "./blocks.js";
import { parserDiagnosticCode } from "./diagnostic-codes.js";
import { COLON_FOR_EQUALS, equalsMessage, orCompare } from "./name-and-value.js";
import {
  isBinaryOperatorKind,
  isExpressionStart,
  isWord,
  CLOSERS,
  CUE_WORDS,
  OPENERS,
  OPENING_TOKENS,
} from "./tokens.js";
import { touchesDot, wordBehindDot } from "./word-behind-dot.js";

/** One token that is missing or stands where another belongs, or a part that belongs nowhere. */
export interface Slip {
  /** The token of the file before which `insert` belongs. */
  readonly at: Token;
  readonly insert: Token | null;
  /** The tokens that the repair leaves out. */
  readonly leavesOut: readonly Token[];
  /** The error that says already what the slip is, or `null`. */
  readonly own: Diagnostic | null;
  /** Whether `message` says it in words of its own, and not in those of `own`. */
  readonly hasWords: boolean;
  /** The error that it may explain, in the reading for which it was offered. */
  readonly explains: Diagnostic;
  /** Where the bracket opens whose closer the error calls missing, or `null` where it does not. */
  readonly closes: number | null;
  /** Where the name before a `:` starts, or `null` without one. */
  readonly name: number | null;
  /** What the repair does to the source, where its line may be shown: `code` in place of what stands from `start` to `end`. */
  readonly paste: { readonly start: number; readonly end: number; readonly code: string };
  readonly code: DiagnosticCode;
  readonly span: SourceSpan;
  /** What it says where the creator's own line is not shown repaired. */
  readonly message: string;
  /** What it says before and after that line where it is shown, or `null` where another repair is as likely. */
  readonly aroundLine: readonly [before: string, after: string] | null;
  /** The edit that it names where it is the one mistake of a project, which compiles with that edit alone, or `null`. */
  readonly named: NamedEdit | null;
}

/**
 * How a reading takes each `}` right behind a head that lacks its `{`: as the `end` of an empty block, as typed for the `{`
 * at the `start` of one, as the end of the block `above`, which leaves the head its error, or as `any` of the first two or
 * one too many before the `{`, whichever comes furthest there. That one stands first, since it explains most files alone.
 */
export const CLOSER_MEANINGS = ["any", "end", "start", "above"] as const;
export type CloserMeaning = (typeof CLOSER_MEANINGS)[number];

/** How one reading takes what may mean more than one thing. */
export interface Meanings {
  readonly closer: CloserMeaning;
  /** Whether a `[` that stands apart may start the first command of a block that lacks its `{` (see `listsBefore`). */
  readonly lists: boolean;
}

/**
 * The slips that may explain `error` in what `parser` read: a closed list. Each is only an offer, which reading on with
 * it proves or not (see `readPastSlips`). A `}` behind a head has one meaning in each reading.
 */
export function slipsAt(parser: Parser, error: Diagnostic, meanings: Meanings): readonly Slip[] {
  return [...slipsInBrackets(parser, error), ...blockSlips(parser, error, meanings)];
}

/** Those of them that stand in a bracket, or between the names of a `for`. */
export function slipsInBrackets(parser: Parser, error: Diagnostic): readonly Slip[] {
  const separators = separatorSlips(parser, error).filter((slip) => !isBehindDot(parser, slip));
  return [...separators, ...partSlips(parser, error)];
}

/** Those, and the `,` before a word behind a number's dot, where it says that a closer may be missing instead (#9047). */
export function slipsBehindDots(parser: Parser, error: Diagnostic): readonly Slip[] {
  const separators = separatorSlips(parser, error).filter(
    (slip) => isOpenComma(parser, slip) || !isBehindDot(parser, slip),
  );
  return [...separators, ...partSlips(parser, error)];
}

function partSlips(parser: Parser, error: Diagnostic): readonly Slip[] {
  const at = tokenOf(parser, error);
  if (at === null) return [];
  return [
    unknownOption(parser, error, at),
    ...missingValue(parser, error, at),
    ...missingCloser(parser, error, at),
  ].filter((slip) => slip !== null);
}

/** Those of them that are a lost `,`, or a `=` for `:`, whose repair the message can show. */
export function separatorSlips(parser: Parser, error: Diagnostic): readonly Slip[] {
  const { tokens } = parser;
  const at = tokenOf(parser, error);
  if (at === null) return [];
  const slips = [equalsForColon(parser, error, at), missingComma(parser, error, at)];
  // `[[1, 2] [3, 4]]`, where the second list was read as an index, and the error stands at its comma.
  const opener = parser.shared.openers[at];
  if (tokens[at]!.kind === TokenKind.Comma && opener !== undefined)
    slips.push(missingComma(parser, error, opener));
  return slips.filter((slip) => slip !== null);
}

/** Whether `slip` is the `,` between a number's dot and a word right behind it. */
const isBehindDot = ({ tokens }: Parser, { at, insert }: Slip): boolean =>
  insert?.kind === TokenKind.Comma && touchesDot(tokens, tokens.indexOf(at));

/** Whether `slip` is one of those whose words leave open that a closer is missing instead (see `wordBehindDot`). */
export const isOpenComma = (parser: Parser, slip: Slip): boolean =>
  slip.aroundLine === null && isBehindDot(parser, slip);

/** The token at which `error` stands, or `null` for the `,` of a pacing, which is right (V30 §37). */
function tokenOf({ tokens, shared }: Parser, error: Diagnostic): number | null {
  let at = firstAtLeast(tokens, ({ span }) => span.start.offset, error.span.start.offset);
  // (a token that an earlier slip put in has no width, and the error stands behind it)
  while (isInserted(tokens[at])) at += 1;
  return shared.pacingCommas.has(at) ? null : at;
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
    leavesOut: [token],
    own: null,
    hasWords: true,
    explains: error,
    closes: null,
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
    named: null,
  };
}

/**
 * A `,` missing before the token `at`, between two parts of a list, an object, a dict, a call, or the parameters of a
 * function, or between the two names of a loop.
 */
function missingComma(parser: Parser, error: Diagnostic, at: number): Slip | null {
  const { tokens, shared } = parser;
  const { code } = error;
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
  const behindDot = wordBehindDot(parser, opener ?? undefined, place);
  return {
    at: tokens[place]!,
    leavesOut: [],
    own: null,
    hasWords: true,
    explains: error,
    closes: null,
    name: null,
    insert: createToken({ kind: TokenKind.Comma, lexeme: ",", span: createSourceSpan(end, end) }),
    paste: { start: end.offset, end: end.offset, code: "," },
    code: parserDiagnosticCode.expectedDelimiter,
    span: createSourceSpan(start, start),
    message:
      behindDot ??
      (unclear
        ? `A ',' or an operator is missing between '${before.lexeme}' and '${following.lexeme}'. ${example} An operator makes one value of two, as in 'score + bonus'.`
        : `A ',' is missing here. ${example}`),
    aroundLine: unclear || behindDot !== null ? null : ["A ',' is missing here.", ""],
    named: null,
  };
}

/**
 * `yes: 1` in `(askBoolean "Ready?", yes: 1)`, an option behind a comma that its command does not have. The error stands
 * at its name, and the command reads on without it.
 */
function unknownOption(parser: Parser, error: Diagnostic, at: number): Slip | null {
  const { tokens, shared } = parser;
  if (!isWord(tokens[at]!) || tokens[at + 1]?.kind !== TokenKind.Colon) return null;
  const comma = lineEnd(parser, at) - 1;
  if (tokens[comma]?.kind !== TokenKind.Comma || shared.pacingCommas.has(comma)) return null;
  const end = parser.endOfValue(at + 2);
  if (end === null) return null;
  return { ...ownSlip(error, tokens[end]!), leavesOut: tokens.slice(comma, end) };
}

/** The errors that say that a value is missing where they stand. */
const VALUE_MISSING: ReadonlySet<string> = new Set([
  parserDiagnosticCode.expectedExpression,
  parserDiagnosticCode.expectedInteractionText,
  parserDiagnosticCode.expectedChoiceOption,
  parserDiagnosticCode.expectedString,
]);

/**
 * A value missing before the token `at` in a bracket, as in `{ size: , weight: 4 }`, read on as if `null` stood there, or
 * `true` behind a name, since a command may take nothing else, as after `async:`.
 */
function missingValue(parser: Parser, error: Diagnostic, at: number): readonly Slip[] {
  if (!VALUE_MISSING.has(error.code)) return [];
  const { tokens } = parser;
  const place = lineEnd(parser, at);
  if (!isGroup(parser, parser.shared.openers[place])) return [];
  const before = tokens[place - 1]!;
  const span = createSourceSpan(before.span.end, before.span.end);
  const slip = ownSlip(error, tokens[place]!);
  const read = [createToken({ kind: TokenKind.KeywordNull, lexeme: "null", span })];
  if (before.kind === TokenKind.Colon)
    read.push(createToken({ kind: TokenKind.KeywordTrue, lexeme: "true", span }));
  return read.map((insert) => ({ ...slip, insert }));
}

/**
 * The closer of the bracket around the token `at`, missing there, at the end of the line above, or before the comma of the
 * part that starts there, or one of another kind in its place. The words name no place for it: `[1, 2[0]` may lack it
 * before the index too.
 */
function missingCloser(parser: Parser, error: Diagnostic, at: number): readonly Slip[] {
  const { tokens, shared } = parser;
  const here = lineEnd(parser, at);
  const line = firstAtLeast(tokens, ({ span }) => span.start.line, tokens[at]!.span.start.line);
  const places = new Set([here, lineEnd(parser, line)]);
  const isName = at > 0 && tokens[at]!.kind === TokenKind.Colon && isWord(tokens[at - 1]!);
  const comma = lineEnd(parser, isName ? at - 1 : at) - 1;
  if (tokens[comma]?.kind === TokenKind.Comma) places.add(comma);
  const slips: Slip[] = [];
  for (const place of places) {
    const opener = shared.openers[place];
    if (place <= 0 || !isGroup(parser, opener)) continue;
    const { kind, lexeme, span: opened } = tokens[opener]!;
    const closer = CLOSERS.get(kind)!;
    const { end } = tokens[place - 1]!.span;
    // (on a line below, its own error would name a line that has no mistake)
    const says = shared.closerReports.get(error)?.opener === opener && place === at;
    const slip: Slip = {
      ...ownSlip(error, tokens[place]!),
      own: says ? error : null,
      hasWords: true,
      closes: opened.start.offset,
      insert: createToken({ ...closer, span: createSourceSpan(end, end) }),
      code: parserDiagnosticCode.expectedDelimiter,
      // (behind a part that is left out, the last token before it ends too early)
      span: says ? error.span : createSourceSpan(end, end),
      message: `The '${lexeme}' on line ${opened.start.line + 1} has no '${closer.lexeme}'. Every '${lexeme}' needs its own '${closer.lexeme}', as in '${BRACKET_EXAMPLES[lexeme]}'.`,
    };
    slips.push(slip);
    const other = tokens[pastNewlines(parser, place)]!;
    if (place === here && OPENERS[other.kind] !== undefined && other.kind !== closer.kind)
      slips.push({
        ...slip,
        at: other,
        own: says && other === tokens[at] ? error : null,
        leavesOut: [other],
        span: other.span,
        // (the source does not tell whether a `}` was typed for the closer or the closer is missing before it)
        message: `The '${lexeme}' on line ${opened.start.line + 1} ends with '${closer.lexeme}', not with '${other.lexeme}'.${other.kind === TokenKind.RightBrace ? ` If this '}' ends a block or an object, the '${closer.lexeme}' is missing before it.` : ""}`,
      });
  }
  return slips;
}

const BRACKET_EXAMPLES: Readonly<Record<string, string>> = {
  "(": "max(1, 2)",
  "[": "[1, 2]",
  "{": "{ size: 1 }",
};

/** Those of them that are the `{` of a block, lost or one too many, or a `}` behind a head without it. */
export function blockSlips(
  parser: Parser,
  error: Diagnostic,
  { closer, lists }: Meanings,
): readonly Slip[] {
  const at = tokenOf(parser, error);
  if (at === null) return [];
  const spare = spareBrace(parser, error, at);
  const list = lists ? (listsBefore(parser)[whereReadingStops(parser, at)] ?? null) : null;
  return [
    ...(list === null ? [] : [braceAt(parser.tokens, error, list)]),
    ...missingBrace(parser, error, at, closer),
    ...(spare === null ? [] : [spare]),
  ];
}

/** The token `at` of an error, or where it is the word of a cue, the one at which the position behind it ends or stops. */
function whereReadingStops(parser: Parser, at: number): number {
  if (!CUE_WORDS.has(parser.tokens[at]!.lexeme)) return at;
  const ahead = parser.speculation(at + 1);
  ahead.parseBlockHead();
  return ahead.current;
}

/** For each token, the `[` around it that `mayStartList`, or else the last one up to it, or `null`. */
export function listsBefore({ tokens, shared }: Parser): readonly (number | null)[] {
  if (shared.listsBefore !== null) return shared.listsBefore;
  const lists: (number | null)[] = [];
  for (const index of tokens.keys()) {
    const own = [shared.openers[index] ?? 0, index].find((at) => mayStartList(tokens, at));
    lists.push(own ?? lists[index - 1] ?? null);
  }
  shared.listsBefore = lists;
  return lists;
}

/**
 * Whether the token `at` is a `[` that stands apart behind what may end a value or a type, so that it may start a list, and
 * with that the first command of a block. Whether a block may start there, the reading with its `{` shows.
 */
function mayStartList(tokens: readonly Token[], at: number): boolean {
  const before = tokens[at - 1];
  const token = tokens[at];
  if (token?.kind !== TokenKind.LeftBracket || before === undefined) return false;
  if (before.span.end.offset === token.span.start.offset) return false;
  // (a word behind a dot is a property, also one with the name of an operator)
  if (tokens[at - 2]?.kind === TokenKind.Dot && isWord(before)) return true;
  return endsPart(before) || before.kind === TokenKind.Question;
}

/**
 * The `{` missing at the end of a head: where the parser says that a block must start, behind the name of a speaker, and
 * before a cue or behind its position. What may stand without a block, as a timer, is no head here.
 */
function missingBrace(
  parser: Parser,
  error: Diagnostic,
  at: number,
  meaning: CloserMeaning,
): readonly Slip[] {
  const { tokens } = parser;
  const here = lineEnd(parser, at);
  const braceAtHead = (place: number) => {
    const brace = braceAt(tokens, error, place);
    const closer = tokens[place]!;
    if (closer.kind !== TokenKind.RightBrace)
      return [
        mayHoldCommand(parser, place)
          ? { ...brace, message: BRACE_BEFORE_COMMAND, named: null }
          : brace,
      ];
    parser.shared.closerHeads.seen = true;
    const end = { ...brace, message: CLOSER_AT_HEAD, named: null };
    const start = { ...end, leavesOut: [closer] };
    const any = [end, start, { ...start, insert: null }];
    const offers = { end: [end], start: [start], any, above: [] };
    return offers[meaning];
  };
  if (error.code === parserDiagnosticCode.expectedBlock) return braceAtHead(here);
  if (here === 0 || !mayBelongAbove(parser, error)) return [];
  const { lexeme } = tokens[at]!;
  if (!CUE_WORDS.has(lexeme)) return braceAtHead(here);
  const end = lexeme === "finish" ? at + 1 : parser.endOfBlockHead(at + 1);
  const own = end === null ? [] : braceAtHead(lineEnd(parser, end));
  return [braceAt(tokens, error, here), ...own];
}

/** Whether `error` stands behind the name of a speaker or at a word of a cue, so that it may be in a block of what is above. */
export function mayBelongAbove(parser: Parser, error: Diagnostic): boolean {
  const { tokens } = parser;
  const at = tokenOf(parser, error);
  if (at === null) return false;
  const before = tokens[lineEnd(parser, at) - 2];
  return before?.kind === TokenKind.KeywordSpeaker || CUE_WORDS.has(tokens[at]!.lexeme);
}

/** Whether what `slip` puts in is a brace, or what it only leaves out. */
export const changesBraces = ({ insert, leavesOut }: Slip): boolean =>
  BRACES.has((insert ?? leavesOut[0])?.kind);

/** Whether `slip` is a brace of a block, put in or left out. */
export const isBrace = (slip: Slip): boolean => slip.closes === null && changesBraces(slip);

/** Whether `slip` is the `{` of a block put in before a list. */
export const isBeforeList = ({ insert, at }: Slip): boolean =>
  insert?.kind === TokenKind.LeftBrace && at.kind === TokenKind.LeftBracket;

const BRACES: ReadonlySet<TokenKind | undefined> = new Set([
  TokenKind.LeftBrace,
  TokenKind.RightBrace,
]);

/** `tokens` with `slips` repaired. */
export function repaired(tokens: readonly Token[], slips: readonly Slip[]): Token[] {
  const slipsBefore = Map.groupBy(slips, ({ at }) => at);
  const leftOut = new Set(slips.flatMap((slip) => slip.leavesOut));
  return tokens.flatMap((token) => {
    const read = leftOut.has(token) ? [] : [token];
    const inserted = slipsBefore.get(token)?.flatMap(({ insert }) => insert ?? []);
    return inserted === undefined ? read : [...inserted, ...read];
  });
}

/**
 * Whether `slip` leaves out a `{` as doubled where the file of `parser` has no other before it: that one is of another
 * slip, whose report tells both.
 */
export function isToldBefore(parser: Parser, { insert, leavesOut: [brace] }: Slip): boolean {
  if (insert !== null || brace?.kind !== TokenKind.LeftBrace) return false;
  const startOf = ({ span }: Token) => span.start.offset;
  const at = firstAtLeast(parser.tokens, startOf, startOf(brace));
  return parser.tokens[lineEnd(parser, at) - 1]?.kind !== TokenKind.LeftBrace;
}

/** The `{` at the token `at`, directly behind the `{` of a block, where no statement starts with one. */
function spareBrace(parser: Parser, error: Diagnostic, at: number): Slip | null {
  const { tokens, shared } = parser;
  const brace = tokens[at]!;
  const before = tokens[lineEnd(parser, at) - 1];
  if (brace.kind !== TokenKind.LeftBrace || before === undefined) return null;
  if (!shared.blockBraces.has(before)) return null;
  return {
    ...ownSlip(error, brace),
    own: null,
    hasWords: true,
    leavesOut: [brace],
    code: parserDiagnosticCode.expectedStatement,
    span: brace.span,
    message:
      "Check the two opening braces. A block starts with one '{', as in 'if true { exit }'. An empty block looks like 'if true { }'.",
    named: {
      start: brace.span.start.offset,
      end: brace.span.end.offset,
      code: "",
      message: `This '{' is one too many. ${BLOCK_EXAMPLE}`,
    },
  };
}

/**
 * What may be wrong with a bracket in the data of `read`, an enum of a file whose braces do not pair, at the first error
 * of the file: at most two changes of one token, the likelier one first. An error above the data or further on than the
 * first token behind the enum offers none, so no change reaches back over a statement that the file completes there.
 */
export function enumSlips(
  { tokens, shared }: Parser,
  error: Diagnostic,
  { entries, span: { end } }: EnumDeclaration,
): readonly Slip[] {
  const startOf = ({ span }: Token) => span.start.offset;
  const { offset } = error.span.start;
  const at = firstAtLeast(tokens, startOf, offset);
  const last = firstAtLeast(tokens, startOf, end.offset) - 1;
  const behind = shared.newlineRuns.ends[last + 1]!;
  if (at > behind || !entries.some(({ data }) => data !== null && data.span.start.offset < offset))
    return [];
  const change = (message: string, place: number, isLeftOut: boolean, isOpener = false): Slip => {
    const token = tokens[place]!;
    const { start } = token.span;
    const span = isLeftOut ? token.span : createSourceSpan(start, start);
    return {
      ...ownSlip(error, token),
      own: null,
      hasWords: true,
      insert: isOpener ? createToken({ kind: TokenKind.LeftBrace, lexeme: "{", span }) : null,
      leavesOut: isLeftOut ? [token] : [],
      code: parserDiagnosticCode.expectedDelimiter,
      span: token.span,
      message,
    };
  };
  const { kind } = tokens[at]!;
  if (kind === TokenKind.Colon && at > 1 && isWord(tokens[at - 1]!)) {
    const before = tokens[at - 2]!.kind;
    const isOther = before === TokenKind.LeftBracket || before === TokenKind.LeftParenthesis;
    const isNext = before === TokenKind.Comma && tokens[at - 3]?.kind === TokenKind.RightBrace;
    return [
      ...(isOther ? [change(OBJECT_OPENER, at - 2, true, true)] : []),
      change(OBJECT_OPENER, at - 1, false, true),
      ...(isNext ? [change(BRACE_BEFORE_FIELD, at - 3, true)] : []),
    ];
  }
  if (kind === TokenKind.LeftBrace && tokens[at - 1]?.kind === TokenKind.LeftBrace)
    return [change(SECOND_OPENER, at, true)];
  if (at < last && (kind === TokenKind.RightBracket || kind === TokenKind.RightParenthesis))
    return [change(CLOSER_IN_DATA, at, true)];
  const goesOn = at === behind && (kind === TokenKind.Comma || isWord(tokens[at]!));
  if (!goesOn || tokens[last]!.kind !== TokenKind.RightBrace || entries.at(-1)!.data === null)
    return [];
  const spare = change(CLOSER_AFTER_ENTRY, last, true);
  // (where the `}` before it stands on a line above, either may be the one too many)
  const above = tokens[last - 1]!;
  if (above.kind !== TokenKind.Newline) return [spare];
  const { start } = tokens[shared.newlineRuns.starts[last - 1]! - 1]!.span;
  return [{ ...spare, span: createSourceSpan(start, end) }];
}

const OBJECT_OPENER =
  "Check the opening brace of this object. Write its fields between braces, as in 'info: { score: 1 }'.";
const BRACE_BEFORE_FIELD =
  "Check the braces before this field, as in 'info: { score: 1 }, level: 2'.";
const SECOND_OPENER =
  "Check the two opening braces. Each entry takes one object, as in 'calm { level: 1 }'.";
const CLOSER_IN_DATA = "Check the brackets in this entry's data, as in 'calm { level: 1 }'.";
const CLOSER_AFTER_ENTRY =
  "Check the closing braces after this entry. An entry can be followed by a comma or a new line, as in 'calm { level: 1 }, angry'.";

const BLOCK_EXAMPLE = `A block starts with one '{' and ends with one '}', as in 'if score > 3 { say "Yes" }'.`;
const BRACE_BEFORE_COMMAND = `A '{' is missing on the line that starts this block, before the block's first command, as in 'if score > 3 { (say "Yes").remove() }'.`;

/**
 * Whether a bracket on the line before token `end`, read as a call or an index of the head there, may start the first
 * command of its block instead, as in `if late (clock).stop()`. `if names [0].startsWith("a")` reads no differently.
 */
function mayHoldCommand({ tokens, shared }: Parser, end: number): boolean {
  for (let at = end - 1; at > 0 && tokens[at]!.kind !== TokenKind.Newline; at -= 1) {
    if (OPENERS[tokens[at]!.kind] !== undefined) at = shared.openers[at] ?? 0;
    if (shared.bracketsApart.has(at)) return true;
  }
  return false;
}

/** The `{` that belongs before the token `place`, at the end of a line or before the first statement of its block. */
function braceAt(tokens: readonly Token[], error: Diagnostic, place: number): Slip {
  const { end } = tokens[place - 1]!.span;
  const span = createSourceSpan(end, end);
  return {
    ...ownSlip(error, tokens[place]!),
    own: null,
    hasWords: true,
    insert: createToken({ kind: TokenKind.LeftBrace, lexeme: "{", span }),
    code: parserDiagnosticCode.expectedBlock,
    span,
    message: `Expected '{' to start the block. ${BLOCK_EXAMPLE}`,
    named: {
      start: end.offset,
      end: end.offset,
      code: "{",
      message: `A '{' is missing here. ${BLOCK_EXAMPLE}`,
    },
  };
}

/** A slip before the token `at` that `error` names already, whose line is not shown. */
function ownSlip(error: Diagnostic, at: Token): Slip {
  const { code, message, span } = error;
  const { offset } = at.span.start;
  return {
    at,
    insert: null,
    leavesOut: [],
    own: error,
    hasWords: false,
    explains: error,
    closes: null,
    name: null,
    paste: { start: offset, end: offset, code: "" },
    // EVIDENCE: invariant: an error of the parser has a code of `DiagnosticCode`.
    code: code as DiagnosticCode,
    span,
    message,
    aroundLine: null,
    named: null,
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
export function isGroup({ tokens, shared }: Parser, opener: number | undefined): opener is number {
  if (opener === undefined) return false;
  const { kind } = tokens[opener]!;
  if (kind === TokenKind.LeftBrace) return shared.partGroups.has(opener);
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
export function lineEnd({ tokens, shared }: Parser, index: number): number {
  const before = tokens[index - 1];
  return before?.kind === TokenKind.Newline ? shared.newlineRuns.starts[index - 1]! : index;
}

function pastNewlines({ shared }: Parser, index: number): number {
  return shared.newlineRuns.ends[index] ?? index;
}

/** Whether a slip put `token` in. */
export function isInserted(token: Token | undefined): boolean {
  return INSERTED.has(token?.kind) && token!.span.start.offset === token!.span.end.offset;
}

const INSERTED: ReadonlySet<TokenKind | undefined> = new Set([
  TokenKind.LeftBrace,
  TokenKind.Comma,
  TokenKind.KeywordNull,
  TokenKind.KeywordTrue,
  TokenKind.RightParenthesis,
  TokenKind.RightBracket,
  TokenKind.RightBrace,
]);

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
