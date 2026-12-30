// `probe.mjs --syntax` (`syntax.mjs`' header): a case file's syntax and name errors named case by case, with no build.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const probe = fileURLToPath(new URL("../probe.mjs", import.meta.url));

test("probe --syntax names each case with a syntax error, a declared name that is protected or in use, or a way past its end, by its file and place, and fails; a clean file passes", (t) => {
  const folder = mkdtempSync(join(tmpdir(), "probe-syntax-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const checked = (cases) => {
    const file = join(folder, "cases.json");
    writeFileSync(file, JSON.stringify(cases));
    return spawnSync(process.execPath, [probe, "--syntax", "--cases", file], { encoding: "utf8" });
  };
  // (a host global its case gives, and an unknown name, which --route may be given by --globals)
  const clean = { name: "clean", globals: ["mood"], source: "let a = mood\nsay other\nexit\n" };
  // (TSP026: a function without parameters takes no parentheses)
  const ran = checked([
    clean,
    { name: "parentheses", source: "function run() {\n  exit\n}\n" },
    {
      name: "project",
      files: [
        { path: "main.tease", source: "function run() {\n}\n" },
        { path: "lib/b.tease", source: "let b = 2\nfunction run() {\n}\n" },
      ],
    },
    { name: "protected", source: "let say = 1\n" },
    {
      name: "parameter",
      files: [
        { path: "main.tease", source: "function add(score) {\n  say score\n}\nadd(1)\n" },
        { path: "lib/b.tease", source: "global score = 2\n" },
      ],
    },
    { name: "host", globals: ["mood"], source: "global mood = 1\n" },
    // (the compiler's order, `main.tease` first, whatever the case's: only the first file's check names the host's)
    {
      name: "order",
      globals: ["say"],
      files: [
        { path: "lib.tease", source: "function run() {\n}\n" },
        { path: "main.tease", source: "exit\n" },
      ],
    },
    { name: "past", globals: ["mood"], source: "if mood == 1 {\n  exit\n}\n" },
    {
      name: "each way",
      globals: ["mood"],
      source: "if mood == 1 {\n  exit\n} else {\n  exit\n}\n",
    },
    // (an error of its own, which leaves no plan to follow to the end)
    { name: "unknown", source: "say other\n" },
  ]);
  assert.equal(ran.status, 1, ran.stderr);
  const parentheses = "error TSP026 Parentheses are omitted when a function has no parameters.";
  const ownName =
    "Globals, global functions, and speakers need a name of their own in the whole project. Rename one of them.";
  assert.deepEqual(ran.stdout.split("\n"), [
    `"parentheses": main.tease:1:14 ${parentheses}`,
    `"project": main.tease:1:14 ${parentheses}`,
    `"project": lib/b.tease:2:14 ${parentheses}`,
    `"protected": main.tease:1:5 error TSV001 Declaration 'say' conflicts with a protected TeaseScript name. Choose another name, such as 'sayValue'.`,
    `"parameter": main.tease:1:14 error TSV001 'score' is already the name of the global on line 1 of lib/b.tease. ${ownName}`,
    `"parameter": lib/b.tease:1:8 error TSV001 The global 'score' has the same name as the variable on line 1 of main.tease. ${ownName}`,
    `"host": main.tease:1:8 error TSV001 'mood' is already a global that the host gives every script. Choose another name.`,
    `"order": main.tease:1:1 error TSV001 Configured name 'say' conflicts with a protected TeaseScript name.`,
    `"order": lib.tease:1:14 ${parentheses}`,
    `"past": main.tease:1:1 warning TSV079 The Tease can go on past line 3 to the end of 'main.tease', which has no 'exit' there. If it does, the Tease stops there. Write 'exit' below that line to finish the story.`,
    `"unknown": another compile error, which can hide TSV052 or TSV079 (TSV002)`,
    "7 of 10 cases with a syntax error, TSV001, TSV052 or TSV079; 1 with another compile error, which can hide TSV052 or TSV079",
    "",
  ]);
  const passed = checked([clean]);
  assert.equal(passed.status, 0, passed.stderr);
  assert.equal(passed.stdout, "0 of 1 cases with a syntax error, TSV001, TSV052 or TSV079\n");
});
