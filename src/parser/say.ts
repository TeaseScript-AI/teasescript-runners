import { createDiagnostic, DiagnosticSeverity } from "../diagnostics.js";
import { isMessagePresentationOption } from "../message-presentation.js";
import { parseChild, runParse, type ParseTask } from "../parse-continuation.js";
import type {
  Expression,
  Identifier,
  ObjectLiteral,
  ObjectProperty,
  SayParts,
  SpeakerDeclaration,
  SpeakerProperty,
  SpeakerSetterStatement,
} from "../ast.js";
import { createSourceSpan, type SourceSpan } from "../source.js";
import { TokenKind, type Token } from "../token.js";
import type { Parser } from "./statement-parser.js";
import { parserDiagnosticCode } from "./diagnostic-codes.js";
import { EQUALS_FOR_COLON } from "./name-and-value.js";
import { copySpan, isWord, PRESENTATION_MODES, SKIP_WORDS, spanFrom } from "./tokens.js";
import { allowCalendarDuration, requireExactDuration } from "./units.js";

export function parseSpeakerStatement(
  parser: Parser,
): SpeakerDeclaration | SpeakerSetterStatement | null {
  const keyword = parser.advance();
  const name = parseSpeakerName(parser);
  if (name === null) return null;
  if (parser.match(TokenKind.LeftBrace)) {
    return parseSpeakerDeclaration(parser, keyword, name);
  }
  return Object.freeze({
    kind: "speakerSetterStatement",
    speaker: name,
    span: spanFrom(keyword.span, name.span),
  });
}

/** `global speaker name { ... }`, from `speaker` on; without a block it is no setter but an error. */
export function parseGlobalSpeaker(
  parser: Parser,
  globalKeyword: Token,
): SpeakerDeclaration | null {
  parser.advance();
  const name = parseSpeakerName(parser);
  if (name === null) return null;
  if (parser.match(TokenKind.LeftBrace)) {
    return parseSpeakerDeclaration(parser, globalKeyword, name);
  }
  parser.reportInsertion(
    parserDiagnosticCode.expectedBlock,
    "Expected '{' after the speaker name.",
  );
  parser.synchronizeStatement();
  return null;
}

/** The name after `speaker`, or `null` once its absence is reported. */
function parseSpeakerName(parser: Parser): Identifier | null {
  if (!parser.checkDeclarationName()) {
    parser.reportInsertion(
      parserDiagnosticCode.expectedSpeakerIdentifier,
      "Expected a speaker identifier after 'speaker'.",
    );
    if (parser.check(TokenKind.LeftBrace)) parser.skipMalformedBlock();
    else parser.synchronizeStatement();
    return null;
  }

  // Only a declaration names a speaker of its own; a setter names one declared elsewhere, as in `speaker player`.
  return parser.peek(1).kind === TokenKind.LeftBrace
    ? parser.declarationName("speaker")
    : parser.identifier(parser.advance());
}

function parseSpeakerDeclaration(
  parser: Parser,
  keyword: Token,
  name: Identifier,
): SpeakerDeclaration {
  const leftBrace = parser.previous();
  parser.shared.blockBraces.add(leftBrace);
  const properties: SpeakerProperty[] = [];
  let lastSpan = leftBrace.span;

  while (!parser.check(TokenKind.EndOfFile)) {
    parser.skipNewlines();
    if (parser.match(TokenKind.RightBrace)) {
      return speakerDeclaration(keyword, name, properties, parser.previous().span);
    }
    if (parser.isRecoveredTopLevelStatement()) {
      parser.reportInsertion(
        parserDiagnosticCode.expectedRightBrace,
        "Expected '}' to close the speaker declaration.",
      );
      parser.recoveredAtStatementBoundary = true;
      return speakerDeclaration(keyword, name, properties, lastSpan);
    }

    const property = parseSpeakerProperty(parser);
    if (property !== null) {
      properties.push(property);
      lastSpan = property.span;
    }
    if (
      property !== null &&
      !parser.check(TokenKind.Newline) &&
      !parser.check(TokenKind.RightBrace) &&
      !parser.check(TokenKind.EndOfFile)
    ) {
      parser.reportInsertion(
        parserDiagnosticCode.expectedPropertyEnd,
        parser.numberWithComma(parser.current + 1) ??
          "Expected a newline or '}' after the speaker property.",
      );
      parser.synchronizeProperty();
    }
  }

  parser.reportInsertion(
    parserDiagnosticCode.expectedRightBrace,
    "Expected '}' to close the speaker declaration.",
  );
  return speakerDeclaration(keyword, name, properties, lastSpan);
}

