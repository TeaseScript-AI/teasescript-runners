// The class of each token and comment of a source, for an editor or a code view to colour (`classifyTokens`).

import type { Program, TypeAnnotation } from "../ast.js";
import { lex } from "../lexer.js";
import { type ParseResult } from "../parser.js";
import {
  isCommand,
  TEASESCRIPT_GRAMMAR_KEYWORDS,
  TEASESCRIPT_PROTECTED_TYPE_NAMES,
} from "../language-facts.js";
import { type SourceSpan } from "../source.js";
import { syntaxNodes, type SyntaxNode } from "../parser/syntax-nodes.js";
import { TokenKind, type Token } from "../token.js";
import type { LanguageTokenClass } from "../token-classes.js";
import { type LanguageRange, parseDocument } from "../language-tooling.js";

export interface LanguageToken {
  readonly kind: LanguageTokenClass;
  readonly span: LanguageRange;
}

/**
 * The class of every token of `text` and every comment, in source order, for an editor or a code view to colour. `text`
 * is lexed as `parsed`, its parse, read it, by default the parse editor help and formatting share, so a `/` the parser
 * read as a regex starts one (V30 §8). A word's class comes from the language facts: a grammar keyword (V30 §38) is a
 * `keyword`, a protected type name a `type`, and a command or an ask that the parser reads by name (`COMMANDS`) a
 * `command`; a built-in function or engine reference, such as `round`, `pi`, or `player`, is a `name`, as the themes
 * have no colour of their own for it. A word in a written type is a `type`, a message mode, skip word, or `instant`
 * where the parse read it so a `keyword`, and a unit, a word after `.`, and a word before `:`, a key, a named
 * argument's label, or a declared name, are `name`s. A source with errors still has a class for every token the lexer
 * reads. Whitespace and line breaks have none.
 */
export function classifyTokens(
  text: string,
  parsed: ParseResult = parseDocument(text),
): readonly LanguageToken[] {
  const { tokens, comments } = lex(text, parsed.regexStarts);
  const { types, modifiers } = syntaxReadings(parsed.program);
  const classified: LanguageToken[] = [];
  let comment = 0;
  // The written types that start at or before the token, and the furthest end among them.
  let type = 0;
  let typeEnd = -1;
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index]!;
    const start = token.span.start.offset;
    // Comments lie between tokens; only a block comment's line breaks are tokens, inside it.
    while (comment < comments.length && comments[comment]!.start.offset < start)
      classified.push(Object.freeze({ kind: "comment", span: comments[comment++]! }));
    while (type < types.length && types[type]!.start.offset <= start)
      typeEnd = Math.max(typeEnd, types[type++]!.end.offset);
    const kind = modifiers.has(start)
      ? "keyword"
      : tokenClass(token, tokens[index - 1], tokens[index + 1], start < typeEnd);
    if (kind !== null) classified.push(Object.freeze({ kind, span: token.span }));
  }
  return Object.freeze(classified);
}

const GRAMMAR_KEYWORDS: ReadonlySet<string> = new Set(TEASESCRIPT_GRAMMAR_KEYWORDS);
const TYPE_NAMES: ReadonlySet<string> = new Set(TEASESCRIPT_PROTECTED_TYPE_NAMES);

/** The symbols that group and separate; the other symbols are operators. */
const PUNCTUATION: ReadonlySet<TokenKind> = new Set([
  TokenKind.LeftBrace,
  TokenKind.RightBrace,
  TokenKind.LeftBracket,
  TokenKind.RightBracket,
  TokenKind.LeftParenthesis,
  TokenKind.RightParenthesis,
  TokenKind.Colon,
  TokenKind.Comma,
  TokenKind.Dot,
  TokenKind.Question,
  TokenKind.Pipe,
]);

function tokenClass(
  token: Token,
  previous: Token | undefined,
  next: Token | undefined,
  inType: boolean,
): LanguageTokenClass | null {
  // A property, a method, a key, or a label in `name:` is no protected name.
  const named = previous?.kind === TokenKind.Dot || next?.kind === TokenKind.Colon;
  switch (token.kind) {
    case TokenKind.Newline:
    case TokenKind.EndOfFile:
      return null;
    case TokenKind.Identifier: {
      if (named) return "name";
      if (inType || TYPE_NAMES.has(token.lexeme)) return "type";
      if (GRAMMAR_KEYWORDS.has(token.lexeme)) return "keyword";
      return isCommand(token.lexeme) ? "command" : "name";
    }
    case TokenKind.NumberLiteral:
      return "number";
    case TokenKind.StringStart:
    case TokenKind.StringText:
    case TokenKind.StringEnd:
      return "string";
    case TokenKind.InterpolationStart:
    case TokenKind.InterpolationEnd:
      return "interpolation";
    case TokenKind.RegexLiteral:
      return "regex";
  }
  if (!token.kind.startsWith("keyword"))
    return PUNCTUATION.has(token.kind) ? "punctuation" : "operator";
  if (named) return "name";
  // In a written type `set`, `speaker`, and `null` name types.
  return inType ? "type" : "keyword";
}

/** The kinds of written type, whose every word names a type. */
const TYPE_ANNOTATION_KINDS = {
  namedType: true,
  listType: true,
  setType: true,
  dictType: true,
  optionalType: true,
  unionType: true,
} satisfies Record<TypeAnnotation["kind"], true>;

/**
 * Where the parse read words for what they are there: the written types, by start, and the start of every message mode,
 * skip word, and `instant` it read as one.
 */
function syntaxReadings(program: Program): {
  readonly types: readonly SourceSpan[];
  readonly modifiers: ReadonlySet<number>;
} {
  const types: SourceSpan[] = [];
  const modifiers = new Set<number>();
  const isType = (node: SyntaxNode): boolean =>
    typeof node.kind === "string" && Object.hasOwn(TYPE_ANNOTATION_KINDS, node.kind);
  // A written type's parts are not read apart.
  for (const node of syntaxNodes(program.statements, (node) => !isType(node))) {
    // EVIDENCE: the parser's syntax tree holds plain nodes, arrays, and values, and a node's spans are SourceSpans.
    const record = node as {
      readonly span?: SourceSpan;
      readonly presentation?: { readonly span: SourceSpan } | null;
      readonly skipPolicySpan?: SourceSpan | null;
      readonly instantSpan?: SourceSpan | null;
    };
    if (isType(node)) {
      if (record.span !== undefined) types.push(record.span);
      continue;
    }
    // A presentation, of a `say` or an ask's question, starts with its mode word.
    for (const span of [record.presentation?.span, record.skipPolicySpan, record.instantSpan])
      if (span !== undefined && span !== null) modifiers.add(span.start.offset);
  }
  types.sort((left, right) => left.start.offset - right.start.offset);
  return { types, modifiers };
}
