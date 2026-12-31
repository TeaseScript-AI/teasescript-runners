import type { EnumDeclaration, Program, Statement } from "../ast.js";
import { createDiagnostic, DiagnosticSeverity, type Diagnostic } from "../diagnostics.js";
import type { Parser } from "./statement-parser.js";
import { createSourceSpan } from "../source.js";
import { createToken, TokenKind, type Token } from "../token.js";
import {
  accountFor,
  attemptsOf,
  keyOf,
  leavesOutNoMore,
  sameReportsBeside,
  startsAtBrace,
  told,
  type Accounted,
  type Told,
} from "./accounted.js";
import { bracesOf, repairAlone } from "./blocks.js";
import { withoutClosedBrackets } from "./closed-brackets.js";
import { nonFiniteDiagnostics } from "./finite-literals.js";
import {
  blockSlips,
  CLOSER_MEANINGS,
  enumSlips,
  firstAtLeast,
  isBrace,
  isBeforeList,
  isOpenComma,
  isToldBefore,
  mayBelongAbove,
  repaired,
  separatorSlips,
  slipsAt,
  slipsBehindDots,
  slipsInBrackets,
  type Meanings,
  type Slip,
} from "./slips.js";
import { OPENERS } from "./tokens.js";
import { takenAway, type Answer } from "./taken-away.js";
import { touchesDot } from "./word-behind-dot.js";

/** The published reading of a file with slips, and its errors. With `lists`, `program` is that of the part read. */
export interface SlipReading {
  readonly parser: Parser;
  readonly program: Program;
  readonly diagnostics: readonly Diagnostic[];
  readonly repair: ScriptRepair | null;
}

/** A reading, with what `takenAway` compares of it. */
type Reread = SlipReading & Answer;

/** A script with its errors repaired, and what is told in place of each error where the project compiles with it. */
export interface ScriptRepair {
  readonly source: string;
  readonly shown: ReadonlyMap<Diagnostic, Diagnostic>;
  /** Whether that proves it only without another error in the project. */
  readonly standsAlone: boolean;
}

/** A reading that holds, how many errors it saves, and what it leaves out. */
interface Proven extends Reading {
  /** The offset of its first statement. */
  readonly from: number;
  readonly saved: number;
  readonly accounted: Accounted;
}

/** The file as it is written, against which a reading with slips repaired is held. */
interface Written {
  readonly parser: Parser;
  /** Its errors by offset, when each was reported, and their keys. */
  readonly errors: readonly Diagnostic[];
  readonly order: ReadonlyMap<Diagnostic, number>;
  readonly keys: ReadonlySet<string>;
  /** The offsets at which a statement starts that stands in no other one, ascending. */
  readonly starts: readonly number[];
  readonly isStart: ReadonlySet<number>;
  /** Where the statement starts that reported each error, which may stand where recovery starts the next one. */
  readonly statementOf: ReadonlyMap<Diagnostic, number>;
  readonly told: Told;
  readonly readAgain: (tokens: Token[]) => Parser;
  readonly meanings: Meanings;
  /** How many tokens the readings with slips repaired may still read. */
  work: number;
  /** The readings that hold so far, from which others go on. */
  found: readonly Proven[];
  /** What `work` is at first, and again for the braces of blocks, for all kinds and for the words behind a number's dot. */
  readonly allowance: number;
}

/** What one statement of the file, and those that follow it up to `end`, gave with `slips` repaired. */
interface Reading {
  readonly parser: Parser;
  readonly statements: readonly Statement[];
  readonly slips: readonly Slip[];
  /** Its errors by offset, and in the order in which the parser reported them. */
  readonly errors: readonly Diagnostic[];
  readonly reported: readonly Diagnostic[];
  /** Where the file's own reading holds again: an offset, and the index of its first error from there on. */
  readonly end: number;
  readonly rest: number;
}

