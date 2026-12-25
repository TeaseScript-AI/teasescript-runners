import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { interval, lineOf, median } from "./time-compile.mjs";

const tool = fileURLToPath(new URL("time-compile.mjs", import.meta.url));

test("the interval is the sign test's: the whole range of 6 values, the second to the eighth of 9, the third to the tenth of 12", () => {
  const upTo = (n) => Array.from({ length: n }, (_, at) => n - at);
  assert.deepEqual(
    [6, 9, 12].map((n) => interval(upTo(n))),
    [
      [1, 6],
      [2, 8],
      [3, 10],
    ],
  );
  assert.deepEqual([median([3, 1, 2]), median([4, 1, 2, 3])], [2, 2.5]);
  const base = [100, 200, 100, 400, 100, 100];
  // (a load that doubles a round doubles both trees': the rounds' differences keep the saving)
  const line = (factors) =>
    lineOf(
      ["cpu", "ms"],
      base,
      base.map((ms, at) => ms * factors[at]),
    );
  assert.match(line([0.9, 0.9, 0.9, 0.9, 0.9, 0.9]), /-10\.0 % \(-10\.0 to -10\.0\): less$/u);
  assert.match(line([1.1, 0.9, 1, 1, 1.1, 1]), /\(-10\.0 to \+10\.0\): no difference shown$/u);
});

test("two trees are compiled in turn on a package and on every Nth case, a dearer head reads as more, another answer exits 1, and a compile that throws or an empty subject 2", () => {
  const root = mkdtempSync(join(tmpdir(), "time-compile-"));
  // (a stand-in compiler that allocates `size` numbers a file and answers `plan`, an expression, in a plan of a
  // version of its own)
  const tree = (name, size, plan) => {
    mkdirSync(join(root, name, "dist/src"), { recursive: true });
    writeFileSync(join(root, name, "package.json"), '{ "type": "module" }');
    writeFileSync(
      join(root, name, "dist/src/compiler.js"),
      `export const compileProject = (files) => {
        const kept = files.map(({ source }) => Array.from({ length: ${size} }, (_, at) => [at, source]));
        return { plan: { version: ${size}, said: ${plan} + kept.length }, diagnostics: [] };
      };`,
    );
    return join(root, name);
  };
  const run = (head, ...subjects) =>
    spawnSync(
      process.execPath,
      [tool, "--base", base, "--head", head, "--rounds", "6", ...subjects],
      { encoding: "utf8" },
    );
  const base = tree("base", 100_000, "1");
  try {
    mkdirSync(join(root, "package"));
    writeFileSync(join(root, "package", "main.tease"), "exit\n");
    const cases = join(root, "cases.json");
    writeFileSync(
      cases,
      JSON.stringify(["a", "b", "c"].map((name) => ({ name, source: "exit\n" }))),
    );
    const dearer = run(tree("dearer", 200_000, "1"), join(root, "package"), `${cases}:2`);
    assert.equal(dearer.status, 0, dearer.stderr);
    assert.match(
      dearer.stdout,
      /^subject 1 \(one project, 1 kB of source\), 6 rounds, .* equal$/mu,
    );
    assert.match(dearer.stdout, /^subject 2 \(2 projects, /mu);
    assert.equal(dearer.stdout.match(/^ {2}allocated: .*: more$/gmu)?.length, 2, dearer.stdout);
    const other = run(tree("other", 100_000, "2"), join(root, "package"));
    assert.equal(other.status, 1, other.stderr);
    assert.match(other.stdout, /answers DIFFER$/mu);
    const failed = run(join(root, "none"), join(root, "package"));
    assert.equal(failed.status, 2);
    assert.match(failed.stderr, /^time-compile: head's compile of subject 1 failed/u);
    const thrown = 'files[0].source === "exit\\n" ? 1 : (() => { throw new Error("no plan"); })()';
    writeFileSync(join(root, "package", "main.tease"), "say 1\nexit\n");
    const throws = run(tree("throws", 1, thrown), join(root, "package"));
    assert.equal(throws.status, 2, throws.stdout);
    assert.match(throws.stderr, /head's compile of subject 1 failed: [^]*no plan/u);
    writeFileSync(cases, "[]");
    assert.equal(run(base, cases).status, 2);
    // (what the measuring itself allocates is not counted a case)
    writeFileSync(cases, JSON.stringify(Array(1000).fill({ source: "exit\n" })));
    const idle = spawnSync(process.execPath, [tool, "--one", tree("idle", 0, "1"), cases], {
      encoding: "utf8",
    });
    assert.ok(JSON.parse(idle.stdout).allocated < 10, idle.stdout);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
