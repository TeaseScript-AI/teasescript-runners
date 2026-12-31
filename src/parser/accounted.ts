import type {
  Block,
  IfStatement,
  MediaCue,
  SpeakerProperty,
  Statement,
  SwitchCase,
  SwitchStatement,
} from "../ast.js";
import type { Diagnostic } from "../diagnostics.js";
import type { StatementRange } from "./source-ranges.js";
import type { Parser } from "./statement-parser.js";
import { TokenKind, type Token } from "../token.js";
import { certainClosers } from "./closed-brackets.js";
import { firstAtLeast, isBrace, isGroup, isInserted, type Slip } from "./slips.js";
import { syntaxNodes } from "./syntax-nodes.js";
import { CUE_WORDS, OPENERS } from "./tokens.js";

/**
 * Whether a reading with slips repaired accounts for every statement that the file's own reading started, also one that
 * did not parse or stands in a block, and for each error that those told. A statement is one in the reading too, or it is
 * proved to be a part of a bracket that is closed in the file as it is in the reading. What is not proved is no reading.
 */

/** The statements that a parser started, in the order of their offsets, and which of them each place belongs to. */
interface Attempts {
  readonly ranges: readonly StatementRange[];
  readonly started: ReadonlySet<number>;
  /** The offset of the innermost of them around `offset`. */
  readonly around: (offset: number) => number | undefined;
  /** For each that stands in a block of another, the offset of that one. */
  readonly outer: ReadonlyMap<number, number>;
}

/** What the file's own reading told: its statements, and its errors that are shown, by offset. */
export interface Told {
  readonly parser: Parser;
  readonly attempts: Attempts;
  readonly parsed: ReadonlySet<number>;
  readonly errors: readonly Diagnostic[];
  /** Whether a `{` for which the parser started a statement may be that of a block, on a line of its own. */
  readonly mayBeBlocks: boolean;
}

/** A reading with `slips` repaired. */
interface Reading {
  readonly parser: Parser;
  readonly statements: readonly Statement[];
  readonly slips: readonly Slip[];
  readonly errors: readonly Diagnostic[];
}

/** What a reading leaves out of what the file told, each proved: offsets of statements, and keys of errors. */
export interface Accounted {
  readonly moved: ReadonlySet<number>;
  readonly gone: ReadonlySet<string>;
}

const offsetOf = ({ span }: Diagnostic | Token) => span.start.offset;
export const keyOf = ({ code, span }: Pick<Diagnostic, "code" | "span">) =>
  `${code}@${span.start.offset}`;

export function told(
  parser: Parser,
  statements: readonly Statement[],
  errors: readonly Diagnostic[],
): Told {
  return {
    parser,
    attempts: attemptsOf(parser),
    parsed: new Set(statementsIn(statements)),
    errors,
    mayBeBlocks: false,
  };
}

/**
 * What `reading`, of the file from offset `from` up to `end`, leaves out, or `null` where a part of it is not proved. The
 * statements at `known` are, and with `mayBeBlocks` its errors too.
 */
