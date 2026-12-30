import type { OwnedDiagnosticCode } from "./diagnostic-codes.js";
import { createDiagnostic, DiagnosticSeverity, type Diagnostic } from "./diagnostics.js";
import type { LexResult } from "./lexer.js";
import { compareReleases, isRelease } from "./release.js";
import { createSourceSpan, type SourceSpan } from "./source.js";
import {
  addTag,
  CONFLICTING_TAG_CODE,
  conflictingTagMessage,
  normalizeTagName,
  type Tag,
} from "./tags.js";
import { TokenKind, type Token } from "./token.js";

/** The metadata of a file, written between `---` lines at its start (ADR 0023). It never executes. */
export interface ScriptHeader {
  readonly title: string | null;
  readonly author: string | null;
  readonly description: string | null;
  /** The Tease's release, which belongs in `main.tease` alone (the name pass's `TSH018`). */
  readonly version: HeaderVersion | null;
  /** The tags for selection, each name once, in written order. */
  readonly tags: readonly Tag[];
  /** Search words for the website catalog; they never affect selection. */
  readonly keywords: readonly string[];
  /** From the opening to the closing `---`. */
  readonly span: SourceSpan;
}

/** A `version:` line's value: a release above 0 (`isRelease`), as it is written. */
export interface HeaderVersion {
  readonly text: string;
  readonly span: SourceSpan;
}

export interface HeaderReadResult {
  readonly header: ScriptHeader | null;
  /**
   * The first hyphen of a file whose first line has two, or four or more, hyphens together as its only tokens, above a
   * header field; a sign that the lexer refused is no token. Nothing is read as a header there: the place only words the
   * parser's own error (`HEADER_LINE_MESSAGE`).
   */
  readonly wrongOpening: Token | null;
  /** The tokens after the header. */
  readonly programTokens: readonly Token[];
  /** The lexer's diagnostics, then the header's. */
  readonly diagnostics: readonly Diagnostic[];
}

const headerDiagnosticCode = {
  unclosedHeader: "TSH001",
  misplacedHeader: "TSH002",
  expectedField: "TSH003",
  unknownField: "TSH004",
  repeatedField: "TSH005",
  expectedText: "TSH006",
  interpolation: "TSH007",
  expectedTag: "TSH008",
  invalidTagName: "TSH009",
  invalidTagValue: "TSH010",
  repeatedTag: "TSH011",
  conflictingTagValue: CONFLICTING_TAG_CODE,
  emptyKeyword: "TSH013",
  repeatedKeyword: "TSH014",
  expectedLineEnd: "TSH015",
  expectedValue: "TSH016",
  invalidVersion: "TSH017",
} as const satisfies Record<string, OwnedDiagnosticCode<"parser">>;

const TEXT_FIELDS = ["title", "author", "description"] as const;
type TextField = (typeof TEXT_FIELDS)[number];
const FIELDS: readonly string[] = [...TEXT_FIELDS, "version", "tags", "keywords"];

/** What the parser says at `HeaderReadResult.wrongOpening`. */
export const HEADER_LINE_MESSAGE =
  "A header opens and closes with a line of exactly three hyphens, with nothing beside them. Write this line as ---, and write --- again on the line below the header's last field.";

const TAG_NAME_RULE = "use lowercase letters a–z, digits, and hyphens";

/**
 * Reads the optional header at the start of a file's tokens: a `---` line, one `field: value` line per field with
 * TeaseScript literals, and a closing `---` line. Only blank lines and comments may precede it.
 */
export function readScriptHeader(lexed: LexResult): HeaderReadResult {
  return new HeaderReader(lexed.tokens).read(lexed.diagnostics);
}

/**
 * A `---` block where a statement starts, after the header's place: its diagnostic, and the token index after its
 * closing `---` line, or after the opening line when none follows. `null` when no `---` line starts at `index`.
 */
export function readMisplacedHeader(
  tokens: readonly Token[],
  index: number,
): { readonly next: number; readonly diagnostic: Diagnostic } | null {
  if (!isDelimiterLine(tokens, index)) return null;
  let closing = index + 3;
  while (closing < tokens.length && !isDelimiterLine(tokens, closing)) closing += 1;
  return {
    next: closing < tokens.length ? closing + 3 : index + 3,
    diagnostic: createDiagnostic(
      DiagnosticSeverity.Error,
      headerDiagnosticCode.misplacedHeader,
      "A header between --- lines must come first in the file, before any code.",
      spanOf(tokens[index]!, tokens[index + 2]!),
    ),
  };
}

