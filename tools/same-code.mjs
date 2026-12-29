#!/usr/bin/env node
// Answers whether a change leaves the code that runs the same, or whether two deltas are the same change (a stacked
// pull request before and after its parent lands). Run it in the change's Git repository:
//
//   node tools/same-code.mjs BASE [HEAD]   (HEAD by default; commits only, not the worktree)
//   node tools/same-code.mjs --pair A_BASE A_HEAD [--pair] B_BASE B_HEAD
//   node tools/same-code.mjs --trees A B [PATH...]
//   node tools/same-code.mjs --baseline REPLAYED LANDED...
//
// For each file changed from the merge base of BASE and HEAD to HEAD it prints one line: `added` or `deleted` for a
// file that runs (`.ts`, `.tsx`, `.js`, `.mjs`, `.cjs`, `.vue`), which counts as differing; for a modified `CODE` file,
// `same` when only its spacing and `PLAIN` comments changed (its tokens, its syntax tree and each other comment, by its
// text, its place among the tokens and the lines from it to the code it reaches, are equal), `DIFFERS` when its mode, a
// token, its syntax or such a comment differs; otherwise `not compared (<why>)`: another file added or deleted, a modified `.tsx`,
// `.vue` or `.json` file, a symlink, a file that is not UTF-8, does not parse or holds text that is no token, spacing or
// comment, or a TypeScript file whose types alone changed, which other files' JavaScript can read (a const enum's
// values, whether an import is a value). TypeScript is this tool's checkout's. The last line gives the counts and the
// commits compared, a ref's beside its name (`origin/main (341cdcb95f)`), which can move between two runs. With
// `--pair`, each delta runs from its pair's merge base, and each file either delta changes is judged by these rules from
// A's change applied to B's base (Git's three-way file merge where B's base differs from A's there) to B_HEAD; a file of
// any kind whose two sides are equal is `same`. Where A's change does not apply, a regular file in all four commits is
// judged by its two deltas alone (#6341): the lines each removes, in order, then those it adds, in order (`git diff
// --text -U0`), wherever its hunks stand or split, and its mode change, compared as bytes, spacing and comments too:
// `same delta`, counted as `same`, or `DIFFERS (delta)` with each line in one delta only below it, quoted with `\xHH`
// escapes where it is not UTF-8, holds a control character other than a tab or begins with `"`; any other file is `not
// compared (does not apply to B's base)`.
// With `--trees`, the files are those that differ between A's tree and B's, A old and B new, with no merge base, or
// only those at the PATHs given (taken literally, a folder for every file under it); a file in one tree only is
// `added` or `deleted`, which counts as differing whatever its kind, and a PATH in neither tree is `not compared (in
// neither tree)`. Use it where B is not A's change on A's base, as for a landed head against the head that was
// replayed: the plain form counts from their merge base, so a base that moved can hide a change or show one that is
// not there (#4841).
// With `--baseline`, the files are those the central queue's `sx-fill key` hashes for each commit: the paths
// `INPUTS` lists, in order (without the list, the `src` tree); the oracle library, `ORACLE_ENTRY` and the files of its
// folder it imports through `./*.js`, followed, by name; and the install inputs (`PNPM_INPUTS` and every file under
// `patches/` where `pnpm-lock.yaml` exists, else `package-lock.json`). A listed or oracle file that differs is judged by
// the rules above; an install input that differs, a path listed or an oracle name at one commit only, an oracle name at
// another path and the list in another order are `DIFFERS`; a listed path its commit lacks, and `src` trees that differ
// with no list at either, are `not compared`. Exit 0 says LANDED's baseline inputs differ from REPLAYED's only in
// spacing and plain comments: the landing replay stands (#4841). Several LANDED give each one's lines in turn, its
// counts last, and the worst exit status: a file version is parsed once for all of them, as for a long landing list.
//
// `same` protects the replay's verdict alone (#5898): a comment is read where the replay's build or run can read it
// (`READ`), plain otherwise. The build's TypeScript (`tsc` 7.0.2) reads a comment that holds `@` (a pragma, `@ts-…`, a
// JSDoc tag, `{@link a}` a use of `a` under `noUnusedLocals`; TypeScript 6.0.3 reads an escaped tag too) and a `///`
// directive; Vite's rolldown reads `#__PURE__` and `#__NO_SIDE_EFFECTS__` (`@__PURE__` and `@vite-ignore` hold `@`) and
// keeps a licence (`/*!`, `//!`, `@license`, `@preserve`); it and Node read `sourceMappingURL` and `sourceURL`. No
// comment is read by the replay's code as it runs: the family runner hashes its own file and `compiler-replay.mjs`
// prints its header as usage, and neither enters a compared result. The lint and repository checks read more (lint
// directives, `long-comment`, `EVIDENCE:`, forecasts, cited names), and CI runs them on every landing after the
// replay, so an edit that changes their findings fails the landing's CI and never lets a wrong replay verdict stand. A
// plain comment's lines count only within a read comment's place, up to the next token and on the line it reaches:
// TypeScript copies comments into `dist`, where they move only lines, and no compared result holds a line (a refusal
// by its first line, an error's place without its line, `throwPlace`, and no stack `sites`). `same` says a replay's
// results stand, not its exact-build artifacts: the compiled tree's hash, the family runner's hash of itself, stack
// lines and `facts` stay tied to the run that made them.
// A file in which either side holds `@ts` in a comment, in any case (`DIRECTIVE`: a superset of every spelling of a
// TypeScript directive the compiler takes, `@ts-expect-errorX` among them), is compared byte for byte, `DIFFERS (a file
// with a TypeScript directive)` where its bytes differ: which line a directive reaches turns on the exact text around
// it (a line break, a no-break space or a byte order mark before a comment between them). No file that `--baseline`
// reads on main holds one (#5899).
//
// Exit status: 0 when every changed file is `same`, and for `--help`; 1 when one differs; 2 when none differs but a file
// was not compared; 3 when it cannot run (no BASE or pair, a commit Git cannot read, no TypeScript, output it cannot
// write).

