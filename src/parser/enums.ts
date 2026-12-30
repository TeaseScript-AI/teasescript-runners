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
  if (!parser.checkDeclarationName()) {
    parser.reportInsertion(
      parserDiagnosticCode.expectedIdentifier,
      "Expected a name after 'enum', as in 'enum Mood { calm, angry }'.",
    );
    parser.synchronizeStatement();
    return null;
  }
  const name = parser.declarationName("other");
  if (lineBreakBeforeBrace(parser)) parser.skipNewlines();
  if (!findBlock(parser, "Expected '{' after the enum's name, as in 'enum Mood { calm, angry }'."))
    return null;
  parser.shared.blockBraces.add(parser.advance());
  const entries: EnumEntry[] = [];
  for (;;) {
    parser.skipNewlines();
    if (parser.match(TokenKind.RightBrace)) break;
    if (parser.check(TokenKind.EndOfFile) || atStatement(parser)) {
      parser.reportInsertion(
        parserDiagnosticCode.expectedRightBrace,
        "Expected '}' to close the enum.",
      );
      parser.recoveredAtStatementBoundary = true;
      break;
    }
    const entry = yield* parseChild(parseEntry(parser));
    if (entry === null) parser.synchronizeDelimited(TokenKind.RightBrace);
    else entries.push(entry);
    const lineEnded = parser.check(TokenKind.Newline);
    parser.skipNewlines();
    if (parser.match(TokenKind.Comma)) {
      parser.skipNewlines();
      if (parser.check(TokenKind.RightBrace))
        parser.reportInsertion(
          parserDiagnosticCode.expectedPropertyName,
          "Expected an entry after ','.",
        );
    } else if (entry !== null && !lineEnded && !atEntryEnd(parser)) {
      parser.reportInsertion(parserDiagnosticCode.expectedDelimiter, AFTER_ENTRY);
      parser.synchronizeDelimited(TokenKind.RightBrace);
      parser.match(TokenKind.Comma);
    }
  }
  return Object.freeze({
    kind: "enumDeclaration",
    name,
    entries: Object.freeze(entries),
    span: spanFrom(keyword.span, parser.previous().span),
  });
}

function* parseEntry(parser: Parser): ParseTask<EnumEntry | null> {
  if (!isWord(parser.peek())) {
    parser.reportInsertion(parserDiagnosticCode.expectedPropertyName, ENTRY_NAME);
    return null;
  }
  const name = parser.identifier(parser.advance());
  // `squats: { level: 1 }`: the data is read, so that its `}` does not end the enum.
  if (
    (parser.check(TokenKind.Colon) || parser.check(TokenKind.Equal)) &&
    parser.peek(1).kind === TokenKind.LeftBrace
  ) {
    parser.reportInsertion(parserDiagnosticCode.expectedDelimiter, AFTER_ENTRY);
    parser.advance();
  }
  if (lineBreakBeforeBrace(parser)) parser.skipNewlines();
  const start = parser.peek();
  const data = parser.match(TokenKind.LeftBrace)
    ? yield* parseChild(parser.withinDelimiters(parseObjectLiteral(parser, start)))
    : null;
  return Object.freeze({
    kind: "enumEntry",
    name,
    data,
    span: spanFrom(name.span, parser.previous().span),
  });
}

function lineBreakBeforeBrace(parser: Parser): boolean {
  return (
    parser.check(TokenKind.Newline) &&
    parser.tokens[parser.shared.newlineRuns.ends[parser.current]!]!.kind === TokenKind.LeftBrace
  );
}

function atEntryEnd(parser: Parser, distance = 0): boolean {
  const { kind } = parser.peek(distance);
  return kind === TokenKind.RightBrace || kind === TokenKind.EndOfFile;
}

/** Whether a statement goes on where an entry may start, so that the enum lost its `}`: an entry may be named `end`. */
function atStatement(parser: Parser): boolean {
  const { kind } = parser.peek(1);
  return (
    parser.isRecoveredTopLevelStatement() &&
    kind !== TokenKind.Newline &&
    kind !== TokenKind.Comma &&
    kind !== TokenKind.LeftBrace &&
    !atEntryEnd(parser, 1)
  );
}
