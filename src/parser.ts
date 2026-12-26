import { parseChild, runParse, type ParseTask } from "./parse-continuation.js";
import type {
  AssignmentStatement,
  AssignmentTarget,
  BinaryExpression,
  Block,
  CallArgument,
  CallExpression,
  DurationLiteral,
  Expression,
  ExpressionStatement,
  Identifier,
  NamedArgument,
  PositionalArgument,
  Program,
  PropertyAccessExpression,
  RangeExpression,
  PlayMediaStatement,
  NumberLiteral,
  Statement,
  StringLiteral,
  StringText,
  TimerParts,
  UnaryExpression,
} from "./ast.js";
import { createDiagnostic, DiagnosticSeverity, type Diagnostic } from "./diagnostics.js";
import { DiagnosticLog, type DiagnosticSegment } from "./parser/diagnostic-log.js";
import {
  COMMANDS,
  commandFacts,
  FOREIGN_FORMS,
  isAsk,
  isCommand,
  protectedNameMessage,
  RESERVED_WORDS,
  STATEMENT_WORDS,
  TEASESCRIPT_PROTECTED_NAMES,
  type ForeignForm,
  type StatementTokenKind,
  type StatementCommand,
  type ValueCommand,
} from "./language-facts.js";
import { type FailedReading, failedReading, mayMissQuote } from "./lexer-open-text.js";
import { lex, lexWithEndedTexts, type LexResult } from "./lexer.js";
import {
  HEADER_LINE_MESSAGE,
  readMisplacedHeader,
  readScriptHeader,
  type ScriptHeader,
} from "./script-header.js";
import { createSourcePosition, createSourceSpan, type SourceSpan } from "./source.js";
import { TokenKind, type Token } from "./token.js";
import {
  findBlock,
  followerHere,
  nameBlockByIndentation,
  reportMissingBeforeFollower,
  reportOpenAtEnd,
  type AtFollower,
  type Braces,
} from "./parser/blocks.js";
import { parserDiagnosticCode } from "./parser/diagnostic-codes.js";
import { withoutClosedBrackets, type CloserReport } from "./parser/closed-brackets.js";
import { nonFiniteDiagnostics } from "./parser/finite-literals.js";
import {
  copySpan,
  delimiterClosers,
  isAssignmentOperator,
  isBinaryOperatorKind,
  isComparisonKind,
  isExpressionStart,
  OPENERS,
  OPENING_TOKENS,
  OPERAND_STARTS,
  isWord,
  PRESENTATION_MODES,
  spanFrom,
  withSmallLetter,
} from "./parser/tokens.js";
import { parseSayParts, parseSayValue, parseSpeakerStatement } from "./parser/say.js";
import { parseAskImageForm, parseInteractionExpression } from "./parser/asks.js";
import {
  parseExportTextStatement,
  parseImportTextExpression,
  parseShowButtonParts,
  parseShowButtonStatement,
  parseShowPermanentButtonParts,
  parseShowPopupParts,
  parseShowPopupStatement,
} from "./parser/buttons-and-popups.js";
import { parseTimerParts, parseTimerStatement, parseWaitStatement } from "./parser/timers.js";
import {
  parseHideCameraStatement,
  parseHideImageStatement,
  parseMediaParts,
  parseShowCameraParts,
  parseShowImageStatement,
  parseStopAudioStatement,
} from "./parser/media.js";
import { finishFindQuery } from "./parser/tag-queries.js";
import {
  NO_STORAGE_DELIMITERS,
  parseDeleteStatement,
  parseLoadExpression,
  parseSaveStatement,
  type StorageDelimiter,
} from "./parser/storage.js";
import {
  parseExitStatement,
  parseForStatement,
  parseIfStatement,
  parseLabelStatement,
  parseLoopControl,
  parseRepeatStatement,
  parseSwitchStatement,
  parseTransferStatement,
  parseWhileStatement,
} from "./parser/control-flow.js";
import {
  parseFunctionDeclaration,
  parseGlobalStatement,
  parseLetStatement,
  parseReturnStatement,
} from "./parser/declarations.js";
import { isTypeWord, notATypeAfter, parseTypeTask } from "./parser/types.js";
import { EQUALS_FOR_COLON, equalsMessage, type EqualsRule } from "./parser/name-and-value.js";
import { rangeAfterIs } from "./parser/value-after-is.js";
import {
  afterStatementMessage,
  capitalWordMessage,
  numberWithCommaMessage,
  otherAssignmentMessage,
  percentageMessage,
  statementEndMessage,
  statementStartMessage,
  typeFirstMessage,
} from "./parser/statement-end.js";
import { withSignMessages } from "./parser/signs-no-reading-accepts.js";
import {
  numberLiteral,
  parseCollectionLiteralElements,
  parseDictLiteral,
  parseObjectLiteral,
  parseParenthesized,
  parseStringLiteral,
} from "./parser/literals.js";
import { parseDurationUnit, parseUnitSuffix } from "./parser/units.js";
import { readPastSlips, type ScriptRepair } from "./parser/slip-reading.js";
import { syntaxNodes } from "./parser/syntax-nodes.js";

/** See `Parser.noteAtEnd`. A function looks at what follows only where the statement does end there. */
type EndNote = string | EqualsRule | null | (() => string | undefined);

export interface ParseResult {
  readonly program: Program;
  /**
   * The offsets of each `/` that starts a regex literal although the token before does not show it (V30 §8), which
   * lexing the source or a part of it again needs to read it the same way.
   */
  readonly regexStarts: ReadonlySet<number>;
  /** The tokens it was read from where each text without its closing quote was ended at its line, otherwise `null`. */
  readonly endedTexts: LexResult | null;
  /** The file's `---` header, or `null` when it has none. */
  readonly header: ScriptHeader | null;
  readonly diagnostics: readonly Diagnostic[];
  /** The script with its slips repaired, which the compiler tries before a message shows a line of it, or `null`. */
  readonly repair: ScriptRepair | null;
  /**
   * Every statement and media cue the parser read, also one it could not read and left out of the program, and the
   * inside of every statement block. Language tooling finds the statement at a position with them.
   */
  readonly statementRanges: readonly StatementRange[];
  /**
   * The arguments of every command besides the compact interactions whose arguments the parser read, also of one whose
   * statement it could not read further, such as one without its block yet. Language tooling finds the command at a
   * position with them.
   */
  readonly commandRanges: readonly CommandRange[];
}

/**
 * Source offsets of a statement, from its first token to the line break, `}`, or end of file that ended it, or of the
 * inside of a statement block, from after its `{` to its `}` or the end of file.
 */
export interface StatementRange {
  readonly kind: "statement" | "block";
  readonly start: number;
  readonly end: number;
}

/**
 * Source offsets of a command's arguments, from the start of its name to the end of its last argument, and of the `{`
 * of its block of statements, when one follows them.
 */
export interface CommandRange {
  readonly kind: "command";
  readonly start: number;
  readonly end: number;
  readonly block: number | null;
}

const PROTECTED_NAMES: ReadonlySet<string> = new Set(TEASESCRIPT_PROTECTED_NAMES);

/**
 * The words that start a statement wherever a line starts with them (see `COMMANDS`), which can never be a value; of
 * these only `showButton` and `showPopup` also have a value form, used after `=`, an operator, or an opening delimiter.
 */
const LINE_STATEMENTS: ReadonlySet<string> = new Set(
  Object.keys(COMMANDS).filter((name) => commandFacts(name)?.statement === "line"),
);
/**
 * Code that a message offers in place of the source from `start` up to `end`, and with `expression` one that must be one
 * expression there, which keeps a reading from changing how the code around it groups (see `Parser.offerFix`).
 */
interface FixPaste {
  readonly start: number;
  readonly end: number;
  readonly code: string;
  readonly expression: boolean;
}

/** Whether `program` has a node from offset `start` up to `end`, which then holds all of that source. */
function spansNode(program: Program, start: number, end: number): boolean {
  for (const node of syntaxNodes(program)) {
    // EVIDENCE: invariant: a record of the parser's tree with a string `kind` and a `span` is a node over that span.
    const { kind, span } = node as { kind?: unknown; span?: SourceSpan };
    if (typeof kind === "string" && span?.start.offset === start && span.end.offset === end)
      return true;
  }
  return false;
}

/** What the parsers over one token list share. */
interface SharedParse {
  /**
   * For each token, the index of its innermost enclosing opener, if any, which only a closer of its kind closes: inside
   * `(` or `[` a newline may continue a type, and an expression directly inside `${` does not continue before an
   * operator (V30 §1).
   */
  readonly openers: readonly (number | undefined)[];
  /** For each opening delimiter, the index of the delimiter that closes it, once one is looked up. */
  closers: ReadonlyMap<number, number> | null;
  /** The braces of the file, or `null` until a missing `}` asks for them. */
  braces: Braces | null;
  /**
   * The `say` values and statement blocks that a speculation read, by token position. Telling a mode or skip word from
   * a value, or the bounded text of a `say` statement from a grouped value, parses ahead, over every `say` and block
   * nested there; a statement inside the value is in a block. Each is read once per form and context, and every later
   * parse takes over what it left behind; read again at every level, nesting is exponential (see `Parser.parseOnce`).
   */
  readonly parsedParts: Map<number, ParsedPart[]>;
  /**
   * Strings with an interpolation that reported an error. They keep what parsed, so that what they belong to stays in
   * the program; where only text written out in quotes is allowed, they count as failed, without a further error.
   */
  readonly recoveredStrings: WeakSet<StringLiteral>;
  /**
   * The `otherwise` expressions with an error of their own: a `??`, a fallback that starts with `not`, or arithmetic or a
   * range next to it. An operator around one adds no second error (see `Parser.#reportOtherwiseOperand`).
   */
  readonly faultyOtherwise: WeakSet<Expression>;
  /** The literals read that are an error if the program keeps them: not finite themselves (see `nonFiniteDiagnostics`). */
  readonly nonFiniteLiterals: Set<NumberLiteral | DurationLiteral>;
  /** Each timer read, by the index of the token after it, for what stands wrongly there (see `statementEndMessage`). */
  readonly timers: Map<number, TimerParts>;
  /**
   * For each newline token, the index of the first newline of its run and of the token after the run, so that skipping
   * a run, or giving it back after a missing closer, costs the same at every level of nesting.
   */
  readonly newlineRuns: { readonly starts: Int32Array; readonly ends: Int32Array };
  /** What `blockAhead` found from each token it walked, so that a line of clauses without blocks is walked once. */
  readonly blocksAhead: Map<number, number | undefined>;
  /**
   * Errors that only follow the lexer's report of a string or regex without its closing delimiter, as "Expected an
   * expression" after `let text = "unfinished`. The parse keeps them, so that every decision it makes is the same as
   * without this set, but `parse` leaves them out (see `Parser.reportMissing`).
   */
  readonly followUps: WeakSet<Diagnostic>;
  /** The reports of a missing closer, of which `parse` leaves out those that are certainly wrong. */
  readonly closerReports: WeakMap<Diagnostic, CloserReport>;
  /** The errors on a `=` where `:` belongs, each with what its place says to it. */
  readonly equalsReports: WeakMap<Diagnostic, EqualsRule>;
  /** The offset of each option that the parser reads though a later check refuses its name. */
  readonly refusedOptions: Set<number>;
  /** The index of each `{` that the parser read as that of an object or a dict. */
  readonly literalBraces: Set<number>;
  /** Errors on a missing `}` of which the indentation may show the block (see `nameBlockByIndentation`). */
  readonly unsureBlocks: WeakSet<Diagnostic>;
  /**
   * Where the texts of a source that does not compile are ended at their line, the divisions of the reading before that
   * (`FailedReading.divisions`), which stay divisions where a text behind them is open; otherwise `null`.
   */
  divisions: ReadonlySet<number> | null;
  /** The source, where offered fixes are proved (see `Parser.offerFix`), or `null` in the parses that prove them. */
  source: string | null;
  /** How many characters the parses that prove those fixes may still read. */
  proofBudget: number;
  /** The offsets at which the lexer reported an error. */
  lexerErrors: ReadonlySet<number>;
  /** See `HeaderReadResult.wrongOpening`. */
  wrongHeaderOpening: Token | null;
  capitalWords: CapitalWords;
  /** The words read with a small first letter, or `null` in a reading that takes each word as it is written. */
  smallLetters: SmallLetters | null;
}
/** What the readings of a script as it is written learn for the one with small first letters (see `parse`). */
interface CapitalWords {
  /**
   * The names that a reading saw the script declare, besides its labels. Such a word keeps the answer it had, which can
   * mention the parentheses of a call. A declaration that the parser did not reach is not among them.
   */
  readonly names: Set<string>;
  /** Whether a word with a capital first letter stands where that reading could take it for a word of the language. */
  met: boolean;
}
interface SmallLetters {
  /** The parser's own token list, in which each such word is replaced. */
  readonly tokens: Token[];
  readonly replaced: {
    readonly index: number;
    readonly token: Token;
    readonly error: Diagnostic;
  }[];
}
/** A point in a parse, from which `Parser.reportMissing` tells what a failed part reported. */
export interface ParseMark {
  readonly diagnostics: number;
  readonly unclosedLiterals: number;
}
/** A fix that `Parser.offerFix` offers for the error at `index`, which waits for its statement to end. */
interface FixOffer {
  readonly index: number;
  readonly error: Diagnostic;
  readonly quoted: string;
  readonly pastes: readonly FixPaste[];
}
/**
 * What `Parser.parseOnce` reads: a `say` value, a value on the line below a comma or `:`, or the block of a statement,
 * of a permanent button, or of media.
 */
type PartForm = "sayValue" | "lineValue" | "block" | "permanentButtonBlock" | "mediaBlock";
/**
 * What a line break means where the parser is (V30 §1). In a `statement` it ends an expression. In a `group`, which is
 * `()`, `[]`, or an object literal, it does not. A parser that reads ahead from inside a group into a compact `say` knows
 * only that the `.` of a property may start the next line (`dotOnly`); one that tries what stands here keeps the state.
 */
type LineBreaks = "statement" | "group" | "dotOnly";
/** A part that a speculation read at a token position in one form and parsing context, with what its parse left behind. */
interface ParsedPart {
  readonly form: PartForm;
  readonly lineBreaks: LineBreaks;
  readonly storageDelimiters: ReadonlySet<StorageDelimiter>;
  readonly blockEndsCompactInteraction: boolean;
  readonly recoveredAtStatementBoundary: boolean;
  /** What the parse of `form` returned. */
  readonly result: unknown;
  /** How many brace blocks are around it, which its recovery reads (see `Parser.atBraceCloser`). */
  readonly braceDepth: number;
  readonly end: number;
  readonly diagnostics: DiagnosticSegment;
  /** The literals without their closing delimiter that its parse failed to read (see `Parser.unclosedLiterals`). */
  readonly unclosedLiterals: number;
  /** The offsets of the `/` where its parse expected a value (see `Parser.regexStarts`). */
  readonly regexStarts: Segment<number>;
  /** The statement and command ranges its parse recorded. */
  readonly ranges: RangeSegment;
  /** The fixes offered for its errors that wait for the statement around it, by their index among `diagnostics`. */
  readonly fixOffers: readonly FixOffer[];
  readonly recovered: boolean;
}
/**
 * Whether two sets of storage delimiters hold the same ones: a compact `load` makes a new set each time it is read, so a
 * part read again inside one is the same context (see `Parser.parseOnce`).
 */
function sameStorageDelimiters(
  left: ReadonlySet<StorageDelimiter>,
  right: ReadonlySet<StorageDelimiter>,
): boolean {
  return left === right || (left.size === right.size && [...left].every((each) => right.has(each)));
}
/**
 * The statement ranges from `from` up to `to` in `list`, which only grows. A parser that reuses a part lists its
 * segment rather than a copy of its ranges, so a part nested in others is not copied into each of them.
 */
interface Segment<T> {
  readonly list: readonly (T | Segment<T>)[];
  readonly from: number;
  readonly to: number;
}
type RangeSegment = Segment<StatementRange | CommandRange>;
/** The regex offsets of `starts`, with those of each part taken over, read once without recursion. */
function regexOffsets(starts: readonly (number | Segment<number>)[]): number[] {
  const offsets: number[] = [];
  const pending: Segment<number>[] = [{ list: starts, from: 0, to: starts.length }];
  for (let segment = pending.pop(); segment !== undefined; segment = pending.pop())
    for (let index = segment.from; index < segment.to; index += 1) {
      const entry = segment.list[index]!;
      if (typeof entry === "number") offsets.push(entry);
      else pending.push(entry);
    }
  return offsets;
}
/** TSP041, which `Parser.offerFix` follows with both readings where it proves them. */
const UNCLEAR_OTHERWISE =
  "It is unclear what 'otherwise' belongs to. Put parentheses around what to work out first.";
/** A fallback that a TSP041 message names without quotes: a number, `true`, `false`, `null`, or a text. */
const SIMPLE_FALLBACK = /^(?:-?\d+(?:\.\d+)?|true|false|null|"[^"\n]*")$/;
const CLOSING_TOKENS: ReadonlySet<TokenKind> = new Set([
  TokenKind.RightParenthesis,
  TokenKind.RightBracket,
  TokenKind.RightBrace,
  TokenKind.InterpolationEnd,
]);

/**
 * Parses the accepted core-language milestone. A script that compiles in no reading is read once more, from the same
 * tokens, with a small first letter for each statement word that a phone gave a capital, as `Say`, so that the lines
 * below keep their meaning.
 */