function parseSpeakerProperty(parser: Parser): SpeakerProperty | null {
  if (!isWord(parser.peek())) {
    parser.reportInsertion(
      parserDiagnosticCode.expectedPropertyName,
      "Expected a speaker property name.",
    );
    parser.synchronizeProperty();
    return null;
  }
  const name = parser.identifier(parser.advance());
  if (!parser.match(TokenKind.Colon)) {
    parser.reportInsertion(
      parserDiagnosticCode.expectedColon,
      parser.check(TokenKind.Equal)
        ? EQUALS_FOR_COLON.speaker
        : "Expected ':' after the speaker property name.",
    );
    parser.synchronizeProperty();
    return null;
  }
  const value = runParse(parser.parseColonValueTask(false));
  if (value === null) {
    parser.reportInsertion(
      parserDiagnosticCode.expectedString,
      "Expected a string for the speaker property.",
    );
    // At the start of a continued line, the declaration recovers at the token left there.
    if (parser.previous().kind !== TokenKind.Newline) parser.synchronizeProperty();
    return null;
  }
  return Object.freeze({
    kind: "speakerProperty",
    name,
    value,
    span: spanFrom(name.span, value.span),
  });
}

/**
 * A `say`, or its bounded form with the text and pacing in parentheses, `say("Waiting.", instant)`. A statement reads
 * parentheses so only when a comma follows their first value, others group, as in `say (a) + b`; a value always does.
 * Before that form a mode has its options, `say bubble() ("Plain", instant)`, while `say bubble("x")` shows the value of a
 * call; as a value, a skip word before parentheses is the modifier.
 */
