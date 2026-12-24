// How a script that does not compile is read where a text lacks its closing quote, has a quote too many, or stands
// between the quotes of another program. The lexer first ends every such text at its line; from the tokens this gives,
// and those of the strict reading, `planTextEdits` works out where to read on in another way.

import { codePointWidth } from "./code-points.js";
import { DiagnosticSeverity, type Diagnostic } from "./diagnostics.js";
import { isCommand } from "./language-facts.js";
import {
  isAssignmentOperator,
  isBinaryOperatorKind,
  isWord,
  mayLeadValue,
  PRESENTATION_MODES,
  SKIP_WORDS,
} from "./parser/tokens.js";
import type { SourcePosition } from "./source.js";
import { TokenKind, type Token } from "./token.js";

/**
 * By each single or curly quote that other languages and word processors put before a text, the quotes that close it. A
 * straight double quote closes a curly double one too, but only where a text may end (`Lexer.#closesCopiedText`).
 */
export const COPIED_QUOTES: ReadonlyMap<string, string> = new Map([
  ["'", "'"],
  ["‘", "’"],
  ["’", "’"],
  ["‚", "‘’"],
  ["“", "”"],
  ["”", "”"],
  ["„", "“”"],
]);

/** The copied quotes that stand only before a text; the others are apostrophes or closers too. */
export const OPENING_QUOTES: ReadonlySet<string> = new Set(["‘", "‚", "“", "„"]);

/** How to read the texts of a script that does not compile, by offset; every other text ends at its line. */
export interface TextEdits {
  /** The quotes that open no text, with what to say of each. */
  readonly strays: ReadonlyMap<number, StrayQuote>;
  /** The opening quotes of the texts that go on below their line. */
  readonly joined: ReadonlySet<number>;
  /** The quotes that close a text in an interpolation too late, as the second one in `${n.replace("a, "b")}`. */
  readonly splits: ReadonlyMap<number, TextSplit>;
  /** The nested texts of the lines that the first reading got right (`FailedReading.nested`). */
  readonly nested: ReadonlySet<number>;
}

export interface StrayQuote {
  readonly offset: number;
  readonly message: string;
}

export interface TextSplit {
  /** Where the text ends instead. */
  readonly end: number;
  readonly interpolationStart: SourcePosition;
}

/** The edits with which every text ends at its line. */
export function noTextEdits({ nested }: FailedReading): TextEdits {
  return { strays: new Map(), joined: new Set(), splits: new Map(), nested };
}

/** The strict reading of a script that does not compile, which the reading with ended texts is compared with. */
export interface FailedReading {
  readonly tokens: readonly Token[];
  /** The offsets of the `/` that it read as a division, without those where an open text may have hidden a regex. */
  readonly divisions: ReadonlySet<number>;
  /** The offsets where a text in an interpolation begins, on the lines without an error. */
  readonly nested: ReadonlySet<number>;
  /** The lines where an error starts. */
  readonly lines: ReadonlySet<number>;
  readonly startsStatement: (token: Token) => boolean;
}

const OPEN_TEXT_CODES: ReadonlySet<string> = new Set(["TSL003", "TSL005", "TSL008"]);

/** The strict reading that gave `tokens` and `diagnostics`. */
export function failedReading(
  tokens: readonly Token[],
  diagnostics: readonly Diagnostic[],
  startsStatement: (token: Token) => boolean,
): FailedReading {
  const lines = new Set(
    diagnostics
      .filter(({ severity }) => severity === DiagnosticSeverity.Error)
      .map(({ span }) => span.start.line),
  );
  const divisions = new Set<number>();
  const nested = new Set<number>();
  let openTexts = 0;
  let divisionsHere: number[] = [];
  for (const [index, { kind, lexeme, span }] of tokens.entries()) {
    const { line, offset } = span.start;
    if (tokens[index - 1]?.span.start.line !== line) divisionsHere = [];
    if (kind === TokenKind.StringStart) {
      if (openTexts > 0 && !lines.has(line)) nested.add(offset);
      openTexts += 1;
    } else if (kind === TokenKind.StringEnd) openTexts -= 1;
    else if (kind === TokenKind.Slash) {
      divisions.add(offset);
      divisionsHere.push(offset);
    } else if (kind === TokenKind.StringText && /^[^\n/]*\/[^\n]*\n/u.test(lexeme))
      // Up to the `/` in a text that goes on below, this may be a regex with a quote in it.
      for (const division of divisionsHere) divisions.delete(division);
  }
  return { tokens, divisions, nested, lines, startsStatement };
}