export function accountFor(
  file: Told,
  reading: Reading,
  from: number,
  end: number,
  known: Accounted,
): Accounted | null {
  const { attempts, parsed, errors, mayBeBlocks } = file;
  const { ranges } = attempts;
  const read = attemptsOf(reading.parser);
  const kept = new Set(statementsIn(reading.statements));
  const clauses = new Set(clausesIn(reading));
  const { isPart, isCloser, isLeftOut } = partsOf(file.parser, reading, read, from, end);
  const isObject = (offset: number | undefined) =>
    mayBeBlocks && isMisread(file, reading.parser, offset);
  // What the file's own reading took for a statement, and has no other error at that place. A `}` may close a block for
  // which the file has none, also behind a statement.
  const isNone = (offset: number) => clauses.has(offset) || isCloser(offset) || isObject(offset);
  const isAnswered = (offset: number) =>
    isNone(offset) && (attempts.started.has(offset) || isBraceAt(file.parser, offset));
  const moved = new Set<number>();
  const left = new Set(reading.errors.map(keyOf));
  const first = firstAtLeast(ranges, ({ start }) => start, from);
  for (let index = first; index < ranges.length && ranges[index]!.start < end; index += 1) {
    const { start } = ranges[index]!;
    if (kept.has(start) || (!parsed.has(start) && read.started.has(start))) continue;
    if (!isPart(start) && !isNone(start) && !known.moved.has(start)) return null;
    moved.add(start);
  }
  const gone = new Set<string>();
  const isRepaired = repairedBy(file, reading);
  const own = firstAtLeast(errors, offsetOf, from);
  // (one at `end` is of the statement that starts there, or of the one above it, which reported it where it stopped)
  for (let index = own; index < errors.length && offsetOf(errors[index]!) <= end; index += 1) {
    const error = errors[index]!;
    const key = keyOf(error);
    const offset = offsetOf(error);
    if (left.has(key)) continue;
    const isProved =
      isRepaired(error) ||
      isLeftOut(offset) ||
      isPart(offset) ||
      isAnswered(offset) ||
      isObject(attempts.around(offset)) ||
      (mayBeBlocks && known.gone.has(key));
    if (isProved) gone.add(key);
    else if (offset < end) return null;
  }
  return { moved, gone };
}

const isBraceAt = ({ tokens }: Parser, offset: number) =>
  tokens[firstAtLeast(tokens, offsetOf, offset)]!.kind === TokenKind.RightBrace;

/**
 * Whether `before` and `after` have as many reports of each code and span outside the innermost statements of `attempts`
 * around `places`. It does not compare what they say.
 */
export function sameReportsBeside(
  { around }: Attempts,
  places: readonly number[],
  before: readonly Diagnostic[],
  after: readonly Diagnostic[],
): boolean {
  const owners = new Set(places.map((place) => around(place)));
  const beside = (reports: readonly Diagnostic[]) =>
    reports
      .filter((each) => !owners.has(around(offsetOf(each))))
      .map((each) => `${keyOf(each)}-${each.span.end.offset}`)
      .toSorted()
      .join();
  return beside(before) === beside(after);
}

/**
 * Whether the file's own reading took the `{` at `offset` for the start of a statement, and `reading` for that of a block.
 * What that statement told, and no other one in the block, comes from reading the block as an object.
 */
export const isMisread = (
  { attempts }: Told,
  { tokens, shared }: Parser,
  offset: number | undefined,
): boolean =>
  offset !== undefined &&
  attempts.started.has(offset) &&
  shared.blockBraces.has(tokens[firstAtLeast(tokens, offsetOf, offset)]!);

/** Whether the file's own reading started a statement at a `{`, which may be that of a block. */
export const startsAtBrace = ({ parser: { tokens }, attempts }: Told): boolean =>
  tokens.some(
    (token) => token.kind === TokenKind.LeftBrace && attempts.started.has(offsetOf(token)),
  );

/**
 * Whether the file from offset `from` up to `end`, read with all its slips, leaves out no more than `accounted`, that of
 * the readings of its parts.
 */
export function leavesOutNoMore(
  { attempts, parsed, errors }: Told,
  parser: Parser,
  statements: readonly Statement[],
  errorsLeft: readonly Diagnostic[],
  accounted: readonly Accounted[],
  from: number,
  end: number,
): boolean {
  const { started } = attemptsOf(parser);
  const kept = new Set(statementsIn(statements));
  const moved = new Set(accounted.flatMap((each) => [...each.moved]));
  const known = new Set(accounted.flatMap((each) => [...each.gone]));
  for (const each of errorsLeft) known.add(keyOf(each));
  return (
    attempts.ranges.every(
      ({ start }) =>
        start < from ||
        start >= end ||
        moved.has(start) ||
        kept.has(start) ||
        (!parsed.has(start) && started.has(start)),
    ) && errors.every((each) => known.has(keyOf(each)))
  );
}

/**
 * Whether an error of the file is of a statement that a slip repairs. A statement without a slip gives the same errors in
 * both, since its tokens are the same.
 */