/**
 * The readings of single statements may read this many tokens together beside as many as the file has, up to `MOST_WORK`,
 * and as many again for each `allowance`, so that a large file costs at most four more readings of the whole, and a fixed
 * time. `readTwice` can double that, and `readPastSlips` do it once per meaning of a `}` behind a head.
 */
const EXTRA_WORK = 8_000;
const MOST_WORK = 32_000;
/** How far behind the next statement of the file a reading looks at first, and how much wider each time after that. */
const AHEAD = 8;
const WIDER = 4;
/** The longest line of the creator that a message shows. */
const SHOWN_LINE = 80;

const offsetOf = ({ span }: Diagnostic | Token | EnumDeclaration) => span.start.offset;
const byOffset = (errors: readonly Diagnostic[]) =>
  errors.toSorted((left, right) => offsetOf(left) - offsetOf(right));
const errorsOf = ({ diagnostics, shared }: Parser) =>
  diagnostics.toArray().filter((each) => !shared.followUps.has(each));

/**
 * The file read as if each slip were repaired that one token explains, or `null` where that explains nothing. It does not
 * decide which bracket a closer belongs to: it reads on with the token, and counts only where that reading proves it.
 * Every error left is one of `shown`, those of the file as written; with the slips there are not more; and see `holds`.
 * The result answers this per `lists`: with it, only by a reading that puts a `{` before a list (see `Meanings`).
 */
export function readPastSlips(
  parser: Parser,
  source: string,
  program: Program,
  shown: readonly Diagnostic[],
  readAgain: (tokens: Token[]) => Parser,
): (lists: boolean) => SlipReading | null {
  const written = asWritten(parser, program, shown, readAgain);
  return (lists) =>
    readAs(written, source, shown, lists) ??
    (lists ? null : withWholeEnum(parser, program, shown, readAgain));
}

/**
 * The file read with one token changed in the data of an enum that a wrong brace there ends early or late, or `null`.
 * It counts only where the enum then reaches as far as it did, has no error left and more entries or fewer errors for
 * it, and where every report outside it stays the same. So a file with a second mistake may keep the errors it had.
 */
function withWholeEnum(
  parser: Parser,
  program: Program,
  shown: readonly Diagnostic[],
  readAgain: Written["readAgain"],
): SlipReading | null {
  const { unclosed, stray } = bracesOf(parser);
  const [error] = shown;
  if (error === undefined || (unclosed === undefined && !stray)) return null;
  const read = program.enums?.findLast((each) => offsetOf(each) < offsetOf(error));
  if (read === undefined) return null;
  for (const slip of enumSlips(parser, error, read)) {
    const again = readAgain(repaired(parser.tokens, [slip]));
    const whole = again.parseProgram();
    const found = whole.enums?.find((each) => offsetOf(each) === offsetOf(read));
    if (found === undefined || !readsAsWritten(again)) continue;
    const end = read.span.end.offset;
    if (found.span.end.offset < Math.max(end, slip.span.end.offset)) continue;
    const isMore = found.entries.length > read.entries.length;
    if (!isMore && slip.leavesOut[0]?.span.end.offset === end) continue;
    const others = shown.filter(
      (each) => offsetOf(each) < offsetOf(read) || offsetOf(each) >= found.span.end.offset,
    );
    if (others.length + (isMore ? 0 : 1) >= shown.length) continue;
    const left = [
      ...withoutClosedBrackets(again, errorsOf(again)),
      ...nonFiniteDiagnostics(whole, again.shared.nonFiniteLiterals),
    ];
    if (JSON.stringify(left) !== JSON.stringify(others)) continue;
    const report = createDiagnostic(DiagnosticSeverity.Error, slip.code, slip.message, slip.span);
    const diagnostics = byOffset([...others, report]);
    return { parser: again, program: whole, diagnostics, repair: null };
  }
  return null;
}

