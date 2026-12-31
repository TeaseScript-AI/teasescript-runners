import { isLastingId, LASTING_ID_LENGTH } from "./lasting-id.js";

// A lasting ID with a sign in it that no code can have right there, as `score~k3x!m`, is read as one thing before its signs
// are scanned as code: the sign may be no character of the language, or start a text. That it is a declaration's ID shows
// in what follows it. A sign that code can have there, as in `score~k3:9m`, is the parser's to judge (`damaged-ids.ts`).

/** The signs that a declaration goes on with behind its name, by the word before the name. */
export const GOING_ON: ReadonlyMap<string, readonly string[]> = new Map([
  ["let", [":", "="]],
  ["const", [":", "="]],
  ["global", [":", "="]],
  ["function", ["(", ":", "{"]],
  ["speaker", ["{"]],
  ["enum", ["{"]],
]);

/** Past spaces and tabs: a comment, the end of the line, or a sign. */
const NEXT = /[ \t]*(?:\/[/*]|\r?\n|(.))/uy;

/** Up to a space, a tab, a line break, a comment, or a sign that a declaration goes on with. */
const SIGNS = /~((?:(?!\/[/*])[^ \t\r\n:=({])+)/uy;

/**
 * Where the damaged lasting ID ends whose `~` stands at `at`, behind the name that the word `declares` makes (`let`,
 * `function`). `null` where the text there may be code, or is an ID of digits and letters alone, right or not.
 */
export function damagedIdEnd(source: string, at: number, declares: string): number | null {
  const goingOn = GOING_ON.get(declares);
  if (goingOn === undefined) return null;
  const [text = "", signs = ""] = matchAt(SIGNS, source, at) ?? [];
  if (!/\W/u.test(signs) || !/\w/u.test(signs)) return null;
  // (no punctuation is added to five right signs; more word signs behind them stand in the ID already)
  if (isLastingId(signs.slice(0, LASTING_ID_LENGTH))) return null;
  const end = at + text.length;
  const next = matchAt(NEXT, source, end);
  return next === null || (next[1] !== undefined && !goingOn.includes(next[1])) ? null : end;
}

/** What `pattern`, a sticky one, matches in `source` at `at`. */
export function matchAt(pattern: RegExp, source: string, at: number): RegExpExecArray | null {
  pattern.lastIndex = at;
  return pattern.exec(source);
}