/**
 * Whether the errors of the strict reading may come from a quote: one says that a text or interpolation is open or that a
 * quote is copied, or stands on the line of a text right behind another text or a word.
 */
export function mayMissQuote(
  source: string,
  tokens: readonly Token[],
  diagnostics: readonly Diagnostic[],
): boolean {
  const errors = diagnostics.filter(({ severity }) => severity === DiagnosticSeverity.Error);
  if (
    errors.some(
      ({ code, span }) =>
        OPEN_TEXT_CODES.has(code) ||
        (code === "TSL001" && COPIED_QUOTES.has(source[span.start.offset] ?? "")),
    )
  )
    return true;
  const lines = new Set(errors.map(({ span }) => span.start.line));
  return tokens.some((token, index) => {
    const previous = tokens[index - 1];
    return (
      token.kind === TokenKind.StringStart &&
      previous !== undefined &&
      lines.has(token.span.start.line) &&
      (previous.kind === TokenKind.StringEnd || (isWord(previous) && touches(previous, token)))
    );
  });
}

/** The edits for the texts of `source` that `cut` ended at their line, or `null` where all are to end there. */
export function planTextEdits(
  source: string,
  cut: readonly Token[],
  strict: FailedReading,
): TextEdits | null {
  const reading = new CutReading(source, cut);
  const strays = new Map<number, StrayQuote>();
  const splits = new Map<number, TextSplit>();
  for (const [line, range] of reading.lines) {
    const open = reading.cutTexts.get(line);
    if (open === undefined && !strict.lines.has(line)) continue;
    const split = reading.findSplit(range);
    if (split !== null) {
      splits.set(split.quote, split.edit);
      continue;
    }
    const stray = reading.findStray(range, open);
    if (stray !== null) strays.set(stray.offset, stray);
  }

  const joined = new Set<number>();
  const { texts, openValueLines } = outermostTexts(strict.tokens);
  let joinedTo = -1;
  for (const [start, end] of texts) {
    const from = start.span.start;
    const to = end.span.start;
    if (start.lexeme !== '"' || from.line === to.line || strays.has(from.offset)) continue;
    // Behind a text that goes on to this line the reading with ended texts has its quotes in other roles.
    if (from.line !== joinedTo && !reading.cutsTextAt(from.offset)) continue;
    const valueGoesOn = openValueLines.has(from.line);
    if (!reading.goesOn(from.line, to, valueGoesOn, strict.startsStatement)) continue;
    joined.add(from.offset);
    joinedTo = to.line;
  }
  return strays.size + splits.size + joined.size === 0
    ? null
    : { strays, joined, splits, nested: strict.nested };
}

/** The first token of a line, and the first one after its last. */
interface TokenRange {
  readonly from: number;
  readonly to: number;
}

/** The tokens of a source whose texts were all ended at their line, asked what each quote does there. */
class CutReading {
  public readonly lines = new Map<number, TokenRange>();
  /** By line, the index of the last text in `"` that was ended there without its closing quote. */
  public readonly cutTexts = new Map<number, number>();
  /** By the index of a text's first token, the index of its last. */
  readonly #partners = new Map<number, number>();
  /** By the index of a text's last token, the index of the `${` that the text stands in. */
  readonly #owners = new Map<number, number>();
  /** By the index of each `}` that ends an interpolation, the index of its `${`. */
  readonly #interpolationStarts = new Map<number, number>();
  /** By offset, the index of each `"` that opens or closes a text. */
  readonly #quotes = new Map<number, number>();