/** What the file is told where a `[` apart may start a command with `lists`, and may not without it. */
function readAs(
  written: Written,
  source: string,
  shown: readonly Diagnostic[],
  lists: boolean,
): SlipReading | null {
  const { parser } = written;
  const { closerHeads } = parser.shared;
  // How a `}` behind a head is meant changes what each block below it ends with. The reading that tells the fewest errors
  // stands, or of two that tell as many the one that explains more.
  let best: Reread | null = null;
  for (const closer of CLOSER_MEANINGS) {
    const answer = readTwice({ ...written, meanings: { closer, lists } }, source, shown);
    const fewer = (best?.diagnostics ?? shown).length - (answer?.diagnostics ?? shown).length;
    if (fewer > 0 || (fewer === 0 && (answer?.slips.length ?? 0) > (best?.slips.length ?? 0)))
      best = answer;
    if (!closerHeads.seen || best?.diagnostics.length === 1) break;
  }
  if (best === null || (lists && !best.slips.some(isBeforeList))) return null;
  const { followUps } = parser.shared;
  const diagnostics = best.diagnostics.filter((each) => !followUps.has(each));
  return { ...best, diagnostics };
}

/** What the file is told where a `{` at which the parser started a statement is that of an object, and then of a block. */
function readTwice(written: Written, source: string, shown: readonly Diagnostic[]): Reread | null {
  const plain = readWith(written, source, shown);
  if (plain?.diagnostics.length === 1 || !startsAtBrace(written.told)) return plain;
  // Read again with such a `{` as that of a block, which is told only where `takenAway` says.
  const again = {
    ...written,
    told: { ...written.told, mayBeBlocks: true },
    work: written.allowance,
    found: [],
  };
  const blocks = readWith(again, source, shown);
  if (blocks === null) return plain;
  const diagnostics = takenAway(written.told, shown, plain, blocks);
  return diagnostics === null ? plain : { ...blocks, diagnostics };
}

/** What the file is told with the slips that its readings prove, or `null` where they prove none or not the whole file. */
function readWith(written: Written, source: string, shown: readonly Diagnostic[]): Reread | null {
  const readings = provenReadings(written);
  const past = published(written, source, shown, readings);
  return pastOpenCommas(written, source, shown, readings, past) ?? past;
}

/**
 * `past`, the answer with `ordinary` repaired, or that of the file as written, going on with each `,` that may be a closer
 * instead (see `isOpenComma`). As that `,` proves little, `null` where it brings more errors, or changes what `past` reports
 * outside its own statement (#9047).
 */
function pastOpenCommas(
  written: Written,
  source: string,
  shown: readonly Diagnostic[],
  ordinary: ReadonlyMap<number, Proven>,
  past: Reread | null,
): Reread | null {
  const { parser, told: file } = written;
  if (!parser.tokens.some((_, at) => touchesDot(parser.tokens, at))) return null;
  written.work = written.allowance;
  written.found = [];
  const readings = new Map(ordinary);
  takeReadings(written, readings, slipsBehindDots);
  const added = [...readings.values()].filter(({ from }) => !ordinary.has(from));
  const commas = added.flatMap(({ slips }) => slips.filter((slip) => isOpenComma(parser, slip)));
  if (commas.length === 0) return null;
  const further = published(written, source, shown, readings);
  const before = past?.diagnostics ?? shown;
  if (further === null || further.diagnostics.length > before.length) return null;
  const attempts = past === null ? file.attempts : attemptsOf(past.parser);
  const places = commas.map(({ at }) => offsetOf(at));
  return sameReportsBeside(attempts, places, before, further.diagnostics) ? further : null;
}

