import type { Diagnostic } from "../diagnostics.js";
import { FOREIGN_FORMS, type RESERVED_WORDS, STATEMENT_WORDS } from "../language-facts.js";
import type { ParseResult, Parser } from "../parser.js";
import { createSourceSpan, type SourceSpan } from "../source.js";
import { createToken, TokenKind, type Token } from "../token.js";
import { parserDiagnosticCode } from "./diagnostic-codes.js";
import type { EqualsRule } from "./name-and-value.js";
import { statementEndMessage } from "./statement-end.js";
import { isAssignmentOperator, isBinaryOperatorKind, isWord } from "./tokens.js";

/**
 * Whether what stands here follows the block being read: `certain`, as an `else` follows the block of its `if`, or a
 * `word` that does unless the parser reads it as the start of a statement, as it does with `case` in `case = 2`.
 */
export type AtFollower = (parser: Parser) => "certain" | "word" | null;

/** What the braces of a file tell, paired without its `(` and `[`, so that a `)` forgotten on the way changes nothing. */
export interface Braces {
  /** Each `{` that no `}` closes, in order. */
  readonly unclosed: readonly Token[];
  /** Whether a `}` closes no `{`. */
  readonly stray: boolean;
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
export const CLOSE_YOURS =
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
  parser.reportPartEnd(parserDiagnosticCode.expectedBlock, known ?? missing);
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
  const [unclosed] = bracesOf(parser).unclosed;
  return unclosed !== undefined && unclosed.span.start.offset <= leftBrace.span.start.offset
    ? follower
    : null;
}

/** Reports the `}` missing before the follower here. */
export function reportMissingBeforeFollower(parser: Parser, leftBrace: Token): void {
  const word = parser.peek().lexeme;
  const line = lineOf(leftBrace);
  const certain = isLastBrace(parser, leftBrace);
  parser.reportToken(
    parserDiagnosticCode.expectedStatement,
    certain
      ? `The block that starts on line ${line} has no '}' before this '${word}'. Write '}' on a line of its own before '${word}'.`
      : `Check the block that starts on line ${line} and any block inside it. A '}' is missing before this '${word}'. ${CLOSE_YOURS}`,
    parser.peek(),
  );
  if (!certain) parser.shared.unsureBlocks.add(parser.diagnostics.at(-1)!);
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
    const open: Token[] = [];
    const next = new Map<Token, Token>();
    let last: Token | undefined;
    let stray = false;
    for (const token of tokens) {
      if (token.kind === TokenKind.RightBrace && open.pop() === undefined) stray = true;
      if (token.kind !== TokenKind.LeftBrace) continue;
      open.push(token);
      if (last !== undefined) next.set(last, token);
      last = token;
    }
    shared.braces = { unclosed: open, stray, next };
  }
  return shared.braces;
}

/**
 * What naming a block by the indentation may cost in all, however many blocks the file has: 1 for each token of the
 * file, and `PROOF_COST` for each one of the statement read again as proof, which takes about that much longer.
 */
const INDENTATION_WORK = 400_000;
const PROOF_COST = 16;

/** A `{` without its `}`, which belongs before token `before`; the statement around it ends before token `end`. */
interface LostBrace {
  readonly leftBrace: Token;
  readonly before: number;
  readonly end: number;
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
  /** The first word of the statement that it belongs to, or the `function` behind that, as in `global function f {`. */
  readonly head: TokenKind | undefined;
  readonly inFunction: boolean;
  readonly inLoop: boolean;
}

/**
 * The diagnostics of a file's parse, in which the error that leaves open which block lacks its `}` names the one
 * that the indentation shows, and says that it rests on that. They stay as they are where anything speaks
 * against that block. `reads` tells whether tokens read as statements without an error.
 */