export function* parseSayParts(parser: Parser, statement: boolean): ParseTask<SayParts | null> {
  const keyword = parser.advance();
  let speaker: Identifier | null = null;
  if (parser.match(TokenKind.KeywordAs)) {
    if (!parser.check(TokenKind.Identifier)) {
      parser.reportMissingSpeakerAfterAs();
      if (statement) parser.synchronizeStatement();
      return null;
    }
    speaker = parser.identifier(parser.advance());
  }

  const presentation =
    parser.check(TokenKind.Identifier) &&
    PRESENTATION_MODES.has(parser.peek().lexeme) &&
    (atSayModeBeforeBoundedText(parser) ||
      !(yield* parseChild(parser.canParseCompleteSayValue(statement, peekAfterSayMode(parser)))))
      ? yield* parseChild(parseSayPresentation(parser))
      : null;

  let skipPolicy: SayParts["skipPolicy"] = null;
  let skipPolicySpan: SourceSpan | null = null;
  if (
    parser.check(TokenKind.Identifier) &&
    SKIP_WORDS.has(parser.peek().lexeme) &&
    ((!statement && parser.peek(1).kind === TokenKind.LeftParenthesis) ||
      !(yield* parseChild(parser.canParseCompleteSayValue(statement, parser.peek(1)))))
  ) {
    skipPolicy = parser.peek().lexeme === "skippable" ? "skippable" : "unskippable";
    skipPolicySpan = copySpan(parser.advance().span);
  }

  if (
    parser.check(TokenKind.LeftParenthesis) &&
    (!statement || (yield* parseChild(parser.opensBoundedSayText())))
  ) {
    const bounded = yield* parseChild(parser.withinDelimiters(parseBoundedSayText(parser)));
    if (bounded === null) {
      if (statement) parser.synchronizeStatement();
      return null;
    }
    return Object.freeze({
      presentation,
      speaker,
      skipPolicy,
      skipPolicySpan,
      value: bounded.value,
      pacing: bounded.pacing,
      instantSpan: bounded.instantSpan,
      span: spanFrom(keyword.span, bounded.end),
    });
  }

  const valueStart = parser.peek().kind;
  let mark = parser.mark();
  const value = yield* parseChild(parser.parseOr());
  if (value !== null) allowCalendarDuration(parser, value);
  if (value === null) {
    // A failed string has its error already: its own, or the lexer's for a missing closing quote.
    if (valueStart !== TokenKind.StringStart)
      parser.reportMissing(
        mark,
        parserDiagnosticCode.expectedString,
        "Expected a string after 'say'.",
      );
    if (statement) parser.synchronizeStatement();
    return null;
  }
  let pacing: SayParts["pacing"] = null;
  let instantSpan: SourceSpan | null = null;
  let endSpan = value.span;
  if (parser.atNamedPartAfterComma()) reportMissingPacing(parser, presentation, skipPolicy);
  else if (parser.match(TokenKind.Comma)) {
    yield* parseChild(parser.skipToValueBelow());
    if (parser.canParseInstantPacingAlias()) {
      endSpan = parser.advance().span;
      pacing = "instant";
      instantSpan = copySpan(endSpan);
    } else {
      mark = parser.mark();
      const parsedPacing = yield* parseChild(parser.parseOr());
      if (parsedPacing === null) {
        parser.reportMissing(
          mark,
          parserDiagnosticCode.expectedExpression,
          "Expected a pacing value after ','.",
        );
        if (statement) parser.synchronizeStatement();
        return null;
      }
      pacing = parsedPacing;
      endSpan = parsedPacing.span;
      requireExactDuration(parser, pacing, "Say pacing");
    }
  }
  return Object.freeze({
    presentation,
    speaker,
    skipPolicy,
    skipPolicySpan,
    value,
    pacing,
    instantSpan,
    span: spanFrom(keyword.span, endSpan),
  });
}

/** A `say` used as a value, parsed once per position and context (see `Parser.parseOnce`). */
export function* parseSayValue(parser: Parser): ParseTask<SayParts | null> {
  return yield* parseChild(parser.parseOnce("sayValue", parseSayParts(parser, false)));
}

const PACING_AFTER_COMMA = "The comma after the text of a 'say' starts its pacing";

/** The `,` of an error for a missing pacing, by its index, and an example of the message in parentheses. */
export interface MissingPacing {
  readonly comma: number;
  readonly example: string;
}

/**
 * Reports the `,` here, before a named part, as the start of the pacing of a compact `say` (V30 §37) and leaves it to
 * what stands around the `say`. Of messages inside each other that end here, the outermost is the one to end before it.
 */
function reportMissingPacing(
  parser: Parser,
  presentation: ObjectLiteral | null,
  skipPolicy: SayParts["skipPolicy"],
): void {
  const words = presentation === null ? [] : [`${staticModeName(presentation)}()`];
  if (skipPolicy !== null) words.push(skipPolicy);
  const example = words.length === 0 ? 'say("Hi")' : `say ${words.join(" ")} ("Hi")`;
  reportAtComma(parser, example, `${PACING_AFTER_COMMA}: a duration, as in '2 s', or 'instant'.`);
}

/**
 * For a reader of named parts whose next one stands behind the `,` here, directly in the brackets of `opener`: the error
 * of a `say` that left the `,` then says how to end the message before it, since the part fits there.
 */
export function adviseBoundedSay(parser: Parser, opener: number | undefined): void {
  // A bracket inside that failed may have stopped at a `,` of its own.
  if (parser.shared.openers[parser.current] !== opener) return;
  const missing = missingPacingHere(parser);
  if (missing !== null)
    reportAtComma(
      parser,
      missing.example,
      `${PACING_AFTER_COMMA}. To end the message before the comma, put the text in parentheses, as in '${missing.example}'.`,
    );
}