/** What the file gives with the slips of `readings` repaired, or `null` where that does not prove them all. */
function published(
  written: Written,
  source: string,
  shown: readonly Diagnostic[],
  readings: ReadonlyMap<number, Proven>,
): Reread | null {
  const { parser, readAgain } = written;
  const proven = [...readings.values()];
  const slips = proven.flatMap((each) => each.slips);
  const accounted = proven.map((each) => each.accounted);
  if (slips.length === 0) return null;

  const last = readAgain(repaired(parser.tokens, slips));
  const part = written.meanings.lists ? partOf(written) : WHOLE;
  last.current = part.first;
  const program = last.parseProgram(part.stops);
  if (!readsAsWritten(last)) return null;
  const reported = errorsOf(last);
  const left = [
    ...withoutClosedBrackets(last, reported),
    ...nonFiniteDiagnostics(program, last.shared.nonFiniteLiterals),
  ];
  // (from the back, so that of two errors with one key the first is taken first)
  const known = Map.groupBy(shown.toReversed(), keyOf);
  const kept = left.map((each) => known.get(keyOf(each))?.pop());
  if (!kept.every((each) => each !== undefined)) return null;
  const isKept = new Set(kept);
  // (a report of a closer that is there after all is no error, so what `left` leaves out needs no proof)
  const from = offsetOf(parser.tokens[part.first]!);
  const end = last.peek().kind === TokenKind.EndOfFile ? Infinity : offsetOf(last.peek());
  const { statements } = program;
  if (!leavesOutNoMore(written.told, last, statements, reported, accounted, from, end)) return null;
  // (what the parser did not report, such as an error of the header)
  const others = shown.filter((each) => !written.keys.has(keyOf(each)) && !isKept.has(each));
  const errors = [...others, ...kept];
  if (errors.length + slips.length > shown.length) return null;
  const reports = slips.map(
    ({ own, code, message, span }) =>
      (own && known.get(keyOf(own))?.pop()) ??
      createDiagnostic(DiagnosticSeverity.Error, code, message, span),
  );
  for (const [index, slip] of slips.entries())
    if (isToldBefore(parser, slip)) parser.shared.followUps.add(reports[index]!);
  const diagnostics = byOffset([...errors, ...reports]);
  // (a script with another error does not compile, which proves no line)
  const repair = errors.length > 0 ? null : repairOf(source, slips, reports);
  return { parser: last, program, statements, diagnostics, repair, slips, reports, left };
}

/** What of a file is read: from the token `first` on, up to a statement at whose offset `stops` holds. */
interface Part {
  readonly first: number;
  readonly stops?: (offset: number) => boolean;
}
const WHOLE: Part = { first: 0 };

/**
 * The part of the file that slips can change: from the statement above the first that reports something, to which that
 * report may belong (see `mayBelongAbove`), to the last one that does, and on to where the file as written has no
 * bracket open, in which a type may go on over a line.
 */
function partOf({ parser, statementOf }: Written): Part {
  const { tokens, shared, fileStarts, errorsBefore } = parser;
  const last = [...statementOf.values()].at(-1)!;
  return {
    first: fileStarts[errorsBefore.lastIndexOf(0) - 1] ?? 0,
    stops: (offset) =>
      offset > last && shared.openers[firstAtLeast(tokens, offsetOf, offset)] === undefined,
  };
}

function asWritten(
  parser: Parser,
  program: Program,
  shown: readonly Diagnostic[],
  readAgain: Written["readAgain"],
): Written {
  const { tokens, fileStarts, errorsBefore } = parser;
  const starts = fileStarts.map((index) => offsetOf(tokens[index]!));
  const all = parser.diagnostics.toArray();
  const statementOf = new Map<Diagnostic, number>();
  for (const [index, start] of starts.entries())
    for (const each of all.slice(errorsBefore[index], errorsBefore[index + 1]))
      statementOf.set(each, start);
  const reported = errorsOf(parser);
  const errors = byOffset(reported);
  const keys = new Set(errors.map(keyOf));
  const allowance = Math.min(EXTRA_WORK + tokens.length, MOST_WORK);
  return {
    parser,
    errors,
    order: new Map(reported.map((each, index) => [each, index])),
    keys,
    starts,
    isStart: new Set(starts),
    statementOf,
    told: told(parser, program.statements, byOffset(shown.filter((each) => keys.has(keyOf(each))))),
    readAgain,
    meanings: { closer: "any", lists: false },
    work: allowance,
    found: [],
    allowance,
  };
}

