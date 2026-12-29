import type { Parser } from "./statement-parser.js";
import { TokenKind, type Token } from "../token.js";
import { isWord } from "./tokens.js";

interface Example {
  readonly parts: string;
  readonly whole: string;
  readonly comma: string;
  readonly property: string;
}

const EXAMPLES = {
  list: { parts: "items of a list", whole: "list", comma: "[3., 4]", property: "[3].length" },
  set: { parts: "items of a set", whole: "set", comma: "set[3., 4]", property: "set[3].length" },
  object: {
    parts: "properties of an object",
    whole: "object",
    comma: "{ size: 3., weight: 4 }",
    property: "{ size: 3 }.size",
  },
  dict: {
    parts: "entries of a dict",
    whole: "dict",
    comma: 'dict{ "tea": 3., "cake": 4 }',
    property: 'dict{ "tea": 3 }.length',
  },
  call: {
    parts: "parts of a call",
    whole: "call",
    comma: "max(3., 4)",
    property: "toString(3).length",
  },
  media: {
    parts: "parts of a call",
    whole: "call",
    comma: 'playAudio(file: "clip.mp3", volume: 1., async: true)',
    property: 'playAudio(file: "clip.mp3", async: true).volume',
  },
} as const satisfies Readonly<Record<string, Example>>;

/** What the parser read a bracket or a brace with parts between commas as. */
export type PartGroup = keyof typeof EXAMPLES;

/** Whether the token `at` is a word right behind the `.` that ends a number. */
export function touchesDot(tokens: readonly Token[], at: number): boolean {
  const number = tokens[at - 1];
  const word = tokens[at]!;
  if (number?.kind !== TokenKind.NumberLiteral || !number.lexeme.endsWith(".")) return false;
  return isWord(word) && number.span.end.offset === word.span.start.offset;
}

/**
 * What to say of the word at the token `at`, right behind the `.` that ends a number, as in `[1, 2.length`, or `null` where
 * none stands there in the group of `opener`. It may lack a `,` before it, or the group's closer before the `.`, and the
 * script does not tell which (#9047), so that the message has an example of each and no repair.
 */
export function wordBehindDot(
  { tokens, shared }: Parser,
  opener: number | undefined,
  at: number,
): string | null {
  const group = opener === undefined ? undefined : shared.partGroups.get(opener);
  if (group === undefined || shared.openers[at] !== opener) return null;
  // (a name with its own `:` is a part of the group)
  if (!touchesDot(tokens, at) || tokens[at + 1]?.kind === TokenKind.Colon) return null;
  const number = tokens[at - 1]!.lexeme;
  const { parts, whole, comma, property }: Example = EXAMPLES[group];
  const owner = whole === "call" ? "result" : whole;
  return `The dot in '${number}${tokens[at]!.lexeme}' ends the number '${number}'. A comma separates the ${parts}, as in '${comma}'. For a property of the ${owner}, close the ${whole} before the dot, as in '${property}'.`;
}