export function parse(source: string): ParseResult {
  const words: CapitalWords = { names: new Set(), met: false };
  const asWritten = parseSource(source, true, words);
  const { result, parser, comments } =
    words.met && asWritten.result.diagnostics.some(isError)
      ? parseSource(source, true, words, asWritten)
      : asWritten;
  const { smallLetters, wrongHeaderOpening } = parser.shared;
  const readAgain = (tokens: Token[]) => {
    const again = new Parser(tokens);
    // (a word with a capital that the published reading did not come to, as below an open `Switch`, is no mistake here)
    again.shared.capitalWords = words;
    if (smallLetters !== null) again.shared.smallLetters = { tokens, replaced: [] };
    again.shared.wrongHeaderOpening = wrongHeaderOpening;
    return again;
  };
  const shown = withoutClosedBrackets(parser, result.diagnostics);
  // (with an error of the lexer its tokens prove nothing)
  const past =
    parser.shared.source === null || !shown.some(isError)
      ? null
      : readPastSlips(parser, source, result.program, shown, readAgain);
  let published: ParseResult = { ...result, diagnostics: shown };
  if (past !== null) {
    const { statements, commands } = past.parser.ranges();
    published = {
      ...result,
      program: past.program,
      diagnostics: past.diagnostics,
      repair: past.repair,
      statementRanges: Object.freeze(statements),
      commandRanges: Object.freeze(commands),
    };
  }
  const diagnostics = nameBlockByIndentation(parser, published, comments, (tokens) => {
    const proof = readAgain(tokens);
    proof.parseProgram();
    return !proof.diagnostics.toArray().some(isError);
  });
  return Object.freeze({ ...published, diagnostics: Object.freeze(diagnostics) });
}

/**
 * The share of the source's length that the parses proving offered fixes may read, besides a fixed allowance, which
 * keeps that proof in proportion to the source (see `Parser.offerFix`).
 */
const FIX_PROOF_BUDGET = { perCharacter: 4, fixed: 4096 };

/**
 * Before what a word after `is` counts as its whole operand, beside the block of a head. A line's end is among them also
 * inside parentheses, where a type could go on (V30 §1).
 */
const AFTER_TYPE_TEST: ReadonlySet<TokenKind> = new Set([
  ...CLOSING_TOKENS,
  TokenKind.Newline,
  TokenKind.EndOfFile,
  TokenKind.Comma,
  TokenKind.KeywordAnd,
  TokenKind.KeywordOr,
]);

/** What `parseSource` read, the comments there, and the parser that read it. */
interface SourceReading {
  readonly result: ParseResult;
  readonly comments: LexResult["comments"];
  readonly parser: Parser;
}

/**
 * One reading of `parse`, which with `offers` also proves the fixes that its messages offer as code (see
 * `Parser.offerFix`). After the answer `asWritten` it is one parse, which also reads the words of
 * `Parser.readCapitalWord`, and gives that answer back where it finds no such word, or a regex that the answer does not
 * have.
 */
function parseSource(
  source: string,
  offers: boolean,
  words?: CapitalWords,
  asWritten: SourceReading | null = null,
): SourceReading {
  // A `/` where the grammar expects a value starts a regex literal (V30 §8). The lexer tells most such places from the
  // token before; where a parse with errors expected a value at a `/` that the lexer took for division, the source is
  // lexed and parsed again with a regex there, until no new one appears. A parse without errors is never changed.
  const regexStarts = new Set(asWritten?.result.regexStarts);
  // A source that still does not compile then, and may miss a quote, is read once more with each text ended at its line
  // (`lexWithEndedTexts`): `failed` holds what the reading before gave, and `lexed` whether the lexer had no error.
  let failed: {
    readonly answer: SourceReading;
    readonly reading: FailedReading;
    readonly lexed: boolean;
  } | null = null;
  // One allowance for the parses that prove offered fixes, over every pass below.
  let budget = FIX_PROOF_BUDGET.perCharacter * source.length + FIX_PROOF_BUDGET.fixed;
  for (;;) {
    const ended: LexResult | null =
      failed === null
        ? (asWritten?.result.endedTexts ?? null)
        : lexWithEndedTexts(source, regexStarts, failed.reading);
    const lexed: LexResult = ended ?? lex(source, regexStarts);
    // Without an error of the lexer in either reading, both are the same.
    if (failed?.lexed === true && lexed.diagnostics.length === 0) return failed.answer;
    const header = readScriptHeader(lexed);
    const smallLetters: SmallLetters | null =
      asWritten === null ? null : { tokens: [...header.programTokens], replaced: [] };
    const parser = new Parser(smallLetters?.tokens ?? header.programTokens);
    if (words !== undefined) parser.shared.capitalWords = words;
    parser.shared.smallLetters = smallLetters;
    parser.shared.lexerErrors = new Set(lexed.diagnostics.map(({ span }) => span.start.offset));
    parser.shared.divisions = failed?.reading.divisions ?? null;
    parser.shared.wrongHeaderOpening = header.wrongOpening;
    // A lexer error may lie outside the statement that a proof reads, so with one no fix is proved.
    if (offers && lexed.diagnostics.length === 0) {
      parser.shared.source = source;
      parser.shared.proofBudget = budget;
    }
    const program = parser.parseProgram();
    if (parser.shared.source !== null) budget = parser.shared.proofBudget;
    const added = regexOffsets(parser.regexStarts).filter((offset) => !regexStarts.has(offset));
    if (smallLetters !== null && (added.length > 0 || smallLetters.replaced.length === 0))
      return asWritten!;
    // A parse that proves a fix does not lex again: its fix is then not proved.
    if (offers && added.length > 0 && (parser.diagnostics.length > 0 || failed !== null)) {
      for (const offset of added) regexStarts.add(offset);
      continue;
    }
    const { statements, commands } = parser.ranges();
    const others = parser.diagnostics
      .toArray()
      .filter((diagnostic) => !parser.shared.followUps.has(diagnostic));
    const result: ParseResult = Object.freeze({
      program,
      regexStarts: new Set(regexStarts),
      endedTexts: ended,
      header: header.header,
      diagnostics: Object.freeze([
        ...header.diagnostics,
        ...withCapitals(others, smallLetters?.replaced ?? []),
        // (a parse that proves a fix leaves them out: the literal is the author's, and the source's parse reports it)
        ...(offers ? nonFiniteDiagnostics(program, parser.shared.nonFiniteLiterals) : []),
      ]),
      statementRanges: Object.freeze(statements),
      commandRanges: Object.freeze(commands),
      repair: null,
    });
    const fails = result.diagnostics.some(isError);
    const named: ParseResult =
      offers && fails
        ? Object.freeze({
            ...result,
            diagnostics: Object.freeze(withSignMessages(result.diagnostics, lexed.tokens)),
          })
        : result;
    const answer: SourceReading = { result: named, comments: lexed.comments, parser };
    // A source that does not compile keeps an error, also where the reading with ended texts has none.
    if (failed !== null) return fails ? answer : failed.answer;
    if (!offers || asWritten !== null || !mayMissQuote(source, lexed.tokens, result.diagnostics))
      return answer;
    failed = {
      answer,
      reading: failedReading(lexed.tokens, result.diagnostics, startsStatement),
      lexed: lexed.diagnostics.length === 0,
    };
  }
}

function isError({ severity }: Diagnostic): boolean {
  return severity === DiagnosticSeverity.Error;
}

/** `others` in their order, each error of `replaced` before the first of them that does not stand before it. */
function withCapitals(others: readonly Diagnostic[], replaced: SmallLetters["replaced"]) {
  const offset = ({ span }: Diagnostic) => span.start.offset;
  const pending = replaced
    .toSorted((left, right) => right.index - left.index)
    .map(({ error }) => error);
  const all: Diagnostic[] = [];
  for (const other of others) {
    while (pending.length > 0 && offset(pending.at(-1)!) <= offset(other)) all.push(pending.pop()!);
    all.push(other);
  }
  return [...all, ...pending.reverse()];
}

function startsStatement({ kind, lexeme }: Token): boolean {
  return isStatementStart(kind) || (kind === TokenKind.Identifier && isCommand(lexeme));
}

