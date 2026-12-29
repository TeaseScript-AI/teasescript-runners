import { parseChild, runParse, type ParseTask } from "./parse-continuation.js";
import type {
  AssignmentStatement,
  AssignmentTarget,
  Block,
  CallExpression,
  DurationLiteral,
  Expression,
  ExpressionStatement,
  Identifier,
  Program,
  PlayMediaStatement,
  NumberLiteral,
  Statement,
  StringLiteral,
  StringText,
  TimerParts,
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
  repairLostBrace,
  reportMissingBeforeFollower,
  reportOpenAtEnd,
  stringEnd,
  type AtFollower,
  type Braces,
} from "./parser/blocks.js";
import { parserDiagnosticCode } from "./parser/diagnostic-codes.js";
import { beforeComments } from "./parser/before-comments.js";
import { withoutClosedBrackets, type CloserReport } from "./parser/closed-brackets.js";
import { nonFiniteDiagnostics } from "./parser/finite-literals.js";
import {
  CLOSING_TOKENS,
  tokenValue,
  copySpan,
  delimiterClosers,
  isAssignmentOperator,
  isBinaryOperatorKind,
  isExpressionStart,
  OPENERS,
  OPENING_TOKENS,
  OPERAND_STARTS,
  isWord,
  spanFrom,
  withSmallLetter,
} from "./parser/tokens.js";
import { type MissingPacing, parseSayParts, parseSpeakerStatement } from "./parser/say.js";
import {
  parseExportTextStatement,
  parseShowButtonStatement,
  parseShowPermanentButtonParts,
  parseShowPopupStatement,
} from "./parser/buttons-and-popups.js";
import { parseTimerStatement, parseWaitStatement } from "./parser/timers.js";
import {
  parseHideCameraStatement,
  parseHideImageStatement,
  parseMediaParts,
  parseShowCameraParts,
  parseShowImageStatement,
  parseStopAudioStatement,
} from "./parser/media.js";
import {
  NO_STORAGE_DELIMITERS,
  parseDeleteStatement,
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
import { EQUALS_FOR_COLON, equalsMessage, type EqualsRule } from "./parser/name-and-value.js";
import { wordBehindDot, type PartGroup } from "./parser/word-behind-dot.js";
import {
  afterStatementMessage,
  capitalWordMessage,
  numberWithCommaMessage,
  statementEndMessage,
  statementStartMessage,
  typeFirstMessage,
} from "./parser/statement-end.js";
import { withSignMessages } from "./parser/signs-no-reading-accepts.js";
import { withFirstCue } from "./parser/first-cue.js";
import { readPastSlips, type ScriptRepair } from "./parser/slip-reading.js";
import { syntaxNodes } from "./parser/syntax-nodes.js";
import { atComparedValue, finishCall, matchNot, parseOr } from "./parser/expressions.js";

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
  /** The kind of the token behind the name or key after a `,`, by the index of that `,` (`Parser.atNamedPartAfterComma`). */
  readonly signsAfterName: Map<number, TokenKind | undefined>;
  /**
   * Each error of a compact `say` that left the `,` for its pacing to a named part, with the index of that `,` and an
   * example of the message in parentheses (see `adviseBoundedSay`).
   */
  readonly missingPacings: WeakMap<Diagnostic, MissingPacing>;
  /** The `,` behind the text of a `say` that each of those errors stands at. */
  readonly pacingCommas: Set<number>;
  /** Each `(` and `[` that was read as a call or an index though it stands apart from the value before it. */
  readonly bracketsApart: Set<number>;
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
   * range next to it. An operator around one adds no second error (see `reportOtherwiseOperand`).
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
  /** The offset of each option whose name an error calls unknown. */
  readonly unknownNames: Set<number>;
  /** The index of the opener of each `PartGroup` that the parser read, and which of them it is. */
  readonly partGroups: Map<number, PartGroup>;
  /** Each `{` that the parser read as that of a block, of the cases of a switch, or of the properties of a speaker. */
  readonly blockBraces: Set<Token>;
  /** Errors on a missing `}` that cannot tell which block lacks it (see `repairLostBrace`). */
  readonly unsureBlocks: WeakSet<Diagnostic>;
  /** Errors on the one block that can lack its `}`, each with the words that say on which line it belongs. */
  readonly sureBlocks: WeakMap<Diagnostic, string>;
  /** Whether a repair was asked for at a `}` right behind a head that lacks its `{`: one object for all readings of a file. */
  closerHeads: { seen: boolean };
  /** The token at which the block starts that each error at the end of the file calls open. */
  readonly openAtEnd: WeakMap<Diagnostic, Token>;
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
  readonly missingPacings: number;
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
 * `()`, `[]`, or an object literal, it does not. A parser that reads ahead there whether a `/` behind a mode or skip word
 * divides goes on in the next line only before the `.` of a property (`dotOnly`).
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
  /** See `Parser.missingPacings`. */
  readonly missingPacings: number;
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

/**
 * Parses the accepted core-language milestone. A script that compiles in no reading is read once more, from the same
 * tokens, with a small first letter for each statement word that a phone gave a capital, as `Say`, so that the lines
 * below keep their meaning.
 */
export function parse(source: string): ParseResult {
  const words: CapitalWords = { names: new Set(), met: false };
  const asWritten = parseSource(source, true, words);
  const reading =
    words.met && asWritten.result.diagnostics.some(isError)
      ? parseSource(source, true, words, asWritten)
      : asWritten;
  return beforeComments(selectReading(source, words, reading), reading.parser);
}

/** `reading`, or what the file gives past its slips where that proves them, with each error where the parser met it. */
function selectReading(
  source: string,
  words: CapitalWords,
  { result, parser, comments }: SourceReading,
): ParseResult {
  const { closerHeads, smallLetters, wrongHeaderOpening } = parser.shared;
  const readAgain = (tokens: Token[]) => {
    const again = new Parser(tokens);
    // (a word with a capital that the published reading did not come to, as below an open `Switch`, is no mistake here)
    again.shared.capitalWords = words;
    if (smallLetters !== null) again.shared.smallLetters = { tokens, replaced: [] };
    again.shared.wrongHeaderOpening = wrongHeaderOpening;
    again.shared.closerHeads = closerHeads;
    return again;
  };
  const shown = withoutClosedBrackets(parser, result.diagnostics);
  // (with an error of the lexer its tokens prove nothing)
  const provable = parser.shared.source !== null && shown.some(isError);
  let past = provable ? readPastSlips(parser, source, result.program, shown, readAgain) : null;
  if (provable) {
    const ordinary = past ?? { parser, program: result.program, diagnostics: shown, repair: null };
    past = withFirstCue(parser, result.commandRanges, ordinary, readAgain) ?? past;
  }
  if (past === null) {
    const repair = repairLostBrace(parser, source, { ...result, diagnostics: shown }, comments);
    if (repair === null && shown === result.diagnostics) return result;
    return Object.freeze({ ...result, diagnostics: shown, repair });
  }
  const { statements, commands } = past.parser.ranges();
  return Object.freeze({
    ...result,
    program: past.program,
    diagnostics: Object.freeze(past.diagnostics),
    repair: past.repair,
    statementRanges: Object.freeze(statements),
    commandRanges: Object.freeze(commands),
  });
}

/**
 * The share of the source's length that the parses proving offered fixes may read, besides a fixed allowance, which
 * keeps that proof in proportion to the source (see `Parser.offerFix`).
 */
const FIX_PROOF_BUDGET = { perCharacter: 4, fixed: 4096 };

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
  public equalsInCall: number | null = null;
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
  /** How many errors say that a compact `say` left the `,` for its pacing to a named part (see `failedSince`). */
  public missingPacings = 0;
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
   * where the following block `{` ends a compact interaction, and a value that is still expected (see `atHeadBlock`).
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
  public conditionPart = -1;
  /** The `=` right after a value inside another, as in `askText "Name?" = "Bo"`, which the outer one does not compare. */
  public equalOfInnerValue = -1;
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
      signsAfterName: new Map(),
      missingPacings: new WeakMap(),
      pacingCommas: new Set(),
      bracketsApart: new Set(),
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
      unknownNames: new Set(),
      partGroups: new Map(),
      blockBraces: new Set(),
      unsureBlocks: new WeakSet(),
      sureBlocks: new WeakMap(),
      closerHeads: { seen: false },
      openAtEnd: new WeakMap(),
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
  /** How many errors were reported before each of those statements. */
  public readonly errorsBefore: number[] = [];

  /** Reads statements of the file up to its end, or to one at whose offset `stops` holds. */
  public parseStatements(stops: (offset: number) => boolean = () => false): readonly Statement[] {
    const statements: Statement[] = [];
    this.skipNewlines();
    while (!this.check(TokenKind.EndOfFile) && !stops(this.peek().span.start.offset)) {
      const startIndex = this.current;
      this.fileStarts.push(startIndex);
      const diagnosticCount = this.diagnostics.length;
      this.errorsBefore.push(diagnosticCount);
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
    const command = this.commandAt("statement");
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
   * Whether a mode or skip word is an ordinary name here: a complete value, also a recovered one, starts at it. With a
   * `[` behind it (`afterModifier`) only one that did not fail counts, as a list may start there (V30 §16). At a `/` a
   * regex may start, with a `,` or the words of a message in it (V30 §8), as in `say prose /one, two, three/`: there no
   * `,` ends the value, and any error counts, also a text ended at its line (`newDivisionEndsOpen`). See #9005.
   */
  public *canParseCompleteSayValue(
    statement: boolean,
    afterModifier: Token | null,
  ): ParseTask<boolean> {
    const speculative = this.speculation(this.current);
    const divides = afterModifier?.kind === TokenKind.Slash;
    if (divides && this.insideDelimiters) speculative.#lineBreaks = "dotOnly";
    const mark = speculative.mark();
    const value = yield* parseChild(speculative.parseOr());
    if (value === null) return false;
    // A unit after the word itself, as in `say bubble() s` or `say skippable ms`, is the earlier modifier followed by
    // text whose name is a unit word, also `calendar`, an angle unit, or a word taken for a unit, as `hr`.
    if (unitAfterWord(value, this.peek(), speculative.unitlessCalendars)) return false;

    // At a `,` with no pacing the text is whole, and the message that reads it reports the `,`.
    if (
      !speculative.atNamedPartAfterComma() &&
      !speculative.#atTrailingComma() &&
      speculative.match(TokenKind.Comma)
    ) {
      yield* parseChild(speculative.skipToSayPacing());
      if (speculative.canParseInstantPacingAlias()) {
        speculative.advance();
      } else {
        const pacing = yield* parseChild(speculative.parseOr());
        if (pacing === null) return false;
      }
    }

    if (divides)
      return (
        (speculative.#atStatementEnd() ||
          (!statement &&
            (speculative.check(TokenKind.RightParenthesis) ||
              speculative.check(TokenKind.RightBracket)))) &&
        speculative.diagnostics.length === 0 &&
        !speculative.newDivisionEndsOpen(afterModifier, mark)
      );
    return (
      speculative.#endsSay(speculative.peek() !== afterModifier) &&
      (afterModifier?.kind !== TokenKind.LeftBracket || !speculative.failedSince(mark))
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
    const speculative = this.speculation(this.current + 1);
    speculative.skipNewlines();
    const value = yield* parseChild(speculative.withinDelimiters(speculative.parseOr()));
    if (value === null) return false;
    speculative.skipNewlines();
    return speculative.check(TokenKind.Comma);
  }

  /**
   * Whether a compact `say`, with its text or pacing just read, is complete before the token here: the closed set of
   * what may stand behind one. Behind a `say` statement only the first group may; the statement's end reports others.
   * `whole` says that the text or pacing is surely all there: a text or a `{` may still go on with a mode or skip word
   * alone, and outside brackets with a statement on the next line.
   */
  #endsSay(whole: boolean): boolean {
    const { kind } = this.peek();
    // The end of its statement (V30 §1), of the block, brackets or `${...}` that hold it (V30 §7, §8), or their next part
    // (V30 §37).
    if (kind === TokenKind.Newline || kind === TokenKind.EndOfFile || kind === TokenKind.Comma)
      return true;
    if (CLOSING_TOKENS.has(kind)) return true;
    // What the command or the statement around it takes next.
    return whole ? this.#atOperandEnd() : this.atHeadBlock() || this.atStorageDelimiter();
  }

  /**
   * Whether the token here may belong to a command or statement around the operand just read, whose reader decides: a
   * block (V30 §7, §22, §23, §27, §28, §32), the label of a timer (V30 §27), the `times` of a media call (V30 §22), or the
   * `as` of a `save` (V30 §25) or the bare `default` of a `load`, which V30 §25 refuses.
   */
  #atOperandEnd(): boolean {
    return (
      this.check(TokenKind.LeftBrace) ||
      this.atTimerLabel() ||
      this.atMediaTimes() ||
      this.atStorageDelimiter()
    );
  }

  /** Whether the `,` here inside brackets has only their closer behind it. */
  #atTrailingComma(): boolean {
    if (!this.insideDelimiters || !this.check(TokenKind.Comma)) return false;
    return OPENERS[this.peek(this.offsetAfterComma()!).kind] === this.openerKind();
  }

  /**
   * Whether the `,` here goes on inside brackets with a name or key and its `:`, which no pacing has behind it, nor the
   * `=` that stands for one, but where the command that ends here keeps what to say to that. `names` leaves out those
   * that only a choice takes, as `2:`, and with `"words"` also those that only a dict takes.
   */
  public atNamedPartAfterComma(names?: "words" | "keys"): boolean {
    if (!this.insideDelimiters || !this.check(TokenKind.Comma)) return false;
    const start = this.current + this.offsetAfterComma()!;
    if (names === "words" && !isWord(this.tokens[start]!)) return false;
    if (names === "keys" && this.tokens[start]!.kind === TokenKind.NumberLiteral) return false;
    const { signsAfterName } = this.shared;
    if (!signsAfterName.has(this.current))
      signsAfterName.set(this.current, this.#signAfterName(start));
    const sign = signsAfterName.get(this.current);
    return sign === TokenKind.Colon || (sign === TokenKind.Equal && this.keptNote() === undefined);
  }

  /**
   * The kind of the token behind the name, dict key or choice value that starts at `start`, `undefined` where none does.
   * A number has a `:` behind it only as a choice value; before a `=` it is none.
   */
  #signAfterName(start: number): TokenKind | undefined {
    const token = this.tokens[start]!;
    if (token.kind === TokenKind.NumberLiteral)
      return this.tokens[start + 1]?.kind === TokenKind.Colon ? TokenKind.Colon : undefined;
    let end = isWord(token) ? start : undefined;
    if (token.kind === TokenKind.StringStart) end = stringEnd(this.tokens, start);
    else if (token.kind === TokenKind.LeftBracket) end = this.closerOf(start);
    return end === undefined ? undefined : this.tokens[end + 1]?.kind;
  }

  /**
   * Skips the line breaks after a compact `say`'s comma (V30 §1) where the next line is its pacing: a value that fills the
   * line, as `2 s` does and `score = 5` does not, or its place inside brackets. A line that starts with a word of
   * `STATEMENT_WORDS`, or an ask of `COMMANDS`, is that statement outside them, and the comma then misses its pacing.
   */
  public *skipToSayPacing(): ParseTask<void> {
    const start = this.current;
    this.skipContinuationNewlines();
    if (this.current === start) return;
    const { lexeme } = this.peek();
    if (STATEMENT_WORDS.has(lexeme) || isAsk(lexeme)) {
      if (yield* parseChild(this.#valueFillsPlace())) return;
    } else {
      const ahead = yield* parseChild(this.#pastValueHere());
      if (ahead !== null && ahead.#endsSay(this.insideDelimiters)) return;
    }
    this.current = start;
  }

  /**
   * A parser that read ahead the value on this line, below a comma or a `:`, and stands after it, or `null` without one.
   * The line goes on with the one above where that value fills its place there.
   */
  *#pastValueHere(): ParseTask<Parser | null> {
    const ahead = this.speculation(this.current);
    const value = yield* parseChild(ahead.parseOnce("lineValue", ahead.parseOr()));
    return value === null ? null : ahead;
  }

  /** `instant` remains an identifier unless it fills the entire pacing slot. */
  public canParseInstantPacingAlias(): boolean {
    if (!this.checkIdentifier("instant")) return false;
    const speculative = this.speculation(this.current);
    speculative.advance();
    speculative.current = speculative.afterLineBreak(speculative.current);
    return speculative.#endsSay(true);
  }

  /**
   * Reads the first word of a statement with a small letter (`readCapitalWord`) where the statement fails with the word
   * as a name, and the rest of the line fits the small word, or a block of statements opens behind it before a recovery
   * skips anything. A word in a list, a call or parentheses stays as it is.
   */
  *#readCapitalStatement(): ParseTask<void> {
    const { smallLetters } = this.shared;
    const opener = this.openerKind();
    if (opener !== undefined && opener !== TokenKind.LeftBrace) return;
    const before = smallLetters?.replaced.length ?? 0;
    const { expectedStatement } = parserDiagnosticCode;
    if (!this.readCapitalWord(STATEMENT_WORDS, expectedStatement) || smallLetters === null) return;
    const head = this.speculation(this.current);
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
    const error = this.#firstFailure();
    if (error === undefined && this.#atStatementEnd()) return true;
    const { offset } = (error?.span ?? this.peek().span).start;
    let end = start;
    while (this.tokens[end]!.kind !== TokenKind.Newline) {
      if (this.tokens[end]!.span.start.offset >= offset) return false;
      end += 1;
    }
    return offset > this.tokens[this.shared.newlineRuns.ends[end]!]!.span.start.offset;
  }

  /** A parser that reads ahead from token `at` in the context of this one, and leaves this one as it is. */
  public speculation(at: number): Parser {
    const speculative = new Parser(this.tokens, this.shared);
    speculative.current = at;
    speculative.#speculative = true;
    speculative.#braceDepth = this.#braceDepth;
    speculative.#lineBreaks = this.#lineBreaks;
    speculative.storageDelimiters = this.storageDelimiters;
    speculative.blockEndsCompactInteraction = this.blockEndsCompactInteraction;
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
      this.missingPacings += known.missingPacings;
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
    const missingPacings = this.missingPacings;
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
      missingPacings: this.missingPacings - missingPacings,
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
        this.shared.unknownNames.add(argument.name.span.start.offset);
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
      const equalsInCall = this.current === this.equalsInCall;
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
        // `yes` in `[askBoolean "Ready?",` with `yes:` below it, whose name the line above has reported.
        if (this.shared.unknownNames.has(expression.span.start.offset))
          this.shared.followUps.add(this.diagnostics.at(-1)!);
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
    this.conditionPart = this.current;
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

  /**
   * Reports that the part of a statement being read cannot go on here, as the command before it noted, as `wordBehindDot`
   * says of the group of `opener`, or as `message`.
   */
  public reportPartEnd(
    code: (typeof parserDiagnosticCode)[keyof typeof parserDiagnosticCode],
    message: string | EqualsRule,
    opener?: number,
  ): void {
    const text = this.noteHere() ?? wordBehindDot(this, opener, this.current) ?? message;
    this.reportInsertion(code, text, opener);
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
   * brackets, where the value fills its place (V30 §37, see `#valueFillsPlace`). Below an unfinished `keep(line:`, where
   * it does not, it is a statement.
   */
  *#commandFillsPlace(): ParseTask<boolean> {
    return (
      this.atStatementStart() &&
      (this.check(TokenKind.KeywordSay) || commandFacts(this.peek().lexeme)?.value === true) &&
      (yield* parseChild(this.#valueFillsPlace()))
    );
  }

  /**
   * Whether the line here is a value inside brackets, with a comma or the closing bracket behind it, or what the command
   * around it takes next.
   */
  *#valueFillsPlace(): ParseTask<boolean> {
    if (!this.insideDelimiters) return false;
    const opener = this.openerKind();
    const ahead = yield* parseChild(this.#pastValueHere());
    if (ahead === null) return false;
    if (ahead.#atOperandEnd()) return true;
    ahead.skipNewlines();
    return ahead.check(TokenKind.Comma) || OPENERS[ahead.peek().kind] === opener;
  }

  // The entries of the expression grammar (`parser/expressions.ts`): the modules that it calls reach it through the
  // parser, as an import back would be a cycle.
  public parseOr(): ParseTask<Expression | null> {
    return parseOr(this);
  }

  public finishCall(callee: Expression, left: Token): ParseTask<CallExpression> {
    return finishCall(this, callee, left);
  }

  public atComparedValue(): boolean {
    return atComparedValue(this);
  }

  public matchNot(): boolean {
    return matchNot(this);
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

  /** Whether the token here, behind the duration of a short timer, starts its label. */
  public atTimerLabel(): boolean {
    return this.check(TokenKind.StringStart);
  }

  /** Whether the token here, behind the `repeat` value of a media call, makes that value a count. */
  public atMediaTimes(): boolean {
    return this.checkIdentifier("times");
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

  /** Inside `()`, `[]`, or an object literal, where a line break does not end an expression (V30 §1). */
  public get insideDelimiters(): boolean {
    return this.#lineBreaks === "group";
  }

  /** Parses a `()`, `[]`, or object-literal grouping, where a line break does not end an expression. */
  public *withinDelimiters<T>(task: ParseTask<T>): ParseTask<T> {
    const enclosing = this.#lineBreaks;
    this.#lineBreaks = "group";
    try {
      return yield* parseChild(this.withoutEnclosingDelimiters(task));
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
      return yield* parseChild(this.withoutEnclosingDelimiters(task));
    } finally {
      this.#lineBreaks = enclosing;
      this.#braceDepth = braceDepth;
    }
  }

  /**
   * Parses a grouping or block in which the delimiters that end an enclosing operand do not apply: the storage `as`
   * and `default`, and the block `{` after a cue position or switch subject.
   */
  public *withoutEnclosingDelimiters<T>(task: ParseTask<T>): ParseTask<T> {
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
  public atHeadBlock(): boolean {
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
        (first !== closer || this.afterLineBreak(closer + 1) === closer + 1)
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
    this.shared.blockBraces.add(leftBrace);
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

  /** Where the value, or the count with `times`, that starts at token `at` in a bracket ends; `null` where none is read. */
  public endOfValue(at: number): number | null {
    const ahead = this.speculation(at);
    const value = runParse(ahead.withinDelimiters(ahead.parseColonValueTask(false)));
    if (ahead.checkIdentifier("times")) ahead.advance();
    return value === null || ahead.diagnostics.length > 0 ? null : ahead.current;
  }

  /** Where the value before a block that starts at token `at` ends; `null` where none is read. */
  public endOfBlockHead(at: number): number | null {
    const ahead = this.speculation(at);
    const value = ahead.parseBlockHead();
    return value === null || ahead.diagnostics.length > 0 ? null : ahead.current;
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
   * Where what follows a value that ends before token `at` stands. Inside `()`, `[]`, and object literals the `.` of a
   * property, a comma or a binary operator may start the next line (V30 §1). Elsewhere, and in `${...}`, which V30 §1
   * does not list, a line break ends the expression, whatever encloses the string.
   */
  public afterLineBreak(at: number): number {
    if (this.#lineBreaks === "statement" || this.tokens[at]!.kind !== TokenKind.Newline) return at;
    const { openers, newlineRuns } = this.shared;
    if (this.tokens[openers[at] ?? -1]?.kind === TokenKind.InterpolationStart) return at;
    const after = newlineRuns.ends[at]!;
    const goesOn =
      this.tokens[after]!.kind === TokenKind.Dot ||
      (this.insideDelimiters &&
        (this.tokens[after]!.kind === TokenKind.Comma || startsBinaryOperator(this.tokens, after)));
    return goesOn ? after : at;
  }

  /** Reports `as` without the speaker after it, in a `say`, a `showButton`, or an ask. */
  public reportMissingSpeakerAfterAs(): void {
    this.reportInsertion(
      parserDiagnosticCode.expectedSpeakerAfterAs,
      "Expected a speaker identifier after 'as'.",
    );
  }

  public mark(): ParseMark {
    return {
      diagnostics: this.diagnostics.length,
      unclosedLiterals: this.unclosedLiterals,
      missingPacings: this.missingPacings,
    };
  }

  /**
   * Whether the reading since `mark` failed: it reported an error besides those of messages in it that left the `,` for
   * their pacing to a named part. Such an error stands however the text around it is read, so it chooses no reading.
   */
  public failedSince(mark: ParseMark): boolean {
    const missingPacings = this.missingPacings - mark.missingPacings;
    return this.diagnostics.length - mark.diagnostics > missingPacings;
  }

  /** The first error that makes the reading a failure (see `failedSince`). */
  #firstFailure(): Diagnostic | undefined {
    for (let index = 0; index < this.diagnostics.length; index += 1) {
      const diagnostic = this.diagnostics.get(index);
      if (!this.shared.missingPacings.has(diagnostic)) return diagnostic;
    }
    return undefined;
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
  public openerKind(): TokenKind | undefined {
    return this.tokens[this.shared.openers[this.current] ?? -1]?.kind;
  }

  /** Reports what is missing before the token here; the closer of a bracket with that bracket's `opener`. */
  public reportInsertion(
    code: (typeof parserDiagnosticCode)[keyof typeof parserDiagnosticCode],
    message: string | EqualsRule,
    opener?: number,
  ): void {
    const position = this.peek().span.start;
    const cause = this.diagnostics.at(-1) ?? null;
    const report = this.reportSpan(code, message, createSourceSpan(position, position));
    if (opener !== undefined)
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
    const named = this.speculation(this.current);
    named.#onTrial = true;
    const mark = named.mark();
    named.#parseAssignmentOrExpressionStatement();
    if (!named.failedSince(mark) && named.#atStatementEnd()) return false;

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
  public commandAt(form: "statement"): StatementCommand | null;
  public commandAt(form: "value"): ValueCommand | null;
  public commandAt(form: "statement" | "value"): StatementCommand | ValueCommand | null {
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
