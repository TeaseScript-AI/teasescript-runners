import { isLastingId } from "../lasting-id.js";
import { matchAt } from "../lexer-damaged-id.js";
import { TokenKind, type WrittenLastingId } from "../token.js";
import type { Parser } from "./statement-parser.js";
import { typeName } from "./types.js";

// A lasting ID with a sign in it that code can have there too, as in `let score~k3:9m = 0`. The source does not say where
// such an ID ended: `let day~k:date = …` is `~k3x9m` made short before a type, or `~kdate` with a `:` in it. So the parser
// reads it as written first. Only where that fails is the declaration read once more with the sign as one of the ID.

/** By the offset of the `~` of a damaged lasting ID, the offset where the lexer ends the ID. */
export type IdEnds = ReadonlyMap<number, number>;

/** How a declaration goes on behind its name, by the word before the name. */
const GOING_ON: ReadonlyMap<string, readonly TokenKind[]> = new Map<string, readonly TokenKind[]>([
  ["let", [TokenKind.Equal, TokenKind.Colon]],
  ["const", [TokenKind.Equal, TokenKind.Colon]],
  ["global", [TokenKind.Equal, TokenKind.Colon]],
  ["function", [TokenKind.LeftParenthesis, TokenKind.Colon, TokenKind.LeftBrace]],
  ["speaker", [TokenKind.LeftBrace]],
]);

/** The signs around one that code can have; a blank at the end of them is layout. */
const SPLIT_ID = /~(\w*)(?:([:=({])(\w*)|([ \t])(\w+))/uy;

/** A declared name with a `~` behind it that begins no lasting ID. */
interface DoubtfulName {
  /** The offset of the `~`. */
  readonly at: number;
  /** The index of the name's token. */
  readonly name: number;
  /** Where the first error of its statement stands: `Infinity` without one, -1 where the parser did not come to it. */
  readonly fault: number;
}

/**
 * The offset of each `~` in `source` that begins no lasting ID: of those of `written` with other signs, and of each `~` at
 * which the lexer reported one of `errors`.
 */
export function doubtfulIds(
  source: string,
  written: readonly WrittenLastingId[],
  errors: ReadonlySet<number>,
): ReadonlySet<number> {
  const doubtful = new Set<number>();
  for (const { id, span } of written) if (!isLastingId(id)) doubtful.add(span.start.offset);
  for (const offset of errors) if (source[offset] === "~") doubtful.add(offset);
  return doubtful;
}

function doubtfulNames({ tokens, shared }: Parser): readonly DoubtfulName[] {
  const { doubtful, faults } = shared.doubtfulIds!;
  const names: DoubtfulName[] = [];
  for (let name = 1; name < tokens.length; name += 1) {
    const { lastingId, span } = tokens[name]!;
    const at = lastingId?.span.start.offset ?? span.end.offset;
    if (!doubtful.has(at)) continue;
    const start = tokens[name - 2]?.lexeme === "global" ? name - 2 : name - 1;
    names.push({ at, name, fault: faults.get(start) ?? -1 });
  }
  return names;
}

/**
 * `source` read with the end of each damaged ID that stopped `first`, its reading as it is written: `first` itself where
 * none did, otherwise what `read` gives with those ends.
 */
export function readDamagedIds<Reading extends { readonly parser: Parser }>(
  source: string,
  first: Reading,
  read: (ends: IdEnds) => Reading,
): Reading {
  const { ends, unsure } = damagedIds(source, first.parser);
  if (ends.size === 0) return first;
  const second = read(ends);
  // A declaration that went on past the ID as written is read otherwise only where that leaves no error in it.
  const refused = doubtfulNames(second.parser).filter(
    ({ at, fault }) => unsure.has(at) && fault !== Infinity,
  );
  if (refused.length === 0) return second;
  for (const { at } of refused) ends.delete(at);
  return ends.size === 0 ? first : read(ends);
}

/** The ends of the damaged IDs in what `parser` read, and those of them whose declaration it read past the ID. */
function damagedIds(source: string, parser: Parser) {
  const { tokens } = parser;
  const ends = new Map<number, number>();
  const unsure = new Set<number>();
  for (const { at, name, fault } of doubtfulNames(parser)) {
    const declares = tokens[name - 1]!.lexeme;
    const goingOn = GOING_ON.get(declares);
    const match = matchAt(SPLIT_ID, source, at);
    if (goingOn === undefined || match === null) continue;
    const [text, before = "", sign = " ", behind = "", , word = ""] = match;
    const after = behind + word;
    // (the sign stands between the five, or over one of them)
    if (!isLastingId(before + after) && !isLastingId(`${before}${after}0`)) continue;
    const end = at + text.length;
    let next = name + 1;
    while (tokens[next]!.span.start.offset < end) next += 1;
    if (declares === "function") while (tokens[next]!.kind === TokenKind.Newline) next += 1;
    const { kind } = tokens[next]!;
    const last = tokens[next - 1]!;
    // (the ID ends inside a `==`)
    const equals =
      kind === TokenKind.Equal ||
      (last.kind === TokenKind.EqualEqual && last.span.end.offset === end + 1);
    if (!goingOn.includes(kind) && !(equals && goingOn.includes(TokenKind.Equal))) continue;
    // A parameter list or a block that closes is one.
    if (
      declares === "function" &&
      (sign === "(" || sign === "{") &&
      parser.closerOf(name + 1) !== undefined
    )
      continue;
    const typed =
      sign === ":" &&
      after !== "" &&
      typeName(tokens[name + 2]!) !== undefined &&
      (declares === "function" ? kind === TokenKind.LeftBrace : equals);
    if (typed) {
      // The code behind a `~` alone is kept, and the `~` is all that is left of the ID.
      if (before === "") ends.set(at, at + 1);
      continue;
    }
    ends.set(at, end);
    if (fault > tokens[next]!.span.start.offset) unsure.add(at);
  }
  return { ends, unsure };
}
