import type { Program, Statement } from "../ast.js";
import { createDiagnostic, DiagnosticSeverity, type Diagnostic } from "../diagnostics.js";
import type { Parser } from "../parser.js";
import { createSourceSpan } from "../source.js";
import { createToken, TokenKind, type Token } from "../token.js";
import { withoutClosedBrackets } from "./closed-brackets.js";
import { nonFiniteDiagnostics } from "./finite-literals.js";
import { withLine } from "./name-and-value.js";
import { firstAtLeast, slipsAt, type Slip } from "./slips.js";
import { syntaxNodes } from "./syntax-nodes.js";
import { OPENERS } from "./tokens.js";

/** The published reading of a file with slips, and its errors. */
export interface SlipReading {
  readonly parser: Parser;
  readonly program: Program;
  readonly diagnostics: readonly Diagnostic[];
}

/** The file as it is written, against which a reading with slips repaired is held. */
interface Written {
  readonly parser: Parser;
  /** Its errors by offset, when each was reported, their keys, and for each index the first reported from there on. */
  readonly errors: readonly Diagnostic[];
  readonly order: ReadonlyMap<Diagnostic, number>;
  readonly keys: ReadonlySet<string>;
  readonly roots: readonly Diagnostic[];
  /** The offsets at which a statement of the file starts, ascending, and those of every statement in its tree. */
  readonly starts: readonly number[];
  readonly isStart: ReadonlySet<number>;
  readonly statements: readonly number[];
  readonly readAgain: (tokens: Token[]) => Parser;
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
 * `shown` are the errors of the file as written, in their final words. Only where:
 *
 * 1. every error left is one of `shown`;
 * 2. with the slips there are not more of them;
 * 3. the first error that the parser reported is still among them, or a slip stands on its line;
 * 4. each statement of the file as written is still one, but for a line of a group whose own closer stands below it.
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
    if (reading !== null) slips.push(...reading.slips);
  }
  if (slips.length === 0) return null;

  const last = readAgain(repaired(parser.tokens, slips));
  const whole = last.parseProgram();
  if (!readsAsWritten(last)) return null;
  const left = [
    ...withoutClosedBrackets(last, errorsOf(last)),
    ...nonFiniteDiagnostics(whole, last.shared.nonFiniteLiterals),
  ];
  const known = Map.groupBy(shown, keyOf);
  const kept = left.map((each) => known.get(keyOf(each))?.shift());
  if (!kept.every((each) => each !== undefined)) return null;
  // (what the parser did not report, such as an error of the header)
  const others = shown.filter((each) => !written.keys.has(keyOf(each)) && !kept.includes(each));
  const errors = [...others, ...kept];
  if (errors.length + slips.length > shown.length) return null;
  const diagnostics = byOffset([...errors, ...reportSlips(source, slips, errors)]);
  return { parser: last, program: whole, diagnostics };
}

function asWritten(parser: Parser, program: Program, readAgain: Written["readAgain"]): Written {
  const { tokens, fileStarts } = parser;
  const starts = fileStarts.map((index) => offsetOf(tokens[index]!));
  const reported = errorsOf(parser);
  const errors = byOffset(reported);
  const order = new Map(reported.map((each, index) => [each, index]));
  const roots: Diagnostic[] = [];
  for (let index = errors.length - 1; index >= 0; index -= 1) {
    const each = errors[index]!;
    const after = roots[index + 1];
    roots[index] = after !== undefined && order.get(after)! < order.get(each)! ? after : each;
  }
  return {
    parser,
    errors,
    order,
    keys: new Set(errors.map(keyOf)),
    roots,
    starts,
    isStart: new Set(starts),
    statements: [...statementsIn(program.statements)].sort((left, right) => left - right),
    readAgain,
    work: Math.min(EXTRA_WORK + tokens.length, MOST_WORK),
  };
}

