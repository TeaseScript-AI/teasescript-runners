// The held entries whose files' text matches a pattern, for `main-listing.mjs compare --matching`: read from Git, so
// that a commit from before this file, or one with a patch on it, needs no checkout here.
// An entry's text is its test file's. One that a helper registers (`expected-play.ts`) stands in the files that load
// the helper and hold its title (`holdingTitle`), or the longest part of it that one holds, since a title can be put
// together as the test runs; the helper's own text counts for it too, as if each such file held it.

import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, posix } from "node:path";
import { HELD_LISTS, listedEntries } from "./test-shards.mjs";

const isTest = (path) => path.endsWith(".test.ts");

function git(args, options = {}) {
  const ran = spawnSync("git", args, { maxBuffer: 1 << 30, ...options });
  if (ran.status !== 0)
    throw new Error(`git ${args[0]}: ${ran.stderr?.toString().trim() || ran.error?.message}`);
  return ran.stdout;
}

/** The Git tree of `commit` with `patch` on it, written through an index of its own. */
function patchedTree(commit, patch) {
  const folder = mkdtempSync(join(tmpdir(), "held-matching-"));
  try {
    const options = {
      cwd: git(["rev-parse", "--show-toplevel"]).toString().trim(),
      env: { ...process.env, GIT_INDEX_FILE: join(folder, "index") },
    };
    git(["read-tree", commit], options);
    git(["apply", "--cached", patch], options);
    return git(["write-tree"], options).toString().trim();
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

/** The text of each TypeScript file under `tests/` of a Git tree, by its path. */
function testTexts(tree) {
  const files = git(["ls-tree", "-r", "-z", "--full-tree", tree, "tests/"])
    .toString()
    .split("\0")
    .map((line) => /^\d+ blob ([0-9a-f]+)\t(.+\.ts)$/su.exec(line))
    .filter((match) => match !== null);
  const input = files.map(([, id]) => `${id}\n`).join("");
  const blobs = git(["cat-file", "--batch"], { input });
  const texts = new Map();
  let at = 0;
  for (const [, , path] of files) {
    // (`ID blob SIZE`, a line end, the text, a line end)
    const start = blobs.indexOf(10, at) + 1;
    const size = Number(blobs.toString("latin1", at, start).trim().split(" ")[2]);
    texts.set(path, blobs.toString("utf8", start, start + size));
    at = start + size + 1;
  }
  return texts;
}

/**
 * The files of `paths` that hold the longest run of `title`'s words, of three at least, that any holds; else all. Of
 * these, where any opens a call with it, as `test("…"` does, those alone: another only quotes it, as in a table.
 */
function holdingTitle(title, paths, texts) {
  const words = title.split(" ");
  const together = paths.map((path) => texts.get(path)).join("\n");
  for (let length = words.length; length >= Math.min(3, words.length); length -= 1)
    for (let start = 0; start + length <= words.length; start += 1) {
      const part = words.slice(start, start + length).join(" ");
      for (const written of [part, JSON.stringify(part).slice(1, -1)]) {
        if (!together.includes(written)) continue;
        const called = new RegExp(`\\(\\s*["'\`]${RegExp.escape(written)}`, "u");
        const holding = paths.filter((path) => texts.get(path).includes(written));
        const calling = holding.filter((path) => called.test(texts.get(path)));
        return calling.length > 0 ? calling : holding;
      }
    }
  return paths;
}

/** The held entries of a commit, with a patch on it or not, each with its `sources`, and the texts they are found in. */
export function heldOf({ commit, patch }) {
  const texts = testTexts(patch === undefined ? commit : patchedTree(commit, patch));
  const loaders = new Map();
  /** The files that load `module`, over any number of modules (by its file name, so one of the same name counts). */
  const loadersOf = (module) => {
    if (loaders.has(module)) return loaders.get(module);
    const reached = new Set([module]);
    for (const path of reached) {
      const name = `/${posix.basename(path, ".ts")}.js"`;
      if (!isTest(path))
        for (const [other, text] of texts) if (text.includes(name)) reached.add(other);
    }
    reached.delete(module);
    loaders.set(module, [...reached]);
    return loaders.get(module);
  };
  const sourcesOf = ({ file, test }) =>
    isTest(file) ? [file] : holdingTitle(test, loadersOf(file), texts);
  const entries = HELD_LISTS.filter((list) => texts.has(list))
    .flatMap((list) => listedEntries(texts.get(list), `${list} at ${commit.slice(0, 12)}`))
    .map(({ file, test, issue, kind }) => {
      const entry = { file, test, issue, kind };
      return { ...entry, sources: sourcesOf(entry) };
    });
  return { entries, texts, loadersOf };
}

/**
 * Of each of `held` (`heldOf`), the entries whose files match `pattern` in any of them, and the compiled test files
 * that run these; with how many held files these entries stand in (`matched`) of how many there are (`all`).
 */
export function heldMatching(held, pattern) {
  const matches = new Set();
  const all = new Set();
  const matched = new Set();
  for (const { entries, texts } of held)
    for (const { file, sources } of entries) {
      for (const path of sources) all.add(path);
      for (const path of [file, ...sources])
        if (pattern.test(texts.get(path) ?? "")) matches.add(path);
    }
  const parts = held.map(({ entries, loadersOf }) => {
    const chosen = entries.filter(({ file, sources }) =>
      [file, ...sources].some((path) => matches.has(path)),
    );
    for (const { sources } of chosen) for (const path of sources) matched.add(path);
    const tests = new Set(
      chosen
        .flatMap(({ sources }) => sources)
        .flatMap((path) => (isTest(path) ? [path] : loadersOf(path).filter(isTest))),
    );
    return {
      entries: chosen.map(({ file, test, issue, kind }) => ({ file, test, issue, kind })),
      tests: [...tests].sort().map((path) => `dist/${path.replace(/\.ts$/u, ".js")}`),
    };
  });
  return { parts, matched: matched.size, all: all.size };
}
