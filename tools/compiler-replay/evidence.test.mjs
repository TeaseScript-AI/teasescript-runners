import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  mkdirSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { filesOf, inputOf } from "../../tests/families/packages.mjs";
import { FIRST_RUN_MEM } from "./common.mjs";
import { dryJobs, ROOT, standInQueue, tool } from "./test-fixtures.mjs";

const MODE_NAMES = ["forward", "reversed", "forward, unshared", "reversed, unshared"];

/** A commit that holds a `.nvmrc` naming `node` alone, in this checkout's object store. */
function nodeCommit(node) {
  const git = (args, input) => {
    const author = { name: "test", email: "test@invalid" };
    const env = Object.fromEntries(
      ["AUTHOR", "COMMITTER"].flatMap((of) => [
        [`GIT_${of}_NAME`, author.name],
        [`GIT_${of}_EMAIL`, author.email],
      ]),
    );
    const ran = spawnSync("git", args, {
      cwd: ROOT,
      encoding: "utf8",
      input,
      env: { ...process.env, ...env },
    });
    assert.equal(ran.status, 0, ran.stderr);
    return ran.stdout.trim();
  };
  const blob = git(["hash-object", "-w", "--stdin"], `${node}\n`);
  const tree = git(["mktree"], `100644 blob ${blob}\t.nvmrc\n`);
  return git(["commit-tree", tree, "-m", `Node ${node}`]);
}