class HeaderReader {
  readonly #diagnostics: Diagnostic[] = [];
  /** The source ranges of unquoted tag names, such as `1easy`, and versions, which the lexer may have read as numbers. */
  readonly #unquoted: { readonly start: number; readonly end: number }[] = [];
  #version: HeaderVersion | null = null;
  #index = 0;

  public constructor(private readonly tokens: readonly Token[]) {}

  public read(lexerDiagnostics: readonly Diagnostic[]): HeaderReadResult {
    this.#skipNewlines();
    const wrongOpening = this.#isWrongOpening() ? this.#peek() : null;
    const header = this.#isDelimiterLine(this.#index) ? this.#readHeader() : null;
    const programTokens =
      header === null ? this.tokens : Object.freeze(this.tokens.slice(this.#index));
    // A digit-first name such as `1easy` or `2e-test` starts like a malformed exponent; as a tag name it is valid, and
    // in a version it is this reader's error.
    const lexer = lexerDiagnostics.filter(
      ({ span }) => !withinRange(this.#unquoted, span.start.offset, span.end.offset),
    );
    return Object.freeze({
      header,
      wrongOpening,
      programTokens,
      diagnostics: Object.freeze([...lexer, ...this.#diagnostics]),
    });
  }

  #readHeader(): ScriptHeader {
    const opening = spanOf(this.tokens[this.#index]!, this.tokens[this.#index + 2]!);
    this.#index += 3;
    const fields = new Map<string, string | null>();
    const tags = new Map<string, Tag>();
    const keywords = new Set<string>();
    let end = opening.end;
    for (;;) {
      this.#skipNewlines();
      const token = this.#peek();
      if (token.kind === TokenKind.EndOfFile) {
        this.#report(
          headerDiagnosticCode.unclosedHeader,
          "The header has no closing --- line.",
          opening,
        );
        end = token.span.end;
        break;
      }
      if (this.#isDelimiterLine(this.#index)) {
        end = this.tokens[this.#index + 2]!.span.end;
        this.#index += 3;
        break;
      }
      this.#readField(fields, tags, keywords);
    }
    const text = (field: TextField) => fields.get(field) ?? null;
    return Object.freeze({
      title: text("title"),
      author: text("author"),
      description: text("description"),
      version: this.#version,
      tags: Object.freeze([...tags.values()].map((tag) => Object.freeze({ ...tag }))),
      keywords: Object.freeze([...keywords]),
      span: createSourceSpan(opening.start, end),
    });
  }

  #readField(
    fields: Map<string, string | null>,
    tags: Map<string, Tag>,
    keywords: Set<string>,
  ): void {
    const nameToken = this.#peek();
    if (nameToken.kind !== TokenKind.Identifier || this.#peek(1).kind !== TokenKind.Colon) {
      this.#report(
        headerDiagnosticCode.expectedField,
        'Expected a header field such as title: "Strict punishment", or a closing --- line.',
        nameToken.span,
      );
      this.#skipLine();
      return;
    }
    const name = nameToken.lexeme;
    if (!FIELDS.includes(name)) {
      this.#report(
        headerDiagnosticCode.unknownField,
        `Unknown header field '${name}'. A header has ${FIELDS.slice(0, -1).join(", ")}, and ${FIELDS.at(-1)!}.`,
        nameToken.span,
      );
      this.#skipLine();
      return;
    }
    if (fields.has(name)) {
      this.#report(
        headerDiagnosticCode.repeatedField,
        `The header field '${name}' appears more than once.`,
        nameToken.span,
      );
      this.#skipLine();
      return;
    }
    fields.set(name, null);
    this.#index += 2;
    // As after any `:`, the value may start on the next line (V30 §1).
    this.#skipNewlines();

    let complete: boolean;
    if (name === "tags") {
      complete = this.#readList(() => this.#readTag(tags));
    } else if (name === "keywords") {
      complete = this.#readList(() => this.#readKeyword(keywords));
    } else if (name === "version") {
      complete = this.#readVersion();
    } else {
      const text = this.#readText(
        `The header field '${name}' takes text in quotes, such as ${name}: "…".`,
      );
      if (text !== null) fields.set(name, text.text);
      complete = text !== null;
    }
    if (!complete) {
      this.#skipLine();
      return;
    }
    if (!this.#atLineEnd()) {
      this.#report(
        headerDiagnosticCode.expectedLineEnd,
        `Expected the end of the line after the header field '${name}'.`,
        this.#peek().span,
      );
      this.#skipLine();
    }
  }

