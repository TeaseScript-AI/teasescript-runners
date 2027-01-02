import { createDiagnostic, DiagnosticSeverity, type Diagnostic } from "../diagnostics.js";
import { FOREIGN_FORMS, type RESERVED_WORDS, STATEMENT_WORDS } from "../language-facts.js";
import type { ParseResult } from "../parser.js";
import type { Parser } from "./statement-parser.js";
import { createSourceSpan, type SourceSpan } from "../source.js";
import { TokenKind, type Token } from "../token.js";
import { parserDiagnosticCode } from "./diagnostic-codes.js";
import type { EqualsRule } from "./name-and-value.js";
import type { ScriptRepair } from "./slip-reading.js";
import { statementEndMessage } from "./statement-end.js";
import { isAssignmentOperator, isBinaryOperatorKind, isWord } from "./tokens.js";

/**
 * Whether what stands here follows the block being read: `certain`, as an `else` follows the block of its `if`, or a
 * `word` that does unless the parser reads it as the start of a statement, as it does with `case` in `case = 2`.
 */
export type AtFollower = (parser: Parser) => "certain" | "word" | null;

/** What the braces of a file tell, paired without its `(` and `[`, so that a `)` forgotten on the way changes nothing. */
export interface Braces {
  /** The first `{` that no `}` closes. */
  readonly unclosed: Token | undefined;
  /** Whether a `}` closes no `{`. */
  readonly stray: boolean;
  /** For each `{`, the one after it. */
  readonly next: ReadonlyMap<Token, Token>;
  /** Where each `{` and its `}` stand. */
  readonly closers: ReadonlyMap<number, number>;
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

/** What is told of a `}` behind a head that lacks its `{`: which one is meant, no reading shows. */
export const CLOSER_AT_HEAD =
  "Expected '{' to start the block. Check which block this '}' closes. A block can be empty, as in 'if true { }', or contain commands, as in 'if true { exit }'.";

/** The words that start a statement or a clause, where the search for a block's `{` ends: a `{` after one is its own. */
const STARTING_WORDS: ReadonlySet<string> = new Set([
  ...STATEMENT_WORDS,
  ...[...FOREIGN_FORMS].flatMap(([word, { statement }]) => (statement === undefined ? [] : [word])),
  ...(["else", "case", "default"] satisfies (keyof typeof RESERVED_WORDS)[]),
]);

/**
 * Goes to the `{` of the block that must start here. What stands before it is reported, with `missing` unless it is one
 * of `WORDS_BEFORE_A_BLOCK`, a `}` on the line or a slip that `statementEndMessage` knows, and the block is still read.
 * Without a `{` that can be the block's, reports that and stays. With `onItsLine`, the `{` may not open the next line, so
 * such a word above one is not the slip.
 */
export function findBlock(
  parser: Parser,
  missing: string | EqualsRule,
  onItsLine = false,
): boolean {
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
  const isAtCloser =
    parser.check(TokenKind.RightBrace) && parser.previous().kind !== TokenKind.Newline;
  parser.reportPartEnd(
    parserDiagnosticCode.expectedBlock,
    known ?? (isAtCloser ? CLOSER_AT_HEAD : missing),
  );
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
export function stringEnd(tokens: readonly Token[], start: number): number | undefined {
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

/** Reports the `}` missing before the follower here. */
export function reportMissingBeforeFollower(parser: Parser, leftBrace: Token): void {
  const word = parser.peek().lexeme;
  const line = lineOf(leftBrace);
  const certain = isLastBrace(parser, leftBrace);
  const says = `The block that starts on line ${line} has no '}' before this '${word}'.`;
  parser.reportToken(
    parserDiagnosticCode.expectedStatement,
    certain
      ? `${says} Every '{' needs its own '}', as in 'if true { exit }'.`
      : `Check the block that starts on line ${line} and any block inside it. A '}' is missing before this '${word}'. ${CLOSE_YOURS}`,
    parser.peek(),
  );
  const { shared, diagnostics } = parser;
  if (certain)
    shared.sureBlocks.set(
      diagnostics.at(-1)!,
      `${says} Write '}' on a line of its own before '${word}'.`,
    );
  else shared.unsureBlocks.add(diagnostics.at(-1)!);
}

/**
 * Reports a block or switch that starts at `start` and is still open at the end of the file. A switch whose `{` is
 * missing as well has no `leftBrace`.
 */
export function reportOpenAtEnd(
  parser: Parser,
  what: "block" | "switch",
  start: Token,
  leftBrace: Token | null,
): void {
  const line = lineOf(start);
  const certain = leftBrace !== null && isLastBrace(parser, leftBrace);
  parser.reportInsertion(
    parserDiagnosticCode.expectedRightBrace,
    certain
      ? `The ${what} that starts on line ${line} is still open at the end of the file. Write its '}' after the last line that belongs to the ${what}.`
      : `A '}' is missing. Check the ${what} that starts on line ${line} and any block inside it. ${CLOSE_YOURS}`,
  );
  parser.shared.openAtEnd.set(parser.diagnostics.at(-1)!, start);
  if (!certain) parser.shared.unsureBlocks.add(parser.diagnostics.at(-1)!);
}

/**
 * Whether no other `{` stands between `leftBrace` and here. Each `}` goes to the innermost open block, so a block inside
 * may have taken the `}` of this one in place of its own; only without one is it certain which block lacks it.
 */
function isLastBrace(parser: Parser, leftBrace: Token): boolean {
  const next = bracesOf(parser).next.get(leftBrace);
  return next === undefined || next.span.start.offset >= parser.peek().span.start.offset;
}

export function bracesOf({ shared, tokens }: Parser): Braces {
  if (shared.braces === null) {
    const open: number[] = [];
    const next = new Map<Token, Token>();
    const closers = new Map<number, number>();
    let last: Token | undefined;
    let stray = false;
    for (const [index, token] of tokens.entries()) {
      if (token.kind === TokenKind.RightBrace) {
        const opener = open.pop();
        if (opener === undefined) stray = true;
        else closers.set(opener, index);
      }
      if (token.kind !== TokenKind.LeftBrace) continue;
      open.push(index);
      if (last !== undefined) next.set(last, token);
      last = token;
    }
    shared.braces = { unclosed: tokens[open[0]!], stray, next, closers };
  }
  return shared.braces;
}

/** A `{` without its `}`, which belongs before token `before`. */
interface LostBrace {
  readonly leftBrace: Token;
  readonly before: number;
}

/** The one block of a file that lacks its `}` by the indentation. */
interface IndentedLoss {
  readonly leftBrace: Token;
  /** The index behind the last token of the block. */
  readonly after: number;
  /** The line below which the `}` belongs, counted from 0. */
  readonly line: number;
  readonly message: string;
}

/** A block that is open where `lostBrace` stands. */
interface OpenBlock {
  readonly leftBrace: Token;
  /** The column at which the line of its `{` starts. */
  readonly column: number;
  /** The column of its own lines, once one that starts there is met. */
  body: number | undefined;
  hasLines: boolean;
  /** How many `(` and `[` are open around it, up to the block outside. */
  readonly groups: number;
}

/**
 * The block that lacks its `}` if the indentation is right, as `lostBrace` reads it with `mayGoOn`, and the words that
 * say so. Whether the script is right with a `}` there is for the compiler to prove.
 */
function lossByIndentation(
  parser: Parser,
  { statementRanges }: ParseResult,
  comments: readonly SourceSpan[],
  mayGoOn: typeof mayGoOnHere,
): IndentedLoss | null {
  const { source } = parser.shared;
  // (without a source the lexer had an error: a quote that is lost hides braces, or shows some that stand in a text)
  if (source === null) return null;
  const { unclosed, stray } = bracesOf(parser);
  const { tokens } = parser;
  if (unclosed === undefined || stray) return null;
  const { offset } = unclosed.span.start;
  // (the statement of the file: those inside it that hold the brace, or stand before it, start further on)
  let start = offset;
  for (const { kind, start: from, end } of statementRanges)
    if (kind === "statement" && end > offset) start = Math.min(start, from);
  const from = tokens.findIndex(({ span }) => span.start.offset === start);
  const lost = lostBrace(tokens, from, source, mayGoOn);
  if (lost === null) return null;
  const { leftBrace, before } = lost;
  let after = before;
  while (tokens[after - 1]!.kind === TokenKind.Newline) after -= 1;
  const place = tokens[after - 1]!.span.end;
  // (a comment that starts on that line may end further down)
  let { line } = place;
  for (const comment of comments)
    if (comment.start.offset >= place.offset && comment.start.line === line)
      ({ line } = comment.end);
  const message = `A '}' is missing. If the indentation is right, close the '{' on line ${lineOf(leftBrace)} with a '}' on a line of its own below line ${line + 1}.`;
  return { leftBrace, after, line, message };
}

/** What stands behind the `}` of a block on its line: the `else` of an `if`, or the next clause of a `switch`. */
const BEHIND_A_BLOCK: ReadonlySet<string> = new Set(["else", "case", "default"]);

/**
 * The script with the lost `}` put in, and what its errors say where the compiler accepts it, which nothing less proves. A
 * file's one error on `sureBlocks` names the line above its word (#9088). The indentation names the block where an error
 * leaves open which one lacks its `}` (#8114, #9032), or a file's one error stands at a word of `BEHIND_A_BLOCK` behind a
 * `}`, which may have closed a block inside in place of its own (#8565).
 */
export function repairLostBrace(
  parser: Parser,
  source: string,
  result: ParseResult,
  comments: readonly SourceSpan[],
): ScriptRepair | null {
  const { tokens } = parser;
  const errors = result.diagnostics.filter(({ severity }) => severity === DiagnosticSeverity.Error);
  const unsure = errors.filter((each) => parser.shared.unsureBlocks.has(each));
  const [error] = unsure.length === 0 ? errors : unsure;
  if (error === undefined || unsure.length > 1) return null;
  const open = unsure.length === 1;
  if (!open && errors.length > 1) return null;
  const sure = parser.shared.sureBlocks.get(error);
  if (sure !== undefined) return repairAbove(source, error, sure);
  if (!open && !standsBehindBlock(tokens, error)) return null;
  // (the tokens do not tell for certain that a line goes on: `counts.in` ends a statement)
  const loss = lossByIndentation(parser, result, comments, open ? mayGoOnHere : () => false);
  if (loss === null) return null;
  const { leftBrace, after, line, message } = loss;
  // (an object, a dict, or the properties of a speaker, and no block)
  if (!open && mayStartLiteral(parser, tokens.indexOf(leftBrace))) return null;
  // Each line, and behind it what ends it.
  const parts = source.split(/(\r?\n)/u);
  parts.splice(2 * line + 1, 0, parts[2 * line + 1] ?? "\n", "}");
  const { end } = tokens[after - 1]!.span;
  const named = open
    ? Object.freeze({ ...error, message })
    : createDiagnostic(
        DiagnosticSeverity.Error,
        parserDiagnosticCode.expectedRightBrace,
        message,
        createSourceSpan(end, end),
      );
  return {
    source: parts.join(""),
    // (an error that the lost `}` alone causes stands beside it as it is)
    shown: new Map(errors.map((each) => [each, each === error ? named : each])),
    // (a word behind a `}` may be the mistake itself, with no `}` lost)
    standsAlone: !open,
  };
}

/** An edit that puts `code` in place of what stands from offset `start` to `end`, and what an error says that names it. */
export interface NamedEdit {
  readonly start: number;
  readonly end: number;
  readonly code: string;
  readonly message: string;
}

/** The script with `edit` made, which `error` names where the project, with no other error, compiles with that alone. */
export function repairAlone(
  source: string,
  error: Diagnostic,
  { start, end, code, message }: NamedEdit,
): ScriptRepair {
  return {
    source: source.slice(0, start) + code + source.slice(end),
    shown: new Map([[error, Object.freeze({ ...error, message })]]),
    standsAlone: true,
  };
}

/** The script with its one error, a type in the spelling before ADR 0029, written anew, where no comment would be lost. */
export function repairOldType(
  parser: Parser,
  source: string,
  diagnostics: readonly Diagnostic[],
  comments: readonly SourceSpan[],
): ScriptRepair | null {
  const [error] = diagnostics;
  const code = error && parser.shared.oldTypes.get(error);
  if (error === undefined || code === undefined) return null;
  const start = error.span.start.offset;
  const end = error.span.end.offset;
  if (comments.some((each) => each.start.offset >= start && each.end.offset <= end)) return null;
  const message = `Write this type as '${code}'. ${error.message}`;
  return repairAlone(source, error, { start, end, code, message });
}

/** The script with a `}` on a line of its own above the word at `error`, or `null` where that does not start its line. */
function repairAbove(source: string, error: Diagnostic, message: string): ScriptRepair | null {
  const { offset } = error.span.start;
  const start = source.lastIndexOf("\n", offset - 1) + 1;
  if (source.slice(start, offset).trim() !== "") return null;
  const code = source[start - 2] === "\r" ? "}\r\n" : "}\n";
  return repairAlone(source, error, { start, end: start, code, message });
}

/** Whether `error` stands at a word of `BEHIND_A_BLOCK` behind a `}`. */
function standsBehindBlock(tokens: readonly Token[], error: Diagnostic): boolean {
  const { offset } = error.span.start;
  const at = tokens.findIndex(({ span }) => span.start.offset >= offset);
  return tokens[at - 1]?.kind === TokenKind.RightBrace && BEHIND_A_BLOCK.has(tokens[at]!.lexeme);
}

/**
 * The block that the first line standing no deeper than it has left, in the statement of the file from token `from`.
 * `null` where a second block lacks its `}`, or a line speaks against this one: it has no deeper line, a line of the
 * statement stands elsewhere than its block says or mixes tabs and spaces otherwise, or one below the statement stands
 * deeper than the file's own lines.
 */
function lostBrace(
  tokens: readonly Token[],
  from: number,
  source: string,
  /** Whether a line outside `(` and `[` may go on from the one above, which is enough to let it stand at another column. */
  mayGoOn: typeof mayGoOnHere,
): LostBrace | null {
  const outer = tokens.find(({ kind }) => kind !== TokenKind.Newline)!.span.start.column;
  const open: OpenBlock[] = [];
  let lost: { readonly block: OpenBlock; readonly before: number } | null = null;
  /** Whether the statement has ended below the lost block. */
  let ended = false;
  let groups = 0;
  let deepest = "";
  let lineColumn = outer;
  let previous: Token | null = null;
  for (let index = from; index < tokens.length; index += 1) {
    const token = tokens[index]!;
    const { kind } = token;
    if (kind === TokenKind.Newline) continue;
    const { offset, column } = token.span.start;
    const atEnd = kind === TokenKind.EndOfFile;
    if (atEnd || index === from || tokens[index - 1]!.kind === TokenKind.Newline) {
      const closes = kind === TokenKind.RightBrace;
      let block = open.at(-1);
      if (
        lost === null &&
        block !== undefined &&
        (atEnd || column < block.column || (column === block.column && !closes))
      ) {
        if (!block.hasLines) return null;
        lost = { block, before: index };
        ({ groups } = block);
        open.pop();
        block = open.at(-1);
      }
      if (atEnd) break;
      if (!ended) {
        // (a tab has no width of its own, so of two indentations one must begin with the other, V30 §8)
        const indentation = source.slice(offset - column, offset);
        if (indentation.startsWith(deepest)) deepest = indentation;
        else if (!deepest.startsWith(indentation)) return null;
      }
      const goesOn = groups > 0 || mayGoOn(previous, token);
      if (block === undefined) {
        // (`goesOn` also decides where the statement ends, past which no column inside a block is read any more, so a
        // stricter answer can name a block that a line further down speaks against)
        if (lost !== null && index > lost.before && !goesOn && kind !== TokenKind.KeywordElse)
          ended = true;
        if (!goesOn && (ended ? column > outer : column !== outer)) return null;
      } else if (!ended) {
        const { body } = block;
        if (closes ? column !== block.column : column <= block.column) return null;
        if (!closes && !goesOn && column !== (body ?? column)) return null;
      }
      if (block !== undefined && !closes) {
        block.hasLines = true;
        if (!goesOn) block.body ??= column;
      }
      lineColumn = column;
    }
    if (kind === TokenKind.LeftParenthesis || kind === TokenKind.LeftBracket) groups += 1;
    else if (kind === TokenKind.RightParenthesis || kind === TokenKind.RightBracket)
      groups = Math.max(0, groups - 1);
    else if (kind === TokenKind.LeftBrace) {
      open.push({ leftBrace: token, column: lineColumn, body: undefined, hasLines: false, groups });
      groups = 0;
    } else if (kind === TokenKind.RightBrace) ({ groups } = open.pop() ?? { groups: 0 });
    previous = token;
  }
  if (lost === null || open.length > 0) return null;
  const { block, before } = lost;
  return { leftBrace: block.leftBrace, before };
}

/**
 * Whether, by these two tokens alone, a line that starts with `token` may go on from the line above it, which ends with
 * `previous`. `say counts.in` is complete, yet the next statement passes this test too and need not align with the other
 * statements in its block (#9013).
 */
function mayGoOnHere(previous: Token | null, token: Token): boolean {
  return (
    token.kind === TokenKind.RightParenthesis ||
    token.kind === TokenKind.RightBracket ||
    joinsLines(token) ||
    (previous !== null && joinsLines(previous))
  );
}

/** Whether a statement may go on over the line break before or after `token`. */
function joinsLines(token: Token): boolean {
  switch (token.kind) {
    case TokenKind.Comma:
    case TokenKind.Dot:
    case TokenKind.Colon:
    case TokenKind.Question:
    case TokenKind.KeywordIn:
    case TokenKind.KeywordNot:
      return true;
    default:
      return isBinaryOperatorKind(token.kind) || isAssignmentOperator(token);
  }
}

function lineOf(token: Token): number {
  return token.span.start.line + 1;
}