/** The reading of the statement of the file at offset `from` with the fewest errors that its slips give and prove. */
function readStatement(written: Written, from: number): Reading | null {
  const first = firstAtLeast(written.errors, offsetOf, from);
  const root = written.roots[first]!;
  let best: Reading | null = null;
  let fewest = written.errors.length - first;
  // The errors up to this offset stay: no slip explains them, or one that is repaired does.
  let settled = -1;
  let reading = ownReading(written, from, first);
  for (;;) {
    const nearest: Diagnostic | undefined = openAfter(reading.errors, settled);
    if (nearest === undefined || written.work <= 0) break;
    const further = furthest(written, from, reading, offsetOf(nearest), settled);
    if (further === null) {
      settled = offsetOf(nearest);
      continue;
    }
    reading = further;
    const count =
      reading.errors.length + reading.slips.length + written.errors.length - reading.rest;
    if ((best === null ? count <= fewest : count < fewest) && holds(written, reading, from, root)) {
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
 * comes further. The errors up to `settled` stay.
 */
function furthest(
  written: Written,
  from: number,
  { parser, slips, errors, reported }: Reading,
  nearest: number,
  settled: number,
): Reading | null {
  let best: Reading | null = null;
  let reach = nearest;
  // The error reported first may stand below one that follows from it.
  const causes = new Set([
    reported.find((each) => offsetOf(each) > settled)!,
    ...errors.slice(
      firstAtLeast(errors, offsetOf, nearest),
      firstAtLeast(errors, offsetOf, nearest + 1),
    ),
  ]);
  for (const cause of causes)
    for (const slip of slipsAt(parser, cause)) {
      const past = Math.max(offsetOf(cause), slip.paste.end);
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

/** Whether `reading` meets the conditions 1, 3 and 4 of `readPastSlips` for its part of the file. */
function holds(
  { keys, statements }: Written,
  { parser, statements: read, slips, errors, end }: Reading,
  from: number,
  root: Diagnostic,
): boolean {
  if (!errors.every((each) => keys.has(keyOf(each)))) return false;
  const rootLine = root.span.start.line;
  if (
    !errors.some((each) => keyOf(each) === keyOf(root)) &&
    !slips.some(({ span }) => span.start.line === rootLine)
  )
    return false;
  const kept = new Set(statementsIn(read));
  const first = firstAtLeast(statements, (each) => each, from);
  for (let index = first; index < statements.length && statements[index]! < end; index += 1)
    if (!kept.has(statements[index]!) && !isInClosedGroup(parser, statements[index]!)) return false;
  return true;
}

/** Whether every bracket and brace around the token at `offset` is closed by one of its own kind that `parser` read. */
function isInClosedGroup(
  { tokens, current, shared: { openers } }: Parser,
  offset: number,
): boolean {
  const open = new Set<number>();
  const at = firstAtLeast(tokens, offsetOf, offset);
  for (let opener = openers[at]; opener !== undefined; opener = openers[opener]) open.add(opener);
  if (open.size === 0) return false;
  for (let index = at; index < current && open.size > 0; index += 1) {
    const opener = openers[index];
    if (opener !== undefined && tokens[opener]!.kind === OPENERS[tokens[index]!.kind])
      open.delete(opener);
  }
  return open.size === 0;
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
    if (!readsAsWritten(parser)) return null;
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

/** Whether `parser` took each token as the lexer and the first reading did: no regex, and no word without its capital. */
function readsAsWritten({ regexStarts, shared: { smallLetters } }: Parser): boolean {
  return regexStarts.length === 0 && (smallLetters === null || smallLetters.replaced.length === 0);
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
    for (const { span } of (node as unknown as { statements: readonly Statement[] }).statements)
      yield span.start.offset;
  }
}

/**
 * The errors of `slips`. One shows the creator's own line as it should be where that line, pasted, has no error left:
 * none of `errors` stands on it, and every slip on it has one certain repair.
 */
function reportSlips(
  source: string,
  slips: readonly Slip[],
  errors: readonly Diagnostic[],
): Diagnostic[] {
  const lineOf = (offset: number) => source.lastIndexOf("\n", offset - 1) + 1;
  const lines = Map.groupBy(slips, ({ paste }) => lineOf(paste.start));
  const linesWithErrors = new Set(errors.map((each) => lineOf(offsetOf(each))));
  return slips.map((slip) => {
    const { code, span, message, beforeLine } = slip;
    const report = (text: string) => createDiagnostic(DiagnosticSeverity.Error, code, text, span);
    const start = lineOf(slip.paste.start);
    const newline = source.indexOf("\n", start);
    const end = newline < 0 ? source.length : newline;
    const onLine = lines.get(start)!;
    if (
      beforeLine === null ||
      onLine.some((each) => each.beforeLine === null || each.paste.end > end) ||
      linesWithErrors.has(start)
    )
      return report(message);
    let line = "";
    let from = start;
    for (const { paste } of onLine.toSorted(
      (left, right) => left.paste.start - right.paste.start,
    )) {
      line += source.slice(from, paste.start) + paste.code;
      from = paste.end;
    }
    line = (line + source.slice(from, end)).trim();
    return report(line.length > SHOWN_LINE ? message : withLine(beforeLine, line));
  });
}