  public constructor(
    private readonly source: string,
    private readonly tokens: readonly Token[],
  ) {
    forEachPair(tokens, (start, end, owner) => {
      if (tokens[start]!.kind !== TokenKind.StringStart) {
        this.#interpolationStarts.set(end, start);
        return;
      }
      this.#partners.set(start, end);
      if (owner !== null) this.#owners.set(end, owner);
    });
    let from = 0;
    tokens.forEach((token, index) => {
      const { line, offset } = token.span.start;
      if (line !== tokens[from]!.span.start.line) from = index;
      this.lines.set(line, { from, to: index + 1 });
      if (token.lexeme !== '"') return;
      this.#quotes.set(offset, index);
      if (this.#isCut(index)) this.cutTexts.set(line, index);
    });
  }

  public cutsTextAt(offset: number): boolean {
    const index = this.#quotes.get(offset);
    return index !== undefined && this.#isCut(index);
  }

  /**
   * A text in an interpolation that took the start of the next one, as in `"a, "b"`: it ends in a comma, and nothing that
   * may follow a text stands behind its closing quote.
   */
  public findSplit({ from, to }: TokenRange): { quote: number; edit: TextSplit } | null {
    for (let index = from; index < to; index += 1) {
      const token = this.tokens[index]!;
      const owner = this.#owners.get(index);
      const text = this.tokens[index - 1];
      if (token.lexeme !== '"' || owner === undefined || text?.kind !== TokenKind.StringText)
        continue;
      const comma = /,\s*$/u.exec(text.lexeme);
      if (comma === null || !this.#beginsNextText(index)) continue;
      return {
        quote: token.span.start.offset,
        edit: {
          end: text.span.start.offset + comma.index,
          interpolationStart: this.tokens[owner]!.span.start,
        },
      };
    }
    return null;
  }

  /** Whether the quote at `index`, which closes a text, rather begins the next one. */
  #beginsNextText(index: number): boolean {
    const { offset } = this.tokens[index]!.span.end;
    NEXT_QUOTE.lastIndex = offset;
    // The next text is empty or blank, where only the end of a text can stand before what follows its second quote.
    if (NEXT_QUOTE.test(this.source)) return standsBehindText(this.source, NEXT_QUOTE.lastIndex);
    if (/[\s:?.]/u.test(this.source[offset] ?? " ") || standsBehindText(this.source, offset))
      return false;
    const word = this.tokens[index + 1]!;
    if (!mayFollowValue(word)) return true;
    const quote = this.tokens[index + 2];
    return (
      quote?.lexeme === '"' &&
      touches(word, quote) &&
      standsBehindText(this.source, quote.span.end.offset)
    );
  }

  /**
   * The quote on a line that opens no text, with what to say of it. `open` is the text that was ended on the line; without
   * one, the number of quotes is even, as with one more in a comment, and only a word between two quotes tells.
   */
  public findStray({ from, to }: TokenRange, open: number | undefined): StrayQuote | null {
    for (let index = from; index < to; index += 1) {
      const token = this.tokens[index]!;
      if (token.kind !== TokenKind.StringStart || token.lexeme !== '"') continue;
      const { offset } = token.span.start;
      const end = this.#partners.get(index);
      const previous = this.tokens[index - 1];
      if (previous?.kind === TokenKind.StringEnd && previous.lexeme.startsWith('"')) {
        const doubled = touches(previous, token);
        if (
          open === undefined
            ? doubled && end !== undefined && this.#wordBehind(end)
            : doubled || (index === open && this.#isBlank(index))
        )
          return {
            offset,
            message:
              previous.lexeme !== '"'
                ? BEHIND_BLOCK_TEXT
                : unclearQuote(this.#signsIn(from, index)),
          };
      }
      const empty = end === index + 1 && this.tokens[end]!.lexeme === '"';
      // Outside a text a `${` has no meaning, so one right behind an empty text belongs to the text that was meant.
      const beforeValue = empty && this.source.startsWith("${", offset + 2);
      if (
        empty &&
        (open === undefined
          ? beforeValue || this.#wordBetweenQuotes(end)
          : index < open && (beforeValue || !mayFollowValue(this.tokens[end + 1]!)))
      )
        return { offset, message: unclearQuote(this.#signsIn(from, index)) };
    }
    if (open === undefined || !this.#touchesBefore(open) || this.#mayOpen(open)) return null;
    return {
      offset: this.tokens[open]!.span.start.offset,
      message: noPartner(this.#signsIn(from, open)),
    };
  }

  /** The signs in the texts of the tokens `from` up to `to` that may have been written for a closing quote. */
  #signsIn(from: number, to: number): readonly string[] {
    const texts = this.tokens.slice(from, to).filter(({ kind }) => kind === TokenKind.StringText);
    return signsForQuote(texts);
  }

  /**
   * Whether the text cut at `line` was meant to go on to the quote at `to`: no line on the way begins a statement or
   * assigns, and no text can begin at that quote, or the line breaks inside a value whose `}` stands further down.
   */
  public goesOn(
    line: number,
    to: SourcePosition,
    valueGoesOn: boolean,
    startsStatement: (token: Token) => boolean,
  ): boolean {
    for (let below = line + 1; below <= to.line; below += 1) {
      const range = this.lines.get(below);
      if (range === undefined) continue;
      if (startsStatement(this.tokens[range.from]!)) return false;
      for (let index = range.from; below < to.line && index < range.to; index += 1)
        if (isAssignmentOperator(this.tokens[index]!)) return false;
    }
    const quote = this.#quotes.get(to.offset);
    if (quote === undefined) return valueGoesOn;
    if (this.tokens[quote]!.kind === TokenKind.StringEnd) return true;
    if (this.lines.get(to.line)!.from === quote) return this.#isCut(quote) && this.#isBlank(quote);
    return !this.#mayOpen(quote) && (this.#touchesBefore(quote) || this.cutTexts.has(to.line));
  }

  #isCut(index: number): boolean {
    const end = this.#partners.get(index);
    return (
      this.tokens[index]!.kind === TokenKind.StringStart &&
      end !== undefined &&
      this.tokens[end]!.lexeme === ""
    );
  }

  #isBlank(start: number): boolean {
    return this.tokens
      .slice(start + 1, this.#partners.get(start))
      .every(({ lexeme }) => /^\s*$/u.test(lexeme));
  }

  /** Whether no space stands before the quote at `index`. */
  #touchesBefore(index: number): boolean {
    const { offset } = this.tokens[index]!.span.start;
    return offset > 0 && !/\s/u.test(this.source[offset - 1]!);
  }

  #wordBehind(index: number): boolean {
    const next = this.tokens[index + 1];
    return next !== undefined && isWord(next) && touches(this.tokens[index]!, next);
  }

  /** Whether a word that no value has behind it touches the quote at `index` and the next one: its text lies outside. */
  #wordBetweenQuotes(index: number): boolean {
    const word = this.tokens[index + 1];
    const quote = this.tokens[index + 2];
    return (
      this.#wordBehind(index) &&
      !mayFollowValue(word!) &&
      quote?.lexeme === '"' &&
      touches(word!, quote)
    );
  }

  /** Whether the token before the quote at `index` lets a text begin there. */
  #mayOpen(index: number): boolean {
    // `!` and `?` are signs of the text in `Stop!"`, unless a value may stand there already.
    const sign = this.tokens[index - 1]?.kind;
    const leader = sign === TokenKind.Bang || sign === TokenKind.Question ? index - 2 : index - 1;
    const previous = this.tokens[leader];
    if (previous === undefined) return true;
    const { kind } = previous;
    if (mayLeadValue(kind) || isAssignmentOperator(previous) || kind === TokenKind.Newline)
      // A word such as `and` may be the last one of the text.
      return !isWord(previous) || !this.#isBlank(index);
    // A command waits for a text where it starts, as in `say"`, and is a word of the text behind one, as in `the end"`.
    return awaitsText(this.tokens, leader, this.#interpolationStarts);
  }
}

/**
 * Calls `visit` with the first and last token of each text and each interpolation that ends, and the first token of the
 * one it stands in or `null`.
 */
function forEachPair(
  tokens: readonly Token[],
  visit: (start: number, end: number, owner: number | null) => void,
): void {
  const open: number[] = [];
  tokens.forEach(({ kind }, index) => {
    if (kind === TokenKind.StringStart || kind === TokenKind.InterpolationStart) open.push(index);
    else if (kind === TokenKind.InterpolationEnd) {
      const start = open.pop();
      if (start !== undefined) visit(start, index, open.at(-1) ?? null);
    } else if (kind === TokenKind.StringEnd) {
      let start = open.pop();
      // A text may end inside an interpolation without its `}`.
      while (start !== undefined && tokens[start]!.kind === TokenKind.InterpolationStart)
        start = open.pop();
      if (start !== undefined) visit(start, index, open.at(-1) ?? null);
    }
  });
}

/**
 * The first and last token of each text that ends and stands in no other, in source order, and the lines with a `${`
 * whose `}` stands on a later one.
 */
function outermostTexts(tokens: readonly Token[]): {
  readonly texts: readonly (readonly [Token, Token])[];
  readonly openValueLines: ReadonlySet<number>;
} {
  const texts: (readonly [Token, Token])[] = [];
  const openValueLines = new Set<number>();
  forEachPair(tokens, (startIndex, endIndex, owner) => {
    const start = tokens[startIndex]!;
    const end = tokens[endIndex]!;
    if (start.kind === TokenKind.StringStart) {
      if (owner === null) texts.push([start, end]);
    } else if (start.span.start.line !== end.span.start.line)
      openValueLines.add(start.span.start.line);
  });
  return { texts, openValueLines };
}

function touches(left: Token, right: Token): boolean {
  return left.span.end.offset === right.span.start.offset;
}

const WORD_CHARACTER = /[\p{L}\p{M}\p{N}]/u;

export function wordEndsAt(source: string, offset: number): boolean {
  const width = offset >= 2 && codePointWidth(source, offset - 2) === 2 ? 2 : 1;
  return offset > 0 && WORD_CHARACTER.test(source.slice(offset - width, offset));
}

export function wordStartsAt(source: string, offset: number): boolean {
  return (
    offset < source.length &&
    WORD_CHARACTER.test(source.slice(offset, offset + codePointWidth(source, offset)))
  );
}

/** A bracket open around a text, by its closer and its line. */
export interface OpenBracket {
  readonly closer: string;
  readonly line: number;
}

/** By each opening bracket, its closer. */
export const CLOSERS: Readonly<Record<string, string>> = { "(": ")", "[": "]", "{": "}" };

/** What stands around a text on `line`: the open brackets, and whether a comma behind the text goes on with a list. */
interface TextSurroundings {
  readonly brackets: readonly OpenBracket[];
  readonly line: number;
  readonly listed: boolean;
}

/**
 * Where the text from `offset` was likely meant to end, which lacks its closing quote and was ended at `lineEnd`: before
 * a comment, the `{` of a block, the closers of the brackets around it, and a comma behind those or in a list.
 */
export function writtenEnd(
  source: string,
  offset: number,
  lineEnd: number,
  { brackets, line, listed }: TextSurroundings,
): number {
  const text = beforeComment(source.slice(offset, lineEnd));
  const end = /(?<=[\s)\]])\{\s*$/u.exec(text)?.index ?? text.length;
  let start = end;
  while (start > 0 && /[\s)\]},]/u.test(text[start - 1]!)) start -= 1;
  // A bracket that the text itself opened is closed in it, as in "Stand up (now)".
  const own: Record<string, number> = { ")": 0, "]": 0, "}": 0 };
  for (const character of text.slice(0, start)) {
    const closer = CLOSERS[character];
    if (closer !== undefined) own[closer]! += 1;
    else if (own[character]) own[character] -= 1;
  }
  let open = brackets.length;
  for (let index = start; index < end; index += 1) {
    const character = text[index]!;
    if (/\s/u.test(character)) continue;
    const bracket = brackets[open - 1];
    if (own[character]) own[character] -= 1;
    else if (character === ",") {
      if (listed || open < brackets.length) continue;
    } else if (bracket?.closer === character && (character !== "}" || bracket.line === line)) {
      // A `}` closes only a `{` of its own line: the one of a block below which the text stands has its `}` further down.
      open -= 1;
      continue;
    }
    start = index + 1;
    open = brackets.length;
  }
  // Without any sign behind it the text keeps its spaces.
  const nothing = end === text.length && text.slice(start).trim() === "";
  return offset + (nothing ? text.length : start);
}

