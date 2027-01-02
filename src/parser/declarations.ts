import { parseChild, runParse, type ParseTask } from "../parse-continuation.js";
import type {
  Expression,
  FunctionDeclaration,
  GlobalStatement,
  FunctionParameter,
  Identifier,
  LetStatement,
  ReturnStatement,
  SpeakerDeclaration,
  TypeAnnotation,
} from "../ast.js";
import { TokenKind, type Token } from "../token.js";
import type { Parser } from "./statement-parser.js";
import { parserDiagnosticCode } from "./diagnostic-codes.js";
import { parseGlobalSpeaker } from "./say.js";
import {
  declarationEqualMessage,
  declarationStartMessage,
  EQUAL_AFTER_COLON,
} from "./statement-end.js";
import { copySpan, spanFrom } from "./tokens.js";
import { parseTypeAnnotation } from "./types.js";
import { adviseDeclaredDuration } from "./units.js";

export function parseLetStatement(parser: Parser): LetStatement | null {
  const keyword = parser.advance();
  const constant = keyword.kind === TokenKind.KeywordConst;
  const declaration = parseDeclarationParts(
    parser,
    constant
      ? "Expected a constant identifier after 'const'."
      : "Expected a variable identifier after 'let'.",
    "Expected '=' in the variable declaration.",
  );
  if (declaration === null) return null;
  const { name, typeAnnotation, value: initializer } = declaration;
  adviseDeclaredDuration(parser, initializer, typeAnnotation, `'${name.name}'`);
  return Object.freeze({
    kind: "letStatement",
    constant,
    name,
    typeAnnotation,
    initializer,
    span: spanFrom(keyword.span, initializer.span),
  });
}

/**
 * Like the prefill of an ask, a `, default:` belongs to the nearest construct before it that takes one, so `global
 * level = load "level", default: 1` gives the fallback to `load`.
 */
export function* parseGlobalStatement(
  parser: Parser,
): ParseTask<GlobalStatement | FunctionDeclaration | SpeakerDeclaration | null> {
  const keyword = parser.advance();
  if (parser.check(TokenKind.KeywordFunction))
    return yield* parseChild(parseFunctionDeclaration(parser, keyword));
  if (parser.check(TokenKind.KeywordSpeaker) && !followsGlobalName(parser.peek(1)))
    return parseGlobalSpeaker(parser, keyword);
  const constant = parser.check(TokenKind.KeywordConst) && !followsGlobalName(parser.peek(1));
  if (constant) parser.advance();
  const declaration = parseDeclarationParts(
    parser,
    constant
      ? "Expected a constant identifier after 'global const'."
      : "Expected a variable identifier, 'const', 'function', or 'speaker' after 'global'.",
    "Expected '=' in the global declaration.",
  );
  if (declaration === null) return null;
  const { name, typeAnnotation, value } = declaration;
  const defaultOffset = parser.offsetAfterComma();
  const paired = defaultOffset !== null && parser.atNamedDefault(defaultOffset);
  // Without a written type, the value and the start value after `, default:` fix each other's type, so neither proves a
  // fix for a month or a year.
  if (!paired || typeAnnotation !== null)
    adviseDeclaredDuration(parser, value, typeAnnotation, `'${name.name}'`);
  if (!paired)
    return Object.freeze({
      kind: "globalStatement",
      constant,
      name,
      typeAnnotation,
      initial: value,
      assignment: null,
      span: spanFrom(keyword.span, value.span),
    });
  for (let skipped = 0; skipped < defaultOffset! + 2; skipped += 1) parser.advance();
  const start = yield* parseChild(parser.parseColonValueTask(true));
  if (start === null) {
    parser.synchronizeStatement();
    return null;
  }
  if (typeAnnotation !== null)
    adviseDeclaredDuration(parser, start, typeAnnotation, `'${name.name}'`);
  const span = spanFrom(keyword.span, start.span);
  return Object.freeze({
    kind: "globalStatement",
    constant,
    name,
    typeAnnotation,
    initial: start,
    assignment: Object.freeze({
      kind: "assignmentStatement",
      operator: "=",
      target: name,
      value,
      span: copySpan(span),
    }),
    span,
  });
}

/** Whether `next` follows the name of a global, so that the word before it takes a protected name (V30 §38). */
function followsGlobalName(next: Token): boolean {
  return next.kind === TokenKind.Equal || next.kind === TokenKind.Colon;
}

/** `name [: type] = value` after `let` or `global`, or `null` once reported, with the declaration's messages. */
function parseDeclarationParts(
  parser: Parser,
  missingName: string,
  missingEqual: string,
): { name: Identifier; typeAnnotation: TypeAnnotation | null; value: Expression } | null {
  if (!parser.checkDeclarationName()) {
    parser.reportInsertion(parserDiagnosticCode.expectedIdentifier, missingName);
    parser.synchronizeStatement();
    return null;
  }
  const severalWords = declarationStartMessage(parser.tokens, parser.current);
  if (severalWords !== null) {
    // Only before an `as` is the first word surely the name, which may be a protected one.
    if (parser.peek(1).kind === TokenKind.KeywordAs) parser.declarationName("other");
    else parser.advance();
    parser.reportInsertion(parserDiagnosticCode.expectedEqual, severalWords);
    parser.synchronizeStatement();
    return null;
  }
  const name = parser.declarationName("other");
  let typeAnnotation: TypeAnnotation | null = null;
  if (parser.match(TokenKind.Colon)) {
    if (parser.check(TokenKind.Equal))
      parser.reportToken(parserDiagnosticCode.invalidType, EQUAL_AFTER_COLON, parser.peek());
    else typeAnnotation = parseTypeAnnotation(parser);
    // (without a right type its start value is read for its own errors)
    if (typeAnnotation === null && !parser.check(TokenKind.Equal)) {
      parser.synchronizeStatement();
      return null;
    }
  }
  if (!parser.match(TokenKind.Equal)) {
    parser.reportInsertion(
      parserDiagnosticCode.expectedEqual,
      declarationEqualMessage(parser.tokens, parser.current) ?? missingEqual,
    );
    parser.synchronizeStatement();
    return null;
  }
  parser.skipContinuationNewlines();
  const value = parser.parseRequiredExpression();
  if (value === null) {
    parser.synchronizeStatement();
    return null;
  }
  return { name, typeAnnotation, value };
}

