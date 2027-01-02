import type { OwnedDiagnosticCode } from "./diagnostic-codes.js";
import { createDiagnostic, DiagnosticSeverity, type Diagnostic } from "./diagnostics.js";
import type { LexResult } from "./lexer.js";
import { CLOSERS } from "./parser/tokens.js";
import { createSourcePosition, createSourceSpan, type SourceSpan } from "./source.js";
import {
  collectTags,
  CONFLICTING_TAG_CODE,
  conflictingTagMessage,
  type Tag,
  tagNameText,
  writtenTagName,
  type WrittenTag,
} from "./tags.js";
import { TokenKind, type Token, type WrittenLastingId } from "./token.js";

/** The metadata of a file, written between `---` lines at its start (ADR 0023). It never executes. */
export interface ScriptHeader {
  readonly title: string | null;
  readonly author: string | null;
  readonly description: string | null;
  readonly version: HeaderVersion | null;
  /** The tags for selection, each name once, in written order. */
  readonly tags: readonly Tag[];
  /** Search words for the website catalog; they never affect selection. */
  readonly keywords: readonly string[];
  /** From the opening to the closing `---`. */
  readonly span: SourceSpan;
}

/** What stands behind `version:`, right or wrong: only the name pass judges it (`versionFault`). */
export interface HeaderVersion {
  /** As it is written, without the comment behind it; empty where nothing is written. */
  readonly text: string;
  /** Its place, or that of the word `version` where nothing is written. */
  readonly span: SourceSpan;
}

/** What reading a file's header gives, before the lexer's own errors are known (`readScriptHeader`). */
export interface HeaderReading {
  readonly header: ScriptHeader;
  /** Its tags as they are written, each with its place, also one that is there twice. */
  readonly tags: readonly WrittenTag[];
  /** The index of the first token behind the header. */
  readonly end: number;
  readonly diagnostics: readonly Diagnostic[];
  /** The source ranges of valid unquoted tag names, such as `1easy`, that the lexer may have read as a number. */
  readonly unquotedNames: readonly SourceRange[];
}

interface SourceRange {
  readonly start: number;
  readonly end: number;
}

/**
 * The lexer at the start of a file, which reads only as far as the header's reader asks: what stands behind `version:`
 * is no TeaseScript, and only the reader knows where that is.
 */
export interface HeaderLexer {
  /** The tokens read so far. */
  readonly tokens: readonly Token[];
  /** The token at `index`, or the file's last one. */
  token(index: number): Token;
  /** The source at `span`. */
  textAt(span: SourceSpan): string;
  /**
   * Runs `read`, and takes back what it made the lexer read where it gives `null`. In it, the lexer stops at a sign that
   * opens a text, a regex or a bracket, or that TeaseScript lacks, and gives an empty `HeaderVersion` token there.
   */
  attempt<Result>(read: () => Result | null): Result | null;
  /** Goes to the next sign that is no space, line break or comment; `false` where the file ends first. */
  skipTrivia(): boolean;
  /** Makes one token of what is written on the rest of the line; `true` where a `"""` in it opens a block text below. */
  takeVersion(): boolean;
  /** Goes on in such a block text, up to its closing `"""` (`true`), or to the comment or the line's end before it. */
  skipBlockLine(): boolean;
}

export interface HeaderReadResult {
  readonly header: ScriptHeader | null;
  /** As {@link HeaderReading.tags}. */
  readonly tags: readonly WrittenTag[];
  /**
   * The first hyphen of a file whose first line has two, or four or more, hyphens together as its only tokens, above a
   * header field; a sign that the lexer refused is no token. Nothing is read as a header there: the place only words the
   * parser's own error (`HEADER_LINE_MESSAGE`).
   */
  readonly wrongOpening: Token | null;
  /** The tokens after the header. */
  readonly programTokens: readonly Token[];
  /** The lasting IDs behind the words of the file, but those of the header's tags, which `tags` has. */
  readonly lastingIds: readonly WrittenLastingId[];
  /** The lexer's diagnostics but those of a tag's name, which is right as it is written (`1easy: 1`). */
  readonly lexerDiagnostics: readonly Diagnostic[];
  /** These, then the header's. */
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
  tagNamedAsField: "TSH019",
} as const satisfies Record<string, OwnedDiagnosticCode<"parser">>;

