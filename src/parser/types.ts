import { parseChild, runParse, type ParseTask } from "../parse-continuation.js";
import type { TypeAnnotation, TypeName } from "../ast.js";
import {
  CORE_RUNTIME_BUILTINS,
  KEYWORD_TOKENS,
  RENAMED_TYPES,
  TEASESCRIPT_PROTECTED_TYPE_NAMES,
} from "../language-facts.js";
import { nearestEngineName } from "../nearest-name.js";
import type { SourceSpan } from "../source.js";
import { annotationText } from "../values/type-text.js";
import { VALUE_KIND_NAMES, VALUE_KINDS } from "../values/value-kinds.js";
import { TokenKind, type Token } from "../token.js";
import type { Parser } from "./statement-parser.js";
import { parserDiagnosticCode } from "./diagnostic-codes.js";
import { CLOSING_TOKENS, isWord, spanFrom } from "./tokens.js";
import { emptyAfterIs, isEmptyWord } from "./value-after-is.js";

/**
 * How a type continues (V30 §1): a statement type ends at a newline; inside brackets, a newline may also precede `|` or
 * `?`; and the type of an `is` test also ends before `||`, the rejected symbolic `or` (V30 §5).
 */
export type TypeContext = "statement" | "delimited" | "typeTest" | "delimitedTypeTest";

/** One written type as it was read. */
export interface TypeReading extends Readonly<Met> {
  /** The type, or `null` where a part of it is missing or wrong, which each has its error: nothing is made up for it. */
  readonly type: TypeAnnotation | null;
  /** From its first token to its last, a `)` too. */
  readonly span: SourceSpan;
}

/** What the reading of a type met, all of its parts included. */
interface Met {
  /** A collection in the spelling before ADR 0029: `T[]`, `T set` or `T dict`. */
  old: boolean;
  /** A word that names a type and can be no value, as `integer` (`isOnlyType`). */
  typeOnly: boolean;
  /** Something that no type holds, as the `1` of `set[1,]`. */
  strange: boolean;
  /** The first word that is no type's name, where each fault is such a word. */
  misnamed: Token | null;
  /** Whether there is a fault of another kind. */
  broken: boolean;
}

export function parseTypeAnnotation(
  parser: Parser,
  context: TypeContext = "statement",
): TypeAnnotation | null {
  const reading = runParse(readTypeTask(parser, context));
  tellOldSpelling(parser, reading);
  return reading.type;
}

/**
 * Reads a whole written type. A wrong part gets its error, and the rest is read on behind it, so that what stands behind
 * the type keeps its meaning. What reads the type tells the old spelling (`tellOldSpelling`).
 */
export function* readTypeTask(parser: Parser, context: TypeContext): ParseTask<TypeReading> {
  const first = parser.peek();
  const met: Met = { old: false, typeOnly: false, strange: false, misnamed: null, broken: false };
  const start = parser.current;
  const type = yield* parseChild(readUnion(parser, context, met));
  const last = parser.current === start ? first : parser.previous();
  return Object.freeze({ ...met, type, span: spanFrom(first.span, last.span) });
}

const HELD_RULE =
  "What a list, set or dict holds stands in brackets after that word, as in 'list[string]', 'set[string]' or 'dict[string, integer]'.";

/**
 * Tells a type in the spelling before ADR 0029 how it is written now: one error over all of it. With `guidance` the same
 * words may also be a value. The type itself is written anew only where the compiler proves that (`repairOldType` in
 * `blocks.ts`).
 */
export function tellOldSpelling(
  parser: Parser,
  { type, old, span }: TypeReading,
  guidance = "",
): void {
  if (!old) return;
  // `list[]` may also be the new spelling with the type forgotten.
  const held = type?.kind === "listType" ? type.element : null;
  const bare = held?.kind === "namedType" && isCollection(held.name) ? held.name : null;
  const now =
    bare === null
      ? ""
      : ` A list of ${bare}s is 'list[${bare}]', and a bare '${bare}' means a ${bare} of any values.`;
  const error = parser.reportSpan(
    parserDiagnosticCode.invalidType,
    `${HELD_RULE}${now}${guidance}`,
    span,
  );
  if (type !== null && guidance === "") parser.shared.oldTypes.set(error, annotationText(type));
}

