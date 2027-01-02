import { parseChild, runParse, type ParseTask } from "../parse-continuation.js";
import type { TypeAnnotation, TypeName } from "../ast.js";
import {
  KEYWORD_TOKENS,
  RENAMED_TYPES,
  TEASESCRIPT_PROTECTED_TYPE_NAMES,
} from "../language-facts.js";
import { nearestEngineName } from "../nearest-name.js";
import { annotationText } from "../values/type-text.js";
import { VALUE_KIND_NAMES, VALUE_KINDS } from "../values/value-kinds.js";
import { TokenKind, type Token } from "../token.js";
import type { Parser } from "./statement-parser.js";
import { parserDiagnosticCode } from "./diagnostic-codes.js";
import { isWord, spanFrom } from "./tokens.js";
import { emptyAfterIs, isEmptyWord } from "./value-after-is.js";

/**
 * How a type continues (V30 §1): a statement type ends at a newline; inside brackets, a newline may also precede `|` or
 * `?`; and the type of an `is` test also ends before `||`, the rejected symbolic `or` (V30 §5).
 */
export type TypeContext = "statement" | "delimited" | "typeTest" | "delimitedTypeTest";

/** What the reading of one written type met, all of its parts included. */
interface Reading {
  /** A collection in the spelling before ADR 0029: `T[]`, `T set` or `T dict`. */
  old: boolean;
  /** An error left out or guessed a part, so the type that was read is not the one that was written. */
  partial: boolean;
  /** A union or `null` stands in it: V30 allows it, but the type checker may not cover it yet (`TSC014`, `TSV075`). */
  unsure: boolean;
}

export function parseTypeAnnotation(
  parser: Parser,
  context: TypeContext = "statement",
): TypeAnnotation | null {
  return runParse(parseTypeTask(parser, context));
}

/**
 * A whole written type; in the old spelling it is one error, which names the new one (ADR 0029 decision 1). It writes
 * the whole type anew only where that is sure to compile, because a fix must be right for the script it is given to.
 */
export function* parseTypeTask(
  parser: Parser,
  context: TypeContext,
): ParseTask<TypeAnnotation | null> {
  const first = parser.peek();
  const reading: Reading = { old: false, partial: false, unsure: false };
  const type = yield* parseChild(parseUnionTask(parser, context, reading));
  if (type !== null && reading.old && !reading.partial)
    parser.reportSpan(
      parserDiagnosticCode.invalidType,
      reading.unsure ? `${HELD_RULE}, ${HELD_EXAMPLES}.` : oldSpelling(type),
      spanFrom(first.span, parser.previous().span),
    );
  return type;
}

const HELD_RULE = "The type of what a list, set or dict holds stands in brackets after that word";
const HELD_EXAMPLES = "as in 'list[string]', 'set[string]' or 'dict[string, integer]'";

function oldSpelling(type: TypeAnnotation): string {
  const written = `Write this type as '${annotationText(type)}'`;
  // `list[]` may also be the new spelling with the type forgotten.
  if (type.kind === "listType" && type.element.kind === "namedType") {
    const { name } = type.element;
    if (isCollection(name))
      return `${written} for a list of ${name}s. A bare '${name}' means a ${name} of any values.`;
  }
  return `${written}. ${HELD_RULE}.`;
}

/** Types separated by `|` (ADR 0021). A newline may always follow `|`, `(`, `[` or a comma. */
function* parseUnionTask(
  parser: Parser,
  context: TypeContext,
  reading: Reading,
): ParseTask<TypeAnnotation | null> {
  const members: TypeAnnotation[] = [];
  const first = parser.peek();
  do {
    if (members.length > 0) parser.skipContinuationNewlines();
    const member = yield* parseChild(parseMemberTask(parser, context, reading));
    if (member === null) return null;
    members.push(member);
  } while (matchTypeOperator(parser, TokenKind.Pipe, context));
  if (members.length === 1) return members[0]!;
  reading.unsure = true;
  return Object.freeze({
    kind: "unionType",
    members: Object.freeze(members),
    // From its first token to its last, because a group without a `?` spans only its inner type.
    span: spanFrom(first.span, parser.previous().span),
  });
}

