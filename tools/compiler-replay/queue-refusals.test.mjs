import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { quoted } from "./common.mjs";
import { jobsIn, refusalOf } from "./queue-refusals.mjs";
import { dryJobs, queueThatRuns, standInQueue } from "./test-fixtures.mjs";

const LIGHT = "--class light is for probes of 10 minutes at most";
const NAMES = ["--name", "n", "--owner", "o", "--campaign", "c"];
const right = [...NAMES, "--commit", "base=1", "--", "bash", "-c", `: "$SX_TREE_base" 'x'`];
const light = ["--class", "light", "--timeout", "60m", ...right];

test("each stand-in queue refuses a job the queue refuses, and takes a batch's lines before it (#9195)", () => {
  for (const standIn of [(bin) => standInQueue(bin), (bin) => queueThatRuns(bin, bin)]) {
    const bin = mkdtempSync(join(tmpdir(), "compiler-replay-refusals-"));
    try {
      const calls = standIn(bin);
      const batch = join(bin, "batch.txt");
      writeFileSync(
        batch,
        [right, light, right].map((job) => `${job.map(quoted).join(" ")}\n`).join(""),
      );
      const sxJob = (...args) => spawnSync(join(bin, "sx-job"), args, { encoding: "utf8" });
      const submitted = sxJob("submit-batch", batch);
      assert.equal(submitted.status, 1);
      assert.match(submitted.stderr, new RegExp(`sx-job submit: ${LIGHT}`, "u"));
      assert.equal(submitted.stdout.trim().split("\n").length, 1);
      const alone = sxJob("submit", ...light);
      assert.deepEqual([alone.status, alone.stdout], [1, ""]);
      assert.equal(alone.stderr, `sx-job submit: ${LIGHT}\n`);
      assert.equal(calls().length, 1);
    } finally {
      rmSync(bin, { recursive: true, force: true });
    }
  }
  const dry = mkdtempSync(join(tmpdir(), "compiler-replay-refusals-"));
  const file = join(dry, "jobs.jsonl");
  writeFileSync(file, `${JSON.stringify(["submit", ...light])}\n`);
  try {
    assert.throws(() => dryJobs(`each job's arguments, one a line: ${file}\n`), {
      message: `sx-job submit: ${LIGHT}`,
    });
  } finally {
    rmSync(dry, { recursive: true, force: true });
  }
});

test("the other faults that queue-refusals.mjs names are refused, and a right job whose files have a fault's text in their names is not", () => {
  const local = mkdtempSync(join(tmpdir(), "compiler-replay-refusals-"));
  const patch = join(local, "trial=2.patch");
  writeFileSync(patch, "");
  const patched = ["--checkout", "head=1", "--patch", `head=${patch}`, ...right];
  try {
    for (const [refusal, args] of [
      [null, patched.with(-1, `"\${SX_CHECKOUT_head}" 'SX_TREE_example.mjs'`)],
      ["--capped without --needs-baseline", ["--capped", ...right]],
      ["--patch without its --checkout", patched.slice(2)],
      [
        "the script reads the tree 'head', which no option gives",
        patched.with(-1, "${SX_TREE_head}/x"),
      ],
      ["/absent: no such file or folder", ["--in", "x=/absent", ...right]],
    ])
      assert.equal(refusalOf(args), refusal);
    assert.throws(() => jobsIn(["'--owner' 'o"]), /no line of quoted words/u);
  } finally {
    rmSync(local, { recursive: true, force: true });
  }
});