/** The error of a `say` that left the `,` here in what this parser read, and its example of a bounded message. */
function missingPacingHere(
  parser: Parser,
): { readonly index: number; readonly example: string } | null {
  if (parser.missingPacings === 0) return null;
  for (let index = parser.diagnostics.length - 1; index >= 0; index -= 1) {
    const missing = parser.shared.missingPacings.get(parser.diagnostics.get(index));
    // The errors stand in the order of their commas, so the last one tells.
    if (missing !== undefined)
      return missing.comma === parser.current ? { index, example: missing.example } : null;
  }
  return null;
}

/** Reports `message` at the `,` here, in the place of the error of a `say` that left it. */
function reportAtComma(parser: Parser, example: string, message: string): void {
  const { start } = parser.peek().span;
  const report = createDiagnostic(
    DiagnosticSeverity.Error,
    parserDiagnosticCode.expectedExpression,
    message,
    createSourceSpan(start, start),
  );
  const missing = missingPacingHere(parser);
  if (missing === null) {
    parser.diagnostics.push(report);
    parser.missingPacings += 1;
  } else parser.diagnostics.set(missing.index, report);
  parser.shared.missingPacings.set(report, { comma: parser.current, example });
  parser.shared.pacingCommas.add(parser.current);
}

/** The parentheses of a bounded `say`: its text, then optionally its pacing, until `)`. */
function* parseBoundedSayText(
  parser: Parser,
): ParseTask<{
  readonly value: Expression;
  readonly pacing: SayParts["pacing"];
  readonly instantSpan: SourceSpan | null;
  readonly end: SourceSpan;
} | null> {
  const opener = parser.current;
  parser.advance();
  parser.shared.partGroups.delete(opener);
  parser.skipNewlines();
  const value = yield* parseChild(parser.parseRequiredExpressionTask());
  if (value === null) return null;
  allowCalendarDuration(parser, value);
  parser.skipNewlines();
  let pacing: SayParts["pacing"] = null;
  let instantSpan: SourceSpan | null = null;
  if (parser.match(TokenKind.Comma)) {
    parser.skipNewlines();
    let after = 1;
    while (parser.peek(after).kind === TokenKind.Newline) after += 1;
    if (
      parser.checkIdentifier("instant") &&
      parser.peek(after).kind === TokenKind.RightParenthesis
    ) {
      instantSpan = copySpan(parser.advance().span);
      pacing = "instant";
    } else {
      pacing = yield* parseChild(parser.parseRequiredExpressionTask());
      if (pacing === null) return null;
      requireExactDuration(parser, pacing, "Say pacing");
    }
    parser.skipNewlines();
  }
  if (!parser.match(TokenKind.RightParenthesis)) {
    parser.reportMissingCloser(
      parserDiagnosticCode.expectedDelimiter,
      "Expected ')' after the text and pacing of 'say'.",
      opener,
    );
    return null;
  }
  return { value, pacing, instantSpan, end: copySpan(parser.previous().span) };
}

/**
 * Whether the `bubble` or `prose` here is a mode with options, none or named ones only, followed by the parentheses of
 * a bounded `say`: `bubble() ("Plain", instant)` is no chained call.
 */
export function atSayModeBeforeBoundedText(parser: Parser): boolean {
  return (
    parser.peek(1).kind === TokenKind.LeftParenthesis &&
    peekAfterSayMode(parser)?.kind === TokenKind.LeftParenthesis
  );
}

/** The token at `indexAfterSayMode`. */
export function peekAfterSayMode(parser: Parser): Token | null {
  const index = indexAfterSayMode(parser);
  return index === null ? null : parser.tokens[index]!;
}

/**
 * The index of the token after the `bubble` or `prose` here and its options, or `null` when the parentheses after it
 * cannot hold them: they hold none or named ones only.
 */
