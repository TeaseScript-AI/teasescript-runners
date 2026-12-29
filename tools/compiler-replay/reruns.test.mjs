import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { createHash } from "node:crypto";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { areasOf, baselineNameOf } from "./common.mjs";
import { refusalOf } from "./queue-refusals.mjs";
import { FACTS_BUDGET, submissions } from "./submit.mjs";
import { shardSubmission } from "./reruns.mjs";
import {
  ROOT,
  areaAttempt,
  dryJob,
  headCommit,
  jobId,
  killed,
  planJob,
  ran,
  standInQueue,
  tool,
  write,
} from "./test-fixtures.mjs";

const PLAN_JOB = jobId("f", 0);
const in_result = { plan: PLAN_JOB };

test("rerun-shard submits submit's own shard, its index written in and its record naming the job it replaces, at the job's sizes; --host pins it", () => {
  const all = submissions("b".repeat(40), "h".repeat(40), {
    owner: "o",
    prefix: "p",
    plan: PLAN_JOB,
    full: true,
  });
  const [area] = areasOf(ROOT);
  const args = shardSubmission(all, "p-areas", `${area.name}-5of16`, jobId("a", 5), "desktop");
  const template = all.find((a) => a[1] === `${area.name}-{i}of{n}`);
  const expanded = template.map((a) => a.replaceAll("{i}", "5").replaceAll("{n}", "16"));
  assert.deepEqual(
    args.slice(0, args.indexOf("--host")),
    expanded
      .slice(0, expanded.indexOf("--shards"))
      .concat(expanded.slice(expanded.indexOf("--shards") + 2, expanded.indexOf("--"))),
  );
  assert.deepEqual(args.slice(args.indexOf("--host"), args.indexOf("--") + 1), [
    "--host",
    "desktop",
    "--",
  ]);
  assert.equal(args.at(-1), `: replaces ${jobId("a", 5)}; ${expanded.at(-1)}`);
  assert.match(args.at(-1), /--shard 5\/16 /u);
  assert.throws(() => shardSubmission(all, "p-areas", "nowhere-5of16", jobId("a", 5)), /no shard/u);
  assert.throws(
    () => shardSubmission(all, "p-set", `${area.name}-5of16`, jobId("a", 5)),
    /no shard/u,
  );
  // (a capped replay's copies: its kept shards of 64 alone, #5829)
  const capped = submissions("b".repeat(40), "h".repeat(40), {
    owner: "o",
    prefix: "p",
    plan: PLAN_JOB,
    capped: true,
    baseline: true,
    baseSrc: "s",
    stored: { seed: "11181700000000", shards: { copies: 64 }, kept: { copies: 36 } },
  });
  assert.match(
    shardSubmission(capped, "p-areas", "copies-35of64", jobId("a", 5)).at(-1),
    / --shard 35\/64 --capped /u,
  );
  assert.throws(
    () => shardSubmission(capped, "p-areas", "copies-36of64", jobId("a", 5)),
    /no shard/u,
  );

  // (through the stand-in queue: refused unless the job ran this script on these trees)
  const root = mkdtempSync(join(tmpdir(), "compiler-replay-results-"));
  const bin = mkdtempSync(join(tmpdir(), "compiler-replay-bin-"));
  const log = join(bin, "calls.jsonl");
  writeFileSync(
    join(bin, "sx-job"),
    `#!/bin/sh\n[ "$1" = status ] && [ "$2" = ${jobId("a", 5)} ] && echo '[{"level":"landing","for":null}]' && exit\n` +
      `node -e 'require("fs").appendFileSync(process.argv[1], JSON.stringify(process.argv.slice(2)) + "\\n")' "${log}" "$@"\necho 22222222222222\n`,
  );
  chmodSync(join(bin, "sx-job"), 0o755);
  const commits = { base: "b".repeat(40), head: "h".repeat(40) };
  const job = (command, read = in_result) =>
    write(join(root, "p-areas", jobId("a", 5), "meta.json"), [
      ran(`${area.name}-5of16`, {
        ...killed,
        commits,
        in_result: read,
        command: ["bash", "-c", command],
      }),
    ]);
  const rerun = (head) =>
    spawnSync(
      process.execPath,
      [
        tool,
        "rerun-shard",
        "p",
        "b".repeat(9),
        head,
        jobId("a", 5),
        "--owner",
        "o",
        "--results",
        root,
        "--host",
        "laptop",
      ],
      { encoding: "utf8", env: { ...process.env, PATH: `${bin}:${process.env.PATH}` } },
    );
  try {
    job(expanded.at(-1));
    assert.equal(rerun("x".repeat(40)).status, 2);
    const submitted = rerun("h".repeat(40));
    assert.equal(submitted.status, 0, submitted.stderr);
    assert.equal(submitted.stdout.trim(), "22222222222222");
    const [call] = readFileSync(log, "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    assert.equal(call[call.indexOf("--host") + 1], "laptop");
    assert.equal(refusalOf(call.slice(1)), null);
    assert.equal(call[call.indexOf("--priority") + 1], "landing");
    // (a prefix this clone cannot resolve goes as the recorded commit it names, never for the queue to read again)
    assert.equal(call[call.indexOf(`base=${"b".repeat(40)}`)], `base=${"b".repeat(40)}`);
    assert.equal(call.at(-1), `: replaces ${jobId("a", 5)}; ${expanded.at(-1)}`);
    // (the rerun reads the plan the job read; a job that read none is a campaign before #3304)
    assert.equal(call[call.indexOf("--in-result") + 1], `plan=${PLAN_JOB}`);
    job(expanded.at(-1), {});
    assert.match(rerun("h".repeat(40)).stderr, /read no plan \(--in-result plan\)/u);
    job(expanded.at(-1).replace("--shard 5/16", "--shard 6/16"));
    assert.equal(rerun("h".repeat(40)).status, 2);
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(bin, { recursive: true, force: true });
  }
});

test("rerun-stalls submits the replay's stalled sources and passes --host to the queue, and none without it", () => {
  const root = mkdtempSync(join(tmpdir(), "compiler-replay-results-"));
  try {
    planJob(root, { n: 1, set: null });
    const stalled = { stalled: { head: "units" } };
    areaAttempt(root, jobId("a", 0), 0, {
      n: 1,
      differences: [stalled],
      rowFields: { "s0.0": stalled },
    });
    const calls = standInQueue(root);
    for (const pin of [[], ["--host", "desktop"]]) {
      const { status, stdout, stderr } = spawnSync(
        process.execPath,
        [tool, "rerun-stalls", "p", "b", "h", "--owner", "o", "--results", root, ...pin],
        { encoding: "utf8", env: { ...process.env, PATH: `${root}:${process.env.PATH}` } },
      );
      assert.deepEqual([status, stdout], [0, "11111111111111\n"], stderr);
      const { args, inputs } = calls().at(-1);
      assert.deepEqual(args.slice(args.indexOf("3h") + 1, args.indexOf("--")), pin);
      assert.equal(JSON.parse(inputs["index.json"]).entries.length, 1);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("rerun-shard reruns a rerun, by its id or its first attempt's folder where that is its only one (#5429), and takes any name of the recorded commits; another command's shape is refused", () => {
  const commit = headCommit();
  const [area] = areasOf(ROOT);
  const [script] = submissions(commit, commit, { owner: "o", prefix: "p", plan: PLAN_JOB })
    .filter((a) => a[1] === `${area.name}-{i}of{n}`)
    .map((a) => a.at(-1).replaceAll("{i}", "5").replaceAll("{n}", "16"));
  const root = mkdtempSync(join(tmpdir(), "compiler-replay-results-"));
  // (the job's only folder its first attempt's, its retry cancelled before it started)
  const job = (command) =>
    write(join(root, "p-areas", `${jobId("c", 5)}.attempt1`, "meta.json"), [
      ran(`${area.name}-5of16`, {
        ...killed,
        commits: { base: commit, head: commit },
        in_result,
        command,
      }),
    ]);
  const rerun = (ref, id = jobId("c", 5)) =>
    spawnSync(
      process.execPath,
      [tool, "rerun-shard", "p", ref, ref, id, "--owner", "o", "--results", root, "--dry"],
      { encoding: "utf8" },
    );
  try {
    // (a killed rerun `rerun-shard` made, named by `<sha>^0`: its rerun replaces it)
    job(["bash", "-c", `: replaces ${jobId("a", 5)}; ${script}`]);
    const again = rerun(`${commit}^0`, `${jobId("c", 5)}.attempt1`);
    assert.equal(again.status, 0, again.stderr);
    assert.equal(dryJob(again.stdout).at(-1), `: replaces ${jobId("c", 5)}; ${script}`);
    // (a symbolic name, which Git resolves, goes as its full commit)
    assert.ok(dryJob(again.stdout).includes(`head=${commit}`), again.stdout);
    assert.ok(dryJob(again.stdout).includes(`base=${commit}`), again.stdout);
    // (a name, here an abbreviation, is submitted as the commit it was checked as, never for the queue's clone to read
    // again)
    const named = rerun(commit.slice(0, 12));
    assert.equal(named.status, 0, named.stderr);
    assert.ok(dryJob(named.stdout).includes(`head=${commit}`), named.stdout);
    assert.ok(dryJob(named.stdout).includes(`base=${commit}`), named.stdout);
    // (a job submitted with the facts budget of before, at most its comparison's seconds: rerun with today's)
    const budget = 'w=$((17100 - SECONDS)); [ "$w" -gt "$SECONDS" ] && w=$SECONDS; ';
    job(["bash", "-c", script.replace(FACTS_BUDGET, () => budget)]);
    const earlier = rerun(commit);
    assert.equal(earlier.status, 0, earlier.stderr);
    assert.equal(dryJob(earlier.stdout).at(-1), `: replaces ${jobId("c", 5)}; ${script}`);
    // (the script given beside another one that ran, as Bash's `$0`: refused)
    job(["bash", "-c", "exit 1", script]);
    assert.equal(rerun(commit).status, 2);
    // (a capped stored replay's copies job: rerun from a checkout whose tests/families is the head's alone, #5829)
    const stored = { seed: jobId("e", 1), shards: { copies: 64, rings: 16 }, kept: { copies: 36 } };
    const scripts = submissions(commit, commit, {
      owner: "o",
      prefix: "p",
      plan: PLAN_JOB,
      capped: true,
      baseline: true,
      baseSrc: baselineNameOf(commit),
      stored,
    });
    // (a copies job, whose kept shards are read too, and a rings job, of an area with none apart)
    for (const [id, name, of, i, n] of [
      [jobId("c", 6), "copies-35of64", "copies-{i}of64", "35", "64"],
      [jobId("c", 7), "rings-5of16", "rings-{i}of{n}", "5", "16"],
    ])
      write(join(root, "p-areas", id, "meta.json"), [
        ran(name, {
          ...killed,
          commits: { base: commit, head: commit },
          in_result: { ...in_result, seed: stored.seed },
          command: [
            "bash",
            "-c",
            scripts
              .find((a) => a[1] === of)
              .at(-1)
              .replaceAll("{i}", i)
              .replaceAll("{n}", n),
          ],
        }),
      ]);
    const rerunCapped = (head, id = jobId("c", 6)) =>
      spawnSync(
        process.execPath,
        [
          tool,
          "rerun-shard",
          "p",
          commit,
          head,
          id,
          "--owner",
          "o",
          "--results",
          root,
          "--baseline",
          "--dry",
        ],
        { encoding: "utf8" },
      );
    const kept = rerunCapped(commit);
    assert.equal(kept.status, 0, kept.stderr);
    assert.ok(dryJob(kept.stdout).includes("--capped"));
    assert.equal(rerunCapped(commit, jobId("c", 7)).status, 0);
    const index = join(root, "index");
    const git = (args, input) =>
      spawnSync("git", ["-C", ROOT, ...args], {
        encoding: "utf8",
        input,
        env: {
          ...process.env,
          GIT_INDEX_FILE: index,
          GIT_AUTHOR_NAME: "t",
          GIT_AUTHOR_EMAIL: "t@t",
          GIT_COMMITTER_NAME: "t",
          GIT_COMMITTER_EMAIL: "t@t",
        },
      }).stdout.trim();
    git(["read-tree", commit]);
    const blob = git(["hash-object", "-w", "--stdin"], "probe\n");
    git(["update-index", "--add", "--cacheinfo", `100644,${blob},tests/families/probe.txt`]);
    const other = git(["commit-tree", git(["write-tree"]), "-p", commit, "-m", "probe"]);
    for (const id of [jobId("c", 6), jobId("c", 7)]) {
      const moved = rerunCapped(other, id);
      assert.equal(moved.status, 2, moved.stdout);
      assert.match(moved.stderr, /a stored replay reads this checkout's tests\/families\//u);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("rerun-stalls reads the standing attempts' work records only, indexes a capped area that ran complete within its cap (#3280), and a standing attempt without one, with one that opens with no work header, or with one its coverage refuses, is no index (#3304)", () => {
  const root = mkdtempSync(join(tmpdir(), "compiler-replay-results-"));
  planJob(root, { n: 1, set: null, scope: { maxSize: 256 } });
  areaAttempt(root, jobId("a", 0), 0, {
    n: 1,
    record: killed,
    work: [{ work: { area: "rings", roots: [] } }],
  });
  const stalls = () =>
    spawnSync(
      process.execPath,
      [tool, "rerun-stalls", "p", "b", "h", "--owner", "o", "--results", root],
      { encoding: "utf8" },
    );
  try {
    areaAttempt(root, jobId("c", 0), 0, {
      n: 1,
      record: { command: ["bash", "-c", `: replaces ${jobId("a", 0)}; run`] },
    });
    const replaced = stalls();
    assert.equal(replaced.status, 0, replaced.stderr);
    assert.equal(replaced.stdout, "no stalled source\n");
    // (a work record whose --out file is gone: refused, the decoder reading the two together)
    rmSync(join(root, "p-areas", jobId("c", 0), "out", "rings.differences.jsonl"));
    const refused = stalls();
    assert.equal(refused.status, 2);
    assert.match(
      refused.stderr,
      /the replay's coverage is not whole \(rings refused: slot 0\/1 \(.+\) refused: sidecar: .*rings\.differences\.jsonl: no file/u,
    );
    // (a work record's name over an unframed --out line: no work record, though stalls.mjs alone reads such a file)
    const work = join(root, "p-areas", jobId("c", 0), "out", "rings.work.jsonl");
    writeFileSync(work, `${JSON.stringify({ generator: "g", source: "s", stalled: "units" })}\n`);
    const unframed = stalls();
    assert.equal(unframed.status, 2);
    assert.match(unframed.stderr, /rings-0of1's .*rings\.work\.jsonl opens with no work header/u);
    rmSync(work);
    const missing = stalls();
    assert.equal(missing.status, 2);
    assert.match(missing.stderr, /rings-0of1 stands without its work record/u);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("rerun-shard reruns a split shard by the costs file its record names, refused where that file is not there (#2272)", () => {
  const home = mkdtempSync(join(tmpdir(), "compiler-replay-home-"));
  const root = join(home, "results");
  const text = '{"version":1,"areas":{}}\n';
  const hash = createHash("sha256").update(text).digest("hex");
  const file = join(home, "work", "replay-costs", `${hash}.json`);
  const commits = { base: "b".repeat(40), head: "h".repeat(40) };
  const [script] = submissions(commits.base, commits.head, {
    owner: "o",
    prefix: "p",
    plan: PLAN_JOB,
    split: { file, areas: { rings: { count: 5, seconds: [] } } },
  })
    .filter((args) => args[1] === "rings-{i}of{n}")
    .map((args) => args.at(-1).replaceAll("{i}", "3").replaceAll("{n}", "5"));
  write(join(root, "p-areas", jobId("a", 3), "meta.json"), [
    ran("rings-3of5", {
      ...killed,
      commits,
      inputs: { "costs.json": hash },
      in_result,
      command: ["bash", "-c", script],
    }),
  ]);
  const rerun = () =>
    spawnSync(
      process.execPath,
      [
        tool,
        "rerun-shard",
        "p",
        commits.base,
        commits.head,
        jobId("a", 3),
        "--owner",
        "o",
        "--results",
        root,
        "--dry",
      ],
      { encoding: "utf8", env: { ...process.env, HOME: home } },
    );
  try {
    assert.match(script, /--shard 3\/5 --split /u);
    assert.equal(rerun().status, 2);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, text.replace("{}", '{"rings":{}}'));
    assert.match(rerun().stderr, /was split by the costs file/u);
    writeFileSync(file, text);
    const again = rerun();
    assert.equal(again.status, 0, again.stderr);
    const args = dryJob(again.stdout);
    assert.equal(args[args.indexOf("--in") + 1], `costs.json=${file}`);
    assert.equal(args.at(-1), `: replaces ${jobId("a", 3)}; ${script}`);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