/** The public members serve `parse` and the modules in `parser/`, and are internal to the parser. */
export class Parser {
  public readonly diagnostics = new DiagnosticLog();
  /** The fixes offered for errors of the statement being read, which wait for it to end (see `offerFix`). */
  readonly #fixOffers: FixOffer[] = [];
  /** Whether this parser reads ahead for another, which keeps what it reads for the parse that counts (see `parseOnce`). */
  #speculative = false;
  /** What to say where a statement, or a part of one, ends at the token `at` (see `noteAtEnd`), or at a `=` further on. */
  #endNote: {
    readonly at: number;
    readonly note: EndNote;
    readonly equals?: { readonly at: number; readonly note: EqualsRule };
  } | null = null;
  /** The last `=` at which a call said that `:` belongs there, and at which an assignment to the call would start. */
  #equalsInCall: number | null = null;
  /**
   * The statement and command ranges. A speculative parser keeps its own, so only those of the parse that counts are
   * listed, also those of a part it takes over (see `parseOnce`).
   */
  public readonly statementRanges: (StatementRange | CommandRange | RangeSegment)[] = [];
  /**
   * The offsets of each `/` where this parse expected a value, which a regex literal starts there; like its diagnostics,
   * a speculative parser keeps its own.
   */
  public readonly regexStarts: (number | Segment<number>)[] = [];
  /**
   * The strings and regexes without their closing delimiter that this parse failed to read; the lexer reports them.
   * Like its diagnostics, a speculative parser counts its own.
   */
  public unclosedLiterals = 0;
  public current = 0;
  /** How many statement blocks the parser is inside (`asStatements`), which recovery reads (`atBraceCloser`). */
  #braceDepth = 0;
  #commaLookahead: {
    readonly at: number;
    readonly insideDelimiters: boolean;
    readonly offset: number | null;
  } | null = null;
  public recoveredAtStatementBoundary = false;
  /**
   * Inside a media cue position, a permanent button's text, or the head of a block statement such as `if` or `switch`,
   * where the following block `{` ends a compact interaction, and a value that is still expected (see `#atHeadBlock`).
   */
  public blockEndsCompactInteraction = false;
  /**
   * The `save` `as` that ends an enclosing storage operand, and a bare `default` after a `load` key, the earlier form
   * that `load` reports with its fix. A compact interaction stops at them, and a bare interaction leaves the `as` to
   * `save`; groupings such as parentheses start without them.
   */
  public storageDelimiters: ReadonlySet<StorageDelimiter> = NO_STORAGE_DELIMITERS;
  #lineBreaks: LineBreaks = "statement";
  /**
   * The index at which the condition of an `if` or `while` starts, or the part of it after a grouping `(`, `not`, `and`
   * or `or`: the comparison that starts there may have `=` for `==`. Whatever else a condition holds, such as an argument
   * or the question of a compact ask, starts elsewhere.
   */
  #conditionPart = -1;
  /** The `=` right after a value inside another, as in `askText "Name?" = "Bo"`, which the outer one does not compare. */
  #equalOfInnerValue = -1;
  /** Whether this parser only tries a statement, which ends where a parse that counts would skip the rest of it. */
  #onTrial = false;
  /** Whether it tries the statement only up to its first block (see `#readCapitalStatement`). */
  #headOnly = false;
  /** Whether it came to that block. */
  #blockReached = false;
  /** The index of a word that starts the next clause or cue, unless a statement starts with it (see `AtFollower`). */
  #followerWord = -1;
  /** The values before a `calendar` without a unit, so that after a `say` mode or skip word, `calendar` is the text. */
  public readonly unitlessCalendars = new WeakSet<Expression>();
  /**
   * The error of each month or year without `calendar`, and of each calendar duration without a space before its unit
   * (`spaced`), which its place rewords (see `adviseDuration`): `calendar` is its code where a calendar duration fits,
   * and `capitals` the sentences on a unit written with capitals, which come first.
   */
  public readonly calendarUnitErrors = new WeakMap<
    Expression,
    {
      readonly diagnostic: Diagnostic;
      readonly calendar: string;
      readonly spaced: boolean;
      readonly capitals: string;
    }
  >();
  /** The code that the error of a number with a word taken for a unit offers where its place proves it (`adviseDuration`). */
  public readonly mistakenUnitFixes = new WeakMap<Expression, () => void>();
  /** What every parser over these tokens shares: a speculative parser computes none of it again. */
  public readonly shared: SharedParse;

  public constructor(
    public readonly tokens: readonly Token[],
    shared: SharedParse = {
      openers: innermostOpeners(tokens),
      closers: null,
      braces: null,
      parsedParts: new Map(),
      recoveredStrings: new WeakSet(),
      faultyOtherwise: new WeakSet(),
      nonFiniteLiterals: new Set(),
      timers: new Map(),
      newlineRuns: newlineRuns(tokens),
      blocksAhead: new Map(),
      followUps: new WeakSet(),
      closerReports: new WeakMap(),
      equalsReports: new WeakMap(),
      refusedOptions: new Set(),
      literalBraces: new Set(),
      unsureBlocks: new WeakSet(),
      divisions: null,
      source: null,
      proofBudget: 0,
      lexerErrors: new Set(),
      wrongHeaderOpening: null,
      capitalWords: { names: new Set(), met: false },
      smallLetters: null,
    },
  ) {
    this.shared = shared;
  }

  /** The statement and command ranges, with those of each part taken over (see `parseOnce`), read once without recursion. */
  public ranges(): {
    readonly statements: readonly StatementRange[];
    readonly commands: readonly CommandRange[];
  } {
    const statements: StatementRange[] = [];
    const commands: CommandRange[] = [];
    const pending: RangeSegment[] = [
      { list: this.statementRanges, from: 0, to: this.statementRanges.length },
    ];
    for (let segment = pending.pop(); segment !== undefined; segment = pending.pop()) {
      for (let index = segment.from; index < segment.to; index += 1) {
        const entry = segment.list[index]!;
        if ("list" in entry) pending.push(entry);
        else if (entry.kind === "command") commands.push(entry);
        else statements.push(entry);
      }
    }
    return { statements, commands };
  }

  /**
   * Records the arguments of the command named by `command`, which end at `end`, and with `block` the `{` after them
   * that starts its block (see `ParseResult.commandRanges`).
   */
  public recordCommand(command: Token, end: number, block: boolean): void {
    this.statementRanges.push(
      Object.freeze({
        kind: "command",
        start: command.span.start.offset,
        end,
        block: block && this.check(TokenKind.LeftBrace) ? this.peek().span.start.offset : null,
      }),
    );
  }

  /** Where the last token read ends, before the line breaks read after it. */
  public lastEnd(): number {
    let index = this.current - 1;
    while (index > 0 && this.tokens[index]!.kind === TokenKind.Newline) index -= 1;
    return this.tokens[index]!.span.end.offset;
  }

  /** The token at which each statement of the file starts, also of one that did not parse. */
  public readonly fileStarts: number[] = [];

  /** Reads statements of the file up to its end, or to one at whose offset `stops` holds. */
  public parseStatements(stops: (offset: number) => boolean = () => false): readonly Statement[] {
    const statements: Statement[] = [];
    this.skipNewlines();
    while (!this.check(TokenKind.EndOfFile) && !stops(this.peek().span.start.offset)) {
      const startIndex = this.current;
      this.fileStarts.push(startIndex);
      const diagnosticCount = this.diagnostics.length;
      const statement = runParse(this.parseStatement());
      if (statement !== null) statements.push(statement);
      this.endStatement(statement, startIndex, diagnosticCount, false);
    }
    return Object.freeze(statements);
  }

  public parseProgram(): Program {
    const statements = this.parseStatements();
    return Object.freeze({
      kind: "program",
      statements,
      span: createSourceSpan(createSourcePosition(0, 0, 0), this.peek().span.end),
    });
  }

  public *parseStatement(): ParseTask<Statement | null> {
    const misplacedHeader = readMisplacedHeader(this.tokens, this.current);
    if (misplacedHeader !== null) {
      this.diagnostics.push(misplacedHeader.diagnostic);
      this.current = misplacedHeader.next;
      return null;
    }
    yield* parseChild(this.#readCapitalStatement());
    const command = this.#commandAt("statement");
    switch (command) {
      case null:
        break;
      case "showButton":
        return yield* parseChild(parseShowButtonStatement(this));
      case "timer":
        return yield* parseChild(parseTimerStatement(this));
      case "showPermanentButton": {
        const parts = yield* parseChild(parseShowPermanentButtonParts(this));
        return parts === null
          ? null
          : Object.freeze({ kind: "showPermanentButtonStatement", ...parts });
      }
      case "showImage":
        return parseShowImageStatement(this);
      case "hideImage":
        return parseHideImageStatement(this);
      case "showCamera": {
        const parts = parseShowCameraParts(this);
        return parts === null ? null : Object.freeze({ kind: "showCameraStatement", ...parts });
      }
      case "hideCamera":
        return parseHideCameraStatement(this);
      case "showPopup":
        return yield* parseChild(parseShowPopupStatement(this));
      case "exportText":
        return yield* parseChild(parseExportTextStatement(this));
      case "stopAudio":
        return parseStopAudioStatement(this);
      case "save":
        return parseSaveStatement(this);
      case "delete":
        return parseDeleteStatement(this);
      case "switch":
        return yield* parseChild(parseSwitchStatement(this));
      case "label":
        return parseLabelStatement(this);
      case "goto":
      case "call":
        return yield* parseChild(parseTransferStatement(this));
      case "end":
        return Object.freeze({ kind: "endStatement", span: copySpan(this.advance().span) });
      case "global":
        return yield* parseChild(parseGlobalStatement(this));
      case "playAudio":
      case "playVideo": {
        const parts = yield* parseChild(parseMediaParts(this));
        return parts === null
          ? null
          : Object.freeze({ kind: "playMediaStatement", ...parts } satisfies PlayMediaStatement);
      }
      default:
        return command satisfies never;
    }
    if (
      this.check(TokenKind.KeywordWait) &&
      this.peek(1).kind === TokenKind.LeftParenthesis &&
      this.peek(2).kind === TokenKind.RightParenthesis
    ) {
      return this.#parseAssignmentOrExpressionStatement();
    }
    // A case takes only a token whose reserved word has a statement role (`StatementTokenKind`).
    switch (this.peek().kind) {
      case TokenKind.KeywordSpeaker satisfies StatementTokenKind:
        return parseSpeakerStatement(this);
      case TokenKind.KeywordSay satisfies StatementTokenKind: {
        const parts = yield* parseChild(parseSayParts(this, true));
        return parts === null ? null : Object.freeze({ kind: "sayStatement", ...parts });
      }
      case TokenKind.KeywordWait satisfies StatementTokenKind:
        return parseWaitStatement(this);
      case TokenKind.KeywordExit satisfies StatementTokenKind:
        return parseExitStatement(this);
      case TokenKind.KeywordLet satisfies StatementTokenKind:
      case TokenKind.KeywordConst satisfies StatementTokenKind:
        return parseLetStatement(this);
      case TokenKind.KeywordIf satisfies StatementTokenKind:
        return yield* parseChild(parseIfStatement(this));
      case TokenKind.KeywordRepeat satisfies StatementTokenKind:
        return yield* parseChild(parseRepeatStatement(this));
      case TokenKind.KeywordFor satisfies StatementTokenKind:
        return yield* parseChild(parseForStatement(this));
      case TokenKind.KeywordWhile satisfies StatementTokenKind:
        return yield* parseChild(parseWhileStatement(this));
      case TokenKind.KeywordBreak satisfies StatementTokenKind:
        return parseLoopControl(this, "breakStatement");
      case TokenKind.KeywordContinue satisfies StatementTokenKind:
        return parseLoopControl(this, "continueStatement");
      case TokenKind.KeywordFunction satisfies StatementTokenKind:
        return yield* parseChild(parseFunctionDeclaration(this, null));
      case TokenKind.KeywordReturn satisfies StatementTokenKind:
        return parseReturnStatement(this);
      default: {
        const foreign = this.foreignStatementWord();
        if (foreign !== undefined) return yield* parseChild(this.#parseForeignStatement(foreign));
        if (isExpressionStart(this.peek())) {
          return this.#parseAssignmentOrExpressionStatement();
        }
        this.reportToken(
          parserDiagnosticCode.expectedStatement,
          statementStartMessage(this.tokens, this.current) ?? UNKNOWN_STATEMENT,
          this.peek(),
        );
        this.synchronizeStatement();
        return null;
      }
    }
  }

  /**
   * A statement that starts with a word of another language (`foreignStatementWord`): reports the word, which the parse
   * of the TeaseScript word then reads in its place.
   */
  *#parseForeignStatement(
    word: NonNullable<ForeignForm["statement"]>,
  ): ParseTask<Statement | null> {
    this.reportForeignWord();
    switch (word) {
      case "let":
        return parseLetStatement(this);
      case "say": {
        const parts = yield* parseChild(parseSayParts(this, true));
        return parts === null ? null : Object.freeze({ kind: "sayStatement", ...parts });
      }
      case "else if":
        return yield* parseChild(parseIfStatement(this));
      default:
        return word satisfies never;
    }
  }

  /**
   * Whether a mode or skip word is an ordinary name here: a complete value, also a recovered one, starts at it. With a `/`
   * behind it (`afterModifier`) only one without errors counts, as a regex may start there (V30 §8), as in
   * `say prose /[/*]/`. A text ended at its line is such an error where `newDivisionEndsOpen` says so.
   */
  public *canParseCompleteSayValue(
    statement: boolean,
    afterModifier: Token | null,
  ): ParseTask<boolean> {
    const speculative = this.#speculation(this.current);
    const mark = speculative.mark();
    const value = yield* parseChild(speculative.parseOr());
    if (value === null) return false;
    // A unit after the word itself, as in `say bubble() s` or `say skippable ms`, is the earlier modifier followed by
    // text whose name is a unit word, also `calendar`, an angle unit, or a word taken for a unit, as `hr`.
    if (unitAfterWord(value, this.peek(), speculative.unitlessCalendars)) return false;

    if (speculative.match(TokenKind.Comma)) {
      yield* parseChild(speculative.skipToSayPacing(statement));
      if (speculative.canParseInstantPacingAlias(statement)) {
        speculative.advance();
      } else {
        const pacing = yield* parseChild(speculative.parseOr());
        if (pacing === null) return false;
      }
    }

    return (
      speculative.#isSayBoundary(statement) &&
      (afterModifier?.kind !== TokenKind.Slash ||
        (speculative.diagnostics.length === 0 &&
          !speculative.newDivisionEndsOpen(afterModifier, mark)))
    );
  }

  /**
   * Whether what was read since `mark` holds a text ended at its line, and `slash` is no division that the reading before
   * is trusted on (`FailedReading.divisions`): a regex may start there instead.
   */
  public newDivisionEndsOpen(slash: Token, mark: ParseMark): boolean {
    return (
      this.unclosedLiterals !== mark.unclosedLiterals &&
      this.shared.divisions?.has(slash.span.start.offset) === false
    );
  }

  /**
   * Whether the `(` here, after a `say` statement's mode and skip word, holds the text and pacing of its bounded form: a
   * comma follows its first value, also one that recovered from an error, such as a string with a failed interpolation.
   * Grouping parentheses, valid or not, hold one value.
   */
  public *opensBoundedSayText(): ParseTask<boolean> {
    const speculative = this.#speculation(this.current + 1);
    speculative.skipNewlines();
    const value = yield* parseChild(speculative.withinDelimiters(speculative.parseOr()));
    if (value === null) return false;
    speculative.skipNewlines();
    return speculative.check(TokenKind.Comma);
  }

  /** The end of a compact `say`: of its statement, or as a value also of an enclosing `()` or `[]`. */
  #isSayBoundary(statement: boolean): boolean {
    return (
      this.check(TokenKind.Newline) ||
      this.check(TokenKind.RightBrace) ||
      this.check(TokenKind.EndOfFile) ||
      (!statement && (this.check(TokenKind.RightParenthesis) || this.check(TokenKind.RightBracket)))
    );
  }

  /**
   * Skips the line breaks after a compact `say`'s comma (V30 §1) where the next line is its pacing: a value that fills the
   * line, as `2 s` does and `score = 5` does not. A line that starts with a word of `STATEMENT_WORDS`, or an ask of
   * `COMMANDS`, is that statement, and the comma then misses its pacing.
   */
  public *skipToSayPacing(statement: boolean): ParseTask<void> {
    const start = this.current;
    this.skipContinuationNewlines();
    if (this.current === start) return;
    const { lexeme } = this.peek();
    const ahead =
      STATEMENT_WORDS.has(lexeme) || isAsk(lexeme)
        ? null
        : yield* parseChild(this.#pastValueHere());
    // A `say` that is a value may stand before the comma of a list or call.
    if (
      ahead === null ||
      !(ahead.#isSayBoundary(statement) || (!statement && ahead.check(TokenKind.Comma)))
    )
      this.current = start;
  }

  /**
   * A parser that read ahead the value on this line, below a comma or a `:`, and stands after it, or `null` without one.
   * The line goes on with the one above where that value fills its place there.
   */
  *#pastValueHere(): ParseTask<Parser | null> {
    const ahead = this.#speculation(this.current);
    ahead.#lineBreaks = this.#lineBreaks;
    ahead.storageDelimiters = this.storageDelimiters;
    ahead.blockEndsCompactInteraction = this.blockEndsCompactInteraction;
    const value = yield* parseChild(ahead.parseOnce("lineValue", ahead.parseOr()));
    return value === null ? null : ahead;
  }

  /** `instant` remains an identifier unless it fills the entire pacing slot. */
  public canParseInstantPacingAlias(statement: boolean): boolean {
    if (!this.checkIdentifier("instant")) return false;
    const speculative = this.#speculation(this.current);
    speculative.advance();
    speculative.current = speculative.#afterLineBreak(speculative.current);
    return speculative.#isSayBoundary(statement);
  }

  /**
   * Reads the first word of a statement with a small letter (`readCapitalWord`) where the statement fails with the word
   * as a name, and the rest of the line fits the small word, or a block of statements opens behind it before a recovery
   * skips anything. A word in a list, a call or parentheses stays as it is.
   */
  *#readCapitalStatement(): ParseTask<void> {
    const { smallLetters } = this.shared;
    const opener = this.#openerKind();
    if (opener !== undefined && opener !== TokenKind.LeftBrace) return;
    const before = smallLetters?.replaced.length ?? 0;
    const { expectedStatement } = parserDiagnosticCode;
    if (!this.readCapitalWord(STATEMENT_WORDS, expectedStatement) || smallLetters === null) return;
    const head = this.#speculation(this.current);
    head.#onTrial = true;
    head.#headOnly = true;
    yield* parseChild(head.parseStatement());
    if (head.#blockReached || head.#fitsLineOf(this.current)) return;
    for (const { index, token } of smallLetters.replaced.splice(before))
      smallLetters.tokens[index] = token;
  }

  #atStatementEnd(): boolean {
    return (
      this.check(TokenKind.Newline) ||
      this.check(TokenKind.EndOfFile) ||
      this.check(TokenKind.RightBrace)
    );
  }

  /**
   * Whether the statement that this parser read from token `start` is right, or right up to a place behind the first
   * token of the line below. An error at that token is about something missing on the line above.
   */
  #fitsLineOf(start: number): boolean {
    const error = this.diagnostics.at(0);
    if (error === undefined && this.#atStatementEnd()) return true;
    const { offset } = (error?.span ?? this.peek().span).start;
    let end = start;
    while (this.tokens[end]!.kind !== TokenKind.Newline) {
      if (this.tokens[end]!.span.start.offset >= offset) return false;
      end += 1;
    }
    return offset > this.tokens[this.shared.newlineRuns.ends[end]!]!.span.start.offset;
  }

  /** A parser that reads ahead from token `at`, and leaves this one as it is. */
  #speculation(at: number): Parser {
    const speculative = new Parser(this.tokens, this.shared);
    speculative.current = at;
    speculative.#speculative = true;
    speculative.#braceDepth = this.#braceDepth;
    speculative.#lineBreaks = this.#lineBreaks === "statement" ? "statement" : "dotOnly";
    return speculative;
  }

  /**
   * Parses with `parse` the part of `form` that starts here, or takes over all that a speculation left behind when it
   * read that part at this position and in this context. So no part is read twice in one context, however deeply the
   * parts that parse ahead nest (see `SharedParse.parsedParts`), but for the head of a statement on trial
   * (`#readCapitalStatement`).
   */
  public *parseOnce<T>(form: PartForm, parse: ParseTask<T>): ParseTask<T> {
    if (this.#headOnly && form !== "sayValue" && form !== "lineValue") {
      this.#blockReached = true;
      this.#endTrial();
      // EVIDENCE: invariant: each block form also returns `null`, or has a caller that takes it for no block.
      return null as T;
    }
    const start = this.current;
    const parsed = this.shared.parsedParts.get(start);
    const known = parsed?.find(
      (part) =>
        part.form === form &&
        part.lineBreaks === this.#lineBreaks &&
        sameStorageDelimiters(part.storageDelimiters, this.storageDelimiters) &&
        part.blockEndsCompactInteraction === this.blockEndsCompactInteraction &&
        part.recoveredAtStatementBoundary === this.recoveredAtStatementBoundary &&
        part.braceDepth === this.#braceDepth,
    );
    if (known !== undefined) {
      const diagnosticCount = this.diagnostics.length;
      this.diagnostics.pushSegment(known.diagnostics);
      for (const offer of known.fixOffers)
        this.#fixOffers.push({ ...offer, index: diagnosticCount + offer.index });
      this.unclosedLiterals += known.unclosedLiterals;
      if (known.regexStarts.to > known.regexStarts.from) this.regexStarts.push(known.regexStarts);
      this.statementRanges.push(known.ranges);
      this.current = known.end;
      this.recoveredAtStatementBoundary = known.recovered;
      // EVIDENCE: invariant: a part of `form` is parsed by one function, whose result type is `T`.
      return known.result as T;
    }
    // A part of a trial that stops at a block is not whole.
    if (!this.#speculative || this.#headOnly) return yield* parseChild(parse);
    const context = {
      form,
      lineBreaks: this.#lineBreaks,
      storageDelimiters: this.storageDelimiters,
      blockEndsCompactInteraction: this.blockEndsCompactInteraction,
      recoveredAtStatementBoundary: this.recoveredAtStatementBoundary,
      braceDepth: this.#braceDepth,
    };
    const diagnosticCount = this.diagnostics.length;
    const fixOfferCount = this.#fixOffers.length;
    const unclosedLiterals = this.unclosedLiterals;
    const regexStartCount = this.regexStarts.length;
    const rangeCount = this.statementRanges.length;
    // The part is stored, so a trial reads it whole, also behind an error.
    const onTrial = this.#onTrial;
    this.#onTrial = false;
    const result = yield* parseChild(parse);
    this.#onTrial = onTrial;
    const part: ParsedPart = {
      ...context,
      result,
      end: this.current,
      diagnostics: this.diagnostics.segment(diagnosticCount),
      // The part's statements settle their own offers and leave those for the statement around it, which proves them
      // only as its one error: a part with more keeps none.
      fixOffers:
        this.diagnostics.length - diagnosticCount > 1
          ? []
          : this.#fixOffers
              .slice(fixOfferCount)
              .map((offer) => ({ ...offer, index: offer.index - diagnosticCount })),
      unclosedLiterals: this.unclosedLiterals - unclosedLiterals,
      regexStarts: { list: this.regexStarts, from: regexStartCount, to: this.regexStarts.length },
      ranges: { list: this.statementRanges, from: rangeCount, to: this.statementRanges.length },
      recovered: this.recoveredAtStatementBoundary,
    };
    if (parsed === undefined) this.shared.parsedParts.set(start, [part]);
    else parsed.push(part);
    return result;
  }

  /** Ends what this parser tries: at the end of the file every loop of the statement ends. */
  #endTrial(): void {
    this.current = this.tokens.length - 1;
  }

  /** The source text from the start of `first` to the end of `last`, from tokens already read. */
  public textOf(first: SourceSpan, last: SourceSpan): string {
    // Tokens are in source order, so the first one is found by halving, whatever was read since.
    let low = 0;
    let high = this.current;
    while (low < high) {
      const middle = (low + high) >>> 1;
      if (this.tokens[middle]!.span.start.offset < first.start.offset) low = middle + 1;
      else high = middle;
    }
    let end = low;
    while (end < this.current && this.tokens[end]!.span.end.offset <= last.end.offset) end += 1;
    return this.sourceText(low, end);
  }

  /**
   * The source of the tokens from `start` up to `end`, with one space where the source separates two of them. A line
   * break between tokens separates them too, but not right after an opening bracket or before a closing one; one inside
   * a token, as in a block string, stays.
   */
  public sourceText(start: number, end: number): string {
    let text = "";
    let previous: Token | null = null;
    let lineBreak = false;
    for (let index = start; index < end; index += 1) {
      const token = this.tokens[index]!;
      if (token.kind === TokenKind.Newline) {
        lineBreak = true;
        continue;
      }
      if (
        previous !== null &&
        token.span.start.offset > previous.span.end.offset &&
        !(lineBreak && (OPENING_TOKENS.has(previous.kind) || CLOSING_TOKENS.has(token.kind)))
      )
        text += " ";
      text += token.lexeme;
      previous = token;
      lineBreak = false;
    }
    return text;
  }

  /**
   * The arguments of a bounded command form such as `load("k", default: 0)`: at most one unnamed value, which comes
   * first, and each option of `names` at most once. `null` reports an already diagnosed failure.
   */
  public boundedArguments(
    command: Token,
    call: CallExpression,
    names: readonly string[],
    code: (typeof parserDiagnosticCode)[keyof typeof parserDiagnosticCode],
  ): { value: Expression | null; options: ReadonlyMap<string, Expression> } | null {
    let value: Expression | null = null;
    const options = new Map<string, Expression>();
    let valid = true;
    let sawNamed = false;
    for (const argument of call.arguments) {
      if (argument.kind === "positionalArgument") {
        // An unnamed value after a named one is already reported.
        if (!sawNamed && value !== null) {
          this.reportSpan(
            code,
            `${command.lexeme}(...) takes one unnamed value. Name the others, such as '${names[0]}:'.`,
            argument.span,
          );
        }
        if (sawNamed || value !== null) valid = false;
        else value = argument.value;
        continue;
      }
      sawNamed = true;
      const name = argument.name.name;
      if (!names.includes(name)) {
        this.reportSpan(
          code,
          `Unknown ${command.lexeme} option '${name}'. Use ${names.map((known) => `'${known}:'`).join(" or ")}.`,
          argument.name.span,
        );
        valid = false;
      } else if (options.has(name)) {
        this.reportSpan(code, `Duplicate ${command.lexeme} option '${name}'.`, argument.name.span);
        valid = false;
      } else {
        options.set(name, argument.value);
      }
    }
    return valid ? { value, options } : null;
  }

  /**
   * Reports and skips a parenthesized group written directly after a command that uses command syntax. Recovery stops at
   * the end of the line, so an enclosing block keeps its closing brace.
   */
  public rejectAdjacentParenthesis(command: Token, message: string): boolean {
    if (
      !this.check(TokenKind.LeftParenthesis) ||
      this.peek().span.start.offset !== command.span.end.offset
    )
      return false;
    this.reportToken(parserDiagnosticCode.invalidMediaForm, message, this.peek());
    let depth = 0;
    let braces = 0;
    while (!this.check(TokenKind.Newline) && !this.check(TokenKind.EndOfFile)) {
      // An unclosed group never takes the closing brace of an enclosing block on the same line; braces opened inside
      // the group, as in an object argument, close there.
      if (depth > 0 && braces === 0 && this.check(TokenKind.RightBrace)) break;
      const token = this.advance();
      if (token.kind === TokenKind.LeftBrace) braces += 1;
      else if (token.kind === TokenKind.RightBrace) braces -= 1;
      else if (token.kind === TokenKind.LeftParenthesis) depth += 1;
      else if (token.kind === TokenKind.RightParenthesis && --depth === 0) break;
    }
    return true;
  }

  /**
   * A statement block; statements inside it are not part of an enclosing cue position or switch subject. A `}` missing
   * before what `atFollower` tells is reported there.
   */
  public *parseBlock(atFollower?: AtFollower): ParseTask<Block | null> {
    if (!findBlock(this, "Expected '{' to start the block.")) return null;
    return yield* parseChild(
      this.asStatements(this.parseOnce("block", this.#parseBlockStatements(atFollower))),
    );
  }

  *#parseBlockStatements(atFollower: AtFollower | undefined): ParseTask<Block | null> {
    const leftBrace = this.advance();
    this.skipNewlines();
    return yield* parseChild(this.finishBraceBlock(leftBrace, atFollower));
  }

  /** The statements of a block up to its closing brace, after its `{` and the newlines that follow it. */
  public *finishBraceBlock(leftBrace: Token, atFollower?: AtFollower): ParseTask<Block | null> {
    const statements: Statement[] = [];
    while (!this.check(TokenKind.RightBrace) && !this.check(TokenKind.EndOfFile)) {
      const startIndex = this.current;
      const diagnosticCount = this.diagnostics.length;
      const follower = atFollower === undefined ? null : followerHere(this, leftBrace, atFollower);
      this.#followerWord = follower === "word" ? startIndex : -1;
      const statement = follower === "certain" ? null : yield* parseChild(this.parseStatement());
      if (follower !== null && this.current === startIndex) {
        reportMissingBeforeFollower(this, leftBrace);
        this.#recordBlock(leftBrace, this.peek());
        this.#returnToLineEnd();
        return this.#block(leftBrace, statements);
      }
      if (statement !== null) statements.push(statement);
      this.endStatement(statement, startIndex, diagnosticCount, true);
    }
    return this.closeBlock(leftBrace) ? this.#block(leftBrace, statements) : null;
  }

  #block(leftBrace: Token, statements: Statement[]): Block {
    return Object.freeze({
      kind: "block",
      statements: Object.freeze(statements),
      span: spanFrom(leftBrace.span, this.previous().span),
    });
  }

  #parseAssignmentOrExpressionStatement(): AssignmentStatement | ExpressionStatement | null {
    const start = this.current;
    // `set score = 20`: no set starts here, so the `[` that a value needs after `set` is not what is missing.
    const setMessage = this.check(TokenKind.KeywordSet)
      ? statementStartMessage(this.tokens, start)
      : null;
    if (setMessage !== null) {
      this.advance();
      this.reportInsertion(parserDiagnosticCode.expectedDelimiter, setMessage);
      this.synchronizeStatement();
      return null;
    }
    const typeFirst = typeFirstMessage(this.tokens, start);
    const reported = this.diagnostics.length;
    const expression = this.parseExpression();
    // In `integer y = 5` the name was read as a unit.
    const unitError = typeFirst === null ? undefined : this.diagnostics.at(reported);
    if (unitError !== undefined)
      this.diagnostics.set(reported, Object.freeze({ ...unitError, message: typeFirst! }));
    if (expression === null) {
      this.synchronizeStatement();
      return null;
    }
    if (isAssignmentOperator(this.peek())) {
      const equalsInCall = this.current === this.#equalsInCall;
      const operatorKind = this.advance().kind;
      const operator: AssignmentStatement["operator"] =
        operatorKind === TokenKind.PlusEqual
          ? "+="
          : operatorKind === TokenKind.MinusEqual
            ? "-="
            : "=";
      this.skipContinuationNewlines();
      const value = this.parseRequiredExpression();
      if (value === null) {
        this.synchronizeStatement();
        return null;
      }
      if (!isAssignmentTarget(expression)) {
        if (unitError !== undefined) return null;
        this.reportSpan(
          parserDiagnosticCode.invalidAssignmentTarget,
          equalsInCall
            ? EQUALS_FOR_COLON.call
            : (typeFirst ??
                "The left side of an assignment must be a variable, property, or index."),
          expression.span,
        );
        return null;
      }
      return Object.freeze({
        kind: "assignmentStatement",
        operator,
        target: expression,
        value,
        span: spanFrom(expression.span, value.span),
      });
    }
    if (
      expression.kind !== "callExpression" &&
      !(expression.kind === "tagQueryExpression" && expression.select === "list") &&
      // A statement may discard the answer of `askBooleans(...)`, as that of a call.
      !(expression.kind === "interactionExpression" && expression.interactionKind === "booleans")
    ) {
      if (expression.kind === "identifier") {
        // The word alone, without a unit after it, is no statement: it is given back as the start of what follows.
        if (this.current - 1 === this.#followerWord) {
          this.current = this.#followerWord;
          return null;
        }
        this.reportSpan(
          parserDiagnosticCode.expectedStatement,
          expression.name === "fallback"
            ? "TeaseScript has no 'fallback': an 'end' returns to the file that called this one. Use 'call' to start a file that should come back here, and 'goto' or 'exit' where no call waits."
            : (statementStartMessage(this.tokens, start) ?? UNKNOWN_STATEMENT),
          expression.span,
        );
        this.synchronizeStatement();
        return null;
      }
      this.reportSpan(
        parserDiagnosticCode.invalidExpressionStatement,
        this.tokens[start] === this.shared.wrongHeaderOpening
          ? HEADER_LINE_MESSAGE
          : (statementStartMessage(this.tokens, start) ??
              "Only function or method calls may be used as expression statements."),
        expression.span,
      );
      return null;
    }
    return Object.freeze({
      kind: "expressionStatement",
      expression,
      span: copySpan(expression.span),
    });
  }

  public parseRequiredExpression(): Expression | null {
    return runParse(this.parseRequiredExpressionTask());
  }

  /**
   * The expression before the block of `if`, `while`, `repeat`, `for`, or `switch`, where the block's `{` ends a compact
   * interaction, so `if askBoolean { ... }` asks without a question.
   */
  public parseBlockHead(): Expression | null {
    const enclosing = this.blockEndsCompactInteraction;
    this.blockEndsCompactInteraction = true;
    try {
      return this.parseRequiredExpression();
    } finally {
      this.blockEndsCompactInteraction = enclosing;
    }
  }

  /** The condition of an `if` or `while`, a block head in which an `=` is reported and read as `==`. */
  public parseCondition(): Expression | null {
    this.#conditionPart = this.current;
    return this.parseBlockHead();
  }

  public parseExpression(): Expression | null {
    return runParse(this.parseOr());
  }

  public *parseRequiredExpressionTask(
    missing: string | EqualsRule = "Expected an expression.",
  ): ParseTask<Expression | null> {
    const mark = this.mark();
    const expression = yield* parseChild(this.parseOr());
    if (expression === null)
      this.reportMissing(mark, parserDiagnosticCode.expectedExpression, missing);
    return expression;
  }

  /** Whether a name, also one that is a word of the language, has a `=`, as in `who = "Bo"`. */
  public atNameWithEquals(): boolean {
    return isWord(this.peek()) && this.peek(1).kind === TokenKind.Equal;
  }

  /** Whether one of `names` follows the `,` here with a `=`, as in `showButton "Go", timeout = 5 s`. */
  public atOptionWithEquals(names: readonly string[]): boolean {
    const offset = this.offsetAfterComma();
    return (
      offset !== null &&
      names.includes(this.peek(offset).lexeme) &&
      this.peek(offset + 1).kind === TokenKind.Equal
    );
  }

  /** Whether `value`, which was just read, is a name with a `=` after it, as in `playAudio file = "a.mp3"`. */
  public isNameWithEquals(value: Expression | null): value is Identifier {
    return (
      value?.kind === "identifier" &&
      this.check(TokenKind.Equal) &&
      this.previous().span.start.offset === value.span.start.offset
    );
  }

  /**
   * Keeps what to say about such a `,` after a command that ends here (see `noteAtEnd`): `message`, and `otherwise` for
   * another word on the same line. A list, a call or a `say` that took the `,` as its own ends at the `=`, which may
   * then be a comparison, too. A command inside this one that ends here keeps its note where it has the option, or where
   * its own error is enough.
   */
  public noteOptionWithEquals(
    names: readonly string[],
    message: EqualsRule | null,
    otherwise?: string,
  ): void {
    if (this.keptNote() === null) return;
    if (message !== null && this.atOptionWithEquals(names)) {
      const equals = this.current + this.offsetAfterComma()! + 1;
      if (this.#endNote?.equals?.at !== equals)
        this.#endNote = {
          at: this.current,
          note: message,
          equals: { at: equals, note: { ...message, mayCompare: true } },
        };
    } else if (
      otherwise !== undefined &&
      this.keptNote() === undefined &&
      this.check(TokenKind.Comma) &&
      isWord(this.peek(1)) &&
      this.peek(2).kind === TokenKind.Equal
    )
      this.noteAtEnd(otherwise);
  }

  /**
   * Keeps what to say about the token here, in case the statement, or the part of one, around the command that ends
   * here cannot go on; `null` where an error before it is enough for the statement.
   */
  public noteAtEnd(note: EndNote): void {
    this.#endNote = { at: this.current, note };
  }

  /**
   * The note for the token here as it was kept, `undefined` without one. A command that ends here asks this, not
   * `noteHere`: of many commands inside each other, each would read the options that follow again.
   */
  public keptNote(): EndNote | undefined {
    const { equals } = this.#endNote ?? {};
    if (equals?.at === this.current) return equals.note;
    return this.#endNote?.at === this.current ? this.#endNote.note : undefined;
  }

  /** What the note for the token here says, `undefined` without one. */
  public noteHere(): string | EqualsRule | null | undefined {
    const note = this.keptNote();
    return typeof note === "function" ? note() : note;
  }

  /** Reports that the part of a statement being read cannot go on here, as the command before it noted or as `message`. */
  public reportPartEnd(
    code: (typeof parserDiagnosticCode)[keyof typeof parserDiagnosticCode],
    message: string | EqualsRule,
    opener?: number,
  ): void {
    this.reportInsertion(code, this.noteHere() ?? message, opener);
  }

  /** What to say about a number at `at` that follows a number and a comma, as in `1,5` (see `numberWithCommaMessage`). */
  public numberWithComma(at = this.current, separate?: string): string | null {
    return numberWithCommaMessage(this.tokens, at, separate);
  }

  /**
   * Parses the value after a `:` that requires one. Newlines after the colon continue the statement unless the next
   * line plainly starts something else; the value is then missing, and the token stays for the enclosing recovery.
   * Inside brackets, a `say` or a command that gives a value is the value where it fills its place there.
   */
  public *parseColonValueTask(required: boolean): ParseTask<Expression | null> {
    if (this.check(TokenKind.Newline)) {
      this.skipContinuationNewlines();
      if (yield* parseChild(this.#commandFillsPlace()))
        return yield* parseChild(this.parseOnce("lineValue", this.parseOr()));
      if (this.#startsNonValueLine()) {
        if (required) {
          this.reportInsertion(parserDiagnosticCode.expectedExpression, "Expected an expression.");
        }
        return null;
      }
    }
    return yield* parseChild(required ? this.parseRequiredExpressionTask() : this.parseOr());
  }

  /** A statement, a property or choice key, a closing delimiter, or the end of the file. */
  #startsNonValueLine(): boolean {
    const token = this.peek();
    const next = this.peek(1).kind;
    if ((isWord(token) || token.kind === TokenKind.NumberLiteral) && next === TokenKind.Colon)
      return true;
    switch (token.kind) {
      case TokenKind.EndOfFile:
      case TokenKind.RightBrace:
      case TokenKind.RightParenthesis:
      case TokenKind.RightBracket:
        return true;
      case TokenKind.KeywordSpeaker:
        return next === TokenKind.Identifier;
      default:
        return this.atStatementStart();
    }
  }

  /**
   * Whether the line here starts with a `say`, `showButton` or `showPopup` that is the value of the `:` above it: inside
   * brackets, where a comma or the closing bracket follows it (V30 §37). Below an unfinished `keep(line:`, where neither
   * does, it is a statement.
   */
  *#commandFillsPlace(): ParseTask<boolean> {
    if (
      !this.insideDelimiters ||
      !this.atStatementStart() ||
      !(this.check(TokenKind.KeywordSay) || commandFacts(this.peek().lexeme)?.value === true)
    )
      return false;
    const opener = this.#openerKind();
    const ahead = yield* parseChild(this.#pastValueHere());
    if (ahead === null) return false;
    ahead.skipNewlines();
    return ahead.check(TokenKind.Comma) || OPENERS[ahead.peek().kind] === opener;
  }

  public *parseOr(): ParseTask<Expression | null> {
    const diagnosticCount = this.diagnostics.length;
    const inCondition = this.current === this.#conditionPart;
    const expression = yield* parseChild(
      this.#parseLogical("or", TokenKind.KeywordOr, TokenKind.Pipe, () =>
        this.#parseLogical("and", TokenKind.KeywordAnd, TokenKind.Ampersand, () =>
          this.#parseNot(),
        ),
      ),
    );
    // Nothing outside binds to the whole expression, so only now are the readings of an unclear `otherwise` in it whole.
    if (expression !== null && this.diagnostics.length === diagnosticCount + 1)
      this.#offerOtherwiseReadings(expression, diagnosticCount);
    if (!inCondition && this.check(TokenKind.Equal)) this.#equalOfInnerValue = this.current;
    return expression;
  }

  /** `operand (and operand)*`, or with `or`: the word, or another language's `&&`, `&`, `||` or `|`, between. */
  *#parseLogical(
    operator: "and" | "or",
    word: TokenKind,
    symbol: TokenKind,
    parseOperand: () => ParseTask<Expression | null>,
  ): ParseTask<Expression | null> {
    const inCondition = this.current === this.#conditionPart;
    let expression = yield* parseChild(parseOperand());
    while (expression !== null) {
      const token = this.#matchOperator(word) ?? this.#matchSymbol(symbol, "oneOrTwo");
      if (token === null) break;
      this.skipContinuationNewlines();
      if (inCondition) this.#conditionPart = this.current;
      const mark = this.mark();
      const right = yield* parseChild(parseOperand());
      if (right === null) {
        this.#reportMissingOperand(operator, `Expected an expression after '${operator}'.`, mark);
        return null;
      }
      const left = expression;
      expression = this.#binary(left, right, operator, token);
      this.#reportOtherwiseOperand(expression, left);
      this.#reportOtherwiseOperand(expression, right);
    }
    return expression;
  }

  *#parseNot(): ParseTask<Expression | null> {
    const operators: Token[] = [];
    const inCondition = this.current === this.#conditionPart;
    while (this.matchNot()) {
      operators.push(this.previous());
      this.skipContinuationNewlines();
    }
    if (inCondition) this.#conditionPart = this.current;
    const mark = this.mark();
    let expression = yield* parseChild(this.#parseComparison());
    if (expression === null) {
      if (operators.length > 0)
        this.#reportMissingOperand("not", "Expected an expression after 'not'.", mark);
      return null;
    }
    const operand = expression;
    for (let index = operators.length - 1; index >= 0; index -= 1) {
      expression = this.#unary(operators[index]!, expression, "not");
    }
    if (operators.length > 0) this.#reportOtherwiseOperand(expression, operand);
    return expression;
  }

  *#parseComparison(): ParseTask<Expression | null> {
    const diagnosticCount = this.diagnostics.length;
    // An assignment below an unfinished condition, as below `if ready and`, starts its line.
    const comparesWithEqual =
      this.current === this.#conditionPart && this.previous().kind !== TokenKind.Newline;
    const left = yield* parseChild(this.#parseOtherwise());
    if (left === null) return null;
    let expression: Expression;
    if (this.check(TokenKind.KeywordIs)) {
      expression = yield* parseChild(this.#parseTypeTestTask(left));
      if (expression !== left) this.#reportOtherwiseOperand(expression, left);
    } else if (
      isComparisonKind(this.peek().kind) ||
      (comparesWithEqual &&
        this.diagnostics.length === diagnosticCount &&
        !isOtherwise(left) &&
        (yield* parseChild(this.#atEqualForComparison())))
    ) {
      const operator = this.#comparisonOperator();
      // `===` and `!==` of other languages, which are read as `==` and `!=`.
      if (
        (operator.kind === TokenKind.EqualEqual || operator.kind === TokenKind.BangEqual) &&
        this.check(TokenKind.Equal) &&
        this.peek().span.start.offset === operator.span.end.offset
      ) {
        const extra = this.advance();
        this.reportSpan(
          parserDiagnosticCode.foreignForm,
          FOREIGN_FORMS.get(operator.lexeme + extra.lexeme)!.message,
          spanFrom(operator.span, extra.span),
        );
      }
      this.skipContinuationNewlines();
      const leftQuotable = this.diagnostics.length === diagnosticCount;
      const right = yield* parseChild(
        this.#parseOperand(
          operator.lexeme,
          () => this.#parseOtherwise(),
          "Expected an expression after the comparison operator.",
          (operators, value, quotable) =>
            this.#reportNotAfterComparison(
              left,
              operator,
              operators,
              value,
              leftQuotable && quotable,
            ),
        ),
      );
      if (right === null) return null;
      expression = this.#binary(left, right, binaryOperator(operator), operator.span);
      this.#reportOtherwiseOperand(expression, left);
      this.#reportOtherwiseOperand(expression, right);
    } else {
      return left;
    }
    if (isComparisonKind(this.peek().kind) || this.check(TokenKind.KeywordIs)) {
      this.reportToken(
        parserDiagnosticCode.chainedComparison,
        "Comparisons may not be chained.",
        this.peek(),
      );
      while (isComparisonKind(this.peek().kind) || this.check(TokenKind.KeywordIs)) {
        if (this.check(TokenKind.KeywordIs)) {
          yield* parseChild(this.#parseTypeTestTask(expression));
          continue;
        }
        this.advance();
        this.skipContinuationNewlines();
        // The chain has its error already, so a `not` here, as in `a == b == not c`, is read without another one.
        for (let first = true; this.matchNot(first); first = false) this.skipContinuationNewlines();
        yield* parseChild(this.#parseOtherwise());
      }
    }
    return expression;
  }

  /**
   * Whether `==` would do for the `=` here, after a value that may be compared: another such value starts on the line,
   * without errors, and no second comparison follows. An `=` before an operator, as in `=>`, or before the block is
   * another mistake.
   */
  *#atEqualForComparison(): ParseTask<boolean> {
    if (
      !this.check(TokenKind.Equal) ||
      this.current === this.#equalOfInnerValue ||
      !isExpressionStart(this.peek(1))
    )
      return false;
    const speculative = this.#speculation(this.current + 1);
    speculative.#lineBreaks = this.#lineBreaks;
    speculative.blockEndsCompactInteraction = this.blockEndsCompactInteraction;
    const right = yield* parseChild(speculative.#parseOtherwise());
    return (
      right !== null &&
      !isOtherwise(right) &&
      speculative.diagnostics.length === 0 &&
      !isComparisonKind(speculative.peek().kind) &&
      !speculative.check(TokenKind.KeywordIs) &&
      !speculative.check(TokenKind.Equal)
    );
  }

  /** Reads a comparison operator, or an `=` in its place, which is reported and read as `==`. */
  #comparisonOperator(): Token {
    const operator = this.advance();
    if (operator.kind !== TokenKind.Equal) return operator;
    this.diagnostics.push(
      createDiagnostic(
        DiagnosticSeverity.Error,
        this.insideDelimiters
          ? parserDiagnosticCode.expectedDelimiter
          : parserDiagnosticCode.expectedBlock,
        "'=' gives a variable a value. Write '==' to compare two values.",
        createSourceSpan(operator.span.start, operator.span.start),
      ),
    );
    return Object.freeze({ kind: TokenKind.EqualEqual, lexeme: "==", span: operator.span });
  }

  /**
   * The operand after `symbol`, a comparison, `otherwise`, arithmetic, a range, or a sign, which `parse` reads, or
   * `missing` without one: its message, or what reports it. `not` binds more loosely than each of them (V30 §5), so
   * `x == not a` has no operand after the `==`: `report` gives the one error for the `not`, and the rest is read as
   * `x == (not a)`, so that nothing after it reports another error. `report` hears whether the operand is free of errors
   * of its own, which the `??` of `x == not a ?? b` is not.
   */
  *#parseOperand(
    symbol: string,
    parse: () => ParseTask<Expression | null>,
    missing: string | ((mark: ParseMark) => void),
    report: (operators: readonly Token[], value: Expression, quotable: boolean) => void,
  ): ParseTask<Expression | null> {
    const operators: Token[] = [];
    while (this.matchNot(operators.length === 0)) {
      operators.push(this.previous());
      this.skipContinuationNewlines();
    }
    const mark = this.mark();
    let value = yield* parseChild(parse());
    if (value === null) {
      if (operators.length > 0)
        this.#reportMissingOperand("not", "Expected an expression after 'not'.", mark);
      else if (typeof missing === "string") this.#reportMissingOperand(symbol, missing, mark);
      else missing(mark);
      return null;
    }
    if (operators.length === 0) return value;
    report(operators, value, this.diagnostics.length === mark.diagnostics);
    for (let index = operators.length - 1; index >= 0; index -= 1) {
      value = this.#unary(operators[index]!, value, "not");
    }
    return value;
  }

  /**
   * Reports the value missing after `symbol`, unless the operand reported its own error, as the `==` of `a and x ==`
   * does. Before the `{` that ends a block head, as in `if x == {`, the message says that the `{` starts the block.
   */
  #reportMissingOperand(symbol: string, message: string, mark: ParseMark): void {
    this.reportMissing(
      mark,
      parserDiagnosticCode.expectedExpression,
      this.#atHeadBlock()
        ? `Expected a value after '${symbol}': the '{' that follows starts the block. Write the value before the '{'.`
        : message,
    );
  }

  /**
   * Reports `not` right after a comparison operator. The message quotes the code as written in two forms that compile:
   * the opposite comparison, and the `not` in parentheses after `==` or `!=`, or before the whole comparison after `<`,
   * `<=`, `>`, or `>=`, which do not compare true and false. Two `not`s cancel out. An operand with an error of its own,
   * as the `??` of `x ?? false == not a`, is not quoted, nor an `otherwise` without parentheses, which needs them here.
   */
  #reportNotAfterComparison(
    left: Expression,
    operator: Token,
    operators: readonly Token[],
    value: Expression,
    quotable: boolean,
  ): void {
    const symbol = operator.lexeme;
    this.#reportNotReadings(
      symbol,
      left,
      operators,
      value,
      quotable && !isOtherwise(left) && !isOtherwise(value),
      ["x", "a"],
      (compared, negated) => {
        if (operators.length % 2 === 0) return [`${compared} ${symbol} ${negated}`];
        const opposite = `${compared} ${OPPOSITE_COMPARISONS[symbol]!} ${negated}`;
        return symbol === "==" || symbol === "!="
          ? [opposite, `${compared} ${symbol} (not ${negated})`]
          : [opposite, `not (${compared} ${symbol} ${negated})`];
      },
    );
  }

  /**
   * Reports `not` right after `symbol`, quoting the code to write: `readings` of the source text of `left` and of the
   * operand after the `not`s. Only a short expression is quoted, as for `otherwise` (see `#offerOtherwiseReadings`), and
   * one without errors of its own; the readings of `example` stand in for it.
   */
  #reportNotReadings(
    symbol: string,
    left: Expression,
    operators: readonly Token[],
    value: Expression,
    quotable: boolean,
    example: readonly [string, string],
    readings: (left: string, value: string) => string[],
  ): void {
    let written: string[] | undefined;
    if (quotable && value.span.end.offset - left.span.start.offset <= 240) {
      written = readings(this.textOf(left.span, left.span), this.textOf(value.span, value.span));
      if (!written.every((reading) => reading.length <= 60 && !reading.includes("\n")))
        written = undefined;
    }
    const quoted = (written ?? readings(...example)).map((reading) => `'${reading}'`).join(", or ");
    this.reportSpan(
      parserDiagnosticCode.expectedExpression,
      `'not' cannot follow '${symbol}' directly. Write ${written === undefined ? "it as in " : ""}${quoted}.`,
      operators[0]!.span,
    );
  }

  /**
   * Reports `not` right after arithmetic, a sign, or a range operator, which cannot use the true or false it gives,
   * also in parentheses, so the message names no grouping.
   */
  #reportNotAfterArithmetic(symbol: string, operators: readonly Token[]): void {
    const user = symbol === ".." || symbol === "..=" ? "a range" : `'${symbol}'`;
    this.reportSpan(
      parserDiagnosticCode.expectedExpression,
      `'not' cannot follow '${symbol}': it gives true or false, which ${user} cannot use. Remove the 'not'.`,
      operators[0]!.span,
    );
  }

  /** `value is T` or `value is not T`; the right operand is a type, not a value (ADR 0021). */
  *#parseTypeTestTask(value: Expression): ParseTask<Expression> {
    this.advance();
    this.skipContinuationNewlines();
    const negated = this.matchNot();
    this.skipContinuationNewlines();
    const first = this.peek();
    if (this.atComparedValue()) {
      const diagnosticCount = this.diagnostics.length;
      const compared = yield* parseChild(this.#parseOtherwise());
      let word = compared;
      while (word?.kind === "parenthesizedExpression") word = word.expression;
      const test = negated ? "is not" : "is";
      // Before any other sign, as in `text | flags.ready`, the word may be a part of a value.
      const alone =
        this.diagnostics.length === diagnosticCount &&
        (this.#atHeadBlock() || AFTER_TYPE_TEST.has(this.peek().kind));
      this.reportSpan(
        parserDiagnosticCode.invalidType,
        (alone && word?.kind === "rangeExpression" ? rangeAfterIs(test, value, word) : null) ??
          (alone && word?.kind === "identifier"
            ? notATypeAfter(test, word.name)
            : `'${test}' checks a type. Use '${negated ? "!=" : "=="}' to compare values.`),
        compared?.span ?? first.span,
      );
      return value;
    }
    const opener = this.#openerKind();
    const type = yield* parseChild(
      parseTypeTask(
        this,
        opener === TokenKind.LeftParenthesis || opener === TokenKind.LeftBracket
          ? "delimitedTypeTest"
          : "typeTest",
      ),
    );
    if (type === null) return value;
    // The test ends at the type's last token: a group without a postfix spans only its inner type, without the `)`.
    const last = this.previous();
    // A type test ends its operand too (see `#parseMultiplicative`).
    this.current = this.#afterLineBreak(this.current, true);
    return Object.freeze({
      kind: "typeTestExpression",
      value,
      type,
      negated,
      span: spanFrom(value.span, last.span),
    });
  }

  /** Whether the right operand of `is`, after any `(`, starts a value rather than a type, as in `is ("happy")`. */
  public atComparedValue(): boolean {
    let offset = 0;
    while (
      this.peek(offset).kind === TokenKind.LeftParenthesis ||
      this.peek(offset).kind === TokenKind.Newline
    ) {
      offset += 1;
    }
    const token = this.peek(offset);
    // The type is missing before the `{` of the block, as in `if x is {`.
    if (offset === 0 && this.#atHeadBlock()) return false;
    // `set[1]` is a set value; `set` alone, or `set[]` for a list of sets, is a type.
    if (
      token.kind === TokenKind.KeywordSet &&
      this.peek(offset + 1).kind === TokenKind.LeftBracket &&
      this.peek(offset + 2).kind !== TokenKind.RightBracket
    )
      return true;
    return !isTypeWord(token) && isExpressionStart(token);
  }

  /**
   * `a otherwise b`, left-associative, between the ranges and the comparisons. Next to any other operator it needs
   * parentheses, because the fallback could be meant for its nearest value or for all of that operator's operand (V30 §5,
   * §18): this reports arithmetic and ranges, and `#reportOtherwiseOperand` the operators that bind more loosely.
   */
  *#parseOtherwise(): ParseTask<Expression | null> {
    const diagnosticCount = this.diagnostics.length;
    let expression = yield* parseChild(this.#parseRange());
    while (expression !== null) {
      const word = this.#matchOperator(TokenKind.KeywordOtherwise);
      const operator = word ?? this.#matchSymbol(TokenKind.Question, "two");
      if (operator === null) break;
      this.skipContinuationNewlines();
      const left = expression;
      // Arithmetic before `otherwise` needs parentheses too, which only its own message names (see below).
      const leftQuotable =
        this.diagnostics.length === diagnosticCount && !isArithmetic(left) && !isSign(left);
      const right = yield* parseChild(
        this.#parseOperand(
          "otherwise",
          () => this.#parseRange(),
          "Expected a fallback value after 'otherwise'.",
          (operators, value, quotable) => {
            // A `??` has its one error already (V30 §39).
            if (word === null) return;
            this.#reportNotReadings(
              "otherwise",
              left,
              operators,
              value,
              leftQuotable && quotable,
              ["a", "b"],
              (fallen, fallback) => [
                operators.length % 2 === 0
                  ? `${fallen} otherwise ${fallback}`
                  : `${fallen} otherwise (not ${fallback})`,
              ],
            );
          },
        ),
      );
      if (right === null) return null;
      const otherwise = this.#binary(expression, right, "otherwise", operator);
      // A `??` has its one error already (V30 §39), and so has a `not` that starts the fallback, which only
      // `#parseOperand` reads there: the parentheses follow once both are written as they should be.
      if (
        word === null ||
        (right.kind === "unaryExpression" && right.operator === "not") ||
        this.#reportMixedOtherwise(expression, right, operator)
      )
        this.shared.faultyOtherwise.add(otherwise);
      expression = otherwise;
    }
    return expression;
  }

  /**
   * Reports an operand of `otherwise` that is arithmetic or a range without parentheses (owner decision on #850), and
   * tells whether it did. A sign before the fallback, as in `otherwise -1`, can be read only one way.
   */
  #reportMixedOtherwise(left: Expression, right: Expression, operator: SourceSpan): boolean {
    if (!isArithmetic(left) && !isSign(left) && !isArithmetic(right)) return false;
    this.reportSpan(parserDiagnosticCode.mixedOtherwise, UNCLEAR_OTHERWISE, operator);
    return true;
  }

  /**
   * Reports an `otherwise` without parentheses as an operand of `whole`: a comparison, a type test, `not`, `and`, or `or`
   * (owner decision on #1243). In a chain, the error is at the `otherwise` next to the operator: the last one before it,
   * and the first one after it.
   */
  #reportOtherwiseOperand(whole: Expression, operand: Expression): void {
    if (!isOtherwise(operand)) return;
    let next = operand;
    if (operand.span.start.offset !== whole.span.start.offset)
      while (isOtherwise(next.left)) next = next.left;
    if (this.shared.faultyOtherwise.has(next)) return;
    this.reportSpan(parserDiagnosticCode.mixedOtherwise, UNCLEAR_OTHERWISE, next.operatorSpan);
  }

  /**
   * Offers both readings of the `otherwise` with the error at `index`, when that is the only error in `expression`,
   * which nothing outside binds to (see `parseOr`): the fallback for the values next to it, and for all of each side of
   * it. `offerFix` names them once it has proved them. Only a short expression is quoted, which also keeps
   * a long chain from being written out.
   */
  #offerOtherwiseReadings(expression: Expression, index: number): void {
    if (
      this.shared.source === null ||
      expression.span.end.offset - expression.span.start.offset > 240
    )
      return;
    // Looked up after the length: the error may lie deep in a part taken over (see `parseOnce`), and every expression
    // around it asks again.
    const error = this.diagnostics.get(index);
    if (error.code !== parserDiagnosticCode.mixedOtherwise) return;
    // The chain of `otherwise` with the error's operator, an operand of the operators that bind more loosely.
    const at = error.span.start.offset;
    let chain = expression;
    for (;;) {
      if (chain.kind === "binaryExpression") {
        if (chain.operator === "otherwise") break;
        chain = at < chain.right.span.start.offset ? chain.left : chain.right;
      } else if (chain.kind === "unaryExpression" && chain.operator === "not")
        chain = chain.operand;
      else if (chain.kind === "typeTestExpression") chain = chain.value;
      else return;
    }
    // Its values in order.
    const values: Expression[] = [];
    let found = false;
    let link: Expression = chain;
    for (; isOtherwise(link); link = link.left) {
      found ||= link.operatorSpan.start.offset === at;
      values.push(link.right);
    }
    values.push(link);
    values.reverse();
    if (!found) return;
    const first = values[0]!;
    const last = values.at(-1)!;
    const beforeLast = values.at(-2)!;
    // The values next to the chain's ends: the last one of its first value and the first one of its last value.
    let near = first;
    while (isArithmetic(near) || isSign(near))
      near = isSign(near) ? near.operand : near.kind === "binaryExpression" ? near.right : near.end;
    let nearFallback = last;
    while (isArithmetic(nearFallback))
      nearFallback =
        nearFallback.kind === "binaryExpression" ? nearFallback.left : nearFallback.start;
    // The source text of a part from one value to another starts with that of the first value and ends with that of the
    // last one.
    const text = (from: Expression, to: Expression = from) => this.textOf(from.span, to.span);
    const whole = text(expression);
    const start = text(expression, near).length - text(near).length;
    const end = whole.length - (text(nearFallback, expression).length - text(nearFallback).length);
    const subject = text(expression, first);
    const fallback = text(last, expression);
    const grouped = (part: string, alone: boolean) => (alone ? part : `(${part})`);
    const left = grouped(
      subject,
      expression.span.start.offset === first.span.start.offset &&
        !isArithmetic(first) &&
        !isSign(first),
    );
    const right = grouped(
      fallback,
      expression.span.end.offset === last.span.end.offset && !isArithmetic(last),
    );
    const middle = text(first, last).slice(text(first).length, -text(last).length);
    const readings = [
      {
        code: `${whole.slice(0, start)}(${whole.slice(start, end)})${whole.slice(end)}`,
        subject: text(near, beforeLast),
        fallback: text(nearFallback),
      },
      {
        code: `${left}${middle}${right}`,
        subject:
          values.length === 2
            ? subject
            : `${left}${text(first, beforeLast).slice(text(first).length)}`,
        fallback,
      },
    ];
    if (!readings.every(({ code }) => code.length <= 60 && !code.includes("\n"))) return;
    const named = readings.map(
      ({ code, subject, fallback }) =>
        ` '${code}' uses ${SIMPLE_FALLBACK.test(fallback) ? fallback : `'${fallback}'`} when '${subject}' is null.`,
    );
    this.offerFix(
      index,
      `${UNCLEAR_OTHERWISE}${named.join("")}`,
      readings.map(({ code }) => ({
        start: expression.span.start.offset,
        end: expression.span.end.offset,
        code,
        expression: true,
      })),
    );
  }

  /**
   * Offers code for the error at `index`, whose message says the fix in words: `quoted`, a message that shows the code,
   * replaces it when the statement ends, but only if the file lexes without an error, the statement has no other error,
   * and with each of `pastes` in place the statement parses without any error, also as one expression where a paste
   * asks for it (#1268). The parses together read at most `SharedParse.proofBudget` characters.
   */
  public offerFix(index: number, quoted: string, pastes: readonly FixPaste[]): void {
    if (this.shared.source !== null)
      this.#fixOffers.push({ index, error: this.diagnostics.get(index), quoted, pastes });
  }

  /**
   * Settles the fixes offered for the statement that starts at token `start`, whose errors begin at `diagnosticCount`.
   * A statement inside a block, such as a media cue, may not parse on its own, so a fix that fails there although the
   * statement has no other error is tried again in the statement around it, up to one of the file (`outermost`).
   */
  #settleFixOffers(start: number, diagnosticCount: number, outermost: boolean): void {
    const offers = this.#fixOffers;
    let first = offers.length;
    while (first > 0 && offers[first - 1]!.index >= diagnosticCount) first -= 1;
    if (first === offers.length) return;
    const source = this.shared.source!;
    const from = this.tokens[start]!.span.start.offset;
    const to = this.lastEnd();
    const alone = this.diagnostics.length === diagnosticCount + 1;
    const retried: typeof offers = [];
    for (const offer of offers.splice(first)) {
      if (
        !alone ||
        this.diagnostics.get(offer.index) !== offer.error ||
        offer.pastes.some(({ start, end }) => start < from || end > to)
      )
        continue;
      const pasted = offer.pastes.map(
        ({ start, end, code }) => `${source.slice(from, start)}${code}${source.slice(end, to)}`,
      );
      const cost = pasted.reduce((sum, text) => sum + text.length, 0);
      if (cost > this.shared.proofBudget) continue;
      this.shared.proofBudget -= cost;
      const proved = offer.pastes.every(({ start, code, expression }, index) => {
        const { result } = parseSource(pasted[index]!, false);
        return (
          result.diagnostics.length === 0 &&
          (!expression || spansNode(result.program, start - from, start - from + code.length))
        );
      });
      if (proved)
        this.diagnostics.set(offer.index, Object.freeze({ ...offer.error, message: offer.quoted }));
      else if (!outermost) retried.push(offer);
    }
    for (const offer of retried) offers.push(offer);
  }

  *#parseRange(): ParseTask<Expression | null> {
    const left = yield* parseChild(this.#parseAdditive());
    if (
      left === null ||
      (!this.check(TokenKind.RangeExclusive) && !this.check(TokenKind.RangeInclusive))
    ) {
      return left;
    }
    const operator = this.advance();
    this.skipContinuationNewlines();
    const right = yield* parseChild(
      this.#parseOperand(
        operator.lexeme,
        () => this.#parseAdditive(),
        "Expected an expression after the range operator.",
        (operators) => this.#reportNotAfterArithmetic(operator.lexeme, operators),
      ),
    );
    if (right === null) return null;
    const expression: Expression = Object.freeze({
      kind: "rangeExpression",
      start: left,
      end: right,
      inclusive: operator.kind === TokenKind.RangeInclusive,
      span: spanFrom(left.span, right.span),
    });
    if (this.check(TokenKind.RangeExclusive) || this.check(TokenKind.RangeInclusive)) {
      this.reportToken(
        parserDiagnosticCode.chainedRange,
        "Ranges may not be chained.",
        this.peek(),
      );
      while (this.check(TokenKind.RangeExclusive) || this.check(TokenKind.RangeInclusive)) {
        this.advance();
        this.skipContinuationNewlines();
        yield* parseChild(this.#parseAdditive());
      }
    }
    return expression;
  }

  *#parseAdditive(): ParseTask<Expression | null> {
    let expression = yield* parseChild(this.#parseMultiplicative());
    while (expression !== null && (this.check(TokenKind.Plus) || this.check(TokenKind.Minus))) {
      const operator = this.advance();
      this.skipContinuationNewlines();
      const right = yield* parseChild(
        this.#parseOperand(
          operator.lexeme,
          () => this.#parseMultiplicative(),
          "Expected an expression after the arithmetic operator.",
          (operators) => this.#reportNotAfterArithmetic(operator.lexeme, operators),
        ),
      );
      if (right === null) return null;
      expression = this.#binary(expression, right, binaryOperator(operator), operator.span);
    }
    return expression;
  }

  *#parseMultiplicative(): ParseTask<Expression | null> {
    let expression = yield* parseChild(this.#parseUnaryArithmetic());
    while (expression !== null) {
      // Every operand but a type test ends here, also one with a unit, so each level above finds what goes on.
      this.current = this.#afterLineBreak(this.current, true);
      if (
        !this.check(TokenKind.Star) &&
        !this.check(TokenKind.Slash) &&
        !this.check(TokenKind.Percent)
      )
        break;
      const operator = this.advance();
      this.skipContinuationNewlines();
      const operandAt = this.current;
      const right = yield* parseChild(
        this.#parseOperand(
          operator.lexeme,
          () => this.#parseUnaryArithmetic(),
          (mark) =>
            this.#reportMissingOperand(
              operator.lexeme,
              otherAssignmentMessage(this.tokens, operandAt) ??
                percentageMessage(this.tokens, operandAt) ??
                "Expected an expression after the arithmetic operator.",
              mark,
            ),
          (operators) => this.#reportNotAfterArithmetic(operator.lexeme, operators),
        ),
      );
      if (right === null) return null;
      expression = this.#binary(expression, right, binaryOperator(operator), operator.span);
    }
    return expression;
  }

  *#parseUnaryArithmetic(): ParseTask<Expression | null> {
    const before = this.tokens[this.current - 1];
    // `count++` and `count--` of other languages: one sign that touches the same sign between values, with no value
    // after it. A line goes on after a binary operator but not after a sign (V30 §1), so this sign ends its line.
    const touching =
      before !== undefined &&
      this.peek().kind === before.kind &&
      before.span.end.offset === this.peek().span.start.offset;
    const operators: Token[] = [];
    while (this.check(TokenKind.Plus) || this.check(TokenKind.Minus)) {
      operators.push(this.advance());
      if (!touching || operators.length > 1) this.skipContinuationNewlines();
    }
    const sign = operators.at(-1);
    if (sign === undefined) return yield* parseChild(this.#parsePostfix());
    const increment =
      touching && operators.length === 1
        ? FOREIGN_FORMS.get(before!.lexeme + sign.lexeme)
        : undefined;
    let expression = yield* parseChild(
      this.#parseOperand(
        sign.lexeme,
        () => this.#parseUnaryArithmetic(),
        increment === undefined
          ? "Expected an expression after the unary operator."
          : (mark) =>
              this.reportMissing(
                mark,
                parserDiagnosticCode.foreignForm,
                increment.message,
                spanFrom(before!.span, sign.span),
              ),
        (nots) => this.#reportNotAfterArithmetic(sign.lexeme, nots),
      ),
    );
    if (expression === null) return null;
    for (let index = operators.length - 1; index >= 0; index -= 1) {
      const operator = operators[index]!;
      // EVIDENCE: invariant: operators contains only the plus/minus tokens collected by the loop above.
      expression = this.#unary(operator, expression, operator.lexeme as "+" | "-");
    }
    return expression;
  }

  *#parsePostfix(): ParseTask<Expression | null> {
    const start = this.current;
    let expression = yield* parseChild(this.#parsePrimary());
    while (expression !== null) {
      this.current = this.#afterLineBreak(this.current);
      if (this.match(TokenKind.Dot)) {
        if (!isWord(this.peek())) {
          this.reportInsertion(
            parserDiagnosticCode.expectedPropertyAfterDot,
            "Expected a property name after '.'.",
          );
          return expression;
        }
        const property = this.identifier(this.advance());
        expression = Object.freeze({
          kind: "propertyAccessExpression",
          object: expression,
          property,
          span: spanFrom(expression.span, property.span),
        } satisfies PropertyAccessExpression);
        continue;
      }
      if (this.match(TokenKind.LeftBracket)) {
        const start = expression;
        const opener = this.current - 1;
        this.skipNewlines();
        if (this.atGroupEnd(true)) {
          this.reportMissingCloser(
            parserDiagnosticCode.expectedExpression,
            "Expected an expression.",
          );
          return expression;
        }
        const index = yield* parseChild(this.withinDelimiters(this.parseRequiredExpressionTask()));
        this.skipNewlines();
        if (index === null || !this.match(TokenKind.RightBracket)) {
          if (index !== null) {
            this.reportPartEnd(
              parserDiagnosticCode.expectedDelimiter,
              "Expected ']' after the index expression.",
              opener,
            );
          }
          return expression;
        }
        expression = Object.freeze({
          kind: "indexExpression",
          object: start,
          index,
          span: spanFrom(start.span, this.previous().span),
        });
        continue;
      }
      if (this.match(TokenKind.LeftParenthesis)) {
        if (
          expression.kind === "identifier" &&
          (expression.name === "findImages" || expression.name === "findScripts")
        ) {
          expression = yield* parseChild(
            this.withinDelimiters(
              finishFindQuery(
                this,
                expression,
                this.previous(),
                expression.name === "findImages" ? "images" : "scripts",
              ),
            ),
          );
          continue;
        }
        expression = yield* parseChild(
          this.withinDelimiters(this.finishCall(expression, this.previous())),
        );
        continue;
      }
      break;
    }
    return expression === null ? null : parseUnitSuffix(this, expression, start);
  }

  public *finishCall(callee: Expression, left: Token): ParseTask<CallExpression> {
    const opener = this.current - 1;
    let nameWithEquals = false;
    const argumentsList: CallArgument[] = [];
    let sawPositional = false;
    let sawNamed = false;
    this.skipNewlines();
    while (!this.check(TokenKind.RightParenthesis) && !this.check(TokenKind.EndOfFile)) {
      if (this.atGroupEnd(true)) break;
      let argument: CallArgument | null = null;
      nameWithEquals = this.atNameWithEquals();
      if (isWord(this.peek()) && this.peek(1).kind === TokenKind.Colon) {
        const name = this.identifier(this.advance());
        this.advance();
        const value = yield* parseChild(this.parseColonValueTask(true));
        if (value !== null) {
          argument = Object.freeze({
            kind: "namedArgument",
            name,
            value,
            span: spanFrom(name.span, value.span),
          } satisfies NamedArgument);
        }
        sawNamed = true;
      } else {
        const start = this.current;
        const value = yield* parseChild(
          this.parseRequiredExpressionTask(nameWithEquals ? EQUALS_FOR_COLON.call : undefined),
        );
        if (value !== null) {
          argument = Object.freeze({
            kind: "positionalArgument",
            value,
            span: copySpan(value.span),
          } satisfies PositionalArgument);
        }
        if (sawNamed && value !== null) this.#reportPositionalAfterNamed(value.span, start);
        sawPositional = true;
      }
      if (argument !== null) argumentsList.push(argument);
      this.skipNewlines();
      if (!this.match(TokenKind.Comma)) break;
      this.skipNewlines();
      if (this.check(TokenKind.RightParenthesis)) {
        this.reportInsertion(
          parserDiagnosticCode.expectedExpression,
          "Expected an argument after ','.",
        );
        break;
      }
    }

    let end = left.span;
    if (this.match(TokenKind.RightParenthesis)) end = this.previous().span;
    else {
      // Without any `)`, a `=` on the next line may be an assignment, as in `let next = random(` before `log = "x"`.
      const equals =
        nameWithEquals &&
        this.check(TokenKind.Equal) &&
        this.tokens[this.closerOf(opener) ?? opener]!.kind === TokenKind.RightParenthesis;
      if (equals) this.#equalsInCall = this.current;
      this.reportMissingCloser(
        parserDiagnosticCode.expectedDelimiter,
        equals ? EQUALS_FOR_COLON.call : "Expected ')' after the function arguments.",
        opener,
      );
      if (argumentsList.length > 0) end = argumentsList.at(-1)!.span;
    }
    return Object.freeze({
      kind: "callExpression",
      callee,
      arguments: Object.freeze(argumentsList),
      argumentStyle: sawNamed
        ? sawPositional
          ? "mixed"
          : "named"
        : sawPositional
          ? "positional"
          : "none",
      span: spanFrom(callee.span, end),
    });
  }

  *#parsePrimary(): ParseTask<Expression | null> {
    const token = this.peek();
    const command = this.#commandAt("value");
    if (command !== null && isAsk(command)) {
      // An earlier name, such as `choose`, is an error that names the fix, and the ask is read as written (#830).
      const renamed = commandFacts(command)?.renamed;
      if (renamed !== undefined)
        this.reportToken(
          parserDiagnosticCode.unsupportedInteractionForm,
          `'${command}' is now called '${renamed}', like the other asks that wait for the player's answer. Write '${renamed}' instead.`,
          token,
        );
      return yield* parseChild(parseInteractionExpression(this, COMMANDS[command].interaction));
    }
    if (
      this.checkIdentifier("askImage") &&
      ((this.peek(1).kind === TokenKind.KeywordAs && !this.storageDelimiters.has("as")) ||
        (this.peek(1).kind === TokenKind.Identifier && PRESENTATION_MODES.has(this.peek(1).lexeme)))
    )
      return yield* parseChild(parseAskImageForm(this));
    switch (command) {
      case null:
        break;
      case "showButton": {
        const parts = yield* parseChild(parseShowButtonParts(this));
        return parts === null ? null : Object.freeze({ kind: "showButtonExpression", ...parts });
      }
      case "showPopup": {
        const parts = yield* parseChild(parseShowPopupParts(this));
        return parts === null ? null : Object.freeze({ kind: "showPopupExpression", ...parts });
      }
      case "timer": {
        const parts = yield* parseChild(parseTimerParts(this));
        return parts === null ? null : Object.freeze({ kind: "timerExpression", ...parts });
      }
      case "showCamera": {
        const parts = parseShowCameraParts(this);
        return parts === null ? null : Object.freeze({ kind: "showCameraExpression", ...parts });
      }
      case "showPermanentButton": {
        const parts = yield* parseChild(parseShowPermanentButtonParts(this));
        return parts === null
          ? null
          : Object.freeze({ kind: "showPermanentButtonExpression", ...parts });
      }
      case "playAudio":
      case "playVideo": {
        const parts = yield* parseChild(parseMediaParts(this));
        return parts === null ? null : Object.freeze({ kind: "playMediaExpression", ...parts });
      }
      case "load":
        return yield* parseChild(parseLoadExpression(this));
      case "importText":
        return yield* parseChild(parseImportTextExpression(this));
      default:
        return command satisfies never;
    }
    // At the start of a line outside brackets, `say` begins a statement, so a value continued onto it ends before it.
    if (
      this.check(TokenKind.KeywordSay) &&
      (this.insideDelimiters || this.previous()?.kind !== TokenKind.Newline)
    ) {
      const parts = yield* parseChild(parseSayValue(this));
      return parts === null ? null : Object.freeze({ kind: "sayExpression", ...parts });
    }
    if (this.match(TokenKind.NumberLiteral)) {
      return parseDurationUnit(this, numberLiteral(this, token), this.current - 1);
    }
    if (this.match(TokenKind.KeywordTrue)) {
      return Object.freeze({ kind: "booleanLiteral", value: true, span: copySpan(token.span) });
    }
    if (this.match(TokenKind.KeywordFalse)) {
      return Object.freeze({ kind: "booleanLiteral", value: false, span: copySpan(token.span) });
    }
    if (this.match(TokenKind.KeywordNull)) {
      return Object.freeze({ kind: "nullLiteral", value: null, span: copySpan(token.span) });
    }
    if (this.checkIdentifier("dict") && this.peek(1).kind === TokenKind.LeftBrace) {
      this.advance();
      this.advance();
      this.shared.literalBraces.add(this.current - 1);
      return yield* parseChild(this.withinDelimiters(parseDictLiteral(this, token)));
    }
    // The protected constant `pi` (V30 §13) is the number it names, and like a number it may take a unit: `pi rad`.
    if (this.checkIdentifier("pi")) {
      this.advance();
      return parseDurationUnit(
        this,
        Object.freeze({
          kind: "numberLiteral",
          raw: "pi",
          value: 3.141592653589793,
          numericType: "number",
          span: copySpan(token.span),
        }),
        this.current - 1,
      );
    }
    if (
      this.match(TokenKind.Identifier) ||
      this.match(TokenKind.KeywordSpeaker) ||
      this.match(TokenKind.KeywordWait)
    ) {
      return this.identifier(token);
    }
    if (this.match(TokenKind.StringStart)) {
      return yield* parseChild(this.#withoutEnclosingDelimiters(parseStringLiteral(this, token)));
    }
    if (this.match(TokenKind.RegexLiteral)) {
      const source = tokenValue(token);
      // The lexer reported a literal without its closing slash.
      if (token.lexeme.length < source.length + 2) {
        this.unclosedLiterals += 1;
        return null;
      }
      return Object.freeze({
        kind: "regexLiteral",
        source,
        flags: token.lexeme.slice(source.length + 2),
        span: copySpan(token.span),
      });
    }
    if (this.match(TokenKind.LeftParenthesis)) {
      if (this.current - 1 === this.#conditionPart) this.#conditionPart = this.current;
      return yield* parseChild(this.withinDelimiters(parseParenthesized(this, token)));
    }
    if (this.match(TokenKind.LeftBracket)) {
      return yield* parseChild(
        this.withinDelimiters(parseCollectionLiteralElements(this, token, "listLiteral")),
      );
    }
    // The `{` of a block head's block is no value (see `#atHeadBlock`).
    if (this.check(TokenKind.LeftBrace) && !this.#atHeadBlock()) {
      this.advance();
      this.shared.literalBraces.add(this.current - 1);
      return yield* parseChild(this.withinDelimiters(parseObjectLiteral(this, token)));
    }
    if (this.match(TokenKind.KeywordSet)) {
      if (!this.match(TokenKind.LeftBracket)) {
        this.reportInsertion(parserDiagnosticCode.expectedDelimiter, "Expected '[' after 'set'.");
        return null;
      }
      return yield* parseChild(
        this.withinDelimiters(parseCollectionLiteralElements(this, token, "setLiteral")),
      );
    }
    // The lexer took this `/` for division, but a value starts here (see `parse`).
    if (token.kind === TokenKind.Slash) this.regexStarts.push(token.span.start.offset);
    return null;
  }

  /** `default:` at `offset` tokens ahead, the named fallback of `load` or the session-start value of a `global`. */
  public atNamedDefault(offset: number): boolean {
    const token = this.peek(offset);
    return (
      token.kind === TokenKind.Identifier &&
      token.lexeme === "default" &&
      this.peek(offset + 1).kind === TokenKind.Colon
    );
  }

  /**
   * The offset of the token after a `,` and any newlines after it, or `null` without a comma. Inside delimiters a line
   * break does not end the expression, so the comma may also start the next line there (V30 §1). Nested interactions
   * that end at the same token reuse one scan of the newlines.
   */
  public offsetAfterComma(): number | null {
    const lookahead = this.#commaLookahead;
    if (lookahead?.at === this.current && lookahead.insideDelimiters === this.insideDelimiters)
      return lookahead.offset;
    let offset: number | null = 0;
    if (this.insideDelimiters) while (this.peek(offset).kind === TokenKind.Newline) offset += 1;
    if (this.peek(offset).kind !== TokenKind.Comma) offset = null;
    else {
      offset += 1;
      while (this.peek(offset).kind === TokenKind.Newline) offset += 1;
    }
    this.#commaLookahead = { at: this.current, insideDelimiters: this.insideDelimiters, offset };
    return offset;
  }

  public atStorageDelimiter(): boolean {
    return (
      (this.storageDelimiters.has("as") && this.check(TokenKind.KeywordAs)) ||
      // `default:` is a contextual name, such as a choice option label, not the earlier form.
      (this.storageDelimiters.has("default") &&
        this.checkIdentifier("default") &&
        this.peek(1).kind !== TokenKind.Colon)
    );
  }

  /**
   * Inside `()`, `[]`, or an object literal, where a line break does not end an expression (V30 §1); `false` while a
   * compact `say` there is read ahead (`dotOnly`).
   */
  public get insideDelimiters(): boolean {
    return this.#lineBreaks === "group";
  }

  /** Parses a `()`, `[]`, or object-literal grouping, where a line break does not end an expression. */
  public *withinDelimiters<T>(task: ParseTask<T>): ParseTask<T> {
    const enclosing = this.#lineBreaks;
    this.#lineBreaks = "group";
    try {
      return yield* parseChild(this.#withoutEnclosingDelimiters(task));
    } finally {
      this.#lineBreaks = enclosing;
    }
  }

  /** Parses a block of statements, where a line break ends a complete statement again. */
  public *asStatements<T>(task: ParseTask<T>): ParseTask<T> {
    const enclosing = this.#lineBreaks;
    const braceDepth = this.#braceDepth;
    this.#lineBreaks = "statement";
    this.#braceDepth += 1;
    try {
      return yield* parseChild(this.#withoutEnclosingDelimiters(task));
    } finally {
      this.#lineBreaks = enclosing;
      this.#braceDepth = braceDepth;
    }
  }

  /**
   * Parses a grouping or block in which the delimiters that end an enclosing operand do not apply: the storage `as`
   * and `default`, and the block `{` after a cue position or switch subject.
   */
  *#withoutEnclosingDelimiters<T>(task: ParseTask<T>): ParseTask<T> {
    const enclosingStorageDelimiters = this.storageDelimiters;
    const enclosingBlockEndsInteraction = this.blockEndsCompactInteraction;
    this.storageDelimiters = NO_STORAGE_DELIMITERS;
    this.blockEndsCompactInteraction = false;
    try {
      return yield* parseChild(task);
    } finally {
      this.storageDelimiters = enclosingStorageDelimiters;
      this.blockEndsCompactInteraction = enclosingBlockEndsInteraction;
    }
  }

  /** Parses a `save` or `delete` operand that ends at the given delimiters. */
  public parseStorageOperand(delimiters: ReadonlySet<StorageDelimiter>): Expression | null {
    const enclosing = this.storageDelimiters;
    this.storageDelimiters = delimiters;
    const operand = this.parseExpression();
    this.storageDelimiters = enclosing;
    return operand;
  }

  /**
   * Whether the `{` next starts the block of a block head, such as the condition of an `if`, where the head expects a
   * value, as in `if x == {`. It starts an object literal instead when a property and its `:` follow, as in
   * `if door == { open: true } {`, or when the head goes on after its `}`, as in `if box == {} {`, where a block would
   * end the statement.
   */
  #atHeadBlock(): boolean {
    if (!this.blockEndsCompactInteraction || !this.check(TokenKind.LeftBrace)) return false;
    const afterNewlines = this.shared.newlineRuns.ends;
    const first = afterNewlines[this.current + 1]!;
    if (isWord(this.tokens[first]!) && this.tokens[first + 1]?.kind === TokenKind.Colon)
      return false;
    const closer = this.closerOf(this.current);
    if (closer === undefined) return true;
    const after = afterNewlines[closer + 1]!;
    const next = this.tokens[after]!.kind;
    // The block of a head on the next line, as in `if box == {}` and then `{` on a line of its own. Empty braces may
    // also be a value that goes on there.
    if (after > closer + 1)
      return (
        next !== TokenKind.LeftBrace &&
        (first !== closer || this.#afterLineBreak(closer + 1) === closer + 1)
      );
    // A block ends its statement, or a button inside a grouping, as in `[showPermanentButton "Stop" { ... }]`. A comma
    // could also go on with the options of a compact `askChoice` in the head.
    return (
      next === TokenKind.EndOfFile ||
      next === TokenKind.RightBrace ||
      next === TokenKind.KeywordElse ||
      next === TokenKind.RightParenthesis ||
      next === TokenKind.RightBracket
    );
  }

  #binary(
    left: Expression,
    right: Expression,
    operator: BinaryExpression["operator"],
    operatorSpan: SourceSpan,
  ): BinaryExpression {
    return Object.freeze({
      kind: "binaryExpression",
      operator,
      left,
      right,
      operatorSpan: copySpan(operatorSpan),
      span: spanFrom(left.span, right.span),
    });
  }

  #unary(
    operatorToken: Token,
    operand: Expression,
    operator: UnaryExpression["operator"],
  ): UnaryExpression {
    return Object.freeze({
      kind: "unaryExpression",
      operator,
      operand,
      span: spanFrom(operatorToken.span, operand.span),
    });
  }

  public identifier(token: Token): Identifier {
    return Object.freeze({ kind: "identifier", name: token.lexeme, span: copySpan(token.span) });
  }

  public stringText(token: Token): StringText {
    return Object.freeze({
      kind: "stringText",
      raw: token.lexeme,
      value: tokenValue(token),
      span: copySpan(token.span),
    });
  }

  public consumeClosingDelimiter(kind: TokenKind, message: string, opener: number): SourceSpan {
    this.skipNewlines();
    if (this.match(kind)) return this.previous().span;
    this.reportMissingCloser(parserDiagnosticCode.expectedDelimiter, message, opener);
    return this.previous().span;
  }

  /**
   * Reports a missing closing delimiter where its line ends: the newlines skipped while looking for it are given back,
   * so the statement on the next line still parses, as after `f("a"`.
   */
  public reportMissingCloser(
    code: (typeof parserDiagnosticCode)[keyof typeof parserDiagnosticCode],
    message: string | EqualsRule,
    opener?: number,
  ): void {
    this.#returnToLineEnd();
    this.reportPartEnd(code, message, opener);
  }

  /** Gives back the newlines just skipped. */
  #returnToLineEnd(): void {
    if (this.current > 0 && this.previous().kind === TokenKind.Newline)
      this.current = this.shared.newlineRuns.starts[this.current - 1]!;
  }

  /**
   * Ends `statement`, of a statement list, that started at token `start` at the line break, `}`, or end of file after
   * it, records its range, and skips the line breaks before the next statement. `statement` is `null` where none was
   * read. `diagnosticCount` is the number of diagnostics before it.
   */
  public endStatement(
    statement: Statement | null,
    start: number,
    diagnosticCount: number,
    inBlock: boolean,
  ): void {
    if (this.current === start) this.advance();
    // Recovery has already stopped at the next statement.
    if (this.recoveredAtStatementBoundary) this.recoveredAtStatementBoundary = false;
    else this.#finishStatement(statement, start, inBlock);
    this.#settleFixOffers(start, diagnosticCount, !inBlock);
    let end = this.current;
    // A statement with an error may be unfinished, such as one that ends in a comma or misses a list's `]`, so it also
    // holds the line breaks after it, where an author completes it, as a recovered one does.
    if (this.diagnostics.length > diagnosticCount && this.tokens[end]!.kind === TokenKind.Newline)
      end = this.shared.newlineRuns.ends[end]!;
    this.statementRanges.push(
      Object.freeze({
        kind: "statement",
        start: this.tokens[start]!.span.start.offset,
        end: this.tokens[end]!.span.start.offset,
      }),
    );
    this.skipNewlines();
  }

  /** Reads the `}` of the statement block opened by `leftBrace`, or reports it missing, and records the block's range. */
  public closeBlock(leftBrace: Token): boolean {
    const closed = this.match(TokenKind.RightBrace);
    if (!closed) reportOpenAtEnd(this, "block", leftBrace, leftBrace);
    this.#recordBlock(leftBrace, closed ? this.previous() : this.peek());
    return closed;
  }

  /** Records the range of a statement block, from after its `leftBrace` to `end`, the token that ends it. */
  #recordBlock(leftBrace: Token, end: Token): void {
    this.statementRanges.push(
      Object.freeze({
        kind: "block",
        start: leftBrace.span.end.offset,
        end: end.span.start.offset,
      }),
    );
  }

  /**
   * Stops at the line break, `}`, or end of file after `statement`, which started at token `start`, reporting what
   * stands there instead, unless an error stands at that place already, and skipping the rest of its line.
   */
  #finishStatement(statement: Statement | null, start: number, inBlock: boolean): void {
    if (
      this.check(TokenKind.Newline) ||
      this.check(TokenKind.EndOfFile) ||
      (inBlock && this.check(TokenKind.RightBrace))
    ) {
      return;
    }
    const noted = this.noteHere();
    if (noted !== null && !this.#reportedHere()) {
      const timer = this.shared.timers.get(this.current);
      const known = statementEndMessage({
        tokens: this.tokens,
        at: this.current,
        start,
        startsStatement: this.isRecoveredTopLevelStatement() || this.check(TokenKind.KeywordWait),
        timer,
        statement,
      });
      this.reportInsertion(
        parserDiagnosticCode.expectedStatementEnd,
        // A timer that ends here ends around the command that left the note.
        (timer === undefined ? (noted ?? known) : (known ?? noted)) ??
          afterStatementMessage(this.shared.source, this.tokens, this.current),
      );
    }
    this.synchronizeStatement(inBlock);
  }

  /** Whether the lexer reported the next token, or the last error stands between the last token read and that one. */
  #reportedHere(): boolean {
    const last = this.diagnostics.at(-1);
    const next = this.peek().span.start.offset;
    if (this.shared.lexerErrors.has(next)) return true;
    return (
      last !== undefined &&
      last.span.start.offset >= this.lastEnd() &&
      last.span.start.offset <= next
    );
  }

  public skipMalformedBlock(): void {
    let depth = 0;
    while (!this.check(TokenKind.EndOfFile)) {
      if (this.match(TokenKind.LeftBrace)) depth += 1;
      else if (this.match(TokenKind.RightBrace)) {
        depth -= 1;
        if (depth === 0) return;
      } else this.#skip();
    }
  }

  /**
   * Skips a token in a recovery that goes on over lines. A trial ends there: it has failed, so it costs only what it
   * tried, and its answer does not depend on other lines.
   */
  #skip(): void {
    if (this.#onTrial) this.#endTrial();
    else this.advance();
  }

  /**
   * Skips the rest of a statement to its line break, or to the `}` of the statement block it is in (see
   * `atBraceCloser`); with `stopAtRightBrace`, to any `}`, as a statement in a block and some commands always did.
   */
  public synchronizeStatement(stopAtRightBrace = false): void {
    // As in `#skip`.
    if (this.#onTrial) return this.#endTrial();
    while (
      !this.check(TokenKind.Newline) &&
      !this.check(TokenKind.EndOfFile) &&
      !(stopAtRightBrace ? this.check(TokenKind.RightBrace) : this.atBraceCloser())
    ) {
      this.advance();
    }
  }

  /**
   * Whether the token here is a `}` while the parser is inside a statement block's braces. Skipping the rest of a
   * statement never skips it, as the `}` in `if ok { goto }`. Recovery inside a value does not read it: which group a
   * `}` there closes cannot be told while recovering (#1147), as in `if ok { let v = [(1}` with `, 3]` on the next line.
   */
  public atBraceCloser(): boolean {
    return this.check(TokenKind.RightBrace) && this.#braceDepth > 0;
  }

  /**
   * Whether the group being read must have ended before the token here, at a statement on a line of its own that its
   * content cannot start, as after `let v = [`. With `values`, that is a statement that no value starts, such as `let`,
   * while a `say` there is a value; in an object or dict, whose entries start with a key, it is any statement but a
   * property named like one. The content stops there, and the group's missing closer is reported where its line ends.
   */
  public atGroupEnd(values: boolean): boolean {
    return (
      this.previous().kind === TokenKind.Newline &&
      this.isRecoveredTopLevelStatement() &&
      !(values && isExpressionStart(this.peek()))
    );
  }

  /** The index of the delimiter that closes the one at `opener`, if one does. */
  public closerOf(opener: number): number | undefined {
    this.shared.closers ??= delimiterClosers(this.tokens);
    return this.shared.closers.get(opener);
  }

  /**
   * Skips the rest of a malformed compact interaction: to the end of its statement, or inside a grouping to the
   * grouping's closing delimiter, which the grouping then reads, so the statements after it still parse.
   */
  public skipInteractionRest(): void {
    if (!this.insideDelimiters) {
      this.synchronizeStatement();
      return;
    }
    let depth = 0;
    while (!this.check(TokenKind.EndOfFile)) {
      if (OPENING_TOKENS.has(this.peek().kind)) depth += 1;
      else if (CLOSING_TOKENS.has(this.peek().kind)) {
        if (depth === 0) return;
        depth -= 1;
      }
      this.#skip();
    }
  }

  public synchronizeProperty(): void {
    while (
      !this.check(TokenKind.Newline) &&
      !this.check(TokenKind.RightBrace) &&
      !this.check(TokenKind.EndOfFile)
    ) {
      this.advance();
    }
  }

  /**
   * Skips a malformed element to the next comma or the closer, or to a statement that starts a line, which no element
   * can be: the closer is then missing, and the statement still parses, as after `let v = [` on a line of its own.
   */
  public synchronizeDelimited(closing: TokenKind): void {
    while (
      !this.check(TokenKind.Comma) &&
      !this.check(closing) &&
      !this.check(TokenKind.EndOfFile) &&
      !(this.previous().kind === TokenKind.Newline && this.atStatementStart())
    ) {
      this.#skip();
    }
  }

  public synchronizeParameter(): void {
    while (
      !this.check(TokenKind.Comma) &&
      !this.check(TokenKind.RightParenthesis) &&
      !this.check(TokenKind.EndOfFile)
    ) {
      this.#skip();
    }
  }

  public synchronizeInterpolation(): void {
    let nestedStrings = 0;
    while (!this.check(TokenKind.EndOfFile)) {
      if (this.check(TokenKind.StringStart)) nestedStrings += 1;
      else if (nestedStrings > 0) nestedStrings -= this.check(TokenKind.StringEnd) ? 1 : 0;
      else if (this.check(TokenKind.InterpolationEnd) || this.check(TokenKind.StringEnd)) return;
      this.#skip();
    }
  }

  /** A statement that ends an unclosed block, such as a speaker missing its closing brace, which a value cannot start. */
  public isRecoveredTopLevelStatement(): boolean {
    return (
      (this.atStatementStart() || this.checkIdentifier("showCamera")) &&
      this.peek(1).kind !== TokenKind.Colon
    );
  }

  /** A statement keyword, or a protected statement-only command, which can never be a value. */
  public atStatementStart(): boolean {
    const token = this.peek();
    return (
      isStatementStart(token.kind) ||
      (token.kind === TokenKind.Identifier && LINE_STATEMENTS.has(token.lexeme))
    );
  }

  /** Newline tokens delimit statements unless a caller explicitly skips them. */
  public skipNewlines(): void {
    if (this.check(TokenKind.Newline)) this.current = this.shared.newlineRuns.ends[this.current]!;
  }

  public skipContinuationNewlines(): void {
    this.skipNewlines();
  }

  /**
   * Where a value that ends before token `at` goes on. Inside `()`, `[]`, and object literals the `.` of a property may
   * start the next line (V30 §1), and after an operand that is `whole`, a binary operator may too. Elsewhere, and in
   * `${...}`, which V30 §1 does not list, a line break ends the expression, whatever encloses the string.
   */
  #afterLineBreak(at: number, whole = false): number {
    if (this.#lineBreaks === "statement" || this.tokens[at]!.kind !== TokenKind.Newline) return at;
    const { openers, newlineRuns } = this.shared;
    if (this.tokens[openers[at] ?? -1]?.kind === TokenKind.InterpolationStart) return at;
    const after = newlineRuns.ends[at]!;
    const goesOn =
      this.tokens[after]!.kind === TokenKind.Dot ||
      (whole && this.insideDelimiters && startsBinaryOperator(this.tokens, after));
    return goesOn ? after : at;
  }

  /** Reports the argument at `span`, which starts at token `start`. */
  #reportPositionalAfterNamed(span: SourceSpan, start: number): void {
    const message =
      "A positional argument may not follow a named argument. Move it before the named arguments, or name it too.";
    this.reportSpan(
      parserDiagnosticCode.mixedArguments,
      this.numberWithComma(start, message) ?? message,
      span,
    );
  }

  /** Reports `as` without the speaker after it, in a `say`, a `showButton`, or an ask. */
  public reportMissingSpeakerAfterAs(): void {
    this.reportInsertion(
      parserDiagnosticCode.expectedSpeakerAfterAs,
      "Expected a speaker identifier after 'as'.",
    );
  }

  public mark(): ParseMark {
    return { diagnostics: this.diagnostics.length, unclosedLiterals: this.unclosedLiterals };
  }

  /**
   * Reports the part missing here, at `at` or else before the next token, unless the part that failed since `mark`
   * reported its own error, as `1 +` in `wait 1 +` does. A part that failed at a string or regex without its closing
   * delimiter gets the error all the same, so that every later decision is the same, but only as a follow-up of the
   * lexer's report (see `SharedParse.followUps`).
   */
  public reportMissing(
    mark: ParseMark,
    code: (typeof parserDiagnosticCode)[keyof typeof parserDiagnosticCode],
    message: string | EqualsRule,
    at?: SourceSpan,
  ): void {
    if (this.diagnostics.length !== mark.diagnostics) return;
    if (at === undefined) this.reportInsertion(code, message);
    else this.reportSpan(code, message, at);
    if (this.unclosedLiterals !== mark.unclosedLiterals)
      this.shared.followUps.add(this.diagnostics.at(-1)!);
  }

  /** The kind of the innermost bracket or `${` around the token here, if any. */
  #openerKind(): TokenKind | undefined {
    return this.tokens[this.shared.openers[this.current] ?? -1]?.kind;
  }

  /** Reports what is missing before the token here; the closer of a bracket with that bracket's `opener`. */
  public reportInsertion(
    code: (typeof parserDiagnosticCode)[keyof typeof parserDiagnosticCode],
    message: string | EqualsRule,
    opener?: number,
  ): void {
    const position = this.peek().span.start;
    const cause = this.diagnostics.at(-1);
    const report = this.reportSpan(code, message, createSourceSpan(position, position));
    if (opener !== undefined && cause !== undefined)
      this.shared.closerReports.set(report, { opener, at: this.current, cause });
  }

  public reportToken(
    code: (typeof parserDiagnosticCode)[keyof typeof parserDiagnosticCode],
    message: string | EqualsRule,
    token: Token,
  ): void {
    this.reportSpan(code, message, token.span);
  }

  public reportSpan(
    code: (typeof parserDiagnosticCode)[keyof typeof parserDiagnosticCode],
    message: string | EqualsRule,
    span: SourceSpan,
  ): Diagnostic {
    const isRule = typeof message !== "string";
    const text = isRule ? equalsMessage(message) : message;
    const report = createDiagnostic(DiagnosticSeverity.Error, code, text, span);
    this.diagnostics.push(report);
    if (isRule) this.shared.equalsReports.set(report, message);
    return report;
  }

  public match(kind: TokenKind): boolean {
    if (!this.check(kind)) return false;
    this.advance();
    return true;
  }

  public check(kind: TokenKind): boolean {
    return this.peek().kind === kind;
  }

  /** The span of the word operator `kind` when it comes next, which it consumes, or `null`. */
  #matchOperator(kind: TokenKind): SourceSpan | null {
    return this.match(kind) ? this.previous().span : null;
  }

  /**
   * The TeaseScript word for the word of another language that comes next, as `let` for the `var` of `var count = 1`
   * (`FOREIGN_FORMS`). Unless `anyNext`, what follows it on its line must start a value that cannot go on from a name,
   * as in `elif not done`, or be a group with a block after it, as in `elif (done) {`, so that no statement that reads
   * the word as a name, such as `var += 1` or `elif(done)`, changes.
   */
  public foreignStatementWord(anyNext = false): ForeignForm["statement"] {
    const word = this.peek();
    if (word.kind !== TokenKind.Identifier) return undefined;
    const statement = FOREIGN_FORMS.get(word.lexeme)?.statement;
    if (statement === undefined || anyNext || OPERAND_STARTS.has(this.peek(1).kind))
      return statement;
    if (this.peek(1).kind !== TokenKind.LeftParenthesis) return undefined;
    const closer = this.closerOf(this.current + 1);
    return closer !== undefined && this.tokens[closer + 1]?.kind === TokenKind.LeftBrace
      ? statement
      : undefined;
  }

  /** Reports the word of another language that comes next (`foreignStatementWord`). */
  public reportForeignWord(): void {
    const word = this.peek();
    this.reportToken(
      parserDiagnosticCode.foreignForm,
      FOREIGN_FORMS.get(word.lexeme)!.message,
      word,
    );
  }

  /**
   * Where the word that comes next is one of `words` but for its capital first letter, and neither a declared name that
   * the parser has met nor one that a whole statement here starts with: reports it with `code` and puts the small word
   * in its place, in the reading that does so (see `parse`). Returns whether it did.
   */
  public readCapitalWord(
    words: ReadonlySet<string>,
    code: (typeof parserDiagnosticCode)[keyof typeof parserDiagnosticCode],
  ): boolean {
    const token = this.peek();
    const small = withSmallLetter(token);
    if (small === null || !words.has(small.lexeme)) return false;
    const { smallLetters, capitalWords } = this.shared;
    capitalWords.met = true;
    if (smallLetters === null || capitalWords.names.has(token.lexeme)) return false;
    const named = this.#speculation(this.current);
    named.#onTrial = true;
    named.#parseAssignmentOrExpressionStatement();
    if (named.diagnostics.length === 0 && named.#atStatementEnd()) return false;

    const message = capitalWordMessage(small.lexeme);
    const error = createDiagnostic(DiagnosticSeverity.Error, code, message, token.span);
    smallLetters.replaced.push({ index: this.current, token, error });
    smallLetters.tokens[this.current] = small;
    return true;
  }

  /** Skips the group that the opening delimiter next starts, to after its closing one, or else to the end of the line. */
  public skipGroup(): void {
    const closer = this.closerOf(this.current);
    if (closer === undefined) this.synchronizeStatement();
    else this.current = closer + 1;
  }

  /**
   * `not`, or `!`, which is reported and read as `not` (V30 §39). Right after an operator that `not` cannot follow, as
   * the `==` of `a == !b` (`afterOperator`), the message for a `!` names no code to paste in its place.
   */
  public matchNot(afterOperator = false): boolean {
    return (
      this.match(TokenKind.KeywordNot) ||
      this.#matchSymbol(
        TokenKind.Bang,
        "one",
        afterOperator ? "! after an operator" : undefined,
      ) !== null
    );
  }

  /**
   * A symbol that other languages use for a word operator, such as `&&` for `and`: reports the word once
   * (`FOREIGN_FORMS`) and returns the symbol's span, so that parsing continues as with the word (V30 §5, §39), or returns
   * `null` when it does not come next. The symbol is one token of `kind`, as `!`, one or two, as `|` or `||`, or two
   * that touch, as `??`, which is not the `?` of a type. The message is that of `written`, or else of the symbol.
   */
  #matchSymbol(
    kind: TokenKind,
    form: "one" | "oneOrTwo" | "two",
    written?: string,
  ): SourceSpan | null {
    const first = this.peek();
    const second = this.peek(1);
    if (first.kind !== kind) return null;
    const touching = second.kind === kind && second.span.start.offset === first.span.end.offset;
    if (form === "two" && !touching) return null;
    this.advance();
    const last = form !== "one" && second.kind === kind ? this.advance() : first;
    const symbol = last === first ? first.lexeme : first.lexeme + last.lexeme;
    const span = spanFrom(first.span, last.span);
    this.reportSpan(
      parserDiagnosticCode.foreignForm,
      FOREIGN_FORMS.get(written ?? symbol)!.message,
      span,
    );
    return span;
  }

  /**
   * Whether the expression parser skips a newline after the token at `index`: a binary operator, the comma of a compact
   * choice, or a symbol that it reads as a word operator, such as `&&` or the second `?` of `??`.
   */
  public continuesAfter(index: number): boolean {
    const token = this.tokens[index]!;
    const before = this.tokens[index - 1];
    return (
      continuesExpression(token.kind) ||
      (token.kind === TokenKind.Question &&
        before?.kind === TokenKind.Question &&
        before.span.end.offset === token.span.start.offset)
    );
  }

  public checkIdentifier(name: string): boolean {
    return this.check(TokenKind.Identifier) && this.peek().lexeme === name;
  }

  /** The word of `COMMANDS` that the current identifier is, when the parser reads it here as a statement or a value. */
  #commandAt(form: "statement"): StatementCommand | null;
  #commandAt(form: "value"): ValueCommand | null;
  #commandAt(form: "statement" | "value"): StatementCommand | ValueCommand | null {
    const token = this.peek();
    if (token.kind !== TokenKind.Identifier || !isCommand(token.lexeme)) return null;
    if (commandFacts(token.lexeme)?.[form] === undefined) return null;
    // EVIDENCE: invariant: the word's facts give it the form, which is what each of the two types selects.
    return token.lexeme as StatementCommand | ValueCommand;
  }

  /**
   * Whether a word is where a declaration's name belongs: an identifier, or a keyword, which `#declarationName` reads as
   * the name so that the declaration gets the protected-name diagnostic with its fix.
   */
  public checkDeclarationName(): boolean {
    return isWord(this.peek());
  }

  /**
   * Reads the name of a declaration. A protected name (V30 §38) is an error that names another, as for `let wait = 5`,
   * which gives the name check's diagnostic (TSV001) also here, where the name is read, so it is reported when a later
   * use of the name, such as `${timer}`, cannot be parsed and the name check does not run.
   */
  public declarationName(declaration: "label" | "speaker" | "other"): Identifier {
    const token = this.advance();
    if (declaration !== "label") this.shared.capitalWords.names.add(token.lexeme);
    if (PROTECTED_NAMES.has(token.lexeme))
      this.reportToken(
        parserDiagnosticCode.protectedName,
        protectedNameMessage(token.lexeme, declaration),
        token,
      );
    return this.identifier(token);
  }

  public advance(): Token {
    const token = this.peek();
    if (token.kind !== TokenKind.EndOfFile) this.current += 1;
    return token;
  }

  public peek(distance = 0): Token {
    return this.tokens[Math.min(this.current + distance, this.tokens.length - 1)]!;
  }

  public previous(): Token {
    return this.tokens[this.current - 1]!;
  }
}