/** Types separated by `|` (ADR 0021). A newline may always follow `|`, `(`, `[` or a comma. */
function* readUnion(
  parser: Parser,
  context: TypeContext,
  met: Met,
): ParseTask<TypeAnnotation | null> {
  const members: TypeAnnotation[] = [];
  const first = parser.peek();
  let count = 0;
  do {
    if (count > 0) parser.skipContinuationNewlines();
    count += 1;
    const member = yield* parseChild(readMember(parser, context, met));
    if (member !== null) members.push(member);
  } while (matchTypeOperator(parser, TokenKind.Pipe, context));
  if (members.length < count) return null;
  if (count === 1) return members[0]!;
  return Object.freeze({
    kind: "unionType",
    members: Object.freeze(members),
    // From its first token to its last, because a group without a `?` spans only its inner type.
    span: spanFrom(first.span, parser.previous().span),
  });
}

/** One type of a union, with the `?` and the old suffixes behind it, also behind a wrong one. */
function* readMember(
  parser: Parser,
  context: TypeContext,
  met: Met,
): ParseTask<TypeAnnotation | null> {
  const first = parser.peek();
  let type = yield* parseChild(
    parser.check(TokenKind.LeftParenthesis)
      ? readGroup(parser, met)
      : readNamed(parser, context, met),
  );
  for (;;) {
    if (matchTypeOperator(parser, TokenKind.Question, context)) {
      type &&= Object.freeze({
        kind: "optionalType",
        value: type,
        span: spanFrom(first.span, parser.previous().span),
      });
      continue;
    }
    if (atHeldTypes(parser, context)) {
      parser.skipContinuationNewlines();
      const closer = parser.certainCloser(parser.current);
      if (type !== null)
        refuse(
          parser,
          met,
          "Only 'list', 'set' and 'dict' take a type in brackets, as in 'list[string]'.",
        );
      type = null;
      met.broken = true;
      if (closer === undefined) return null;
      parser.current = closer + 1;
      continue;
    }
    const suffix = matchOldSuffix(parser, context);
    if (suffix === null) return type;
    met.old = true;
    type &&= Object.freeze({
      kind: `${suffix}Type`,
      element: type,
      span: spanFrom(first.span, parser.previous().span),
    });
  }
}

/** A type in parentheses. */
function* readGroup(parser: Parser, met: Met): ParseTask<TypeAnnotation | null> {
  const opener = parser.current;
  parser.advance();
  parser.skipContinuationNewlines();
  const type = yield* parseChild(readUnion(parser, "delimited", met));
  return endBrackets(parser, met, opener, TokenKind.RightParenthesis, type !== null, {
    lacking: "Expected ')' after the grouped type.",
    strange: "Parentheses in a type hold types with '|' between them, as in '(integer | string)?'.",
  })
    ? type
    : null;
}

/** A type's name, with what a collection holds in brackets behind it. */
function* readNamed(
  parser: Parser,
  context: TypeContext,
  met: Met,
): ParseTask<TypeAnnotation | null> {
  const first = parser.peek();
  const name = typeName(first);
  met.typeOnly ||= isOnlyType(parser);
  if (name === undefined) {
    refuseName(parser, met, first);
    return null;
  }
  parser.advance();
  if (!isCollection(name) || !atHeldTypes(parser, context))
    return Object.freeze({ kind: "namedType", name, span: first.span });
  const element = yield* parseChild(readHeld(parser, name, met));
  return (
    element &&
    Object.freeze({
      kind: `${name}Type`,
      element,
      span: spanFrom(first.span, parser.previous().span),
    })
  );
}

