/** The three lists of cases of #7927, whose answers were written from the rules before anything ran. */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

export interface SourceFile {
  readonly path: string;
  readonly source: string;
}
/** A script with what the world around it holds: `@@ globals`, `@@ hostFunctions` and `@@ storage` of its case. */
export interface Script {
  readonly files: readonly SourceFile[];
  readonly globals: Readonly<Record<string, unknown>>;
  /** What each gives, as the probe writes it. */
  readonly hostFunctions: Readonly<Record<string, unknown>>;
  readonly storage: Readonly<Record<string, unknown>>;
}
export interface ListedCase extends Script {
  readonly list: "core places" | "wider forms" | "forms without a case";
  readonly name: string;
  readonly rule: string;
  /** Places as `main.tease:3`. */
  readonly errors: readonly string[];
  readonly warnings: readonly string[];
  /** A warning at these places fails nothing. */
  readonly letIn: readonly string[];
  /** What the answer rests on, where its writer says so. */
  readonly basis: string;
}

const MAIN = "main.tease";

/** Reads the lines of a case: its first file, and each further one behind a line `@@ file PATH`. */
function scriptOf(lines: readonly string[]): Script {
  const files: { path: string; lines: string[] }[] = [{ path: MAIN, lines: [] }];
  const globals: Record<string, unknown> = {};
  const hostFunctions: Record<string, unknown> = {};
  const storage: Record<string, unknown> = {};
  for (const line of lines) {
    const noted = /^@@ *(\w+):? *(.*)$/u.exec(line);
    const [, word = "", rest = ""] = noted ?? [];
    if (noted === null) files.at(-1)!.lines.push(line);
    else if (word === "file") files.push({ path: rest.split(/\s/u)[0]!, lines: [] });
    else if (word === "globals") Object.assign(globals, recordOf(rest));
    else if (word === "hostFunctions") Object.assign(hostFunctions, recordOf(rest));
    else if (word === "storage") for (const [key, value] of saved(rest)) storage[key] = value;
  }
  return {
    files: files.map((file) => ({
      path: file.path,
      source: `${file.lines.join("\n").trimEnd()}\n`,
    })),
    globals,
    hostFunctions,
    storage,
  };
}
function recordOf(text: string): Record<string, unknown> {
  // EVIDENCE: invariant: the writers of the lists put one JSON object behind the word.
  return JSON.parse(text) as Record<string, unknown>;
}
function saved(text: string): readonly (readonly [string, unknown])[] {
  // EVIDENCE: invariant: `@@ storage` holds a JSON list of `{ key, value }`, the probe's own form.
  const rows = JSON.parse(text) as readonly { readonly key: string; readonly value: unknown }[];
  return rows.map(({ key, value }) => [key, value]);
}

/** The blocks `=== NAME` of a text, each with its lines. */
export function blocksOf(
  text: string,
): readonly { readonly name: string; readonly lines: readonly string[] }[] {
  return text
    .split(/^=== /mu)
    .slice(1)
    .map((block) => {
      const [name = "", ...lines] = block.trimEnd().split("\n");
      return { name: name.trim(), lines };
    });
}

/** A row of `cases.json` in the first and the third list. */
interface Row {
  readonly name: string;
  readonly rule: string;
  readonly script: readonly string[];
  readonly more?: readonly string[];
  readonly other: readonly string[];
  readonly errors: readonly number[];
  readonly warnings: readonly number[];
  readonly letInWarnings: readonly number[];
  readonly basis: string;
}
function fromRows(folder: string, list: ListedCase["list"]): readonly ListedCase[] {
  // EVIDENCE: invariant: `render.mjs` beside the file writes these fields.
  const rows = JSON.parse(readFileSync(join(folder, "cases.json"), "utf8")) as readonly Row[];
  const places = (lines: readonly number[]) => lines.map((line) => `${MAIN}:${line}`);
  return rows.map((row) => ({
    ...scriptOf([...row.script, ...(row.more ?? []), ...row.other]),
    list,
    name: row.name,
    rule: row.rule,
    errors: places(row.errors),
    warnings: places(row.warnings),
    letIn: places(row.letInWarnings),
    basis: row.basis,
  }));
}
function fromBlocks(folder: string): readonly ListedCase[] {
  const texts = new Map(
    readdirSync(folder)
      .filter((file) => /^rule-(?:\d\d|01a|01b)\.txt$/u.test(file))
      .flatMap((file) => blocksOf(readFileSync(join(folder, file), "utf8")))
      .map(({ name, lines }) => [name, lines]),
  );
  const [, ...rows] = readFileSync(join(folder, "index.tsv"), "utf8").trim().split("\n");
  return rows.map((row) => {
    const [name = "", rule = "", , , , answer = "", , , basis = ""] = row.split("\t");
    const lines = texts.get(name);
    if (lines === undefined) throw new Error(`The list names "${name}" and has no script of it.`);
    const owed = (word: string) =>
      answer
        .split(" ")
        .filter((each) => each.startsWith(`${word}@`))
        .map((each) => each.slice(word.length + 1));
    return {
      ...scriptOf(lines),
      list: "wider forms",
      name,
      rule: `rule-${rule}`,
      errors: owed("error"),
      warnings: owed("warning"),
      letIn: [],
      basis,
    };
  });
}

/** `home` holds the folders of the three lists under the names that their writers gave them. */
export function listedCases(home: string): readonly ListedCase[] {
  return [
    ...fromRows(join(home, "i7927-piece-0-cases"), "core places"),
    ...fromBlocks(join(home, "i7927-piece-0-cases-wider-forms")),
    ...fromRows(join(home, "i7927-piece-0-cases-forms-without-a-case"), "forms without a case"),
  ];
}
