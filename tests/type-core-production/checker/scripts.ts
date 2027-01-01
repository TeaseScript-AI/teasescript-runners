/** Reads scripts with their answers, `scripts.txt` and any file in its form, which says how one is written. */
import { readFileSync } from "node:fs";

import type { SerializableRuntimeValue } from "../../../src/values/value-shapes.js";

/** A message as the answers name it: by the line as a creator counts. */
export interface Said {
  readonly severity: "error" | "warning" | "info";
  readonly line: number;
  readonly code: string;
  readonly message: string;
}
/** An answer to a question, or a press of the button with this text. */
export type Answer = string | { readonly press: string };
/** The values that the host gives by name. */
export type Globals = Readonly<Record<string, SerializableRuntimeValue>>;
/** One play: what the player does and the host gives, all that the script says, and where it stops. */
export interface Play {
  readonly answers: readonly Answer[];
  readonly globals: Globals;
  /** Null where anything will do, as long as it stops only at a line with a warning. */
  readonly says: readonly string[] | null;
  readonly stops: { readonly lines: readonly number[]; readonly code: string } | null;
}
/** A message that an answer names, on one of these lines. */
interface Wanted {
  readonly text: string;
  readonly severities: readonly string[];
  /** Null for any. */
  readonly code: string | null;
  readonly lines: readonly number[];
}
export interface Script {
  readonly name: string;
  readonly source: string;
  /** Null where nothing is said of its messages: it is there to be worked out. */
  readonly says: readonly Wanted[] | null;
  readonly maybe: readonly Wanted[];
  /** What a message on a line says, in its own words. */
  readonly words: readonly { readonly line: number; readonly text: string }[];
  readonly plays: readonly Play[];
  readonly globals: readonly string[];
  /** Why this checker does not give the answer yet, or null. */
  readonly held: string | null;
}

/** The code of the checker's own messages: a warning of another part of the compiler is not what these scripts ask. */
const OWN = "TSV041";
const FILE = new URL("../../../../tests/type-core-production/checker/scripts.txt", import.meta.url);

export function scripts(file: URL | string = FILE): readonly Script[] {
  const [, ...blocks] = readFileSync(file, "utf8").split(/^=== /m);
  return blocks.map((block) => {
    const [name, ...lines] = block.trimEnd().split("\n");
    const notes = (word: string): readonly string[] =>
      lines.flatMap((line) =>
        line.startsWith(`@@ ${word} `) ? [line.slice(word.length + 4)] : [],
      );
    const plays = notes("plays").map(playIn);
    // (the last word of a host's name that no play gives)
    const named = notes("globals").flatMap((words) => words.split(" "));
    const [says, maybe] = notes("says")[0]?.split("; maybe ") ?? [];
    return {
      name: name!.trim(),
      source: `${lines.filter((line) => !line.startsWith("@@ ")).join("\n")}\n`,
      says: says === undefined ? null : wantedIn(says),
      maybe: maybe === undefined ? [] : wantedIn(maybe),
      words: notes("words").map((each) => {
        const [, line, text] = /^(\d+): (.+)$/.exec(each) ?? [];
        if (text === undefined) throw new Error(`No words are named by '${each}'.`);
        return { line: Number(line), text };
      }),
      plays,
      globals: [...new Set([...named, ...plays.flatMap(({ globals }) => Object.keys(globals))])],
      held: notes("held")[0] ?? null,
    };
  });
}
function wantedIn(text: string): readonly Wanted[] {
  if (text === "nothing") return [];
  return text.split(/[,;] /).map((each) => {
    const [, kinds, code, lines] =
      /^(error|warning|error\|warning)(?: (TS\w+|\*))? ([\d|]+)$/.exec(each) ?? [];
    if (kinds === undefined) throw new Error(`No message is named by '${each}'.`);
    return {
      text: each,
      severities: kinds.split("|"),
      code: code === "*" ? null : (code ?? OWN),
      lines: lines!.split("|").map(Number),
    };
  });
}
/** `["Yes",{"press":"Waive"}] with {"page":1}: "a", "b"; stops 5 TSR027`. */
function playIn(text: string): Play {
  const found =
    /^(\[.*?\])(?: with (\{.*?\}))?: (anything|nothing|".*?")(?:; stops ([\d|]+) (TSR\d+)|; may stop where a warning stands)?$/.exec(
      text,
    );
  if (found === null) throw new Error(`No play is written by '${text}'.`);
  const [, answers, globals = "{}", says, lines, code] = found;
  const texts = says === "anything" || says === "nothing" ? "" : says;
  // EVIDENCE: fixture: the file is ours, and each of the three holds JSON of its form.
  const [given, outside, heard] = JSON.parse(`[${answers}, ${globals}, [${texts}]]`) as [
    Play["answers"],
    Globals,
    string[],
  ];
  return {
    answers: given,
    globals: outside,
    says: says === "anything" ? null : heard,
    stops: lines === undefined ? null : { lines: lines.split("|").map(Number), code: code! },
  };
}

/** What is wrong with the messages of a script, in words. */
export function faultsOfMessages(
  { says, maybe, words }: Script,
  said: readonly Said[],
): readonly string[] {
  if (says === null) return [];
  const isIt =
    ({ line, severity, code }: Said) =>
    (one: Wanted): boolean =>
      one.lines.includes(line) &&
      one.severities.includes(severity) &&
      (one.code === null || one.code === code);
  const counts = said.filter(
    (each) => each.severity === "error" || each.code === OWN || says.some(isIt(each)),
  );
  // (each answer takes a message of its own, the one with the fewest to choose from first)
  const left = [...counts];
  const choicesOf = (one: Wanted): number => counts.filter((each) => isIt(each)(one)).length;
  const missed = says
    .toSorted((a, b) => choicesOf(a) - choicesOf(b))
    .filter((one) => {
      const at = left.findIndex((each) => isIt(each)(one));
      if (at >= 0) left.splice(at, 1);
      return at < 0;
    });
  return [
    ...missed.map(({ text }) => `does not say ${text}`),
    ...words
      .filter(
        (own) => !said.some((each) => each.line === own.line && each.message.includes(own.text)),
      )
      .map(({ line, text }) => `does not say on line ${line}: ${text}`),
    // (a second message on a line that is asked one may be the same fault, told of another value)
    ...left.flatMap((each) =>
      [...says, ...maybe].some(isIt(each))
        ? []
        : [`says ${each.severity} ${each.code} ${each.line}: ${each.message}`],
    ),
  ];
}