/** By the name of each field, how it is written. */
const FIELD_FORMS: ReadonlyMap<string, string> = new Map([
  ["title", 'title: "…"'],
  ["author", 'author: "…"'],
  ["description", 'description: "…"'],
  ["version", "version: 2.0.0"],
  ["tags", 'tags: "…"'],
  ["keywords", 'keywords: "…"'],
]);
const FIELDS: readonly string[] = [...FIELD_FORMS.keys()];

/** What the parser says at `HeaderReadResult.wrongOpening`. */
export const HEADER_LINE_MESSAGE =
  "A header opens and closes with a line of exactly three hyphens, with nothing beside them. Write this line as ---, and write --- again on the line below the header's last field.";

const TAG_NAME_RULE = "use lowercase letters a–z, digits, and hyphens";
const NUMBER_EXPECTED = "A tag's value is a number, such as punishment: 4.";

/** The file's header, the tokens behind it, and the diagnostics of the whole file. */
export function readScriptHeader(lexed: LexResult): HeaderReadResult {
  const { tokens, header: reading } = lexed;
  const inTagName = ({ start, end }: SourceSpan) =>
    withinRange(reading?.unquotedNames ?? [], start.offset, end.offset);
  // A digit-first name such as `1easy` or `2e-test` starts like a malformed exponent; as a tag name it is valid.
  const lexer = lexed.diagnostics.filter(({ span }) => !inTagName(span));
  return Object.freeze({
    header: reading?.header ?? null,
    tags: reading?.tags ?? [],
    wrongOpening: reading === null ? wrongOpening(tokens) : null,
    programTokens: reading === null ? tokens : Object.freeze(tokens.slice(reading.end)),
    lastingIds: Object.freeze(
      tokens.flatMap(({ lastingId }) =>
        lastingId === undefined || inTagName(lastingId.span) ? [] : [lastingId],
      ),
    ),
    lexerDiagnostics: lexer,
    diagnostics: Object.freeze([...lexer, ...(reading?.diagnostics ?? [])]),
  });
}

/**
 * Reads the optional header at the start of a file: a `---` line, one `field: value` line per field, and a closing
 * `---` line. Only blank lines and comments may precede it.
 */
