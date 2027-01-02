import { codePointWidth } from "./code-points.js";
import type { OwnedDiagnosticCode } from "./diagnostic-codes.js";
import { parseChild, runParse, type ParseTask } from "./parse-continuation.js";
import { createDiagnostic, DiagnosticSeverity, type Diagnostic } from "./diagnostics.js";
import {
  createSourcePosition,
  createSourceSpan,
  type SourcePosition,
  type SourceSpan,
} from "./source.js";
import {
  COMMANDS,
  commandFacts,
  type CommandFacts,
  FOREIGN_FORM_CODE,
  FOREIGN_FORMS,
  invisibleCharacter,
  isIdentifierPart,
  isIdentifierStart,
  KEYWORD_TOKENS,
} from "./language-facts.js";
import { createToken, TokenKind, type Token, type WrittenLastingId } from "./token.js";
import {
  type StringScanTextPart,
  type StringScanPart,
  normalizeBlockStringText,
  escapeValue,
  isHorizontalWhitespace,
} from "./lexer-string-text.js";
import {
  awaitsText,
  CLOSERS,
  COPIED_QUOTES,
  type FailedReading,
  interpolationCloser,
  noTextEdits,
  type OpenBracket,
  openerOf,
  OPENING_QUOTES,
  planTextEdits,
  signsForQuote,
  standsBehindText,
  type TextEdits,
  type TextSplit,
  unclosingSign,
  wordEndsAt,
  wordStartsAt,
  writtenEnd,
} from "./lexer-open-text.js";
import { mayLeadValue, PRESENTATION_MODES } from "./parser/tokens.js";
import { damagedIdEnd } from "./lexer-damaged-id.js";
import type { IdEnds } from "./parser/damaged-ids.js";
import { readHeader, type HeaderLexer, type HeaderReading } from "./script-header.js";

export interface LexResult {
  readonly tokens: readonly Token[];
  /** The line and block comments, in source order; inside a block comment only its line breaks are tokens. */
  readonly comments: readonly SourceSpan[];
  readonly diagnostics: readonly Diagnostic[];
  /** The file's header, or `null` where it does not begin with one. */
  readonly header: HeaderReading | null;
}

const diagnosticCodes = {
  invalidCharacter: "TSL001",
  unknownEscape: "TSL002",
  unterminatedString: "TSL003",
  unterminatedBlockString: "TSL004",
  unterminatedInterpolation: "TSL005",
  invalidNumber: "TSL006",
  unterminatedComment: "TSL007",
  physicalNewlineInString: "TSL008",
  unterminatedRegex: "TSL009",
  foreignForm: FOREIGN_FORM_CODE,
} as const satisfies Record<string, OwnedDiagnosticCode<"lexer", "error">>;

/**
 * Tokenizes the accepted core-language milestone. A `/` at an offset of `regexStarts` starts a regex literal, as one does
 * wherever the token before shows that the grammar expects a value there; the parser finds the other places (V30 §8).
 * `idEnds` are the ends of damaged lasting IDs that the parser found.
 */
export function lex(
  source: string,
  regexStarts: ReadonlySet<number> = new Set(),
  idEnds: IdEnds | null = null,
): LexResult {
  if (typeof source !== "string") {
    throw new TypeError("source must be a string.");
  }

  return new Lexer(source, regexStarts, idEnds).scan();
}

/**
 * Reads a source that does not compile, as `strict` read it, with each text that lacks its closing quote ended at its
 * line, so that the lines below are read as written.
 */
export function lexWithEndedTexts(
  source: string,
  regexStarts: ReadonlySet<number>,
  strict: FailedReading,
  idEnds: IdEnds | null,
): LexResult {
  const lexed = new Lexer(source, regexStarts, idEnds, noTextEdits(strict)).scan();
  const edits = planTextEdits(source, lexed.tokens, strict);
  return edits === null ? lexed : new Lexer(source, regexStarts, idEnds, edits).scan();
}

/** The quote of text: `"`, the backtick of another language, or a copied quote (`COPIED_QUOTES`). */
type Quote = string;

