import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { campaignRecords } from "./campaign-records.mjs";
import { report, verdict } from "./collect.mjs";
import { quoted } from "./common.mjs";
import { RUN_SHARDS, jobsOf } from "./results.mjs";
import { ROOT, areaAttempt, jobId, killed, ran, results, write } from "./test-fixtures.mjs";

const BUNDLE = jobId("e", 1);
const commandOf = (shards) => ["bash", "-c", RUN_SHARDS + shards.flat().map(quoted).join(" ")];

test("run-shards runs each shard in an $SX_OUT of its own with what is left of the job's limit, and the job reads as its shards, each with its own ending, of its last attempt alone", () => {
  const root = mkdtempSync(join(tmpdir(), "compiler-replay-bundle-"));
  try {
    const shards = [
      ["rings-0of4", 'echo "$SX_TIMEOUT" > "$SX_OUT/limit"'],
      ["rings-1of4", "[ 'a b' = 'a b' ] && exit 3"],
      ["rings-2of4", "kill -9 $$"],
    ];
    const folder = join(root, "o", "p-areas", BUNDLE);
    const out = join(folder, "out");
    const run = spawnSync("bash", commandOf(shards).slice(1), {
      encoding: "utf8",
      env: { ...process.env, SX_TREE_head: ROOT, SX_OUT: out, SX_TIMEOUT: "600" },
    });
    assert.equal(run.status, 1, run.stderr);
    // (a shard's script takes 900 s off its limit for its facts step: of the job's 600, less its start, it gets 510, as
    // 60 are for the end and 15 for each of the two shards after it)
    const limit = Number(readFileSync(join(out, "shards", "rings-0of4", "limit"), "utf8")) - 900;
    assert.ok(limit > 450 && limit <= 510, String(limit));
    // (the job killed before its last shard, whose folder it never made)
    const record = ran("areas-0of8", {
      ...killed,
      command: commandOf([...shards, ["rings-3of4", "true"]]),
    });
    write(join(folder, "meta.json"), [record]);
    write(join(root, "o", "p-areas", `${BUNDLE}.attempt1`, "meta.json"), [record]);
    assert.deepEqual(
      jobsOf(join(root, "o"), "p-areas").map((job) => [
        job.id,
        job.name,
        job.record.exit,
        job.record.outcome,
      ]),
      [
        [`${BUNDLE}/rings-0of4`, "rings-0of4", 0, "done"],
        [`${BUNDLE}/rings-1of4`, "rings-1of4", 3, "exit 3"],
        [`${BUNDLE}/rings-2of4`, "rings-2of4", "SIGKILL", "exit SIGKILL"],
        [`${BUNDLE}/rings-3of4`, "rings-3of4", null, `not ended, its job ${killed.outcome}`],
      ],
    );
    // (a comparison holds no seconds: no later replay is sized by an area it has whole, in jobs of their own either)
    for (const i of [0, 1]) {
      const own = join(root, "o", "q-areas", jobId("d", i));
      write(join(own, "meta.json"), [
        ran(`joins-${i}of2`, { command: ["bash", "-c", "run.mjs joins --computed store"] }),
      ]);
      write(join(own, "out", "joins.work.jsonl"), []);
    }
    assert.equal(campaignRecords(root, ["joins"], { name: null, full: false }).size, 0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("collect reads the shards of a job of several as it reads jobs of their own: one the job did not end is missing until its rerun, which names it, stands", () => {
  const root = results("p", () => ({}), { n: 2, sets: 1 });
  try {
    const names = [0, 1].map((i) => `rings-${i}of2`);
    const shards = join(root, "p-areas", BUNDLE, "out", "shards");
    mkdirSync(shards, { recursive: true });
    for (const [k, name] of names.entries()) {
      const own = join(root, "p-areas", jobId("a", k));
      renameSync(join(own, "out"), join(shards, name));
      rmSync(own, { recursive: true });
      if (k === 0) write(join(shards, name, "ended.json"), [{ exit: 0 }]);
    }
    const command = commandOf(names.map((name) => [name, "run"]));
    write(join(root, "p-areas", BUNDLE, "meta.json"), [ran("areas-0of8", { ...killed, command })]);
    assert.deepEqual(verdict(report("p", root)).reasons, [
      "rings: incomplete: slots missing 1/2; 2 places missing",
    ]);
    areaAttempt(root, jobId("c", 1), 1, {
      n: 2,
      record: { command: ["bash", "-c", `: replaces ${BUNDLE}/${names[1]}; run`] },
    });
    const read = report("p", root);
    assert.deepEqual(verdict(read), { status: 0, reasons: [] });
    assert.deepEqual(
      read.attempts.map(({ shard, attempts }) => [shard, attempts.map((a) => [a.id, a.stands])]),
      [
        [
          names[1],
          [
            [jobId("c", 1), true],
            [`${BUNDLE}/${names[1]}`, false],
          ],
        ],
      ],
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