function repairedBy({ attempts, parser }: Told, { slips }: Reading) {
  const repaired = new Set<number | undefined>();
  // (a closer that is told on a line below is of the statement that opens the bracket)
  for (const { at, span, closes } of slips)
    for (const place of [offsetOf(at), span.start.offset, closes ?? span.start.offset]) {
      let around = attempts.around(place);
      for (; around !== undefined; around = attempts.outer.get(around)) repaired.add(around);
    }
  const hasBrace = slips.some(isBrace);
  return (error: Diagnostic): boolean => {
    const offset = offsetOf(error);
    const statement = attempts.around(offset);
    if (repaired.has(statement)) return true;
    // One at the end of the file is of the block that it calls open, which a `{` put in or left out may close.
    const open = parser.shared.openAtEnd.get(error);
    if (open !== undefined && hasBrace) return repaired.has(attempts.around(offsetOf(open)));
    // One at the first token, or at the end, may be of the statement above, which reported it where it stopped.
    const isAtStart = statement === undefined || offset === statement;
    return isAtStart && repaired.has(attempts.around(offset - 1));
  };
}

/**
 * Whether what stands at an offset of the file is proved a part of a bracket that is closed in the file as it is in the
 * reading, and whether it is a closer that the file's own reading took for a statement.
 */
export function partsOf(
  file: Parser,
  { parser, slips, errors }: Reading,
  read: Attempts,
  from: number,
  end: number,
): Record<"isPart" | "isCloser" | "isLeftOut", (offset: number) => boolean> {
  const { tokens, shared } = parser;
  const first = firstAtLeast(file.tokens, offsetOf, from);
  const last = firstAtLeast(file.tokens, offsetOf, end);
  const closers = certainClosers(tokens, shared.openers);
  // (the reading has the tokens of the file themselves, beside those that a slip put in)
  const written = new Map(
    [...certainClosers(file.tokens, file.shared.openers, first, last)].map(
      ([opener, closer]) => [file.tokens[opener]!, file.tokens[closer]!] as const,
    ),
  );
  const closed = new Set(
    [...closers].flatMap(([opener, closer]) =>
      written.get(tokens[opener]!) === tokens[closer] ? [tokens[opener]!] : [],
    ),
  );
  const placeOf = (offset: number) => {
    let at = firstAtLeast(tokens, offsetOf, offset);
    while (isInserted(tokens[at])) at += 1;
    return at;
  };
  // The first error of each statement of the reading.
  const firstError = new Map<number | undefined, number>();
  for (const error of errors) {
    const around = read.around(offsetOf(error));
    firstError.set(around, Math.min(firstError.get(around) ?? Infinity, offsetOf(error)));
  }
  // Behind an error the reading may have skipped what follows. It has read an object, as `isGroup` says, and a bracket in
  // which a slip changed something.
  const isRead = (opener: number, offset: number) => {
    const start = offsetOf(tokens[opener]!);
    const behind = errors[firstAtLeast(errors, offsetOf, start)];
    if (behind !== undefined && offsetOf(behind) < offset) return false;
    if ((firstError.get(read.around(offset)) ?? Infinity) >= start) return true;
    const end = offsetOf(tokens[closers.get(opener)!]!);
    return (
      tokens[opener]!.kind === TokenKind.LeftBrace ||
      slips.some(({ at }) => offsetOf(at) > start && offsetOf(at) <= end)
    );
  };
  const isPart = (offset: number) => {
    const index = firstAtLeast(file.tokens, offsetOf, offset);
    const token = file.tokens[index]!;
    const slip = slips.find(({ leavesOut }) => leavesOut.includes(token));
    if (slip !== undefined) {
      // What the slip itself tells: the option by its name, or the closer of another kind.
      const told = slip.leavesOut.find(
        ({ kind }) => kind !== TokenKind.Comma && kind !== TokenKind.Newline,
      );
      if (token === told) return true;
      // Or a line of the option's value, in a bracket of its own or in that of the option.
      let opener = file.shared.openers[index];
      for (; isGroup(file, opener); opener = file.shared.openers[opener]) {
        const start = file.tokens[opener]!;
        if (closed.has(start) || (written.has(start) && slip.leavesOut.includes(start)))
          return true;
      }
      return false;
    }
    let opener = shared.openers[placeOf(offset)];
    for (; isGroup(parser, opener); opener = shared.openers[opener])
      if (closed.has(tokens[opener]!)) return isRead(opener, offset);
    return false;
  };
  return {
    isPart,
    isCloser: (offset) => {
      const at = placeOf(offset);
      const opener = shared.openers[at];
      return (
        opener !== undefined &&
        offsetOf(tokens[at]!) === offset &&
        tokens[opener]!.kind === OPENERS[tokens[at]!.kind]
      );
    },
    // (a part is left out only where it was read without an error)
    isLeftOut: (offset) =>
      slips.some(({ leavesOut }) => leavesOut.some((token) => offsetOf(token) === offset)),
  };
}

