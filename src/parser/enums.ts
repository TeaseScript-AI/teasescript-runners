import type { EnumDeclaration, EnumEntry } from "../ast.js";
import { parseChild, type ParseTask } from "../parse-continuation.js";
import { TokenKind } from "../token.js";
import { findBlock } from "./blocks.js";
import { parserDiagnosticCode } from "./diagnostic-codes.js";
import { parseObjectLiteral } from "./literals.js";
import type { Parser } from "./statement-parser.js";
import { isWord, spanFrom } from "./tokens.js";

const ENTRY_NAME = "Expected the name of an entry, one word without quotes, as in 'calm'.";
const AFTER_ENTRY =
  "After the name of an entry comes its data between braces, as in 'squats { level: 1 }', or the next entry, on a new line or after a comma.";

/** `enum Name { entry, entry { property: value } }`, whose entries a comma or a line break separates. */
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
  if (name === null)
    parser.reportInsertion(
      parserDiagnosticCode.expectedIdentifier,
      "Expected a name after 'enum', as in 'enum Mood { calm, angry }'.",
    );
  if (!atEntries(parser, name === null)) return null;
  const opener = parser.current;
  parser.shared.blockBraces.add(parser.advance());
  const entries: EnumEntry[] = [];
  for (;;) {
    parser.skipNewlines();
    if (parser.match(TokenKind.RightBrace)) break;
    if (parser.check(TokenKind.EndOfFile) || atStatement(parser, opener)) {
      parser.reportInsertion(
        parserDiagnosticCode.expectedRightBrace,
        "Expected '}' to close the enum.",
      );
      parser.recoveredAtStatementBoundary = true;
      break;
    }
    const entry = yield* parseChild(parseEntry(parser));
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

function* parseEntry(parser: Parser): ParseTask<EnumEntry | null> {
  const level = parser.shared.openers[parser.current];
  if (!isWord(parser.peek())) {
    parser.reportInsertion(parserDiagnosticCode.expectedPropertyName, ENTRY_NAME);
    skipEntry(parser, level);
    return null;
  }
  const name = parser.identifier(parser.advance());
  if (braceOnNextLine(parser, parser.current)) parser.skipNewlines();
  const start = parser.peek();
  const errors = parser.diagnostics.length;
  const data = parser.match(TokenKind.LeftBrace)
    ? yield* parseChild(parser.withinDelimiters(parseObjectLiteral(parser, start)))
    : null;
  if (!endsEntry(parser.peek().kind)) {
    if (parser.diagnostics.length === errors)
      parser.reportInsertion(parserDiagnosticCode.expectedDelimiter, AFTER_ENTRY);
    skipEntry(parser, level);
  }
  return Object.freeze({
    kind: "enumEntry",
    name,
    data,
    span: spanFrom(name.span, parser.previous().span),
  });
}

function endsEntry(kind: TokenKind): boolean {
  return kind === TokenKind.Comma || endsLine(kind);
}

function endsLine(kind: TokenKind): boolean {
  return (
    kind === TokenKind.Newline || kind === TokenKind.RightBrace || kind === TokenKind.EndOfFile
  );
}

/** Skips the rest of a faulty entry, to the end of an entry that no bracket opened behind `level` holds. */
function skipEntry(parser: Parser, level: number | undefined): void {
  while (
    !parser.check(TokenKind.EndOfFile) &&
    !(
      parser.shared.openers[parser.current] === level &&
      endsEntry(parser.peek().kind) &&
      !braceOnNextLine(parser, parser.current)
    )
  )
    parser.advance();
}

/** Whether the line ends at token `at` and the next one starts with `{`, as data may stand below its name. */
function braceOnNextLine({ tokens, shared }: Parser, at: number): boolean {
  return (
    tokens[at]!.kind === TokenKind.Newline &&
    tokens[shared.newlineRuns.ends[at]!]!.kind === TokenKind.LeftBrace
  );
}

/**
 * Whether a statement goes on where an entry may start: the `{` at `opener` lost its `}`, and what stands here is no
 * entry. With its `}`, all before that is meant as an entry, which may be named `end`.
 */
function atStatement(parser: Parser, opener: number): boolean {
  const next = parser.peek(1).kind;
  return (
    parser.closerOf(opener) === undefined &&
    isWord(parser.peek()) &&
    next !== TokenKind.LeftBrace &&
    !endsEntry(next)
  );
}

/**
 * Goes to the `{` of the entries, and whether there is one. Where it is missing, what the entries are is skipped, and
 * that is the error, unless the name is missing too (`reported`).
 */
function atEntries(parser: Parser, reported: boolean): boolean {
  if (braceOnNextLine(parser, parser.current)) parser.skipNewlines();
  if (parser.check(TokenKind.LeftBrace)) return true;
  if (
    !reported &&
    findBlock(parser, "Expected '{' after the enum's name, as in 'enum Mood { calm, angry }'.")
  )
    return true;
  while (!parser.check(TokenKind.LeftBrace) && !endsLine(parser.peek().kind))
    parser.current = (parser.closerOf(parser.current) ?? parser.current) + 1;
  if (braceOnNextLine(parser, parser.current)) parser.skipNewlines();
  if (parser.check(TokenKind.LeftBrace)) return true;
  const end = strayCloser(parser, parser.current);
  if (end !== null) parser.current = end + 1;
  return false;
}

/** The `}` that ends entries on the lines from `at` without a `{` before them, or `null` where they are none. */
function strayCloser(parser: Parser, at: number): number | null {
  const { tokens, shared } = parser;
  if (shared.openers[at] !== undefined) return null;
  for (let index = at; ; index += 1) {
    index = shared.newlineRuns.ends[index] ?? index;
    if (tokens[index]!.kind === TokenKind.RightBrace) return index;
    if (!isWord(tokens[index]!)) return null;
    index += 1;
    if (tokens[index]!.kind === TokenKind.LeftBrace) index = (parser.closerOf(index) ?? index) + 1;
    if (tokens[index]!.kind === TokenKind.RightBrace) return index;
    if (tokens[index]!.kind !== TokenKind.Newline && tokens[index]!.kind !== TokenKind.Comma)
      return null;
  }
}
