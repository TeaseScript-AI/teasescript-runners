import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";

// The generators' own check (`tests/families/check.mjs`, `pnpm run test:families`): a place a generator lists twice (one
// name with one text) is a problem a generator's author hears at test time; one text under two names is not (#2796); a
// heap named for a case the generator has not is one (#5561).

interface Line {
  readonly generator?: string;
  readonly problems?: readonly string[];
}

test("the generators' check names a place a generator lists twice and a heap for a case it has not, and leaves one text under two names alone", (t) => {
  const root = mkdtempSync(join(tmpdir(), "families-check-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const file of ["check.mjs", "sources.mjs"])
    cpSync(resolve("tests/families", file), join(root, file));
  mkdirSync(join(root, "area"));
  const text = "let a = 1\nexit\n";
  writeFileSync(
    join(root, "area", "twice.mjs"),
    `export const cases = ${JSON.stringify([
      ["original", text],
      ["other", "let b = 1\nexit\n"],
      ["original", text],
    ])};\nexport const heaps = { absent: 3072 };\n`,
  );
  writeFileSync(
    join(root, "area", "renamed.mjs"),
    `export const cases = ${JSON.stringify([
      ["first", text],
      ["second", text],
    ])};\n`,
  );
  const ran = spawnSync(process.execPath, [join(root, "check.mjs"), "area"], { encoding: "utf8" });
  assert.equal(ran.status, 1, ran.stderr);
  const lines = ran.stdout
    .trim()
    .split("\n")
    .map((line): Line => JSON.parse(line));
  const problems = (name: string) =>
    lines.find((line) => line.generator === `area/${name}`)?.problems ?? [];
  assert.deepEqual(problems("twice.mjs"), [
    "original listed 2 times with one text",
    "twice.mjs names a heap for absent, which it has no case of",
    "no recorded run",
  ]);
  assert.deepEqual(problems("renamed.mjs"), ["no recorded run"]);
});
