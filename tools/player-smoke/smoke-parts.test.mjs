import assert from "node:assert/strict";
import test from "node:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readJob, readOptions } from "./queue-smoke.mjs";
import { PART_RECORD, partCommand, partOption, partsVerdict, splitNames } from "./smoke-parts.mjs";

const NAMES = [
  "a",
  "savedDataExport",
  "b",
  "transcriptMoves",
  "savedDataImport",
  "c",
  "releaseKeepsSession",
  "d",
];
const COMMIT = "0123456789abcdef";
// The three jobs of a list of three scenarios, one in each.
const whole = () =>
  ["a", "b", "c"].map((name, index, all) => ({
    command: partCommand(index + 1, 3),
    commit: COMMIT,
    exit: 0,
    record: { all, ran: [name], failed: [], leftOut: [] },
  }));

test("the parts together hold every scenario once, in the smoke's order, one that needs another beside it", () => {
  for (let parts = 1; parts <= 7; parts++) {
    const split = splitNames(NAMES, parts);
    assert.equal(split.length, parts);
    assert.deepEqual(split.flat().sort(), [...NAMES].sort());
    for (const names of split) {
      assert.deepEqual(
        names,
        NAMES.filter((name) => names.includes(name)),
      );
      assert.equal(names.includes("savedDataExport"), names.includes("savedDataImport"));
    }
  }
  assert.throws(() => splitNames(NAMES, 8), /7 scenarios cannot be split over 8 parts/u);
});

test("the two longest scenarios go to parts of their own", () => {
  const split = splitNames(NAMES, 3);
  const alone = split.filter((names) => names.length === 1).flat();
  assert.deepEqual(alone.sort(), ["releaseKeepsSession", "transcriptMoves"]);
});

test("PLAYER_SMOKE_PART takes i/n from 1, and nothing else", () => {
  assert.equal(partOption(undefined), null);
  assert.equal(partOption(""), null);
  assert.deepEqual(partOption("2/6"), { part: 2, parts: 6 });
  for (const value of ["0/6", "7/6", "2", "2/", "2/6 ", "a/b"])
    assert.throws(() => partOption(value), /takes i\/n/u, value);
});

test("the whole passes only where every job played its part of one commit and ended well", () => {
  assert.deepEqual(partsVerdict(whole()), {
    passed: true,
    faulty: new Set(),
    lines: ["PASS 3 of 3 scenarios passed in 3 parts at 0123456789"],
  });
  const wrong = [
    [(job) => (job.record = null), ["left no record of what it played", "did not play b"]],
    [(job) => job.record.ran.pop(), ["did not play b"]],
    [(job) => (job.record.failed = ["b"]), ["failed b"]],
    [(job) => (job.exit = 124), ["ended with exit status 124"]],
    [(job) => (job.commit = "fedcba"), [`played fedcba, the first part ${COMMIT}`]],
    [(job) => (job.commit = null), ["played no pushed commit as it stands"]],
    // A run of a selection, and another part.
    [
      (job) => (job.command[2] = `PLAYER_SMOKE_ONLY=b ${job.command[2]}`),
      ["is not the job of that part of the whole smoke"],
    ],
    [
      (job) => (job.command = partCommand(1, 3)),
      ["is not the job of that part of the whole smoke"],
    ],
  ];
  for (const [change, reasons] of wrong) {
    const jobs = whole();
    change(jobs[1]);
    const { passed, faulty, lines } = partsVerdict(jobs);
    assert.equal(passed, false);
    assert.deepEqual(faulty, new Set([1]));
    assert.deepEqual(
      lines.slice(0, -1),
      reasons.map((reason) => `part 2/3 ${reason}`),
    );
    assert.match(lines.at(-1), /^FAIL the whole smoke did not pass/u);
  }
});

test("a job counts by its id alone and only as the command queues it, with what it left unreadable as missing", () => {
  const wait = (id) => readOptions(["--owner", "o", "--campaign", "c", "--wait", id]);
  assert.deepEqual(wait("0123456789ab").ids, ["0123456789ab"]);
  assert.equal(wait("0123456789ab/.attempt1"), null);
  assert.equal(wait("../other/0123456789ab"), null);
  const folder = mkdtempSync(join(tmpdir(), "smoke-parts-"));
  try {
    mkdirSync(join(folder, "out"));
    const verdict = (checkout, meta = {}, record = {}) => {
      const job = { command: partCommand(1, 1), exit: 0, inputs: {}, merged_with: {} };
      const played = { tree: COMMIT, all: ["a"], ran: ["a"], failed: [], leftOut: [] };
      const revisions = { SX_CHECKOUT: checkout };
      writeFileSync(join(folder, "meta.json"), JSON.stringify({ ...job, revisions, ...meta }));
      writeFileSync(join(folder, "out", PART_RECORD), JSON.stringify({ ...played, ...record }));
      return partsVerdict([readJob(folder)]).lines[0];
    };
    const pushed = { commit: COMMIT };
    assert.equal(verdict(pushed), "PASS 1 of 1 scenarios passed in 1 parts at 0123456789");
    const changed = "part 1/1 played no pushed commit as it stands";
    assert.equal(verdict({ ...pushed, unheard: "of" }), changed);
    assert.equal(verdict(pushed, { inputs: { "extra.mjs": "sha" } }), changed);
    assert.equal(verdict(pushed, { in_result: { packages: "0123456789ab" } }), changed);
    assert.equal(verdict(pushed, { data: { "~/work/packages": "sha" } }), changed);
    assert.equal(verdict(pushed, { merged_with: { SX_CHECKOUT: "main" } }), changed);
    assert.equal(verdict(pushed, { revisions: { SX_CHECKOUT: pushed, SX_TREE: pushed } }), changed);
    // The queue names nothing, but the part's checkout was changed, or stood at another commit.
    assert.equal(verdict(pushed, {}, { tree: null }), changed);
    assert.equal(verdict(pushed, {}, { tree: "fedcba" }), changed);
    assert.equal(verdict(undefined), changed);
    assert.equal(verdict(pushed, { exit: 1 }), "part 1/1 ended with exit status 1");
    assert.equal(verdict(pushed, { exit: null }), "part 1/1 ended with exit status null");
    assert.equal(
      verdict(pushed, {}, { leftOut: null }),
      "0 scenarios cannot be split over 1 parts",
    );
  } finally {
    rmSync(folder, { recursive: true });
  }
});

test("a scenario the type checker refuses is named and not counted as passed", () => {
  const jobs = whole();
  jobs[1].record.leftOut = ["b"];
  assert.deepEqual(partsVerdict(jobs).lines, [
    "PASS 2 of 3 scenarios passed in 3 parts at 0123456789; left out, as listed in tools/player-smoke/core-refusals.mjs: b",
  ]);
});
