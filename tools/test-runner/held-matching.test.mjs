import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, before, test } from "node:test";
import { isolateGit } from "../fixture-git.mjs";
import { heldMatching, heldOf } from "./held-matching.mjs";

isolateGit();
const LIST = "tests/helpers/core-refusals.ts";
const HELPER = "tests/helpers/plays.ts";
const list = (...entries) =>
  `const LISTED = [\n${entries.map(([file, title]) => `  { file: ${JSON.stringify(file)}, test: ${JSON.stringify(title)}, issue: 9 },\n`).join("")}];\n`;
const start = process.cwd();
let root;
const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();

function commit(files) {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  git("add", "-A");
  git("commit", "-q", "-m", "step");
  return git("rev-parse", "HEAD");
}

before(() => {
  root = mkdtempSync(join(tmpdir(), "held-matching-test-"));
  git("init", "-q", "-b", "main");
  process.chdir(root);
});
after(() => {
  process.chdir(start);
  rmSync(root, { recursive: true, force: true });
});

test("the held entries of a file that matches at either commit are chosen at both, with the files that play them", () => {
  const held = [
    ["tests/loops.test.ts", "a loop"],
    ["tests/loops.test.ts", "another"],
    ["tests/says.test.ts", "a say"],
  ];
  const main = commit({
    [LIST]: list(...held),
    "tests/loops.test.ts": 'play("say(1) é");\n',
    "tests/says.test.ts": 'play("say(2)");\n',
    // (it holds no listed test)
    "tests/unlisted.test.ts": 'play("while (true)");\n',
  });
  const head = commit({ "tests/loops.test.ts": 'play("while (true)");\n' });
  const of = [heldOf({ commit: main }), heldOf({ commit: head })];
  const chosen = {
    entries: held
      .slice(0, 2)
      .map(([file, title]) => ({ file, test: title, issue: 9, kind: "refused" })),
    tests: ["dist/tests/loops.test.js"],
  };
  assert.deepEqual(heldMatching(of, /while \(/u), { parts: [chosen, chosen], matched: 1, all: 2 });
  assert.deepEqual(heldMatching(of, /for \(/u).matched, 0);
  // (the head as a patch on main, from a folder below the top)
  const patch = join(root, "change.patch");
  writeFileSync(patch, `${git("diff", main, head)}\n`);
  process.chdir(join(root, "tests"));
  try {
    const patched = heldMatching([heldOf({ commit: main, patch })], /while \(/u);
    assert.deepEqual(patched, { parts: [chosen], matched: 1, all: 2 });
    assert.equal(git("status", "--porcelain", "--untracked-files=no"), "");
  } finally {
    process.chdir(root);
  }
});

test("an entry a helper registers is found in the file that holds the longest part of its title, and the helper's own text counts", () => {
  const at = commit({
    [LIST]: list(
      [HELPER, "a play waits for it, also saved at every stop"],
      [HELPER, "a play that stops"],
    ),
    [HELPER]: "export const play = (title) => run(title);\n",
    // (a title put together as the test runs)
    "tests/chain/waits.test.ts":
      'import { play } from "../helpers/plays.js";\nplay("a play waits for it" + SAVED, "wait 1s");\n',
    "tests/chain/rows.ts":
      'import { play } from "../helpers/plays.js";\nexport const rows = () => play("a play that stops", "stop");\n',
    "tests/chain/rows.test.ts": 'import { rows } from "./rows.js";\nrows();\n',
    // (it quotes a title and plays nothing of it)
    "tests/chain/quotes.test.ts":
      'import { play } from "../helpers/plays.js";\nconst NOT_PLAYED = { "a play that stops": "why" };\n',
  });
  const chosen = (pattern) => {
    const { parts, matched, all } = heldMatching([heldOf({ commit: at })], pattern);
    return [parts[0].entries.map(({ test: title }) => title), parts[0].tests, matched, all];
  };
  const waits = "a play waits for it, also saved at every stop";
  assert.deepEqual(chosen(/wait 1s/u), [[waits], ["dist/tests/chain/waits.test.js"], 1, 2]);
  // (played through a module of cases)
  assert.deepEqual(chosen(/"stop"/u), [
    ["a play that stops"],
    ["dist/tests/chain/rows.test.js"],
    1,
    2,
  ]);
  assert.deepEqual(chosen(/run\(title\)/u), [
    [waits, "a play that stops"],
    ["dist/tests/chain/rows.test.js", "dist/tests/chain/waits.test.js"],
    2,
    2,
  ]);
  assert.deepEqual(chosen(/NOT_PLAYED/u), [[], [], 0, 2]);
});