test("evidence queues the plan job, then the set under that plan with its owed job, each package folder as data, and the checks against the base, alone where neither the set nor a package is asked; it refuses an area and a test file not compiled, and records the packages' owed list", () => {
  const bin = mkdtempSync(join(tmpdir(), "compiler-replay-bin-"));
  const home = realpathSync(mkdtempSync(join(tmpdir(), "compiler-replay-home-")));
  const calls = standInQueue(bin, "11111111111111", { distinct: true });
  const folder = join(home, "work", "k packages");
  for (const name of ["one", "two words", "three"]) {
    mkdirSync(join(folder, name), { recursive: true });
    writeFileSync(join(folder, name, "main.tease"), `say ${name}\n`);
  }
  const head = spawnSync("git", ["rev-parse", "HEAD"], {
    cwd: ROOT,
    encoding: "utf8",
  }).stdout.trim();
  const env = {
    ...process.env,
    CASES_JSON: "/w/evidence/cases.json",
    PATH: `${bin}:${process.env.PATH}`,
    HOME: home,
    SX_ASK_SET: join(home, "converted-set"),
  };
  const run = (...args) =>
    spawnSync(process.execPath, [tool, "evidence", ...args], { encoding: "utf8", env });
  const unsetCases = (...args) =>
    spawnSync(process.execPath, [tool, "evidence", ...args], {
      encoding: "utf8",
      env: Object.fromEntries(Object.entries(env).filter(([key]) => key !== "CASES_JSON")),
    });
  try {
    // (an area is refused, naming where it is read)
    const area = run(head, head, "--owner", "o", "--areas", "set,copies");
    assert.equal(area.status, 2);
    assert.match(area.stderr, /--areas copies: .*\bcollect\b/u);
    // (a test file not compiled is refused before anything is queued, a `.ts` one naming its `dist/` file)
    for (const [file, why] of [
      [
        "tests/a.test.ts",
        /--tests tests\/a\.test\.ts: give a compiled test file, dist\/….js, here dist\/tests\/a\.test\.js\n/u,
      ],
      ["tools/a.test.mjs", /--tests tools\/a\.test\.mjs: give a compiled test file, dist\/….js\n/u],
      [
        "dist/../tools/a.test.js",
        /--tests dist\/\.\.\/tools\/a\.test\.js: give a compiled test file, dist\/….js\n/u,
      ],
      [
        "dist/tests/a.test.ts",
        /--tests dist\/tests\/a\.test\.ts: give a compiled test file, dist\/….js, here dist\/tests\/a\.test\.js\n/u,
      ],
    ]) {
      const refused = run(
        head,
        head,
        "--owner",
        "o",
        "--campaign",
        "t",
        "--tests",
        `dist/b.test.js,${file}`,
      );
      assert.equal(refused.status, 2);
      assert.match(refused.stderr, why);
      assert.equal(existsSync(join(home, "work", "replay-evidence", "t.json")), false);
    }
    // (no set and no package: the checks job alone, which needs no CASES_JSON)
    const alone = unsetCases(head, head, "--owner", "o", "--areas", "", "--dry");
    assert.equal(alone.status, 0, alone.stderr);
    assert.deepEqual(
      dryJobs(alone.stdout).map((args) => args[args.indexOf("--name") + 1]),
      ["checks"],
    );
    // (each job at the level asked, a landing's; without one, at its campaign's: #7818)
    const all = ["--owner", "o", "--campaign", "l", "--packages", folder, "--package-shards", "2"];
    for (const [level, said] of [
      [["--priority", "landing"], " at landing"],
      [[], ""],
    ]) {
      const { stdout } = run(head, head, ...all, "--two-trees", "--dry", ...level);
      const jobs = { plan: 1, set: 16, owed: 1, packages: 2, checks: 1 };
      const counted = Object.entries(jobs).map(([part, n]) => `l-${part} ${n}${said}`);
      assert.ok(stdout.includes(`dry, nothing queued: ${counted.join(", ")}\n`), stdout);
      for (const args of dryJobs(stdout))
        assert.deepEqual(args.slice(1, 1 + level.length), level, args.join(" "));
    }
    // (the packages without the checks job; refused where a test file or nothing else is asked, #7843)
    const bare = ["--owner", "o", "--areas", "", "--no-checks", "--dry"];
    writeFileSync(env.SX_ASK_SET, `${folder}\n`);
    const packaged = run(head, head, ...bare, "--packages", "current", "--package-shards", "1");
    const [only, ...more] = dryJobs(packaged.stdout);
    assert.deepEqual([only.includes("packages-0of1"), more], [true, []]);
    // (which the run says is the current set, with what it owes, before it counts its jobs, #9671)
    const says = `packages: ${folder} (owed 3 of 3 listed); k packages is the current set of the converted Teases\njobs: 1\n`;
    assert.ok(packaged.stdout.includes(says), packaged.stdout);
    assert.ok(only.at(-1).includes(`--root '${folder}'`));
    for (const [given, why] of [
      [[], /--no-checks without the set or a package asks for nothing/u],
      [["--packages", folder, "--tests", "dist/a.test.js"], /--tests run in the checks job/u],
    ]) {
      const refused = run(head, head, ...bare, ...given);
      assert.equal(refused.status, 2);
      assert.match(refused.stderr, why);
    }
    // (the set without CASES_JSON: refused before its manifest is claimed or anything queued, #3207)
    const unset = unsetCases(head, head, "--owner", "o", "--campaign", "u");
    assert.equal(unset.status, 2);
    assert.match(unset.stderr, /CASES_JSON is unset/u);
    assert.equal(existsSync(join(home, "work", "replay-evidence", "u.json")), false);
    assert.equal(existsSync(join(bin, "calls.jsonl")), false);
    const queued = run(
      "HEAD",
      head,
      "--owner",
      "o",
      "--campaign",
      "p",
      "--packages",
      folder,
      "--package-shards",
      "2",
      "--tests",
      "dist/plan=<plan id>.test.js",
      "--priority",
      "landing",
    );
    assert.equal(queued.status, 0, queued.stderr);
    const [planned, batch] = calls();
    assert.deepEqual(planned.args.slice(0, 3), ["submit", "--priority", "landing"]);
    assert.ok(batch.lines.every((line) => line.startsWith("'--priority' 'landing' '--name' ")));
    assert.equal(planned.args[planned.args.indexOf("--campaign") + 1], "p-plan");
    assert.match(planned.args.at(-1), /tests\/families\/plan\.mjs" .* --set 16 /u);
    const planId = "11111111000000";
    const names = batch.lines.map((line) => /'--name' '([^']+)'/.exec(line)[1]);
    for (const line of batch.lines.filter((each) => each.includes("'set-")))
      assert.ok(line.includes(`'--in-result' 'plan=${planId}'`), line);
    assert.deepEqual(names, [
      ...Array.from({ length: 16 }, (_, i) => `set-${i}of16`),
      "owed-set",
      "packages-0of2",
      "packages-1of2",
      "checks",
    ]);
    // (the owed job lists the set with its own trees and corpus, at its shard count, as a run selects)
    const owed = batch.lines.find((line) => line.includes("'owed-set'"));
    assert.ok(
      owed.includes("corpus --shard 0/16 --owed") &&
        owed.includes(`base=${head}`) &&
        owed.includes("'--data' '/w/evidence/cases.json'") &&
        owed.includes("'export CASES_JSON='\\''/w/evidence/cases.json'\\''; node "),
      owed,
    );
    const pack = batch.lines.find((line) => line.includes("'packages-0of2'"));
    assert.ok(
      pack.includes(`'--data' '${folder}'`) && pack.includes("--timeout 3600 --memory 6500"),
      pack,
    );
    const checks = batch.lines.find((line) => line.includes("'checks'"));
    assert.ok(
      checks.includes(`--checkout' '${head}'`) &&
        checks.includes("'--rebuild' 'check-changed builds TypeScript for its tests'") &&
        checks.includes(`check-changed.mjs --base ${head}`) &&
        checks.includes("dist/plan=<plan id>.test.js"),
      checks,
    );
    // (the queue sizes the owed job by its own runs, and a first one fits any of its estimates)
    assert.ok(!owed.includes("'--mem'"), owed);
    assert.ok(pack.includes(`'--mem' '${FIRST_RUN_MEM.packages}'`), pack);
    assert.ok(checks.includes(`'--mem' '${FIRST_RUN_MEM.checks}'`), checks);
    // (the checks job, run as the queue runs it, its steps' tools standing in: its first line the checkout it ran in
    // and the base it resolved there, which the report binds to the manifest's; packages alone need no CASES_JSON)
    const dry = unsetCases(
      head,
      head,
      "--owner",
      "o",
      "--campaign",
      "d",
      "--areas",
      "",
      "--packages",
      folder,
      "--dry",
    );
    const dryRun = dryJobs(dry.stdout);
    const job = dryRun.find((args) => args.includes("checks"));
    // (each stand-in records that it ran, so that a real step that also returns 0 cannot pass for it)
    const steps = join(bin, "steps");
    mkdirSync(steps);
    const stood = join(steps, "ran");
    writeFileSync(join(steps, "node"), `#!/bin/sh\nprintf '%s\\n' "$*" >> '${stood}'\nexit 0\n`, {
      mode: 0o755,
    });
    const out = join(home, "out");
    mkdirSync(out);
    // (no socket for stdin: with one, a `bash -c` at shell level 1 reads `~/.bashrc`, which can put another `node` first)
    const ran = spawnSync("bash", ["-c", job.at(-1)], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env, PATH: `${steps}:${process.env.PATH}`, SX_CHECKOUT: ROOT, SX_OUT: out },
    });
    assert.equal(ran.status, 0, ran.stderr);
    assert.deepEqual(
      readFileSync(join(out, "checks.jsonl"), "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line)),
      [
        { observed: { head, base: head } },
        { step: "check-changed", status: 0 },
        { step: "pin-suites", status: 0 },
      ],
    );
    assert.deepEqual(readFileSync(stood, "utf8").trim().split("\n"), [
      `tools/check-changed.mjs --base ${head}`,
      `tools/repository-checks/pin-suites.mjs --base ${head} --run`,
    ]);
    // (a failing step hides none after it: each runs and is recorded, and the job exits with the first failure's status)
    writeFileSync(
      join(steps, "node"),
      `#!/bin/sh\nprintf '%s\\n' "$*" >> '${stood}'\ncase "$*" in *check-changed*) exit 3;; *) exit 5;; esac\n`,
    );
    writeFileSync(stood, "");
    const failed = spawnSync("bash", ["-c", job.at(-1)], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env, PATH: `${steps}:${process.env.PATH}`, SX_CHECKOUT: ROOT, SX_OUT: out },
    });
    assert.equal(failed.status, 3, failed.stderr);
    assert.deepEqual(
      readFileSync(join(out, "checks.jsonl"), "utf8")
        .trim()
        .split("\n")
        .slice(1)
        .map((line) => JSON.parse(line)),
      [
        { step: "check-changed", status: 3 },
        { step: "pin-suites", status: 5 },
      ],
    );
    assert.equal(readFileSync(stood, "utf8").trim().split("\n").length, 2);
    // (a package shard that ended 1 with its summary and none incomplete is a result, 0; one incomplete keeps the 1;
    // its last step, the head's, keeps the packages' messages, and its own failure is not the shard's, Q-833)
    const packages = dryRun.find((args) => args.includes("packages-0of16"));
    const step = join(home, "tree", "tools", "compiler-replay", "package-messages.mjs");
    const entry = join(home, "tree", "tools", "compiler-replay.mjs");
    mkdirSync(join(home, "tree", "tools", "compiler-replay"), { recursive: true });
    writeFileSync(step, "");
    writeFileSync(
      join(steps, "node"),
      `#!/bin/sh\ncase "$1" in -e) exec '${process.execPath}' "$@" ;; '${entry}') printf '%s\\n' "$@"; exit 5 ;; esac\n` +
        `printf '%s\\n' "$LAST"\nexit 1\n`,
    );
    const ended = (incomplete) =>
      spawnSync("bash", ["-c", packages.at(-1)], {
        stdio: "ignore",
        env: {
          ...process.env,
          PATH: `${steps}:${process.env.PATH}`,
          SX_OUT: out,
          // (the job's limit: its last step ends in time to leave the shard its result)
          SX_TIMEOUT: "2000",
          SX_TREE_base: "/b",
          SX_TREE_head: join(home, "tree"),
          LAST: JSON.stringify({
            packages: "0/16",
            sources: 2,
            differing: 1,
            incomplete,
            timeout: 3600,
            memory: 6500,
          }),
        },
      }).status;
    assert.deepEqual([ended(0), ended(1)], [0, 1]);
    const asked = readFileSync(join(out, "messages.jsonl"), "utf8").trimEnd().split("\n");
    const within = Number(asked.pop());
    assert.ok(within > 1000 && within <= 1100, `${within}`);
    assert.equal(
      asked.join("\n"),
      `${entry}\npackage-messages\n${out}/packages.jsonl\n--root\n${folder}\n--tree\nbase=/b\n--tree\nhead=${home}/tree\n` +
        "--timeout\n3600\n--memory\n6500\n--within",
    );
    rmSync(step);
    rmSync(join(out, "messages.jsonl"));
    assert.deepEqual([ended(0), existsSync(join(out, "messages.jsonl"))], [0, false]);
    const recorded = JSON.parse(
      readFileSync(join(home, "work", "replay-evidence", "p.json"), "utf8"),
    );
    assert.deepEqual([recorded.base, recorded.set, recorded.packages], [head, true, [folder]]);
    // (the packages' owed list: each package once, sorted by name, its shard by index, and their count apart)
    const id = (name) => JSON.stringify([0, name]);
    assert.deepEqual(recorded.owed, [
      {
        owed: {
          part: "packages",
          listed: 3,
          modes: MODE_NAMES,
          sources: [id("one"), id("three"), id("two words")],
        },
      },
      { shard: { at: "0/2", sources: [id("one"), id("two words")] } },
      { shard: { at: "1/2", sources: [id("three")] } },
      { end: { shards: 2, sources: 3 } },
    ]);
    // (every job it queued, by the id the queue gave it, and each package's input as submitted)
    assert.deepEqual(
      recorded.jobs.map((j) => [j.id, j.name, j.part]),
      [
        [planId, "plan", "plan"],
        ...names.map((name, i) => [
          `1111111101${i.toString(16).padStart(4, "0")}`,
          name,
          name.startsWith("set-")
            ? "set"
            : name === "owed-set"
              ? "owed"
              : name === "checks"
                ? "checks"
                : "packages",
        ]),
      ],
    );
    assert.deepEqual(recorded.inputs.packages, {
      [id("one")]: inputOf(filesOf(join(folder, "one"))),
      [id("three")]: inputOf(filesOf(join(folder, "three"))),
      [id("two words")]: inputOf(filesOf(join(folder, "two words"))),
    });
    assert.equal(recorded.inputs.corpus, env.CASES_JSON);
    // (a prefix is one submission: a second under it is refused, its manifest and the queue untouched)
    const again = run(head, head, "--owner", "o", "--campaign", "p", "--packages", folder);
    assert.equal(again.status, 2);
    assert.match(again.stderr, /p names a run already/);
    assert.equal(calls().length, 2);
    assert.deepEqual(
      JSON.parse(readFileSync(join(home, "work", "replay-evidence", "p.json"), "utf8")),
      recorded,
    );
  } finally {
    rmSync(bin, { recursive: true, force: true });
    rmSync(home, { recursive: true, force: true });
  }
});