const UNKNOWN_STATEMENT = "Expected a supported TeaseScript statement.";

const STATEMENT_START_TOKENS: ReadonlySet<TokenKind> = new Set(
  Object.values(RESERVED_WORDS).flatMap((facts) =>
    facts.token !== null && facts.statement === "line" ? [facts.token] : [],
  ),
);

function isStatementStart(kind: TokenKind): boolean {
  return STATEMENT_START_TOKENS.has(kind);
}

function isAssignmentTarget(expression: Expression): expression is AssignmentTarget {
  return (
    expression.kind === "identifier" ||
    expression.kind === "propertyAccessExpression" ||
    expression.kind === "indexExpression"
  );
}

/**
 * Tokens after which the expression parser skips newlines: binary operators, the comma of a compact choice, and the
 * symbols it reads as `or`, `and`, and `not`.
 */
function continuesExpression(kind: TokenKind): boolean {
  return (
    isBinaryOperatorKind(kind) ||
    kind === TokenKind.Comma ||
    kind === TokenKind.KeywordNot ||
    kind === TokenKind.Bang
  );
}

/**
 * Whether the token at `index` starts a binary operator, also a symbol that the parser reads as a word operator, such
 * as `&&`, `||`, or `??`. After a value, `-` and `+` subtract and add; `not` and `!` only negate the value after them.
 * A single `|` only separates the types of a union, which the type's own context continues (see `TypeContext`).
 */
