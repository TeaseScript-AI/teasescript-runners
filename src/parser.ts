import type { Program } from "./ast.js";
import { DiagnosticSeverity, type Diagnostic } from "./diagnostics.js";
import { isCommand } from "./language-facts.js";
import { type FailedReading, failedReading, mayMissQuote } from "./lexer-open-text.js";
import { lex, lexWithEndedTexts, type LexResult } from "./lexer.js";
import type { CapitalWords, SmallLetters } from "./parser/shared-parse.js";
import type {
  CommandComma,
  CommandRange,
  Segment,
  StatementRange,
  UnreadComma,
} from "./parser/source-ranges.js";
import { isStatementStart, Parser } from "./parser/statement-parser.js";
import { readScriptHeader, type ScriptHeader } from "./script-header.js";
import type { WrittenTag } from "./tags.js";
import { TokenKind, type Token } from "./token.js";
import { beforeComments } from "./parser/before-comments.js";
import { repairLostBrace, repairOldType } from "./parser/blocks.js";
import { withoutClosedBrackets } from "./parser/closed-brackets.js";
import { doubtfulIds, type IdEnds, readDamagedIds } from "./parser/damaged-ids.js";
import { nonFiniteDiagnostics } from "./parser/finite-literals.js";
import { withFirstCue } from "./parser/first-cue.js";
import { withSignMessages } from "./parser/signs-no-reading-accepts.js";
import { readPastSlips, type ScriptRepair, type SlipReading } from "./parser/slip-reading.js";
import { listsBefore } from "./parser/slips.js";

export type { CommandComma, StatementRange, UnreadComma };

export interface ParseResult {
  readonly program: Program;
  /**
   * The offsets of each `/` that starts a regex literal although the token before does not show it (V30 §8), which
   * lexing the source or a part of it again needs to read it the same way.
   */
  readonly regexStarts: ReadonlySet<number>;
  /**
   * The tokens it was read from where lexing the source again does not give them: each text without its closing quote was
   * ended at its line, or a damaged lasting ID behind its signs. Otherwise `null`.
   */
  readonly ownTokens: LexResult | null;
  /** The file's `---` header, or `null` when it has none. */
  readonly header: ScriptHeader | null;
  /** The header's tags as they are written (`HeaderReading.tags`). */
  readonly headerTags: readonly WrittenTag[];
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
  /**
   * The commas between the parts of an `askChoice`, by their source offset: whose they are and what may follow, or that
   * nobody read them. Language tooling and the choice's own errors read it there. The other commands have none yet (#9578).
   */
  readonly commas: ReadonlyMap<number, CommandComma | UnreadComma>;
}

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
  const { words, ...asWritten } = readSource(source);
  const reading =
    words.met && asWritten.result.diagnostics.some(isError)
      ? parseSource(source, true, words, asWritten)
      : asWritten;
  const { result, parser } = reading;
  // A warning tells of no slip, so the errors alone are compared (#9429). Only the lexer and the header give reports before
  // the last warning, and these keep their order.
  const last = result.diagnostics.findLastIndex((each) => !isError(each));
  const first = result.diagnostics.slice(0, last + 1);
  const errors = Object.freeze(result.diagnostics.filter(isError));
  const told = selectReading(source, words, {
    ...reading,
    result: { ...result, diagnostics: errors },
  });
  const others = told.diagnostics.slice(first.filter(isError).length);
  const diagnostics = Object.freeze([...first, ...others]);
  return beforeComments(Object.freeze({ ...told, diagnostics }), parser);
}

/** `source` read as it is written, with the end of each damaged lasting ID that stopped that reading. */
function readSource(source: string): SourceReading & { readonly words: CapitalWords } {
  const read = (idEnds: IdEnds | null) => {
    const words: CapitalWords = { names: new Set(), met: false };
    return { ...parseSource(source, true, words, null, idEnds), words };
  };
  const first = read(null);
  return first.parser.shared.doubtfulIds !== null && first.result.diagnostics.some(isError)
    ? readDamagedIds(source, first, read)
    : first;
}