test("evidence records the Node each job runs under where the two trees name another: the base's for a job on both, as the queue takes it, and the head's for the checks, which ask the queue for it (#7821)", () => {
  const bin = mkdtempSync(join(tmpdir(), "compiler-replay-bin-"));
  const home = mkdtempSync(join(tmpdir(), "compiler-replay-home-"));
  const calls = standInQueue(bin, "11111111111111", { distinct: true });
  const folder = join(home, "packages");
  mkdirSync(join(folder, "one"), { recursive: true });
  writeFileSync(join(folder, "one", "main.tease"), "say one\n");
  const env = { ...process.env, PATH: `${bin}:${process.env.PATH}`, HOME: home };
  try {
    const [older, newer] = ["24.18.0", "26.13.0"].map(nodeCommit);
    for (const [campaign, trees, both, checks] of [
      ["up", [older, newer], "24", "26"],
      ["down", [newer, older], "26", "24"],
    ]) {
      const asked = ["--areas", "", "--packages", folder, "--package-shards", "1", "--two-trees"];
      const args = ["evidence", ...trees, "--owner", "o", "--campaign", campaign, ...asked];
      const ran = spawnSync(process.execPath, [tool, ...args], { encoding: "utf8", env });
      assert.equal(ran.status, 0, ran.stderr);
      const { jobs } = JSON.parse(
        readFileSync(join(home, "work", "replay-evidence", `${campaign}.json`), "utf8"),
      );
      assert.deepEqual(
        jobs.map(({ part, node }) => [part, node]),
        [
          ["packages", both],
          ["checks", checks],
        ],
      );
      const [onTrees, onHead] = calls().at(-1).lines;
      // (the queue takes the Node of a job's first commit, the base, where it is asked none)
      assert.ok(!onTrees.includes("'--node'"), onTrees);
      assert.match(onTrees, new RegExp(`^(?:(?!'--commit').)*'--commit' 'base=${trees[0]}'`, "u"));
      assert.ok(onHead.includes(`'--node' '${checks}'`), onHead);
    }
  } finally {
    rmSync(bin, { recursive: true, force: true });
    rmSync(home, { recursive: true, force: true });
  }
});
