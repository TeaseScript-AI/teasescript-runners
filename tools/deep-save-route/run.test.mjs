import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import test from "node:test";

import { judge } from "./run.mjs";

const run = fileURLToPath(new URL("./run.mjs", import.meta.url));

const kept = (name) => ({ name, outcome: "same bytes", detail: "", ms: {} });
const report = (cases, nativeOverflowDepth = 5000) => ({ nativeOverflowDepth, cases });
const all = () => [
  kept("route at depth 1000000"),
  kept("writers under the overflow: depth 4750"),
  kept("writers over the overflow: depth 5250"),
];

test("the clauses hold when every case keeps its bytes, and the route may be refused with a structured error", () => {
  assert.deepEqual(judge(report(all())), { holds: true, problems: [] });
  const refused = all();
  refused[0] = { ...refused[0], outcome: "structured refusal", detail: "TSK002: too deep" };
  assert.equal(judge(report(refused)).holds, true);
  // Where the native writer did not overflow up to the probe's limit, one writers' case compares the writers there.
  const atLimit = [
    kept("route at depth 1000000"),
    kept("writers at the probe limit: depth 1000000"),
  ];
  assert.deepEqual(judge(report(atLimit, null)), { holds: true, problems: [] });
});

test("a raw failure, other bytes, a refusal of the writers' cases or a missing case breaks the clauses", () => {
  for (const [index, outcome] of [
    [0, "raw failure"],
    [0, "different bytes"],
    [1, "structured refusal"],
    [2, "different bytes"],
  ]) {
    const cases = all();
    cases[index] = { ...cases[index], outcome };
    const verdict = judge(report(cases));
    assert.equal(verdict.holds, false, `${index} ${outcome}`);
    assert.match(verdict.problems[0], new RegExp(cases[index].name));
  }
  assert.equal(judge(report(all().slice(0, 1), null)).holds, false);
  assert.equal(judge(report(all().slice(0, 2))).holds, false);
  assert.equal(judge(report(all().slice(1))).holds, false);
  // Two cases, but the same one twice: the case over the overflow is missing.
  const twice = all();
  twice[2] = twice[1];
  assert.equal(judge(report(twice)).holds, false);
  assert.equal(
    judge(report([...all().slice(0, 1), kept("writers at the probe limit: depth 9")])).holds,
    false,
  );
});

test("without Playwright, with an unknown switch, an unsupported --engine or --depth 0, it cannot run: exit 2, its one diagnostic, no verdict", () => {
  const env = { ...process.env };
  delete env.PLAYWRIGHT_PACKAGE;
  // The arguments are read first, so each row's own message shows.
  for (const [args, message] of [
    [[], "PLAYWRIGHT_PACKAGE names no package.json with Playwright"],
    [["--unknown", "probe"], "unknown or incomplete argument '--unknown'"],
    [["--engine", "opera"], "unknown or incomplete argument '--engine'"],
    [["--depth", "0"], "--depth takes a positive whole number"],
  ]) {
    const child = spawnSync(process.execPath, [run, ...args], { encoding: "utf8", env });
    assert.equal(child.status, 2, child.stderr);
    assert.equal(child.stdout, "", "no verdict");
    assert.equal(child.stderr, `deep-save-route cannot run: ${message}\n`);
  }
});
