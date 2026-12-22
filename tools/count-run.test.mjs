import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { merge, reportOf } from "./count-run.mjs";

/** A stand-in tool whose `compare` prints every row of both sides' folders, sorted, after its arguments. */
const COMPARE = `import { readdirSync, readFileSync } from "node:fs";
const [, , , ...args] = process.argv;
const [base, head] = args.slice(-2);
const rows = (folder) => readdirSync(folder).sort().flatMap((file) =>
  readFileSync(folder + "/" + file, "utf8").split("\\n").filter(Boolean));
console.log(JSON.stringify({ args: args.slice(0, -2), base: rows(base).sort(), head: rows(head).sort() }));
`;

test("count-run: the merge compares every shard's rows, and refuses a shard that failed, was cut short or is another run's", (t) => {
  const root = mkdtempSync(path.join(tmpdir(), "count-run-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const tool = path.join(root, "tool.mjs");
  writeFileSync(tool, COMPARE);
  const rows = (shard) => [`{"name":"p${shard}a"}`, `{"name":"p${shard}b"}`];
  /** A merge job's inputs: per shard, its result as a shard job writes it, changed by `change`. */
  const merged = (name, change = () => {}) => {
    const inputs = path.join(root, name, "in");
    const out = path.join(root, name, "out");
    mkdirSync(out, { recursive: true });
    for (const shard of [0, 1]) {
      const folder = path.join(inputs, `s${shard}`, "out");
      mkdirSync(folder, { recursive: true });
      const record = { run: "token", shard, shards: 2, rows: { base: 2, head: 2 } };
      for (const side of ["base", "head"])
        writeFileSync(path.join(folder, `${side}.jsonl`), `${rows(shard).join("\n")}\n`);
      writeFileSync(path.join(folder, "shard.json"), JSON.stringify(record));
      change(shard, folder, record);
    }
    const status = merge({
      tool,
      token: "token",
      shards: 2,
      packages: "/packages",
      compared: ["--modes", "--packages", "{packages}"],
      inputs,
      scratch: path.join(root, name, "scratch"),
      out,
    });
    const compared = path.join(out, "compare.txt");
    return { status, compared: existsSync(compared) ? readFileSync(compared, "utf8") : null };
  };
  const whole = [...rows(0), ...rows(1)].sort();
  assert.deepEqual(merged("whole"), {
    status: 0,
    compared: `${JSON.stringify({ args: ["--modes", "--packages", "/packages"], base: whole, head: whole })}\n`,
  });
  const cases = {
    // (a shard job that failed or was cut short at its timeout fails the merge job unrun; one whose result is there
    // without both counts ended, or with fewer rows than it counted, is refused here)
    "a shard without its record": (shard, folder) =>
      shard === 1 && rmSync(path.join(folder, "shard.json")),
    "a shard cut short": (shard, folder) =>
      shard === 1 && writeFileSync(path.join(folder, "head.jsonl"), `${rows(1)[0]}\n`),
    "a shard cut within its last row": (shard, folder) =>
      shard === 1 &&
      writeFileSync(path.join(folder, "head.jsonl"), `${rows(1)[0]}\n${rows(1)[1].slice(0, 5)}`),
    "a shard of another run": (shard, folder, record) =>
      shard === 1 &&
      writeFileSync(path.join(folder, "shard.json"), JSON.stringify({ ...record, run: "other" })),
    "a shard missing": (shard, folder) =>
      shard === 1 && rmSync(path.dirname(folder), { recursive: true }),
    // (every shard there, and one of them again)
    "a shard twice": (shard, folder) =>
      shard === 1 &&
      cpSync(path.dirname(folder), path.join(path.dirname(folder), "..", "s2"), {
        recursive: true,
      }),
    "a shard outside the run's": (shard, folder, record) =>
      shard === 1 &&
      writeFileSync(path.join(folder, "shard.json"), JSON.stringify({ ...record, shard: 2 })),
  };
  for (const [name, change] of Object.entries(cases))
    assert.deepEqual(
      merged(name.replaceAll(" ", "-"), change),
      { status: 3, compared: null },
      name,
    );

  // the report of a merge job that did not end done: incomplete, with no comparison, its shards named
  const results = path.join(root, "results");
  const job = (id, meta) => {
    mkdirSync(path.join(results, "c", id, "out"), { recursive: true });
    writeFileSync(path.join(results, "c", id, "meta.json"), JSON.stringify(meta));
  };
  job("aaaaaaaaaaaaa1", { outcome: "failed", exit: 1, submitted: 1 });
  job("aaaaaaaaaaaaa2", { outcome: "failed", submitted: 2, in_result: { s0: "aaaaaaaaaaaaa1" } });
  // (its comparison written, as by a job cut at its timeout after it: still no comparison taken)
  writeFileSync(path.join(results, "c", "aaaaaaaaaaaaa2", "out", "merged.json"), '{"status":0}');
  writeFileSync(path.join(results, "c", "aaaaaaaaaaaaa2", "out", "compare.txt"), "counts\n");
  writeFileSync(path.join(results, "c", "aaaaaaaaaaaaa2", "out", "compare.err"), "");
  const report = reportOf(results, "aaaaaaaaaaaaa2");
  assert.deepEqual([report.out, report.status], ["", 3]);
  assert.match(report.err, /incomplete, no comparison: .*aaaaaaaaaaaaa1 failed/u);
  // (one a failed shard ended unrun has no results at all)
  assert.deepEqual(
    [reportOf(results, "aaaaaaaaaaaaa3").out, reportOf(results, "aaaaaaaaaaaaa3").status],
    ["", 3],
  );
});

test("count-run: report waits the queue's most, and where that wait reaches its limit names the merge job that still runs and the report that waits again", (t) => {
  const bin = mkdtempSync(path.join(tmpdir(), "count-run-bin-"));
  t.after(() => rmSync(bin, { recursive: true, force: true }));
  // (sx-job wait's status at its limit, the merge job still running; its arguments kept)
  writeFileSync(path.join(bin, "sx-job"), '#!/bin/sh\necho "$@" > "$0.args"\nexit 3\n');
  chmodSync(path.join(bin, "sx-job"), 0o755);
  const tool = fileURLToPath(new URL("refusal-count.mjs", import.meta.url));
  const ended = spawnSync(process.execPath, [tool, "report", "--owner", "o", "aaaaaaaaaaaaa4"], {
    encoding: "utf8",
    env: { ...process.env, PATH: `${bin}${path.delimiter}${process.env.PATH}` },
  });
  assert.deepEqual(
    [ended.status, ended.stdout, ended.stderr],
    [
      3,
      "",
      "count-run: the merge job aaaaaaaaaaaaa4 still runs (sx-job wait reached its limit); `node tools/refusal-count.mjs report --owner o aaaaaaaaaaaaa4` waits for it again, then reports\n",
    ],
  );
  assert.equal(
    readFileSync(path.join(bin, "sx-job.args"), "utf8"),
    "wait aaaaaaaaaaaaa4 --max 55m\n",
  );
});

test("count-run: run passes the compare's own options to the merge alone, refused before any submit where they do not fit", (t) => {
  const bin = mkdtempSync(path.join(tmpdir(), "count-run-bin-"));
  t.after(() => rmSync(bin, { recursive: true, force: true }));
  // (each call's arguments kept, ended by a line `@@` (a job's script holds lines); a submit queues one job, and the
  // wait reaches its limit)
  writeFileSync(
    path.join(bin, "sx-job"),
    '#!/bin/sh\nprintf "%s\\n@@\\n" "$*" >> "$0.args"\ntest "$1" = submit && echo aaaaaaaaaaaaa5\ntest "$1" = wait && exit 3\nexit 0\n',
  );
  chmodSync(path.join(bin, "sx-job"), 0o755);
  const tool = fileURLToPath(new URL("refusal-count.mjs", import.meta.url));
  const calls = path.join(bin, "sx-job.args");
  const run = (...args) =>
    spawnSync(
      process.execPath,
      [tool, "run", "--owner", "o", "--campaign", "c", "--base", "b", "--head", "h"].concat([
        "--packages",
        "/packages",
        "--shards",
        "1",
        ...args,
      ]),
      {
        encoding: "utf8",
        env: { ...process.env, PATH: `${bin}${path.delimiter}${process.env.PATH}` },
      },
    );
  const queued = run(
    "--modes",
    "--deadline",
    "1800",
    "--work-factor",
    "3",
    "--function",
    "sexscriptLegacy*",
  );
  assert.equal(queued.status, 3, queued.stderr);
  const [shards, merge] = readFileSync(calls, "utf8").split("\n@@\n");
  assert.match(shards, / --modes --deadline 1800$/u);
  assert.doesNotMatch(shards, /work-factor|--function/u);
  assert.match(
    merge,
    / --modes --packages \{packages\} --work-factor 3 --function sexscriptLegacy\*$/u,
  );
  rmSync(calls);
  for (const [args, message] of [
    [["--work-factor", "3"], /run takes --work-factor with --modes/u],
    [["--modes", "--work-factor", "1"], /--work-factor is a number above 1/u],
    [["--function", "helper*"], /run takes --function with --modes or --gates/u],
    [["--gates", "--function", ","], /--function takes NAMES/u],
  ]) {
    const refused = run(...args);
    assert.equal(refused.status, 2, args.join(" "));
    assert.match(refused.stderr, message);
    assert.equal(existsSync(calls), false, args.join(" "));
  }
});