/**
 * The readings that leave the fewest errors, by the offset at which each starts. Those of a block have work of their own, so
 * that they take none from the others, and so have all kinds together, which go on from what the readings before proved.
 */
function provenReadings(written: Written): Map<number, Proven> {
  const readings = new Map<number, Proven>();
  takeReadings(written, readings, separatorSlips);
  takeReadings(written, readings, slipsInBrackets);
  const found = [...readings.values()];
  written.work = written.allowance;
  written.found = found;
  found.push(...takeReadings(written, readings, blockSlips));
  // (without a brace to try, those before had every slip there is)
  if (written.work === written.allowance) return readings;
  written.work = written.allowance;
  takeReadings(written, readings, slipsAt, found);
  return readings;
}

/**
 * Reads each statement of the file that has an error with the slips of `offered`, going on from those that the readings of
 * `found` proved in it, and puts it into `readings` in place of those inside it where it `isBetter`. Returns each reading
 * that holds.
 */
function takeReadings(
  written: Written,
  readings: Map<number, Proven>,
  offered: typeof slipsAt,
  found: readonly Proven[] = [],
): readonly Proven[] {
  const { errors, starts } = written;
  const all: Proven[] = [];
  let covered = -1;
  // Up to where a reading of an earlier pass reaches that leaves errors, which the braces may still explain.
  let reached = -1;
  for (const error of errors) {
    if (written.work <= 0) break;
    const next = firstAtLeast(starts, (start) => start, offsetOf(error) + 1);
    const own = starts[next - 1];
    const isAbove = offsetOf(error) === own && mayBelongAbove(written.parser, error);
    const from = (isAbove ? starts[next - 2] : undefined) ?? own;
    if (from === undefined || from < covered || offsetOf(error) < covered) continue;
    const end = starts[next] ?? Infinity;
    const held = readings.get(from);
    covered = held?.end ?? end;
    // (a bracket of the list may be closed on its own so that the statement reads, and the block around it then ends early)
    const mayBeList = written.meanings.lists && offered === blockSlips;
    if (held?.errors.length === 0 && !mayBeList) continue;
    if (held !== undefined && offered === blockSlips && written.told.mayBeBlocks) {
      covered = end;
      reached = held.end;
    }
    let reading: Proven | null = null;
    for (const slips of startingSlips(found, from, end)) {
      const tried = readStatement(written, from, end, offered, slips);
      if (tried !== null && (reading === null || isBetter(tried, [reading]))) reading = tried;
      if (reading?.errors.length === 0) break;
    }
    if (reading === null) continue;
    all.push(reading);
    // (one inside what another covers is for the next pass, which reads both together)
    if (held === undefined && from < reached) continue;
    const within = starts.slice(
      firstAtLeast(starts, (start) => start, from),
      firstAtLeast(starts, (start) => start, reading.end),
    );
    const inside = within.flatMap((start) => readings.get(start) ?? []);
    // A closer too early may come further than two separators that are right, so it has to be better.
    if (inside.length > 0 && !isBetter(reading, inside)) continue;
    for (const each of inside) readings.delete(each.from);
    readings.set(reading.from, reading);
    covered = reading.end;
  }
  return all;
}

/**
 * Whether a reading saves more errors than `than` together, or as many with more slips where one is a brace of a block,
 * which leaves fewer errors unexplained.
 */
function isBetter(reading: Proven, than: readonly Proven[]): boolean {
  const more = reading.saved - than.reduce((sum, each) => sum + each.saved, 0);
  if (more !== 0) return more > 0;
  if (![reading, ...than].some(({ slips }) => slips.some(isBrace))) return false;
  return reading.slips.length > than.reduce((sum, { slips }) => sum + slips.length, 0);
}

