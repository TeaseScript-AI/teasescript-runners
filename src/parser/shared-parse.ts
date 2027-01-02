import type {
  DurationLiteral,
  Expression,
  NumberLiteral,
  StringLiteral,
  TimerParts,
} from "../ast.js";
import type { Diagnostic } from "../diagnostics.js";
import type { DiagnosticSegment } from "./diagnostic-log.js";
import { TokenKind, type Token, type WrittenLastingId } from "../token.js";
import type { Braces } from "./blocks.js";
import type { CloserReport } from "./closed-brackets.js";
import { OPENERS, OPENING_TOKENS } from "./tokens.js";
import type { MissingPacing } from "./say.js";
import type { StorageDelimiter } from "./storage.js";
import type { EqualsRule } from "./name-and-value.js";
import type { ChoiceAdvice } from "./choice-ask.js";
import type { PartGroup } from "./word-behind-dot.js";
import type { ParseResult } from "../parser.js";
import type { Segment, RangeSegment } from "./source-ranges.js";
import type { FixOffer } from "./fix-offers.js";

/** What the parsers over one token list share. */
export interface SharedParse {
  /**
   * For each token, the index of its innermost enclosing opener, if any, which only a closer of its kind closes: inside
   * `(` or `[` a newline may continue a type, and an expression directly inside `${` does not continue before an
   * operator (V30 §1).
   */
  readonly openers: readonly (number | undefined)[];
  /** For each opening delimiter, the index of the delimiter that closes it, once one is looked up. */
  closers: ReadonlyMap<number, number> | null;
  /** Those whose closer is certain (`certainClosers`), once one is looked up. */
  certainClosers: ReadonlyMap<number, number> | null;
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
  /** What `listsBefore` answers for each token, or `null` until a repair asks for it. */
  listsBefore: readonly (number | null)[] | null;
  /** The braces of the file, or `null` until a missing `}` asks for them. */
  braces: Braces | null;
  /**
   * The `say` values, operands of `is` and statement blocks that a speculation read, by token position. Telling a value
   * from a mode or skip word, a type or the bounded text of a `say` parses ahead, over every one nested there. Each is
   * read once per form and context, and every later parse takes over what it left behind; read again at every level,
   * nesting is exponential (see `Parser.parseOnce`).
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
  /** Each error of a whole type in the spelling before ADR 0029, with that type as it is written now. */
  readonly oldTypes: WeakMap<Diagnostic, string>;
  /** The errors on a `=` where `:` belongs, each with what its place says to it. */
  readonly equalsReports: WeakMap<Diagnostic, EqualsRule>;
  /** The errors at a `,` of a choice whose advice waits for `Parser.ranges` to say what reaches that choice. */
  readonly choiceAdvice: WeakMap<Diagnostic, ChoiceAdvice>;
  /** The offset of each option that the parser reads though a later check refuses its name. */
  readonly refusedOptions: Set<number>;
  /** The offset of each option whose name an error calls unknown. */
  readonly unknownNames: Set<number>;
  /** The names of the enums that the file declares, once a type asked for them (see `isEnumName`). */
  enumNames: ReadonlySet<string> | null;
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
  /** Reads a part of that source with such a fix in it: set before the parse wherever `proofBudget` is above 0. */
  readPart: ((part: string) => ParseResult) | null;
  /** The offsets at which the lexer reported an error. */
  lexerErrors: ReadonlySet<number>;
  /** See `HeaderReadResult.wrongOpening`. */
  wrongHeaderOpening: Token | null;
  /** See `Program.lastingIds`. */
  lastingIds: readonly WrittenLastingId[];
  /**
   * In a reading that may still find where a damaged ID ends (`readDamagedIds`): the offset of each `~` behind a word that
   * begins no lasting ID, and for the first token of each statement where its first error stands, `Infinity` without one.
   */
  doubtfulIds: {
    readonly doubtful: ReadonlySet<number>;
    readonly faults: Map<number, number>;
  } | null;
  capitalWords: CapitalWords;
  /** The words read with a small first letter, or `null` in a reading that takes each word as it is written. */
  smallLetters: SmallLetters | null;
}

/** What the readings of a script as it is written learn for the one with small first letters (see `parse`). */
export interface CapitalWords {
  /**
   * The names that a reading saw the script declare, besides its labels. Such a word keeps the answer it had, which can
   * mention the parentheses of a call. A declaration that the parser did not reach is not among them.
   */
  readonly names: Set<string>;
  /** Whether a word with a capital first letter stands where that reading could take it for a word of the language. */
  met: boolean;
}

export interface SmallLetters {
  /** The parser's own token list, in which each such word is replaced. */
  readonly tokens: Token[];
  readonly replaced: {
    readonly index: number;
    readonly token: Token;
    readonly error: Diagnostic;
  }[];
}

/**
 * What `Parser.parseOnce` reads: a `say` value, an `askChoice`, a value on the line below a comma or `:`, or the block of
 * a statement or of media.
 */
export type PartForm = ValueForm | "block" | "mediaBlock";

export type ValueForm = "sayValue" | "choice" | "lineValue" | "testedType" | TestedValueForm;

/** A value in the place of a type: after `is`, and after `case is`, where nothing but a block ends it. */
export type TestedValueForm = "comparedValue" | "caseValue";

/**
 * What a line break means where the parser is (V30 §1). In a `statement` it ends an expression. In a `group`, which is
 * `()`, `[]`, or an object literal, it does not. A parser that reads ahead there whether a `/` behind a mode or skip word
 * divides goes on in the next line only before the `.` of a property (`dotOnly`).
 */
export type LineBreaks = "statement" | "group" | "dotOnly";

/** A part that a speculation read at a token position in one form and parsing context, with what its parse left behind. */
export interface ParsedPart {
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

/** What the parsers over `tokens` share before the first of them reads. */
export function sharedParse(tokens: readonly Token[]): SharedParse {
  return {
    openers: innermostOpeners(tokens),
    closers: null,
    certainClosers: null,
    signsAfterName: new Map(),
    missingPacings: new WeakMap(),
    pacingCommas: new Set(),
    bracketsApart: new Set(),
    listsBefore: null,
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
    oldTypes: new WeakMap(),
    equalsReports: new WeakMap(),
    choiceAdvice: new WeakMap(),
    refusedOptions: new Set(),
    unknownNames: new Set(),
    enumNames: null,
    partGroups: new Map(),
    blockBraces: new Set(),
    unsureBlocks: new WeakSet(),
    sureBlocks: new WeakMap(),
    closerHeads: { seen: false },
    openAtEnd: new WeakMap(),
    divisions: null,
    source: null,
    proofBudget: 0,
    readPart: null,
    lexerErrors: new Set(),
    wrongHeaderOpening: null,
    lastingIds: [],
    doubtfulIds: null,
    capitalWords: { names: new Set(), met: false },
    smallLetters: null,
  };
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
