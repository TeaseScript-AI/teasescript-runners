import { RESERVED_WORDS } from "../language-facts.js";
import { TokenKind, type Token } from "../token.js";
import type { Parser } from "./statement-parser.js";

/** The tokens after which a statement without a block has one value, with nothing after it that is written `name:`. */
const LONE_VALUE_STARTS: ReadonlySet<TokenKind> = new Set([
  TokenKind.Equal,
  TokenKind.PlusEqual,
  TokenKind.MinusEqual,
  TokenKind.KeywordReturn,
  TokenKind.KeywordWait,
]);

/**
 * Whether a `name:` after the compact ask whose command is the token at `command` can only be meant for the ask: the
 * ask is a statement's whole value, or starts such a value's parentheses. `false` where that is not certain, and in
 * the head of a block, whose own errors would be lost with the rest of the line. The one exception is `default:` (see
 * `mayGiveGlobalStart`).
 */
export function ownsNamesAfter(parser: Parser, command: number): boolean {
  const grouped = parser.tokens[command - 1]?.kind === TokenKind.LeftParenthesis;
  if (parser.insideDelimiters !== grouped) return false;
  const before = grouped ? parser.tokens[command - 2] : tokenBefore(parser, command);
  return before !== undefined && LONE_VALUE_STARTS.has(before.kind);
}

/** Whether a `default:` after the ask may be the start value of a `global`: after a `=` that no `let` before it has. */
export function mayGiveGlobalStart(parser: Parser, command: number): boolean {
  return (
    tokenBefore(parser, command)?.kind === TokenKind.Equal &&
    declarationOf(parser, command) !== "let"
  );
}

/**
 * Whether a `load`, a `global` or a part that `mayNameEnclosingPart` names stands right around the ask, and so may take a
 * `default:`. The neighbouring tokens do not prove it, so what the ask says there begins with "if".
 */
export function mayTakeDefault(parser: Parser, command: number): boolean {
  const isLoad = (index: number): boolean => parser.tokens[index]?.lexeme === "load";
  return (
    mayNameEnclosingPart(parser, command) ||
    isLoad(command - 1) ||
    isLoad(enclosingOpener(parser, command) - 1) ||
    (tokenBefore(parser, command)?.kind === TokenKind.Equal &&
      declarationOf(parser, command) === "global")
  );
}

/**
 * Whether a `name:` after the ask may be a property of the object, or an argument of the call or the command, right
 * around the ask.
 */
export function mayNameEnclosingPart(parser: Parser, command: number): boolean {
  if (isCalleeName(parser.tokens[command - 1])) return true;
  const opener = enclosingOpener(parser, command);
  const kind = parser.tokens[opener]?.kind;
  return (
    kind === TokenKind.LeftBrace ||
    (kind === TokenKind.LeftParenthesis && isCalleeName(parser.tokens[opener - 1]))
  );
}

/** The token before the ask; for an ask on the line after a `=`, which goes on with the statement, that `=`. */
function tokenBefore(parser: Parser, command: number): Token | undefined {
  return parser.tokens[indexBefore(parser, command)];
}

function indexBefore(parser: Parser, command: number): number {
  let index = command - 1;
  while (parser.tokens[index]?.kind === TokenKind.Newline) index -= 1;
  return parser.tokens[index]?.kind === TokenKind.Equal ? index : command - 1;
}

/** What starts the declaration whose value the ask is: the nearest `let` or `global` on its line, `null` without one. */
function declarationOf(parser: Parser, command: number): "let" | "global" | null {
  for (let index = indexBefore(parser, command); index >= 0; index -= 1) {
    const token = parser.tokens[index]!;
    if (token.kind === TokenKind.KeywordLet) return "let";
    if (token.lexeme === "global") return "global";
    if (token.kind === TokenKind.Newline) return null;
  }
  return null;
}

/** A name that a `(` calls or that is a command, and no word of a statement, such as the `switch` of `switch (...)`. */
function isCalleeName(token: Token | undefined): boolean {
  return token?.kind === TokenKind.Identifier && !Object.hasOwn(RESERVED_WORDS, token.lexeme);
}

/** The index of the innermost delimiter open at the ask, or -1 where a line break ends the ask's statement. */
function enclosingOpener(parser: Parser, command: number): number {
  if (!parser.insideDelimiters) return -1;
  let closed = 0;
  for (let index = command - 1; index >= 0; index -= 1) {
    switch (parser.tokens[index]!.kind) {
      case TokenKind.RightParenthesis:
      case TokenKind.RightBracket:
      case TokenKind.RightBrace:
      case TokenKind.InterpolationEnd:
        closed += 1;
        break;
      case TokenKind.LeftParenthesis:
      case TokenKind.LeftBracket:
      case TokenKind.LeftBrace:
      case TokenKind.InterpolationStart:
        if (closed === 0) return index;
        closed -= 1;
        break;
      default:
    }
  }
  return -1;
}

/** The one of `names` that stands with its `:` at `offset`, else `null`. */
export function askOptionAt<Name extends string>(
  parser: Parser,
  offset: number,
  names: readonly Name[],
): Name | null {
  const token = parser.peek(offset);
  if (token.kind !== TokenKind.Identifier || parser.peek(offset + 1).kind !== TokenKind.Colon)
    return null;
  return names.find((name) => name === token.lexeme) ?? null;
}
