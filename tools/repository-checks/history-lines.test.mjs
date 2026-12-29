import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { isolateGit } from "../fixture-git.mjs";
import { ROUTE } from "../reading-route-size.mjs";
import { historyLines, routeDocuments } from "./history-lines.mjs";

isolateGit();

const tool = fileURLToPath(new URL("./history-lines.mjs", import.meta.url));
const rulesOf = (line) => historyLines(line).map(({ rule, words }) => `${rule}: ${words}`);

test("each rule refuses its words and passes a line without them", () => {
  for (const [line, refused] of [
    ["The queue releases batches since 2026-11-16.", "dated-change: since 2026-11-16"],
    ["The queue releases batches itself.", null],
    ["The queue releases batches since #2042.", "since-issue: since #2042"],
    ["Use the new name from now on.", "state-change: from now on"],
    ["Use the new name.", null],
    ["The tool was renamed in the cleanup.", "change-words: was renamed in"],
    ["The flag still works.", "old-form: still works"],
    ["The form is `--shards N`.", null],
    ["The hold is lifted.", "lifted-hold: hold is lifted"],
    ["The hold on answers.ts covers its memos.", null],
    ["The runner failed yesterday.", "story-time: yesterday"],
    ["The runner fails without a token.", null],
    // (whole words by ASCII alone: a letter outside ASCII is no part of the word)
    ["\u017Fyesterday", "story-time: yesterday"],
    ["No longer than\u017F.", null],
    // (left out on purpose: ordinary English)
    ["Sign with the key used to sign the release.", null],
    ["Check against previously authorized boundaries.", null],
    ["Keep a list of discovered incidents.", null],
    ["Reject buffers no longer than 64 bytes.", null],
    ["The door is lifted by the actuator.", null],
    ["Wait until November 17 before submitting.", null],
    ["Resolve the old name against this scope.", null],
    ["Values since 2 may differ.", null],
  ])
    assert.deepEqual(rulesOf(line), refused === null ? [] : [refused], line);
});

test("the text between a line's backticks, a fence's lines, a quote's lines and a bare date pass", () => {
  const text = [
    "Run `since 2026-11-16` as written.",
    "~~~md",
    "It still works from now on.",
    "~~~",
    "> Formerly the queue was renamed by its keeper.",
    "Ruled by the owner (2026-11-14).",
  ].join("\n");
  assert.deepEqual(historyLines(text), []);
});

test("without files it reads the start route's documents: every task's, the workflow's and those read when needed", async () => {
  assert.deepEqual(await routeDocuments(), [
    ...ROUTE.everyTask,
    ROUTE.workflow.path,
    ...ROUTE.whenNeeded.map((document) => document.path),
  ]);
});

test("exit 0 clean, 1 with a line per hit, 2 when it cannot run; --sizes with and without a base", () => {
  const folder = mkdtempSync(join(tmpdir(), "history-lines-"));
  try {
    const run = (...args) =>
      spawnSync(process.execPath, [tool, ...args], { cwd: folder, encoding: "utf8" });
    execFileSync("git", ["init", "-q"], { cwd: folder });
    // (a byte-order mark counts as one character, at the base and in the working tree)
    writeFileSync(join(folder, "kept.md"), "\uFEFFPlain text.\n");
    // (a folder at the base where a file is now: the base has no such file)
    mkdirSync(join(folder, "converted.md"));
    writeFileSync(join(folder, "converted.md", "child.txt"), "x\n");
    execFileSync("git", ["add", "kept.md", "converted.md"], { cwd: folder });
    execFileSync("git", ["commit", "-q", "-m", "base"], { cwd: folder });
    rmSync(join(folder, "converted.md"), { recursive: true });
    writeFileSync(join(folder, "converted.md"), "present\n");
    writeFileSync(join(folder, "kept.md"), "Plain text, grown.\n");
    writeFileSync(join(folder, "added.md"), "\uFEFFThe rule is no longer read.\n");

    const clean = run("kept.md");
    assert.deepEqual([clean.status, clean.stdout], [0, ""]);
    const refused = run("kept.md", "added.md");
    assert.deepEqual(
      [refused.status, refused.stdout],
      [1, 'added.md:1: state-change: "no longer"\n'],
    );
    for (const args of [
      ["--base", "HEAD", "kept.md"],
      ["--sizes", "--base", "nothing", "kept.md"],
      ["gone.md"],
    ])
      assert.equal(run(...args).status, 2, args.join(" "));

    const sizes = run("--sizes", "kept.md");
    assert.deepEqual([sizes.status, sizes.stdout], [0, "kept.md: 19 characters\n"]);
    const based = run("--sizes", "--base", "HEAD", "kept.md", "added.md", "converted.md");
    assert.deepEqual(
      [based.status, based.stdout],
      [
        1,
        'added.md:1: state-change: "no longer"\nkept.md: 19 characters (+6)\nadded.md: 29 characters (new)\nconverted.md: 8 characters (new)\n',
      ],
    );
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

test("from a pipe outside a checkout, as `git show REV:… | node --input-type=module - --sizes FILE` runs it", () => {
  const folder = mkdtempSync(join(tmpdir(), "history-lines-pipe-"));
  try {
    execFileSync("git", ["init", "-q"], { cwd: folder });
    writeFileSync(join(folder, "history-lines.mjs"), readFileSync(tool));
    writeFileSync(join(folder, "clean.md"), "Plain text.\n");
    writeFileSync(join(folder, "history.md"), "The rule is no longer read.\n");
    execFileSync("git", ["add", "history-lines.mjs"], { cwd: folder });
    execFileSync("git", ["commit", "-q", "-m", "tool"], { cwd: folder });
    const source = execFileSync("git", ["show", "HEAD:history-lines.mjs"], { cwd: folder });
    const piped = (file) =>
      spawnSync(process.execPath, ["--input-type=module", "-", "--sizes", file], {
        cwd: folder,
        input: source,
        encoding: "utf8",
      });

    const clean = piped("clean.md");
    assert.deepEqual([clean.status, clean.stdout], [0, "clean.md: 12 characters\n"]);
    const refused = piped("history.md");
    assert.deepEqual(
      [refused.status, refused.stdout],
      [1, 'history.md:1: state-change: "no longer"\nhistory.md: 28 characters\n'],
    );
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});