export function attemptsOf(parser: Parser): Attempts {
  const ranges = parser
    .ranges()
    .statements.filter(({ kind }) => kind === "statement")
    .sort((left, right) => left.start - right.start || right.end - left.end);
  // Where the innermost statement changes, and to which.
  const places: { readonly at: number; readonly start: number | undefined }[] = [];
  const outer = new Map<number, number>();
  const open: StatementRange[] = [];
  const close = (offset: number) => {
    while (open.length > 0 && open.at(-1)!.end <= offset) {
      const at = open.pop()!.end;
      places.push({ at, start: open.at(-1)?.start });
    }
  };
  for (const range of ranges) {
    close(range.start);
    const around = open.at(-1);
    if (around !== undefined) outer.set(range.start, around.start);
    open.push(range);
    places.push({ at: range.start, start: range.start });
  }
  close(Infinity);
  return {
    ranges,
    started: new Set(ranges.map(({ start }) => start)),
    around: (offset) => places[firstAtLeast(places, ({ at }) => at, offset + 1) - 1]?.start,
    outer,
  };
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

/** The kinds of a clause, which is no statement: a `case`, a property of a speaker, and a cue of media. */
const CLAUSES: ReadonlySet<unknown> = new Set([
  ...(["switchCase", "speakerProperty"] satisfies (SwitchCase | SpeakerProperty)["kind"][]),
  ...CUE_WORDS,
]);

/**
 * The offset of each of those that the reading has, of each line on which the position of a cue goes on, and of each `else`
 * and `default`, the word before its block.
 */
export function* clausesIn({
  parser: { tokens },
  statements,
}: Pick<Reading, "parser" | "statements">): Iterable<number> {
  for (const node of syntaxNodes(statements)) {
    if (CLAUSES.has(node.kind)) {
      // EVIDENCE: invariant: a node of one of these kinds is one of these records.
      yield (node as SwitchCase | SpeakerProperty | MediaCue).span.start.offset;
    }
    if (typeof node.kind === "string" && CUE_WORDS.has(node.kind)) {
      // EVIDENCE: invariant: a node of one of these kinds is a cue.
      const { span, body } = node as MediaCue;
      const end = firstAtLeast(tokens, offsetOf, body.span.start.offset);
      for (let at = firstAtLeast(tokens, offsetOf, span.start.offset) + 1; at < end; at += 1)
        if (tokens[at - 1]!.kind === TokenKind.Newline) yield offsetOf(tokens[at]!);
    }
    // EVIDENCE: invariant: only these two statements have a field of these names.
    const { elseBlock, defaultBlock } = node as Partial<
      Pick<IfStatement, "elseBlock"> & Pick<SwitchStatement, "defaultBlock">
    >;
    const block = elseBlock ?? defaultBlock ?? null;
    if (block === null) continue;
    let word = firstAtLeast(tokens, offsetOf, block.span.start.offset) - 1;
    while (tokens[word]!.kind === TokenKind.Newline) word -= 1;
    yield offsetOf(tokens[word]!);
  }
}
