import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  CASES_FILE,
  headCommit,
  ROOT,
  areaAttempt,
  framed,
  jobId,
  killed,
  planJob,
  ran,
  standInQueue,
  tool,
  write,
  writeLibrary,
} from "./compiler-replay/test-fixtures.mjs";
import { parse, STEPS } from "./compiler-replay.mjs";
import { submissions } from "./compiler-replay/submit.mjs";
import { evidenceReportStep } from "./compiler-replay/evidence-inputs.mjs";

test("a step the tool does not have, or one missing its arguments or an option's value (a flag in its place, #3280), is a usage error; a step's own error shows the step's synopsis and an example of it; evidence-report without a record of its prefix names which report reads which campaign", () => {
  const steps =
    "submit collect rerun-shard rerun-stalls aside plan-checks evidence evidence-report facts sources messages".split(
      " ",
    );
  const shows = (step, stderr) =>
    new RegExp(
      `^compiler-replay: (?:.*\\n)?usage: node tools/compiler-replay\\.mjs ${step} .*\\n(?:  .*\\n)*  e\\.g\\. (?:CASES_JSON=\\S+ )?node tools/compiler-replay\\.mjs ${step} \\S.*\\n$`,
      "u",
    ).test(stderr);
  for (const args of [
    [],
    ["replay"],
    ["toString"],
    ...steps.map(
      (step) => ({ submit: ["submit", "b"], collect: ["collect", "p"] })[step] ?? [step],
    ),
    // (an option's value a step checks itself)
    ["evidence", "b", "h", "--owner", "o", "--memory", "0"],
    // (a purpose the queue takes, but for a landing's own runs)
    ["messages", "b", "h", "--owner", "o", "--for", "landing"],
  ]) {
    const run = spawnSync(process.execPath, [tool, ...args], { encoding: "utf8" });
    assert.deepEqual(
      [run.status, steps.includes(args[0]) && shows(args[0], run.stderr)],
      [2, steps.includes(args[0])],
      `${args.join(" ")}: ${run.stderr}`,
    );
  }
  const swallowed = spawnSync(
    process.execPath,
    [tool, "collect", "p", "--owner", "o", "--json", "--full-sizes"],
    { encoding: "utf8" },
  );
  assert.deepEqual(
    [
      swallowed.status,
      swallowed.stderr.startsWith("compiler-replay: --json needs a value\n"),
      shows("collect", swallowed.stderr),
    ],
    [2, true, true],
  );
  const manifest = join(tmpdir(), "no-such-record.json");
  assert.throws(
    () => evidenceReportStep({ positional: ["p"], options: { owner: "o", manifest } }),
    {
      message: `no record of what p queued: ${manifest}; evidence-report reads a campaign \`evidence\` queued, collect one \`submit\` queued`,
    },
  );
});

test("an option a step does not know, or another step's, is a usage error that names it and those the step takes, before the step runs, and so is a word too many (#9499)", () => {
  const mistyped = [
    "crossing",
    "f.mjs",
    "HEAD",
    "HEAD",
    "--owner",
    "o",
    "--two-tree",
    "x",
    "--dry",
  ];
  for (const [option, args] of [
    ["--two-tree", mistyped],
    ["--dry", ["rerun-stalls", "p", "b", "h", "--owner", "o", "--dry"]],
    ["--dry", ["plan-checks", "plan.json", "--dry"]],
  ]) {
    const [step] = args;
    const { status, stderr } = spawnSync(process.execPath, [tool, ...args], { encoding: "utf8" });
    const its = STEPS[step].takes;
    const said = `compiler-replay: ${step} takes no ${option}; ${its === "" ? "it takes no option" : `its options: ${its}`}\nusage: node tools/compiler-replay.mjs ${step} `;
    assert.equal(status, 2, stderr);
    assert.equal(stderr.slice(0, said.length), said);
  }
  const words = ["submit", "b", "h", "extra", "--owner", "o", "--dry"];
  const { status, stderr } = spawnSync(process.execPath, [tool, ...words], { encoding: "utf8" });
  assert.equal(status, 2, stderr);
  assert.match(
    stderr,
    /^compiler-replay: submit takes no extra; words beside its options: at most 2\nusage: /u,
  );
});