/** Reports the token here that names no type, which is read past where it is a word, or that none stands here. */
function refuseName(parser: Parser, met: Met, token: Token): void {
  if (token.kind === TokenKind.Identifier) {
    const { message } = misnaming(parser, token);
    met.misnamed ??= token;
    parser.reportToken(parserDiagnosticCode.invalidType, message, token);
    parser.advance();
    return;
  }
  const message = `Expected a type ${SOME_TYPES}.`;
  met.broken = true;
  // (`||` is the `or` of other languages)
  const doubled = token.kind === TokenKind.Pipe && parser.previous().kind === TokenKind.Pipe;
  met.strange ||= doubled || !AROUND_A_TYPE.has(token.kind);
  // What is missing is told where it belongs, in its own line.
  if (AROUND_A_TYPE.has(token.kind) || BEHIND_A_TYPE.has(token.kind) || parser.atStatementStart())
    parser.reportMissingCloser(parserDiagnosticCode.invalidType, message);
  else parser.reportToken(parserDiagnosticCode.invalidType, message, token);
}

/** What may stand before or behind a type inside another one. */
const AROUND_A_TYPE: ReadonlySet<TokenKind> = new Set([
  ...CLOSING_TOKENS,
  TokenKind.Comma,
  TokenKind.Pipe,
  TokenKind.Question,
  TokenKind.Newline,
  TokenKind.EndOfFile,
]);

/** What stands behind a whole one: a start value or a block. */
const BEHIND_A_TYPE: ReadonlySet<TokenKind> = new Set([TokenKind.Equal, TokenKind.LeftBrace]);

type Collection = "list" | "set" | "dict";

function isCollection(name: TypeName): name is Collection {
  return name === "list" || name === "set" || name === "dict";
}

/** Reports that the token here stands wrong in a type. */
function refuse(parser: Parser, met: Met, message: string): void {
  met.broken = true;
  parser.reportToken(parserDiagnosticCode.invalidType, message, parser.peek());
}

/**
 * Ends the brackets of a type at their closer, past whatever else they hold, and tells whether all of them was right.
 * `right` says so of the part read, which else has its error. Without a closer that is surely theirs, what stands here
 * may belong to what is around the type.
 */
function endBrackets(
  parser: Parser,
  met: Met,
  opener: number,
  kind: TokenKind,
  right: boolean,
  message: { readonly lacking: string; readonly strange: string },
): boolean {
  parser.skipContinuationNewlines();
  if (parser.match(kind)) return right;
  const closer = parser.certainCloser(opener);
  met.strange ||= !AROUND_A_TYPE.has(parser.peek().kind);
  met.broken = true;
  if (closer !== undefined) {
    if (right) refuse(parser, met, message.strange);
    parser.current = closer + 1;
  } else if (right)
    parser.reportMissingCloser(parserDiagnosticCode.expectedDelimiter, message.lacking, opener);
  else parser.returnToLineEnd();
  return false;
}

/** Whether brackets with something in them follow; empty ones are the old spelling of a list. */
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
function* readHeld(
  parser: Parser,
  collection: Collection,
  met: Met,
): ParseTask<TypeAnnotation | null> {
  parser.skipContinuationNewlines();
  const opener = parser.current;
  const closes = parser.certainCloser(opener) !== undefined;
  const types: (TypeAnnotation | null)[] = [];
  do {
    parser.advance();
    parser.skipContinuationNewlines();
    types.push(yield* parseChild(readUnion(parser, "delimited", met)));
    parser.skipContinuationNewlines();
  } while (
    parser.check(TokenKind.Comma) &&
    // (without the closer, a comma may stand before the next parameter)
    (closes || (!types.includes(null) && !parser.atNamedPartAfterComma()))
  );
  const right = !types.includes(null);
  const lacksValues = collection === "dict" && types.length === 1;
  const problem = heldProblem(collection, types);
  if (
    !endBrackets(parser, met, opener, TokenKind.RightBracket, right, {
      lacking: lacksValues ? DICT_VALUES : `Expected ']' after what the ${collection} holds.`,
      strange: lacksValues
        ? DICT_VALUES
        : (problem ?? heldProblem(collection, [null, null, null])!),
    })
  )
    return null;
  if (problem === null) return types.at(-1)!;
  met.broken = true;
  parser.reportSpan(
    parserDiagnosticCode.invalidType,
    problem,
    spanFrom(parser.tokens[opener]!.span, parser.previous().span),
  );
  return null;
}