/** One type of a union, with the `?` and the old suffixes behind it. */
function* parseMemberTask(
  parser: Parser,
  context: TypeContext,
  reading: Reading,
): ParseTask<TypeAnnotation | null> {
  const first = parser.peek();
  let type = yield* parseChild(
    parser.check(TokenKind.LeftParenthesis)
      ? parseGroupTask(parser, reading)
      : parseNamedTask(parser, context, reading),
  );
  while (type !== null) {
    if (matchTypeOperator(parser, TokenKind.Question, context)) {
      type = Object.freeze({
        kind: "optionalType",
        value: type,
        span: spanFrom(first.span, parser.previous().span),
      });
      continue;
    }
    if (atHeldTypes(parser, context)) {
      parser.skipContinuationNewlines();
      parser.reportToken(
        parserDiagnosticCode.invalidType,
        "Only 'list', 'set' and 'dict' take a type in brackets, as in 'list[string]'.",
        parser.peek(),
      );
      return null;
    }
    const suffix = matchOldSuffix(parser, context);
    if (suffix === null) return type;
    reading.old = true;
    type = Object.freeze({
      kind: `${suffix}Type`,
      element: type,
      span: spanFrom(first.span, parser.previous().span),
    });
  }
  return null;
}

/** A type in parentheses. */
function* parseGroupTask(parser: Parser, reading: Reading): ParseTask<TypeAnnotation | null> {
  const opener = parser.current;
  parser.advance();
  parser.skipContinuationNewlines();
  const type = yield* parseChild(parseUnionTask(parser, "delimited", reading));
  if (type === null) return null;
  parser.skipContinuationNewlines();
  if (parser.match(TokenKind.RightParenthesis)) return type;
  parser.reportMissingCloser(
    parserDiagnosticCode.expectedDelimiter,
    "Expected ')' after the grouped type.",
    opener,
  );
  return null;
}

/** A type's name, with what a collection holds in brackets behind it. */
function* parseNamedTask(
  parser: Parser,
  context: TypeContext,
  reading: Reading,
): ParseTask<TypeAnnotation | null> {
  const first = parser.peek();
  const name = typeName(first) ?? misnamedType(parser, first);
  if (name === undefined) return null;
  reading.partial ||= typeName(first) === undefined;
  reading.unsure ||= name === "null";
  parser.advance();
  if (!isCollection(name) || !atHeldTypes(parser, context))
    return Object.freeze({ kind: "namedType", name, span: first.span });
  const closer = parser.closerOf(parser.current + typeOperatorOffset(parser, context));
  const element = yield* parseChild(parseHeldTask(parser, name, reading));
  if (element === null) {
    // What stands behind the brackets, such as the block of an `if`, is read on.
    if (closer !== undefined) parser.current = closer + 1;
    return null;
  }
  return Object.freeze({
    kind: `${name}Type`,
    element,
    span: spanFrom(first.span, parser.previous().span),
  });
}

/** Reports a word that is no type's name, and gives the type it is read on as where no script can mean it otherwise. */
function misnamedType(parser: Parser, token: Token): TypeName | undefined {
  const isEnum = isEnumName(parser, token);
  const word = isEnum
    ? enumAsType(token.lexeme)
    : token.kind === TokenKind.Identifier
      ? notAType(token.lexeme)
      : null;
  parser.reportToken(
    parserDiagnosticCode.invalidType,
    word?.message ?? `Expected a type ${SOME_TYPES}.`,
    token,
  );
  return isEnum || isTypeWord(token) ? word?.meant : undefined;
}

type Collection = "list" | "set" | "dict";

function isCollection(name: TypeName): name is Collection {
  return name === "list" || name === "set" || name === "dict";
}

/** Whether brackets with a type in them follow; empty ones are the old spelling of a list. */
function atHeldTypes(parser: Parser, context: TypeContext): boolean {
  const offset = typeOperatorOffset(parser, context);
  return (
    parser.peek(offset).kind === TokenKind.LeftBracket &&
    parser.peek(offset + 1).kind !== TokenKind.RightBracket
  );
}

