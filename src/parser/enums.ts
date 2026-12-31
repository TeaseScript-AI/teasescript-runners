import type { EnumDeclaration, EnumEntry } from "../ast.js";
import { parseChild, type ParseTask } from "../parse-continuation.js";
import { TokenKind } from "../token.js";
import { bracesOf, findBlock, stringEnd } from "./blocks.js";
import { parserDiagnosticCode } from "./diagnostic-codes.js";
import { parseObjectLiteral } from "./literals.js";
import type { Parser } from "./statement-parser.js";
import { CLOSERS, isWord, OPENERS, spanFrom } from "./tokens.js";

const ENTRY_NAME = "Expected the name of an entry, one word without quotes, as in 'calm'.";
const AFTER_ENTRY =
  "After the name of an entry comes its data between braces, as in 'squats { level: 1 }', or the next entry, on a new line or after a comma.";

/**
 * `enum Name { entry, entry { property: value } }`, whose entries a comma or a line break separates. One loop reads the
 * entries, also behind a wrong or missing `{`, and goes on below a faulty entry where its brackets still show its end.
 * Where a brace in the data hides that, see `enumSlips`.
 */
export function* parseEnum(parser: Parser): ParseTask<EnumDeclaration | null> {
  const enclosing = parser.shared.openers[parser.current];
  const keyword = parser.advance();
  if (enclosing !== undefined) {
    parser.reportToken(
      parserDiagnosticCode.expectedStatement,
      "An enum stands only in the outer level of a file, not inside a block, loop or function. Move it out of the block.",
      keyword,
    );
    // Below a block that lost its `}`, the missing `}` is the error.
    if (parser.closerOf(enclosing) === undefined)
      parser.shared.followUps.add(parser.diagnostics.at(-1)!);
  }
  const name = parser.checkDeclarationName() ? parser.declarationName("other") : null;
  if (name === null) {
    parser.reportInsertion(
      parserDiagnosticCode.expectedIdentifier,
      "Expected a name after 'enum', as in 'enum Mood { calm, angry }'.",
    );
    if (parser.check(TokenKind.StringStart))
      parser.current = (stringEnd(parser.tokens, parser.current) ?? parser.current) + 1;
  }
  goToEntries(parser, name !== null);
  const isOpened = parser.check(TokenKind.LeftBrace);
  const first = parser.peek();
  let end: number | undefined;
  if (CLOSERS.has(first.kind)) {
    end = groupEnd(parser, parser.current) ?? parser.closerOf(parser.current);
    parser.shared.blockBraces.add(parser.advance());
  } else if (first.kind !== TokenKind.Newline && !isWord(first)) {
    // `enum Mood = 1` holds no entries at all.
    parser.synchronizeStatement();
    return null;
  }
  const entries: EnumEntry[] = [];
  for (;;) {
    parser.skipNewlines();
    if (parser.match(TokenKind.RightBrace)) break;
    if (
      OPENERS[parser.peek().kind] !== undefined &&
      (end === undefined || parser.current === end)
    ) {
      const closer = parser.advance();
      if (isOpened)
        parser.reportToken(
          parserDiagnosticCode.expectedRightBrace,
          `An enum ends with '}', not with '${closer.lexeme}'.`,
          closer,
        );
      break;
    }
    if (
      parser.check(TokenKind.EndOfFile) ||
      (end === undefined && (yield* parseChild(atStatement(parser))))
    ) {
      if (isOpened)
        parser.reportInsertion(
          parserDiagnosticCode.expectedRightBrace,
          "Expected '}' to close the enum.",
        );
      parser.recoveredAtStatementBoundary = true;
      break;
    }
    const entry = yield* parseChild(parseEntry(parser, end));
    if (entry !== null) entries.push(entry);
    parser.skipNewlines();
    if (!parser.match(TokenKind.Comma)) continue;
    parser.skipNewlines();
    if (parser.check(TokenKind.RightBrace))
      parser.reportInsertion(
        parserDiagnosticCode.expectedPropertyName,
        "Expected an entry after ','.",
      );
  }
  if (name === null) return null;
  return Object.freeze({
    kind: "enumDeclaration",
    name,
    entries: Object.freeze(entries),
    span: spanFrom(keyword.span, parser.previous().span),
  });
}

