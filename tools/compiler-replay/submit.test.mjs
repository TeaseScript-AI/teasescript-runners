import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { test } from "node:test";
import { cappedRun, planBins } from "../../tests/families/baselines.mjs";
import {
  SIZE_CAP,
  generatorsOf,
  placeOf,
  placesOf,
  sizeOf,
  sourceKey,
} from "../../tests/families/sources.mjs";
import { isolateGit } from "../fixture-git.mjs";
import { FIRST_RUN_MEM, areasOf, baselineNameOf } from "./common.mjs";
import { scriptOf, shardsIn, wordsIn } from "./results.mjs";
import { areasApart, batchOf, splitOf, submissions } from "./submit.mjs";
import {
  CASES_FILE,
  dryJob,
  dryJobs,
  headCommit,
  headStore,
  ROOT,
  framed,
  jobId,
  killed,
  ran,
  standInQueue,
  tool,
  write,
} from "./test-fixtures.mjs";

isolateGit();

/** The shards' names and scripts in the job `args` of several (`bundles.mjs`). */
const shardsOfJob = (args) =>
  shardsIn({ id: "j", out: "o", record: { command: args.slice(args.indexOf("--") + 1) } }).map(
    ({ name, record }) => ({ name, script: scriptOf(record) }),
  );

test("submit queues the set and every area in 16 shards, the fixture by its folder, copies at 6,144 MB, an area job without --full-sizes by default and with it for a stored replay (#3280)", () => {
  const areas = areasOf(ROOT);
  assert.ok(areas.some((a) => a.name === "fixture" && a.folder === "tools/corpus/fixture"));
  assert.ok(areas.some((a) => a.name === "copies" && a.folder === "tests/families/copies"));
  const [set, ...rest] = submissions("b".repeat(40), "h".repeat(40), {
    owner: "o",
    prefix: "p",
    plan: jobId("f", 0),
    cases: CASES_FILE,
  });
  assert.equal(set[set.indexOf("--campaign") + 1], "p-set");
  // (the caller's cases file, as --data and in the job's CASES_JSON: #3207)
  assert.equal(set[set.indexOf("--data") + 1], CASES_FILE);
  assert.match(set.at(-1), /CASES_JSON='\/w\/cases\.json'/u);
  assert.match(
    set.at(-1),
    /plans\.mjs" "\$SX_TREE_base" "\$SX_TREE_head" corpus --shard \{i\}\/\{n\}/u,
  );
  assert.equal(rest.length, areas.length);
  for (const args of [set, ...rest]) assert.equal(args[args.indexOf("--shards") + 1], "16");
  const command = (name) => rest.find((args) => args[1] === `${name}-{i}of{n}`);
  assert.match(
    command("fixture").at(-1),
    /run\.mjs "\$SX_TREE_head\/tools\/corpus\/fixture" "\$SX_TREE_base"/u,
  );
  assert.match(command("copies").at(-1), / --memory 6144 /u);
  assert.doesNotMatch(command("joins").at(-1), /--memory|--full-sizes/u);
  // (against the base's stored runs: the baseline's heap, the head tree alone)
  const stored = submissions("b".repeat(40), "h".repeat(40), {
    owner: "o",
    prefix: "p",
    plan: jobId("f", 0),
    baseline: true,
    baseSrc: "s",
  });
  const copies = stored.find((args) => args[1] === "copies-{i}of{n}");
  assert.equal(copies[copies.indexOf("--needs-baseline") + 1], "b".repeat(40));
  // (the base's tree too, for the facts step)
  assert.ok(copies.join(" ").includes(` --commit base=${"b".repeat(40)} `), copies.join(" "));
  assert.match(copies.at(-1), /"\$SX_TREE_head" --baseline "\$HOME\/work\/baselines\/s\/copies"/u);
  assert.doesNotMatch(copies.at(-1), /--memory|SX_TREE_base|--store/u);
  // (a stored replay: the head side stored too, by the base baseline's PLAN shards, never by recorded seconds)
  const kept = submissions("b".repeat(40), "h".repeat(40), {
    owner: "o",
    prefix: "p",
    plan: jobId("f", 0),
    baseline: true,
    baseSrc: "s",
    split: { file: "costs.json", areas: { copies: { count: 5, seconds: [] } } },
    stored: { seed: "11181700000000", shards: { copies: 64 } },
    full: true,
  });
  const storedCopies = kept.find((args) => args[1] === "copies-{i}of{n}");
  assert.match(storedCopies.at(-1), / --full-sizes /u);
  assert.match(storedCopies.at(-1), / --store "\$SX_OUT\/head-store" --shard \{i\}\/\{n\}/u);
  assert.doesNotMatch(storedCopies.at(-1), /--split/u);
  assert.equal(storedCopies[storedCopies.indexOf("--shards") + 1], "64");
  assert.equal(storedCopies[storedCopies.indexOf("--in-result") + 1], "seed=11181700000000");
});

test("submit queues the plan job, then every shard in one batch that reads its plan, and prints each shard's id the queue returns", () => {
  const bin = mkdtempSync(join(tmpdir(), "compiler-replay-bin-"));
  const calls = standInQueue(bin);
  try {
    // (CASES_JSON unset, not / and parts of A-Za-z0-9._- none empty or starting with . or -, or a link here: refused,
    // nothing queued, #3207)
    const link = join(bin, "cases.json");
    symlinkSync(join(bin, "sx-job"), link);
    for (const given of [
      undefined,
      "",
      "w/cases.json",
      "/w/./a.json",
      "/w/x/../a.json",
      "/w//a.json",
      "/w/a/",
      "/w/{i}.json",
      "/w/a b.json",
      "/w/a\nb.json",
      "/w/a\u2028b.json",
      "/w/a'b.json",
      "/w/..x/a.json",
      "/w/-a.json",
      link,
    ]) {
      const refused = spawnSync(
        process.execPath,
        [tool, "submit", "b".repeat(40), headCommit(), "--owner", "o"],
        {
          encoding: "utf8",
          env: Object.fromEntries(
            Object.entries({
              ...process.env,
              CASES_JSON: given,
              PATH: `${bin}:${process.env.PATH}`,
              HOME: "/h",
            })
              // (undefined: the key absent, not empty)
              .filter(([, value]) => value !== undefined),
          ),
        },
      );
      assert.equal(refused.status, 2, given ?? "CASES_JSON absent");
      assert.match(
        refused.stderr,
        // (unset, the refusal names the corpus's cases file where it stands under the caller's home)
        given === undefined
          ? /^compiler-replay: CASES_JSON is unset: set it to the corpus's cases file, \/h\/work\/evidence\/replay-corpus\/cases\.json \(tests\/families\/README\.md\)/mu
          : given === link
            ? /^compiler-replay: CASES_JSON is .*, a symbolic link/mu
            : /^compiler-replay: CASES_JSON is /mu,
        given ?? "CASES_JSON absent",
      );
    }
    assert.equal(existsSync(join(bin, "calls.jsonl")), false);
    const run = spawnSync(
      process.execPath,
      [
        tool,
        "submit",
        "b".repeat(40),
        headCommit(),
        "--owner",
        "o",
        "--campaign",
        "p",
        "--priority",
        "background",
      ],
      {
        encoding: "utf8",
        env: { ...process.env, CASES_JSON: CASES_FILE, PATH: `${bin}:${process.env.PATH}` },
      },
    );
    assert.equal(run.status, 0, run.stderr);
    const [plan, batch, ...more] = calls();
    assert.deepEqual(
      [plan.args.slice(0, 3), batch.args[0], more.length],
      [["submit", "--priority", "background"], "submit-batch", 0],
    );
    assert.ok(batch.lines.every((line) => line.startsWith("'--priority' 'background' ")));
    assert.ok(
      batch.lines.every(
        (line) =>
          line.includes("'--in-result' 'plan=11111111111111'") &&
          line.includes('--plan "$SX_IN/plan/out/plan.json"'),
      ),
    );
    assert.equal(batch.lines.length, 16 * (1 + areasOf(ROOT).length));
    // (each line one shard's own submission, its index written in, shell-quoted)
    assert.match(batch.lines[0], /^'--priority' 'background' '--name' 'set-0of16' /u);
    assert.ok(batch.lines.every((line) => !line.includes("--shards") && !line.includes("{i}")));
    assert.equal(
      run.stdout.split("\n").filter((line) => line === "11111111111111").length,
      batch.lines.length,
    );
    // (the count of jobs, printed before the batch is queued)
    const printed = run.stdout.split("\n");
    const total = printed.indexOf(`jobs: ${batch.lines.length} in one batch`);
    assert.ok(total !== -1 && total < printed.indexOf("11111111111111"), run.stdout);
  } finally {
    rmSync(bin, { recursive: true, force: true });
  }
});

