import { behindLastingId } from "./lasting-id.js";

// A lasting ID with a sign in it that no code can have right there, as `score~k3x!m`, is read as one thing before its signs
// are scanned as code: the sign may be no character of the language, or start a text. That it is a declaration's ID shows
// in what follows it. A sign that code can have there, as in `score~k3:9m`, is the parser's to judge (`damaged-ids.ts`).

const VARIABLE = /[ \t]*(?:[:=]|\/[/*]|\r?\n)/uy;
/** How a declaration goes on behind its name, by the word before the name. */
const GOING_ON: ReadonlyMap<string, RegExp> = new Map([
  ["let", VARIABLE],
  ["const", VARIABLE],
  ["global", VARIABLE],
  ["function", /[ \t]*(?:[(:{]|\/[/*]|\r?\n)/uy],
  ["speaker", /[ \t]*(?:\{|\/[/*]|\r?\n)/uy],
]);

/** Up to a space, a tab, a line break, a comment, or a sign that a declaration goes on with. */
const SIGNS = /~((?:(?!\/[/*])[^ \t\r\n:=({])+)/uy;
/** Behind a sign that ends its line, or has only a comment after it. */
const LINE_END = /[ \t]*(?:\/[/*]|\r?\n|$)/uy;

/**
 * Where the damaged lasting ID ends whose `~` stands at `at`, behind the name that the word `declares` makes (`let`,
 * `function`). `null` where the text there may be code, or is an ID of digits and letters alone, right or not.
 */
export function damagedIdEnd(source: string, at: number, declares: string): number | null {
  const goingOn = GOING_ON.get(declares);
  if (goingOn === undefined) return null;
  const [text = "", signs = ""] = matchAt(SIGNS, source, at) ?? [];
  if (!/\W/u.test(signs) || !/\w/u.test(signs)) return null;
  const end = at + text.length;
  // (behind a whole ID, another word is another thing, as in `let a~k3x9m,b`, and each `}` at the end of the line a brace)
  const rest = behindLastingId(signs) ?? "";
  if (/\w/u.test(rest) || (/^\}+$/u.test(rest) && matchAt(LINE_END, source, end) !== null))
    return null;
  return matchAt(goingOn, source, end) === null ? null : end;
}

/** What `pattern`, a sticky one, matches in `source` at `at`. */
export function matchAt(pattern: RegExp, source: string, at: number): RegExpExecArray | null {
  pattern.lastIndex = at;
  return pattern.exec(source);
}