/**
 * The slips from which a reading of the statements from offset `from` up to `end` goes on: all that `found` has there, and
 * none, since one of them may stand in the way, as a closer for a bracket that is one too many.
 */
function startingSlips(
  found: readonly Proven[],
  from: number,
  end: number,
): readonly (readonly Slip[])[] {
  let reach = end;
  for (const each of found) if (each.from === from) reach = Math.max(reach, each.end);
  const slips = found.flatMap((each) => (each.from >= from && each.from < reach ? each.slips : []));
  return slips.length > 0 ? [slips, []] : [slips];
}

/**
 * The reading of the statements of the file from offset `from` up to `end` with the fewest errors that the slips of
 * `offered` give and prove, and how many errors it saves. It goes on from `proven`.
 */
function readStatement(
  written: Written,
  from: number,
  end: number,
  offered: typeof slipsAt,
  proven: readonly Slip[],
): Proven | null {
  const first = errorsFrom(written, from);
  const past = proven.reduce((furthest, { paste }) => Math.max(furthest, paste.end), -1);
  const start = proven.length === 0 ? null : readOn(written, from, proven, past);
  let best = start === null ? null : proves(written, start, from, first, null);
  // The errors up to this offset stay: no slip explains them, or one that is repaired does.
  let settled = -1;
  let reading = start ?? ownReading(written, end, first);
  // The first error that the parser reported behind that offset, which may stand below one that follows from it.
  let cause = 0;
  for (;;) {
    const nearest: Diagnostic | undefined = openAfter(reading.errors, settled);
    if (nearest === undefined || written.work <= 0) break;
    while (offsetOf(reading.reported[cause]!) <= settled) cause += 1;
    const further = furthest(written, from, reading, cause, offsetOf(nearest), settled, offered);
    if (further === null) {
      settled = offsetOf(nearest);
      continue;
    }
    reading = further;
    cause = 0;
    best = proves(written, reading, from, first, best);
  }
  return best;
}

/** `reading`, whose first error in the file has index `first`, where it holds and `isBetter` than `best`; else `best`. */
function proves(
  written: Written,
  reading: Reading,
  from: number,
  first: number,
  best: Proven | null,
): Proven | null {
  const saved = reading.rest - first - reading.errors.length - reading.slips.length;
  const { slips } = reading;
  const says = slips.some(({ own }) => own === null);
  const least = best === null ? (says ? 0 : 1) : best.saved + (slips.some(isBrace) ? 0 : 1);
  if (saved < least) return best;
  const accounted = holds(written, reading, from);
  if (accounted === null) return best;
  const proven = { ...reading, from, saved, accounted };
  return best === null || isBetter(proven, [best]) ? proven : best;
}

const openAfter = (errors: readonly Diagnostic[], offset: number): Diagnostic | undefined =>
  errors[firstAtLeast(errors, offsetOf, offset + 1)];

/** The index of the first error of the statement of the file at `offset`, or behind it: one there may be of the one above. */
function errorsFrom({ errors, statementOf }: Written, offset: number): number {
  let index = firstAtLeast(errors, offsetOf, offset);
  while (index < errors.length && statementOf.get(errors[index]!)! < offset) index += 1;
  return index;
}

/**
 * The reading with one more slip that comes furthest behind the error at `nearest` without another, or `null` where none
 * comes further. The errors up to `settled` stay, and `cause` is the index of the first one reported behind it.
 */