function startsBinaryOperator(tokens: readonly Token[], index: number): boolean {
  const token = tokens[index]!;
  const next = tokens[index + 1];
  if (token.kind === TokenKind.Question || token.kind === TokenKind.Pipe)
    return next?.kind === token.kind && next.span.start.offset === token.span.end.offset;
  return isBinaryOperatorKind(token.kind);
}

const ARITHMETIC_OPERATORS: ReadonlySet<string> = new Set(["+", "-", "*", "/", "%"]);

/** For each comparison operator, the one that holds exactly when it does not. */
const OPPOSITE_COMPARISONS: Readonly<Record<string, string>> = {
  "==": "!=",
  "!=": "==",
  "<": ">=",
  "<=": ">",
  ">": "<=",
  ">=": "<",
};

/** Arithmetic or a range, which `otherwise` takes as an operand only in parentheses (owner decision on #850). */
function isArithmetic(expression: Expression): expression is BinaryExpression | RangeExpression {
  return (
    expression.kind === "rangeExpression" ||
    (expression.kind === "binaryExpression" && ARITHMETIC_OPERATORS.has(expression.operator))
  );
}

/** An `otherwise` without parentheses, which a comparison, a type test, `not`, `and`, or `or` takes only in them. */
function isOtherwise(expression: Expression): expression is BinaryExpression {
  return expression.kind === "binaryExpression" && expression.operator === "otherwise";
}