test("each step takes the words and every option that its lines in the header show, and a queue job's step those the job gives it (#9499)", () => {
  // (the steps that a job runs, which the header does not show: their commands in bundles, aside, facts and package-changes)
  const shown = new Map([
    ["run-shards", " rings-0of1 true..."],
    ["aside-run", " b h rows.jsonl declare.json plan.json stored.json aside.jsonl"],
    ["facts-compile", ""],
    [
      "package-messages",
      " p.jsonl --root k --tree base=b --tree head=h --timeout 9 --memory 9 --within 9",
    ],
    ["package-messages-compile", ""],
  ]);
  let step;
  for (const line of readFileSync(tool, "utf8").split("\n")) {
    const first = /^\/\/ {3}node tools\/compiler-replay\.mjs (\S+)(.*)/u.exec(line);
    if (first !== null) shown.set((step = first[1]), first[2]);
    // (its synopsis goes on in lines of options; what follows is prose and the example)
    else if (step !== undefined && /^\/\/ {5}(?:\[|--)/u.test(line))
      shown.set(step, `${shown.get(step)} ${line.slice(7)}`);
    else step = undefined;
  }
  assert.deepEqual([...shown.keys()].sort(), Object.keys(STEPS).sort());
  const pair = `${jobId("a", 0)}=${jobId("b", 0)}`;
  for (const [name, synopsis] of shown) {
    const words = synopsis
      .replaceAll("<job>=<job>", pair)
      .matchAll(/(--[a-z-]+)(?: ([^\s[\]|()-][^\s\])|]*))?/gu);
    const given = [...words].map(([, option, value]) => [option, value].filter(Boolean));
    const beside = synopsis
      .split(/ \[?--| \| /u, 1)[0]
      .split(" ")
      .filter(Boolean);
    const { positional, options } = parse(name, [...beside, ...given.flat()]);
    assert.deepEqual(positional, beside);
    assert.equal(
      STEPS[name].words,
      beside.some((word) => word.endsWith("...")) ? Infinity : beside.length,
      name,
    );
    const read = Object.keys(options).filter((key) => key !== "replace" || options.replace.length);
    const named = new Set(given.map(([option]) => option.slice(2)));
    assert.deepEqual(read.sort(), [...named].sort(), name);
  }
});

/**
 * A built tree whose oracle's source `over` charges five times its program's allowance, on every tree: a stall of the
 * real `run.mjs` that `stalls.mjs` indexes.
 */
function stallingTree(folder) {
  const core = join(folder, "dist", "src", "type-inference", "core");
  mkdirSync(core, { recursive: true });
  writeFileSync(join(folder, "package.json"), '{ "type": "module" }\n');
  writeFileSync(
    join(core, "budget.js"),
    "export class WorkLedger {\n  constructor(allowance) {\n    this.allowance = allowance;\n  }\n  charge() {}\n}\n",
  );
  writeLibrary(
    folder,
    `import { WorkLedger } from "../../src/type-inference/core/budget.js";
export const MODES = [false, true].flatMap((reversed) => [false, true].map((unshared) => ({ reversed, unshared })));
export function publicationHashes(files) {
  new WorkLedger(1000).charge("frames", files[0].source === "over" ? 5000 : 10);
  return { parts: ["a", "b"], unanswered: 0 };
}
`,
  );
  return folder;
}

