/** The 415 scripts of #7927 with a written play: what each play of them has to do, and which errors the text owes. */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import type { Deed } from "../judge/answers.js";
import { blocksOf } from "./listed.js";

export interface WrittenPlay {
  readonly deeds: readonly Deed[];
  /** As `"a", "b"; stops 8`, and `nothing` where it says nothing. */
  readonly gives: string;
}
export interface PlayedScript {
  readonly file: string;
  readonly name: string;
  readonly source: string;
  /** The lines where a play first goes wrong, over all its choices; null where only `plays` says it. */
  readonly at: readonly number[] | "some" | null;
  /** The lines at which the text owes an error, also where no play comes, or null where that is not written. */
  readonly errors: readonly number[] | null;
  /** The kind that a variable has by the text: `n`, `t`, `b`, and `[n]` for a list of these. */
  readonly kinds: Readonly<Record<string, string>>;
  /** What the script's save holds, each played by itself. */
  readonly saved: readonly Readonly<Record<string, unknown>>[];
  readonly plays: readonly WrittenPlay[];
  /** Why the compile does not take it, or null. */
  readonly refused: string | null;
  /** What is told of it as `error 8, warning 9`, where that is written. */
  readonly says: string | null;
}
const BAR = "i7927-the-plan-of-piece-0";
const FIRST_BUILD = "i7927-piece-0-first-build";

/** `home` holds the two evidence folders that the scripts stand in. */
export function playedScripts(home: string): readonly PlayedScript[] {
  return [...fromExpected(home), ...fromCheck(join(home, BAR, "check"))];
}

type Spec = Omit<PlayedScript, "file" | "name" | "source">;
function fromExpected(home: string): readonly PlayedScript[] {
  const files = new Map<string, Map<string, Spec>>();
  let own: Map<string, Spec> | null = null;
  for (const line of readFileSync(join(home, BAR, "expected.txt"), "utf8").split("\n")) {
    if (line.startsWith("@file ")) {
      own = new Map();
      files.set(line.slice("@file ".length), own);
    } else if (own !== null && line !== "" && !line.startsWith("#")) {
      const [name, spec] = specOf(line);
      own.set(name, spec);
    }
  }
  return [...files].flatMap(([file, specs]) => {
    const path = [
      join(home, FIRST_BUILD, "critic", file),
      join(home, BAR, file),
      join(home, FIRST_BUILD, file),
    ].find((each) => existsSync(each));
    if (path === undefined) throw new Error(`no file ${file}`);
    const blocks = blocksOf(readFileSync(path, "utf8"));
    for (const name of specs.keys())
      if (name !== "*" && !blocks.some((block) => block.name === name))
        throw new Error(`no script ${file}: ${name}`);
    return blocks.map(({ name, lines }) => {
      const spec = specs.get(name) ?? specs.get("*");
      if (spec === undefined) throw new Error(`nothing is written of ${file}: ${name}`);
      return { file, name, source: sourceOf(lines), ...spec };
    });
  });
}
const sourceOf = (lines: readonly string[]): string =>
  `${lines
    .filter((line) => !line.startsWith("@@ "))
    .join("\n")
    .trimEnd()}\n`;

/** A line `NAME = at 9; error 9 14; kinds x=[n]; saved key=value`; the head of `expected.txt` says each word. */
function specOf(line: string): readonly [string, Spec] {
  const cut = line.lastIndexOf(" = ", line.search(/ = (?:at|plays|refused) /u));
  const rest = line.slice(cut + 3);
  const spec: { -readonly [Name in keyof Spec]: Spec[Name] } = {
    at: null,
    errors: null,
    kinds: {},
    saved: [{}],
    plays: [],
    refused: null,
    says: null,
  };
  const name = line.slice(0, cut);
  if (rest.startsWith("refused"))
    return [name, { ...spec, refused: rest.slice("refused ".length) }];
  for (const part of partsOf(rest)) {
    const [word = "", ...others] = part.split(" ");
    const text = others.join(" ");
    switch (word) {
      case "at":
        spec.at = text === "-" ? [] : text === "any" ? "some" : others.map(Number);
        break;
      case "error":
        spec.errors = others.map(Number);
        break;
      case "kinds":
        spec.kinds = Object.fromEntries(others.map((each) => pairOf(each)));
        break;
      case "saved": {
        const [key, value] = pairOf(text);
        spec.saved = [...spec.saved, { [key]: JSON.parse(value) }];
        break;
      }
      case "plays": {
        const [, answers = "", gives = ""] = /^\[(.*?)\]: (.*)$/u.exec(text) ?? [];
        const deeds = answers
          .split(",")
          .map((each) => each.trim())
          .filter((each) => each !== "");
        spec.plays = [...spec.plays, { deeds, gives }];
        break;
      }
      // (these two helped a follower that could not read the kinds from the text; the judge can)
      case "wrong":
      case "open":
        break;
      default:
        throw new Error(`what is "${part}" of ${name}?`);
    }
  }
  return [name, spec];
}
/** The parts between `; `, of which a play keeps its own `; stops 4`. */
const partsOf = (rest: string): readonly string[] =>
  rest.split(/; (?=(?:at|error|kinds|wrong|open|saved|plays) )/u);
function pairOf(text: string): readonly [string, string] {
  const cut = text.indexOf("=");
  return [text.slice(0, cut), text.slice(cut + 1)];
}

/** The 113 of the check: each play stands in the script's own notes. */
function fromCheck(folder: string): readonly PlayedScript[] {
  return Array.from({ length: 8 }, (_, i) => `cases-${i + 1}.txt`).flatMap((file) =>
    blocksOf(readFileSync(join(folder, file), "utf8")).map(({ name, lines }) => {
      const notes = (word: string) =>
        lines
          .filter((line) => line.startsWith(`@@ ${word} `))
          .map((line) => line.slice(word.length + 4));
      const says = notes("says")[0] ?? null;
      const errors = [...(says ?? "").matchAll(/error (\d+)/gu)].map(([, line]) => Number(line));
      return {
        file,
        name,
        source: sourceOf(lines),
        at: null,
        errors: says === null ? null : errors,
        kinds: {},
        saved: [{}],
        plays: notes("plays").map((text) => {
          const [, deeds = "[]", gives = ""] = /^(\[.*?\]): (.*)$/u.exec(text) ?? [];
          return { deeds: deedsOf(deeds), gives };
        }),
        refused: null,
        says,
      };
    }),
  );
}
function deedsOf(text: string): readonly Deed[] {
  // EVIDENCE: invariant: the check's writer puts a JSON list of answers, presses and nulls there.
  return JSON.parse(text) as readonly Deed[];
}