test("submit refuses a build's case file as CASES_JSON before the queue, naming the corpus's file and probe.mjs, and takes a file of the corpus's shape (#5319)", () => {
  const bin = mkdtempSync(join(tmpdir(), "compiler-replay-bin-"));
  const calls = standInQueue(bin);
  try {
    const submit = (cases) =>
      spawnSync(
        process.execPath,
        [tool, "submit", "b".repeat(40), headCommit(), "--owner", "o", "--campaign", "p"],
        {
          encoding: "utf8",
          env: { ...process.env, CASES_JSON: cases, PATH: `${bin}:${process.env.PATH}` },
        },
      );
    // (a build's own case file, as probe.mjs --route --run --cases plays it: rows of { name, source })
    const build = join(bin, "build-cases.json");
    writeFileSync(build, JSON.stringify([{ name: "unread", source: 'say "done"\nexit\n' }]));
    const refused = submit(build);
    assert.equal(refused.status, 2, refused.stderr);
    assert.match(
      refused.stderr,
      /^compiler-replay: CASES_JSON is \S+build-cases\.json, not the corpus's cases file \(a JSON array of \{ name, files: \[\{ path, source \}\] \}, the set corpus of tests\/families\/README\.md\): case 0 \("unread"\) has no files of \{ path, source \}\. A build case file goes to node tools\/probe\.mjs --route --run --cases /mu,
    );
    assert.equal(existsSync(join(bin, "calls.jsonl")), false);
    // (a file read here that is no JSON, holds no case, or whose case has no name: refused alike, each named)
    for (const [text, why] of [
      ['[{"name":"truncated","files":[', /: it is no JSON \(/u],
      ["[]", /: it holds no case\. /u],
      ['[{"files":[{"path":"main.tease","source":"exit"}]}]', /: case 0 has no name\. /u],
    ]) {
      writeFileSync(build, text);
      const wrong = submit(build);
      assert.equal(wrong.status, 2, `${text}: ${wrong.stderr}`);
      assert.match(
        wrong.stderr,
        /^compiler-replay: CASES_JSON is \S+, not the corpus's cases file /mu,
        text,
      );
      assert.match(wrong.stderr, why, text);
      assert.equal(existsSync(join(bin, "calls.jsonl")), false, text);
    }
    // (the corpus's shape, a project of two files among them)
    const corpus = join(bin, "corpus-cases.json");
    writeFileSync(
      corpus,
      JSON.stringify([
        { name: "one", files: [{ path: "main.tease", source: "exit\n" }] },
        {
          name: "two",
          files: [
            { path: "main.tease", source: 'call "b.tease"\nexit\n' },
            { path: "b.tease", source: "return\n" },
          ],
        },
      ]),
    );
    const run = submit(corpus);
    assert.equal(run.status, 0, run.stderr);
    assert.equal(calls()[0].args[calls()[0].args.indexOf("--data") + 1], corpus);
  } finally {
    rmSync(bin, { recursive: true, force: true });
  }
});

test("submit reads a store of the base that holds the sizes asked by itself, as --baseline does, else runs both trees, as --two-trees does, by sx-fill's exit status, and says first which and why; a store it cannot read, and --baseline without a store or --fill, are refused before it queues anything (#7764)", async () => {
  const bin = mkdtempSync(join(tmpdir(), "compiler-replay-store-"));
  const executable = (name, text) => {
    writeFileSync(join(bin, name), `#!/bin/sh\n${text}\n`);
    chmodSync(join(bin, name), 0o755);
  };
  try {
    // (each stand-in ends as sx-fill baseline-status does, 0 where a store meets the need; its words say otherwise)
    executable("full", 'echo "complete, capped at 256"');
    executable("capped", 'echo "words for people"; [ "$3" = --capped ]');
    executable("none", 'echo "complete"; echo "more"; exit 1');
    const calls = standInQueue(bin);
    const commit = headCommit();
    const submit = (store, head, ...given) =>
      spawnSync(process.execPath, [tool, "submit", commit, head, "--owner", "o", ...given], {
        encoding: "utf8",
        env: {
          ...process.env,
          CASES_JSON: CASES_FILE,
          HOME: bin,
          PATH: `${bin}:${process.env.PATH}`,
          SX_FILL: join(bin, store),
        },
      });
    // (what a submit queued, and its first line)
    let before = 0;
    const queued = (store, ...given) => {
      const run = submit(store, commit, ...given);
      assert.equal(run.status, 0, `${store} ${given}: ${run.stderr}`);
      const made = calls().slice(before);
      before += made.length;
      return [run.stderr, made.map(({ args, lines }) => (lines.length > 0 ? lines : args))];
    };
    const src = baselineNameOf(commit);
    // (no earlier run of the base either, `base-records.test.mjs`)
    const unread = "running both trees for the set: no earlier run of the base fits\n";
    const reading = (kind, left) =>
      `reading the base's ${kind} store (${src}) instead of running the base's areas again; --two-trees runs both trees. It leaves ${left}\n${unread}`;
    const daily =
      "copies' heap shards and the runs tests/families/daily-runs.json names to the daily run, and, as --two-trees does, sizes above 256";
    const [given, stored] = queued("full", "--baseline");
    const [filling, storedFull] = queued("capped", "--baseline", "--full-sizes", "--fill");
    const [asked, both] = queued("full", "--two-trees");
    assert.deepEqual([given, asked], [reading("full", daily), "running both trees: --two-trees\n"]);
    // (a baseline's shards, `shardsOf`: 64 of copies, 16 of each other area)
    const cost = `the area jobs wait for a full fill, ${64 + 16 * (areasOf(ROOT).length - 1)} shards of the base, which the queue starts unless one runs`;
    assert.equal(
      filling,
      `no full store of the base is confirmed (exit 1 of sx-fill baseline-status: words for people): ${cost}\n${unread}`,
    );
    assert.ok(JSON.stringify(stored).includes("--needs-baseline"));
    assert.ok(!JSON.stringify(both).includes("--needs-baseline"));
    assert.deepEqual(queued("capped"), [reading("capped", daily), stored]);
    assert.deepEqual(queued("full", "--full-sizes"), [
      reading("full", "nothing to the daily run"),
      storedFull,
    ]);
    assert.deepEqual(queued("none"), [
      `running both trees for the areas: no store of the base is confirmed (exit 1 of sx-fill baseline-status: complete)\n${unread}`,
      both,
    ]);
    const [unanswered, bothToo] = queued("no-such-tool");
    assert.match(
      unanswered,
      /^running both trees for the areas: .*\(no answer from sx-fill .*ENOENT\)$/mu,
    );
    assert.deepEqual(bothToo, both);
    const [every, bothFull] = queued("capped", "--full-sizes");
    assert.match(
      every,
      /^running both trees for the areas: no full store of the base is confirmed \(/u,
    );
    assert.ok(!JSON.stringify(bothFull).includes("--needs-baseline"));
    const dry = submit("capped", commit, "--dry");
    assert.deepEqual([dry.status, dry.stderr], [0, reading("capped", daily)]);
    // (a summary: each campaign's count, one command and the file with all of them, #7451)
    const planned = dryJobs(dry.stdout);
    const inCampaign = (name) => planned.filter((args) => args.includes(name)).length;
    const prefix = `replay-${commit.slice(0, 9)}`;
    assert.equal(inCampaign(`${prefix}-set`), 16);
    assert.match(
      dry.stdout,
      new RegExp(
        `^dry, nothing queued: ${prefix}-head-seed 1, ${prefix}-plan 1, ${prefix}-set 16, ${prefix}-areas ${inCampaign(`${prefix}-areas`)}\\nthe last of them: sx-job submit '--name' `,
        "mu",
      ),
    );
    assert.ok(dry.stdout.length < 6000, `${dry.stdout.length} characters`);
    const unready = submit("none", commit, "--baseline", "--dry");
    assert.equal(unready.status, 0, unready.stderr);
    assert.match(unready.stderr, /^refused without --dry: no store of the base is confirmed /u);
    dryJobs(unready.stdout);
    // (refused: a head whose tests/families/ is not this checkout's; both options; --baseline without a store of the
    // sizes asked; an unpacked copy of the store that plans rings in one shard, as headStore writes it)
    const git = (...args) =>
      spawnSync("git", ["-C", ROOT, "-c", "user.name=t", "-c", "user.email=t@t", ...args], {
        encoding: "utf8",
        env: { ...process.env, GIT_INDEX_FILE: join(bin, "index") },
      }).stdout.trim();
    git("read-tree", commit);
    git("rm", "-q", "--cached", "tests/families/README.md");
    const other = git("commit-tree", git("write-tree"), "-p", commit, "-m", "probe");
    const baselines = join(bin, "work", "baselines");
    mkdirSync(baselines, { recursive: true });
    await headStore(baselines, src, "rings", [
      { generator: "z", source: "s0.0", key: sourceKey({ files: [], globals: [] }), runs: {} },
    ]);
    const unfilled = `${cost}. Nothing queued: give --two-trees instead, or --fill beside --baseline`;
    for (const [store, head, given, why] of [
      ["capped", other, [], ["README.md is not in it): run from", "or give --two-trees"]],
      ["capped", commit, ["--two-trees", "--baseline"], ["--two-trees runs the base"]],
      ["none", commit, ["--baseline"], ["no store of the base", unfilled]],
      ["capped", commit, ["--baseline", "--full-sizes"], ["no full store of the base", unfilled]],
      ["capped", commit, [], ["plans rings (1, the seed 16)", "or give --two-trees"]],
    ]) {
      const run = submit(store, head, ...given);
      assert.equal(run.status, 2, `${given}: ${run.stdout}`);
      for (const part of why) assert.ok(run.stderr.includes(part), `${part}: ${run.stderr}`);
    }
    assert.equal(calls().length, before);
  } finally {
    rmSync(bin, { recursive: true, force: true });
  }
});

test("submit --baseline --computed compares the base's full store with the head's: no head seed, each area shard reading both and storing nothing, all of them in 8 jobs, the set alone at background; a store that is not full, or an option that stores or caps, is refused before it queues anything; rerun-shard reads both stores again; a landing's --github does so with the capped store that sx-fill landing takes on, else runs its areas", () => {
  const bin = mkdtempSync(join(tmpdir(), "compiler-replay-computed-"));
  try {
    const calls = standInQueue(bin);
    const head = headCommit();
    // (a base of other listed inputs, whatever this checkout's history holds)
    const git = (args, input) =>
      spawnSync("git", ["-C", ROOT, "-c", "user.name=t", "-c", "user.email=t@t", ...args], {
        encoding: "utf8",
        input,
        env: { ...process.env, GIT_INDEX_FILE: join(bin, "index") },
      }).stdout.trim();
    git(["read-tree", head]);
    const angle = git(["show", `${head}:src/angle.ts`]);
    const blob = git(["hash-object", "-w", "--stdin"], `${angle}\n// another input\n`);
    git(["update-index", "--cacheinfo", `100644,${blob},src/angle.ts`]);
    const base = git(["commit-tree", git(["write-tree"]), "-m", "a base of other inputs"]);
    // (as sx-fill baseline-status: 0 where the commit's full store is complete, here every commit's but NONE's)
    writeFileSync(
      join(bin, "sx-fill"),
      '#!/bin/sh\nif [ "$1" = landing ]; then echo "landing $2: $LANDING"; exit "$LANDING"; fi\n' +
        '[ "$2" != "$NONE" ] && [ $# = 2 ] && exit 0\necho "complete, capped at 256"; exit 1\n',
    );
    chmodSync(join(bin, "sx-fill"), 0o755);
    const step = (none, ...args) => stepAs(0, none, ...args);
    const stepAs = (landing, none, ...args) =>
      spawnSync(process.execPath, [tool, ...args, "--owner", "o"], {
        encoding: "utf8",
        env: {
          ...process.env,
          CASES_JSON: CASES_FILE,
          HOME: bin,
          LANDING: String(landing),
          NONE: none,
          PATH: `${bin}:${process.env.PATH}`,
          SX_FILL: join(bin, "sx-fill"),
        },
      });
    const from = (start, none, ...given) =>
      step(none, "submit", start, head, "--campaign", "c", "--baseline", "--computed", ...given);
    const submit = (none, ...given) => from(base, none, ...given);
    for (const [none, given, why] of [
      [
        base,
        [],
        `no full store of the base is confirmed (exit 1 of sx-fill baseline-status: complete, capped`,
      ],
      [head, [], `no full store of the head is confirmed (exit 1 of`],
      ["", ["--store"], "--computed compares two full stores"],
      ["", ["--capped"], "--computed compares two full stores"],
    ]) {
      const run = submit(none, ...given);
      assert.equal(run.status, 2, run.stdout);
      assert.ok(run.stderr.includes(why), run.stderr);
    }
    // (two commits whose stores share a folder: a worker holds one of them at a time, so a dry plan is refused too)
    const shared = from(head, "", "--dry");
    assert.equal(shared.status, 2, shared.stdout);
    assert.match(shared.stderr, /are one folder on a worker/u);
    assert.equal(existsSync(join(bin, "calls.jsonl")), false);
    const dry = submit("", "--dry");
    assert.equal(dry.status, 0, dry.stderr);
    const [baseSrc, headSrc] = [base, head].map((commit) => baselineNameOf(commit));
    assert.equal(
      dry.stdout.split("\n")[0],
      `areas: two finished stores compared, base ${baseSrc}, head ${headSrc}`,
    );
    const queued = dryJobs(dry.stdout);
    // (the daily run plans before its head's store is filled: a dry run plans all the same, and says what it would refuse)
    const early = submit(head, "--dry");
    assert.equal(early.status, 0, early.stderr);
    assert.match(early.stderr, /^refused without --dry: no full store of the head is confirmed/mu);
    assert.deepEqual(dryJobs(early.stdout), queued);
    const of = (args, option) => args[args.indexOf(option) + 1];
    const [plan, ...jobs] = queued;
    assert.equal(of(plan, "--campaign"), "c-plan");
    const [areas, set] = ["c-areas", "c-set"].map((campaign) =>
      jobs.filter((args) => of(args, "--campaign") === campaign),
    );
    // (as many area shards as the plan it queues has, dealt out over 8 jobs with a shard's own time)
    const planned = [...plan.at(-1).matchAll(/ --area \w+=(\d+)/gu)].map(([, n]) => Number(n));
    assert.equal(planned.length, areasOf(ROOT).length);
    const shards = areas.flatMap(shardsOfJob);
    const total = planned.reduce((a, b) => a + b);
    assert.deepEqual([new Set(shards.map(({ name }) => name)).size, shards.length], [total, total]);
    assert.deepEqual(
      areas.map((args) => [of(args, "--name"), args.includes("--class"), of(args, "--timeout")]),
      Array.from({ length: 8 }, (_, i) => [`areas-${i}of8`, false, "5h"]),
    );
    const sizes = areas.map((args) => shardsOfJob(args).length);
    assert.ok(Math.max(...sizes) - Math.min(...sizes) <= 1, sizes.join(" "));
    assert.equal(jobs.length, areas.length + set.length);
    for (const args of set) assert.equal(of(args, "--priority"), "background");
    for (const args of [plan, ...areas]) assert.ok(!args.includes("--priority"), args.join(" "));
    for (const args of areas) assert.equal(of(args, "--needs-baseline"), base);
    for (const { name: shard, script } of shards) {
      const name = shard.replace(/-\d+of\d+$/u, "");
      const stores = `--baseline "$HOME/work/baselines/${baseSrc}/${name}" --computed "$HOME/work/baselines/${headSrc}/${name}"`;
      assert.ok(script.includes(stores), script);
      assert.match(script, / --full-sizes /u);
      assert.doesNotMatch(script, /head-store|head-seed/u);
    }
    // (a job of it that a worker lost: one of its shards again, as a job of its own)
    const [lost] = areas;
    const { name, script } = shardsOfJob(lost)[1];
    write(join(bin, "jobs", "results", "o", "c-areas", jobId("a", 5), "meta.json"), [
      ran(of(lost, "--name"), {
        ...killed,
        commits: { head },
        in_result: { plan: "11111111111111" },
        command: lost.slice(lost.indexOf("--") + 1),
      }),
    ]);
    const again = (id) => step("", "rerun-shard", "c", base, head, id, "--baseline", "--dry");
    const rerun = again(`${jobId("a", 5)}/${name}`);
    assert.equal(rerun.status, 0, rerun.stderr);
    const alone = dryJob(rerun.stdout);
    assert.equal(alone.at(-1), `: replaces ${jobId("a", 5)}/${name}; ${script}`);
    assert.equal(of(alone, "--name"), name);
    const whole = again(jobId("a", 5));
    assert.equal(whole.status, 2);
    assert.match(whole.stderr, /ran several shards: name the one to run again/u);
    // (a landing's: the seed queued first, whose job sx-fill is asked with)
    const landing = (exit, unstored = head) => {
      rmSync(join(bin, "calls.jsonl"), { force: true });
      const capped = ["--baseline", "--store", "--capped", "--github"];
      const run = stepAs(exit, unstored, "submit", base, head, "--campaign", "l", ...capped);
      assert.equal(run.status, 0, run.stderr);
      const [seed, , batch] = calls();
      assert.ok(seed.args.includes("l-head-seed"), seed.args.join(" "));
      assert.ok(batch.lines.every((line) => line.startsWith("'--priority' 'landing' ")));
      const areas = batch.lines.map(wordsIn).filter((args) => args.includes("l-areas"));
      return { run, areas };
    };
    const there = landing(0);
    assert.match(there.run.stdout, /^landing 11111111111111: 0$/mu);
    assert.match(
      there.run.stdout,
      new RegExp(`^areas: the head's store ${headSrc} from GitHub`, "mu"),
    );
    const here = landing(3);
    assert.match(here.run.stdout, /^areas: run on our workers: landing 11111111111111: 3$/mu);
    // (the shards that run here each in a job of its own, compared in 8 light jobs)
    assert.equal(there.areas.length, 8);
    const compared = there.areas.flatMap(shardsOfJob);
    assert.deepEqual(
      compared.map(({ name }) => name).sort(),
      here.areas.map((args) => of(args, "--name")).sort(),
    );
    // (a head with a full store, which the capped comparison would refuse: not asked, its areas run here)
    const full = landing(0, "");
    assert.match(
      full.run.stdout,
      /^areas: run on our workers: the head has a full store already/mu,
    );
    assert.doesNotMatch(full.run.stdout, /landing 11111111111111/u);
    assert.deepEqual(full.areas, here.areas);
    const plain = step("", "submit", base, head, "--baseline", "--store", "--capped", "--dry");
    assert.match(plain.stdout, /^areas: run on our workers; landing-submit has GitHub's runners/mu);
    for (const args of there.areas) {
      assert.ok(args.join(" ").includes("--timeout 10m --class light "), args.join(" "));
      assert.ok(args.join(" ").includes(`--needs-baseline ${head} --capped `), args.join(" "));
      assert.doesNotMatch(args.join(" "), /head-store|seed=/u);
    }
    for (const { script } of compared) {
      assert.ok(script.includes(`--computed "$HOME/work/baselines/${headSrc}/`), script);
      assert.ok(script.includes(" --capped "), script);
    }
    for (const args of here.areas) {
      assert.ok(args.join(" ").includes(`--needs-baseline ${base} --capped `), args.join(" "));
      const script = args.at(-1);
      assert.ok(script.includes('--store "$SX_OUT/head-store"') && !script.includes("--computed"));
    }
    // (a lost rerun of its copies too, whose count the shard writes out: the same script again)
    const { script: command } = compared.find((shard) => shard.name === "copies-3of64");
    write(join(bin, "jobs", "results", "o", "l-areas", jobId("b", 5), "meta.json"), [
      ran("copies-3of64", {
        ...killed,
        commits: { head },
        in_result: { plan: "11111111111111" },
        command: ["bash", "-c", command],
      }),
    ]);
    const own = step("", "rerun-shard", "l", base, head, jobId("b", 5), "--baseline", "--dry");
    assert.equal(own.status, 0, own.stderr);
    assert.equal(dryJob(own.stdout).at(-1), `: replaces ${jobId("b", 5)}; ${command}`);
    const uncapped = step("", "submit", base, head, "--baseline", "--store", "--github");
    assert.equal(uncapped.status, 2);
    assert.match(uncapped.stderr, /--github has a landing's capped store made on GitHub/u);
    const filling = ["--baseline", "--store", "--capped", "--github", "--fill"];
    const filled = step("", "submit", base, head, ...filling);
    assert.equal(filled.status, 2);
    assert.match(filled.stderr, /--github compares with the base's store, complete already/u);
  } finally {
    rmSync(bin, { recursive: true, force: true });
  }
});

test("submit --store, the landing replay, queues every job at the queue's level landing; --priority keeps its meaning beside it", () => {
  const home = mkdtempSync(join(tmpdir(), "compiler-replay-landing-"));
  try {
    const commit = headCommit();
    for (const [given, level] of [
      [[], "landing"],
      [["--priority", "campaign"], "campaign"],
    ]) {
      const run = spawnSync(
        process.execPath,
        [
          tool,
          "submit",
          commit,
          commit,
          "--owner",
          "o",
          "--campaign",
          "l",
          "--baseline",
          "--store",
          "--dry",
          ...given,
        ],
        { encoding: "utf8", env: { ...process.env, CASES_JSON: CASES_FILE, HOME: home } },
      );
      assert.equal(run.status, 0, run.stderr);
      const queued = dryJobs(run.stdout);
      const campaigns = queued.map((args) => args[args.indexOf("--campaign") + 1]);
      assert.deepEqual(campaigns.slice(0, 2), ["l-head-seed", "l-plan"], run.stdout);
      assert.ok(
        campaigns.length > 2 && campaigns.slice(2).every((c) => ["l-set", "l-areas"].includes(c)),
      );
      for (const args of queued)
        assert.deepEqual(args.slice(1, 3), ["--priority", level], args.join(" "));
      // (the daily run's: the full store, every shard of copies (#5829))
      const areas = queued.filter((args) => args.includes("l-areas"));
      for (const args of areas) {
        assert.notEqual(args[args.indexOf("--needs-baseline") + 2], "--capped");
        assert.doesNotMatch(args.at(-1), /--capped/u);
      }
      assert.equal(
        areas.filter((args) => /^copies-\d+of64$/u.test(args[args.indexOf("--name") + 1])).length,
        64,
      );
    }
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("each area and set job ends with the facts step on its record and its base, a stored base by its commit, within what the job's limit leaves after its comparison, and exits with its comparison's status whatever the step's (#2729), 0 where it ended 1 with its summary and nothing stalled", () => {
  const scratch = mkdtempSync(join(tmpdir(), "compiler-replay-facts-step-"));
  try {
    // (a stand-in node: the comparison prints `$LAST` and ends `$RC`, 1 after `{}` unless given; the facts step writes
    // `$FACTS_LINE` as its record and ends `$FACTS`, 2 unless given; each logs its arguments; `node -e` is the real one)
    const bin = join(scratch, "bin");
    mkdirSync(bin);
    const calls = join(scratch, "calls");
    writeFileSync(
      join(bin, "node"),
      `#!/bin/sh\ncase "$1" in -e) exec '${process.execPath}' "$@" ;; esac\nprintf '%s\\n' "$*" >> '${calls}'\n` +
        `case "$2" in facts) printf '%s\\n' "$FACTS_LINE" > "$SX_OUT/facts.jsonl"; exit "$FACTS" ;; esac\n` +
        `printf '%s\\n' "$LAST"\nexit "$RC"\n`,
      { mode: 0o755 },
    );
    const of = (baseline) =>
      submissions("b".repeat(40), "h".repeat(40), {
        owner: "o",
        prefix: "p",
        plan: jobId("f", 0),
        cases: CASES_FILE,
        baseline,
        baseSrc: baseline ? "s" : null,
      });
    const facts = (args, seconds = 1, ending = {}) => {
      rmSync(calls, { force: true });
      const out = join(scratch, "out");
      mkdirSync(out, { recursive: true });
      const ran = spawnSync(
        "bash",
        // (the shell's clock stopped at `seconds`, as a comparison that took that long leaves it: unset, `SECONDS` is a
        // plain variable)
        [
          "-c",
          `unset SECONDS; SECONDS=${seconds}; ${args.at(-1).replaceAll("{i}", "0").replaceAll("{n}", "16")}`,
        ],
        {
          encoding: "utf8",
          stdio: ["ignore", "pipe", "pipe"],
          env: {
            ...process.env,
            PATH: `${bin}:${process.env.PATH}`,
            SX_TREE_head: scratch,
            SX_TREE_base: "/b",
            SX_OUT: out,
            SX_IN: "/i",
            LAST: "{}",
            RC: "1",
            FACTS: "2",
            FACTS_LINE: "",
            SX_TIMEOUT: undefined,
            ...ending,
          },
        },
      );
      return [ran.status, readFileSync(calls, "utf8").trim().split("\n").at(-1)];
    };
    const within = /--within (\d+) --out/u;
    const [set, ...areas] = of(false);
    const copies = (all) => all.find((args) => args[1] === "copies-{i}of{n}");
    // (a facts step ended by a signal keeps a difference's 1)
    const [status, step] = facts(set, 1, {
      LAST: '{"set":"corpus","stalled":0,"uncharged":0}',
      FACTS: "137",
    });
    assert.equal(status, 1);
    assert.match(
      step,
      /tools\/compiler-replay\.mjs facts set \S+\/out\/plans\.jsonl --head \S+ --base \/b --within \d+ --out \S+\/out\/facts\.jsonl$/u,
    );
    // (the step gets what the job's limit leaves, however short its comparison: 18000 - 900 - 1, or with the limit the
    // queue gives the command, 3600 - 900 - 1)
    assert.equal(within.exec(step)[1], "17099", step);
    assert.equal(within.exec(facts(set, 1, { SX_TIMEOUT: "3600" })[1])[1], "2699");
    // (near the job's limit, it gets what the limit leaves less those seconds and the margin: 18000 - 900 - 17000)
    const [copied, copiesStep] = facts(copies(areas), 17000);
    assert.deepEqual(
      [copied, copiesStep],
      [
        1,
        `tools/compiler-replay.mjs facts area ${scratch}/out/copies.work.jsonl --head ${scratch} --base /b --memory 6144 --within 100 --out ${scratch}/out/facts.jsonl`,
      ],
    );
    // (a 3, the head alone crashed, keeps its status with the runner's summary and nothing stalled)
    const [crashed, stored] = facts(copies(of(true).slice(1)), 1, {
      LAST: '{"area":"copies","stalled":0,"exceptions":0,"unanswered":0,"uncompared":0,"uncharged":0}',
      RC: "3",
    });
    assert.equal(crashed, 3);
    assert.match(
      stored,
      new RegExp(
        `compiler-replay\\.mjs facts area \\S+ --head \\S+ --base-commit ${"b".repeat(40)} --within \\d+ --out`,
        "u",
      ),
    );
    // (a 1 with the runner's summary and its other counts 0 is a result, 0; any other count, one it does not know, the
    // other runner's summary, a facts step ended by a signal, or a facts record of a failure, as of a child killed at the
    // job's cap, keeps it)
    const ended = (args, counts, FACTS = "2", line = "") =>
      facts(args, 1, { LAST: JSON.stringify(counts), FACTS, FACTS_LINE: line })[0];
    const fact = (head, store = null) =>
      JSON.stringify({ part: "copies", place: "p", records: 1, head, base: {}, store });
    const killed = fact({ route: { failed: "SIGKILL" }, today: { failed: "SIGKILL" } });
    const unstored = fact({ route: { plan: true, codes: [] } }, { result: "failed", error: "e" });
    // (summaries as the runners write them: totals, settings and counts their exit does not read may be non-zero)
    const area = {
      area: "copies",
      generators: 2,
      sources: 3,
      unparsed: 1,
      stalled: 0,
      exceptions: 0,
      unanswered: 0,
      unansweredAlike: 1,
      uncompared: 0,
      uncharged: 0,
      runs: 12,
      differences: 1,
      crashed: { base: 0, head: 0 },
      nearCap: { base: 1, head: 1 },
      modes: 4,
      retried: 1,
      units: 4,
      timeout: 1800,
      memory: 2048,
      heapLimit: 2144,
      nodeOptions: { heapLimit: 4288 },
      capabilities: { head: [] },
      node: "v26.0.0",
    };
    const corpus = {
      set: "corpus",
      shard: "0/16",
      sources: 3,
      resumed: 1,
      runs: 12,
      differing: 4,
      workOnly: 1,
      unitsMoved: -2,
      unitsUp: 1,
      stalled: 0,
      uncharged: 0,
      units: 4,
      timeout: 1,
      seconds: 5,
      node: "v26.0.0",
      publication: 1,
      questions: 1,
    };
    assert.deepEqual(
      [
        ended(set, corpus),
        ended(set, { ...corpus, stalled: 1 }),
        ended(set, { ...corpus, uncharged: 1 }),
        ended(set, area),
        ended(set, { ...corpus, later: 1 }),
        ended(set, corpus, "0", killed),
        ended(copies(areas), area),
        ...["stalled", "exceptions", "unanswered", "uncompared", "uncharged"].map((count) =>
          ended(copies(areas), { ...area, [count]: 1 }),
        ),
        ended(copies(areas), { ...area, crashed: { base: 1, head: 0 } }),
        ended(copies(areas), { ...area, later: 1 }),
        ended(copies(areas), area, "137"),
        ended(copies(areas), area, "0", fact({ route: { plan: true, codes: [] } })),
        ended(copies(areas), area, "0", killed),
        ended(copies(areas), area, "0", unstored),
      ],
      [0, 1, 1, 1, 1, 1, 0, 1, 1, 1, 1, 1, 1, 1, 1, 0, 1, 1],
    );
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});

test("submit runs each area it has costs for in their count of shards by the costs file, longest first, one --mem; the rest 16 by index (#2272)", () => {
  const split = {
    file: "/c/x.json",
    areas: {
      joins: { count: 3, seconds: [1500, 400, 400] },
      copies: { count: 2, seconds: [900, 900] },
    },
  };
  const all = submissions("b".repeat(40), "h".repeat(40), {
    owner: "o",
    prefix: "p",
    plan: jobId("f", 0),
    split,
    cases: CASES_FILE,
  });
  const named = (name) => all.find((args) => args[1] === `${name}-{i}of{n}`);
  for (const [name, count] of [
    ["copies", "2"],
    ["joins", "3"],
  ]) {
    const args = named(name);
    assert.equal(args[args.indexOf("--shards") + 1], count);
    assert.equal(args[args.indexOf("--in") + 1], "costs.json=/c/x.json");
    assert.match(args.at(-1), /--shard \{i\}\/\{n\} --split "\$SX_IN\/costs\.json"/u);
  }
  const rings = named("rings");
  assert.equal(rings[rings.indexOf("--shards") + 1], "16");
  assert.ok(!rings.includes("--in") && !rings.at(-1).includes("--split"), rings.at(-1));
  // (every area shard of a campaign asks one --mem, so the longest is never passed over for asking more)
  const mems = (campaign) =>
    new Set(all.filter((a) => a.includes(campaign)).map((a) => a[a.indexOf("--mem") + 1]));
  assert.deepEqual([...mems("p-areas")], [FIRST_RUN_MEM.area]);
  // (the batch: the sized areas' shards longest first, then the set and the other areas in submit's order)
  const names = batchOf(all, split).map((args) => args[1]);
  assert.deepEqual(names.slice(0, 7), [
    "joins-0of3",
    "copies-0of2",
    "copies-1of2",
    "joins-1of3",
    "joins-2of3",
    "set-0of16",
    "set-1of16",
  ]);
  assert.equal(names.length, new Set(names).size);
  assert.equal(names.length, 16 + 3 + 2 + 16 * (areasOf(ROOT).length - 2));
});

test("submit's batch orders a stored replay's area shards longest first across areas, a capped area's named count too, then the set (#7710)", () => {
  const job = (name, shards, campaign) => [
    "--name",
    name,
    "--shards",
    shards,
    "--campaign",
    campaign,
    "run {i}",
  ];
  const all = [
    job("set-{i}of{n}", "2", "p-set"),
    job("copies-{i}of64", "3", "p-areas"),
    job("stops-{i}of{n}", "2", "p-areas"),
  ];
  const split = {
    areas: { copies: { count: 64, seconds: [10, 50, 30] }, stops: { count: 2, seconds: [40, 5] } },
  };
  assert.deepEqual(
    batchOf(all, split).map((args) => args[1]),
    [
      "copies-1of64",
      "stops-0of2",
      "copies-2of64",
      "copies-0of64",
      "stops-1of2",
      "set-0of2",
      "set-1of2",
    ],
  );
});

/**
 * The places of this checkout's areas up to the cap, which a record below measures, in their order, each
 * `{ generator, source, key }`.
 */
const PLACES = new Map(
  await Promise.all(
    areasOf(ROOT)
      .filter(({ name }) => ["copies", "joins", "rings"].includes(name))
      .map(async ({ name, folder }) => [
        name,
        (await generatorsOf(join(ROOT, folder), undefined, SIZE_CAP)).flatMap(
          ({ name: generator, sources }) =>
            sources.map((source) => {
              const [, named, key] = JSON.parse(placeOf(generator, source));
              return { generator, source: named, key };
            }),
        ),
      ]),
  ),
);

const whole = (area, shard, ms) =>
  framed(
    "work",
    { area: `/t/tests/families/${area}`, shard },
    ms.map((each, k) => ({ ...PLACES.get(area)[k], runs: [{ ms: [each] }], counts: {} })),
    { area: `/t/tests/families/${area}` },
  );

test("submit makes the costs file from every record that reads whole, keeps it by its sha256, names one that does not and measures nothing of it, refuses a shard over the limit, and says where it falls back to 16 by index (#2272, #2877, #3304)", () => {
  const home = mkdtempSync(join(tmpdir(), "compiler-replay-home-"));
  const bin = join(home, "bin");
  mkdirSync(bin);
  const calls = standInQueue(bin);
  const submit = (...more) =>
    spawnSync(
      process.execPath,
      [tool, "submit", "b".repeat(40), headCommit(), "--owner", "o", "--campaign", "p", ...more],
      {
        encoding: "utf8",
        env: {
          ...process.env,
          CASES_JSON: CASES_FILE,
          HOME: home,
          PATH: `${bin}:${process.env.PATH}`,
        },
      },
    );
  try {
    const costs = join(home, "fill");
    write(join(costs, jobId("f", 0), "out", "rings.0of1.work.jsonl"), whole("rings", "0/1", [200]));
    // (copies: one of its three shards ended, one cut short before its total, one not yet run: a fill still running;
    // and joins: a header, a line that is no JSON and a last line that reads as a total)
    write(
      join(costs, jobId("f", 1), "out", "copies.0of3.work.jsonl"),
      whole("copies", "0/3", [5_000]),
    );
    write(
      join(costs, jobId("f", 2), "out", "copies.1of3.work.jsonl"),
      whole("copies", "1/3", [6_000]).slice(0, -2),
    );
    const broken = join(costs, jobId("f", 3), "out", "joins.0of1.work.jsonl");
    mkdirSync(join(costs, jobId("f", 3), "out"), { recursive: true });
    writeFileSync(
      broken,
      `${JSON.stringify({ work: { frame: 2, area: "joins", shard: "0/1" } })}\n{"generator":\n{"total":true}\n`,
    );
    // (and joins' record whole but of no row: an area timed nowhere, by index; and a path that cannot be read at all)
    write(join(costs, jobId("f", 7), "out", "joins.1of2.work.jsonl"), whole("joins", "1/2", []));
    mkdirSync(join(costs, jobId("f", 6), "out", "stops.0of1.work.jsonl"), { recursive: true });
    const sized = submit("--costs", costs, "--target", "600");
    assert.equal(sized.status, 0, sized.stderr);
    const [, file] = /^costs: (.+)$/mu.exec(sized.stdout) ?? [];
    const text = readFileSync(file, "utf8");
    assert.equal(
      file,
      join(home, "work", "replay-costs", `${createHash("sha256").update(text).digest("hex")}.json`),
    );
    assert.match(sized.stdout, /^not measured: f0+2\/out\/copies\.1of3\.work\.jsonl \(torn\)$/mu);
    assert.match(sized.stdout, /^not measured: f0+3\/out\/joins\.0of1\.work\.jsonl \(line\)$/mu);
    assert.match(sized.stdout, /^not measured: f0+6\/out\/stops\.0of1\.work\.jsonl \(missing\)$/mu);
    // (each area sized over this checkout's places of it, on two trees: a measured one at its seconds, the others at the
    // mean of its short ones, rings' 200 ms, or where it has none of its kept ones, copies' 5 s, never 0)
    const count = (area) => new Set(PLACES.get(area).map((place) => JSON.stringify(place))).size;
    const [rings, copies] = [count("rings"), count("copies")];
    assert.match(
      sized.stdout,
      new RegExp(
        `^rings: 1 shards by recorded seconds, the largest about ${Math.round(rings * 0.4)} s; ${rings - 1} of its ${rings} sources unmeasured, each at the area's rest mean$`,
        "mu",
      ),
    );
    const shared = Math.ceil((copies * 10) / 600);
    assert.match(
      sized.stdout,
      new RegExp(
        `^copies: ${shared} shards by recorded seconds, the largest about ${Math.ceil(copies / shared) * 10} s; ${copies - 1} of its ${copies} sources unmeasured, each at the area's rest mean$`,
        "mu",
      ),
    );
    assert.match(sized.stdout, /^joins: 16 shards by index \(no recorded seconds\)$/mu);
    const kept = JSON.parse(text);
    assert.deepEqual(Object.keys(kept.areas).sort(), ["copies", "rings"]);
    assert.equal(kept.areas.copies.rest.count + Object.keys(kept.areas.copies.sources).length, 1);
    const [, { lines }] = calls();
    const shards = lines.filter((line) => line.includes("'rings-0of1'"));
    assert.equal(shards.length, 1);
    assert.ok(shards[0].includes(`'--in' 'costs.json=${file}'`), shards[0]);
    assert.equal(lines.filter((line) => line.includes("'joins-")).length, 16);
    rmSync(join(costs, jobId("f", 0)), { recursive: true });
    // (a shard whose estimate exceeds each job's limit is refused before anything is queued: 2 trees of 10,000 s, from
    // one shard's record alone, the other not run)
    write(
      join(costs, jobId("f", 5), "out", "rings.0of2.work.jsonl"),
      whole("rings", "0/2", [10_000_000]),
    );
    const partly = submit("--costs", costs);
    assert.equal(partly.status, 2, partly.stdout);
    assert.match(
      partly.stderr,
      /a shard of rings \(about 20000 s\) exceeds each job's limit of 5h \(18000 s\)/u,
    );
    assert.equal(calls().length, 2);
    // (no fill of a base this clone cannot name: today's 16 by index, said so; a --costs without records is refused)
    const fell = submit();
    assert.equal(fell.status, 0, fell.stderr);
    assert.match(
      fell.stdout,
      /^no recorded seconds \(this clone has no src\/ tree of b{40}\): 16 shards an area by index$/mu,
    );
    assert.equal(submit("--costs", join(home, "none")).status, 2);
    assert.equal(submit("--costs", costs, "--target", "0").status, 2);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("submit orders the batch by the shards the recorded costs fill, not by an area's mean (#2272)", () => {
  const home = mkdtempSync(join(tmpdir(), "compiler-replay-home-"));
  try {
    // (copies: 800 and 200 s a tree; joins: 600 and 600; two trees each: copies' shards 1,600 and 400 s, joins' 1,200;
    // each area's other places at its one short source's 0 ms)
    const record = (area, costs) =>
      write(
        join(home, "fill", jobId("f", area.length), "out", `${area}.0of1.work.jsonl`),
        whole(area, "0/1", costs),
      );
    record("copies", [800_000, 200_000, 0]);
    record("joins", [600_000, 600_000, 0]);
    const run = spawnSync(
      process.execPath,
      [
        tool,
        "submit",
        "b".repeat(40),
        headCommit(),
        "--owner",
        "o",
        "--costs",
        join(home, "fill"),
        "--dry",
      ],
      { encoding: "utf8", env: { ...process.env, CASES_JSON: CASES_FILE, HOME: home } },
    );
    assert.equal(run.status, 0, run.stderr);
    assert.match(run.stdout, /^copies: 2 shards by recorded seconds, the largest about 1600 s; /mu);
    const jobs = 16 + 2 + 2 + 16 * (areasOf(ROOT).length - 2);
    assert.match(run.stdout, new RegExp(`^jobs: ${jobs} in one batch$`, "mu"));
    const names = dryJobs(run.stdout).map((args) => args[args.indexOf("--name") + 1]);
    assert.deepEqual(names.slice(0, 5), [
      "plan",
      "copies-0of2",
      "joins-0of2",
      "joins-1of2",
      "copies-1of2",
    ]);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("submit sizes an area its base's fill times none of by an areas campaign that ran it whole at the sizes asked, the landing replay that stored the base's baseline first, by its plan, else the newest (#5429)", () => {
  const home = mkdtempSync(join(tmpdir(), "compiler-replay-home-"));
  const results = join(home, "jobs", "results");
  const FULL = ["bash", "-c", "run.mjs --shard 0/1 --full-sizes --plan p"];
  const CAPPED = ["bash", "-c", "run.mjs --shard 0/1 --plan p"];
  // (one job of a campaign: its record and its area's work record)
  const job = (campaign, id, area, shard, record, ms, work = whole(area, shard, ms)) => {
    const folder = join(results, campaign, id);
    write(join(folder, "meta.json"), [ran(`${area}-${shard.replace("/", "of")}`, record)]);
    write(join(folder, "out", `${area}.work.jsonl`), work);
    return folder;
  };
  const submit = (...more) =>
    spawnSync(
      process.execPath,
      [tool, "submit", headCommit(), headCommit(), "--owner", "o", "--dry", ...more],
      {
        encoding: "utf8",
        env: { ...process.env, CASES_JSON: CASES_FILE, HOME: home, TMPDIR: home },
        maxBuffer: 1 << 26,
      },
    );
  // (what it prints but the jobs, the results folder as R)
  const said = (run) =>
    run.stdout
      .split("\n")
      .filter((line) => !line.startsWith("["))
      .join("\n")
      .replaceAll(results, "R");
  const recorded = (run) =>
    said(run)
      .split("\n")
      .filter((line) => line.startsWith("recorded: "));
  try {
    // (rings: the landing replay that stored the base's baseline, 100 s a tree, under a newer campaign's 1,000 s)
    const landing = job(
      "o1/l-areas",
      jobId("l", 0),
      "rings",
      "0/1",
      { command: FULL, submitted: 1 },
      [100_000, 0],
    );
    mkdirSync(join(landing, "out", "head-store", baselineNameOf(headCommit())), {
      recursive: true,
    });
    // (n, a reused prefix: another plan's job there stored the baseline, which makes n's copies no landing's)
    write(join(results, "o2/n-areas", jobId("n", 9), "meta.json"), [
      ran("rings-0of1", { ...killed, in_result: { plan: "q" } }),
    ]);
    mkdirSync(
      join(results, "o2/n-areas", jobId("n", 9), "out", "head-store", baselineNameOf(headCommit())),
      { recursive: true },
    );
    job(
      "o2/n-areas",
      jobId("n", 0),
      "rings",
      "0/1",
      { command: FULL, submitted: 5 },
      [1_000_000, 0],
    );
    // (copies: whole in n; the newer m one shard short, timed out with its record cut short; the newer r, a reused
    // prefix, each shard of another plan)
    job(
      "o2/n-areas",
      jobId("n", 1),
      "copies",
      "0/2",
      { command: FULL, submitted: 5, in_result: { plan: "p" } },
      [300_000, 0, 0],
    );
    job(
      "o2/n-areas",
      jobId("n", 2),
      "copies",
      "1/2",
      { command: FULL, submitted: 5, in_result: { plan: "p" } },
      [0, 200_000, 0],
    );
    for (const i of [0, 1])
      job(
        "o2/r-areas",
        jobId("r", i),
        "copies",
        `${i}/2`,
        { command: FULL, submitted: 7, in_result: { plan: `p${i}` } },
        [9_000],
      );
    job("o2/m-areas", jobId("m", 1), "copies", "0/2", { command: FULL, submitted: 9 }, [9_000]);
    job(
      "o2/m-areas",
      jobId("m", 2),
      "copies",
      "1/2",
      { command: FULL, submitted: 9, timed_out: true, exit: 124, outcome: "timed out" },
      [9_000],
      whole("copies", "1/2", [9_000]).slice(0, -1),
    );
    // (joins: the newest campaign ran it whole at capped sizes alone, an older one at full sizes)
    job(
      "o3/c-areas",
      jobId("c", 0),
      "joins",
      "0/1",
      { command: CAPPED, submitted: 9 },
      [400_000, 0],
    );
    job("o3/o-areas", jobId("o", 0), "joins", "0/1", { command: FULL, submitted: 2 }, [800_000, 0]);
    // (and newer, in the landing's folder, another plan's: no landing's records)
    job(
      "o1/l-areas",
      jobId("l", 1),
      "joins",
      "0/1",
      { command: FULL, submitted: 3, in_result: { plan: "z" } },
      [800_000, 0],
    );
    const full = submit("--full-sizes");
    assert.equal(full.status, 0, full.stderr);
    assert.deepEqual(recorded(full), [
      "recorded: R/o1/l-areas (the landing replay that stored the base's baseline): rings",
      "recorded: R/o1/l-areas: joins",
      "recorded: R/o2/n-areas: copies",
    ]);
    assert.match(said(full), /^rings: 1 shards by recorded seconds, the largest about 200 s; /mu);
    assert.match(said(full), /^copies: 2 shards by recorded seconds, the largest about 600 s; /mu);
    assert.match(said(full), /^joins: 1 shards by recorded seconds, the largest about 1600 s; /mu);
    assert.match(said(full), /^messages: 16 shards by index \(no recorded seconds\)$/mu);
    const capped = submit();
    assert.equal(capped.status, 0, capped.stderr);
    assert.deepEqual(recorded(capped), [
      "recorded: R/o1/l-areas (the landing replay that stored the base's baseline): rings",
      "recorded: R/o2/n-areas: copies",
      "recorded: R/o3/c-areas: joins",
    ]);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("areasApart finds a checkout's areas in its head commit by their folders: a generator of a quoted name, and an area moved to another folder of its name; a head tracking a link there is refused (#3304)", () => {
  const root = mkdtempSync(join(tmpdir(), "compiler-replay-areas-"));
  try {
    const git = (...args) => {
      const ran = spawnSync("git", ["-C", root, ...args], { encoding: "utf8" });
      assert.equal(ran.status, 0, ran.stderr);
      return ran.stdout.trim();
    };
    write(join(root, "tools", "corpus", "fixture", "\u00e9.mjs"), []);
    git("init", "--quiet");
    git("add", ".");
    git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "--quiet", "-m", "fixture");
    const head = git("rev-parse", "HEAD");
    assert.equal(areasApart(root, head), undefined);
    mkdirSync(join(root, "tests", "families"), { recursive: true });
    git("mv", "tools/corpus/fixture", "tests/families/fixture");
    assert.equal(
      areasApart(root, head),
      `tests/families/fixture is no area of ${head}, tools/corpus/fixture is no area of this checkout`,
    );
    mkdirSync(join(root, "tools", "corpus"), { recursive: true });
    symlinkSync("../../tests/families/fixture", join(root, "tools", "corpus", "fixture"));
    git("add", ".");
    git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "--quiet", "-m", "link");
    const linked = git("rev-parse", "HEAD");
    assert.throws(() => areasApart(root, linked), /tracks tools\/corpus\/fixture as a link/u);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("submit reads each record once, and a record torn at that read is refused (#2880)", () => {
  const home = mkdtempSync(join(tmpdir(), "compiler-replay-home-"));
  const saved = process.env.HOME;
  process.env.HOME = home;
  try {
    const costs = join(home, "fill");
    write(
      join(costs, jobId("f", 0), "out", "rings.0of2.work.jsonl"),
      whole("rings", "0/2", [5_000]),
    );
    const last = join(costs, jobId("f", 1), "out", "rings.1of2.work.jsonl");
    write(last, whole("rings", "1/2", [5_000, 6_000]));
    const lines = readFileSync(last, "utf8").trimEnd().split("\n");
    const before = Buffer.from(`${lines.slice(0, -3).join("\n")}\n`);
    const reads = new Map();
    const read = (file) => {
      reads.set(file, (reads.get(file) ?? 0) + 1);
      return file === last && reads.get(file) === 1 ? before : readFileSync(file);
    };
    const split = splitOf("b".repeat(40), { costs }, read);
    const files = readdirSync(costs).map((job) =>
      join(costs, job, "out", readdirSync(join(costs, job, "out"))[0]),
    );
    assert.deepEqual([...reads.keys()].sort(), files.sort());
    assert.deepEqual(
      [...reads.values()],
      files.map(() => 1),
    );
    assert.deepEqual(split.unread, [`${jobId("f", 1)}/out/rings.1of2.work.jsonl (torn)`]);
    const kept = JSON.parse(readFileSync(split.file, "utf8"));
    assert.equal(kept.areas.rings.rest.count + Object.keys(kept.areas.rings.sources).length, 1);
    const [first] = PLACES.get("rings");
    assert.deepEqual(
      [...split.measured.get("rings")],
      [JSON.stringify([first.generator, first.source, first.key])],
    );
  } finally {
    process.env.HOME = saved;
    rmSync(home, { recursive: true, force: true });
  }
});

test("a replay against the store runs capped, a builder's as a landing's, needing a store of either kind and queuing none of copies' heap shards, by the head's copies, and times only the sources it runs; a full-sizes replay and the daily run need the full store (#5829)", async () => {
  const home = mkdtempSync(join(tmpdir(), "compiler-replay-capped-"));
  try {
    const commit = headCommit();
    const submitted = (head, ...given) =>
      spawnSync(
        process.execPath,
        [
          tool,
          "submit",
          commit,
          head,
          "--owner",
          "o",
          "--campaign",
          "c",
          "--baseline",
          "--dry",
          ...given,
        ],
        {
          encoding: "utf8",
          env: { ...process.env, CASES_JSON: CASES_FILE, HOME: home, TMPDIR: home },
        },
      );
    const queued = (...given) => {
      const run = submitted(commit, ...given);
      assert.equal(run.status, 0, run.stderr);
      return dryJobs(run.stdout);
    };
    const script = (all, campaign) => all.find((args) => args.includes(campaign)).at(-1);
    // (a builder's and a landing's: every area job needs either kind, so a main with only a capped store fills none)
    for (const given of [[], ["--store", "--capped"]]) {
      const all = queued(...given);
      assert.match(script(all, "c-head-seed"), / seed "\$SX_TREE_head" "\$SX_OUT" --capped$/u);
      assert.match(script(all, "c-plan"), / --capped /u);
      const areas = all.filter((args) => args.includes("c-areas"));
      for (const args of areas) {
        assert.deepEqual(
          args.slice(args.indexOf("--needs-baseline"), args.indexOf("--needs-baseline") + 3),
          ["--needs-baseline", commit, "--capped"],
        );
        assert.match(args.at(-1), / --capped /u);
        assert.doesNotMatch(args.at(-1), /--full-sizes/u);
      }
      const copies = areas.filter((args) =>
        /^copies-\d+of64$/u.test(args[args.indexOf("--name") + 1]),
      );
      assert.deepEqual(
        copies.map((args) => args[args.indexOf("--name") + 1]),
        Array.from({ length: 36 }, (_, i) => `copies-${i}of64`),
      );
      assert.match(copies[35].at(-1), / --shard 35\/64 /u);
    }
    // (asked for every size: the full store, every shard; the daily run's is the landing test's)
    const areas = queued("--full-sizes").filter((args) => args.includes("c-areas"));
    for (const args of areas) {
      assert.notEqual(args[args.indexOf("--needs-baseline") + 2], "--capped");
      assert.doesNotMatch(args.at(-1), /--capped/u);
    }
    assert.equal(
      areas.filter((args) => /^copies-\d+of64$/u.test(args[args.indexOf("--name") + 1])).length,
      64,
    );
    const refused = spawnSync(
      process.execPath,
      [
        tool,
        "submit",
        commit,
        commit,
        "--owner",
        "o",
        "--baseline",
        "--full-sizes",
        "--capped",
        "--dry",
      ],
      { encoding: "utf8", env: { ...process.env, CASES_JSON: CASES_FILE, HOME: home } },
    );
    assert.equal(refused.status, 2);
    // (a head whose tests/families differ from this checkout's, by one file: its areas are not read here)
    const index = join(home, "index");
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
    const copies = areasOf(ROOT).find(({ name }) => name === "copies").folder;
    git(["read-tree", commit]);
    const blob = git(["hash-object", "-w", "--stdin"], "probe\n");
    git(["update-index", "--add", "--cacheinfo", `100644,${blob},${copies}/probe.txt`]);
    const other = git(["commit-tree", git(["write-tree"]), "-p", commit, "-m", "probe"]);
    const moved = submitted(other);
    assert.equal(moved.status, 2, moved.stdout);
    assert.match(
      moved.stderr,
      /a stored replay reads this checkout's tests\/families\/, which is not [0-9a-f]{40}'s/u,
    );
    // (an ignored file of a checkout's areas: the head is checked whole, untracked and ignored too; in a checkout of its
    // own that reads this one's objects, as other tests read this one's areas meanwhile)
    const own = join(home, "own");
    mkdirSync(own);
    const inOwn = (...args) => {
      const run = spawnSync("git", ["-C", own, ...args], { encoding: "utf8" });
      assert.equal(run.status, 0, run.stderr);
    };
    inOwn("init", "-q");
    const objects = git(["rev-parse", "--path-format=absolute", "--git-path", "objects"]);
    writeFileSync(join(own, ".git/objects/info/alternates"), `${objects}\n`);
    inOwn("update-ref", "HEAD", commit);
    inOwn("checkout", "-q", commit, "--", ".gitignore", "package.json", "tests/families");
    cpSync(join(ROOT, "tools"), join(own, "tools"), { recursive: true });
    writeFileSync(join(own, copies, "zz-probe-5829.log"), "probe\n");
    const beside = spawnSync(
      process.execPath,
      [
        join(own, "tools/compiler-replay.mjs"),
        "submit",
        commit,
        commit,
        "--owner",
        "o",
        "--baseline",
        "--dry",
      ],
      { encoding: "utf8", env: { ...process.env, CASES_JSON: CASES_FILE, HOME: home } },
    );
    assert.equal(beside.status, 2, beside.stdout);
    assert.match(beside.stderr, /\(tests\/families\/copies\/zz-probe-5829\.log is not in it\)/u);
    // (the base's store on this machine, read as every reader reads one: a MANIFEST no tool writes is refused)
    const store = join(home, "work", "baselines", baselineNameOf(commit));
    mkdirSync(store, { recursive: true });
    writeFileSync(join(store, "MANIFEST"), `baseline 4\nbogus\narea copies 64 ${"0".repeat(64)}\n`);
    const unread = submitted(commit);
    assert.equal(unread.status, 2, unread.stdout);
    assert.match(unread.stderr, /the base baseline: .*MANIFEST is not one this tool writes/u);
    rmSync(store, { recursive: true, force: true });
    // (the samples a source above the cap and a place the head lacks, at 30 s each, every other source's mean: the
    // capped replay times none of copies, the full-sizes one passes the limit)
    const [generator, source, key] = (await generatorsOf(join(ROOT, copies)))
      .flatMap(({ name, sources }) =>
        sources.filter((each) => (sizeOf(each) ?? 0) > SIZE_CAP).map((each) => placeOf(name, each)),
      )
      .map((place) => JSON.parse(place))[0];
    // (the capped replay's own costs, #7710: shard 0's places at 1 ms each and one place of the last shard it runs at
    // 5 s, so that shard is the longest by far though its number comes last)
    const listed = await generatorsOf(join(ROOT, copies));
    const admitted = new Set(placesOf(cappedRun("copies", listed, SIZE_CAP).generators));
    const bins = [...planBins("copies", listed, 64)].filter(([place]) => admitted.has(place));
    const last = Math.max(...bins.map(([, bin]) => bin));
    const sample = (place, ms) => {
      const [generator, source, key] = JSON.parse(place);
      return { generator, source, key, runs: [{ ms: [ms] }], counts: {} };
    };
    const timedPlaces = [
      ...bins.filter(([, bin]) => bin === 0).map(([place]) => sample(place, 1)),
      sample(bins.find(([, bin]) => bin === last)[0], 5000),
    ];
    const area = "/t/tests/families/copies";
    write(
      join(home, "costs", jobId("f", 0), "out", "copies.0of1.work.jsonl"),
      framed(
        "work",
        { area, shard: "0/1" },
        [
          { generator, source, key, runs: [{ ms: [30_000] }], counts: {} },
          {
            generator,
            source: "gone@4",
            key: "0".repeat(64),
            runs: [{ ms: [30_000] }],
            counts: {},
          },
        ],
        { area },
      ),
    );
    const costs = ["--costs", join(home, "costs")];
    // (a capped replay times no sample above the cap or of a place the head lacks: no shard passes the limit)
    const excluded = submitted(commit, ...costs);
    assert.equal(excluded.status, 0, excluded.stderr);
    write(
      join(home, "costs-capped", jobId("f", 0), "out", "copies.0of1.work.jsonl"),
      framed("work", { area, shard: "0/1" }, timedPlaces, { area }),
    );
    const capped = submitted(commit, "--costs", join(home, "costs-capped"));
    assert.equal(capped.status, 0, capped.stderr);
    // (its area shards queued longest first by the seconds it printed for each, #7710)
    const printed = {};
    for (const [, name, list] of capped.stdout.matchAll(
      /^(\w+): \d+ PLAN shards, about ([\d, ]+) s\b/gmu,
    ))
      printed[name] = list.split(", ").map(Number);
    const cappedJobs = dryJobs(capped.stdout);
    const order = cappedJobs
      .map((args) => /^(\w+)-(\d+)of\d+$/u.exec(args[args.indexOf("--name") + 1]) ?? [])
      .flatMap(([, name, shard]) => (printed[name] ? [printed[name][Number(shard)]] : []));
    assert.ok(new Set(order).size > 1, capped.stdout);
    const firstArea = cappedJobs.find((args) => args.includes("c-areas"));
    assert.equal(firstArea[firstArea.indexOf("--name") + 1], `copies-${last}of64`);
    assert.deepEqual(
      order,
      order.toSorted((a, b) => b - a),
    );
    const timed = submitted(commit, "--full-sizes", ...costs);
    assert.equal(timed.status, 2, timed.stdout);
    assert.match(timed.stderr, /would pass each job's limit/u);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
