import { parseChild, type ParseTask } from "../parse-continuation.js";
import type {
  Expression,
  Identifier,
  NumberLiteral,
  ObjectLiteral,
  ObjectProperty,
  ParenthesizedExpression,
  ListLiteral,
  SetLiteral,
  DictEntry,
  DictLiteral,
  StringInterpolation,
  StringLiteral,
  StringPart,
  StringText,
} from "../ast.js";
import type { SourceSpan } from "../source.js";
import { TokenKind, type Token } from "../token.js";
import type { Parser } from "./statement-parser.js";
import { parserDiagnosticCode } from "./diagnostic-codes.js";
import { EQUALS_FOR_COLON, QUOTED_OBJECT_NAME, type EqualsRule } from "./name-and-value.js";
import { amountLiteral } from "./finite-literals.js";
import { adviseBoundedSay } from "./say.js";
import { copySpan, isWord, spanFrom } from "./tokens.js";
import { allowCalendarDuration } from "./units.js";

/** The number that `token`, a number literal's, writes. */
export function numberLiteral(parser: Parser, token: Token): NumberLiteral {
  return amountLiteral(
    parser,
    Object.freeze({
      kind: "numberLiteral",
      raw: token.lexeme,
      value: Number(token.lexeme),
      numericType: /[.eE]/u.test(token.lexeme) ? "number" : "integer",
      span: copySpan(token.span),
    }),
  );
}

export function* parseParenthesized(
  parser: Parser,
  start: Token,
): ParseTask<ParenthesizedExpression | null> {
  const opener = parser.current - 1;
  // (a reading ahead may have taken it for that of a call, as in `say skippable (1)`)
  parser.shared.partGroups.delete(opener);
  parser.skipNewlines();
  if (parser.atGroupEnd(true)) {
    parser.reportMissingCloser(parserDiagnosticCode.expectedExpression, "Expected an expression.");
    return null;
  }
  const expression = yield* parseChild(parser.parseRequiredExpressionTask());
  parser.skipNewlines();
  if (expression === null || !parser.match(TokenKind.RightParenthesis)) {
    if (expression !== null) {
      const message = "Expected ')' after the expression.";
      parser.reportMissingCloser(
        parserDiagnosticCode.expectedDelimiter,
        parser.numberWithComma(parser.current + 1, message) ?? message,
        opener,
      );
    }
    return null;
  }
  return Object.freeze({
    kind: "parenthesizedExpression",
    expression,
    span: spanFrom(start.span, parser.previous().span),
  });
}

export function* parseCollectionLiteralElements(
  parser: Parser,
  start: Token,
  kind: "listLiteral" | "setLiteral",
): ParseTask<ListLiteral | SetLiteral> {
  const opener = parser.current - 1;
  parser.shared.partGroups.set(opener, kind === "listLiteral" ? "list" : "set");
  const elements = yield* parseChild(parseDelimitedElements(parser, TokenKind.RightBracket));
  const end = parser.consumeClosingDelimiter(
    TokenKind.RightBracket,
    kind === "listLiteral"
      ? "Expected ']' after the list literal."
      : "Expected ']' after the set literal.",
    opener,
  );
  return Object.freeze({
    kind,
    elements: Object.freeze(elements),
    span: spanFrom(start.span, end),
  });
}

function* parseDelimitedElements(parser: Parser, closing: TokenKind): ParseTask<Expression[]> {
  const elements: Expression[] = [];
  parser.skipNewlines();
  while (!parser.check(closing) && !parser.check(TokenKind.EndOfFile)) {
    if (parser.atGroupEnd(true)) break;
    const value = yield* parseChild(parser.parseRequiredExpressionTask());
    if (value === null) {
      parser.synchronizeDelimited(closing);
    } else {
      elements.push(value);
    }
    parser.skipNewlines();
    if (!parser.match(TokenKind.Comma)) break;
    parser.skipNewlines();
    if (parser.check(closing)) {
      parser.reportInsertion(
        parserDiagnosticCode.expectedExpression,
        "Expected a collection element after ','.",
      );
      break;
    }
  }
  return elements;
}

/** `isUnsure`: see `parseBracedEntries`. */
export function* parseObjectLiteral(
  parser: Parser,
  start: Token,
  isUnsure = false,
): ParseTask<ObjectLiteral> {
  parser.shared.partGroups.set(parser.current - 1, "object");
  const { entries: properties, end } = yield* parseChild(
    parseBracedEntries(
      parser,
      "words",
      parseObjectPropertyName,
      (name, _start, value): ObjectProperty =>
        Object.freeze({
          kind: "objectProperty",
          name,
          value,
          span: spanFrom(name.span, value.span),
        }),
      {
        colon: "Expected ':' after the object property name.",
        equals: EQUALS_FOR_COLON.object,
        afterComma: "Expected an object property after ','.",
        close: "Expected '}' after the object literal.",
      },
      isUnsure,
    ),
  );
  return Object.freeze({
    kind: "objectLiteral",
    properties: Object.freeze(properties),
    span: spanFrom(start.span, end),
  });
}