/**
 * `reading`, whose diagnostics are its errors alone, or what the file gives past its slips where that proves them, with
 * each error where the parser met it.
 */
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
    again.shared.lastingIds = parser.shared.lastingIds;
    again.shared.closerHeads = closerHeads;
    return again;
  };
  const shown = withoutClosedBrackets(parser, result.diagnostics);
  // (with an error of the lexer its tokens prove nothing)
  const provable = parser.shared.source !== null && shown.length > 0;
  const readPast = provable
    ? readPastSlips(parser, source, result.program, shown, readAgain)
    : null;
  let past = readPast?.(false) ?? null;
  if (readPast !== null) {
    const ordinary = past ?? { parser, program: result.program, diagnostics: shown, repair: null };
    past = withFirstCue(parser, result.commandRanges, ordinary, readAgain) ?? past;
  }
  if (past === null) {
    const repair =
      repairLostBrace(parser, source, { ...result, diagnostics: shown }, comments) ??
      repairOldType(parser, source, shown, comments);
    const asRead =
      repair === null && shown === result.diagnostics
        ? result
        : Object.freeze({ ...result, diagnostics: shown, repair });
    return readPast === null ? asRead : orWithLists(parser, asRead, repair !== null, readPast);
  }
  // (the commas stay those of the source: a closer that a repair adds would move them)
  const { statements, commands } = past.parser.ranges();
  const repaired = Object.freeze({
    ...result,
    program: past.program,
    diagnostics: Object.freeze(past.diagnostics),
    repair: past.repair,
    statementRanges: Object.freeze(statements),
    commandRanges: Object.freeze(commands),
  });
  return readPast === null ? repaired : orWithLists(parser, repaired, true, readPast);
}

/**
 * `ordinary`, with what the file is told where a `[` apart may start the first command of a block that lacks its `{`, if
 * that is fewer errors, or as many and `ordinary` repairs none (#9130). The program stays that of `ordinary`: other files
 * of the project are checked against what this one declares, right or not.
 */
function orWithLists(
  parser: Parser,
  ordinary: ParseResult,
  repairs: boolean,
  readPast: (lists: boolean) => SlipReading | null,
): ParseResult {
  const most = ordinary.diagnostics.length - (repairs ? 1 : 0);
  if (most === 0 || !listsBefore(parser).some((at) => at !== null)) return ordinary;
  const listed = readPast(true);
  if (listed === null || listed.diagnostics.length > most) return ordinary;
  const { diagnostics, repair } = listed;
  return Object.freeze({ ...ordinary, diagnostics: Object.freeze(diagnostics), repair });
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
 * have. `idEnds` are the ends of damaged lasting IDs, which `asWritten` holds already.
 */
function parseSource(
  source: string,
  offers: boolean,
  words?: CapitalWords,
  asWritten: SourceReading | null = null,
  idEnds: IdEnds | null = null,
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
        ? (asWritten?.result.ownTokens ?? null)
        : lexWithEndedTexts(source, regexStarts, failed.reading, idEnds);
    const lexed: LexResult = ended ?? lex(source, regexStarts, idEnds);
    const header = readScriptHeader(lexed);
    const { lexerDiagnostics } = header;
    // Without an error of the lexer in either reading, both are the same.
    if (failed?.lexed === true && lexerDiagnostics.length === 0) return failed.answer;
    const smallLetters: SmallLetters | null =
      asWritten === null ? null : { tokens: [...header.programTokens], replaced: [] };
    const parser = new Parser(smallLetters?.tokens ?? header.programTokens);
    if (words !== undefined) parser.shared.capitalWords = words;
    parser.shared.smallLetters = smallLetters;
    parser.shared.lexerErrors = new Set(lexerDiagnostics.map(({ span }) => span.start.offset));
    parser.shared.divisions = failed?.reading.divisions ?? null;
    parser.shared.wrongHeaderOpening = header.wrongOpening;
    parser.shared.lastingIds = header.lastingIds;
    if (offers && asWritten === null) {
      const doubtful = doubtfulIds(source, parser.shared.lastingIds, parser.shared.lexerErrors);
      if (doubtful.size > 0) parser.shared.doubtfulIds = { doubtful, faults: new Map() };
    }
    // A lexer error may lie outside the statement that a proof reads, so with one no fix is proved.
    if (offers && lexerDiagnostics.length === 0) {
      parser.shared.source = source;
      parser.shared.proofBudget = budget;
      parser.shared.readPart = (part) => parseSource(part, false).result;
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
    const { statements, commands, commas } = parser.ranges();
    const others = parser.diagnostics
      .toArray()
      .filter((diagnostic) => !parser.shared.followUps.has(diagnostic));
    const result: ParseResult = Object.freeze({
      program,
      regexStarts: new Set(regexStarts),
      ownTokens: ended ?? (idEnds === null ? null : lexed),
      header: header.header,
      headerTags: header.tags,
      diagnostics: Object.freeze([
        ...header.diagnostics,
        ...withCapitals(others, smallLetters?.replaced ?? []),
        // (a parse that proves a fix leaves them out: the literal is the author's, and the source's parse reports it)
        ...(offers ? nonFiniteDiagnostics(program, parser.shared.nonFiniteLiterals) : []),
      ]),
      statementRanges: Object.freeze(statements),
      commandRanges: Object.freeze(commands),
      commas,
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
      lexed: lexerDiagnostics.length === 0,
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
