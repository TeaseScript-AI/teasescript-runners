import type { Block, Program, Statement } from "../ast.js";
import { createDiagnostic, DiagnosticSeverity, type Diagnostic } from "../diagnostics.js";
import type { Parser } from "../parser.js";
import { createSourceSpan } from "../source.js";
import { createToken, TokenKind, type Token } from "../token.js";
import { bracesOf } from "./blocks.js";
import { withoutClosedBrackets } from "./closed-brackets.js";
import { nonFiniteDiagnostics } from "./finite-literals.js";
import { firstAtLeast, slipsAt, type Slip } from "./slips.js";
import { syntaxNodes } from "./syntax-nodes.js";

/** The published reading of a file with slips, and its errors. */
export interface SlipReading {
  readonly parser: Parser;
  readonly program: Program;
  readonly diagnostics: readonly Diagnostic[];
  readonly repair: ScriptRepair | null;
}

/** A script with its slips repaired, and what each error says where it shows the author's own line of that script. */
export interface ScriptRepair {
  readonly source: string;
  readonly messages: ReadonlyMap<Diagnostic, string>;
}

/** The file as it is written, against which a reading with slips repaired is held. */
interface Written {
  readonly parser: Parser;
  /** Its errors by offset, when each was reported, and their keys. */
  readonly errors: readonly Diagnostic[];
  readonly order: ReadonlyMap<Diagnostic, number>;
  readonly keys: ReadonlySet<string>;
  /** The offsets at which a statement of the file starts, ascending, and those of every statement in its tree. */
  readonly starts: readonly number[];
  readonly isStart: ReadonlySet<number>;
  readonly statements: readonly number[];
  readonly readAgain: (tokens: Token[]) => Parser;
  /** The `{` that no `}` closes, and how many of them the readings taken so far close. */
  readonly unclosed: readonly Token[];
  closed: number;
  /** How many tokens the readings with slips repaired may still read. */
  work: number;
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
 * so that a large file costs at most one more reading of the whole, and a fixed time.
 */
const EXTRA_WORK = 8_000;
const MOST_WORK = 32_000;
/** How far behind the next statement of the file a reading looks at first, and how much wider each time after that. */
const AHEAD = 8;
const WIDER = 4;
/** The longest line of the creator that a message shows. */
const SHOWN_LINE = 80;

const offsetOf = ({ span }: Diagnostic | Token) => span.start.offset;
const keyOf = (error: Diagnostic) => `${error.code}@${offsetOf(error)}`;
const byOffset = (errors: readonly Diagnostic[]) =>
  errors.toSorted((left, right) => offsetOf(left) - offsetOf(right));
const errorsOf = ({ diagnostics, shared }: Parser) =>
  diagnostics.toArray().filter((each) => !shared.followUps.has(each));

/**
 * The file read as if each slip were repaired that one token explains, or `null` where that explains nothing. It does not
 * decide which bracket a closer belongs to: it reads on with the token, and counts only where that reading proves it.
 * Every error left is one of `shown`, those of the file as written; with the slips there are not more; and see `holds`.
 */
export function readPastSlips(
  parser: Parser,
  source: string,
  program: Program,
  shown: readonly Diagnostic[],
  readAgain: (tokens: Token[]) => Parser,
): SlipReading | null {
  const written = asWritten(parser, program, readAgain);
  const slips: Slip[] = [];
  let covered = -1;
  for (const error of written.errors) {
    if (written.work <= 0) break;
    const { starts } = written;
    const next = firstAtLeast(starts, (start) => start, offsetOf(error) + 1);
    const from = starts[next - 1];
    if (from === undefined || from < covered || offsetOf(error) < covered) continue;
    const reading = readStatement(written, from);
    covered = reading?.end ?? starts[next] ?? Infinity;
    if (reading === null) continue;
    slips.push(...reading.slips);
    written.closed += closedBy(reading.slips);
  }
  if (slips.length === 0) return null;

  const last = readAgain(repaired(parser.tokens, slips));
  const whole = last.parseProgram();
  if (!readsAsWritten(last)) return null;
  const left = [
    ...withoutClosedBrackets(last, errorsOf(last)),
    ...nonFiniteDiagnostics(whole, last.shared.nonFiniteLiterals),
  ];
  // (from the back, so that of two errors with one key the first is taken first)
  const known = Map.groupBy(shown.toReversed(), keyOf);
  const kept = left.map((each) => known.get(keyOf(each))?.pop());
  if (!kept.every((each) => each !== undefined)) return null;
  const isKept = new Set(kept);
  // (what the parser did not report, such as an error of the header)
  const others = shown.filter((each) => !written.keys.has(keyOf(each)) && !isKept.has(each));
  const errors = [...others, ...kept];
  if (errors.length + slips.length > shown.length) return null;
  const reports = slips.map(({ code, message, span }) =>
    createDiagnostic(DiagnosticSeverity.Error, code, message, span),
  );
  // (the indentation may show where a `}` belongs)
  for (const [index, slip] of slips.entries())
    if (isBrace(slip)) parser.shared.unsureBlocks.add(reports[index]!);
  const diagnostics = byOffset([...errors, ...reports]);
  // (a script with another error does not compile, which proves no line)
  const repair = errors.length > 0 ? null : repairOf(source, slips, reports);
  return { parser: last, program: whole, diagnostics, repair };
}

function asWritten(parser: Parser, program: Program, readAgain: Written["readAgain"]): Written {
  const { tokens, fileStarts } = parser;
  const starts = fileStarts.map((index) => offsetOf(tokens[index]!));
  const reported = errorsOf(parser);
  const errors = byOffset(reported);
  return {
    parser,
    errors,
    order: new Map(reported.map((each, index) => [each, index])),
    keys: new Set(errors.map(keyOf)),
    starts,
    isStart: new Set(starts),
    statements: [...statementsIn(program.statements)].sort((left, right) => left - right),
    readAgain,
    unclosed: bracesOf(parser).unclosed,
    closed: 0,
    work: Math.min(EXTRA_WORK + tokens.length, MOST_WORK),
  };
}

const isBrace = ({ insert }: Slip) => insert.kind === TokenKind.RightBrace;
const closedBy = (slips: readonly Slip[]) => slips.filter(isBrace).length;

/** The reading of the statement of the file at offset `from` with the fewest errors that its slips give and prove. */
function readStatement(written: Written, from: number): Reading | null {
  const first = firstAtLeast(written.errors, offsetOf, from);
  let best: Reading | null = null;
  let fewest = written.errors.length - first;
  // The errors up to this offset stay: no slip explains them, or one that is repaired does.
  let settled = -1;
  let reading = ownReading(written, from, first);
  // The first error that the parser reported behind that offset, which may stand below one that follows from it.
  let cause = 0;
  for (;;) {
    const nearest: Diagnostic | undefined = openAfter(reading.errors, settled);
    if (nearest === undefined || written.work <= 0) break;
    while (offsetOf(reading.reported[cause]!) <= settled) cause += 1;
    const further = furthest(written, from, reading, cause, offsetOf(nearest), settled);
    if (further === null) {
      settled = offsetOf(nearest);
      continue;
    }
    reading = further;
    cause = 0;
    const count =
      reading.errors.length + reading.slips.length + written.errors.length - reading.rest;
    // (of two with as many errors the later one explains more of them)
    if (count <= fewest && holds(written, reading, from)) {
      best = reading;
      fewest = count;
    }
  }
  return best;
}

const openAfter = (errors: readonly Diagnostic[], offset: number): Diagnostic | undefined =>
  errors[firstAtLeast(errors, offsetOf, offset + 1)];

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
  const closed = written.closed + closedBy(slips);
  for (const error of causes)
    for (const slip of slipsAt(parser, error)) {
      if (written.work <= 0) return best;
      // (a `}` is missing only where a `{` before it lacks one)
      if (isBrace(slip) && firstAtLeast(written.unclosed, offsetOf, offsetOf(error)) <= closed)
        continue;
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
 * Whether `reading` brings no error of its own, and keeps each statement one, but for a line of a group whose own closer
 * stands below it.
 */
function holds(
  { keys, statements }: Written,
  { parser: { tokens, current, shared }, statements: read, errors, end }: Reading,
  from: number,
): boolean {
  if (!errors.every((each) => keys.has(keyOf(each)))) return false;
  const { openers } = shared;
  // The outermost bracket or brace still open where the reading ends, or that end: each group before it is closed by one
  // of its own kind, and all that stands behind it is in one that is not.
  let limit = current;
  for (let around = openers[limit]; around !== undefined; around = openers[limit]) limit = around;
  const kept = new Set(statementsIn(read));
  const first = firstAtLeast(statements, (each) => each, from);
  for (let index = first; index < statements.length && statements[index]! < end; index += 1) {
    if (kept.has(statements[index]!)) continue;
    const at = firstAtLeast(tokens, offsetOf, statements[index]!);
    if (at >= limit || openers[at] === undefined) return false;
  }
  return true;
}

/** The file's own reading of the statement at offset `from`, whose errors start at index `first`. */
function ownReading(
  { parser, errors, order, starts }: Written,
  from: number,
  first: number,
): Reading {
  const end = starts[firstAtLeast(starts, (start) => start, from + 1)] ?? Infinity;
  const rest = firstAtLeast(errors, offsetOf, end);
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
      rest: firstAtLeast(written.errors, offsetOf, end),
    };
  }
}

