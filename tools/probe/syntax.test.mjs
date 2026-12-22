// `probe.mjs --syntax` (`syntax.mjs`' header): a case file's syntax errors named case by case, with no build.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const probe = fileURLToPath(new URL("../probe.mjs", import.meta.url));

test("probe --syntax names each case with a syntax error by its file and place, and fails; a clean file passes", (t) => {
  const folder = mkdtempSync(join(tmpdir(), "probe-syntax-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const checked = (cases) => {
    const file = join(folder, "cases.json");
    writeFileSync(file, JSON.stringify(cases));
    return spawnSync(process.execPath, [probe, "--syntax", "--cases", file], { encoding: "utf8" });
  };
  const clean = { name: "clean", source: "let a = 1\nexit\n" };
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
  ]);
  assert.equal(ran.status, 1, ran.stderr);
  const parentheses = "error TSP026 Parentheses are omitted when a function has no parameters.";
  assert.deepEqual(ran.stdout.split("\n"), [
    `"parentheses": main.tease:1:14 ${parentheses}`,
    `"project": main.tease:1:14 ${parentheses}`,
    `"project": lib/b.tease:2:14 ${parentheses}`,
    "2 of 3 cases with a syntax error",
    "",
  ]);
  const passed = checked([clean]);
  assert.equal(passed.status, 0, passed.stderr);
  assert.equal(passed.stdout, "0 of 1 cases with a syntax error\n");
});
