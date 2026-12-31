import { isLastingId } from "./lasting-id.js";
import { isTypeName } from "./parser/types.js";

// A lasting ID with a wrong sign in it, as `score~k3x!m`, is read as one thing before its signs are scanned as code: the
// sign may be no character of the language, or start a text. That it is a declaration's ID shows in how the declaration
// goes on behind it.

/** How a declaration goes on behind its name, as a pattern to match right there. */
interface GoingOn {
  /** Behind signs that no code can be: a comment or a line break may come first. */
  readonly behind: RegExp;
  /** Behind a blank, or a sign that the declaration goes on with, that may be a sign of the ID. */
  readonly split: RegExp;
  /** The same behind these signs, up to the block: a parameter can have a `:` too, and a block a call. */
  readonly "("?: RegExp;
  readonly "{"?: RegExp;
}
const VARIABLE: GoingOn = { behind: /[ \t]*(?:[:=]|\/[/*]|\r?\n)/uy, split: /[ \t]*[:=](?!=)/uy };
/** By the word before the name. */
const DECLARATIONS: ReadonlyMap<string, GoingOn> = new Map([
  ["let", VARIABLE],
  ["const", VARIABLE],
  ["global", VARIABLE],
  [
    "function",
    {
      behind: /[ \t]*(?:[(:{]|\/[/*]|\r?\n)/uy,
      split: /[ \t]*[(:{]/uy,
      "(": /[ \t]*(?:[({]|:[^(){}\r\n]*\{)/uy,
      "{": /[ \t]*(?:\([^(){}\r\n]*\)[ \t]*)?(?::[^{}\r\n]*)?\{/uy,
    },
  ],
  ["speaker", { behind: /[ \t]*(?:\{|\/[/*]|\r?\n)/uy, split: /[ \t]*\{/uy }],
]);

/** Up to a blank, a comment, or a sign that a declaration goes on with. */
const SIGNS = /~((?:(?!\/[/*])[^\s:=({])+)/uy;
/** With one such sign or blank among them. */
const SPLIT_SIGNS = /~(\w*)([ \t:=({])(\w*)/uy;
/** Behind a sign that ends its line, or has only a comment after it. */
const LINE_END = /[ \t]*(?:\/[/*]|\r?\n|$)/uy;

/**
 * Where the damaged lasting ID ends whose `~` stands at `at`, behind the name that the word `declares` makes (`let`,
 * `function`). `null` where the text there is code, a lone `~`, or an ID of digits and letters alone, right or not.
 */
export function damagedIdEnd(source: string, at: number, declares: string): number | null {
  const goingOn = DECLARATIONS.get(declares);
  if (goingOn === undefined) return null;
  const [text = "", signs = ""] = matchAt(SIGNS, source, at) ?? [];
  if (/\W/u.test(signs) && /\w/u.test(signs)) {
    const end = at + text.length;
    // (behind a whole ID, another word is another thing, as in `let a~k3x9m,b`, and a `}` at the end of the line a brace)
    const rest = isLastingId(signs.slice(0, 5)) ? signs.slice(5) : "";
    const another = /\w/u.test(rest) || (rest === "}" && matchAt(LINE_END, source, end) !== null);
    if (!another && matchAt(goingOn.behind, source, end) !== null) return end;
  }
  const [split = "", before = "", sign = "", after = ""] = matchAt(SPLIT_SIGNS, source, at) ?? [];
  // (the sign stands between the five, or over one of them)
  const five = isLastingId(before + after) || isLastingId(`${before}${after}0`);
  if (!five || isLastingId(before) || (sign === ":" && isTypeName(after))) return null;
  // (a blank at the end is layout)
  if (after === "" && /\s/u.test(sign)) return null;
  const end = at + split.length;
  const behind = (sign === "(" || sign === "{" ? goingOn[sign] : undefined) ?? goingOn.split;
  return matchAt(behind, source, end) === null ? null : end;
}

/** What `pattern`, a sticky one, matches in `source` at `at`. */
function matchAt(pattern: RegExp, source: string, at: number): RegExpExecArray | null {
  pattern.lastIndex = at;
  return pattern.exec(source);
}
