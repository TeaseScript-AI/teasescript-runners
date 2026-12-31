// The four-line cap and the mechanical cases of IMPLEMENTATION-AND-REVIEW.md "Code that does not mislead", on the
// comments a change adds or edits and those of the units it touches (`touched-units.mjs`; docs/LINTING.md, "Comment
// limits"). A comment whose only change retargets repository-root citations of regular Markdown files Git pairs as a
// rename (a staged or committed move; a rewrite Git reads as a deletion and an addition is none), each reading
// resolved without following a link, is no change:
//
//   node tools/oxlint/comments/check-comment-limits.mjs --base REV | --all
//
// With `--base` it lists, for READY, each long-comment marker on the first line of a comment it reads, with its reason.
// Exit status: 0 when no comment is refused, 1 when one is, 2 when it cannot run.

import { execFileSync } from "node:child_process";
import {
  existsSync,
  lstatSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, posix, resolve } from "node:path";

import { historyLines } from "../../repository-checks/history-lines.mjs";
import { isLinted } from "../files.mjs";
import { checkedFiles, commentGroups, proseLines } from "./comments.mjs";
import { formattedTexts } from "./formatted.mjs";
import { touchedUnits, unitComments, unitLabel } from "./touched-units.mjs";

/** A line a tool reads: a lint or type-check directive, a formatter's or a bundler's mark. */
const DIRECTIVE =
  /^(?:oxlint-|eslint-|@ts-(?:expect-error|ignore|nocheck|check)\b|prettier-ignore|c8 |istanbul |#(?:end)?region\b|<reference |@vite-ignore|webpack[A-Z]|[@#]__PURE__)/u;
/** A block comment that only lists globals, which oxlint's `no-undef` reads. */
const GLOBALS = /^global\s+[\w$]+(?::\s*\w+)?(?:\s*,\s*[\w$]+(?::\s*\w+)?)*,?$/u;
/** A pin mark, the first line `pin-suites.mjs` reads. */
const PIN_MARK = /^pins(?::| for )/u;
/** A moved pin's ground, testing/RUN-CHECKS-AND-RECORD-EVIDENCE.md "Pinned work": "18 units more at demand 64 since #1828". */
const PIN_GROUND = /\b\d[\d,]*\s+(?:[\w-]+\s+){0,3}(?:more|fewer)\b.*\bsince #\d+/iu;
const LICENCE = /^\/\*!|@license\b|\bcopyright\b|\bSPDX-License-Identifier\b/iu;

const DIVIDER = /^[-=*#~_\s]{3,}$|^[-=*#~_]{5,}\s*\S|\S\s*[-=*#~_]{5,}$/u;
const CODE_LINE =
  /^(?:(?:(?:const|let|var)\s+[\w${}[\], ]+=.*|import\s.+\sfrom\s+["'].+["']|(?:await\s+|return\s+)?[\w$.]+\(.*\)|[\w$.[\]]+\s*=\s*.+);|(?:if|for|while|switch)\s*\(.*\)\s*\{|\}(?:\s*else\s*\{)?)$/u;
/** The history check's rules a comment answers to; `since-issue` outside `tests/`, where pins' grounds use it. */
const HISTORY = new Set(["since-issue", "change-words", "lifted-hold", "story-time"]);
const FILLER = new Set(
  "a an and are as at be by for from get given in is it its new of on or set the this to value whether with".split(
    " ",
  ),
);
const CAP = 4;
/** The print width in Prettier's `.prettierrc`, which the cap's measure fills. */
const WIDTH = 100;
/** The word that opens a long comment's marker, `long-comment -- <reason>`, the comment's first line. */
const LONG_COMMENT = "long-comment";
/** The marker alone, or followed by `--` or `:`; only `-- <reason>` gives it a reason. Prose that begins so is none. */
const MARKER = new RegExp(`^${LONG_COMMENT}(?:\\s+--\\s+(\\S.*)|\\s*(?:--|:).*)?$`, "u");

/** A text's words for comparison with a name: lower case, without filler words, a plural's `s` dropped. */
function words(text) {
  return (text.toLowerCase().match(/[a-z0-9]+/gu) ?? [])
    .filter((word) => !FILLER.has(word))
    .map((word) => (word.length > 3 ? word.replace(/([^s])s$/u, "$1") : word));
}

/**
 * A comment's lines of text, a doc comment's type annotations left out; a `//` run is never a doc comment, and its
 * directive lines are left out: a `-next-line` directive must be the run's last line, so the run's other lines are read.
 */
const textOf = (comment) =>
  comment.kind === "block"
    ? proseLines(comment.raw)
    : comment.lines.filter((line) => !DIRECTIVE.test(line));

/** A long comment's marker on `line`: its reason, `""` when it has none; `undefined` for another line. */
function markerOn(line) {
  const match = MARKER.exec(line);
  return match === null ? undefined : (match[1]?.trim() ?? "");
}

/** Whether `reason` holds a word of two letters or more; what it says is its reviewer's to judge. */
const says = (reason) => /\p{L}{2}/u.test(reason);

/** Whether `comment`'s first line is a long comment's marker. */
const marked = (comment) => markerOn(textOf(comment)[0] ?? "") !== undefined;

/** How many of `comments` carry a long comment's marker. */
const markers = (comments) =>
  comments.filter((comment) => comment.raw.includes(LONG_COMMENT) && marked(comment)).length;

/**
 * Whether `comment` is outside the rule: a block comment that is a directive (its first line), one that begins with
 * `EVIDENCE:`, a set form, a licence. A directive's own `-- EVIDENCE:` reason goes with its line (`textOf`).
 */
function exempt(comment) {
  const { lines, raw } = comment;
  return (
    lines.length === 0 ||
    (comment.kind === "block" && DIRECTIVE.test(lines[0])) ||
    (comment.kind === "block" && GLOBALS.test(lines.join(" "))) ||
    (comment.line === 1 && PIN_MARK.test(lines[0])) ||
    lines[0].startsWith("EVIDENCE:") ||
    PIN_GROUND.test(lines.join(" ")) ||
    LICENCE.test(raw)
  );
}

/** Whether a file's comments are all outside the rule: its first comment, on line 1 or 2, says it is generated. */
const generated = ([first]) =>
  first !== undefined &&
  first.line <= 2 &&
  (/^Generated by\b/u.test(first.lines[0] ?? "") || /@generated\b/u.test(first.raw));

/**
 * The messages of the cases that refuse `comment` of `fileName`. `header` is true for a `tools/` file's first comment
 * that has code before it.
 */
function refusals(fileName, comment, header = false) {
  const messages = [];
  const lines = textOf(comment);
  if (lines.length === 0) return messages;
  const reason = markerOn(lines[0]);
  /** The lines after a marker, which the cap, the code case and the name case read. */
  const body = reason === undefined ? lines : lines.slice(1);
  if (reason !== undefined) {
    if (!says(reason))
      messages.push(
        `a ${LONG_COMMENT} marker without a reason: write \`${LONG_COMMENT} -- <reason>\` on the comment's first line, the reason saying why this knowledge belongs beside this code and cannot be cut to ${CAP} lines`,
      );
    if (body.length <= CAP)
      messages.push(
        `a ${LONG_COMMENT} marker on a comment of ${body.length} lines: drop it; the cap already admits ${CAP}`,
      );
  }
  if (lines.slice(1).some((line) => markerOn(line) !== undefined))
    messages.push(
      `a ${LONG_COMMENT} marker after the comment's first line: put it on the first line, or drop it`,
    );
  if (reason === undefined && lines.length > CAP) {
    const size = lines.join(" ").length;
    // Each line loses its indent and its `// ` or ` * ` to the width.
    const room = CAP * (WIDTH - (comment.column - 1) - 3);
    const measure =
      size > room
        ? `by removing about ${size - room} of its ${size} characters (${CAP} lines of ${WIDTH} columns at this indent hold about ${room}), not by rewording it`
        : `by rewrapping it: its ${size} characters fit the about ${room} that ${CAP} lines of ${WIDTH} columns hold at this indent`;
    messages.push(
      `a comment of ${lines.length} lines: cut it to ${CAP} or fewer ${measure}; keep the constraint, quirk or invariant the code cannot show` +
        (header
          ? "; or, if it is the tool's contract header, move it above the imports, where this check does not read it"
          : ""),
    );
  }
  if (lines.some((line) => DIVIDER.test(line)))
    messages.push(
      "a section divider: drop it; let the code's structure show the grouping, or split the file",
    );
  if (comment.kind === "line" && body.length > 0 && body.every((line) => CODE_LINE.test(line)))
    messages.push("commented-out code: delete it; Git keeps it");
  const history = historyLines(lines.join("\n")).find(
    ({ rule }) => HISTORY.has(rule) && (rule !== "since-issue" || !fileName.startsWith("tests/")),
  );
  if (history !== undefined)
    messages.push(
      `history in a comment ("${history.words}"): say what holds now; the pull request records what changed`,
    );
  const tagged = (comment.kind === "block" ? comment.lines : lines).some((line) =>
    line.startsWith("@"),
  );
  const name = tagged ? undefined : comment.declares;
  if (name !== undefined) {
    const said = words(body.join(" "));
    const named = new Set(
      words(
        name.replace(/([a-z0-9])([A-Z])/gu, "$1 $2").replace(/([A-Z]+)([A-Z][a-z])/gu, "$1 $2"),
      ),
    );
    if (said.length > 0 && said.length <= 6 && said.every((word) => named.has(word)))
      messages.push(
        `a comment that only repeats the name below it (${name}): say what the name cannot, or drop it`,
      );
  }
  return messages;
}

/**
 * Whether a file's first comment `comment` is a command script's header, where IMPLEMENTATION-AND-REVIEW.md puts a tool's
 * contract: it has no code before it but a shebang, and the file is under `tools/` or the comment's first line runs the
 * file itself (`node <its path>`), wherever it lives.
 */
function toolHeader(fileName, text, comment) {
  if (fileName.endsWith(".vue")) return false;
  const command = new RegExp(
    `^(?:usage:\\s*)?node\\s+${fileName.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&")}(?:\\s|$)`,
    "iu",
  );
  if (!fileName.startsWith("tools/") && !command.test(comment.lines[0] ?? "")) return false;
  const lines = text.split(/\r\n|[\r\n\u2028\u2029]/u);
  const before = [
    ...lines.slice(0, comment.line - 1),
    lines[comment.line - 1].slice(0, comment.column - 1),
  ];
  return (
    before
      .join("\n")
      .replace(/^#![^\n]*/u, "")
      .trim() === ""
  );
}

/**
 * Each finding and long-comment marker of `comments` in `fileName` (text `text`) that `reads` selects, with the
 * touched unit that brings it into scope (`scope`), named after each message.
 */
function findings(fileName, text, comments, reads) {
  if (generated(comments)) return { found: [], read: 0, kept: [] };
  const found = [];
  const kept = [];
  for (const comment of comments) {
    const read = reads(comment);
    if (!read.any || exempt(comment)) continue;
    const first = comment === comments[0];
    if (first && toolHeader(fileName, text, comment)) continue;
    const header = first && fileName.startsWith("tools/") && !fileName.endsWith(".vue");
    const why =
      read.scope === undefined ? "" : ` (${unitLabel(read.scope)}, which the change touches)`;
    for (const message of refusals(fileName, comment, header))
      found.push({ fileName, line: comment.line, column: comment.column, message: message + why });
    const reason = markerOn(textOf(comment)[0] ?? "");
    if (reason !== undefined) kept.push({ fileName, line: comment.line, reason, why });
  }
  return { found, read: comments.filter((comment) => reads(comment).any).length, kept };
}

/** A comment's words in order, whatever its markers, line breaks and indentation: what a move keeps. */
const wordsOf = (comment) => comment.lines.join(" ").replace(/\s+/gu, " ");

/** Why the check cannot run. */
export class CannotRun extends Error {}

/** `git` in `root`, its output as text; `null` for a status `allowed` names. */
function git(root, args, allowed = [], encoding = "utf8") {
  const { GIT_DIFF_OPTS: _options, ...env } = process.env;
  try {
    return execFileSync(
      "git",
      [
        "-c",
        "core.quotePath=false",
        "-c",
        "diff.noprefix=false",
        "-c",
        "diff.mnemonicPrefix=false",
        ...args,
      ],
      { cwd: root, encoding, env, maxBuffer: 1 << 30, stdio: ["ignore", "pipe", "pipe"] },
    );
  } catch (error) {
    if (allowed.includes(error.status)) return null;
    throw new CannotRun(`git ${args.join(" ")}: ${String(error.stderr ?? error.message).trim()}`);
  }
}

/**
 * Each linted file the working tree changes against `mergeBase`, with its added lines (1-based, in the working tree)
 * and its hunks: Git's own diff, no renames, so a moved file is a deletion and an addition. An untracked file is added
 * whole.
 */
function changes(root, mergeBase) {
  const files = new Map();
  const entry = (path) => {
    if (!files.has(path)) files.set(path, { added: new Set(), hunks: [] });
    return files.get(path);
  };
  const diff = git(root, [
    "diff",
    "--no-renames",
    "--no-color",
    "--no-ext-diff",
    "--no-textconv",
    "--text",
    "-U0",
    mergeBase,
    "--",
  ]);
  // (a removed line that begins `-- ` shows as `--- `, so the names are read only in a file's header)
  let header = false;
  let before = null;
  let after = null;
  for (const line of diff.split("\n")) {
    if (line.startsWith("diff --git ")) [header, before, after] = [true, null, null];
    else if (header && (line.startsWith("--- ") || line.startsWith("+++ "))) {
      // (Git ends a name that holds a space with a tab)
      const name = line.slice(4).replace(/\t$/u, "");
      if (name.startsWith('"')) throw new CannotRun(`a file name Git quotes is not read: ${line}`);
      const path = name === "/dev/null" || !isLinted(name.slice(2)) ? null : name.slice(2);
      if (line.startsWith("--- ")) before = path;
      else after = path;
    } else if (line.startsWith("@@ ")) {
      header = false;
      const { from, count, to, toCount } = hunkOf(line);
      if (before !== null) entry(before);
      if (after !== null) {
        for (let at = 0; at < toCount; at += 1) entry(after).added.add(to + at);
        entry(after).hunks.push({ from, count, to, toCount });
      }
    }
  }
  // (a change with no text hunk, a mode's alone, still touches its file)
  for (const path of git(root, [
    "diff",
    "-z",
    "--name-only",
    "--no-renames",
    mergeBase,
    "--",
  ]).split("\0"))
    if (path !== "" && isLinted(path)) entry(path);
  for (const path of git(root, ["ls-files", "-z", "--others", "--exclude-standard"]).split("\0"))
    if (path !== "" && isLinted(path)) {
      const lines = readFileSync(resolve(root, path), "utf8").split("\n").length;
      for (let at = 1; at <= lines; at += 1) entry(path).added.add(at);
      entry(path).hunks.push({ from: 0, count: 0, to: 1, toCount: lines });
    }
  return files;
}

/** A `-U0` hunk header's lines: where its removed lines start and how many, and its added ones. */
function hunkOf(line) {
  const [from, count, to, toCount] = (
    /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/u.exec(line) ?? []
  )
    .slice(1)
    .map((number) => Number(number ?? 1));
  return { from, count, to, toCount };
}

/** Git's `-U0` hunks from text `before` to text `after`, read as text: no repository is read or written. */
function textHunks(before, after) {
  const folder = mkdtempSync(join(tmpdir(), "comment-limits-"));
  try {
    writeFileSync(join(folder, "a"), before);
    writeFileSync(join(folder, "b"), after);
    const args = ["diff", "--no-index", "--no-color", "--no-ext-diff", "--text", "-U0", "a", "b"];
    let diff;
    try {
      diff = execFileSync("git", args, { cwd: folder, encoding: "utf8", maxBuffer: 1 << 30 });
    } catch (error) {
      // (exit status 1: the texts differ)
      if (error.status !== 1)
        throw new CannotRun(`git diff --no-index: ${String(error.stderr).trim()}`);
      diff = error.stdout;
    }
    return diff
      .split("\n")
      .filter((line) => line.startsWith("@@ "))
      .map(hunkOf);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

/** Git's hunks as scanner lines of the head (`spans`) and of the base (`baseSpans`), each with its gap. */
const scanned = (hunks, spans, baseSpans) =>
  hunks.map(({ from, count, to, toCount }) => ({
    added: scannerLines(range(to, toCount), spans),
    removed: scannerLines(range(from, count), baseSpans),
    gap: toCount === 0 ? (spans[to]?.[1] ?? 0) : (spans[to]?.[0] ?? to) - 1,
  }));

const touches = (comment, lines) => {
  for (let at = comment.line; at <= comment.endLine; at += 1) if (lines.has(at)) return true;
  return false;
};

/**
 * Where each of Git's lines of `text` (split at LF) stands in the scanner's, which also break at a lone CR, U+2028 and
 * U+2029: its first and last scanner line, by Git's 1-based line.
 */
function scannerSpans(text) {
  const spans = [null];
  let line = 1;
  for (const part of text.split("\n")) {
    const breaks = (part.match(/\r(?!$)|[\u2028\u2029]/gu) ?? []).length;
    spans.push([line, line + breaks]);
    line += breaks + 1;
  }
  return spans;
}

/** Git's lines `lines`, as the scanner's lines of the same text (`spans`). */
function scannerLines(lines, spans) {
  const mapped = new Set();
  for (const line of lines) {
    const [first, last] = spans[line] ?? [line, line];
    for (let at = first; at <= last; at += 1) mapped.add(at);
  }
  return mapped;
}

const range = (start, count) => Array.from({ length: count }, (_, at) => start + at);

/** A path Git printed as bytes (`latin1` text) as UTF-8 text; `null` when the bytes are no UTF-8. */
const gitName = (bytes) => {
  const name = Buffer.from(bytes, "latin1").toString("utf8");
  return Buffer.from(name).toString("latin1") === bytes ? name : null;
};

/** Whether a Git mode is a regular file's, not a link's, folder's or submodule's. */
const isRegularMode = (mode) => mode === "100644" || mode === "100755";

/**
 * The regular Markdown files the working tree renames against `mergeBase`, by Git's rename detection: old path to new.
 * A pair with a link or other non-regular end is left out.
 */
function documentRenames(root, mergeBase) {
  const fields = git(
    root,
    ["diff", "-z", "--raw", "-M", "--diff-filter=R", mergeBase, "--"],
    [],
    "latin1",
  ).split("\0");
  const renames = new Map();
  for (let at = 0; at + 2 < fields.length; at += 3) {
    const [oldMode, newMode] = fields[at].slice(1).split(" ");
    const from = gitName(fields[at + 1]);
    const to = gitName(fields[at + 2]);
    if (
      isRegularMode(oldMode) &&
      isRegularMode(newMode) &&
      from?.endsWith(".md") &&
      to?.endsWith(".md")
    )
      renames.set(from, to);
  }
  return renames;
}

/** The kind of each `mergeBase` tree entry by path: `file` (regular), `directory`, `absent`, or `unknown` (any other). */
function baseEntryKind(root, mergeBase) {
  const entries = new Map();
  const tree = git(root, ["ls-tree", "-r", "-t", "-z", mergeBase], [], "latin1");
  for (const field of tree.split("\0")) {
    const tab = field.indexOf("\t");
    if (tab < 0) continue;
    const mode = field.slice(0, tab).split(" ")[0];
    const path = gitName(field.slice(tab + 1));
    if (path !== null)
      entries.set(path, isRegularMode(mode) ? "file" : mode === "040000" ? "directory" : "unknown");
  }
  return (path) => entries.get(path) ?? "absent";
}

/** The paths the index records as submodules (Gitlinks), even where the working tree shows a plain folder or none. */
function indexGitlinks(root) {
  const links = new Set();
  for (const field of git(root, ["ls-files", "-s", "-z"], [], "latin1").split("\0")) {
    const tab = field.indexOf("\t");
    const path = tab < 0 ? null : gitName(field.slice(tab + 1));
    if (path !== null && field.startsWith("160000 ")) links.add(path);
  }
  return links;
}

/**
 * The kind of working-tree entry `path` without following a link, as `baseEntryKind`. A name too long to look up is
 * `absent` only where its folder's listing (cached in `parentNames`) lacks it; any other failure is `unknown`.
 */
function workingEntryKind(root, path, parentNames) {
  try {
    const stat = lstatSync(`${root}/${path}`);
    if (stat.isFile()) return "file";
    if (stat.isDirectory()) return "directory";
    return "unknown";
  } catch (error) {
    if (error.code === "ENOENT") return "absent";
    if (error.code === "ENAMETOOLONG") {
      const parent = posix.dirname(path);
      if (!parentNames.has(parent)) {
        try {
          parentNames.set(
            parent,
            new Set(readdirSync(`${root}/${parent}`, { encoding: "latin1" })),
          );
        } catch {
          parentNames.set(parent, null);
        }
      }
      const names = parentNames.get(parent);
      if (names !== null && !names.has(Buffer.from(posix.basename(path)).toString("latin1")))
        return "absent";
    }
    return "unknown";
  }
}

/**
 * Whether `reading`, walked one segment at a time through `kindAt`, names a regular file: `false` once a segment is
 * absent or a file before the last or a folder at it, `null` for an empty, `.` or `..` segment or an `unknown` entry.
 */
function literalFile(reading, kindAt) {
  const parts = reading.split("/");
  if (parts.some((segment) => ["", ".", ".."].includes(segment))) return null;
  let prefix = "";
  for (const [at, part] of parts.entries()) {
    prefix += at === 0 ? part : `/${part}`;
    const kind = kindAt(prefix);
    if (kind === "unknown") return null;
    if (at === parts.length - 1) return kind === "file";
    if (kind !== "directory") return false;
  }
  return false;
}

/**
 * A word's citation: leading marks, a path ending `.md` without whitespace, quotes, brackets, parentheses or `#`, then
 * an optional `#` fragment and trailing marks. A path holding such a character is no citation.
 */
const CITATION = /^([`"'([<{]*)([^`"'()[\]<>{}#\s]+?\.md)((?:#[^\s`"')\]>}]*)?[`"')\]>},;:!?.]*)$/u;

/**
 * The one regular file `word`, in a comment in `folder`, names in a tree (`kindAt`): its root path with a folder
 * (`CITATION`), when every run of whole characters keeping the path, marks or fragment in or out, read literally from
 * the root and from `folder` (`literalFile`), names that file and no other. `null` for a bare, relative or absolute
 * path, or a reading `literalFile` cannot tell.
 */
function citedFile(word, folder, kindAt) {
  const parts = CITATION.exec(word);
  if (parts === null) return null;
  const [, lead, file] = parts;
  if (!file.includes("/") || /^(?:\.{1,2})?\//u.test(file) || posix.normalize(file) !== file)
    return null;
  const characters = Array.from(word);
  const [first, last] = [
    Array.from(lead).length,
    Array.from(lead).length + Array.from(file).length,
  ];
  const named = new Set();
  for (let start = 0; start <= first; start += 1)
    for (let end = last; end <= characters.length; end += 1) {
      const run = characters.slice(start, end).join("");
      for (const reading of folder === "." ? [run] : [run, `${folder}/${run}`]) {
        const member = literalFile(reading, kindAt);
        if (member === null) return null;
        if (member) named.add(reading);
      }
    }
  return named.size === 1 && named.has(file) ? file : null;
}

/**
 * Whether the change from word `before` to word `after` of one comment in source file `path` only retargets a
 * citation of a renamed document: the same marks and fragment around two paths, each the one file its word names in
 * its own tree (`citedFile`, `inBase`, `inHead`), and the two a Git rename pair.
 */
function retargets(before, after, path, renames, inBase, inHead) {
  const [old, renamed] = [CITATION.exec(before), CITATION.exec(after)];
  if (old === null || renamed === null || old[1] !== renamed[1] || old[3] !== renamed[3])
    return false;
  const folder = posix.dirname(path);
  const from = citedFile(before, folder, inBase);
  return from !== null && renames.get(from) === citedFile(after, folder, inHead);
}

/**
 * The head comments of one file whose only change from the base comment they replace is retargeted citations
 * (`retargets`): each such comment and its base comment are paired one to one through Git's hunks (`hunks`, scanner
 * lines), every hunk that touches either replacing lines of both, and their words differ only in such citations.
 */
function retargetedComments(path, comments, baseComments, hunks, renames, inBase, inHead) {
  const overlaps = (comment, lines) => touches(comment, lines);
  const found = new Set();
  for (const comment of comments) {
    const own = hunks.filter(({ added }) => overlaps(comment, added));
    const pairs = baseComments.filter((old) => own.some(({ removed }) => overlaps(old, removed)));
    if (pairs.length !== 1) continue;
    const [old] = pairs;
    const theirs = hunks.filter(({ removed }) => overlaps(old, removed));
    // (each hunk that touches either comment replaces lines of both, and touches no other comment)
    const reciprocal = [...new Set([...own, ...theirs])].every(
      ({ added, removed }) =>
        overlaps(comment, added) &&
        overlaps(old, removed) &&
        comments.filter((each) => overlaps(each, added)).length === 1 &&
        baseComments.filter((each) => overlaps(each, removed)).length === 1,
    );
    if (!reciprocal) continue;
    const [before, after] = [wordsOf(old).split(" "), wordsOf(comment).split(" ")];
    if (before.length !== after.length || before.join(" ") === after.join(" ")) continue;
    if (
      before.every(
        (word, at) =>
          word === after[at] || retargets(word, after[at], path, renames, inBase, inHead),
      )
    )
      found.add(comment);
  }
  return found;
}

/**
 * The working tree's comments new or changed since `mergeBase`, HEAD's with `base` or the tree `base`: per touched
 * file, those on an added line (`edited`; by default not one whose words a base comment has) and those of a unit the
 * change touches (`touched`). `changed` maps each path to its added lines, `code` to its head and base text or `null`.
 */
export function changedComments(root, base, { includeBaseMatches = false } = {}) {
  const object = (type) =>
    git(root, ["rev-parse", "--verify", "--quiet", `${base}^{${type}}`], [1])?.trim();
  const isTree = object("commit") === undefined;
  const mergeBase = isTree ? object("tree") : git(root, ["merge-base", "HEAD", base], [1])?.trim();
  if (mergeBase === undefined)
    throw new CannotRun(
      isTree ? `${base} is no commit and no tree` : `HEAD and ${base} have no merge base`,
    );
  const changed = changes(root, mergeBase);
  const renames = documentRenames(root, mergeBase);
  const inBaseTree = renames.size === 0 ? null : baseEntryKind(root, mergeBase);
  const headGitlinks = renames.size === 0 ? new Set() : indexGitlinks(root);
  const headKinds = new Map();
  const headParentNames = new Map();
  const inHeadTree = (file) => {
    if (!headKinds.has(file))
      headKinds.set(
        file,
        headGitlinks.has(file) ? "unknown" : workingEntryKind(root, file, headParentNames),
      );
    return headKinds.get(file);
  };
  /** The words of every comment in the base of the files the change touches. */
  const inBase = new Set();
  /** Each file's comments, scanner lines and text in the base. */
  const bases = new Map();
  for (const path of changed.keys()) {
    const text = git(root, ["cat-file", "blob", `${mergeBase}:${path}`], [128]);
    if (text === null) continue;
    const comments = commentGroups(path, text);
    for (const comment of comments) inBase.add(wordsOf(comment));
    bases.set(path, { comments, spans: scannerSpans(text), text });
  }
  const files = [];
  const code = [];
  for (const [path, { added, hunks }] of changed) {
    const before = bases.get(path) ?? { comments: [], spans: [], text: null };
    const exists = existsSync(resolve(root, path));
    const text = exists ? readFileSync(resolve(root, path), "utf8") : null;
    const spans = exists ? scannerSpans(text) : [];
    // (`changes` keeps hunks under the head's path, so a deleted file has none: its lines are removed whole)
    const lines =
      exists || before.text === null
        ? scanned(hunks, spans, before.spans)
        : [{ added: new Set(), removed: new Set(range(1, before.spans.at(-1)[1])), gap: 0 }];
    code.push({ path, head: text, base: before.text, hunks: lines, spans });
    if (!exists) continue;
    const addedLines = scannerLines(added, spans);
    const comments = commentGroups(path, text);
    const retargeted =
      renames.size === 0 || includeBaseMatches
        ? new Set()
        : retargetedComments(
            path,
            comments,
            before.comments,
            lines,
            renames,
            inBaseTree,
            inHeadTree,
          );
    files.push({
      path,
      text,
      comments,
      edited: new Set(
        comments.filter(
          (comment) =>
            touches(comment, addedLines) &&
            (includeBaseMatches || !inBase.has(wordsOf(comment))) &&
            !retargeted.has(comment),
        ),
      ),
      hunks: lines,
    });
  }
  const units = touchedUnits(againstFormatted(root, code));
  // (a generated file's comments are outside the rule, a touched unit's too)
  for (const file of files)
    file.touched = generated(file.comments)
      ? new Map()
      : unitComments(file.text, file.comments, units.get(file.path) ?? []);
  return { mergeBase, changed, files, code };
}

/**
 * The change `code` against each base as the repository's Prettier writes it: for a head Prettier has formatted, what
 * changed beyond formatting. A file Prettier does not format keeps its comparison with the base as committed; so does
 * every file, with one line on stderr, where there is a file to compare and this checkout resolves no Prettier.
 */
function againstFormatted(root, code) {
  const both = code.filter(({ head, base }) => head !== null && base !== null);
  const formatted = formattedTexts(
    root,
    both.map(({ path, base }) => ({ path, text: base })),
  );
  if (formatted === null) {
    process.stderr.write(
      "touched units: this checkout resolves no Prettier, so each base is compared as committed, and a change " +
        "Prettier alone makes counts as touched\n",
    );
    return code;
  }
  return code.map((file) => {
    const text = formatted.get(file.path) ?? null;
    if (text === null || text === file.base) return file;
    const hunks = scanned(textHunks(text, file.head), file.spans, scannerSpans(text));
    return { ...file, base: text, hunks };
  });
}

export function checkChanged(root, base) {
  const { mergeBase, files } = changedComments(root, base);
  const found = [];
  const kept = [];
  let read = 0;
  let inUnits = 0;
  for (const { path, text, comments, edited, touched } of files) {
    const reads = (comment) => {
      if (edited.has(comment)) return { any: true };
      const scope = touched.get(comment);
      return { any: scope !== undefined, scope };
    };
    const result = findings(path, text, comments, reads);
    found.push(...result.found);
    kept.push(...result.kept);
    read += result.read;
    inUnits += comments.filter((comment) => !edited.has(comment) && touched.has(comment)).length;
  }
  return { found, read, inUnits, kept, mergeBase, ...longComments(root, mergeBase) };
}

/**
 * The long comments' markers in the files `checkAll` reads under `root` (`exceptions`), and how many more those are than
 * at `rev` (`added`). An unchanged file counts the same at both, so its text at `rev` is not read.
 */
function longComments(root, rev) {
  const count = (path, text) =>
    text.includes(LONG_COMMENT) ? markers(commentGroups(path, text)) : 0;
  const listed = git(root, ["grep", "-l", "-z", "-F", LONG_COMMENT, rev, "--"], [1]) ?? "";
  const changed = new Set(
    git(root, ["diff", "-z", "--name-only", "--no-renames", rev, "--"]).split("\0"),
  );
  const before = new Set(listed.split("\0").map((entry) => entry.slice(rev.length + 1)));
  let exceptions = 0;
  let added = 0;
  for (const path of checkedFiles(root)) {
    const held = count(path, readFileSync(resolve(root, path), "utf8"));
    exceptions += held;
    if (changed.has(path) || !before.has(path)) added += held;
  }
  for (const path of before)
    if (changed.has(path) && isLinted(path))
      added -= count(path, git(root, ["cat-file", "blob", `${rev}:${path}`]));
  return { exceptions, added };
}

/** Every comment of every linted file under `root`, each refused case. */
export function checkAll(root) {
  const found = [];
  let read = 0;
  let exceptions = 0;
  for (const path of checkedFiles(root)) {
    const text = readFileSync(resolve(root, path), "utf8");
    const comments = commentGroups(path, text);
    const result = findings(path, text, comments, () => ({ any: true }));
    found.push(...result.found);
    read += result.read;
    exceptions += markers(comments);
  }
  return { found, read, exceptions };
}

const USAGE = "usage: check-comment-limits.mjs --base REV | --all";

function main(args) {
  const root = process.cwd();
  let result;
  let scope;
  if (args.length === 1 && args[0] === "--all") {
    result = checkAll(root);
    scope = "every comment";
  } else if (args.length === 2 && args[0] === "--base" && !args[1].startsWith("-")) {
    result = checkChanged(root, args[1]);
    scope =
      `new or changed since ${args[1]} (merge base ${result.mergeBase.slice(0, 9)}), ` +
      `${result.inUnits} of them only in a unit it touches`;
  } else throw new CannotRun(USAGE);
  for (const { fileName, line, column, message } of result.found)
    console.log(`${fileName}:${line}:${column}: ${message}`);
  for (const { fileName, line, reason, why } of result.kept ?? [])
    console.log(
      `check-comment-limits: a ${LONG_COMMENT} marker at ${fileName}:${line}${why}: ${reason}`,
    );
  const refused = new Set(result.found.map(({ fileName, line }) => `${fileName}:${line}`)).size;
  console.log(`check-comment-limits: ${result.read} comments read, ${scope}; ${refused} refused`);
  console.log(
    `check-comment-limits: ${LONG_COMMENT} exceptions: ${result.exceptions} in the tree` +
      (result.added === undefined
        ? ""
        : `, ${result.added < 0 ? "" : "+"}${result.added} against the merge base`),
  );
  return refused > 0 ? 1 : 0;
}

if (import.meta.main)
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (error) {
    if (!(error instanceof CannotRun)) throw error;
    console.error(`check-comment-limits: ${error.message}`);
    process.exitCode = 2;
  }