/**
 * Goes to the bracket that opens the entries, or where it is missing to the first of them. Anything but a `{` is the
 * error, where the enum has a name and so none yet (`named`).
 */
function goToEntries(parser: Parser, named: boolean): void {
  const { kind } = parser.tokens[parser.shared.newlineRuns.ends[parser.current]!]!;
  if (CLOSERS.has(kind) || kind === TokenKind.Equal || kind === TokenKind.Colon)
    parser.skipNewlines();
  if (parser.check(TokenKind.LeftBrace)) return;
  if (named)
    findBlock(parser, "Expected '{' after the enum's name, as in 'enum Mood { calm, angry }'.");
  if (
    (parser.match(TokenKind.Equal) || parser.match(TokenKind.Colon)) &&
    CLOSERS.has(parser.tokens[parser.shared.newlineRuns.ends[parser.current]!]!.kind)
  )
    parser.skipNewlines();
}

/** An entry of the enum that closes at `end`, if anything closes it. */
function* parseEntry(parser: Parser, end: number | undefined): ParseTask<EnumEntry | null> {
  if (!isWord(parser.peek())) {
    parser.reportInsertion(parserDiagnosticCode.expectedPropertyName, ENTRY_NAME);
    skipEntry(parser, end);
    return null;
  }
  const name = parser.identifier(parser.advance());
  if (bracketOnNextLine(parser)) parser.skipNewlines();
  const errors = parser.diagnostics.length;
  const dataAt = parser.current;
  let data = null;
  if (parser.match(TokenKind.LeftBrace)) {
    const object = parseObjectLiteral(parser, parser.previous(), end === undefined);
    data = yield* parseChild(parser.withinDelimiters(object));
    // (behind a slip in the data, its own `}`)
    const closer = groupEnd(parser, dataAt, end);
    if (
      parser.diagnostics.length > errors &&
      end !== undefined &&
      closer !== undefined &&
      closer < end &&
      parser.current <= closer &&
      parser.tokens[closer]!.kind === TokenKind.RightBrace
    )
      parser.current = closer + 1;
  } else yield* parseChild(skipUnopenedData(parser, end));
  if (!endsEntry(parser.peek().kind) && parser.current !== end) {
    if (parser.diagnostics.length === errors)
      parser.reportInsertion(parserDiagnosticCode.expectedDelimiter, AFTER_ENTRY);
    skipEntry(parser, end);
  }
  return Object.freeze({
    kind: "enumEntry",
    name,
    data,
    span: spanFrom(name.span, parser.previous().span),
  });
}

/** Reads over data that lost its `{`, as in `calm level: 1 }`, where the file has a `}` too many for it. */
function* skipUnopenedData(parser: Parser, end: number | undefined): ParseTask<void> {
  const field = parser.shared.newlineRuns.ends[parser.current]!;
  if (
    end === undefined ||
    !isWord(parser.tokens[field]!) ||
    parser.tokens[field + 1]?.kind !== TokenKind.Colon ||
    !bracesOf(parser).stray
  )
    return;
  const ahead = parser.speculation(field);
  yield* parseChild(ahead.withinDelimiters(parseObjectLiteral(ahead, parser.previous())));
  if (ahead.diagnostics.length > 0 || ahead.current !== end + 1) return;
  parser.reportInsertion(parserDiagnosticCode.expectedDelimiter, AFTER_ENTRY);
  parser.current = ahead.current;
}

function endsEntry(kind: TokenKind): boolean {
  return kind === TokenKind.Comma || endsLine(kind);
}