function furthest(
  written: Written,
  from: number,
  { parser, slips, errors, reported }: Reading,
  cause: number,
  nearest: number,
  settled: number,
  offered: typeof slipsAt,
): Reading | null {
  let best: Reading | null = null;
  let reach = nearest;
  const causes = new Set([
    reported[cause]!,
    ...errors.slice(
      firstAtLeast(errors, offsetOf, nearest),
      firstAtLeast(errors, offsetOf, nearest + 1),
    ),
  ]);
  for (const error of causes)
    for (const slip of offered(parser, error, written.meanings)) {
      if (written.work <= 0) return best;
      const past = Math.max(offsetOf(error), slip.paste.end);
      const tried = readOn(written, from, [...slips, slip], past);
      if (tried === null) continue;
      const next = openAfter(tried.errors, settled) ?? written.errors[tried.rest];
      const at = next === undefined ? Infinity : offsetOf(next);
      if (at <= reach) continue;
      best = tried;
      reach = at;
    }
  return best;
}

/**
 * What `reading` leaves out of the file, or `null` where it does not hold: where it brings an error of its own, also for a
 * slip, or where a statement of the file or an error is not accounted for.
 */
function holds(
  { keys, told: file, found }: Written,
  reading: Reading,
  from: number,
): Accounted | null {
  const { parser, slips, errors, end } = reading;
  if (!errors.every((each) => keys.has(keyOf(each)))) return null;
  // (a slip with words of its own is told in those where its error is none of the file's)
  if (!slips.every(({ own, hasWords }) => hasWords || (own !== null && keys.has(keyOf(own)))))
    return null;
  // One bracket hears of its closer once.
  const { closerReports } = parser.shared;
  const closes = [
    ...slips.flatMap((slip) => slip.closes ?? []),
    ...errors.flatMap((each) => {
      const report = closerReports.get(each);
      return report === undefined ? [] : [offsetOf(parser.tokens[report.opener]!)];
    }),
  ];
  if (new Set(closes).size < closes.length) return null;
  // One that is left out has none missing.
  const leftOut = new Set(slips.flatMap((slip) => slip.leavesOut.map(offsetOf)));
  if (closes.some((opener) => leftOut.has(opener))) return null;
  // A `{` put in where the parser skips what is wrong, as in a switch that ends too early, would only hide errors.
  const { blockBraces } = parser.shared;
  const isRead = ({ insert }: Slip) =>
    insert?.kind !== TokenKind.LeftBrace || blockBraces.has(insert);
  if (!slips.every(isRead)) return null;
  // A closer that closes nothing shows that the file has one too many, as `[0)]`, and not one too few.
  const { tokens, shared, current } = parser;
  const isSpare = (at: number) => {
    const kind = OPENERS[tokens[at]!.kind];
    return kind !== undefined && tokens[shared.openers[at] ?? -1]?.kind !== kind;
  };
  const places = [current, ...errors.map((each) => firstAtLeast(tokens, offsetOf, offsetOf(each)))];
  if (slips.some((slip) => slip.closes !== null) && places.some(isSpare)) return null;
  // What one of `found` accounts for is accounted for here too, where all its slips are repaired.
  const kept = found.filter((each) => each.slips.every((slip) => slips.includes(slip)));
  const known = {
    moved: new Set(kept.flatMap(({ accounted }) => [...accounted.moved])),
    gone: new Set(kept.flatMap(({ accounted }) => [...accounted.gone])),
  };
  return accountFor(file, reading, from, end, known);
}

/** The file's own reading of what stands before the statement at offset `end`, whose errors start at index `first`. */
function ownReading(written: Written, end: number, first: number): Reading {
  const { parser, errors, order } = written;
  const rest = errorsFrom(written, end);
  const own = errors.slice(first, rest);
  const reported = own.toSorted((left, right) => order.get(left)! - order.get(right)!);
  return { parser, statements: [], slips: [], errors: own, reported, end, rest };
}

/**
 * Reads the file from offset `from` on with `slips` repaired, until its own reading holds again behind offset `past`, or
 * returns `null` where the work is spent.
 */