test("each step that queues the set or its plan hands each job given --data the caller's file unchanged, and refuses another spelling before the queue (#3207); submit --baseline stores the head capped, for sx-fill adopt", () => {
  const scratch = mkdtempSync(join(tmpdir(), "compiler-replay-cases-"));
  try {
    const bin = join(scratch, "bin");
    mkdirSync(bin);
    // (a distinct id a job, as evidence records each by its own)
    const calls = standInQueue(bin, "11111111111111", { distinct: true });
    const made = () => (existsSync(join(bin, "calls.jsonl")) ? calls().length : 0);
    // (a path whose parent is a regular file here: no lookup here, so not checked, forwarded as given)
    writeFileSync(join(scratch, "file"), "");
    const caller = join(scratch, "file", "cases.json");
    const commit = headCommit();
    // (a set shard's record, as a set rerun reads it, made for the caller's file)
    const results = join(scratch, "results");
    const [set] = submissions(commit, commit, {
      owner: "o",
      prefix: "p",
      cases: caller,
      plan: jobId("f", 0),
    });
    const script = set.at(-1).replaceAll("{i}", "5").replaceAll("{n}", "16");
    write(join(results, "p-set", jobId("c", 5), "meta.json"), [
      ran("set-5of16", {
        ...killed,
        commits: { base: commit, head: commit },
        in_result: { plan: jobId("f", 0) },
        command: ["bash", "-c", script],
      }),
    ]);
    const declare = join(scratch, "declare.json");
    writeFileSync(declare, '[{"pattern": "a", "reason": "a stand-in"}]');
    // (a build's own case file, read here: each step refuses it before the queue, #5319)
    const build = join(scratch, "build-cases.json");
    writeFileSync(build, JSON.stringify([{ name: "unread", source: 'say "done"\nexit\n' }]));
    // (a campaign of its plan alone, which aside reads)
    const none = join(scratch, "none");
    planJob(none, { set: null });
    const plain = ["submit", "b".repeat(40), headCommit(), "--owner", "o", "--campaign", "p"];
    const stored = ["submit", commit, commit, "--owner", "o", "--campaign", "q", "--baseline"];
    const evidence = ["evidence", commit, commit, "--owner", "o", "--campaign", "e"];
    const aside = ["aside", "p", "b", "h", "--owner", "o", "--declare", declare, "--results", none];
    const rerun = [
      "rerun-shard",
      "p",
      commit,
      commit,
      jobId("c", 5),
      "--owner",
      "o",
      "--results",
      results,
    ];
    // (each step and how many of its jobs read the cases file: the plan job's and the set's)
    for (const [what, args, jobs] of [
      ["submit", plain, 17],
      ["submit --baseline", stored, 17],
      ["evidence", evidence, 18],
      ["aside", aside, 1],
      ["rerun-shard of a set shard", rerun, 1],
    ]) {
      const step = (cases) =>
        spawnSync(process.execPath, [tool, ...args], {
          encoding: "utf8",
          env: {
            ...process.env,
            CASES_JSON: cases,
            // (the base's store as sx-fill finds it: --baseline is refused without one)
            SX_FILL: what === "submit --baseline" ? "true" : "false",
            HOME: scratch,
            PATH: `${bin}:${process.env.PATH}`,
          },
        });
      const before = made();
      const refused = step("/w/a b.json");
      assert.equal(refused.status, 2, `${what}: ${refused.stderr}`);
      assert.match(refused.stderr, /^compiler-replay: CASES_JSON is /mu, what);
      assert.equal(made(), before, what);
      const wrong = step(build);
      assert.equal(wrong.status, 2, `${what}: ${wrong.stderr}`);
      assert.match(
        wrong.stderr,
        /^compiler-replay: CASES_JSON is \S+, not the corpus's cases file .*probe\.mjs --route --run --cases/mu,
        what,
      );
      assert.equal(made(), before, what);
      const run = step(caller);
      assert.equal(run.status, 0, `${what}: ${run.stderr}`);
      if (what === "submit --baseline") {
        // (the head stored capped, which sx-fill adopt takes, with no --store or --full-sizes given, #5829)
        const queued = JSON.stringify(calls().slice(before));
        for (const part of ["$SX_OUT/head-store", "--capped"])
          assert.ok(queued.includes(part), `${part} not in ${queued}`);
        assert.ok(!queued.includes("--full-sizes"), queued);
      }
      // (each job that names a --data: a batch's lines, shell-quoted, or one submission's own arguments)
      const named = calls()
        .slice(before)
        .flatMap(({ args, lines }) =>
          args[0] === "submit-batch" ? lines.filter((line) => line.includes("'--data'")) : [args],
        )
        .filter((job) => typeof job === "string" || job.includes("--data"));
      assert.equal(named.length, jobs, what);
      for (const job of named)
        if (typeof job === "string") {
          assert.ok(job.includes(`'--data' '${caller}'`), `${what}: ${job}`);
          assert.ok(
            job.includes(`'export CASES_JSON='\\''${caller}'\\''; node `),
            `${what}: ${job}`,
          );
        } else {
          assert.equal(job[job.indexOf("--data") + 1], caller, what);
          // (a rerun's command after the job it replaces, as rerun-shard writes it)
          const command = job.at(-1).replace(/^: replaces [0-9a-f]{14}; /u, "");
          assert.ok(
            command.startsWith(`export CASES_JSON='${caller}'; node `),
            `${what}: ${command}`,
          );
        }
    }
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});

test("submit, rerun-stalls and aside each remove the temporary folder they made, also when the queue refuses (#2433)", () => {
  const scratch = mkdtempSync(join(tmpdir(), "compiler-replay-steps-"));
  try {
    // (the tool's TMPDIR, empty: what it leaves there is what it made)
    const temp = join(scratch, "tmp");
    const [bin, refusing] = [join(scratch, "bin"), join(scratch, "refusing")];
    for (const folder of [temp, bin, refusing]) mkdirSync(folder);
    const calls = standInQueue(bin);
    writeFileSync(join(refusing, "sx-job"), "#!/bin/sh\necho 'the queue refuses' >&2\nexit 1\n");
    chmodSync(join(refusing, "sx-job"), 0o755);
    const step = (queue, ...args) =>
      spawnSync(process.execPath, [tool, ...args], {
        encoding: "utf8",
        env: {
          ...process.env,
          CASES_JSON: CASES_FILE,
          TMPDIR: temp,
          PATH: `${queue}:${process.env.PATH}`,
        },
      });
    const left = () => readdirSync(temp);
    // (an area's one shard, as its job leaves it: the real runner's work record of a stall)
    const results = (name, cases, exit) => {
      const root = join(scratch, name);
      const job = join(root, "p-areas", jobId("a", 0));
      write(join(job, "meta.json"), [ran("rings-0of1")]);
      const out = join(job, "out");
      write(join(out, "rings.log"), [{ area: "rings", sources: 2, runs: 8, differences: 0 }]);
      const area = join(scratch, name, "rings");
      mkdirSync(area, { recursive: true });
      writeFileSync(join(area, "g.mjs"), `export const cases = ${JSON.stringify(cases)};\n`);
      const tree = stallingTree(join(scratch, "tree"));
      const run = spawnSync(
        process.execPath,
        [join(ROOT, "tests/families/run.mjs"), area, tree, tree, "--shard", "0/1"].concat([
          "--work",
          join(out, "rings.work.jsonl"),
        ]),
        { encoding: "utf8" },
      );
      assert.equal(run.status, exit, run.stderr);
      // (the campaign's plan of that one shard, its places the run's, and the run's record named by it)
      const lines = readFileSync(join(out, "rings.work.jsonl"), "utf8")
        .trimEnd()
        .split("\n")
        .map((line) => JSON.parse(line));
      const rows = lines.slice(1, -2);
      const digest = planJob(root, {
        set: null,
        rings: [rows.map(({ generator, source, key }) => JSON.stringify([generator, source, key]))],
      });
      const plan = { digest, part: "rings", slot: "0/1" };
      write(
        join(out, "rings.work.jsonl"),
        framed("work", { ...lines[0].work, plan }, rows, lines.at(-2).total),
      );
      return root;
    };
    // (and one without a stall)
    const none = join(scratch, "none");
    planJob(none, { n: 1, set: null });
    areaAttempt(none, jobId("a", 0), 0, { n: 1 });
    const stalled = results(
      "stalled",
      [
        ["over", "over"],
        ["fine", "fine"],
      ],
      1,
    );
    const declare = join(scratch, "declare.json");
    writeFileSync(declare, '[{"pattern": "a", "reason": "a stand-in"}]');
    const submit = ["submit", "b".repeat(40), headCommit(), "--owner", "o", "--campaign", "p"];
    const stalls = (root) => ["rerun-stalls", "p", "b", "h", "--owner", "o", "--results", root];
    const aside = ["aside", "p", "b", "h", "--owner", "o", "--declare", declare, "--results", none];
    for (const [what, queue, args, status, out] of [
      ["submit", bin, submit, 0, /campaigns: p-plan, p-set, p-areas/u],
      ["submit, the queue refusing", refusing, submit, 2, /the queue refuses/u],
      ["rerun-stalls, no stall", bin, stalls(none), 0, /^no stalled source$/mu],
      ["rerun-stalls", bin, stalls(stalled), 0, /^11111111111111$/mu],
      ["rerun-stalls, the queue refusing", refusing, stalls(stalled), 2, /the queue refuses/u],
      ["aside", bin, aside, 0, /^11111111111111$/mu],
      ["aside, the queue refusing", refusing, aside, 2, /the queue refuses/u],
    ]) {
      const run = step(queue, ...args);
      assert.equal(run.status, status, `${what}: ${run.stderr}`);
      assert.match(run.stdout + run.stderr, out, what);
      assert.deepEqual(left(), [], what);
    }
    // (the queue read each step's file before the step removed it: the stall's index and aside's rows, as written)
    const read = Object.assign({}, ...calls().map(({ inputs }) => inputs));
    assert.equal(JSON.parse(read["index.json"]).entries.length, 1);
    assert.equal(read["rows.jsonl"], "\n");
    // (each step handed the queue a file in its own folder under the TMPDIR it was given; the plan job names none)
    const given = calls()
      .map(({ args }) =>
        args[0] === "submit-batch" ? args[1] : args.find((arg) => /^(index|rows)\.json/u.test(arg)),
      )
      .filter((file) => file !== undefined);
    assert.equal(given.length, 3);
    for (const file of given)
      assert.match(
        file,
        new RegExp(`^(index\\.json=|rows\\.jsonl=)?${temp}/compiler-replay-\\w{6}/`, "u"),
      );
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});