  /** The rest of the line, which is one release: `2.0.0`, which the lexer splits into numbers. */
  #readVersion(): boolean {
    if (!this.#atValue()) return this.#missingValue();
    const quoted = this.#peek().kind === TokenKind.StringStart;
    const value = quoted ? this.#readText("") : this.#restOfLine();
    if (value === null) return false;
    const { text, span } = value;
    if (!isRelease(text) || compareReleases(text, "0") === 0 || quoted)
      return this.#fail(headerDiagnosticCode.invalidVersion, versionFault(text), span);
    this.#version = Object.freeze({ text, span });
    return true;
  }

  #restOfLine(): { readonly text: string; readonly span: SourceSpan } {
    const start = this.#index;
    while (!this.#atLineEnd()) this.#index += 1;
    const written = asWritten(this.tokens.slice(start, this.#index));
    this.#unquoted.push({ start: written.span.start.offset, end: written.span.end.offset });
    return written;
  }

  /** Reads comma-separated entries; a line break may follow a comma (V30 §1). */
  #readList(readEntry: () => boolean): boolean {
    for (;;) {
      if (!this.#atValue()) return this.#missingValue();
      if (!readEntry()) return false;
      if (this.#peek().kind !== TokenKind.Comma) return true;
      this.#index += 1;
      this.#skipNewlines();
    }
  }

  /** A plain tag in quotes, `"chastity"`, or a tag with a number, `punishment: 4`. */
  #readTag(tags: Map<string, Tag>): boolean {
    const first = this.#peek();
    if (first.kind === TokenKind.StringStart) {
      const text = this.#readText("");
      if (text === null) return false;
      if (this.#peek().kind === TokenKind.Colon) {
        return this.#fail(
          headerDiagnosticCode.invalidTagName,
          "Write the name of a tag with a number without quotes, such as punishment: 4.",
          text.span,
        );
      }
      if (text.text.includes(":")) {
        return this.#fail(
          headerDiagnosticCode.invalidTagName,
          `Write a tag with a number without quotes, such as ${text.text.trim()}.`,
          text.span,
        );
      }
      const name = normalizeTagName(text.text);
      if (name === null) {
        return this.#fail(
          headerDiagnosticCode.invalidTagName,
          `'${text.text}' is not a tag name: ${TAG_NAME_RULE}.`,
          text.span,
        );
      }
      return this.#addTag(tags, { name, value: null }, text.span);
    }

