import assert from "node:assert/strict";
import { spawnSync, type SpawnSyncReturns } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import {
  runner,
  stalls,
  writeLibrary,
} from "../helpers/families-runner/families-runner-stand-ins.js";

const planner = resolve("tests/families/plan.mjs");
const replay = resolve("tools/compiler-replay.mjs");

/**
 * A built tree's oracle library: every source publishes the same on both trees, `x` throws in every mode, and `u`'s
 * publication does not parse on either tree.
 */
const library = (mark: string) => `export const MODES = [false, true].flatMap((reversed) =>
  [false, true].map((unshared) => ({ reversed, unshared })),
);
export function publication(files) {
  if (files[0].source === "x") throw new TypeError("${mark}");
  if (files[0].source === "u") return null;
  return '["published","",[],""]';
}
`;

/**
 * A campaign's folder: trees `base` and `head` (and `other`, a base of another build), each holding the area `rings`
 * of the sources `a` to `d` (and `e` where `FAMILIES_EXTRA` is 1 as the generator loads), and a results folder; its
 * plan and jobs capped at the runner's default, or of every size with `full`.
 */
function campaign(t: test.TestContext, sources = ["a", "b", "c", "d"], { full = false } = {}) {
  const sizes = full ? ["--full-sizes"] : [];
  const folder = mkdtempSync(join(tmpdir(), "families-coverage-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const cases = JSON.stringify(sources.map((name) => [name, name]));
  for (const [tree, mark] of [
    ["base", "same"],
    ["head", "same"],
    ["other", "another build"],
  ] as const) {
    mkdirSync(join(folder, tree, "dist", "tests", "helpers"), { recursive: true });
    writeFileSync(join(folder, tree, "package.json"), '{ "type": "module" }\n');
    writeLibrary(join(folder, tree), library(mark));
    mkdirSync(join(folder, tree, "tests", "families", "rings"), { recursive: true });
    writeFileSync(
      join(folder, tree, "tests", "families", "rings", "g.mjs"),
      `export const cases = [...${cases}, ...(process.env.FAMILIES_EXTRA === "1" ? [["e", "e"]] : [])];\n`,
    );
  }
  const at = (tree: string) => join(folder, tree);
  const area = join(folder, "head", "tests", "families", "rings");
  const run = (args: string[], env: NodeJS.ProcessEnv = {}): SpawnSyncReturns<string> =>
    spawnSync(process.execPath, args, { encoding: "utf8", env: { ...process.env, ...env } });
  const plan = (name: string, areas: string[], base = "base") => {
    const file = join(folder, name);
    const made = run([
      planner,
      at(base),
      at("head"),
      "--out",
      file,
      ...sizes,
      ...areas.flatMap((a) => ["--area", a]),
    ]);
    assert.equal(made.status, 0, made.stderr);
    return { file, digest: String(JSON.parse(made.stdout).plan) };
  };
  /**
   * An area job of campaign `p` in the results folder, queue record and all: `run.mjs` over `rings` as `rings-<i>of<n>`
   * (`--shard i/n`) under `planFile`, in the job folder `id` where given. Its exit status.
   */
  let jobs = 0;
  const job = (planFile: string, i: number, n: number, base = "base", id?: string, own = sizes) => {
    jobs += 1;
    const folderId = id ?? `a${jobs.toString(16).padStart(13, "0")}`;
    const out = join(folder, "results", "p-areas", folderId, "out");
    mkdirSync(out, { recursive: true });
    const ran = run([
      runner,
      area,
      at(base),
      at("head"),
      "--shard",
      `${i}/${n}`,
      "--work",
      join(out, "rings.work.jsonl"),
      "--out",
      join(out, "rings.differences.jsonl"),
      "--plan",
      planFile,
      ...own,
    ]);
    writeFileSync(join(out, "rings.log"), ran.stdout);
    const record = { name: `rings-${i}of${n}`, exit: ran.status, worker: "desktop" };
    const outcome = ran.status === 0 ? "done" : `exit ${ran.status}`;
    writeFileSync(
      join(folder, "results", "p-areas", folderId, "meta.json"),
      `${JSON.stringify({ ...record, outcome, oom: [], timed_out: false, lost_test_files: null })}\n`,
    );
    return ran;
  };
  const planJob = (planFile: string) => {
    const out = join(folder, "results", "p-plan", "f0000000000000", "out");
    mkdirSync(out, { recursive: true });
    writeFileSync(join(out, "plan.json"), readFileSync(planFile));
    writeFileSync(
      join(folder, "results", "p-plan", "f0000000000000", "meta.json"),
      `${JSON.stringify({ name: "plan", exit: 0, outcome: "done", oom: [], timed_out: false, lost_test_files: null })}\n`,
    );
  };
  const collect = (more: string[] = []) => {
    const json = join(folder, `report-${jobs}.json`);
    const ran = run([
      replay,
      "collect",
      "p",
      "--results",
      join(folder, "results"),
      "--json",
      json,
      ...more,
    ]);
    return { ...ran, report: ran.status === 2 ? null : JSON.parse(readFileSync(json, "utf8")) };
  };
  return { folder, at, area, run, plan, job, planJob, collect };
}

test("a replay's plan slots the places of the head tree's area, and a job shared out otherwise, of another base build or whose generator gives other places exits 2 before its first source (#3304)", (t) => {
  const { folder, at, run, plan, job } = campaign(t);
  const { file } = plan("plan.json", ["rings=2"]);
  const read = JSON.parse(readFileSync(file, "utf8"));
  assert.deepEqual(
    read.parts.map(
      ({ part, places, slots }: { part: string; places: string[]; slots: unknown }) => [
        part,
        places.length,
        slots,
      ],
    ),
    [
      [
        "rings",
        4,
        [
          { slot: "0/2", places: [0, 2] },
          { slot: "1/2", places: [1, 3] },
        ],
      ],
    ],
  );
  const short = run([planner, at("base"), at("head"), "--out", join(folder, "none.json")]);
  assert.equal(short.status, 2);
  assert.match(short.stderr, /owes every area of the head tree once: rings not given/u);
  const { file: pooled } = plan("pooled.json", ["rings=items"]);
  const work = join(folder, "refused.work.jsonl");
  for (const [shard, base, env, why, planned] of [
    ["0/2", "base", {}, /rings is shared out otherwise than the plan/u, pooled],
    ["0/2", "other", {}, /the base tree is not the plan's/u, file],
    ["0/2", "base", { FAMILIES_EXTRA: "1" }, /compares otherwise than the plan \(plan\)/u, file],
  ] as const) {
    const refused = run(
      [
        runner,
        join(at("head"), "tests/families/rings"),
        at(base),
        at("head"),
        "--shard",
        shard,
        "--work",
        work,
        "--out",
        join(folder, "refused.jsonl"),
        "--plan",
        planned,
      ],
      env,
    );
    assert.equal(refused.status, 2, refused.stderr);
    assert.match(refused.stderr, why);
    assert.equal(readFileSync(work, "utf8"), "");
  }
  assert.equal(job(file, 0, 2).status, 0);
});

test("collect gives each part one coverage value against the plan: full and equal, exit 0 with --full-sizes, where each slot of a --full-sizes plan stands once; else the missing slots, or a record of another plan refused and left out of the tallies, named, exit 3; a campaign without a plan job refused (#3304)", (t) => {
  const { plan, job, planJob, collect } = campaign(t, ["a", "b@512"], { full: true });
  const { file, digest } = plan("plan.json", ["rings=2"]);
  const unplanned = collect();
  assert.equal(unplanned.status, 2);
  assert.match(unplanned.stderr, /p-plan: no plan job: a campaign submitted before #3304/u);
  planJob(file);
  const none = collect();
  assert.equal(none.status, 3, none.stderr);
  assert.deepEqual(none.report.coverage.rings.slots.missing, ["0/2", "1/2"]);
  assert.equal(job(file, 0, 2).status, 0);
  const half = collect();
  assert.equal(half.status, 3);
  assert.deepEqual(half.report.coverage.rings.slots.missing, ["1/2"]);
  assert.equal(half.report.coverage.rings.missing.length, 1);
  assert.equal(job(file, 1, 2).status, 0);
  const whole = collect(["--full-sizes"]);
  assert.equal(whole.status, 0, whole.stdout);
  assert.equal(whole.report.coverage.rings.state, "full");
  // (shard 1's attempt rewritten as a run under another campaign's plan, of another base build)
  const { file: other } = plan("other.json", ["rings=2"], "other");
  assert.equal(job(other, 1, 2, "other", "a0000000000002").status, 0);
  const foreign = collect();
  assert.equal(foreign.status, 3);
  assert.deepEqual(
    foreign.report.coverage.rings.slots.refused.map(
      ({ slot, why }: { slot: string; why: string }) => [slot, why],
    ),
    [["1/2", "a record of another plan"]],
  );
  assert.equal(foreign.report.plan, digest);
  assert.equal(foreign.report.areas.rings.shards, 1);
});

test("collect reads a part of every size whose slots stand once as full and stalls.mjs as complete, a source that threw or did not parse on both trees named unresolved, and stalls.mjs without a plan never closed (#3304)", (t) => {
  const { run, plan, job, planJob, collect, folder } = campaign(t, ["u", "x"], { full: true });
  const { file } = plan("plan.json", ["rings=2"]);
  planJob(file);
  assert.equal(job(file, 0, 2).status, 0);
  assert.equal(job(file, 1, 2).status, 1);
  const whole = collect();
  assert.equal(whole.status, 1, whole.stdout);
  assert.equal(whole.report.coverage.rings.state, "full");
  assert.deepEqual(
    whole.report.coverage.rings.unresolved
      .map(({ place, why }: { place: string; why: string }) => [JSON.parse(place)[1], why])
      .sort(),
    [
      ["u", "unparsed"],
      ["x", "exceptions"],
    ],
  );
  assert.match(whole.stdout, /^rings: \d+ exceptions$/mu);
  const records = ["a0000000000001", "a0000000000002"].map((id) =>
    join(folder, "results", "p-areas", id, "out", "rings.work.jsonl"),
  );
  const area = (args: string[]) => {
    const ran = run([stalls, ...args]);
    return {
      status: ran.status,
      line: JSON.parse(ran.stdout.split("\n").find((l) => l.startsWith('{"area"'))!),
    };
  };
  const planned = area([...records, "--plan", file]);
  assert.equal(planned.line.complete, true);
  const unplanned = area(records);
  assert.deepEqual([unplanned.status, unplanned.line.complete], [1, null]);
});

test("a capped plan's part leaves a source above the cap out and reads complete within the cap, never full: collect --full-sizes refuses it, exit 3, and a shard of every size is refused under it; run.mjs refuses --max-size with --full-sizes, an option it does not declare, and an option without its value (a flag in its place), as plan.mjs does (#3280)", (t) => {
  const { run, area, at, plan, job, planJob, collect } = campaign(t, ["a", "b@512"]);
  for (const [given, why] of [
    [["--max-size", "8", "--full-sizes"], /--max-size caps a comparison/u],
    [["--max-sizes", "8"], /--max-sizes: no option of this runner/u],
    [["--max-size"], /--max-size needs a value/u],
    [["--work", "--full-sizes"], /--work needs a value/u],
  ] as const) {
    const refused = run([runner, area, at("base"), at("head"), ...given]);
    assert.equal(refused.status, 2);
    assert.match(refused.stderr, why);
  }
  const swallowed = run([
    planner,
    at("base"),
    at("head"),
    "--out",
    "--full-sizes",
    "--area",
    "rings=1",
  ]);
  assert.deepEqual([swallowed.status, /--out needs a value/u.test(swallowed.stderr)], [2, true]);
  const { file } = plan("plan.json", ["rings=1"]);
  planJob(file);
  const wider = job(file, 0, 1, "base", "a00000000000ff", ["--full-sizes"]);
  assert.deepEqual(
    [wider.status, /runs another scope than the plan/u.test(wider.stderr)],
    [2, true],
  );
  assert.equal(job(file, 0, 1).status, 0);
  const [read, gate] = [collect(), collect(["--full-sizes"])];
  assert.deepEqual(
    [
      read.status,
      gate.status,
      read.report.coverage.rings.state,
      read.report.coverage.rings.planned,
    ],
    [0, 3, "complete", 1],
  );
  assert.match(gate.stdout, /^rings: complete within ≤ 256$/mu);
});