/**
 * The part of `text`, the rest of a line, before the comment behind it: a `//` behind a space or a closing sign, which one
 * in an address is not, or a `/*` that ends on the line. Whether another `/*` begins one, or stands in a file pattern such
 * as `images/*.jpg`, no sign tells for certain, and a wrong guess would hide the lines below.
 */
function beforeComment(text: string): string {
  const lastEnd = text.lastIndexOf("*/");
  for (const { 0: sign, index } of text.matchAll(/(?<=^|[\s)\]},{])\/\/|\/\*/gu))
    if (sign === "//" || index + 1 < lastEnd) return text.slice(0, index);
  return text;
}

/** The offset of the `}` that closes, before `end`, the interpolation that `offset` stands in, or `end`. */
export function interpolationCloser(source: string, offset: number, end: number): number {
  let depth = 0;
  for (let index = offset; index < end; index += 1) {
    if (source[index] === "{") depth += 1;
    else if (source[index] === "}" && depth-- === 0) return index;
  }
  return end;
}

/** The tokens behind which a word that names a command is taken for one; behind another it counts as prose. */
const COMMAND_LEADERS: ReadonlySet<TokenKind> = new Set([
  TokenKind.Newline,
  TokenKind.LeftBrace,
  TokenKind.RightBrace,
  TokenKind.LeftParenthesis,
  TokenKind.LeftBracket,
  TokenKind.InterpolationStart,
  TokenKind.Colon,
  TokenKind.Equal,
]);