export function* parseFunctionDeclaration(
  parser: Parser,
  globalKeyword: Token | null,
): ParseTask<FunctionDeclaration | null> {
  const keyword = parser.advance();
  if (!parser.checkDeclarationName()) {
    parser.reportInsertion(
      parserDiagnosticCode.expectedFunctionName,
      "Expected a function identifier after 'function'.",
    );
    parser.synchronizeStatement();
    return null;
  }
  const name = parser.declarationName("other");
  const parameters: FunctionParameter[] = [];
  if (parser.match(TokenKind.LeftParenthesis)) {
    parser.skipNewlines();
    if (parser.check(TokenKind.RightParenthesis)) {
      parser.reportToken(
        parserDiagnosticCode.emptyFunctionParameters,
        "Parentheses are omitted when a function has no parameters.",
        parser.peek(),
      );
    }
    while (!parser.check(TokenKind.RightParenthesis) && !parser.check(TokenKind.EndOfFile)) {
      const parameter = parseFunctionParameter(parser);
      if (parameter !== null) parameters.push(parameter);
      parser.skipNewlines();
      if (!parser.match(TokenKind.Comma)) break;
      parser.skipNewlines();
      if (parser.check(TokenKind.RightParenthesis)) {
        parser.reportInsertion(
          parserDiagnosticCode.expectedParameter,
          "Expected a function parameter after ','.",
        );
        break;
      }
    }
    if (!parser.match(TokenKind.RightParenthesis)) {
      parser.reportMissingCloser(
        parserDiagnosticCode.expectedDelimiter,
        "Expected ')' after the function parameters.",
      );
      parser.synchronizeStatement();
      return null;
    }
  }

  let returnTypeAnnotation: TypeAnnotation | null = null;
  if (parser.match(TokenKind.Colon)) {
    returnTypeAnnotation = parseTypeAnnotation(parser);
    const { current } = parser;
    parser.skipContinuationNewlines();
    const atBody = parser.check(TokenKind.LeftBrace);
    parser.current = current;
    if (returnTypeAnnotation === null && !atBody) {
      parser.synchronizeStatement();
      return null;
    }
  }
  parser.skipContinuationNewlines();
  const body = yield* parseChild(parser.parseBlock());
  if (body === null) return null;
  return Object.freeze({
    kind: "functionDeclaration",
    global: globalKeyword !== null,
    name,
    parameters: Object.freeze(parameters),
    returnTypeAnnotation,
    body,
    span: spanFrom((globalKeyword ?? keyword).span, body.span),
  });
}

/** What stands behind the type of a parameter, also behind a wrong one. */
const PARAMETER_ENDS: ReadonlySet<TokenKind> = new Set([
  TokenKind.Equal,
  TokenKind.Comma,
  TokenKind.Newline,
  TokenKind.RightParenthesis,
]);

function parseFunctionParameter(parser: Parser): FunctionParameter | null {
  if (!parser.checkDeclarationName()) {
    parser.reportInsertion(
      parserDiagnosticCode.expectedParameter,
      parser.numberWithComma() ?? "Expected a function parameter identifier.",
    );
    parser.synchronizeParameter();
    return null;
  }
  const name = parser.declarationName("other");
  let typeAnnotation: TypeAnnotation | null = null;
  let end = name.span;
  if (parser.match(TokenKind.Colon)) {
    typeAnnotation = parseTypeAnnotation(parser, "delimited");
    if (typeAnnotation === null && !PARAMETER_ENDS.has(parser.peek().kind)) {
      parser.synchronizeParameter();
      return null;
    }
    // To the type's last token, also a group's `)`.
    end = parser.previous().span;
  }
  let defaultValue: Expression | null = null;
  if (parser.match(TokenKind.Equal)) {
    parser.skipContinuationNewlines();
    // A parameter list is a `()` grouping, where a line break does not end the default.
    defaultValue = runParse(parser.withinDelimiters(parser.parseRequiredExpressionTask()));
    if (defaultValue === null) {
      parser.synchronizeParameter();
      return null;
    }
    adviseDeclaredDuration(parser, defaultValue, typeAnnotation, `'${name.name}'`);
    end = defaultValue.span;
  }
  return Object.freeze({
    kind: "functionParameter",
    name,
    typeAnnotation,
    defaultValue,
    span: spanFrom(name.span, end),
  });
}

export function parseReturnStatement(parser: Parser): ReturnStatement | null {
  const keyword = parser.advance();
  if (
    parser.check(TokenKind.Newline) ||
    parser.check(TokenKind.RightBrace) ||
    parser.check(TokenKind.EndOfFile)
  ) {
    return Object.freeze({ kind: "returnStatement", value: null, span: copySpan(keyword.span) });
  }
  const value = parser.parseRequiredExpression();
  if (value === null) {
    parser.synchronizeStatement();
    return null;
  }
  return Object.freeze({
    kind: "returnStatement",
    value,
    span: spanFrom(keyword.span, value.span),
  });
}