/** `dict{ ... }` after its `{`: entries `key: value`, where a key is a name, quoted text, or `[expression]`. */
export function* parseDictLiteral(parser: Parser, start: Token): ParseTask<DictLiteral> {
  parser.shared.partGroups.set(parser.current - 1, "dict");
  const { entries, end } = yield* parseChild(
    parseBracedEntries(
      parser,
      "keys",
      parseDictKey,
      (key, keyStart, value): DictEntry =>
        Object.freeze({ kind: "dictEntry", key, value, span: spanFrom(keyStart.span, value.span) }),
      {
        colon: "Expected ':' after the dict key.",
        equals: EQUALS_FOR_COLON.dict,
        afterComma: "Expected a dict entry after ','.",
        close: "Expected '}' after the dict literal.",
      },
    ),
  );
  return Object.freeze({
    kind: "dictLiteral",
    entries: Object.freeze(entries),
    span: spanFrom(start.span, end),
  });
}

/**
 * The entries `key: value` of an object or dict literal after its `{`, through its `}`: `names` says which keys it takes
 * (see `Parser.atNamedPartAfterComma`); `readKey` reads a key, or reports and returns `null`; `entry` builds an entry
 * from its key, the key's first token and its value. `isUnsure`: the literal is data in an enum that lost a `}`, which
 * may be its own, so that a word behind a comma without a `:` is the enum's next entry.
 */
function* parseBracedEntries<Key, Entry>(
  parser: Parser,
  names: "words" | "keys",
  readKey: (parser: Parser) => ParseTask<Key | null>,
  entry: (key: Key, keyStart: Token, value: Expression) => Entry,
  messages: Readonly<Record<"colon" | "afterComma" | "close", string>> & {
    readonly equals: EqualsRule;
  },
  isUnsure = false,
): ParseTask<{ readonly entries: readonly Entry[]; readonly end: SourceSpan }> {
  const opener = parser.current - 1;
  const entries: Entry[] = [];
  parser.skipNewlines();
  while (!parser.check(TokenKind.RightBrace) && !parser.check(TokenKind.EndOfFile)) {
    // A literal left open ends as after `let o = {` (see `atGroupEnd`); `let: 1` stays a property.
    if (parser.atGroupEnd(false)) break;
    const keyStart = parser.peek();
    const key = yield* parseChild(readKey(parser));
    if (key === null) {
      parser.synchronizeDelimited(TokenKind.RightBrace);
      break;
    }
    if (!parser.match(TokenKind.Colon)) {
      const equals = parser.check(TokenKind.Equal);
      parser.reportInsertion(
        parserDiagnosticCode.expectedColon,
        equals ? messages.equals : messages.colon,
      );
      parser.synchronizeDelimited(TokenKind.RightBrace);
      break;
    }
    const value = yield* parseChild(parser.parseColonValueTask(true));
    if (value === null) break;
    entries.push(entry(key, keyStart, value));
    parser.skipNewlines();
    if (parser.atNamedPartAfterComma(names)) adviseBoundedSay(parser, opener);
    else if (
      isUnsure &&
      parser.check(TokenKind.Comma) &&
      isWord(parser.peek(parser.offsetAfterComma()!))
    )
      break;
    if (!parser.match(TokenKind.Comma)) break;
    parser.skipNewlines();
    if (parser.check(TokenKind.RightBrace)) {
      parser.reportInsertion(parserDiagnosticCode.expectedPropertyName, messages.afterComma);
      break;
    }
  }
  const end = parser.consumeClosingDelimiter(TokenKind.RightBrace, messages.close, opener);
  return { entries, end };
}

function* parseObjectPropertyName(parser: Parser): ParseTask<Identifier | null> {
  if (!isWord(parser.peek())) {
    parser.reportInsertion(
      parserDiagnosticCode.expectedPropertyName,
      atQuotedName(parser)
        ? QUOTED_OBJECT_NAME
        : (parser.numberWithComma() ?? "Expected an object property name."),
    );
    return null;
  }
  return parser.identifier(parser.advance());
}

/** `"tea":`, and not the `"tea",` of a list or a set. */
function atQuotedName(parser: Parser): boolean {
  return (
    parser.check(TokenKind.StringStart) &&
    parser.peek(2).kind === TokenKind.StringEnd &&
    (parser.peek(3).kind === TokenKind.Colon || parser.peek(3).kind === TokenKind.Equal)
  );
}