    // An unquoted name is the source text up to the `:`, such as `corner-time`, which the lexer splits into tokens.
    const nameStart = this.#index;
    while (!isNameEnd(this.#peek().kind)) this.#index += 1;
    if (this.#index === nameStart) {
      return this.#fail(
        headerDiagnosticCode.expectedTag,
        'Expected a tag in quotes, such as "chastity", or a tag with a number, such as punishment: 4.',
        first.span,
      );
    }
    const nameTokens = this.tokens.slice(nameStart, this.#index);
    const { text: written, span: nameSpan, adjacent } = asWritten(nameTokens);
    const name = adjacent ? normalizeTagName(written) : null;
    if (this.#peek().kind !== TokenKind.Colon) {
      return this.#fail(
        headerDiagnosticCode.expectedTag,
        name === null
          ? 'Expected a tag in quotes, such as "chastity", or a tag with a number, such as punishment: 4.'
          : `Write a tag without a number in quotes: "${name}".`,
        nameSpan,
      );
    }
    if (name === null) {
      return this.#fail(
        headerDiagnosticCode.invalidTagName,
        `'${written}' is not a tag name: ${TAG_NAME_RULE}.`,
        nameSpan,
      );
    }
    this.#unquoted.push({ start: nameSpan.start.offset, end: nameSpan.end.offset });
    this.#index += 1;
    this.#skipNewlines();
    const value = this.#readNumber();
    if (value === null) return false;
    return this.#addTag(
      tags,
      { name, value: value.value },
      createSourceSpan(nameSpan.start, value.end),
    );
  }

  /** A number with an optional sign, as in `punishment: -1.5`. */
  #readNumber(): { readonly value: number; readonly end: SourceSpan["end"] } | null {
    const first = this.#peek();
    const signed = first.kind === TokenKind.Minus || first.kind === TokenKind.Plus;
    const number = this.#peek(signed ? 1 : 0);
    if (number.kind !== TokenKind.NumberLiteral) {
      this.#report(
        headerDiagnosticCode.invalidTagValue,
        "A tag's value is a number, such as punishment: 4.",
        number.span,
      );
      return null;
    }
    this.#index += signed ? 2 : 1;
    const value = Number(number.lexeme) * (first.kind === TokenKind.Minus ? -1 : 1);
    if (!Number.isFinite(value)) {
      // A malformed number such as `1e` is already reported by the lexer.
      if (!Number.isNaN(value)) {
        this.#report(
          headerDiagnosticCode.invalidTagValue,
          "A tag's number must be finite.",
          spanOf(first, number),
        );
      }
      return null;
    }
    if (!this.#atLineEnd() && this.#peek().kind !== TokenKind.Comma) {
      this.#report(
        headerDiagnosticCode.invalidTagValue,
        "A tag's value is a plain number, such as punishment: 4.",
        this.#peek().span,
      );
      return null;
    }
    return { value, end: number.span.end };
  }

  #readKeyword(keywords: Set<string>): boolean {
    const text = this.#readText('A keyword is text in quotes, such as "long session".');
    if (text === null) return false;
    const keyword = text.text.trim();
    if (keyword === "") {
      return this.#fail(headerDiagnosticCode.emptyKeyword, "A keyword cannot be empty.", text.span);
    }
    if (keywords.has(keyword)) {
      this.#warn(
        headerDiagnosticCode.repeatedKeyword,
        `The keyword '${keyword}' is listed more than once.`,
        text.span,
      );
    } else {
      keywords.add(keyword);
    }
    return true;
  }

  /** A string literal without interpolation; `expected` reports anything else, or nothing when empty. */
  #readText(expected: string): { readonly text: string; readonly span: SourceSpan } | null {
    const start = this.#peek();
    if (start.kind !== TokenKind.StringStart) {
      if (expected !== "") this.#report(headerDiagnosticCode.expectedText, expected, start.span);
      return null;
    }
    this.#index += 1;
    let text = "";
    let valid = true;
    // Strings inside an interpolation nest; an unterminated interpolation has no end token, so the string's own end
    // still closes it.
    let strings = 1;
    let interpolations = 0;
    for (;;) {
      const token = this.#peek();
      if (token.kind === TokenKind.EndOfFile) return null; // The lexer reports the unterminated string.
      this.#index += 1;
      if (token.kind === TokenKind.StringStart) strings += 1;
      if (token.kind === TokenKind.StringEnd && --strings === 0) {
        return valid ? { text, span: spanOf(start, token) } : null;
      }
      if (token.kind === TokenKind.InterpolationEnd)
        interpolations = Math.max(0, interpolations - 1);
      if (token.kind === TokenKind.StringText && strings === 1 && interpolations === 0) {
        text += token.value;
      }
      if (token.kind === TokenKind.InterpolationStart) {
        interpolations += 1;
        if (valid) {
          this.#report(
            headerDiagnosticCode.interpolation,
            "A header is written as it is shown. It cannot use ${…}.",
            token.span,
          );
        }
        valid = false;
      }
    }
  }

  /** Adds a tag; `false` after reporting two different numbers for it. */
  #addTag(tags: Map<string, Tag>, tag: Tag, span: SourceSpan): boolean {
    const outcome = addTag(tags, tag);
    if (outcome === "conflict") {
      return this.#fail(
        headerDiagnosticCode.conflictingTagValue,
        conflictingTagMessage(tags.get(tag.name)!, tag),
        span,
      );
    }
    if (outcome === "repeated") {
      this.#warn(
        headerDiagnosticCode.repeatedTag,
        `The tag '${tag.name}' is listed more than once.`,
        span,
      );
    }
    return true;
  }

  #isDelimiterLine(index: number): boolean {
    return isDelimiterLine(this.tokens, index);
  }

  /** Whether the next line's only tokens are two, or four or more, hyphens together, and a header field comes next. */
  #isWrongOpening(): boolean {
    const hyphens = hyphenLine(this.tokens, this.#index);
    if (hyphens < 2 || hyphens === 3) return false;
    let below = this.#index + hyphens;
    while (this.tokens[below]?.kind === TokenKind.Newline) below += 1;
    const field = this.tokens[below];
    return (
      field?.kind === TokenKind.Identifier &&
      FIELDS.includes(field.lexeme) &&
      this.tokens[below + 1]?.kind === TokenKind.Colon
    );
  }

  /** Whether the next token can start a value: not the end of the line, the file, or the header. */
  #atValue(): boolean {
    return !this.#atLineEnd() && !this.#isDelimiterLine(this.#index);
  }

  #atLineEnd(): boolean {
    const kind = this.#peek().kind;
    return kind === TokenKind.Newline || kind === TokenKind.EndOfFile;
  }

  #missingValue(): false {
    return this.#fail(
      headerDiagnosticCode.expectedValue,
      "Expected a value after the ':' or ','.",
      this.#peek().span,
    );
  }

  /** Skips the rest of a line, but never a closing `---` line that an incomplete value stopped at. */
  #skipLine(): void {
    if (this.#isDelimiterLine(this.#index)) return;
    while (!this.#atLineEnd()) this.#index += 1;
  }

  #skipNewlines(): void {
    while (this.#peek().kind === TokenKind.Newline) this.#index += 1;
  }

  #peek(offset = 0): Token {
    return this.tokens[Math.min(this.#index + offset, this.tokens.length - 1)]!;
  }

  #fail(code: OwnedDiagnosticCode<"parser", "error">, message: string, span: SourceSpan): false {
    this.#report(code, message, span);
    return false;
  }

  #report(code: OwnedDiagnosticCode<"parser", "error">, message: string, span: SourceSpan): void {
    this.#diagnostics.push(createDiagnostic(DiagnosticSeverity.Error, code, message, span));
  }

  #warn(code: OwnedDiagnosticCode<"parser", "warning">, message: string, span: SourceSpan): void {
    this.#diagnostics.push(createDiagnostic(DiagnosticSeverity.Warning, code, message, span));
  }
}