const DICT_VALUES =
  "Expected a comma and the type of the dict's values, as in 'dict[string, integer]'.";

function heldProblem(
  collection: Collection,
  types: readonly (TypeAnnotation | null)[],
): string | null {
  const several = "For values of several types, write '|' between them, as in";
  if (collection !== "dict")
    return types.length === 1
      ? null
      : `A ${collection} has one type in its brackets. ${several} '${collection}[integer | string]'.`;
  if (types.length !== 2)
    return `A dict has two types in its brackets, of its keys and of its values, as in 'dict[string, integer]'. ${several} 'dict[string, integer | string]'.`;
  const [key] = types;
  return key?.kind === "namedType" && key.name === "string"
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
function notAType(word: string): {
  readonly message: string;
  readonly meant?: TypeName;
  readonly known?: true;
} {
  const renamed = renamedType(word);
  if (renamed !== undefined) {
    const advice = RENAMED_ADVICE.get(renamed) ?? `Use '${renamed}'.`;
    return { message: `'${word}' is not a type. ${advice}`, meant: renamed, known: true };
  }
  const nearest = nearestEngineName(word, TYPE_NAMES);
  const near = TYPE_NAMES.find((name) => name === nearest);
  return near === undefined
    ? { message: `'${word}' is not a type. Use a type ${SOME_TYPES}.` }
    : { message: `'${word}' is not a type. Did you mean the type '${near}'?`, meant: near };
}

/**
 * What a name hears after `is` or `is not` that is no type's, where it may be a value's too: the comparison comes first,
 * but for `empty`, an enum and a name that other languages give a type.
 */
export function notATypeAfter(parser: Parser, test: "is" | "is not", token: Token): string {
  const word = token.lexeme;
  if (isEmptyWord(word)) return emptyAfterIs(test, word);
  const operator = test === "is" ? "==" : "!=";
  // Both examples: a variable's name in quotes compiles, and compares its spelling instead of its value.
  const compare = `use '${operator}', as in 'mood ${operator} "happy"' with a text or 'mood ${operator} favourite' with a variable.`;
  const { message, meant, known } = misnaming(parser, token);
  if (known) return `${message} To compare instead, ${compare}`;
  const type =
    meant === undefined
      ? `For a type, use one ${SOME_TYPES}.`
      : `Did you mean the type '${meant}'?`;
  return `'${test}' checks a type, and '${word}' is not one. To compare, ${compare} ${type}`;
}

/** What is known of a word that is no type's name: `known` tells an enum and another name of a type from a slip. */
export function misnaming(
  parser: Parser,
  token: Token,
): { readonly message: string; readonly meant?: TypeName; readonly known?: true } {
  return isEnumName(parser, token) ? enumAsType(token.lexeme) : notAType(token.lexeme);
}

/** Whether the file declares an `enum`, also below, with the name that `token` writes. */
function isEnumName(parser: Parser, token: Token): boolean {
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

/** What an enum's name hears as a type. */
function enumAsType(name: string): { readonly message: string; readonly known: true } {
  return {
    message: `'${name}' is an enum. An enum as a type is planned for TeaseScript and does not work yet. For now, choose a supported type that fits the value.`,
    known: true,
  };
}

/**
 * Whether the name here can only be a type's: a protected one that starts no value, as `script` does in
 * `script("next.tease")` and `dict` in `dict{}`. `null`, `set` and `speaker` are values too.
 */
function isOnlyType(parser: Parser): boolean {
  const { kind, lexeme } = parser.peek();
  if (kind !== TokenKind.Identifier || !TEASESCRIPT_PROTECTED_TYPE_NAMES.includes(lexeme))
    return false;
  const behind = parser.peek(1).kind;
  return !(
    (lexeme === "dict" && behind === TokenKind.LeftBrace) ||
    (behind === TokenKind.LeftParenthesis && CALLED.has(lexeme))
  );
}

const CALLED: ReadonlySet<string> = new Set(CORE_RUNTIME_BUILTINS);

/** Whether `token` names a type, or is a protected earlier name of one, which no variable can have. */
function isTypeWord(token: Token): boolean {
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
