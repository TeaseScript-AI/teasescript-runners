#!/usr/bin/env node
// History lines in the texts agents read before every task: persistent text is corrected, consolidated, replaced or
// removed, never amended with what changed (`AGENTS.md`, "Work and editing"). A line is refused where it dates a change,
// says what changed, keeps an old form alive, records a lifted hold or tells a story in time (`RULES` below).
//
//   node tools/repository-checks/history-lines.mjs [--sizes [--base REV]] [FILE...]
//                                                     (in the repository's top folder; `pnpm run check:history-lines`)
//
// It runs in `check:pretest`. Without a file it reads the start route's documents: `ROUTE.everyTask`,
// `ROUTE.workflow.path` and each `ROUTE.whenNeeded` path of `tools/reading-route-size.mjs`, imported only then, so the
// list has one source. With files it reads those, from the working directory, and imports nothing of the repository,
// so that it runs from a pipe outside a checkout:
//
//   git show REV:tools/repository-checks/history-lines.mjs | node --input-type=module - --sizes FILE...
//
// Files are read from the working tree, as the sibling checks read theirs, never from a commit. A line's text is matched
// case-insensitively, as whole words by ASCII word boundaries, except where one of the tool's own three line rules
// leaves it unread; they are not CommonMark and claim nothing more:
//
// - a line inside a fence: from a line that begins, after at most three spaces, with three or more backticks or tildes,
//   to the next line that begins so with the same character, both included;
// - a line that begins, after at most three spaces, with `>`;
// - on any other line, the text between two backticks of that line: its backticks pair in order, the first with the
//   second, the third with the fourth, and so on.
//
// Everything else is read, an indented code block and a code span over a line's end included: a false hit there is
// reworded or put between backticks. A bare date passes: it names authority, as "(the owner, 2026-11-14)" does. There is
// no ignore comment and no exemption list: a false hit is reworded in the text, or the rule is narrowed with its example
// added to the test.
//
// `--sizes` prints each file's size in characters (Unicode code points, as `reading-route-size.mjs` counts), whether or
// not a line is refused; with `--base REV`, a revision of the repository the working directory is in, also its change
// against that revision, `new` where the base lacks the file.
//
// Exit status: 0 when no line is refused; 1 when one is, with a line `file:line: rule: "matched words"` for each match;
// 2 when it cannot run (bad arguments, a file it cannot read as UTF-8, a base that is no commit).

import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";

const DATE = "\\d{4}-\\d{2}-\\d{2}";

/**
 * Each rule's words, case-insensitive and whole-word by ASCII alone (no `u` flag: no Unicode case folding). The comment
 * check (`tools/oxlint/comments/check-comment-limits.mjs`) selects some of them by name.
 */
export const RULES = [
  {
    rule: "dated-change",
    pattern: `(?:since|as\\s+of|from|until|before|after)\\s+(?:the\\s+)?${DATE}`,
  },
  { rule: "since-issue", pattern: "since\\s+#\\d+" },
  {
    rule: "change-words",
    pattern:
      "(?:formerly|until\\s+recently|was\\s+(?:renamed|replaced|removed|moved)\\s+(?:in|on|by))",
  },
  { rule: "state-change", pattern: "(?:from\\s+now\\s+on|no\\s+longer(?!\\s+than\\b))" },
  { rule: "old-form", pattern: "still\\s+(?:works|work|accepted|valid|allowed)" },
  {
    rule: "lifted-hold",
    pattern:
      "(?:(?:hold|freeze|ban|restriction|stop)\\s+(?:is|was|has\\s+been)\\s+lifted|is\\s+withdrawn)",
  },
  {
    rule: "story-time",
    pattern: "(?:yesterday|last\\s+week|last\\s+night|earlier\\s+today|earlier\\s+this\\s+week)",
  },
].map(({ rule, pattern }) => ({ rule, pattern: new RegExp(`\\b${pattern}\\b`, "gi") }));

/** Why the check cannot run: exit 2. */
class CannotRun extends Error {}