export function indexAfterSayMode(parser: Parser): number | null {
  if (parser.peek(1).kind !== TokenKind.LeftParenthesis) return parser.current + 1;
  let first = 2;
  while (parser.peek(first).kind === TokenKind.Newline) first += 1;
  if (
    parser.peek(first).kind !== TokenKind.RightParenthesis &&
    !(isWord(parser.peek(first)) && parser.peek(first + 1).kind === TokenKind.Colon)
  )
    return null;
  const closer = parser.closerOf(parser.current + 1);
  return closer === undefined ? null : closer + 1;
}

/** The mode a presentation object was written with: its first property, `kind`, holds `bubble` or `prose`. */
export function staticModeName(presentation: ObjectLiteral): string {
  const kind = presentation.properties[0]!.value;
  return kind.kind === "stringLiteral" && kind.parts[0]?.kind === "stringText"
    ? kind.parts[0].value
    : "prose";
}

/** Without `options`, the mode is written alone and parentheses after it are not its own. */
export function* parseSayPresentation(parser: Parser, options = true): ParseTask<ObjectLiteral> {
  const mode = parser.advance();
  const properties: ObjectProperty[] = [
    {
      kind: "objectProperty",
      name: { kind: "identifier", name: "kind", span: mode.span },
      value: {
        kind: "stringLiteral",
        form: "singleLine",
        span: mode.span,
        parts: [{ kind: "stringText", raw: mode.lexeme, value: mode.lexeme, span: mode.span }],
      },
      span: mode.span,
    },
  ];
  let endSpan = mode.span;
  if (options && parser.match(TokenKind.LeftParenthesis)) {
    parser.skipNewlines();
    while (!parser.check(TokenKind.RightParenthesis) && !parser.check(TokenKind.EndOfFile)) {
      if (!isWord(parser.peek())) {
        parser.reportInsertion(
          parserDiagnosticCode.expectedPropertyName,
          "Expected a named presentation option.",
        );
        break;
      }
      const name = parser.identifier(parser.advance());
      if (!isMessagePresentationOption(mode.lexeme === "prose" ? "prose" : "bubble", name.name))
        parser.reportInsertion(
          parserDiagnosticCode.expectedPropertyName,
          `Unknown ${mode.lexeme} presentation option '${name.name}'.`,
        );
      if (properties.some((property) => property.name.name === name.name))
        parser.reportInsertion(
          parserDiagnosticCode.expectedPropertyName,
          `Duplicate presentation option '${name.name}'.`,
        );
      if (!parser.match(TokenKind.Colon)) {
        const equals = parser.check(TokenKind.Equal);
        parser.reportInsertion(
          parserDiagnosticCode.expectedColon,
          equals ? EQUALS_FOR_COLON.message : "Expected ':' after presentation option.",
        );
        break;
      }
      // Presentation options are a `()` grouping, where a line break does not end a value.
      const value = yield* parseChild(parser.withinDelimiters(parser.parseColonValueTask(true)));
      if (value === null) break;
      properties.push({
        kind: "objectProperty",
        name,
        value,
        span: spanFrom(name.span, value.span),
      });
      parser.skipNewlines();
      if (!parser.match(TokenKind.Comma)) break;
      parser.skipNewlines();
    }
    if (parser.match(TokenKind.RightParenthesis)) endSpan = parser.previous().span;
    else
      parser.reportMissingCloser(
        parserDiagnosticCode.expectedExpression,
        "Expected ')' after presentation options.",
      );
  }
  return { kind: "objectLiteral", properties, span: spanFrom(mode.span, endSpan) };
}

function speakerDeclaration(
  keyword: Token,
  name: Identifier,
  properties: readonly SpeakerProperty[],
  end: SourceSpan,
): SpeakerDeclaration {
  return Object.freeze({
    kind: "speakerDeclaration",
    name,
    properties: Object.freeze([...properties]),
    span: spanFrom(keyword.span, end),
  });
}
