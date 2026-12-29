import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { heldProblems, playerReaders, readersCheck } from "./player-readers.mjs";

/** A tree of `files` (path: text) in a new temporary folder, removed after `t`. */
function tree(t, files) {
  const root = mkdtempSync(join(tmpdir(), "player-readers-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(join(root, path, ".."), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  return root;
}

// Each way a test outside tests/player and tests/bridge reaches a player file, through a module of each kind, and the
// forms that are no read; expected written out.
const FILES = {
  "player/a.ts": "export const a = 1;\n",
  "player/x.json": "{}\n",
  "tests/bridge/b.ts": "export const b = 1;\n",
  "tools/player-smoke/s.mjs": "export const s = 1;\n",
  "tests/player/whole.test.ts": 'import { a } from "../../player/a.js";\n',
  "tests/x/imports.test.ts": 'import { a } from "../../player/a.js";\n',
  "tests/x/type.test.ts": 'import type { H } from "../helpers/h.js";\n',
  "tests/helpers/h.ts": 'export type H = typeof import("../../player/a.js");\n',
  "tests/x/dynamic.test.ts": 'await import("../../tests/bridge/b.js");\n',
  "tests/x/required.test.ts": 'require("../../tools/player-smoke/s.mjs");\n',
  "tests/x/tool.test.ts": 'const tool = new URL("../../../tools/t.mjs", import.meta.url);\n',
  "tools/t.mjs": 'readFileSync("player/x.json");\n',
  "tests/x/loaded.test.ts": 'await import(pathToFileURL(resolve("tools/t.mjs")).href);\n',
  "tests/x/worker.test.ts": 'new Worker(new URL("../../../tools/t.mjs", import.meta.url));\n',
  "tests/x/export.test.ts": 'export { c } from "../helpers/c.js";\n',
  "tests/helpers/c.ts": 'export { a as c } from "../../player/a.js";\n',
  "tests/x/source.test.ts": 'import { s } from "../../src/s.js";\n',
  "src/s.ts": 'export const s = ["player", "player/a.ts"];\n',
  "tests/x/listed.test.ts": 'readFileSync("tests/player/whole.test.ts");\n',
  "tests/computed.test.ts": 'const name = "x.json";\nawait import(`../../player/${name}`);\n',
  "tests/x/data.test.ts": "await import(`data:text/javascript,${code}`);\n",
  "tests/x/name.test.ts": 'const speaker = "player";\n',
  "tests/x/walk.test.ts": "readdirSync(folder);\n",
  "tests/x/alias.test.ts": 'import { readdirSync as list } from "node:fs";\nlist("tests");\n',
  "tests/x/other.test.ts": 'import { o } from "../../src/o.js";\nconst data = "docs/x.md";\n',
  "src/o.ts": "export const o = 1;\n",
};
const SITES = [
  [
    "tests/computed.test.ts",
    true,
    "the Playroom's data by name",
    ["import(`../../player/${name}`)"],
  ],
  ["tests/x/name.test.ts", false, "a speaker", ['speaker   = "player"']],
  ["tests/x/walk.test.ts", false, "a temporary folder", ["readdirSync(folder)"]],
  ["tests/x/alias.test.ts", true, "the suite's tests", ['list("tests")']],
];
const THROUGH_TOOL = ["tools/t.mjs", '"player/x.json" names player/x.json'];

test("a test outside the player folders reads what its modules import or name, through every module", (t) => {
  const root = tree(t, FILES);
  const { readers, unclassed, unused } = playerReaders(root, SITES);
  assert.deepEqual(Object.fromEntries(readers), {
    "tests/computed.test.ts": ["tests/computed.test.ts", '"../../player/" names player'],
    "tests/x/alias.test.ts": ["tests/x/alias.test.ts", `list("tests"): the suite's tests`],
    "tests/x/dynamic.test.ts": [
      "tests/x/dynamic.test.ts",
      '"../../tests/bridge/b.js" names tests/bridge/b.ts',
    ],
    "tests/x/export.test.ts": [
      "tests/x/export.test.ts",
      "tests/helpers/c.ts",
      '"../../player/a.js" names player/a.ts',
    ],
    "tests/x/imports.test.ts": ["tests/x/imports.test.ts", '"../../player/a.js" names player/a.ts'],
    "tests/x/listed.test.ts": [
      "tests/x/listed.test.ts",
      '"tests/player/whole.test.ts" names tests/player/whole.test.ts',
    ],
    "tests/x/loaded.test.ts": ["tests/x/loaded.test.ts", ...THROUGH_TOOL],
    "tests/x/required.test.ts": [
      "tests/x/required.test.ts",
      '"../../tools/player-smoke/s.mjs" names tools/player-smoke/s.mjs',
    ],
    "tests/x/tool.test.ts": ["tests/x/tool.test.ts", ...THROUGH_TOOL],
    "tests/x/type.test.ts": [
      "tests/x/type.test.ts",
      "tests/helpers/h.ts",
      '"../../player/a.js" names player/a.ts',
    ],
    "tests/x/worker.test.ts": ["tests/x/worker.test.ts", ...THROUGH_TOOL],
  });
  assert.deepEqual(unclassed, []);
  assert.deepEqual(unused, []);
});

test("a site no row classes, by its place and per occurrence, and a row whose site is gone, are named", (t) => {
  const root = tree(t, {
    "tests/x/walk.test.ts":
      "readdirSync(other);\n{\n  readdirSync(twice);\n}\n{\n  readdirSync(twice);\n}\n",
    "tests/x/name.test.ts": 'const speaker = "player";\njoin(root, "player");\n',
    "tests/x/more.test.ts":
      'const at = `${root}/player/`;\nglobSync("x");\nreadFileSync(join("tests", "bridge", "x.json"));\n',
    "tests/x/loads.test.ts":
      "await import(file);\nnew Worker(file);\nnew URL(file, base);\nrequire(name);\n",
  });
  const { unclassed, unused } = playerReaders(root, [
    [
      "tests/x/walk.test.ts",
      false,
      "a temporary folder",
      ["readdirSync(folder)", "readdirSync(twice)"],
    ],
    ["tests/x/name.test.ts", false, "a speaker", ['speaker = "player"', 'speaker = "player"']],
  ]);
  assert.deepEqual(unclassed, [
    "tests/x/loads.test.ts: load import(file)",
    "tests/x/loads.test.ts: load new Worker(file)",
    "tests/x/loads.test.ts: load require(name)",
    "tests/x/loads.test.ts: url new URL(file, base)",
    "tests/x/more.test.ts: name at = `${root}/player/`",
    'tests/x/more.test.ts: name join("tests", "bridge", "x.json")',
    'tests/x/more.test.ts: walk globSync("x")',
    'tests/x/name.test.ts: name join(root, "player")',
    "tests/x/walk.test.ts: walk readdirSync(other)",
    "tests/x/walk.test.ts: walk readdirSync(twice)",
  ]);
  assert.deepEqual(unused, [
    "tests/x/walk.test.ts: readdirSync(folder)",
    'tests/x/name.test.ts: speaker = "player"',
  ]);
});

test("the list's check names a reader it lacks with its chain, and a listed test that reads none", (t) => {
  const root = tree(t, {
    "player/a.ts": "export const a = 1;\n",
    "tests/x/imports.test.ts": 'import { a } from "../../player/a.js";\n',
    "tests/x/other.test.ts": 'const data = "docs/x.md";\n',
  });
  const { text, problems } = readersCheck(root, [], false);
  assert.deepEqual(problems, []);
  assert.equal(text.split("\n")[0], "# generated by tools/check/player-readers.mjs");
  mkdirSync(join(root, "tools/check"), { recursive: true });
  writeFileSync(join(root, "tools/check/player-readers.txt"), text);
  assert.deepEqual(readersCheck(root, [], true).problems, []);
  writeFileSync(
    join(root, "tools/check/player-readers.txt"),
    text.replace("tests/x/imports.test.ts\n", "tests/x/other.test.ts\n"),
  );
  assert.deepEqual(readersCheck(root, [], true).problems, [
    'a reader tools/check/player-readers.txt lacks: tests/x/imports.test.ts -> "../../player/a.js" names player/a.ts',
    "listed in tools/check/player-readers.txt but reads no player path: tests/x/other.test.ts",
  ]);
  writeFileSync(
    join(root, "tools/check/player-readers.txt"),
    text.replace("# generated", "# made"),
  );
  assert.deepEqual(readersCheck(root, [], true).problems, [
    "tools/check/player-readers.txt is missing or not this script's list",
  ]);
});

test("a module that only names player paths in its records, as the type core's list, makes its importers readers", (t) => {
  const root = tree(t, {
    "player/a.ts": "export const a = 1;\n",
    "tests/helpers/core-refusals.ts":
      'const LISTED = [\n  { file: "player/a.ts", test: "a", issue: 1 },\n];\n',
    "tests/x/refused.test.ts": 'import "../helpers/core-refusals.js";\n',
  });
  assert.deepEqual(playerReaders(root, []).readers.get("tests/x/refused.test.ts"), [
    "tests/x/refused.test.ts",
    "tests/helpers/core-refusals.ts",
    '"player/a.ts" names player/a.ts',
  ]);
});

test("a held entry in the other list module is named with the module it belongs in, by what its file reads without the lists", (t) => {
  const list = (entries) =>
    `const LISTED: readonly Held[] = [\n${entries.map((file) => `  { file: "${file}", test: "t", issue: 1 },\n`).join("")}];\n`;
  const root = tree(t, {
    "player/a.ts": "export const a = 1;\n",
    "tests/player/p.test.ts": "\n",
    "tests/player/q.test.ts": "\n",
    "tests/x/reader.test.ts": 'import { a } from "../../player/a.js";\n',
    "tests/x/plain.test.ts": "\n",
    "tests/x/other.test.ts": "\n",
    "tests/x/via.test.ts": 'import "../helpers/player-refusals.js";\n',
    "tests/helpers/core-refusals.ts": list([
      "tests/player/p.test.ts",
      "tests/x/reader.test.ts",
      "tests/x/plain.test.ts",
      "tests/x/via.test.ts",
    ]),
    "tests/helpers/player-refusals.ts": list(["tests/player/q.test.ts", "tests/x/other.test.ts"]),
  });
  const into = (list) => `its entry belongs in tests/helpers/${list}.ts`;
  assert.deepEqual(heldProblems(root, []), [
    `tests/helpers/core-refusals.ts:2: tests/player/p.test.ts ("t") is a player path: ${into("player-refusals")}`,
    `tests/helpers/core-refusals.ts:3: tests/x/reader.test.ts ("t") reads "../../player/a.js" names player/a.ts: ${into("player-refusals")}`,
    `tests/helpers/player-refusals.ts:3: tests/x/other.test.ts ("t") reads no player path: ${into("core-refusals")}`,
  ]);
});