export function nameBlockByIndentation(
  parser: Parser,
  { diagnostics, statementRanges }: ParseResult,
  comments: readonly SourceSpan[],
  reads: (tokens: Token[]) => boolean,
): readonly Diagnostic[] {
  const { source, unsureBlocks } = parser.shared;
  const unsure = diagnostics.filter((each) => unsureBlocks.has(each));
  // (without a source the lexer had an error: a quote that is lost hides braces, or shows some that stand in a text)
  if (unsure.length !== 1 || source === null) return diagnostics;
  const {
    unclosed: [unclosed],
    stray,
  } = bracesOf(parser);
  const { tokens } = parser;
  const work = INDENTATION_WORK - tokens.length;
  if (unclosed === undefined || stray || work < 0) return diagnostics;
  const { offset } = unclosed.span.start;
  // (the statement of the file: those inside it that hold the brace, or stand before it, start further on)
  let start = offset;
  const statements = new Set<number>();
  for (const range of statementRanges) {
    if (range.kind !== "statement") continue;
    statements.add(range.start);
    if (range.end > offset) start = Math.min(start, range.start);
  }
  const from = tokens.findIndex(({ span }) => span.start.offset === start);
  const lost = lostBrace(tokens, from, source, statements);
  if (lost === null || PROOF_COST * (lost.end - from) > work) return diagnostics;
  const { leftBrace, before, end } = lost;
  let after = before;
  while (tokens[after - 1]!.kind === TokenKind.Newline) after -= 1;
  const place = tokens[after - 1]!.span.end;
  const span = createSourceSpan(place, place);
  const proved = reads([
    ...tokens.slice(from, after),
    createToken({ kind: TokenKind.Newline, lexeme: "\n", span }),
    createToken({ kind: TokenKind.RightBrace, lexeme: "}", span }),
    ...tokens.slice(after, end),
    tokens.at(-1)!,
  ]);
  if (!proved) return diagnostics;
  // (a comment that starts on that line may end further down)
  let { line } = place;
  for (const comment of comments)
    if (comment.start.offset >= place.offset && comment.start.line === line)
      ({ line } = comment.end);
  const message = `A '}' is missing. If the indentation is right, close the '{' on line ${lineOf(leftBrace)} with a '}' on a line of its own below line ${line + 1}.`;
  return Object.freeze(
    diagnostics.map((each) => (each === unsure[0] ? Object.freeze({ ...each, message }) : each)),
  );
}

/**
 * The block that the first line standing no deeper than it has left, in the statement of the file from token `from`.
 * `null` where a second block lacks its `}`, or a line speaks against this one: it has no deeper line, a line of the
 * statement stands elsewhere than its block says or mixes tabs and spaces otherwise, one below the statement stands
 * deeper than the file's own lines, or a `return`, `break` or `continue` would stand outside a function or loop.
 */
function lostBrace(
  tokens: readonly Token[],
  from: number,
  source: string,
  statements: ReadonlySet<number>,
): LostBrace | null {
  const outer = tokens.find(({ kind }) => kind !== TokenKind.Newline)!.span.start.column;
  const open: OpenBlock[] = [];
  let lost: { readonly block: OpenBlock; readonly before: number } | null = null;
  let end: number | null = null;
  let groups = 0;
  let head: TokenKind | undefined;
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
      if (end === null) {
        // (a tab has no width of its own, so of two indentations one must begin with the other, V30 §8)
        const indentation = source.slice(offset - column, offset);
        if (indentation.startsWith(deepest)) deepest = indentation;
        else if (!deepest.startsWith(indentation)) return null;
      }
      const goesOn = groups > 0 || goesOnHere(previous, token);
      if (block === undefined) {
        if (lost !== null && index > lost.before && !goesOn && kind !== TokenKind.KeywordElse)
          end ??= index;
        if (!goesOn && (end === null ? column !== outer : column > outer)) return null;
      } else if (end === null) {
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
    const block = open.at(-1);
    if (statements.has(offset)) {
      head = kind;
      if (
        kind === TokenKind.KeywordReturn
          ? !block?.inFunction
          : (kind === TokenKind.KeywordBreak || kind === TokenKind.KeywordContinue) &&
            !block?.inLoop
      )
        return null;
    } else if (
      kind === TokenKind.KeywordFunction &&
      previous !== null &&
      statements.has(previous.span.start.offset)
    )
      head = kind;
    if (kind === TokenKind.LeftParenthesis || kind === TokenKind.LeftBracket) groups += 1;
    else if (kind === TokenKind.RightParenthesis || kind === TokenKind.RightBracket)
      groups = Math.max(0, groups - 1);
    else if (kind === TokenKind.LeftBrace) {
      open.push({
        leftBrace: token,
        column: lineColumn,
        body: undefined,
        hasLines: false,
        groups,
        head,
        inFunction: head === TokenKind.KeywordFunction || block?.inFunction === true,
        inLoop: (head !== undefined && LOOPS.has(head)) || block?.inLoop === true,
      });
      groups = 0;
    } else if (kind === TokenKind.RightBrace)
      ({ groups, head } = open.pop() ?? { groups: 0, head });
    previous = token;
  }
  if (lost === null || open.length > 0) return null;
  const { block, before } = lost;
  return { leftBrace: block.leftBrace, before, end: end ?? tokens.length - 1 };
}

const LOOPS: ReadonlySet<TokenKind> = new Set([
  TokenKind.KeywordRepeat,
  TokenKind.KeywordFor,
  TokenKind.KeywordWhile,
]);

/** Whether a line that starts with `token` may go on from the line above it, which ends with `previous`. */
function goesOnHere(previous: Token | null, token: Token): boolean {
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