/** A dict key: quoted text, `[expression]`, or a name, which is its own text. */
function* parseDictKey(parser: Parser): ParseTask<Expression | null> {
  const token = parser.peek();
  if (parser.match(TokenKind.StringStart))
    return yield* parseChild(parseStringLiteral(parser, token));
  if (parser.match(TokenKind.LeftBracket)) {
    const opener = parser.current - 1;
    parser.skipNewlines();
    const key = yield* parseChild(parser.parseRequiredExpressionTask());
    if (key === null) return null;
    parser.skipNewlines();
    if (!parser.match(TokenKind.RightBracket)) {
      parser.reportInsertion(
        parserDiagnosticCode.expectedDelimiter,
        "Expected ']' after the computed dict key.",
        opener,
      );
      return null;
    }
    return key;
  }
  if (!isWord(token)) {
    parser.reportInsertion(
      parserDiagnosticCode.expectedPropertyName,
      parser.numberWithComma() ?? "Expected a dict key: a name, quoted text, or [expression].",
    );
    return null;
  }
  parser.advance();
  const text: StringText = Object.freeze({
    kind: "stringText",
    raw: token.lexeme,
    value: token.lexeme,
    span: copySpan(token.span),
  });
  return Object.freeze({
    kind: "stringLiteral",
    form: "singleLine",
    parts: Object.freeze([text]),
    span: copySpan(token.span),
  });
}

export function* parseStringLiteral(parser: Parser, start: Token): ParseTask<StringLiteral | null> {
  const parts: StringPart[] = [];
  let valid = true;
  let recovered = false;
  while (!parser.check(TokenKind.StringEnd) && !parser.check(TokenKind.EndOfFile)) {
    if (parser.match(TokenKind.StringText)) {
      parts.push(parser.stringText(parser.previous()));
      continue;
    }
    if (parser.match(TokenKind.InterpolationStart)) {
      const diagnosticCount = parser.diagnostics.length;
      const interpolation = yield* parseChild(parseStringInterpolation(parser, parser.previous()));
      if (interpolation !== null) parts.push(interpolation);
      // Also when only the lexer reported a missing `}`.
      recovered ||=
        interpolation === null ||
        parser.diagnostics.length !== diagnosticCount ||
        parser.previous().kind !== TokenKind.InterpolationEnd;
      continue;
    }
    parser.reportToken(
      parserDiagnosticCode.unsupportedStringExpression,
      "Unexpected token in string.",
      parser.peek(),
    );
    valid = false;
    parser.advance();
  }
  // The lexer reported a string that reaches the end of the file.
  if (!parser.match(TokenKind.StringEnd)) {
    parser.unclosedLiterals += 1;
    return null;
  }
  // Or ended it at its line, where it lacks its closing quote.
  if (parser.previous().lexeme === "") parser.unclosedLiterals += 1;
  if (!valid) return null;
  const literal: StringLiteral = Object.freeze({
    kind: "stringLiteral",
    form: start.lexeme.length === 3 ? "block" : "singleLine",
    parts: Object.freeze(parts),
    span: spanFrom(start.span, parser.previous().span),
  });
  if (recovered) parser.shared.recoveredStrings.add(literal);
  return literal;
}

function* parseStringInterpolation(
  parser: Parser,
  start: Token,
): ParseTask<StringInterpolation | null> {
  parser.skipNewlines();
  if (parser.check(TokenKind.InterpolationEnd)) {
    parser.reportInsertion(
      parserDiagnosticCode.expectedStringExpression,
      "Expected an expression inside the string interpolation.",
    );
    parser.advance();
    return null;
  }
  if (parser.check(TokenKind.StringEnd) || parser.check(TokenKind.EndOfFile)) {
    return null;
  }
  const mark = parser.mark();
  const expression = yield* parseChild(parser.parseOr());
  // Only a failure that reported nothing itself gets an error here.
  const reported = parser.diagnostics.length !== mark.diagnostics;
  if (expression === null) {
    parser.reportMissing(
      mark,
      parserDiagnosticCode.unsupportedStringExpression,
      "Expected a supported expression inside the string interpolation.",
      parser.peek().span,
    );
    parser.synchronizeInterpolation();
    parser.match(TokenKind.InterpolationEnd);
    return null;
  }
  // Interpolation shows any value.
  allowCalendarDuration(parser, expression);
  parser.skipNewlines();
  if (!parser.match(TokenKind.InterpolationEnd)) {
    if (!reported && !parser.check(TokenKind.StringEnd) && !parser.check(TokenKind.EndOfFile)) {
      const message = parser.check(TokenKind.Colon)
        ? "Only identifiers and chained property access are supported in string interpolation."
        : "Only one complete expression is allowed in string interpolation.";
      parser.reportToken(
        parserDiagnosticCode.unsupportedStringExpression,
        parser.noteHere() ?? parser.numberWithComma(parser.current + 1, message) ?? message,
        parser.peek(),
      );
    }
    parser.synchronizeInterpolation();
    parser.match(TokenKind.InterpolationEnd);
  }
  // An expression that reported an error, or that more follows, stays as written so far: the error is reported once.
  return Object.freeze({
    kind: "stringInterpolation",
    expression,
    span: spanFrom(start.span, parser.previous().span),
  });
}