/**
 * Whether a command waits for its text right behind the token at `index`: the command itself where one may start, or the
 * last of the speaker, the mode with its options, and the skip word behind it.
 */
export function awaitsText(
  tokens: readonly Token[],
  index: number,
  interpolationStarts: ReadonlyMap<number, number>,
): boolean {
  let at = SKIP_WORDS.has(tokens[index]?.lexeme ?? "") ? index - 1 : index;
  if (tokens[at]?.kind === TokenKind.RightParenthesis) {
    at = (openerOf(tokens, at, interpolationStarts) ?? 0) - 1;
    if (!PRESENTATION_MODES.has(tokens[at]?.lexeme ?? "")) return false;
  }
  if (PRESENTATION_MODES.has(tokens[at]?.lexeme ?? "")) at -= 1;
  if (tokens[at - 1]?.kind === TokenKind.KeywordAs) at -= 2;
  return startsCommand(tokens, at);
}

/**
 * The index of the `(` that the `)` at `index` closes, found back to the interpolation it stands in, or `null`. Only a
 * quote behind a `)`, or behind a skip word after one, asks. The search jumps over each complete interpolation of a
 * string inside the group, by `interpolationStarts`, so nested asks are not searched again.
 */
export function openerOf(
  tokens: readonly Token[],
  index: number,
  interpolationStarts: ReadonlyMap<number, number>,
): number | null {
  let depth = 0;
  for (let at = index; at >= 0; at -= 1) {
    const kind = tokens[at]!.kind;
    if (kind === TokenKind.RightParenthesis) depth += 1;
    else if (kind === TokenKind.LeftParenthesis) {
      depth -= 1;
      if (depth === 0) return at;
    } else if (kind === TokenKind.InterpolationEnd) at = interpolationStarts.get(at) ?? at;
    else if (kind === TokenKind.InterpolationStart) return null;
  }
  return null;
}

