import { parseChild, runParse, type ParseTask } from "../parse-continuation.js";
import type { TypeAnnotation, TypeName } from "../ast.js";
import {
  KEYWORD_TOKENS,
  RENAMED_TYPES,
  TEASESCRIPT_PROTECTED_TYPE_NAMES,
} from "../language-facts.js";
import { nearestEngineName } from "../nearest-name.js";
import { VALUE_KIND_NAMES, VALUE_KINDS } from "../values/value-kinds.js";
import { TokenKind, type Token } from "../token.js";
import type { Parser } from "./statement-parser.js";
import { parserDiagnosticCode } from "./diagnostic-codes.js";
import { isWord, spanFrom } from "./tokens.js";
import { emptyAfterIs, isEmptyWord } from "./value-after-is.js";

/**
 * How a type continues (V30 §1): a statement type ends at a newline; inside `()`, a newline may also precede `|` or
 * a postfix form; and the type of an `is` test also ends before `||`, the rejected symbolic `or` (V30 §5).
 */
type TypeContext = "statement" | "delimited" | "typeTest" | "delimitedTypeTest";

export function parseTypeAnnotation(
  parser: Parser,
  context: TypeContext = "statement",
): TypeAnnotation | null {
  return runParse(parseTypeTask(parser, context));
}

/** A type: postfix types separated by `|` (ADR 0021). A newline may always follow `|` or `(`. */
export function* parseTypeTask(
  parser: Parser,
  context: TypeContext,
): ParseTask<TypeAnnotation | null> {
  const members: TypeAnnotation[] = [];
  const first = parser.peek();
  do {
    if (members.length > 0) parser.skipContinuationNewlines();
    const member = yield* parseChild(parsePostfixTypeTask(parser, context));
    if (member === null) return null;
    members.push(member);
  } while (matchTypeOperator(parser, TokenKind.Pipe, context));
  if (members.length === 1) return members[0]!;
  return Object.freeze({
    kind: "unionType",
    members: Object.freeze(members),
    // From its first token to its last, because a group without a postfix spans only its inner type.
    span: spanFrom(first.span, parser.previous().span),
  });
}

/** A type name or a parenthesized type, followed by any number of `[]`, `set`, `dict`, and `?` in source order. */
function* parsePostfixTypeTask(
  parser: Parser,
  context: TypeContext,
): ParseTask<TypeAnnotation | null> {
  const first = parser.peek();
  let type: TypeAnnotation;
  if (parser.match(TokenKind.LeftParenthesis)) {
    const opener = parser.current - 1;
    parser.skipContinuationNewlines();
    const inner = yield* parseChild(parseTypeTask(parser, "delimited"));
    if (inner === null) return null;
    parser.skipContinuationNewlines();
    if (!parser.match(TokenKind.RightParenthesis)) {
      parser.reportMissingCloser(
        parserDiagnosticCode.expectedDelimiter,
        "Expected ')' after the grouped type.",
        opener,
      );
      return null;
    }
    type = inner;
  } else {
    let name = typeName(first);
    if (name === undefined) {
      const isEnum = isEnumName(parser, first);
      const word = isEnum
        ? enumAsType(first.lexeme)
        : first.kind === TokenKind.Identifier
          ? notAType(first.lexeme)
          : null;
      parser.reportToken(
        parserDiagnosticCode.invalidType,
        word?.message ?? `Expected a type ${SOME_TYPES}.`,
        first,
      );
      if (word?.meant === undefined || !(isEnum || isTypeWord(first))) return null;
      name = word.meant;
    }
    parser.advance();
    type = Object.freeze({ kind: "namedType", name, span: first.span });
  }
  for (;;) {
    if (matchTypeOperator(parser, TokenKind.LeftBracket, context)) {
      if (!parser.match(TokenKind.RightBracket)) {
        parser.reportInsertion(
          parserDiagnosticCode.expectedDelimiter,
          "Expected ']' in the list type.",
          parser.current - 1,
        );
        return null;
      }
      type = Object.freeze({
        kind: "listType",
        element: type,
        span: spanFrom(first.span, parser.previous().span),
      });
    } else if (matchTypeOperator(parser, TokenKind.KeywordSet, context)) {
      type = Object.freeze({
        kind: "setType",
        element: type,
        span: spanFrom(first.span, parser.previous().span),
      });
    } else if (matchTypeOperator(parser, TokenKind.Identifier, context, "dict")) {
      type = Object.freeze({
        kind: "dictType",
        element: type,
        span: spanFrom(first.span, parser.previous().span),
      });
    } else if (matchTypeOperator(parser, TokenKind.Question, context)) {
      type = Object.freeze({
        kind: "optionalType",
        value: type,
        span: spanFrom(first.span, parser.previous().span),
      });
    } else {
      return type;
    }
  }
}

/**
 * Matches `|` or a postfix type operator where the type's `context` lets it continue the type; `lexeme` is the name of
 * a contextual operator, as `dict` in `T dict`, which the lexer reads as an identifier.
 */
function matchTypeOperator(
  parser: Parser,
  kind: TokenKind,
  context: TypeContext,
  lexeme?: string,
): boolean {
  let offset = 0;
  if (context === "delimited" || context === "delimitedTypeTest") {
    while (parser.peek(offset).kind === TokenKind.Newline) offset += 1;
  }
  const token = parser.peek(offset);
  if (token.kind !== kind || (lexeme !== undefined && token.lexeme !== lexeme)) return false;
  if (
    (context === "typeTest" || context === "delimitedTypeTest") &&
    kind === TokenKind.Pipe &&
    parser.peek(offset + 1).kind === TokenKind.Pipe
  ) {
    return false;
  }
  parser.skipContinuationNewlines();
  parser.advance();
  return true;
}