class Lexer implements HeaderLexer {
  readonly #tokens: Token[] = [];
  readonly #comments: SourceSpan[] = [];
  readonly #diagnostics: Diagnostic[] = [];
  #offset = 0;
  #line = 0;
  #column = 0;
  #singleLineStringDepth = 0;
  #blockStringDepth = 0;
  /** Where the scan stops: at the end of the source, or of the line of a text that is ended there. */
  #end: number;
  /** The end of the line last asked for (`#lineEnd`). */
  #lineEndSearch = -1;
  /** The end of the last line whose cut text has its error: what is open around it needs none (`#cutIsReported`). */
  #reportedCut = -1;
  /** Whether the line break of the text that goes on below its line was reported. */
  #reportedNewline = false;
  /** The brackets open here, innermost last, where texts are ended at their line. */
  readonly #openBrackets: OpenBracket[] = [];
  /** By the index of each `InterpolationEnd` token, the index of the `InterpolationStart` token it closes. */
  readonly #interpolationStarts = new Map<number, number>();
  /** The end of the line `#quotesFollowOnLine` last searched, the offset of the second-to-last `quote` before it. */
  #quoteSearch: { lineEnd: number; secondToLastQuote: number; quote: Quote } = {
    lineEnd: -1,
    secondToLastQuote: -1,
    quote: '"',
  };
  /** The line of the last single or curly quote reported: the quotes of one line are one mistake. */
  #strayQuoteLine = -1;
  /** For `:]` and `\E` in a regex literal, where the last search began and what it found: an offset, or -1 before `end`. */
  readonly #markerSearches = new Map<string, { from: number; found: number; end: number }>();
  /** Whether what is read now may be taken back (`attempt`). */
  #attempting = false;

  public constructor(
    private readonly source: string,
    private readonly regexStarts: ReadonlySet<number>,
    private readonly idEnds: IdEnds | null,
    /** The edits with which texts are ended at their line, or `null` in the strict reading. */
    private readonly edits: TextEdits | null = null,
  ) {
    this.#end = source.length;
  }

  public scan(): LexResult {
    const header = readHeader(this);
    while (!this.#isAtEnd()) {
      runParse(this.#scanNormalToken());
    }
    this.token(this.#tokens.length);

    return Object.freeze({
      tokens: Object.freeze([...this.#tokens]),
      comments: Object.freeze([...this.#comments]),
      diagnostics: Object.freeze([...this.#diagnostics]),
      header,
    });
  }

  public get tokens(): readonly Token[] {
    return this.#tokens;
  }

  public textAt({ start, end }: SourceSpan): string {
    return this.source.slice(start.offset, end.offset);
  }

  public token(index: number): Token {
    while (this.#tokens.length <= index && this.#tokens.at(-1)?.kind !== TokenKind.EndOfFile) {
      if (this.#isAtEnd()) this.#emitEmptyToken(TokenKind.EndOfFile);
      else if (this.#attempting && !this.#opensNothing())
        this.#emitEmptyToken(TokenKind.HeaderVersion);
      else runParse(this.#scanNormalToken());
    }
    return this.#tokens[Math.min(index, this.#tokens.length - 1)]!;
  }

  public attempt<Result>(read: () => Result | null): Result | null {
    const { offset, line, column } = this.#position();
    const [tokens, comments, diagnostics] = [this.#tokens, this.#comments, this.#diagnostics];
    const lengths = [tokens.length, comments.length, diagnostics.length] as const;
    this.#attempting = true;
    const result = read();
    this.#attempting = false;
    if (result === null) {
      [this.#offset, this.#line, this.#column] = [offset, line, column];
      [tokens.length, comments.length, diagnostics.length] = lengths;
    }
    return result;
  }

  public skipTrivia(): boolean {
    while (!this.#isAtEnd() && (/\s/u.test(this.#peek()) || this.#startsComment()))
      runParse(this.#scanNormalToken());
    return !this.#isAtEnd();
  }

  public takeVersion(): boolean {
    const startOffset = this.#offset;
    const start = this.#position();
    this.#advanceOnLine(readVersionLine(this.source, startOffset, this.#lineEnd()).end);
    this.#emitToken(TokenKind.HeaderVersion, startOffset, start, this.#position());
    return (
      this.source.startsWith('"""', startOffset) &&
      readVersionLine(this.source, startOffset + 3, this.#lineEnd()).close === null
    );
  }

  public skipBlockLine(): boolean {
    const { close, stop } = readVersionLine(this.source, this.#offset, this.#lineEnd());
    this.#advanceOnLine(close ?? stop);
    return close !== null;
  }

  #advanceOnLine(offset: number): void {
    this.#column += offset - this.#offset;
    this.#offset = offset;
  }

  /** Whether what stands here is a comment, or reads as a word, a number or an operator: no text, regex or bracket. */
  #opensNothing(): boolean {
    return /[\s\w.:,?|&*%+\-=!<>]/u.test(this.#peek()) || this.#startsComment();
  }

  #startsComment(): boolean {
    return this.#peek() === "/" && (this.#peek(1) === "/" || this.#peek(1) === "*");
  }

  *#scanNormalToken(): ParseTask<void> {
    const character = this.#peek();

    if (isHorizontalWhitespace(character)) {
      this.#advanceCodeUnit();
      return;
    }
    if (this.#isNewline()) {
      this.#scanNewline();
      return;
    }
    if (character === "." && this.#peek(1) === ".") {
      this.#scanRangeToken();
      return;
    }
    if (isDigit(character) || (character === "." && isDigit(this.#peek(1)))) {
      this.#scanNumber();
      return;
    }
    if (isIdentifierStart(character)) {
      this.#scanIdentifier();
      return;
    }

    if (character === "/" && this.#peek(1) === "/") {
      this.#scanLineComment();
      return;
    }
    if (character === "#" && this.#startsHashComment()) {
      const start = this.#position();
      this.#scanLineComment();
      this.#report(
        diagnosticCodes.foreignForm,
        FOREIGN_FORMS.get("#")!.message,
        start,
        createSourcePosition(start.offset + 1, start.line, start.column + 1),
      );
      return;
    }
    if (character === "/" && this.#peek(1) === "*") {
      this.#scanBlockComment();
      return;
    }
    if (character === "/" && (this.regexStarts.has(this.#offset) || this.#regexMayStart())) {
      this.#scanRegex();
      return;
    }

    const single = singleCharacterKinds[character];
    if (single !== undefined) {
      if (this.edits !== null) this.#trackBracket(character);
      this.#scanSingleCharacterToken(single);
      return;
    }
    if (this.edits !== null && COPIED_QUOTES.has(character)) {
      if (this.#isApostrophe(character)) this.#scanInvalidCharacter();
      else yield* parseChild(this.#scanCopiedText(character));
      return;
    }

    switch (character) {
      case "+":
        this.#scanOptionalEqual(TokenKind.Plus, TokenKind.PlusEqual);
        return;
      case "-":
        this.#scanOptionalEqual(TokenKind.Minus, TokenKind.MinusEqual);
        return;
      case "=":
        this.#scanOptionalEqual(TokenKind.Equal, TokenKind.EqualEqual);
        return;
      case "!":
        // A lone `!` is a token so that the parser can name `not` instead (V30 §5).
        this.#scanOptionalEqual(TokenKind.Bang, TokenKind.BangEqual);
        return;
      case "<":
        this.#scanOptionalEqual(TokenKind.Less, TokenKind.LessEqual);
        return;
      case ">":
        this.#scanOptionalEqual(TokenKind.Greater, TokenKind.GreaterEqual);
        return;
      case '"':
        if (!this.#skipsStrayQuote()) yield* parseChild(this.#scanString('"'));
        return;
      case "`":
        // Text in the backticks of another language, which is read as text in quotes.
        this.#report(
          diagnosticCodes.foreignForm,
          FOREIGN_FORMS.get("`")!.message,
          this.#position(),
          createSourcePosition(this.#offset + 1, this.#line, this.#column + 1),
        );
        yield* parseChild(this.#scanString("`"));
        return;
      case "~":
        // Lua's `~=`, which is read as `!=`: the token's lexeme is the operator that the parser takes.
        if (this.#peek(1) === "=" && this.#peek(2) !== "=") {
          const start = this.#position();
          this.#advanceCodeUnit();
          this.#advanceCodeUnit();
          this.#report(
            diagnosticCodes.foreignForm,
            FOREIGN_FORMS.get("~=")!.message,
            start,
            this.#position(),
          );
          this.#tokens.push(
            createToken({
              kind: TokenKind.BangEqual,
              lexeme: "!=",
              span: createSourceSpan(start, this.#position()),
            }),
          );
          return;
        }
        this.#scanInvalidCharacter();
        return;
      default:
        this.#scanInvalidCharacter();
    }
  }

  #scanIdentifier(): void {
    const startOffset = this.#offset;
    const start = this.#position();
    this.#advanceCodeUnit();
    while (isIdentifierPart(this.#peek())) this.#advanceCodeUnit();

    const lexeme = this.source.slice(startOffset, this.#offset);
    const kind = KEYWORD_TOKENS.get(lexeme);
    const lastingId = this.#takeLastingId(lexeme);
    const parts = { lexeme, span: createSourceSpan(start, this.#position()), ...lastingId };
    this.#tokens.push(
      createToken(
        kind === undefined
          ? { kind: TokenKind.Identifier, value: lexeme, ...parts }
          : { kind, ...parts },
      ),
    );
  }

  /**
   * Passes a `~` right behind the word `name` and the signs behind it, with any further `~` and signs, and in the head of
   * a declaration also the signs that no ID has (`damagedIdEnd`, `idEnds`).
   */
  #takeLastingId(name: string): { readonly lastingId?: WrittenLastingId } {
    if (this.#peek() !== "~") return {};
    const from = this.#offset;
    const start = this.#position();
    while (this.#peek() === "~" && isIdentifierPart(this.#peek(1))) {
      this.#advanceCodeUnit();
      while (isIdentifierPart(this.#peek())) this.#advanceCodeUnit();
    }
    const damaged =
      damagedIdEnd(this.source, from, this.#tokens.at(-1)?.lexeme ?? "") ??
      this.idEnds?.get(from) ??
      null;
    if (damaged !== null && damaged <= this.#end)
      while (this.#offset < damaged) this.#advanceCodeUnit();
    if (this.#offset === from) return {};
    const id = this.source.slice(from + 1, this.#offset);
    const span = createSourceSpan(start, this.#position());
    return { lastingId: Object.freeze({ name, id, span }) };
  }

  #scanNumber(): void {
    const startOffset = this.#offset;
    const start = this.#position();

    if (this.#peek() === ".") {
      this.#advanceCodeUnit();
      this.#consumeDigits();
    } else {
      this.#consumeDigits();
      if (this.#peek() === "." && this.#peek(1) !== ".") {
        this.#advanceCodeUnit();
        this.#consumeDigits();
      }
    }

    if (this.#peek() === "e" || this.#peek() === "E") {
      this.#advanceCodeUnit();
      if (this.#peek() === "+" || this.#peek() === "-") {
        this.#advanceCodeUnit();
      }
      if (!isDigit(this.#peek())) {
        this.#report(
          diagnosticCodes.invalidNumber,
          "Scientific notation requires at least one exponent digit.",
          start,
          this.#position(),
        );
      } else {
        this.#consumeDigits();
      }
    }

    const lexeme = this.source.slice(startOffset, this.#offset);
    this.#emitValuedToken(TokenKind.NumberLiteral, startOffset, start, this.#position(), lexeme);
  }

  #scanRangeToken(): void {
    const startOffset = this.#offset;
    const start = this.#position();
    this.#advanceCodeUnit();
    this.#advanceCodeUnit();
    const kind = this.#peek() === "=" ? TokenKind.RangeInclusive : TokenKind.RangeExclusive;
    if (kind === TokenKind.RangeInclusive) this.#advanceCodeUnit();
    this.#emitToken(kind, startOffset, start, this.#position());
  }

  #consumeDigits(): void {
    while (isDigit(this.#peek())) this.#advanceCodeUnit();
  }

  /**
   * Whether the `#` here starts the comment of another language: it comes first on its line, or before a space or the
   * end of its line, so that Lua's `#items` stays an invalid character.
   */
  #startsHashComment(): boolean {
    const next = this.#peek(1);
    return (
      (this.#tokens.at(-1)?.kind ?? TokenKind.Newline) === TokenKind.Newline ||
      isHorizontalWhitespace(next) ||
      next === "\n" ||
      next === "\r" ||
      this.#offset + 1 >= this.source.length
    );
  }

  #scanLineComment(): void {
    const start = this.#position();
    while (!this.#isAtEnd() && !this.#isNewline()) this.#advanceCodeUnit();
    this.#comments.push(createSourceSpan(start, this.#position()));
  }

  #scanBlockComment(): void {
    const start = this.#position();
    this.#advanceCodeUnit();
    this.#advanceCodeUnit();
    while (!this.#isAtEnd()) {
      if (this.#peek() === "*" && this.#peek(1) === "/") {
        this.#advanceCodeUnit();
        this.#advanceCodeUnit();
        this.#comments.push(createSourceSpan(start, this.#position()));
        return;
      }
      if (this.#isNewline()) this.#scanNewline();
      else this.#advanceCodePoint();
    }
    this.#comments.push(createSourceSpan(start, this.#position()));
    this.#report(
      diagnosticCodes.unterminatedComment,
      "Unterminated block comment.",
      start,
      this.#position(),
    );
    if (this.#isAtEnd()) this.#cutIsReported();
  }

  /**
   * Whether a `/` here starts a regex literal (V30 §8) rather than dividing: the grammar expects an operand, because the
   * token before it, past line breaks, does not end one. A name, a number, text, a regex, `true`, `false`, `null`, a
   * closing `)`, `]`, or `}`, and a word after `.` end an operand. The parser finds the places the token before does not
   * show, such as after a message mode (see `parse`).
   */
  #regexMayStart(): boolean {
    let index = this.#tokens.length - 1;
    while (this.#tokens[index]?.kind === TokenKind.Newline) index -= 1;
    const previous = this.#tokens[index];
    if (previous === undefined) return true;
    if (this.#tokens[index - 1]?.kind === TokenKind.Dot) return false;
    switch (previous.kind) {
      // `save` takes a value, and so does `say as speaker`.
      case TokenKind.Identifier:
        return (
          previous.lexeme === "save" ||
          (this.#tokens[index - 1]?.kind === TokenKind.KeywordAs &&
            this.#tokens[index - 2]?.kind === TokenKind.KeywordSay)
        );
      case TokenKind.NumberLiteral:
      case TokenKind.StringEnd:
      case TokenKind.RegexLiteral:
      case TokenKind.RightParenthesis:
      case TokenKind.RightBracket:
      case TokenKind.RightBrace:
      case TokenKind.KeywordTrue:
      case TokenKind.KeywordFalse:
      case TokenKind.KeywordNull:
      // Both may name a value, as in `speaker.name` or a variable `wait`.
      case TokenKind.KeywordSpeaker:
      case TokenKind.KeywordWait:
        return false;
      default:
        return true;
    }
  }

  /**
   * A regex literal `/pattern/flags`, on one line. It ends at the first `/` that is not escaped, in a character class, or
   * in quoted text, read as RE2 reads them: a `]` right after `[` or `[^` and one of a named class such as `[:alpha:]`
   * belong to the class, and quoted text runs from `\Q` to `\E`, or without `\E` on the line to the closing slash.
   */
  #scanRegex(): void {
    const startOffset = this.#offset;
    const start = this.#position();
    this.#advanceCodeUnit();
    let pattern = "";
    let inClass = false;
    let quoted = false;
    const take = (end: number): void => {
      while (this.#offset < end) pattern += this.#advanceCodeUnit();
    };
    while (!this.#isAtEnd() && this.#peek() !== "\n" && this.#peek() !== "\r") {
      const character = this.#peek();
      if (character === "/" && !inClass) {
        this.#advanceCodeUnit();
        while (isIdentifierPart(this.#peek())) this.#advanceCodeUnit();
        this.#emitValuedToken(
          TokenKind.RegexLiteral,
          startOffset,
          start,
          this.#position(),
          pattern,
        );
        return;
      }
      if (quoted) {
        // As everywhere, `\/` does not end the literal.
        if (character === "\\") {
          pattern += this.#advanceCodeUnit();
          if (this.#isAtEnd() || this.#peek() === "\n" || this.#peek() === "\r") break;
        }
        pattern += this.#advanceCodePoint();
        continue;
      }
      if (character === "\\" && this.#peek(1) === "Q" && !inClass) {
        const end = this.#findOnLine("\\E", this.#offset + 2);
        if (end < 0) quoted = true;
        take(end < 0 ? this.#offset + 2 : end + 2);
        continue;
      }
      if (character === "[" && this.#peek(1) === ":" && inClass) {
        // RE2 looks for the `:]` from the `[`, so `[:]` names the class `[:]`.
        const end = this.#findOnLine(":]", this.#offset + 1);
        if (end >= 0) {
          take(end + 2);
          continue;
        }
      }
      if (character === "[" && !inClass) {
        inClass = true;
        pattern += this.#advanceCodeUnit();
        if (this.#peek() === "^") pattern += this.#advanceCodeUnit();
        if (this.#peek() === "]") pattern += this.#advanceCodeUnit();
        continue;
      }
      if (character === "]") inClass = false;
      if (character === "\\") {
        pattern += this.#advanceCodeUnit();
        if (this.#isAtEnd() || this.#peek() === "\n" || this.#peek() === "\r") break;
      }
      pattern += this.#advanceCodePoint();
    }
    this.#report(
      diagnosticCodes.unterminatedRegex,
      "This regex has no closing '/' on its line. End it with '/', and write '\\/' for a slash inside it.",
      start,
      this.#position(),
    );
    if (this.#isAtEnd()) this.#cutIsReported();
    this.#emitValuedToken(TokenKind.RegexLiteral, startOffset, start, this.#position(), pattern);
  }

  /**
   * The offset of the next `marker` from `from` before the end of the line, or -1. A literal searches forward only, and an
   * earlier result answers a later search that it covers, so every character is searched at most once for each marker.
   */
  #findOnLine(marker: string, from: number): number {
    const known = this.#markerSearches.get(marker);
    if (
      known !== undefined &&
      known.from <= from &&
      (known.found >= from || (known.found < 0 && from < known.end))
    )
      return known.found;
    let index = from;
    for (; index < this.source.length; index += 1) {
      const character = this.source[index];
      if (character === "\n" || character === "\r") break;
      if (this.source.startsWith(marker, index)) {
        this.#markerSearches.set(marker, { from, found: index, end: index });
        return index;
      }
    }
    this.#markerSearches.set(marker, { from, found: -1, end: index });
    return -1;
  }

  #scanOptionalEqual(single: TokenKind, double: TokenKind): void {
    if (this.#peek(1) === "=") this.#scanTwoCharacterToken(double);
    else this.#scanSingleCharacterToken(single);
  }

  #scanTwoCharacterToken(kind: TokenKind): void {
    const startOffset = this.#offset;
    const start = this.#position();
    this.#advanceCodeUnit();
    this.#advanceCodeUnit();
    this.#emitToken(kind, startOffset, start, this.#position());
  }

  #scanSingleCharacterToken(kind: TokenKind): void {
    const startOffset = this.#offset;
    const start = this.#position();
    this.#advanceCodeUnit();
    this.#emitToken(kind, startOffset, start, this.#position());
  }

  #scanNewline(): void {
    const startOffset = this.#offset;
    const start = this.#position();
    this.#consumeNewline();
    this.#reportNewlineInString(start);
    this.#emitToken(TokenKind.Newline, startOffset, start, this.#position());
  }

  /** Text that begins with `quote`; all but `"` are signs of other languages and word processors. */
  *#scanString(quote: Quote): ParseTask<void> {
    const stringOffset = this.#offset;
    const stringStart = this.#position();
    const block = quote === '"' && this.#peek(1) === '"' && this.#peek(2) === '"';
    const delimiterLength = block ? 3 : 1;
    const outerEnd = this.#end;
    const outerBrackets = this.#openBrackets.length;
    // A text in backticks, which another language lets go on over lines, and a text around this one keep their end.
    if (
      this.edits !== null &&
      !block &&
      (COPIED_QUOTES.has(quote) ||
        (quote === '"' &&
          this.#singleLineStringDepth === 0 &&
          !this.edits.joined.has(stringOffset)))
    )
      this.#end = Math.min(this.#end, this.#lineEnd());
    const endsOpen = this.edits === null || block || quote === "`";
    if (block) this.#blockStringDepth += 1;
    else this.#singleLineStringDepth += 1;
    for (let index = 0; index < delimiterLength; index += 1) this.#advanceCodeUnit();
    this.#emitToken(TokenKind.StringStart, stringOffset, stringStart, this.#position());

    const stringParts: StringScanPart[] = [];
    let textOffset = this.#offset;
    let textStart = this.#position();
    let value = "";
    let textDiagnostics = this.#diagnostics.length;
    const restoreOuter = () => {
      this.#end = outerEnd;
      // A bracket that an interpolation of this string left open closes nothing outside it.
      this.#openBrackets.length = Math.min(this.#openBrackets.length, outerBrackets);
      if (block) this.#blockStringDepth -= 1;
      else this.#singleLineStringDepth -= 1;
      if (this.#singleLineStringDepth === 0) this.#reportedNewline = false;
    };

    while (!this.#isAtEnd()) {
      if (this.#isStringDelimiter(block, quote)) {
        const split = this.edits?.splits.get(this.#offset);
        if (split !== undefined) {
          this.#rereadText(textOffset, textStart, split.end, textDiagnostics, stringParts);
          this.#endSplitText(split);
          restoreOuter();
          return;
        }
        this.#emitStringText(textOffset, textStart, value, stringParts);
        const endOffset = this.#offset;
        const endStart = this.#position();
        for (let index = 0; index < delimiterLength; index += 1) this.#advanceCodeUnit();
        this.#emitToken(TokenKind.StringEnd, endOffset, endStart, this.#position());
        if (block) this.#normalizeBlockText(stringParts);
        restoreOuter();
        return;
      }
      if (this.#peek() === "$" && this.#peek(1) === "{") {
        this.#emitStringText(textOffset, textStart, value, stringParts);
        stringParts.push({ kind: "interpolation" });
        const interpolationOffset = this.#offset;
        const interpolationStart = this.#position();
        const startToken = this.#tokens.length;
        this.#advanceCodeUnit();
        this.#advanceCodeUnit();
        this.#emitToken(
          TokenKind.InterpolationStart,
          interpolationOffset,
          interpolationStart,
          this.#position(),
        );
        if (
          (yield* parseChild(
            this.#scanInterpolation(interpolationStart, startToken, block, quote),
          )) === "eof"
        ) {
          // No text follows the interpolation, so the end below emits none.
          textOffset = this.#offset;
          break;
        }
        textOffset = this.#offset;
        textStart = this.#position();
        textDiagnostics = this.#diagnostics.length;
        value = "";
        continue;
      }
      if (this.#peek() === "\\") {
        value += this.#scanEscape();
        continue;
      }
      if (this.#isNewline()) {
        const newlineStart = this.#position();
        this.#consumeNewline();
        value += "\n";
        this.#reportNewlineInString(newlineStart);
        continue;
      }
      value += this.#advanceCodePoint();
    }

    const reported = this.#cutIsReported();
    const cutAtLine = this.#end < this.source.length;
    const written = endsOpen ? this.#offset : this.#writtenEnd(textOffset);
    if (written === this.#offset) this.#emitStringText(textOffset, textStart, value, stringParts);
    else this.#rereadText(textOffset, textStart, written, textDiagnostics, stringParts);
    if (block) this.#normalizeBlockText(stringParts);
    const end = this.#position();
    if (!endsOpen || cutAtLine) this.#emitToken(TokenKind.StringEnd, this.#offset, end, end);
    restoreOuter();
    // The quote of a copied text was reported where the text begins.
    if (reported || COPIED_QUOTES.has(quote)) return;
    this.#report(
      block ? diagnosticCodes.unterminatedBlockString : diagnosticCodes.unterminatedString,
      block
        ? UNCLOSED_BLOCK_TEXT
        : quote === '"'
          ? unclosedText(
              stringParts
                .filter((part) => part.kind === "text")
                .map(({ tokenIndex }) => this.#tokens[tokenIndex]!),
            )
          : ONE_LINE_TEXT,
      stringStart,
      end,
    );
  }

  /**
   * Whether an error for the line that ends here already speaks for what is open there: then nothing around it is
   * reported. At the end of the source each open part is.
   */
  #cutIsReported(): boolean {
    if (this.#end === this.source.length) return false;
    const reported = this.#reportedCut === this.#end;
    this.#reportedCut = this.#end;
    return reported;
  }

  /** Reads the text from `offset` again, up to `end`, where the text that was meant ends, and emits it. */
  #rereadText(
    offset: number,
    start: SourcePosition,
    end: number,
    diagnostics: number,
    parts: StringScanPart[],
  ): void {
    this.#diagnostics.length = diagnostics;
    this.#offset = offset;
    this.#line = start.line;
    this.#column = start.column;
    this.#end = end;
    let value = "";
    while (!this.#isAtEnd())
      value += this.#peek() === "\\" ? this.#scanEscape() : this.#advanceCodePoint();
    this.#emitStringText(offset, start, value, parts);
  }

  #endSplitText(split: TextSplit): void {
    const end = this.#position();
    this.#emitToken(TokenKind.StringEnd, this.#offset, end, end);
    this.#report(
      diagnosticCodes.unterminatedInterpolation,
      UNPAIRED_QUOTES,
      split.interpolationStart,
      end,
    );
  }

  /**
   * Where the text from `textOffset`, cut here at the end of its line, ends without what it took from around it
   * (`writtenEnd`), which in the `${...}` of a block string is all from its `}`.
   */
  #writtenEnd(textOffset: number): number {
    if (this.#singleLineStringDepth > 1) return this.#offset;
    const end =
      this.#blockStringDepth > 0
        ? interpolationCloser(this.source, textOffset, this.#offset)
        : this.#offset;
    return writtenEnd(this.source, textOffset, end, {
      brackets: this.#openBrackets,
      line: this.#line,
      listed: this.#listGoesOn(),
    });
  }

  /**
   * Whether a comma at the end of this line goes on with a list: in brackets or parentheses, or where the next line
   * begins with a text or a named value, as no statement does.
   */
  #listGoesOn(): boolean {
    const closer = this.#openBrackets.at(-1)?.closer;
    if (closer === ")" || closer === "]") return true;
    LIST_ITEM.lastIndex = this.#offset;
    return LIST_ITEM.test(this.source);
  }

  #trackBracket(character: string): void {
    const closer = CLOSERS[character];
    if (closer !== undefined) this.#openBrackets.push({ closer, line: this.#line });
    else if (this.#openBrackets.at(-1)?.closer === character) this.#openBrackets.pop();
  }

  /** Skips and reports the quote here when the edits say that it opens no text. */
  #skipsStrayQuote(): boolean {
    const stray = this.edits?.strays.get(this.#offset);
    if (stray === undefined) return false;
    const start = this.#position();
    this.#advanceCodeUnit();
    this.#report(diagnosticCodes.unterminatedString, stray.message, start, this.#position());
    return true;
  }

  /** Text between the quotes of another language or a word processor, which is read as text in double quotes. */
  *#scanCopiedText(quote: Quote): ParseTask<void> {
    this.#report(
      diagnosticCodes.invalidCharacter,
      misplacedQuote(quote),
      this.#position(),
      createSourcePosition(this.#offset + 1, this.#line, this.#column + 1),
    );
    yield* parseChild(this.#scanString(quote));
  }

  /** Whether the copied quote here, in no text, is an apostrophe or a stray closer behind a word, as in `don't`. */
  #isApostrophe(quote: Quote): boolean {
    return (
      wordEndsAt(this.source, this.#offset) && !OPENING_QUOTES.has(quote) && !this.#awaitsText()
    );
  }

  /** Whether the character here closes a text that begins with the copied quote `opener`. */
  #closesCopiedText(opener: Quote): boolean {
    const character = this.#peek();
    const closers = COPIED_QUOTES.get(opener)!;
    if (character === '"' && closers.includes("”")) {
      let after = this.#offset + 1;
      while (after < this.#end && isHorizontalWhitespace(this.source[after]!)) after += 1;
      return (
        after >= this.#end || /^(?:[,)\]}{]|\/[/*])/u.test(this.source.slice(after, after + 2))
      );
    }
    if (!closers.includes(character)) return false;
    // An apostrophe, as in `don't` and `${name}'s`.
    return !(
      (character === "'" || character === "’") &&
      (wordEndsAt(this.source, this.#offset) || this.source[this.#offset - 1] === "}") &&
      wordStartsAt(this.source, this.#offset + 1)
    );
  }

  /** Reports the line break from `start` in a single-line string, once where the string goes on below it. */
  #reportNewlineInString(start: SourcePosition): void {
    if (this.#singleLineStringDepth === 0 || this.#reportedNewline) return;
    this.#reportedNewline = this.edits !== null;
    this.#report(diagnosticCodes.physicalNewlineInString, ONE_LINE_TEXT, start, this.#position());
  }

  /** The end of the line here, without its line break. */
  #lineEnd(): number {
    if (this.#lineEndSearch < this.#offset) {
      const newline = this.source.indexOf("\n", this.#offset);
      const end = newline < 0 ? this.source.length : newline;
      this.#lineEndSearch = newline > 0 && this.source[newline - 1] === "\r" ? end - 1 : end;
    }
    return this.#lineEndSearch;
  }

  #isStringDelimiter(block: boolean, quote: Quote): boolean {
    if (COPIED_QUOTES.has(quote)) return this.#closesCopiedText(quote);
    return this.#peek() === quote && (!block || (this.#peek(1) === '"' && this.#peek(2) === '"'));
  }

  *#scanInterpolation(
    interpolationStart: SourcePosition,
    startToken: number,
    outerBlock: boolean,
    outerQuote: Quote,
  ): ParseTask<"closed" | "stringEnd" | "eof"> {
    let braceDepth = 0;
    // The brackets, parentheses, and braces still open inside the interpolation. A single-line string cannot end inside
    // one, so a quote there starts a nested string when the line still has the quotes that close it and the outer one.
    // Otherwise a quote after a value ends the outer string, as in `"${[1, 2"` and `"${name"`, but as `#endsOuterText`
    // says. In a block string only `"""` can end it, so a lone quote is always nested there.
    let openDelimiters = 0;
    while (!this.#isAtEnd()) {
      if (this.#peek() === "}" && braceDepth === 0) {
        const endOffset = this.#offset;
        const endStart = this.#position();
        this.#advanceCodeUnit();
        this.#interpolationStarts.set(this.#tokens.length, startToken);
        this.#emitToken(TokenKind.InterpolationEnd, endOffset, endStart, this.#position());
        return "closed";
      }
      if (
        this.#isStringDelimiter(outerBlock, outerQuote) &&
        !this.#canStartNestedString() &&
        (outerBlock || this.#endsOuterText(outerQuote, openDelimiters > 0))
      ) {
        const uncertain =
          openDelimiters > 0 ||
          !this.#touchesToken() ||
          !standsBehindText(this.source, this.#offset + 1) ||
          this.source[this.#offset + 1] === "}";
        this.#reportInterpolation(uncertain ? UNCERTAIN_VALUE : UNCLOSED_VALUE, interpolationStart);
        return "stringEnd";
      }

      const next = this.#peek();
      if (next === "{") braceDepth += 1;
      else if (next === "}") braceDepth -= 1;
      if (next === "(" || next === "[" || next === "{") openDelimiters += 1;
      else if ((next === ")" || next === "]" || next === "}") && openDelimiters > 0)
        openDelimiters -= 1;
      yield* parseChild(this.#scanNormalToken());
    }

    if (!this.#cutIsReported()) {
      const line = /.*/uy;
      line.lastIndex = interpolationStart.offset;
      // A '}' further on in the line, or below it in a block text, may stand in a text, comment or regex that is the one
      // at fault.
      const message =
        outerBlock || line.exec(this.source)![0].includes("}")
          ? UNCLEAR_VALUE
          : this.#tokens.at(-1)?.kind === TokenKind.StringEnd
            ? UNCERTAIN_VALUE
            : UNCLOSED_VALUE_ON_LINE;
      this.#reportInterpolation(message, interpolationStart);
    }
    return "eof";
  }

  /**
   * Whether `quote`, here in an interpolation where no value may start, ends the text around that rather than beginning
   * one with an operator missing before it. Where texts are ended at their line, a text that a right line had there or
   * that a command waits for stands; else it is a guess from what stands on both sides of the quote.
   */
  #endsOuterText(quote: Quote, inDelimiters: boolean): boolean {
    const mayNest = inDelimiters && this.#quotesFollowOnLine(quote);
    if (this.edits === null) return !mayNest;
    if (this.edits.nested.has(this.#offset) || this.#awaitsText()) return false;
    const behindText = standsBehindText(this.source, this.#offset + 1);
    return this.#touchesToken() ? !mayNest || behindText : !mayNest && behindText;
  }

  #awaitsText(): boolean {
    return awaitsText(this.#tokens, this.#tokens.length - 1, this.#interpolationStarts);
  }

  #touchesToken(): boolean {
    return this.#tokens.at(-1)?.span.end.offset === this.#offset;
  }

  #reportInterpolation(message: string, start: SourcePosition): void {
    this.#report(diagnosticCodes.unterminatedInterpolation, message, start, this.#position());
  }

  /** Whether at least two more `quote`s follow the one at the current offset on its line. */
  #quotesFollowOnLine(quote: Quote): boolean {
    if (this.#offset >= this.#quoteSearch.lineEnd || quote !== this.#quoteSearch.quote) {
      let last = -1;
      let secondToLast = -1;
      let index = this.#offset + 1;
      for (; index < this.source.length && this.source[index] !== "\n"; index += 1) {
        if (this.source[index] !== quote) continue;
        secondToLast = last;
        last = index;
      }
      this.#quoteSearch = { lineEnd: index, secondToLastQuote: secondToLast, quote };
    }
    return this.#offset < this.#quoteSearch.secondToLastQuote;
  }

  /**
   * Whether the token at `index` ends the words that a play command takes before its file, right after that command, as
   * `async` in `playAudio async "a.mp3"`; a member such as `obj.playAudio` takes none (see `COMMANDS`).
   */
  #endsFileModifiers(index: number): boolean {
    let command = index;
    while (command >= 0 && FILE_MODIFIERS.has(this.#tokens[command]!.lexeme)) command -= 1;
    const modifiers = commandFacts(this.#tokens[command]?.lexeme ?? "")?.fileModifiers;
    return (
      command < index &&
      modifiers !== undefined &&
      this.#tokens[command - 1]?.kind !== TokenKind.Dot &&
      this.#tokens.slice(command + 1, index + 1).every((token) => modifiers.includes(token.lexeme))
    );
  }

  #canStartNestedString(): boolean {
    let index = this.#tokens.length - 1;
    while (this.#tokens[index]?.kind === TokenKind.Newline) index -= 1;

    // A play command takes its file after its words, as in `"${playAudio async "a.mp3"}"`.
    if (this.#endsFileModifiers(index)) return true;
    const previous = this.#tokens[index];
    const previousKind = previous?.kind;
    if (
      previousKind === TokenKind.Identifier &&
      // A command that gives a value takes its operand after it, such as `"${load "k", default: "none"}"` and
      // `"${askText "Name?"}"`, and so does the bare `default` of the earlier form, lexed so that `load` can name the fix;
      // a member such as `obj.load` does not.
      (((commandFacts(previous!.lexeme)?.value === true || previous!.lexeme === "default") &&
        this.#tokens[index - 1]?.kind !== TokenKind.Dot) ||
        isInteractionCommand(previous?.lexeme) ||
        (this.#tokens[index - 1]?.kind === TokenKind.KeywordAs &&
          isInteractionCommand(this.#tokens[index - 2]?.lexeme)) ||
        // The mode of an ask's question, as in `askText prose "Name?"` or `askText as mistress prose "Name?"`.
        this.#isQuestionMode(index))
    ) {
      return true;
    }
    // The options of that mode, as in `askText prose(align: "center") "Name?"`.
    if (previousKind === TokenKind.RightParenthesis) {
      const opener = openerOf(this.#tokens, index, this.#interpolationStarts);
      if (opener !== null && this.#isQuestionMode(opener - 1)) return true;
    }
    return previousKind !== undefined && mayLeadValue(previousKind);
  }

  /** Whether the token at `index` is `bubble` or `prose` right after an ask, or after its `as speaker`. */
  #isQuestionMode(index: number): boolean {
    const lexeme = this.#tokens[index]?.lexeme;
    return (
      this.#tokens[index]?.kind === TokenKind.Identifier &&
      PRESENTATION_MODES.has(lexeme!) &&
      (isInteractionCommand(this.#tokens[index - 1]?.lexeme) ||
        (this.#tokens[index - 2]?.kind === TokenKind.KeywordAs &&
          isInteractionCommand(this.#tokens[index - 3]?.lexeme)))
    );
  }

  #scanEscape(): string {
    const start = this.#position();
    this.#advanceCodeUnit();
    if (this.#isAtEnd()) return "";
    if (this.#isNewline()) {
      this.#report(
        diagnosticCodes.unknownEscape,
        "Unknown escape sequence before a physical newline.",
        start,
        this.#position(),
      );
      return "";
    }
    if (this.#peek() === "$" && this.#peek(1) === "{") {
      this.#advanceCodeUnit();
      this.#advanceCodeUnit();
      return "${";
    }

    const escaped = this.#advanceCodePoint();
    const value = escapeValue(escaped);
    if (value !== undefined) return value;
    this.#report(
      diagnosticCodes.unknownEscape,
      `Unknown escape sequence \\${escaped}.`,
      start,
      this.#position(),
    );
    return escaped;
  }

  #emitStringText(
    startOffset: number,
    start: SourcePosition,
    value: string,
    parts: StringScanPart[],
  ): void {
    if (this.#offset !== startOffset) {
      parts.push({ kind: "text", tokenIndex: this.#tokens.length });
      this.#emitValuedToken(TokenKind.StringText, startOffset, start, this.#position(), value);
    }
  }

  #normalizeBlockText(parts: readonly StringScanPart[]): void {
    const textParts = parts.filter((part): part is StringScanTextPart => part.kind === "text");
    if (textParts.length === 0) return;
    const normalized = normalizeBlockStringText(
      parts.map((part) =>
        part.kind === "interpolation" ? part : { ...part, token: this.#tokens[part.tokenIndex]! },
      ),
    );
    textParts.forEach(({ tokenIndex }, index) => {
      const token = this.#tokens[tokenIndex]!;
      if (token.kind !== TokenKind.StringText) throw new TypeError("Expected block string text.");
      this.#tokens[tokenIndex] = createToken({ ...token, value: normalized[index]! });
    });
  }

  #scanInvalidCharacter(): void {
    const start = this.#position();
    const character = this.#advanceCodePoint();
    const invisible = invisibleCharacter(character);
    if (invisible !== undefined) {
      // A page gives such spaces in rows, often one by one between normal spaces: a row is one error.
      while (this.#repeatsAfterSpaces(character)) this.#advanceCodePoint();
      this.#report(diagnosticCodes.invalidCharacter, invisible, start, this.#position());
      return;
    }
    if (COPIED_QUOTES.has(character)) {
      if (this.#strayQuoteLine === start.line) return;
      this.#strayQuoteLine = start.line;
      this.#report(
        diagnosticCodes.invalidCharacter,
        misplacedQuote(character),
        start,
        this.#position(),
      );
      return;
    }
    // A symbol of another language, such as `;`, names what TeaseScript writes instead, and a `#` only where it starts a
    // comment (`#startsHashComment`).
    const foreign = character === "#" ? undefined : FOREIGN_FORMS.get(character);
    this.#report(
      foreign === undefined ? diagnosticCodes.invalidCharacter : diagnosticCodes.foreignForm,
      foreign?.message ?? `Invalid character ${JSON.stringify(character)}.`,
      start,
      this.#position(),
    );
  }

  /**
   * Whether `character` comes again here, past normal spaces and tabs, which this skips then. Never for a carriage
   * return: the next one can belong to a line's real end.
   */
  #repeatsAfterSpaces(character: string): boolean {
    if (character === "\r") return false;
    let index = this.#offset;
    while (isHorizontalWhitespace(this.source[index] ?? "")) index += 1;
    if (!this.source.startsWith(character, index)) return false;
    while (this.#offset < index) this.#advanceCodeUnit();
    return true;
  }

  #emitEmptyToken(kind: TokenKind): void {
    const position = this.#position();
    this.#emitToken(kind, this.#offset, position, position);
  }

  #emitToken(
    kind: TokenKind,
    startOffset: number,
    start: SourcePosition,
    end: SourcePosition,
  ): void {
    this.#tokens.push(
      createToken({
        // EVIDENCE: invariant: literal/identifier scanners create their payload tokens separately from this emitter.
        kind: kind as Exclude<
          TokenKind,
          | typeof TokenKind.Identifier
          | typeof TokenKind.NumberLiteral
          | typeof TokenKind.StringText
          | typeof TokenKind.RegexLiteral
        >,
        lexeme: this.source.slice(startOffset, end.offset),
        span: createSourceSpan(start, end),
      }),
    );
  }

  #emitValuedToken(
    kind:
      | typeof TokenKind.Identifier
      | typeof TokenKind.NumberLiteral
      | typeof TokenKind.StringText
      | typeof TokenKind.RegexLiteral,
    startOffset: number,
    start: SourcePosition,
    end: SourcePosition,
    value: string,
  ): void {
    this.#tokens.push(
      createToken({
        kind,
        lexeme: this.source.slice(startOffset, end.offset),
        value,
        span: createSourceSpan(start, end),
      }),
    );
  }

  #report(
    code: (typeof diagnosticCodes)[keyof typeof diagnosticCodes],
    message: string,
    start: SourcePosition,
    end: SourcePosition,
  ): void {
    this.#diagnostics.push(
      createDiagnostic(DiagnosticSeverity.Error, code, message, createSourceSpan(start, end)),
    );
  }

  #consumeNewline(): void {
    this.#offset += this.#peek() === "\r" ? 2 : 1;
    this.#line += 1;
    this.#column = 0;
  }

  #advanceCodePoint(): string {
    if (this.#offset >= this.source.length) return "";
    const width = codePointWidth(this.source, this.#offset);
    const character = this.source.slice(this.#offset, this.#offset + width);
    this.#offset += width;
    this.#column += width;
    return character;
  }

  #advanceCodeUnit(): string {
    const character = this.source[this.#offset] ?? "";
    this.#offset += 1;
    this.#column += 1;
    return character;
  }

  #position(): SourcePosition {
    return createSourcePosition(this.#offset, this.#line, this.#column);
  }

  #peek(distance = 0): string {
    const offset = this.#offset + distance;
    return offset < this.#end ? this.source[offset]! : "\0";
  }

  #isAtEnd(): boolean {
    return this.#offset >= this.#end;
  }

  #isNewline(): boolean {
    return this.#peek() === "\n" || (this.#peek() === "\r" && this.#peek(1) === "\n");
  }
}

/** Every word that a play command takes before its file (see `COMMANDS`). */
const FILE_MODIFIERS: ReadonlySet<string> = new Set(
  Object.values(COMMANDS).flatMap((facts: CommandFacts) => facts.fileModifiers ?? []),
);

/** Whether `value` is a compact interaction, which may take `as speaker` and a question's mode (see `COMMANDS`). */
function isInteractionCommand(value: string | undefined): boolean {
  return value !== undefined && commandFacts(value)?.interaction !== undefined;
}

const ONE_LINE_TEXT = `A text between '"' and '"' stands on one line. Put a text of several lines between '"""' and '"""', or write its closing '"' on the line where it begins.`;

const UNCLOSED_BLOCK_TEXT = `This text begins with '"""' and has no closing '"""'. Write '"""' where the text ends, or begin a text of one line with one '"'.`;

const misplacedQuote = (quote: string) =>
  `The quote ${quote} cannot stand here. For a text on one line, write a straight double quote at both ends, as in 'say "Don't stop"'. To show a straight double quote in the text, write '\\"'.`;

const UNCLOSED_VALUE = "This '${' has no closing '}'. Write '}' after the value.";

const UNCLOSED_VALUE_ON_LINE = `This '\${' has no closing '}' on its line. Write '}' after the value, and see that every text on the line has its closing '"'.`;

const UNCERTAIN_VALUE = `Check the quotes around each text inside '\${…}' and put '}' after the value.`;

const UNCLEAR_VALUE = "Unterminated string interpolation.";

const UNPAIRED_QUOTES = `A text in this '\${…}' lacks a '"', or has one too many. Write the '"' that is missing where that text begins or ends, or leave out the one too many.`;

/** What to say of a text of `parts` without its closing quote: another sign in it may stand for one, or be shown. */
function unclosedText(parts: readonly Token[]): string {
  const signs = signsForQuote(parts);
  return signs.length === 0
    ? ONE_LINE_TEXT
    : `${unclosingSign(signs, "this text")} If not, write '"' where the text ends, or put a text of several lines between '"""' and '"""'.`;
}

/** The next line that is neither blank nor a `//` comment, where it begins with a text or a value's name, as `no:`. */
const LIST_ITEM = /(?:\s|\/\/[^\n]*(?![^\n]))*(?:"|[^\s:"/]+\s*:)/uy;

/**
 * The rest of a line that is no TeaseScript, from `offset` to `lineEnd`: the end of what is written, where the comment
 * that ends the line or the line itself ends it, and the end of the first `"""` in no comment, or `null`.
 */
function readVersionLine(
  source: string,
  offset: number,
  lineEnd: number,
): { readonly end: number; readonly stop: number; readonly close: number | null } {
  let end = offset;
  let close: number | null = null;
  let at = offset;
  while (at < lineEnd && !source.startsWith("//", at)) {
    if (source.startsWith("/*", at)) {
      const commentEnd = source.indexOf("*/", at + 2);
      if (commentEnd < 0 || commentEnd >= lineEnd) break;
      at = commentEnd + 2;
      continue;
    }
    if (close === null && source.startsWith('"""', at)) close = at + 3;
    if (/\S/u.test(source[at]!)) end = at + 1;
    at += 1;
  }
  return { end, stop: at, close };
}

const singleCharacterKinds: Readonly<Record<string, TokenKind>> = {
  "{": TokenKind.LeftBrace,
  "}": TokenKind.RightBrace,
  "[": TokenKind.LeftBracket,
  "]": TokenKind.RightBracket,
  "(": TokenKind.LeftParenthesis,
  ")": TokenKind.RightParenthesis,
  ":": TokenKind.Colon,
  ",": TokenKind.Comma,
  ".": TokenKind.Dot,
  "?": TokenKind.Question,
  "|": TokenKind.Pipe,
  "&": TokenKind.Ampersand,
  "*": TokenKind.Star,
  "/": TokenKind.Slash,
  "%": TokenKind.Percent,
};

function isDigit(character: string): boolean {
  return character >= "0" && character <= "9";
}