const FENCE = /^ {0,3}(`{3,}|~{3,})/u;
const QUOTE = /^ {0,3}>/u;

/** Each refused match of `text` (a file's contents), as `{ line, rule, words }`, in line order. */
export function historyLines(text) {
  const hits = [];
  /** The open fence's character, or `null`. */
  let fence = null;
  // (a leading byte-order mark is no part of the first line)
  text
    .replace(/^\uFEFF/u, "")
    .split(/\r?\n/u)
    .forEach((line, index) => {
      const marker = FENCE.exec(line)?.[1][0];
      if (fence !== null) {
        if (marker === fence) fence = null;
        return;
      }
      if (marker !== undefined) {
        fence = marker;
        return;
      }
      if (QUOTE.test(line)) return;
      // (the text between each pair of the line's backticks is not read)
      const parts = line.split("`");
      const prose = parts
        .map((part, at) => (at % 2 === 1 && at < parts.length - 1 ? " ".repeat(part.length) : part))
        .join("`");
      for (const { rule, pattern } of RULES)
        for (const match of prose.matchAll(pattern))
          hits.push({ line: index + 1, rule, words: match[0].replace(/\s+/gu, " ") });
    });
  return hits;
}

/** The start route's documents (`tools/reading-route-size.mjs`'s `ROUTE`), paths from the top folder. */
export async function routeDocuments() {
  const { ROUTE } = await import(new URL("../reading-route-size.mjs", import.meta.url).href);
  return [
    ...ROUTE.everyTask,
    ROUTE.workflow.path,
    ...ROUTE.whenNeeded.map((document) => document.path),
  ];
}

// (a byte-order mark is kept, so it counts as one character, as `reading-route-size.mjs` counts it)
const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

function read(path) {
  try {
    return decoder.decode(readFileSync(path));
  } catch (error) {
    throw new CannotRun(`cannot read ${path} as UTF-8: ${error.message}`);
  }
}

function git(args) {
  return spawnSync("git", args, { maxBuffer: 1024 * 1024 * 1024 });
}

/** `path`'s text at `base` (from the working directory, `REV:./path`), or `null` where the base has no file there. */
function atBase(base, path) {
  const spec = `${base}:./${path}`;
  const type = git(["cat-file", "-t", spec]);
  if (type.status !== 0 || type.stdout.toString("utf8").trim() !== "blob") return null;
  const blob = git(["cat-file", "blob", spec]);
  if (blob.status !== 0) throw new CannotRun(`git cat-file failed for ${spec}`);
  try {
    return decoder.decode(blob.stdout);
  } catch (error) {
    throw new CannotRun(`cannot read ${spec} as UTF-8: ${error.message}`);
  }
}

const characters = (text) => [...text].length;

function parse(args) {
  const options = { sizes: false, base: null, files: [] };
  for (let at = 0; at < args.length; at += 1) {
    const arg = args[at];
    if (arg === "--sizes") options.sizes = true;
    else if (arg === "--base") {
      options.base = args[(at += 1)] ?? null;
      if (options.base === null || options.base.startsWith("-"))
        throw new CannotRun("--base needs a revision");
    } else if (arg.startsWith("-")) throw new CannotRun(`unknown option ${arg}`);
    else options.files.push(arg);
  }
  if (options.base !== null && !options.sizes) throw new CannotRun("--base needs --sizes");
  return options;
}

/** The report's lines and exit status for `args`; throws `CannotRun` for status 2. */
export async function report(args) {
  const options = parse(args);
  if (
    options.base !== null &&
    git(["rev-parse", "--verify", "--quiet", `${options.base}^{commit}`]).status !== 0
  )
    throw new CannotRun(`${options.base} is no commit`);
  const files = options.files.length > 0 ? options.files : await routeDocuments();
  const lines = [];
  const sizes = [];
  for (const file of files) {
    const text = read(file);
    for (const { line, rule, words } of historyLines(text))
      lines.push(`${file}:${line}: ${rule}: "${words}"`);
    if (!options.sizes) continue;
    const size = characters(text);
    if (options.base === null) {
      sizes.push(`${file}: ${size} characters`);
      continue;
    }
    const base = atBase(options.base, file);
    const change =
      base === null
        ? "new"
        : `${size - characters(base) >= 0 ? "+" : ""}${size - characters(base)}`;
    sizes.push(`${file}: ${size} characters (${change})`);
  }
  return { lines: [...lines, ...sizes], status: lines.length > 0 ? 1 : 0 };
}

async function main() {
  try {
    const { lines, status } = await report(process.argv.slice(2));
    if (lines.length > 0) console.log(lines.join("\n"));
    process.exitCode = status;
  } catch (error) {
    if (!(error instanceof CannotRun)) throw error;
    console.error(`history-lines: ${error.message}`);
    process.exitCode = 2;
  }
}

if (import.meta.main) await main();