function endsLine(kind: TokenKind): boolean {
  return (
    kind === TokenKind.Newline || kind === TokenKind.RightBrace || kind === TokenKind.EndOfFile
  );
}

/**
 * Skips the rest of a faulty entry, to the first separator that its contents do not own, or the enum's `end`. A bracket
 * with its closer is skipped whole; one without cannot claim the next line, only what goes on behind a comma.
 */
function skipEntry(parser: Parser, end: number | undefined): void {
  let isOpen = false;
  while (!parser.check(TokenKind.EndOfFile)) {
    const { kind } = parser.peek();
    if (kind === TokenKind.Newline && !bracketOnNextLine(parser)) return;
    if (kind === TokenKind.Comma) {
      if (!isOpen) return;
      const next = parser.offsetAfterComma()!;
      const isWordNext = isWord(parser.peek(next));
      if (isWordNext && parser.peek(next + 1).kind === TokenKind.Colon) parser.current += next;
      else if (isWordNext || next > 1) return;
      else parser.advance();
      continue;
    }
    if (OPENERS[kind] !== undefined) {
      if (kind === TokenKind.RightBrace || parser.current === end) return;
      isOpen = false;
      parser.advance();
      continue;
    }
    const closer = groupEnd(parser, parser.current, end);
    if (closer !== undefined) {
      parser.current = closer + 1;
      continue;
    }
    isOpen ||= CLOSERS.has(kind);
    parser.advance();
  }
}

/**
 * What closes the bracket at `opener`, in the enum that closes at `end`. Where the file has a `}` for each `{`, those
 * pair by themselves, whatever a `)` or `]` too many or too few stands between. Otherwise a closer of another kind may
 * be a slip for the right one, but not where nothing closes the enum.
 */
function groupEnd(parser: Parser, opener: number, end?: number): number | undefined {
  const { unclosed, stray, closers } = bracesOf(parser);
  const isWhole = unclosed === undefined && !stray;
  const { kind } = parser.tokens[opener]!;
  if (isWhole && kind === TokenKind.LeftBrace) return closers.get(opener);
  const closer = parser.closerOf(opener);
  return closer !== undefined &&
    (isWhole || end === undefined) &&
    parser.tokens[closer]!.kind !== CLOSERS.get(kind)!.kind
    ? undefined
    : closer;
}

/** Whether the line ends here and the next one starts with a bracket, as data may stand below its name. */
function bracketOnNextLine({ tokens, shared, current }: Parser): boolean {
  return (
    tokens[current]!.kind === TokenKind.Newline &&
    CLOSERS.has(tokens[shared.newlineRuns.ends[current]!]!.kind)
  );
}

/**
 * Whether a statement goes on where an entry may start, in an enum that nothing closes. What may be an entry is one, as
 * an entry may be named `end`; what may be a slip in one is a statement only if it reads as a whole line of its own.
 */
function* atStatement(parser: Parser): ParseTask<boolean> {
  const { kind } = parser.peek(1);
  if (!isWord(parser.peek()) || endsEntry(kind)) return false;
  if (parser.atStatementStart() && !CLOSERS.has(kind) && kind !== TokenKind.Colon) return true;
  // (a line with a bracket that nothing closes is not whole, however far it would read on)
  for (let at = parser.current; !endsLine(parser.tokens[at]!.kind); at += 1) {
    if (!CLOSERS.has(parser.tokens[at]!.kind)) continue;
    const closer = groupEnd(parser, at);
    if (closer === undefined) return false;
    at = closer;
  }
  if (kind === TokenKind.LeftBrace) {
    const closer = groupEnd(parser, parser.current + 1)!;
    if (endsEntry(parser.tokens[closer + 1]!.kind)) return false;
  }
  const trial = parser.speculation(parser.current);
  const statement = yield* parseChild(trial.parseStatement());
  return statement !== null && trial.diagnostics.length === 0 && endsLine(trial.peek().kind);
}