/**
 * What a collection holds, in its brackets: one type, and before it the keys' type of a dict (ADR 0029 decisions 1 and
 * 2). Other types there are an error, whose example is a fixed one: no union of them is sure to be a right type.
 */
function* parseHeldTask(
  parser: Parser,
  collection: Collection,
  reading: Reading,
): ParseTask<TypeAnnotation | null> {
  parser.skipContinuationNewlines();
  const opener = parser.current;
  const types: TypeAnnotation[] = [];
  do {
    parser.advance();
    parser.skipContinuationNewlines();
    const type = yield* parseChild(parseUnionTask(parser, "delimited", reading));
    if (type === null) return null;
    types.push(type);
    parser.skipContinuationNewlines();
  } while (parser.check(TokenKind.Comma));
  if (!parser.match(TokenKind.RightBracket)) {
    parser.reportMissingCloser(
      parserDiagnosticCode.expectedDelimiter,
      collection === "dict" && types.length === 1
        ? "Expected a comma and the type of the dict's values, as in 'dict[string, integer]'."
        : `Expected ']' after what the ${collection} holds.`,
      opener,
    );
    return null;
  }
  const problem = heldProblem(collection, types);
  if (problem !== null) {
    reading.partial = true;
    parser.reportSpan(
      parserDiagnosticCode.invalidType,
      problem,
      spanFrom(parser.tokens[opener]!.span, parser.previous().span),
    );
  }
  return types.at(-1)!;
}

function heldProblem(collection: Collection, types: readonly TypeAnnotation[]): string | null {
  const several = "For values of several types, write '|' between them, as in";
  if (collection !== "dict")
    return types.length === 1
      ? null
      : `A ${collection} has one type in its brackets. ${several} '${collection}[integer | string]'.`;
  if (types.length !== 2)
    return `A dict has two types in its brackets, of its keys and of its values, as in 'dict[string, integer]'. ${several} 'dict[string, integer | string]'.`;
  const [key] = types;
  return key!.kind === "namedType" && key!.name === "string"
    ? null
    : "The keys of a dict are text, so its first type is 'string', as in 'dict[string, integer]'. Keys of other types are planned for TeaseScript and do not work yet.";
}

/** The collection that `[]`, `set` or `dict` behind a type made before ADR 0029. */
function matchOldSuffix(parser: Parser, context: TypeContext): Collection | null {
  if (matchTypeOperator(parser, TokenKind.KeywordSet, context)) return "set";
  if (matchTypeOperator(parser, TokenKind.Identifier, context, "dict")) return "dict";
  if (!matchTypeOperator(parser, TokenKind.LeftBracket, context)) return null;
  parser.advance();
  return "list";
}

/** How many newlines stand before the token that may continue a type here. */
function typeOperatorOffset(parser: Parser, context: TypeContext): number {
  let offset = 0;
  if (context === "delimited" || context === "delimitedTypeTest")
    while (parser.peek(offset).kind === TokenKind.Newline) offset += 1;
  return offset;
}

/**
 * Matches `|`, `?` or an old suffix where the type's `context` lets it continue the type; `lexeme` is the name of
 * a contextual operator, as `dict` in `T dict`, which the lexer reads as an identifier.
 */
function matchTypeOperator(
  parser: Parser,
  kind: TokenKind,
  context: TypeContext,
  lexeme?: string,
): boolean {
  const offset = typeOperatorOffset(parser, context);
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
  "such as string, integer, number, boolean, duration, or a list type such as list[string]";

/** The advice for a renamed type that a declaration mostly writes in another way than by its name alone. */
const RENAMED_ADVICE: ReadonlyMap<TypeName, string> = new Map([
  ["list", "Use 'list', or a list type such as list[string]."],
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

/** Whether the name `word` names a type here or in another language, so that it is meant as one, not as a variable. */
export function isNameOfType(word: string): boolean {
  return (
    IDENTIFIER_TYPE_NAMES.has(word) ||
    TEASESCRIPT_PROTECTED_TYPE_NAMES.includes(word) ||
    renamedType(word) !== undefined
  );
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