/** Whether the token at `index` is a command where one may start. */
function startsCommand(tokens: readonly Token[], index: number): boolean {
  const token = tokens[index];
  return (
    token !== undefined &&
    (token.kind === TokenKind.KeywordSay ||
      token.kind === TokenKind.KeywordWait ||
      (token.kind === TokenKind.Identifier && isCommand(token.lexeme))) &&
    COMMAND_LEADERS.has(tokens[index - 1]?.kind ?? TokenKind.Newline)
  );
}

/** The tokens besides binary operators that may stand behind a value. */
const VALUE_FOLLOWERS: ReadonlySet<TokenKind> = new Set([
  TokenKind.KeywordAs,
  TokenKind.KeywordIn,
  TokenKind.Question,
  TokenKind.Newline,
  TokenKind.EndOfFile,
  TokenKind.RightParenthesis,
  TokenKind.RightBracket,
  TokenKind.RightBrace,
  TokenKind.InterpolationEnd,
  TokenKind.LeftBrace,
  TokenKind.Comma,
  TokenKind.Colon,
  TokenKind.Dot,
]);

function mayFollowValue({ kind }: Token): boolean {
  return isBinaryOperatorKind(kind) || VALUE_FOLLOWERS.has(kind);
}

/** Whether what stands from `offset` on its line is a sign that follows a text; a text may still begin with one. */
export function standsBehindText(source: string, offset: number): boolean {
  BEHIND_TEXT.lastIndex = offset;
  return BEHIND_TEXT.test(source);
}