/** What is wrong with a version of this `text` that the header refuses: a right one stands in quotes. */
function versionFault(text: string): string {
  if (!isRelease(text))
    return `'${text}' is not a version. Write whole numbers with a dot between them, such as version: 2.0.0.`;
  if (compareReleases(text, "0") === 0)
    return "A version is above 0, such as version: 0.1 or version: 1.0.";
  return `Write the version without quotes: version: ${text}`;
}

/** Whether `start`–`end` lies within one of the ranges, which are in source order and do not overlap. */
function withinRange(
  ranges: readonly { readonly start: number; readonly end: number }[],
  start: number,
  end: number,
): boolean {
  // The last range that starts at or before `start` is the only one that can hold it.
  let low = 0;
  let high = ranges.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (ranges[middle]!.start <= start) low = middle + 1;
    else high = middle;
  }
  const range = ranges[low - 1];
  return range !== undefined && end <= range.end;
}

/** Whether a standalone `---` line starts at `index`. */
function isDelimiterLine(tokens: readonly Token[], index: number): boolean {
  return hyphenLine(tokens, index) === 3;
}

/** How many hyphens the line that starts at `index` has, together and as its only tokens; otherwise 0. */
function hyphenLine(tokens: readonly Token[], index: number): number {
  if (index > 0 && tokens[index - 1]!.kind !== TokenKind.Newline) return 0;
  let end = index;
  while (tokens[end]?.kind === TokenKind.Minus) {
    if (end > index && tokens[end - 1]!.span.end.offset !== tokens[end]!.span.start.offset)
      return 0;
    end += 1;
  }
  const after = tokens[end]?.kind;
  return after === TokenKind.Newline || after === TokenKind.EndOfFile ? end - index : 0;
}

/** The source text of one or more tokens of a line, with a space where they do not stand together. */
function asWritten(tokens: readonly Token[]): {
  readonly text: string;
  readonly span: SourceSpan;
  readonly adjacent: boolean;
} {
  const adjacent = tokens.every(
    (token, index) => index === 0 || tokens[index - 1]!.span.end.offset === token.span.start.offset,
  );
  return {
    text: tokens.map((token) => token.lexeme).join(adjacent ? "" : " "),
    span: spanOf(tokens[0]!, tokens.at(-1)!),
    adjacent,
  };
}

function isNameEnd(kind: Token["kind"]): boolean {
  return (
    kind === TokenKind.Colon ||
    kind === TokenKind.Comma ||
    kind === TokenKind.Newline ||
    kind === TokenKind.EndOfFile ||
    kind === TokenKind.StringStart
  );
}

function spanOf(first: Token, last: Token): SourceSpan {
  return createSourceSpan(first.span.start, last.span.end);
}