import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync, writeSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const REGULAR = new Set(["100644", "100755"]);
/** The mode Git gives a side where the file does not exist. */
const ABSENT = "000000";
const RUNS = /\.(?:ts|tsx|js|mjs|cjs|vue)$/u;
/** The files whose tokens it compares; `TYPED` are TypeScript's. */
const CODE = /\.(?:ts|mts|cts|js|mjs|cjs)$/u;
const TYPED = /\.[mc]?ts$/u;
/** What the replay's build or run reads in a comment (header): `@`, `///`, a licence, an annotation, a source map. */
const READ = /@|^\/\/\/\s*<|^\/[/*]!|#__|sourceMappingURL|sourceURL/u;
/** A plain comment, which the replay neither builds nor runs on: no `READ` in it. */
const PLAIN = (comment) => !READ.test(comment);
/** A TypeScript directive comment, whose file is compared byte for byte (header). */
const DIRECTIVE = /@ts/iu;
/** Spacing, or one comment, as ECMAScript reads them. */
const TRIVIA = /\s+|\/\/[^\r\n\u2028\u2029]*|\/\*[\s\S]*?\*\//uy;
const INPUTS = "tests/families/baseline-inputs.txt";
const ORACLE_ENTRY = "type-core-oracles.js";
const ORACLES = "tests/helpers";
const BREAK = /\r\n|[\n\r\u{2028}\u{2029}]/gu;
/** sx-fill's import pattern and list lines as Python reads them: its `\s`, and its line breaks between list lines. */
const IMPORTED =
  // oxlint-disable-next-line no-control-regex -- EVIDENCE: external contract: Python's `\s` matches U+001C to U+001F.
  /from[\t-\r\x1c-\x20\x85\xa0\u{1680}\u{2000}-\u{200a}\u{2028}\u{2029}\u{202f}\u{205f}\u{3000}]+"\.\/([^"/]+\.js)"/gu;
// oxlint-disable-next-line no-control-regex -- EVIDENCE: external contract: Python breaks lines at U+001C to U+001E.
const LINES = /\r\n|[\n\v\f\r\x1c-\x1e\x85\u{2028}\u{2029}]/u;
const PNPM_INPUTS = new Set([
  "pnpm-lock.yaml",
  "pnpm-workspace.yaml",
  ".npmrc",
  ".pnpmfile.cjs",
  ".pnpmfile.mjs",
]);
/** UTF-8 that keeps a byte order mark, which Node refuses before a shebang. */
const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
let ts;

const git = (...args) =>
  execFileSync("git", args, { maxBuffer: 1 << 28, stdio: ["ignore", "pipe", "pipe"] });
const USAGE =
  "usage: node tools/same-code.mjs BASE [HEAD], or --pair A_BASE A_HEAD B_BASE B_HEAD to compare two deltas, " +
  "or --trees A B [PATH...] to compare exactly two trees, as a landed head against the head that was replayed, " +
  "or --baseline REPLAYED LANDED... to compare what the baseline key of each holds. Exit 0: every changed file is the " +
  "same; 1: one differs; 2: none differs, but a file was not compared; 3: it could not run";