const BEHIND_TEXT = /[ \t]*(?:\r?\n|$|[-+*/%<>=,)\]}{|&]|!=|\.\.|as\s+")/uy;

const NEXT_QUOTE = /[ \t]*"/uy;

/** What to say where no sign tells which quote of the line is wrong, behind texts that hold `signs`. */
function unclearQuote(signs: readonly string[]): string {
  const unclosing = signs.length === 0 ? "" : ` ${unclosingSign(signs, "a text")}`;
  return `Check the quotes on this line.${unclosing} A text begins and ends with one '"' or with '"""', and '\\"' shows a '"' inside a text.`;
}

const BEHIND_BLOCK_TEXT = `The first '"""' here closes the text, so this '"' is left over. Write '\\"' for a '"' at the end of the text.`;

/** What to say of a quote that no text begins with, behind texts that hold `signs`. */
function noPartner(signs: readonly string[]): string {
  const write = signs.length === 0 ? "Write" : `${unclosingSign(signs, "a text")} If not, write`;
  return `This '"' has no partner on its line. ${write} the '"' that is missing earlier on the line, where a text begins or ends, or leave this one out. A '"' inside a text is written '\\"'.`;
}

const ESCAPE_OR_QUOTE = /\\[^]|[”“„’'`]/gu;

/**
 * The signs in `texts`, each once, that somebody may have written for a closing quote: a `\"`, a `”`, and another quote
 * behind which no word goes on, as one does in `don't`.
 */
export function signsForQuote(texts: readonly Token[]): readonly string[] {
  const signs = new Set<string>();
  for (const { lexeme } of texts)
    for (const { 0: sign, index } of lexeme.matchAll(ESCAPE_OR_QUOTE))
      if (sign === '\\"' || sign === "”" || (sign.length === 1 && !wordStartsAt(lexeme, index + 1)))
        signs.add(sign);
  return [...signs];
}

/**
 * What `signs` do not do, and what to write where one was meant to close `subject`. How many signs were meant to, as both
 * in `Kneel''` and the last in `“go””`, only the creator knows.
 */
export function unclosingSign(signs: readonly string[], subject: string): string {
  const named = signs.map((sign) => `'${sign}'`).join(" or ");
  const backslash = signs.includes('\\"') ? ", each backslash as '\\\\'" : "";
  return `A ${named} does not close a text. If one was meant to close ${subject}, write one '"' in place of all that was to close it, and keep what the text shows${backslash}.`;
}