function readOn(
  written: Written,
  from: number,
  slips: readonly Slip[],
  past: number,
): Reading | null {
  const { tokens } = written.parser;
  const first = firstAtLeast(tokens, offsetOf, from);
  const next = written.starts[firstAtLeast(written.starts, (start) => start, past + 1)];
  const behind = next === undefined ? tokens.length : firstAtLeast(tokens, offsetOf, next);
  for (let window = behind - first + AHEAD; ; window *= WIDER) {
    const last = Math.min(first + window, tokens.length - 1);
    written.work -= last - first;
    if (written.work < 0) return null;
    const { start } = tokens[last]!.span;
    const part = repaired(tokens.slice(first, last), slips);
    part.push(
      createToken({ kind: TokenKind.EndOfFile, lexeme: "", span: createSourceSpan(start, start) }),
    );
    const parser = written.readAgain(part);
    const statements = parser.parseStatements(
      (offset) => offset > past && written.isStart.has(offset),
    );
    const isAtEnd = parser.peek().kind === TokenKind.EndOfFile;
    if (isAtEnd && last < tokens.length - 1) continue;
    // (the error of a name that its command refuses says so, which a `:` would hide)
    const { refusedOptions } = parser.shared;
    if (!readsAsWritten(parser) || slips.some(({ name }) => refusedOptions.has(name ?? -1)))
      return null;
    const end = isAtEnd ? Infinity : offsetOf(parser.peek());
    const reported = errorsOf(parser);
    return {
      parser,
      statements,
      slips,
      errors: byOffset(reported),
      reported,
      end,
      rest: errorsFrom(written, end),
    };
  }
}

/** Whether `parser` read no word without its capital that the file's own reading did not. */
function readsAsWritten({ shared: { smallLetters } }: Parser): boolean {
  return smallLetters === null || smallLetters.replaced.length === 0;
}

/**
 * The script with `slips` repaired, and what each of `reports` says with its line. That is the whole line as it stands in
 * that script, since a space at either end may belong to a text (V30 §8). `null` where one of them can show no line; but
 * a single one may name its own edit.
 */
function repairOf(
  source: string,
  slips: readonly Slip[],
  reports: readonly Diagnostic[],
): ScriptRepair | null {
  const named = slips.length === 1 ? slips[0]!.named : null;
  if (named !== null) return repairAlone(source, reports[0]!, named);
  const shown = new Map<Diagnostic, Diagnostic>();
  const edits = slips.map(({ paste: { start, end, code }, leavesOut, at, aroundLine }, index) => {
    // (a comment between a name and its `=` stays)
    const isSign = leavesOut.length > 0 && source.slice(start, offsetOf(at)).trim() !== "";
    const sign = isSign ? offsetOf(at) : start;
    return { start: sign, end, code, aroundLine, report: reports[index]! };
  });
  const editsOn = Map.groupBy(edits, ({ report }) => report.span.start.line);
  // Each line, and behind it what ends it.
  const parts = source.split(/(\r?\n)/u);
  let start = 0;
  for (let part = 0; part < parts.length; part += 2) {
    const end = start + parts[part]!.length;
    const next = end + (parts[part + 1]?.length ?? 0);
    const here = editsOn.get(part / 2)?.toSorted((left, right) => left.start - right.start) ?? [];
    let line = "";
    for (const edit of here) {
      if (edit.start < start || edit.end > end) return null;
      line += source.slice(start, edit.start) + edit.code;
      start = edit.end;
    }
    line += source.slice(start, end);
    if (here.length > 0 && (line.length > SHOWN_LINE || line.includes("\r"))) return null;
    for (const { aroundLine, report } of here) {
      if (aroundLine === null) return null;
      const message = `${aroundLine[0]} Write '${line}'.${aroundLine[1]}`;
      shown.set(report, Object.freeze({ ...report, message }));
    }
    parts[part] = line;
    start = next;
  }
  return { source: parts.join(""), shown, standsAlone: false };
}