/** A path as Git gave its bytes, or other `bytes`, quoted with `\xHH` escapes when not UTF-8 or where `unsafe` matches. */
function shown(bytes, unsafe = /[\p{Cc}\p{Cf}"\\]/u) {
  try {
    const text = utf8.decode(bytes);
    if (!unsafe.test(text)) return text;
  } catch {}
  const plain = (byte) => byte >= 0x20 && byte < 0x7f && byte !== 0x22 && byte !== 0x5c;
  const escaped = [...bytes].map((byte) =>
    plain(byte) ? String.fromCharCode(byte) : `\\x${byte.toString(16).padStart(2, "0")}`,
  );
  return `"${escaped.join("")}"`;
}

/** What `read` gives for a blob, read once: `kept` holds it by `key`. */
function once(kept, key, read) {
  if (!kept.has(key)) kept.set(key, read());
  return kept.get(key);
}
const [sides, texts] = [new Map(), new Map()];

/** `readSide`'s answer for a stored blob, by its blob and name. */
const sideOf = (side, fileName) =>
  side.bytes === undefined
    ? once(sides, `${side.blob} ${fileName}`, () => readSide(side, fileName))
    : readSide(side, fileName);

/** A text that is only compared whole, by its digest: a long list's file versions are all held at once. */
const digest = (text) => createHash("sha256").update(text).digest("base64");

/**
 * One side of a modified `CODE` file: its JavaScript (none for a declaration file, which TypeScript does not emit and
 * reads as a `.ts` file for its syntax errors), its syntax tree printed without comments, and its tokens and read
 * comments with their places; or why it has none.
 */
function readSide(side, fileName) {
  let text;
  try {
    text = utf8.decode(side.bytes ?? git("cat-file", "blob", side.blob));
  } catch (error) {
    if (error instanceof TypeError) return { why: "not UTF-8" };
    throw error;
  }
  const declarations = /\.d\.[mc]?ts$/u.test(fileName);
  const { outputText, diagnostics } = ts.transpileModule(text, {
    fileName: declarations ? "declarations.ts" : fileName,
    reportDiagnostics: true,
    compilerOptions: {
      removeComments: true,
      target: ts.ScriptTarget.ESNext,
      module: ts.ModuleKind.Preserve,
    },
  });
  if (diagnostics.length) return { why: "does not parse" };
  const source = ts.createSourceFile(
    fileName,
    text,
    ts.ScriptTarget.ESNext,
    false,
    TYPED.test(fileName) ? ts.ScriptKind.TS : ts.ScriptKind.JS,
  );
  const read = tokensOf(source, text);
  if (read === undefined) return { why: "text that is no token, spacing or comment" };
  return {
    javascript: digest(declarations ? "" : outputText),
    printed: digest(ts.createPrinter({ removeComments: true }).printFile(source)),
    ...read,
    tokens: digest(read.tokens),
  };
}

/**
 * `source`'s `tokens`, each `[kind, text]`, and its `comments`, each one that is not `PLAIN` (a byte order mark and a
 * shebang too) with its place: `[text, tokens before it, tokens before it on its line, the comments and line breaks
 * between it and the next token, the line it reaches as its count of tokens and the line breaks before it]`, as JSON;
 * and whether a comment holds a `DIRECTIVE`. Undefined where text between two tokens is not spacing and comments alone.
 */
function tokensOf(source, text) {
  const tokens = [];
  // (the line breaks before each token, and each read comment's record with what it still gathers)
  const breaks = [];
  const comments = [];
  let open = [];
  let directive = false;
  let broke = 0;
  const bom = text.startsWith("\u{feff}");
  let end = bom ? 1 : 0;
  const shebang = bom ? undefined : ts.getShebang(text);
  for (const fixed of [bom ? "\u{feff}" : undefined, shebang])
    if (fixed !== undefined) comments.push({ text: fixed, at: 0, broke: true, gap: "" });
  end += shebang?.length ?? 0;
  const skip = (stop) => {
    while (end < stop) {
      TRIVIA.lastIndex = end;
      const [found] = TRIVIA.exec(text) ?? [];
      if (found === undefined || TRIVIA.lastIndex > stop) return false;
      const comment = found.startsWith("/");
      if (comment && DIRECTIVE.test(found)) directive = true;
      const piece = comment ? found : "\n".repeat(found.match(BREAK)?.length ?? 0);
      for (const record of open) record.gap += piece;
      if (comment && !PLAIN(found)) {
        const record = { text: found, at: tokens.length, broke: broke > 0, gap: "" };
        comments.push(record);
        open.push(record);
      }
      broke += comment ? (found.match(BREAK)?.length ?? 0) : piece.length;
      end = TRIVIA.lastIndex;
    }
    return end === stop;
  };
  let read = true;
  const visit = (node) => {
    if (node.kind >= ts.SyntaxKind.FirstJSDocNode && node.kind <= ts.SyntaxKind.LastJSDocNode)
      return;
    const children = node.getChildren(source);
    if (children.length) return children.forEach(visit);
    const start = node.getStart(source);
    if (start === node.end || !read) return;
    read = skip(start);
    tokens.push([node.kind, text.slice(start, node.end)]);
    breaks.push(broke);
    [open, broke, end] = [[], 0, node.end];
  };
  visit(source);
  if (!read || !skip(text.length)) return undefined;
  // (a directive acts on its own line or on the line after it, as `@ts-expect-error` does)
  const placed = comments.map(({ text: comment, at, broke: before, gap }) => {
    let own = 0;
    for (let token = at - 1; !before && token >= 0; token--) {
      own++;
      if (breaks[token] > 0) break;
    }
    const lines = [];
    for (let token = at; token < tokens.length && lines.length <= 1; token++)
      if (token === at || breaks[token] > 0) lines.push([token === at ? 0 : breaks[token], 1]);
      else lines.at(-1)[1]++;
    return [comment, at, own, gap, lines.slice(0, 1)];
  });
  return { tokens: JSON.stringify(tokens), comments: JSON.stringify(placed), directive };
}

/** A file's verdict from `before` to `after`, each `{ mode, blob }` as Git gives them, with `bytes` when not stored. */
function outcome(before, after, path) {
  if (before.mode === after.mode && (before.mode === ABSENT || before.blob === after.blob))
    return "same";
  const change = before.mode === ABSENT ? "added" : after.mode === ABSENT ? "deleted" : undefined;
  if (change) return RUNS.test(path) ? change : `not compared (${change})`;
  if (!REGULAR.has(before.mode) || !REGULAR.has(after.mode))
    return "not compared (not a regular file)";
  if (!CODE.test(path)) return "not compared (not .ts or .js)";
  if (before.mode !== after.mode) return `DIFFERS (mode ${before.mode} to ${after.mode})`;
  const [old, now] = [sideOf(before, path), sideOf(after, path)];
  if (old.why || now.why) return `not compared (${old.why ?? now.why})`;
  if (old.directive || now.directive) return "DIFFERS (a file with a TypeScript directive)";
  // (a read comment's place counts its tokens, so it is compared where the tokens are equal, elsewhere by its text)
  if (old.printed === now.printed && old.tokens === now.tokens)
    return old.comments === now.comments ? "same" : "DIFFERS (a read comment or its lines)";
  if (old.printed === now.printed || !TYPED.test(path) || old.javascript !== now.javascript)
    return "DIFFERS";
  const texts = (comments) => JSON.stringify(JSON.parse(comments).map(([text]) => text));
  return texts(old.comments) === texts(now.comments)
    ? "not compared (types only)"
    : "DIFFERS (a read comment or its lines)";
}

/**
 * Each file changed from `from` to `to`, by its path's bytes read as Latin-1: `{ path, before, after }`, the path's
 * bytes and each side's `{ mode, blob }`, in Git's order; with `paths`, only the files at those literal paths.
 */
function changes(from, to, paths = []) {
  // Each entry is `:<old mode> <new mode> <old blob> <new blob> <status>`, NUL, the path's bytes, NUL.
  const options = [
    "--raw",
    "-z",
    "--no-abbrev",
    "--no-renames",
    "--no-relative",
    "--ignore-submodules=none",
  ];
  const literal = paths.length ? ["--literal-pathspecs"] : [];
  const raw = git(...literal, "diff", ...options, from, to, "--", ...paths);
  const files = new Map();
  for (let start = 0; start < raw.length;) {
    const metaEnd = raw.indexOf(0, start);
    const pathEnd = raw.indexOf(0, metaEnd + 1);
    const [oldMode, newMode, oldBlob, newBlob] = raw
      .toString("latin1", start + 1, metaEnd)
      .split(" ");
    const path = raw.subarray(metaEnd + 1, pathEnd);
    files.set(path.toString("latin1"), {
      path,
      before: { mode: oldMode, blob: oldBlob },
      after: { mode: newMode, blob: newBlob },
    });
    start = pathEnd + 1;
  }
  return files;
}

const equal = (a, b) => a.mode === b.mode && (a.mode === ABSENT || a.blob === b.blob);

/**
 * Git's trivial three-way result of one part: `a` where B kept the base, `b` where A kept it, either where both are
 * equal; otherwise undefined.
 */
const trivial = (base, a, b, same) =>
  same(base, b) ? a : same(base, a) ? b : same(a, b) ? a : undefined;

/**
 * A's change of a file (`aBefore` to `aAfter`) applied to `bBefore`, or undefined when it does not apply: the trivial
 * result of the whole entry, else, for regular files, of the mode and of the content apart, the content by Git's file
 * merge where neither is trivial.
 */
function applied(aBefore, aAfter, bBefore) {
  const entry = trivial(aBefore, aAfter, bBefore, equal);
  if (entry !== undefined) return entry;
  if (![aBefore, aAfter, bBefore].every(({ mode }) => REGULAR.has(mode))) return undefined;
  const same = (x, y) => x === y;
  const mode = trivial(aBefore.mode, aAfter.mode, bBefore.mode, same);
  if (mode === undefined) return undefined;
  const stored = trivial(aBefore.blob, aAfter.blob, bBefore.blob, same);
  if (stored !== undefined) return { mode, blob: stored };
  const merged = spawnSync(
    "git",
    ["merge-file", "-p", "--object-id", bBefore.blob, aBefore.blob, aAfter.blob],
    { maxBuffer: 1 << 28, stdio: ["ignore", "pipe", "pipe"] },
  );
  if (merged.error) throw merged.error;
  // (any other status is a count of conflicts, or Git's refusal, as of a binary file)
  if (merged.status !== 0) return undefined;
  const blob = execFileSync("git", ["hash-object", "--no-filters", "--stdin"], {
    input: merged.stdout,
    encoding: "latin1",
  }).trim();
  return { mode, blob, bytes: merged.stdout };
}

/**
 * The removed and added lines and missing-newline notes of `git diff`'s `output` (Latin-1), in order, without the
 * context lines a configured `diff.interHunkContext` puts between two hunks.
 */
const hunkLines = (output) => {
  const lines = output.split("\n").slice(0, -1);
  const first = lines.findIndex((line) => line.startsWith("@@"));
  return first < 0 ? [] : lines.slice(first).filter((line) => /^[-+\\]/u.test(line));
};
/**
 * `hunkLines`' removed lines, then its added ones, each one entry with the missing-newline note after it joined by
 * `\n`, so that a line between two edits in one base only, which splits one hunk in two, leaves a delta the same.
 */
const removedThenAdded = (lines) => {
  const kept = { "-": [], "+": [] };
  let last;
  for (const line of lines) {
    if (line[0] === "\\") last[last.length - 1] += `\n${line}`;
    else (last = kept[line[0]]).push(line);
  }
  return [...kept["-"], ...kept["+"]];
};
const DIFF = ["--no-color", "--no-ext-diff", "--no-textconv", "--text", "--unified=0"];
/** A delta's line shown as itself unless `shown` must quote it: not UTF-8, a control character but a tab, a `"` first. */
const UNSAFE_LINE = /^"|\p{Cf}|(?!\t)\p{Cc}/u;

/**
 * A regular file's two deltas (`aBefore` to `aAfter`, `bBefore` to `bAfter`) compared as the header says: `["same
 * delta"]`, or `"DIFFERS (delta)"` and the lines in one delta only; undefined for any other file.
 */
function deltas(aBefore, aAfter, bBefore, bAfter) {
  if (![aBefore, aAfter, bBefore, bAfter].every(({ mode }) => REGULAR.has(mode))) return undefined;
  const delta = (before, after) => [
    ...(before.mode === after.mode ? [] : [`mode ${before.mode} to ${after.mode}`]),
    ...(before.blob === after.blob
      ? []
      : removedThenAdded(
          hunkLines(git("diff", ...DIFF, before.blob, after.blob).toString("latin1")),
        )),
  ];
  const [a, b] = [delta(aBefore, aAfter), delta(bBefore, bAfter)];
  if (a.length === b.length && a.every((line, at) => line === b[at])) return ["same delta"];
  const folder = mkdtempSync(join(tmpdir(), "same-code-"));
  try {
    // (each entry one line in hex, so that Git's diff matches a line and its missing-newline note only together)
    const write = (name, entries) => {
      const hex = entries.map((entry) => `${Buffer.from(entry, "latin1").toString("hex")}\n`);
      writeFileSync(join(folder, name), hex.join(""));
      return join(folder, name);
    };
    const compared = spawnSync(
      "git",
      ["diff", "--no-index", ...DIFF, write("a", a), write("b", b)],
      { maxBuffer: 1 << 28 },
    );
    if (compared.status !== 1) throw new Error(`git diff --no-index: ${compared.stderr}`);
    const only = hunkLines(compared.stdout.toString("latin1"))
      .filter((line) => line[0] === "-" || line[0] === "+")
      .flatMap((line) =>
        Buffer.from(line.slice(1), "hex")
          .toString("latin1")
          .split("\n")
          .map(
            (part) =>
              `  ${line[0] === "-" ? "A" : "B"} only: ${shown(Buffer.from(part, "latin1"), UNSAFE_LINE)}`,
          ),
      );
    return ["DIFFERS (delta)", ...only];
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

/** Each changed file's line, in path order, with any lines `judge` gives below it, and the counts after them. */
function verdicts(files, judge, span) {
  const lines = [];
  let differ = 0;
  let notCompared = 0;
  for (const file of files) {
    const [result, ...below] = [judge(file)].flat();
    if (result.startsWith("not compared")) notCompared++;
    else if (result !== "same" && result !== "same delta") differ++;
    lines.push(`${result} ${shown(file.path)}`);
    // (one at a time: a spread of a large delta's lines would overflow the call stack)
    for (const line of below) lines.push(line);
  }
  const counts = `${differ} differ, ${notCompared} not compared`;
  lines.push(`${files.length} changed files ${span}, ${counts}`);
  return { lines, status: differ ? 1 : notCompared ? 2 : 0 };
}

function single(base, head) {
  const [old, now] = [commitOf(base), commitOf(head)];
  const { from, text } = mergeBase(old, now, base);
  return verdicts(
    [...changes(from, now).values()],
    ({ path, before, after }) => outcome(before, after, path.toString("latin1")),
    `from ${text} to ${named(head, now)}`,
  );
}

function pairs(aBase, aHead, bBase, bHead) {
  const [aNow, bNow] = [commitOf(aHead), commitOf(bHead)];
  const [{ from: aFrom, text: aText }, { from: bFrom, text: bText }] = [
    mergeBase(commitOf(aBase), aNow, aBase),
    mergeBase(commitOf(bBase), bNow, bBase),
  ];
  const [a, b, bases] = [changes(aFrom, aNow), changes(bFrom, bNow), changes(aFrom, bFrom)];
  const files = [...new Set([...a.keys(), ...b.keys()])].map((key) => {
    const { path } = a.get(key) ?? b.get(key);
    // (a side neither delta changes is its base's; the bases' diff gives one base from the other)
    const aBefore = a.get(key)?.before ?? bases.get(key)?.before ?? b.get(key).before;
    const bBefore = b.get(key)?.before ?? bases.get(key)?.after ?? a.get(key).before;
    return {
      path,
      aBefore,
      aAfter: a.get(key)?.after ?? aBefore,
      bBefore,
      bAfter: b.get(key)?.after ?? bBefore,
    };
  });
  files.sort((x, y) => Buffer.compare(x.path, y.path));
  return verdicts(
    files,
    ({ path, aBefore, aAfter, bBefore, bAfter }) => {
      const expected = applied(aBefore, aAfter, bBefore);
      if (expected !== undefined) return outcome(expected, bAfter, path.toString("latin1"));
      return (
        deltas(aBefore, aAfter, bBefore, bAfter) ?? "not compared (does not apply to B's base)"
      );
    },
    `in A from ${aText} to ${named(aHead, aNow)} or B from ${bText} to ${named(bHead, bNow)}`,
  );
}

const inTree = (commit, path) =>
  git("--literal-pathspecs", "ls-tree", "--name-only", commit, "--", path).length > 0;

/**
 * `operand` as one commit's ID: Git resolves it to one object (an answer that is not one ID, as `^X`'s exclusion, is
 * refused), then Git peels that ID to a commit, refusing any object that is not one or a tag of one. The type is asked
 * of the object, never read from the spelling, so a path inside a tree, as `HEAD:dir`, stops the tool too.
 */
function commitOf(operand) {
  const id = git("rev-parse", "--verify", "--end-of-options", operand).toString().trim();
  if (!/^[0-9a-f]{40}([0-9a-f]{24})?$/.test(id)) throw new Error(`${operand} is not one commit`);
  return git("rev-parse", "--verify", `${id}^{commit}`).toString().trim();
}

/** `operand` as the last line gives it: a commit's ID as it is, any other name with `commit`, the one compared. */
const named = (operand, commit) =>
  commit.startsWith(operand) ? operand : `${operand} (${commit.slice(0, 10)})`;

/**
 * The merge base of the commits `base` and `head`, `from`, and as the last line gives it, `text`: with `base`'s name,
 * `operand`, where it is another commit.
 */
function mergeBase(base, head, operand) {
  const from = git("merge-base", base, head).toString().trim();
  const short = from.slice(0, 10);
  return {
    from,
    text: base === from ? short : `${short}, the merge base with ${named(operand, base)},`,
  };
}

function trees(a, b, paths) {
  const [from, to] = [commitOf(a), commitOf(b)];
  const files = [...changes(from, to, paths).values()];
  for (const path of paths)
    if (!inTree(from, path) && !inTree(to, path))
      files.push({ path: Buffer.from(path), missing: true });
  files.sort((x, y) => Buffer.compare(x.path, y.path));
  return verdicts(
    files,
    ({ path, before, after, missing }) =>
      missing
        ? "not compared (in neither tree)"
        : before.mode === ABSENT
          ? "added"
          : after.mode === ABSENT
            ? "deleted"
            : outcome(before, after, path.toString("latin1")),
    `from the tree of ${named(a, from)} to that of ${named(b, to)}`,
  );
}

/** Each blob and link of `commit`'s tree, by its path's bytes read as Latin-1: `{ mode, blob }`. */
function treeOf(commit) {
  const files = new Map();
  for (const entry of git("ls-tree", "-r", "-z", "--full-tree", commit)
    .toString("latin1")
    .split("\0")) {
    const tab = entry.indexOf("\t");
    const [mode, type, blob] = entry.slice(0, tab).split(" ");
    if (type === "blob") files.set(entry.slice(tab + 1), { mode, blob });
  }
  return files;
}

/**
 * What `sx-fill key` hashes for `commit` (USAGE, `--baseline`): `listed`, the list's paths in order, or null without
 * it, and `src`, the `src` tree's ID; `oracles`, the oracle library's `{ path, mode, blob }` by name; `install`, the
 * install inputs by path; `tree`, every file by path; and `unread`, the files of these that are not UTF-8.
 */
function inventory(commit) {
  const tree = treeOf(commit);
  const unread = [];
  const text = (path) => {
    try {
      const { blob } = tree.get(path);
      return once(texts, blob, () => utf8.decode(git("cat-file", "blob", blob)));
    } catch (error) {
      if (!(error instanceof TypeError)) throw error;
      unread.push(path);
      return "";
    }
  };
  // (the tree's paths are its bytes read as Latin-1, a text's are UTF-8)
  const asTree = (path) => Buffer.from(path, "utf8").toString("latin1");
  const listed = tree.has(INPUTS)
    ? text(INPUTS)
        .split(LINES)
        .filter((line) => line !== "" && !line.startsWith("#"))
        .map(asTree)
    : null;
  const src = spawnSync("git", ["rev-parse", "--verify", "-q", `${commit}:src`], {
    encoding: "utf8",
  });
  const oracles = new Map();
  for (const pending = [ORACLE_ENTRY]; pending.length > 0;) {
    const name = pending.pop();
    const path = [`${ORACLES}/${name.replace(/\.js$/u, ".ts")}`, `${ORACLES}/${name}`]
      .map(asTree)
      .find((candidate) => tree.has(candidate));
    if (oracles.has(name) || path === undefined) continue;
    oracles.set(name, { path, ...tree.get(path) });
    for (const [, imported] of text(path).matchAll(IMPORTED)) pending.push(imported);
  }
  const pnpm = tree.has("pnpm-lock.yaml");
  const install = new Map(
    [...tree].filter(([path]) =>
      pnpm ? PNPM_INPUTS.has(path) || path.startsWith("patches/") : path === "package-lock.json",
    ),
  );
  return { listed, src: src.stdout.trim(), oracles, install, tree, unread };
}

/** Each line of `--baseline` (USAGE): the files `sx-fill key` hashes, from REPLAYED's (`a`) to LANDED's (`b`). */
function baseline(a, b) {
  const [replayed, landed] = [commitOf(a), commitOf(b)];
  const [old, now] = [inventory(replayed), inventory(landed)];
  const missing = { mode: ABSENT };
  const lines = new Map();
  const say = (path, result) => lines.set(path, lines.get(path) ?? result);
  const compared = new Map();
  const compare = (path, before, after) =>
    equal(before, after) || compared.set(path, [before, after]);
  for (const path of new Set([...old.install.keys(), ...now.install.keys()]))
    if (!equal(old.install.get(path) ?? missing, now.install.get(path) ?? missing))
      say(path, "DIFFERS (an install input)");
  for (const [side, at] of [
    [old, a],
    [now, b],
  ])
    for (const path of side.unread)
      say(path, `not compared (not UTF-8 at ${at}, so it has no key)`);
  const empty = [old, now].find((side) => side.listed?.length === 0);
  if (empty !== undefined)
    say(INPUTS, `not compared (it names no path at ${empty === old ? a : b})`);
  else if (old.listed === null || now.listed === null) {
    if (old.listed !== now.listed) say(INPUTS, old.listed === null ? "added" : "deleted");
    else if (old.src !== now.src)
      say("src", `not compared (no ${INPUTS}, and the src trees differ)`);
  } else {
    const [was, is] = [new Set(old.listed), new Set(now.listed)];
    for (const [side, paths, other, at] of [
      [old, was, is, a],
      [now, is, was, b],
    ])
      for (const path of paths) {
        if (!side.tree.has(path)) say(path, `not compared (listed at ${at}, which lacks it)`);
        else if (!other.has(path)) say(path, `DIFFERS (listed at ${at} only)`);
      }
    if (was.size === is.size && [...was].every((path) => is.has(path)))
      if (old.listed.join("\n") !== now.listed.join("\n")) say(INPUTS, "DIFFERS (another order)");
    for (const path of was)
      if (is.has(path) && old.tree.has(path) && now.tree.has(path))
        compare(path, old.tree.get(path), now.tree.get(path));
  }
  for (const name of new Set([...old.oracles.keys(), ...now.oracles.keys()])) {
    const [before, after] = [old.oracles.get(name), now.oracles.get(name)];
    if (after === undefined)
      say(before.path, `DIFFERS (the oracle library's ${name} only at ${a})`);
    else if (before === undefined)
      say(after.path, `DIFFERS (the oracle library's ${name} only at ${b})`);
    else if (before.path !== after.path)
      say(after.path, `DIFFERS (the oracle library's ${name}, at ${a} ${before.path})`);
    else compare(after.path, before, after);
  }
  for (const [path, [before, after]] of compared) say(path, outcome(before, after, path));
  const files = [...lines].map(([path, result]) => ({ path: Buffer.from(path, "latin1"), result }));
  files.sort((x, y) => Buffer.compare(x.path, y.path));
  return verdicts(
    files,
    ({ result }) => result,
    `in the baseline keys of ${named(a, replayed)} and ${named(b, landed)}`,
  );
}

function main(argv) {
  if (argv[0] === "--trees") {
    const [, a, b, ...paths] = argv;
    if (!a || !b || a.startsWith("--") || b.startsWith("--")) throw new Error(USAGE);
    return write(trees(a, b, paths));
  }
  if (argv[0] === "--baseline") {
    const [, a, ...landed] = argv;
    if (!a || landed.length === 0 || [a, ...landed].some((each) => !each || each.startsWith("--")))
      throw new Error(USAGE);
    // (1, one differs, is worse than 2, one was not compared)
    const statuses = landed.map((b) => write(baseline(a, b)));
    return [1, 2, 0].find((status) => statuses.includes(status));
  }
  // (the second `--pair` may be left out: the four commits say the same)
  const pair = argv[3] === "--pair" ? argv.toSpliced(3, 1) : argv;
  const paired = pair.length === 5 && pair[0] === "--pair";
  const [base, head = "HEAD", ...rest] = argv;
  if (!paired && (!base || base.startsWith("--") || rest.length)) throw new Error(USAGE);
  return write(paired ? pairs(...pair.slice(1)) : single(base, head));
}

function write({ lines, status }) {
  const output = Buffer.from(`${lines.join("\n")}\n`);
  for (let written = 0; written < output.length;) written += writeSync(1, output, written);
  return status;
}

try {
  const argv = process.argv.slice(2);
  if (["--help", "-h"].includes(argv[0])) process.stdout.write(`${USAGE}\n`);
  else {
    ts = (await import("typescript")).default;
    process.exitCode = main(argv);
  }
} catch (error) {
  console.error(`same-code: ${error.message}`);
  process.exitCode = 3;
}