/** A sign before a value, as in `-x`, which `otherwise` takes as its left operand only in parentheses. */
function isSign(expression: Expression): expression is UnaryExpression {
  return expression.kind === "unaryExpression" && expression.operator !== "not";
}

function binaryOperator(token: Token): BinaryExpression["operator"] {
  // EVIDENCE: invariant: precedence parsers call this only after matching a binary-operator token kind.
  return token.lexeme as BinaryExpression["operator"];
}

function tokenValue(token: Token): string {
  return "value" in token ? token.value : "";
}

function newlineRuns(tokens: readonly Token[]): SharedParse["newlineRuns"] {
  const starts = new Int32Array(tokens.length);
  const ends = new Int32Array(tokens.length);
  const newline = (index: number) => tokens[index]?.kind === TokenKind.Newline;
  for (let index = 0; index < tokens.length; index += 1)
    starts[index] = newline(index) && newline(index - 1) ? starts[index - 1]! : index;
  for (let index = tokens.length - 1; index >= 0; index -= 1)
    ends[index] = !newline(index) ? index : newline(index + 1) ? ends[index + 1]! : index + 1;
  return { starts, ends };
}

function innermostOpeners(tokens: readonly Token[]): (number | undefined)[] {
  const contexts: (number | undefined)[] = [];
  const openers: number[] = [];
  for (const [index, token] of tokens.entries()) {
    const innermost = openers.at(-1);
    contexts.push(innermost);
    if (OPENING_TOKENS.has(token.kind)) openers.push(index);
    else if (innermost !== undefined && tokens[innermost]!.kind === OPENERS[token.kind])
      openers.pop();
  }
  return contexts;
}

/**
 * Whether `value` starts with the say mode or skip word `word` itself and a unit after it: the bare word, or a mode with
 * its named options, as in `bubble(color: "red") s`, also before a `calendar` without a unit (`unitless`). A member, an
 * element, or a call with values stays a value.
 */
function unitAfterWord(value: Expression, word: Token, unitless: WeakSet<Expression>): boolean {
  let node = value;
  for (;;) {
    const operand =
      node.kind === "unitExpression" || node.kind === "angleExpression"
        ? node.operand
        : unitless.has(node)
          ? node
          : undefined;
    if (operand !== undefined) {
      if (operand.span.start.offset !== word.span.start.offset) return false;
      return (
        operand.kind === "identifier" ||
        ((word.lexeme === "bubble" || word.lexeme === "prose") &&
          operand.kind === "callExpression" &&
          operand.callee.kind === "identifier" &&
          operand.arguments.every((argument) => argument.kind === "namedArgument"))
      );
    }
    if (node.kind === "binaryExpression") node = node.left;
    else if (node.kind === "rangeExpression") node = node.start;
    else if (node.kind === "typeTestExpression") node = node.value;
    else return false;
  }
}
