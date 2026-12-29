import assert from "node:assert/strict";
import { execFile, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { INPUTS_LIST } from "../../tests/families/baseline-key.mjs";
import { runnerId } from "../../tests/families/base-record.mjs";
import { readingRecord } from "./base-records.mjs";
import { baselineNameOf, quoted } from "./common.mjs";
import {
  ROOT,
  dryJobs,
  framed,
  headCommit,
  jobId,
  ran,
  standInQueue,
  tool,
  write,
} from "./test-fixtures.mjs";

const HOUR = 3600e3;
const ended = (hours) => new Date(Date.now() - hours * HOUR).toISOString();
/** Each named job of a batch's lines with the record it reads, if any. */
const recordsOf = (lines) =>
  new Map(
    lines.map((line) => [
      /'--name' '([^']+)'/u.exec(line)[1],
      /'--in-result' 'record=([^']+)'/u.exec(line)?.[1],
    ]),
  );
const chosen = (lines) => [...recordsOf(lines)].filter(([, id]) => id !== undefined);

test("submit and evidence give each set and packages shard the newest fitting record of its base, one of the base's own commit first, whoever ran it, and say so; --two-trees and --store give none, and a record whose job the queue has removed since leaves its shard to run both trees (#7779)", () => {
  const home = mkdtempSync(join(tmpdir(), "compiler-replay-records-"));
  try {
    const base = headCommit();
    const calls = standInQueue(home, "11111111111111", { distinct: true });
    const src = baselineNameOf(base);
    const cases = join(home, "cases.json");
    const corpus = JSON.stringify([{ name: "a", files: [{ path: "main.tease", source: "exit" }] }]);
    writeFileSync(cases, corpus);
    const digest = createHash("sha256").update(corpus).digest("hex");
    const runner = runnerId(join(ROOT, "tests", "families"));
    const treesOf = (key) =>
      ["0".repeat(40), key].map((at) => ({
        compiled: null,
        oracles: "none",
        identity: { version: 3, src: at },
      }));
    const results = join(home, "jobs", "results");
    const job = (owner, campaign, id, name, { hours = 1, commit = "c".repeat(40), ...meta }) => {
      const folder = join(results, owner, campaign, id);
      write(join(folder, "meta.json"), [
        { ...ran(name, meta), id, ended: ended(hours), commits: { base: commit } },
      ]);
      mkdirSync(join(folder, "out"));
      return join(folder, "out");
    };
    const set = (
      owner,
      id,
      at,
      { header = {}, summary = {}, by = runner, key = src, ...of } = {},
    ) => {
      const out = job(owner, `${owner}-set`, id, `set-${at}of16`, of);
      const run = { runner: by, helpers: ["none", "none"] };
      const given = { shard: `${at}/16`, cases: digest, trees: treesOf(key), run, ...header };
      write(join(out, "plans.jsonl"), framed("set", given, [], {}));
      write(
        join(out, "plans.log"),
        summary === null ? [] : [{ stalled: 0, uncharged: 0, ...summary }],
      );
    };
    // (the base's own commit before a newer job of its key; else the newest, another owner's too)
    set("a", jobId("a", 0), 0, { hours: 1 });
    set("b", jobId("b", 0), 0, { hours: 30, commit: base });
    set("a", jobId("a", 1), 1, { hours: 2 });
    set("b", jobId("b", 1), 1, { hours: 1 });
    // (newer ones of its name, of another shard or limit, never displace it)
    set("c", jobId("d", 1), 1, { hours: 0.5, header: { shard: "2/16" } });
    set("c", jobId("d", 2), 1, { hours: 0.5, header: { memory: 4096 } });
    // (none of these fits)
    set("a", jobId("a", 2), 2, { by: "0".repeat(64) });
    set("a", jobId("a", 3), 3, { header: { cases: "0".repeat(64) } });
    set("a", jobId("a", 4), 4, { summary: { stalled: 1 } });
    set("a", jobId("a", 5), 5, { hours: 41 });
    set("a", jobId("a", 6), 6, { key: "1".repeat(40) });
    set("a", jobId("a", 7), 7, { header: { only: "0".repeat(64) } });
    set("a", jobId("a", 8), 8, { exit: 1, outcome: "exit 1" });
    set("a", jobId("a", 9), 9, { summary: null });
    const folder = join(home, "packages");
    mkdirSync(join(folder, "one"), { recursive: true });
    writeFileSync(join(folder, "one", "main.tease"), "say one\n");
    const packages = (id, at, key = {}, roots = [folder], incomplete = 0) => {
      const out = job("a", "a-packages", id, `packages-${at}of4`, {});
      const limits = { runner, shard: `${at}/4`, timeout: 3600, memory: 6500 };
      write(join(out, "packages.key.json"), [
        { key: { ...limits, ...key }, trees: treesOf(src), roots },
      ]);
      write(join(out, "packages.log"), [{ incomplete }]);
    };
    packages(jobId("c", 0), 0);
    packages(jobId("c", 1), 1, { memory: 1 });
    packages(jobId("c", 2), 2, {}, [home]);
    packages(jobId("c", 3), 3, {}, [folder], 1);

    let before = 0;
    const run = (step, ...given) => {
      const made = spawnSync(process.execPath, [tool, step, base, base, "--owner", "o", ...given], {
        encoding: "utf8",
        env: { ...process.env, CASES_JSON: cases, HOME: home, PATH: `${home}:${process.env.PATH}` },
      });
      assert.equal(made.status, 0, made.stderr);
      const own = given.includes("--dry") ? [] : calls().slice(before);
      const lines = own.flatMap((call) => call.lines);
      const batches = own.filter(({ args }) => args[0] === "submit-batch").length;
      before = given.includes("--dry") ? before : calls().length;
      return { ...made, lines, batches };
    };
    const read = "the base's set: 2 of 16 shards read an earlier run where the job finds it fits";
    const [own, newest] = [
      ["set-0of16", jobId("b", 0)],
      ["set-1of16", jobId("b", 1)],
    ];
    const taken = run("submit");
    assert.deepEqual(chosen(taken.lines), [own, newest]);
    // (the option goes to those shards' runners alone: an older head's has none)
    assert.ok(
      taken.lines.every((line) => line.includes("--base-record") === line.includes("'record=")),
    );
    assert.ok(
      taken.stderr.endsWith(
        `\n${read} (b-set); the other 14 run both trees; --two-trees runs both trees\n`,
      ),
      taken.stderr,
    );
    const both = run("submit", "--two-trees");
    assert.deepEqual([chosen(both.lines), both.stderr], [[], "running both trees: --two-trees\n"]);
    // (against the base's store too, but never the landing's, `--store`)
    assert.deepEqual(chosen(run("submit", "--baseline", "--fill").lines), [own, newest]);
    assert.deepEqual(
      chosen(run("submit", "--baseline", "--store", "--capped", "--fill").lines),
      [],
    );
    const dry = run("submit", "--dry");
    assert.equal(dry.stderr, taken.stderr);
    const planned = dryJobs(dry.stdout).find((args) => args.includes("set-1of16"));
    assert.ok(planned.includes(`record=${jobId("b", 1)}`), planned.join(" "));

    const asked = ["--packages", folder, "--package-shards", "4"];
    const evidence = run("evidence", "--campaign", "e", ...asked);
    assert.deepEqual(chosen(evidence.lines), [own, newest, ["packages-0of4", jobId("c", 0)]]);
    assert.match(evidence.stderr, /^the base's packages: 1 of 4 shards read an earlier run/mu);
    // (its manifest keeps each job's script without the record, which the report allows for beside it, #7821)
    const kept = (campaign) =>
      JSON.parse(readFileSync(join(home, "work", "replay-evidence", `${campaign}.json`), "utf8"));
    const { jobs, twoTrees } = kept("e");
    assert.equal(twoTrees, undefined);
    assert.match(jobs[0].script, /tests\/families\/plan\.mjs" .* --set 16 /u);
    for (const [at, line] of evidence.lines.entries()) {
      const { name, script } = jobs.slice(-evidence.lines.length)[at];
      const read = line.includes("--base-record");
      assert.ok(!script.includes("--base-record"), name);
      assert.ok(line.endsWith(` ${quoted(read ? readingRecord(script) : script)}`), name);
    }
    const apart = run("evidence", "--campaign", "f", ...asked, "--two-trees");
    assert.deepEqual([chosen(apart.lines), apart.stderr], [[], ""]);
    assert.equal(kept("f").twoTrees, true);

    // (removed between the queue's check and the submit, or before the check, which has then queued no line before it:
    // that shard alone runs both trees, and no shard is queued twice)
    for (const [when, batches] of [
      ["removed-late", 2],
      ["removed", 1],
    ]) {
      writeFileSync(join(home, when), jobId("b", 1));
      const gone = run("submit");
      assert.equal(gone.batches, batches);
      assert.deepEqual(chosen(gone.lines), [own]);
      assert.equal(gone.lines.length, taken.lines.length);
      assert.deepEqual([...recordsOf(gone.lines).keys()], [...recordsOf(taken.lines).keys()]);
      assert.ok(
        gone.lines.every((line) => line.includes("--base-record") === line.includes("'record=")),
      );
      assert.match(
        gone.stderr,
        new RegExp(
          `^running both trees in set-1of16: the queue no longer holds job ${jobId("b", 1)}`,
          "mu",
        ),
      );
    }
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("a base that is no commit of main reads a store or a record only where its list of baseline inputs is the one its files give; --baseline is refused there (#7779)", async () => {
  const home = mkdtempSync(join(tmpdir(), "compiler-replay-stale-"));
  try {
    standInQueue(home);
    writeFileSync(join(home, "store"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
    const git = (input, ...args) =>
      spawnSync("git", ["-C", ROOT, "-c", "user.name=t", "-c", "user.email=t@t", ...args], {
        encoding: "utf8",
        input,
        env: { ...process.env, GIT_INDEX_FILE: join(home, "index") },
      }).stdout.trim();
    const head = headCommit();
    // (a copy of the checkout's commit, its list as it is or without its last line)
    const commitWith = (cut) => {
      const list = git("", "show", `${head}:${INPUTS_LIST}`).split("\n");
      const blob = git(`${list.slice(0, cut).join("\n")}\n`, "hash-object", "-w", "--stdin");
      git("", "read-tree", head);
      git("", "update-index", "--cacheinfo", `100644,${blob},${INPUTS_LIST}`);
      return git("", "commit-tree", git("", "write-tree"), "-p", head, "-m", `probe ${cut}`);
    };
    const [whole, stale] = [commitWith(undefined), commitWith(-1)];
    const submit = (base, ...given) =>
      new Promise((done) => {
        const child = execFile(
          process.execPath,
          [tool, "submit", base, head, "--owner", "o", ...given],
          {
            encoding: "utf8",
            env: {
              ...process.env,
              CASES_JSON: "/w/cases.json",
              HOME: home,
              PATH: `${home}:${process.env.PATH}`,
              SX_FILL: join(home, "store"),
            },
          },
          (_error, _stdout, stderr) => done([child.exitCode, stderr]),
        );
      });
    const [fresh, both, refused, asked] = await Promise.all([
      submit(whole),
      submit(stale),
      submit(stale, "--baseline"),
      submit(stale, "--two-trees"),
    ]);
    assert.equal(fresh[0], 0, fresh[1]);
    assert.match(fresh[1], /^reading the base's full store /u);
    const why = `${stale.slice(0, 10)} is no commit of main and its ${INPUTS_LIST} is stale`;
    assert.equal(both[0], 0, both[1]);
    assert.ok(both[1].startsWith(`running both trees: ${why}`), both[1]);
    assert.equal(refused[0], 2);
    assert.ok(refused[1].includes(why) && refused[1].includes("Nothing queued"), refused[1]);
    assert.deepEqual(asked, [0, "running both trees: --two-trees\n"]);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