export function readHeader(lexer: HeaderLexer): HeaderReading | null {
  return new HeaderReader(lexer).read();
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

/** The values of a header's fields as they are read. */
interface HeaderValues {
  readonly texts: Map<string, string>;
  readonly written: HeaderTag[];
  tags: readonly Tag[];
  readonly keywords: Set<string>;
  version: HeaderVersion | null;
}

interface TagNumber {
  readonly value: number;
  readonly end: SourceSpan["end"];
}

/** A tag as the header writes it: `span` is its name alone, and `end` stands behind its number. */
interface HeaderTag extends Tag, WrittenTag {
  readonly end: SourceSpan["end"];
}

interface HeaderText {
  readonly text: string;
  readonly span: SourceSpan;
}

/** Reads one entry of a list: `null` where none stands, and `false` where it is wrong. */
type EntryReader<Entry extends object> = () => Entry | false | null;

class HeaderReader {
  readonly #diagnostics: Diagnostic[] = [];
  readonly #unquotedNames: SourceRange[] = [];
  #index = 0;

  public constructor(private readonly lexer: HeaderLexer) {}

  public read(): HeaderReading | null {
    this.#skipNewlines();
    if (!this.#atDelimiter()) return null;
    return Object.freeze({
      ...this.#readHeader(),
      end: this.#index,
      diagnostics: Object.freeze(firstErrorOfEachLine(this.#diagnostics)),
      unquotedNames: Object.freeze(this.#unquotedNames),
    });
  }

  #readHeader(): Pick<HeaderReading, "header" | "tags"> {
    const opening = spanOf(this.#peek(), this.#peek(2));
    this.#index += 3;
    const values = noValues();
    const names = new Set<string>();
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
      if (this.#atDelimiter()) {
        end = this.#peek(2).span.end;
        this.#index += 3;
        break;
      }
      this.#readField(names, values);
    }
    const text = (field: string) => values.texts.get(field) ?? null;
    const header = Object.freeze({
      title: text("title"),
      author: text("author"),
      description: text("description"),
      version: values.version,
      tags: Object.freeze(values.tags.map((tag) => Object.freeze(tag))),
      keywords: Object.freeze([...values.keywords]),
      span: createSourceSpan(opening.start, end),
    });
    return { header, tags: Object.freeze(values.written) };
  }

  #readField(names: Set<string>, values: HeaderValues): void {
    const nameToken = this.#peek();
    if (!this.#atField()) {
      this.#report(
        headerDiagnosticCode.expectedField,
        'Expected a header field such as title: "Strict punishment", or a closing --- line.',
        nameToken.span,
      );
      this.#skipLine();
      return;
    }
    const name = nameToken.lexeme;
    this.#index += 2;
    if (!FIELDS.includes(name)) {
      this.#report(
        headerDiagnosticCode.unknownField,
        `Unknown header field '${name}'. A header has ${FIELDS.slice(0, -1).join(", ")}, and ${FIELDS.at(-1)!}.`,
        nameToken.span,
      );
      this.#skipLine();
      return;
    }
    if (names.has(name)) {
      this.#report(
        headerDiagnosticCode.repeatedField,
        `The header field '${name}' appears more than once.`,
        nameToken.span,
      );
      // Of a repeated field only that is told, and nothing the reader finds in its value.
      this.#untold(() => this.#readValue(nameToken, noValues()));
      return;
    }
    names.add(name);
    this.#readValue(nameToken, values);
  }

  #readValue(name: Token, values: HeaderValues): void {
    if (this.#readFieldValue(name, values)) {
      if (this.#atLineEnd()) return;
      this.#reportRest(name.lexeme, this.#peek());
    }
    this.#skipLine();
  }

  #reportRest(field: string, rest: Token): void {
    this.#report(
      headerDiagnosticCode.expectedLineEnd,
      `Expected the end of the line after the header field '${field}'.`,
      rest.span,
    );
  }

  /** Whether a value stood behind the field's `:` and was read whole; a version is judged by the name pass alone. */
  #readFieldValue({ lexeme: name, span }: Token, values: HeaderValues): boolean {
    if (name === "tags") {
      const read = this.#readList(
        name,
        () => this.#readTag(),
        (tag, beginsLine) => {
          values.written.push(tag);
          if (beginsLine && FIELDS.includes(tag.name))
            this.#warn(
              headerDiagnosticCode.tagNamedAsField,
              tagNamedAsFieldMessage(tag.name),
              tag.span,
            );
        },
      );
      values.tags = this.#collectTags(values.written);
      return read;
    }
    if (name === "keywords")
      return this.#readList(
        name,
        () => this.#readKeyword(),
        (keyword) => this.#addKeyword(values.keywords, keyword),
      );
    if (name === "version") {
      const version = this.#readVersion();
      values.version = Object.freeze(version ?? { text: "", span });
      return version !== null;
    }
    const expected = `The header field '${name}' takes text in quotes, such as ${FIELD_FORMS.get(name)!}.`;
    if (!this.#atValue()) return this.#fail(headerDiagnosticCode.expectedText, expected, span);
    const text = this.#readText(expected);
    if (text !== null) values.texts.set(name, text.text);
    return text !== null;
  }

  /** What is written behind `version:`, or `null` for nothing. */
  #readVersion(): HeaderVersion | null {
    if (!this.#atWritten()) return null;
    const goesOn = this.lexer.takeVersion();
    const end = this.lexer.tokens.length;
    const { lexeme: text, span } = this.lexer.tokens[end - 1]!;
    while (goesOn && this.#atWritten() && !this.lexer.skipBlockLine());
    this.#index = end;
    return { text, span };
  }

  /** Whether more is written before the next field, the closing `---` and the end of the file, whatever its signs. */
  #atWritten(): boolean {
    const written = this.lexer.skipTrivia();
    this.#index = this.lexer.tokens.length;
    return written && this.lexer.attempt(() => this.#atBoundary() || null) === null;
  }

  #readList<Entry extends object>(
    field: string,
    read: EntryReader<Entry>,
    add: (entry: Entry, beginsLine: boolean) => void,
  ): boolean {
    for (;;) {
      const sign = this.#peek(-1);
      this.#skipNewlines();
      const beginsLine = this.#peek(-1).kind === TokenKind.Newline;
      if (!this.#readEntry(field, read, (entry) => add(entry, beginsLine)))
        return this.#fail(
          headerDiagnosticCode.expectedValue,
          "Expected a value after the ':' or ','.",
          sign.span,
        );
      if (this.#peek().kind !== TokenKind.Comma) return this.#atLineEnd();
      this.#index += 1;
    }
  }

  /**
   * Reads all that stands up to the list's next comma or its end, and adds at most the one entry it begins with: only a
   * comma outside brackets and texts starts another. `false` where nothing stands.
   */
  #readEntry<Entry extends object>(
    field: string,
    read: EntryReader<Entry>,
    add: (entry: Entry) => void,
  ): boolean {
    const entry = read();
    if (entry === null) return false;
    const rest = this.#atEntryEnd() ? null : this.#peek();
    const anotherFollows = rest !== null && this.#readRest(read);
    if (!entry) return true;
    // In `"red" + "blue"` the first text is part of something else, and adding it could make a right `"red"` a repeat.
    if (rest === null || anotherFollows) add(entry);
    if (rest !== null) this.#reportRest(field, rest);
    return true;
  }

  /**
   * Goes to the end of the entry and keeps only the places of the tag names on the way, which the lexer may have read as
   * numbers. Whether another entry, right or with a wrong number, stands right here, so that a comma is missing.
   */
  #readRest(read: EntryReader<object>): boolean {
    return this.#untold(() => {
      let anotherFollows: boolean | null = null;
      while (!this.#atEntryEnd()) {
        const [index, names] = [this.#index, this.#unquotedNames.length];
        const entry = read();
        anotherFollows ??= Boolean(entry) || this.#unquotedNames.length > names;
        if (this.#peek().kind === TokenKind.Colon) {
          this.#index += 1;
          this.#skipNewlines();
        } else if (this.#index === index) this.#skipPart();
      }
      return anotherFollows === true;
    });
  }

  #atEntryEnd(): boolean {
    return this.#peek().kind === TokenKind.Comma || this.#atLineEnd() || this.#atBoundary();
  }

  /** Goes past one token, a whole text or a whole bracket; one that is not closed ends where the list must end. */
  #skipPart(): void {
    const closers: TokenKind[] = [];
    do {
      const { kind } = this.#peek();
      if (kind === TokenKind.StringStart) {
        this.#untold(() => this.#readText(""));
        continue;
      }
      this.#index += 1;
      const closer = CLOSERS.get(kind);
      if (closer !== undefined) closers.push(closer.kind);
      else if (kind === closers.at(-1)) closers.pop();
    } while (closers.length > 0 && !this.#atEnd() && !this.#atFieldInBracket());
  }

  /** Whether a header's field begins here, inside a bracket; else a number's argument of its name is gone past. */
  #atFieldInBracket(): boolean {
    return this.#atKnownField() && this.#tryNumber(true) === null;
  }

  /** The tags of the list `written`, with what is wrong in it reported. */
  #collectTags(written: readonly HeaderTag[]): readonly Tag[] {
    const { tags, conflicts: found } = collectTags(written);
    const conflicts = new Map(found.map((conflict) => [conflict.tag, conflict]));
    const names = new Set<string>();
    for (const tag of written) {
      const span = createSourceSpan(tag.span.start, tag.end);
      const conflict = conflicts.get(tag);
      if (conflict !== undefined)
        this.#report(
          headerDiagnosticCode.conflictingTagValue,
          conflictingTagMessage(conflict),
          span,
        );
      else if (names.has(tag.name))
        this.#warn(
          headerDiagnosticCode.repeatedTag,
          `The tag '${tag.name}' is listed more than once.`,
          span,
        );
      names.add(tag.name);
    }
    return tags;
  }

  /** A plain tag in quotes, `"chastity"`, or a tag with a number, `punishment: 4`. */
  #readTag(): HeaderTag | false | null {
    const first = this.#peek();
    if (this.#atKnownField()) {
      const span = this.#unquotedName(first, first, this.#peek(1));
      const number = this.#tryNumber(false);
      if (number === null) return null;
      const written = this.lexer.textAt(span);
      const named = writtenTagName(written);
      if (named === null) return this.#failTagName(written, span);
      this.#keepUnquotedName(span);
      return { ...named, ...number, span };
    }
    if (this.#atEnd()) return null;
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
      const named = writtenTagName(text.text);
      if (named === null) return this.#failTagName(text.text, text.span);
      return { ...named, value: null, span: text.span, end: text.span.end };
    }

    // An unquoted name is the source text up to the `:`, such as `corner-time`, which the lexer splits into tokens.
    const nameStart = this.#index;
    // Behind a bracket that is not closed, the header's next field or its end may stand here.
    while (!isNameEnd(this.#peek().kind) && !this.#atEnd() && !this.#atKnownField())
      this.#skipPart();
    if (this.#index === nameStart) {
      return this.#fail(
        headerDiagnosticCode.expectedTag,
        'Expected a tag in quotes, such as "chastity", or a tag with a number, such as punishment: 4.',
        first.span,
      );
    }
    const nameSpan = this.#unquotedName(first, this.lexer.tokens[this.#index - 1]!, this.#peek());
    const written = this.lexer.textAt(nameSpan);
    const named = writtenTagName(written);
    if (this.#peek().kind !== TokenKind.Colon) {
      return this.#fail(
        headerDiagnosticCode.expectedTag,
        named === null
          ? 'Expected a tag in quotes, such as "chastity", or a tag with a number, such as punishment: 4.'
          : `Write a tag without a number in quotes: "${tagNameText(named)}".`,
        nameSpan,
      );
    }
    if (named === null) return this.#failTagName(written, nameSpan);
    this.#keepUnquotedName(nameSpan);
    const colon = this.#peek();
    this.#index += 1;
    if (!this.#atValue())
      return this.#fail(headerDiagnosticCode.invalidTagValue, NUMBER_EXPECTED, colon.span);
    const number = this.#readNumber();
    if (number === null) return false;
    if (!this.#atEntryEnd())
      return this.#fail(
        headerDiagnosticCode.invalidTagValue,
        "A tag's value is a plain number, such as punishment: 4.",
        this.#peek().span,
      );
    return { ...named, ...number, span: nameSpan };
  }

  /**
   * Where the unquoted name of these tokens stands. Behind a tag's `~`, signs up to the `:` that the lexer refused, and
   * that so have no token, are of its ID too.
   */
  #unquotedName(first: Token, last: Token, next: Token): SourceSpan {
    const span = spanOf(first, last);
    if (next.kind !== TokenKind.Colon) return span;
    const [refused] = /^[^\s/]*/u.exec(
      this.lexer.textAt(createSourceSpan(span.end, next.span.start)),
    )!;
    if (!`${this.lexer.textAt(span)}${refused}`.includes("~")) return span;
    const { offset, line, column } = span.end;
    const { length } = refused;
    return createSourceSpan(
      span.start,
      createSourcePosition(offset + length, line, column + length),
    );
  }

  /** Keeps the place of a right name, in which the lexer finds no error and no ID of anything else. */
  #keepUnquotedName({ start, end }: SourceSpan): void {
    this.#unquotedNames.push(Object.freeze({ start: start.offset, end: end.offset }));
  }

  #failTagName(written: string, span: SourceSpan): false {
    return this.#fail(
      headerDiagnosticCode.invalidTagName,
      `'${written}' is not a tag name: ${TAG_NAME_RULE}.`,
      span,
    );
  }

  /** The number behind a field's name and `:`; where the line is that field and no tag or argument, nothing is read. */
  #tryNumber(inBracket: boolean): TagNumber | null {
    const index = this.#index;
    this.#index += 2;
    const number = this.lexer.attempt(() => {
      const read = this.#atValue() ? this.#untold(() => this.#readNumber()) : null;
      return read !== null && this.#endsNumber(read, inBracket) ? read : null;
    });
    if (number === null) this.#index = index;
    return number;
  }

  /**
   * Whether `number` is whole, and not the start of a version such as `1.2.3`. What stands behind it is read on trial
   * only: a sign that the lexer stops at there is no token yet.
   */
  #endsNumber(number: TagNumber, inBracket: boolean): boolean {
    let ends = false;
    this.lexer.attempt(() => {
      const { kind, span } = this.#peek();
      if (this.#atLineEnd()) ends = !inBracket;
      else if (kind === TokenKind.Comma || kind === TokenKind.HeaderVersion) ends = true;
      else ends = kind !== TokenKind.Colon && span.start.offset > number.end.offset;
      return null;
    });
    return ends;
  }

  /** A number with an optional sign, as in `punishment: -1.5`. */
  #readNumber(): TagNumber | null {
    const first = this.#peek();
    const signed = first.kind === TokenKind.Minus || first.kind === TokenKind.Plus;
    const number = this.#peek(signed ? 1 : 0);
    if (number.kind !== TokenKind.NumberLiteral) {
      this.#report(headerDiagnosticCode.invalidTagValue, NUMBER_EXPECTED, number.span);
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
    return { value, end: number.span.end };
  }

  #readKeyword(): HeaderText | false | null {
    if (this.#atBoundary()) return null;
    return this.#readText('A keyword is text in quotes, such as "long session".') ?? false;
  }

  #addKeyword(keywords: Set<string>, { text, span }: HeaderText): void {
    const keyword = text.trim();
    if (keyword === "") {
      this.#report(headerDiagnosticCode.emptyKeyword, "A keyword cannot be empty.", span);
    } else if (keywords.has(keyword)) {
      this.#warn(
        headerDiagnosticCode.repeatedKeyword,
        `The keyword '${keyword}' is listed more than once.`,
        span,
      );
    } else {
      keywords.add(keyword);
    }
  }

  /** A string literal without interpolation; `expected` reports anything else, or nothing when empty. */
  #readText(expected: string): HeaderText | null {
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

  /** Goes to the value behind a `:` or `,`, which may start on a later line (V30 §1); `false` where none stands. */
  #atValue(): boolean {
    this.#skipNewlines();
    return !this.#atBoundary();
  }

  /** Whether no value can stand here: at the header's or the file's end, or where a line begins the next field. */
  #atBoundary(): boolean {
    return this.#atEnd() || this.#atField();
  }

  #atEnd(): boolean {
    return this.#peek().kind === TokenKind.EndOfFile || this.#atDelimiter();
  }

  #atKnownField(): boolean {
    return this.#atField() && FIELDS.includes(this.#peek().lexeme);
  }

  /** Reads no token behind the field's `:`. */
  #atField(): boolean {
    if (this.#peek().kind === TokenKind.Identifier) this.#peek(1);
    return startsField(this.lexer.tokens, this.#index);
  }

  #atDelimiter(): boolean {
    let hyphens = 0;
    while (hyphens <= 3 && this.#peek(hyphens).kind === TokenKind.Minus) hyphens += 1;
    return isDelimiterLine(this.lexer.tokens, this.#index);
  }

  #atLineEnd(): boolean {
    const kind = this.#peek().kind;
    return kind === TokenKind.Newline || kind === TokenKind.EndOfFile;
  }

  /** Skips the rest of a line, but never the line that stands where a value is missing. */
  #skipLine(): void {
    if (this.#atBoundary()) return;
    while (!this.#atLineEnd()) this.#index += 1;
  }

  #skipNewlines(): void {
    while (this.#peek().kind === TokenKind.Newline) this.#index += 1;
  }

  #peek(offset = 0): Token {
    return this.lexer.token(this.#index + offset);
  }

  #untold<Result>(read: () => Result): Result {
    const told = this.#diagnostics.length;
    const result = read();
    this.#diagnostics.length = told;
    return result;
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

/** Of a line's errors only the first, whose repair often takes the others away; every warning stays. */
function firstErrorOfEachLine(diagnostics: readonly Diagnostic[]): Diagnostic[] {
  const told = new Set<number>();
  return diagnostics.filter(({ severity, span }) => {
    if (severity !== DiagnosticSeverity.Error) return true;
    if (told.has(span.start.line)) return false;
    told.add(span.start.line);
    return true;
  });
}

/** Whether `start`–`end` lies within one of the ranges, which are in source order and do not overlap. */
function withinRange(ranges: readonly SourceRange[], start: number, end: number): boolean {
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

/** Whether a line that begins with a name and a `:` starts at `index`. */
function startsField(tokens: readonly Token[], index: number): boolean {
  return (
    tokens[index - 1]?.kind === TokenKind.Newline &&
    tokens[index]?.kind === TokenKind.Identifier &&
    tokens[index + 1]?.kind === TokenKind.Colon
  );
}

/** `HeaderReadResult.wrongOpening` of a file without a header. */
function wrongOpening(tokens: readonly Token[]): Token | null {
  const start = tokens.findIndex(({ kind }) => kind !== TokenKind.Newline);
  const hyphens = hyphenLine(tokens, start);
  if (hyphens < 2 || hyphens === 3) return null;
  let below = start + hyphens;
  while (tokens[below]?.kind === TokenKind.Newline) below += 1;
  return startsField(tokens, below) && FIELDS.includes(tokens[below]!.lexeme)
    ? tokens[start]!
    : null;
}

function noValues(): HeaderValues {
  return { texts: new Map(), written: [], tags: [], keywords: new Set(), version: null };
}

/** What to say of a tag at the start of a line of the list, which may have been meant as the field of its name. */
function tagNamedAsFieldMessage(name: string): string {
  const field =
    name === "tags"
      ? "For more tags, put the whole list behind one 'tags:'."
      : `For the field, keep the other tags together without a comma behind the last one, or leave out 'tags:' if none remain. Put the field on a line of its own${name === "version" ? " in main.tease" : ""}, for example '${FIELD_FORMS.get(name)!}'.`;
  return `The list of tags goes on here, so '${name}' is a tag. To keep the tag, write it directly behind 'tags:' or the comma before it. ${field}`;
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
