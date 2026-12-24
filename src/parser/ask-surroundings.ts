import { RESERVED_WORDS } from "../language-facts.js";
import { TokenKind, type Token } from "../token.js";
import type { Parser } from "../parser.js";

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
  return tokenBefore(parser, command)?.kind === TokenKind.Equal && !isLetValue(parser, command);
}

/**
 * Whether a `name:` after the ask may be a property of the object, or an argument of the call or the command, right
 * around the ask.
 */
export function mayNameEnclosingPart(parser: Parser, command: number): boolean {
  if (isCalleeName(parser.tokens[command - 1])) return true;
  return namesParts(parser.tokens, enclosingOpener(parser, command));
}

/** Whether the bracket at `opener` holds parts written `name:`: the properties of an object or the arguments of a call. */
export function namesParts(tokens: readonly Token[], opener: number): boolean {
  const kind = tokens[opener]?.kind;
  return (
    kind === TokenKind.LeftBrace ||
    (kind === TokenKind.LeftParenthesis && isCalleeName(tokens[opener - 1]))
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

/** Whether the declaration whose value the ask is starts with `let`: the nearest `let` or `global` on its line. */
function isLetValue(parser: Parser, command: number): boolean {
  for (let index = indexBefore(parser, command); index >= 0; index -= 1) {
    const token = parser.tokens[index]!;
    if (token.kind === TokenKind.KeywordLet) return true;
    if (token.kind === TokenKind.Newline || token.lexeme === "global") return false;
  }
  return false;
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
