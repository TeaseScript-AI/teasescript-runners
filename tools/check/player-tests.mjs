#!/usr/bin/env node
// node tools/check/player-tests.mjs <base> <head>
//   The compiled test files CI's `player` path runs for the change from <base> to <head> (#7314), one a line, the costly
//   first: every suite test file under `tests/player/` and `tests/bridge/`, the readers `player-readers.txt` lists, the
//   source-reader tests and the frozen subset the change selects, as `check-changed` selects them, and with a document
//   changed, `document-tests.txt`'s. A file the type core's list leaves out whole is left out, as the suite leaves it
//   out. Run after the build: it fails where the change does not take `player`, a selected file is not built, or none is.
// node tools/check/player-tests.mjs --skipped <base> <head> <seconds.json>
//   For a red integration run: for each change it holds, each a commit from <base> to <head> (its second parent where
//   <head> is a merge, as a pull request's merge ref), the test files the run's TEST_FILE_SECONDS file
//   (`run-test-files.mjs`) names as failed that the change's own path, `short` or `player`, does not run, a line each;
//   none for a `full` change, nor without the file (no test ran). It says what was skipped, not what caused the failure.
// Both read the baseline list at each side of a change from git (a partial clone fetches it; full where it cannot); the
// tests a path selects come from the checkout, the tree whose failures --skipped names.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { ts } from "ts-morph";
import { frozenSubsetTestFiles } from "../test-runner/frozen-subset-tests.mjs";
import { sourceReaderTestFiles } from "../test-runner/source-reader-tests.mjs";
import { leftOutTestFiles, shardFiles, suiteTestFiles } from "../test-runner/test-shards.mjs";
import {
  BASELINE_LIST,
  blob,
  ciPath,
  isDocumentPath,
  PLAYER_TEST_FOLDERS,
  rawDiff,
} from "./ci-path.mjs";
import { listedReaders } from "./player-readers.mjs";

const DOCUMENT_TESTS = "tools/check/document-tests.txt";
const COMPILED = "dist/tests/";

/** A compiled test file's path from the suite's name of its source (`tests/<name>`). */
const compiled = (test) => `dist/${test.replace(/\.ts$/u, ".js")}`;

/** The compiled test files a `short` path runs: `document-tests.txt`'s. */
const documentTests = (root) =>
  readFileSync(join(root, DOCUMENT_TESTS), "utf8")
    .split("\n")
    .filter((line) => line !== "" && !line.startsWith("#"));

/** The selections `check-changed` makes, which `playerTests` takes for a change's paths. */
const SELECTIONS = {
  sourceReaders: sourceReaderTestFiles,
  frozenSubset: (read, root) => frozenSubsetTestFiles(ts, read, root),
};

/**
 * The compiled test files `player` runs for `changed`, the paths a `player` change touches, in the checkout `root`,
 * costly first, `selections` deciding the source-reader tests and the frozen subset; throws where the list of readers
 * is missing or a selected file is not built.
 */
export async function playerTests(root, changed, selections = SELECTIONS) {
  const read = changed.filter((path) => !path.endsWith(".md"));
  const documentation = changed.filter((path) => path.endsWith(".md"));
  const readers = listedReaders(root);
  if (readers === null)
    throw new Error("tools/check/player-readers.txt is missing or not its list");
  const chosen = new Set([
    ...suiteTestFiles(join(root, "tests"), ".test.ts")
      .filter((name) => PLAYER_TEST_FOLDERS.some((folder) => `tests/${name}`.startsWith(folder)))
      .map((name) => compiled(`tests/${name}`)),
    ...readers.map(compiled),
    ...selections.sourceReaders(read, root, documentation),
    ...(await selections.frozenSubset(read, root)),
    ...(changed.some(isDocumentPath) ? documentTests(root) : []),
  ]);
  const leftOut = new Set(leftOutTestFiles(join(root, "dist/tests"), ".test.js"));
  const files = [...chosen].filter((file) => !leftOut.has(file.slice(COMPILED.length)));
  const missing = files.filter((file) => !existsSync(join(root, file)));
  if (missing.length > 0) throw new Error(`selected but not built: ${missing.join(", ")}`);
  // (the measured costs name a file by its path under dist/tests/, as test-output-filter.mjs orders a shard)
  return shardFiles(
    files.map((file) => file.slice(COMPILED.length)),
    1,
    1,
  ).map((name) => `${COMPILED}${name}`);
}

/**
 * The change from `base` to `head` in the checkout `root`: its path (`ciPath`), with the baseline list's text at each
 * of the two commits (full where git cannot give one), and the paths it touches.
 */
export function changeOf(root, base, head) {
  const text = rawDiff(base, head, root);
  const fields = text.split("\0");
  const changed = fields.filter((_, index) => index % 2 === 1);
  const baseline = { base: blob(base, BASELINE_LIST, root), head: blob(head, BASELINE_LIST, root) };
  return { path: ciPath(text, baseline), changed };
}

/**
 * The lines `--skipped` prints for `failed`, the compiled test files a full run failed, for each change from `base`
 * to `head` (its second parent where it is a merge) that takes a narrower path.
 */
export async function skippedLines(root, base, head, failed, selections = SELECTIONS) {
  if (failed.length === 0) return [];
  const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
  const tip =
    git("rev-list", "--parents", "-n", "1", head).split(" ").length > 2 ? `${head}^2` : head;
  const lines = [];
  for (const commit of git("rev-list", "--reverse", `${base}..${tip}`)
    .split("\n")
    .filter(Boolean)) {
    const { path, changed } = changeOf(root, `${commit}^`, commit);
    if (path === "full") continue;
    const runs = new Set(
      path === "short" ? documentTests(root) : await playerTests(root, changed, selections),
    );
    const change = `${commit.slice(0, 10)} (${git("log", "-1", "--format=%s", commit)})`;
    for (const file of failed.filter((each) => !runs.has(each)))
      lines.push(
        `${file} failed here; ${change} took the ${path} path, which does not run it: where that change made it ` +
          "fail, the path's boundary missed a reader (tools/check/player-readers.mjs)",
      );
  }
  return lines;
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const skipped = args[0] === "--skipped";
  const commits = skipped ? args.slice(1, 3) : args;
  if (
    args.length !== (skipped ? 4 : 2) ||
    commits.some((commit) => commit === "" || commit.startsWith("-"))
  ) {
    process.stderr.write(
      "usage: node tools/check/player-tests.mjs <base> <head>\n" +
        "       node tools/check/player-tests.mjs --skipped <base> <head> <seconds.json>\n",
    );
    process.exit(2);
  }
  const [base, head] = commits;
  try {
    if (skipped) {
      if (!existsSync(args[3])) process.exit(0);
      const { failed = [] } = JSON.parse(readFileSync(args[3], "utf8"));
      const named = failed.map((name) => `dist/tests/${name}`);
      for (const line of await skippedLines(".", base, head, named))
        process.stdout.write(`${line}\n`);
    } else {
      const { path, changed } = changeOf(".", base, head);
      if (path !== "player") throw new Error(`the change takes the ${path} path, not player`);
      const files = await playerTests(".", changed);
      if (files.length === 0) throw new Error("no test file selected");
      process.stdout.write(`${files.join("\n")}\n`);
    }
  } catch (error) {
    process.stderr.write(`player-tests: ${error.message}\n`);
    process.exit(1);
  }
}