/** Whether `parser` read no word without its capital that the file's own reading did not. */
function readsAsWritten({ shared: { smallLetters } }: Parser): boolean {
  return smallLetters === null || smallLetters.replaced.length === 0;
}

function repaired(tokens: readonly Token[], slips: readonly Slip[]): Token[] {
  const slipAt = new Map(slips.map((slip) => [slip.at, slip]));
  return tokens.flatMap((token) => {
    const slip = slipAt.get(token);
    if (slip === undefined) return [token];
    return slip.replaces ? [slip.insert] : [slip.insert, token];
  });
}

/** The offset of each statement in `statements` and in the blocks inside them. */
function* statementsIn(statements: readonly Statement[]): Iterable<number> {
  for (const { span } of statements) yield span.start.offset;
  for (const node of syntaxNodes(statements)) {
    if (node.kind !== "block") continue;
    // EVIDENCE: invariant: a node of the kind `block` is a `Block`.
    const { statements: inside } = node as Block;
    for (const { span } of inside) yield span.start.offset;
  }
}

/**
 * The script with `slips` repaired, and what each of `reports` says with its line. That is the whole line as it stands in
 * that script, since a space at either end may belong to a text (V30 §8). `null` where one of them can show no line.
 */
function repairOf(
  source: string,
  slips: readonly Slip[],
  reports: readonly Diagnostic[],
): ScriptRepair | null {
  const messages = new Map<Diagnostic, string>();
  const edits = slips.map(({ paste: { start, end, code }, replaces, at, aroundLine }, index) => {
    // (a comment between a name and its `=` stays)
    const sign = replaces && source.slice(start, offsetOf(at)).trim() !== "" ? offsetOf(at) : start;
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
      messages.set(report, `${aroundLine[0]} Write '${line}'.${aroundLine[1]}`);
    }
    parts[part] = line;
    start = next;
  }
  return { source: parts.join(""), messages };
}