/** Every kind that an annotation writes. */
const TYPE_NAMES: readonly TypeName[] = VALUE_KIND_NAMES.filter(
  (kind): kind is TypeName => VALUE_KINDS[kind].written,
);

/** Those that the lexer reads as no token of their own, as it does `speaker`, `set`, and `null` (`typeName`). */
const IDENTIFIER_TYPE_NAMES: ReadonlyMap<string, TypeName> = new Map(
  TYPE_NAMES.filter((name) => !KEYWORD_TOKENS.has(name)).map((name) => [name, name]),
);

const SOME_TYPES =
  "such as string, integer, number, boolean, duration, or a list type such as string[]";

/** The advice for a renamed type that a declaration mostly writes in another way than by its name alone. */
const RENAMED_ADVICE: ReadonlyMap<TypeName, string> = new Map([
  ["list", "Use 'list', or a list type such as string[]."],
  [
    "null",
    "Use 'is null' for a missing value and 'is not null' for a present one, and write '?' after the type of a value that may be null, as in 'string?'.",
  ],
]);

/** Our name of a type that has another in another language, which may also write it with a capital, as in `Int`. */
function renamedType(word: string): TypeName | undefined {
  return RENAMED_TYPES.get(word) ?? RENAMED_TYPES.get(word.charAt(0).toLowerCase() + word.slice(1));
}

/** Why `word` is no type, the type it was meant as, where one is known, and whether `word` is a known name of that type. */
export function notAType(word: string): {
  readonly message: string;
  readonly meant?: TypeName;
  readonly renamed?: true;
} {
  const renamed = renamedType(word);
  if (renamed !== undefined) {
    const advice = RENAMED_ADVICE.get(renamed) ?? `Use '${renamed}'.`;
    return { message: `'${word}' is not a type. ${advice}`, meant: renamed, renamed: true };
  }
  const nearest = nearestEngineName(word, TYPE_NAMES);
  const near = TYPE_NAMES.find((name) => name === nearest);
  return near === undefined
    ? { message: `'${word}' is not a type. Use a type ${SOME_TYPES}.` }
    : { message: `'${word}' is not a type. Did you mean the type '${near}'?`, meant: near };
}

/**
 * What `word` hears alone after `is` or `is not`, where it may be a value too: the comparison comes first, but for
 * `empty` and a name that other languages give a type.
 */
export function notATypeAfter(test: "is" | "is not", word: string): string {
  if (isEmptyWord(word)) return emptyAfterIs(test, word);
  const operator = test === "is" ? "==" : "!=";
  // Both examples: a variable's name in quotes compiles, and compares its spelling instead of its value.
  const compare = `use '${operator}', as in 'mood ${operator} "happy"' with a text or 'mood ${operator} favourite' with a variable.`;
  const { message, meant, renamed } = notAType(word);
  if (renamed) return `${message} To compare instead, ${compare}`;
  const type =
    meant === undefined
      ? `For a type, use one ${SOME_TYPES}.`
      : `Did you mean the type '${meant}'?`;
  return `'${test}' checks a type, and '${word}' is not one. To compare, ${compare} ${type}`;
}

/** Whether the file declares an `enum`, also below, with the name that `token` writes. */
export function isEnumName(parser: Parser, token: Token): boolean {
  const { tokens, shared } = parser;
  const names = (shared.enumNames ??= new Set(
    tokens.flatMap(({ lexeme }, index) =>
      lexeme === "enum" &&
      shared.openers[index] === undefined &&
      (index === 0 || tokens[index - 1]!.kind === TokenKind.Newline)
        ? [tokens[index + 1]!.lexeme]
        : [],
    ),
  ));
  return token.kind === TokenKind.Identifier && names.has(token.lexeme);
}

/** What an enum's name hears as a type, which is then read on as one that a script may write there. */
function enumAsType(name: string): { readonly message: string; readonly meant: TypeName } {
  return {
    message: `'${name}' is an enum. An enum as a type is planned for TeaseScript and does not work yet. For now, choose a supported type that fits the value.`,
    meant: "string",
  };
}

/** Whether `token` names a type, or is a protected earlier name of one, which no variable can have. */
export function isTypeWord(token: Token): boolean {
  return typeName(token) !== undefined || TEASESCRIPT_PROTECTED_TYPE_NAMES.includes(token.lexeme);
}

/** Whether `token` names a type here or in another language, as `int` does. */
export function namesType(token: Token): boolean {
  return isTypeWord(token) || (isWord(token) && renamedType(token.lexeme) !== undefined);
}

/** `speaker`, `set`, and `null` are keywords elsewhere. */
export function typeName(token: Token): TypeName | undefined {
  switch (token.kind) {
    case TokenKind.Identifier:
      return IDENTIFIER_TYPE_NAMES.get(token.lexeme);
    case TokenKind.KeywordSpeaker:
      return "speaker";
    case TokenKind.KeywordSet:
      return "set";
    case TokenKind.KeywordNull:
      return "null";
    default:
      return undefined;
  }
}
