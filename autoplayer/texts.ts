// Answers made to fit what a script asks of a typed text: a pattern, a length, or a part at a place in it.
import { compileRegex } from "../src/regex.js";
import { REGEX_WORK_EXCEEDED, type RegexProgram, RegexWork } from "../src/regex-engine.js";
import type { SerializableRegex } from "../src/values/value-shapes.js";
import { kindOf } from "./engine.js";
import { regexExamples } from "./regex-examples.js";

/** Where a value of the script comes from that an answer gave: whole, or a text worked out from it. */
export interface Typed {
  /** The place of the question. */
  readonly place: number;
  /** The answer as the player typed it. */
  readonly text: string;
  /** Answers that would have given one of `wanted` in place of this value. */
  answers(wanted: readonly string[]): readonly string[];
}

/** How many answers one wanted text gives at most: a script that takes a text apart piece by piece works out many. */
const MOST_ANSWERS = 4;

export const typed = (place: number, text: string): Typed => ({
  place,
  text,
  answers: (wanted) => wanted,
});

const isRegex = (value: unknown): value is SerializableRegex => kindOf(value) === "regex";

/** `text` cut off or drawn out to `length` characters; its last character goes on, so that digits stay digits. */
export function ofLength(text: string, length: number): string {
  const characters = [...text];
  const last = characters.at(-1) ?? "x";
  return (
    characters.slice(0, length).join("") + last.repeat(Math.max(0, length - characters.length))
  );
}

/** The texts that a method gave from `receiver`, each with where it comes from. */
export function workedOut(
  name: string,
  receiver: string,
  args: readonly unknown[],
  result: unknown,
  from: Typed,
): [string, Typed][] {
  const made = (value: string, before: (wanted: string) => string[]): [string, Typed] => [
    value,
    { ...from, answers: (wanted) => from.answers(wanted.flatMap(before).slice(0, MOST_ANSWERS)) },
  ];
  if (name === "split" && Array.isArray(result)) {
    const [separator] = args;
    if (typeof separator !== "string") return [];
    // Of pieces that read the same, the script may mean any.
    const placesOf = (part: string) => result.flatMap((each, at) => (each === part ? [at] : []));
    return [...new Set(result)].flatMap((part: unknown) =>
      typeof part === "string"
        ? [
            made(part, (wanted) =>
              placesOf(part).map((at) => result.with(at, wanted).join(separator)),
            ),
          ]
        : [],
    );
  }
  if (typeof result !== "string" || result === receiver) return [];
  if (name === "substring") {
    const [start, end] = args;
    if (typeof start !== "number") return [];
    const characters = [...receiver];
    const before = characters.slice(0, start).join("");
    const after = typeof end === "number" ? characters.slice(end).join("") : "";
    // In place of the part, and before it, where the script asks for the part as well.
    return [made(result, (wanted) => [before + wanted + after, before + wanted + result + after])];
  }
  if (name === "reverse") return [made(result, (wanted) => [[...wanted].reverse().join("")])];
  // Case, spaces and replaced parts: what is wanted of the result is most often the same text before it.
  return [made(result, (wanted) => [wanted])];
}

/** Whether a method of a text found what it looked for, or `null` for one that looks for nothing. */
export function foundPart(name: string, result: unknown): boolean | null {
  switch (name) {
    case "contains":
    case "startsWith":
    case "endsWith":
    case "matches":
      return result === true;
    case "indexOf":
    case "lastIndexOf":
    case "find":
    case "capture":
      return result !== null;
    case "count":
      return result !== 0;
    case "findAll":
      return Array.isArray(result) && result.length > 0;
    case "split":
      return Array.isArray(result) && result.length > 1;
    default:
      return null;
  }
}

/**
 * Texts in which the method `name` finds `part`. With `keep`, `text` already has something the script asks for, and the
 * part is added to it, and set over its start or end, which keeps its length.
 */
export function fitting(name: string, text: string, part: unknown, keep: boolean): string[] {
  const parts = typeof part === "string" ? [part] : isRegex(part) ? examplesOf(part) : [];
  if (name === "split") return parts.flatMap((each) => [text + each + text, each]);
  if (!keep || name === "matches") return parts;
  const characters = [...text];
  return parts.flatMap((each) => {
    const { length } = [...each];
    if (name === "startsWith") return [each + text, each + characters.slice(length).join("")];
    return [
      text + each,
      characters.slice(0, Math.max(0, characters.length - length)).join("") + each,
    ];
  });
}

const examples = new Map<string, readonly string[]>();

/** What a script can find in `text` where it looks for `part` there: characters for a character, else words. */
export function partsOf(text: string, part: string): string[] {
  const parts = [...part].length === 1 ? [...text] : text.split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  return [...new Set(parts)].slice(0, 8);
}

/** Texts that `regex` matches as a whole. */
function examplesOf({ source, flags }: SerializableRegex): string[] {
  const key = `${flags}/${source}`;
  let known = examples.get(key);
  if (known === undefined) {
    const compiled = compileRegex(source, flags);
    known = !compiled.ok
      ? []
      : regexExamples(source, flags).filter((text) => matches(compiled.program, text));
    examples.set(key, known);
  }
  return [...known];
}

/** Whether `program` matches the whole `text`; a match that takes too much work would only fail in the script too. */
function matches(program: RegexProgram, text: string): boolean {
  try {
    return program.matchesWhole(text, new RegexWork());
  } catch (error) {
    if (error !== REGEX_WORK_EXCEEDED) throw error;
    return false;
  }
}
