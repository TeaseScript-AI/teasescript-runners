import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { reportOf } from "./bytes.mjs";
import { compareFamilies, compareShard } from "./bytes-shard.mjs";

const SHARD_SCRIPT = fileURLToPath(new URL("bytes-shard.mjs", import.meta.url));
const REPORT_SCRIPT = fileURLToPath(new URL("bytes.mjs", import.meta.url));
const NAME = "A Creator's Title";
/** The first 16 hex digits of `NAME`'s SHA-256, by `sha256sum`. */
const DIGEST = "2eafa6ac3126b3b8";

/**
 * A stand-in tree's `dist/` modules as one source text: every package, and every family program whose globals name
 * `hostValue`, compiles to one plan, generated at `version`, with `body` in its release module and `places` in its
 * release table; `refuses` names the forms it refuses, each at `refusal`; `throws` the form whose generation fails
 * otherwise; `resume` is the plan's resume places.
 */
function distOf({
  version = 69,
  body = "return 1;",
  places = [],
  refuses = [],
  refusal = ["instruction:x", 3],
  resume = [[0, ["entry"]]],
  throws = null,
} = {}) {
  return `
export class GenerationRefused extends Error {
  constructor(form, instruction) { super(form); this.form = form; this.instruction = instruction; }
}
export class PackageFolder { async scan() { return { sources: [], images: [], unreadable: [] }; } }
export const compilePlayerProject = () => ({ plan: { instructions: [] } });
export const compileProject = (files, { globals }) =>
  ({ plan: globals.includes("hostValue") ? { instructions: [] } : null });
export const planWaits = () => ({});
export const serializeValidatedRuntimeJson = (value) => JSON.stringify(value);
export const planJson = serializeValidatedRuntimeJson;
export const resumePlaces = () => new Map(${JSON.stringify(resume)});
export function generateJavaScript(plan, options = {}) {
  const form = options.form ?? "release";
  if (${JSON.stringify(throws)} === form) throw new Error("a defect of the generator");
  if (${JSON.stringify(refuses)}.includes(form)) throw new GenerationRefused(...${JSON.stringify(refusal)});
  const debug = form === "debug";
  return {
    module: "// TeaseScript program" + (debug ? ", debug form" : "") + ". Generator ${version}. Plan sha256 0.\\n" +
      (debug ? "return 1;" : ${JSON.stringify(body)}),
    table: { format: "t", generator: ${version}, places: debug ? [] : ${JSON.stringify(places)} },
  };
}`;
}

/** A side as `sideOf` loads it, from a data URL of `distOf(change)`. */
const sideWith = async (change) =>
  import(`data:text/javascript,${encodeURIComponent(distOf(change))}`);

/** A packages folder holding one package named `NAME`. */
function packagesFolder(t) {
  const folder = mkdtempSync(path.join(tmpdir(), "bytes-test-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  mkdirSync(path.join(folder, NAME));
  return folder;
}

const EQUAL = {
  packages: 1,
  "plan.equal": 1,
  "places.equal": 1,
  "release.module.equal": 1,
  "release.table.equal": 1,
  "debug.module.equal": 1,
  "debug.table.equal": 1,
};

/** The shard's result over one package, the head side `distOf(change)`, the base side `distOf(baseChange)`. */
async function compared(change, baseChange = {}) {
  // (the stand-in `PackageFolder` reads no folder)
  return compareShard(await sideWith(baseChange), await sideWith(change), "/packages", [NAME]);
}

test("bytes: two outputs that differ only in the generator's version are equal", async () => {
  assert.deepEqual(await compared({ version: 70 }), {
    counts: EQUAL,
    planned: 1,
    differing: [],
    errors: [],
  });
});

test("bytes: a release module a byte apart differs in its module alone", async () => {
  const { counts, differing } = await compared({ body: "return 2;" });
  assert.deepEqual(counts, withKey(EQUAL, "release.module", "differs"));
  assert.deepEqual(differing, [{ package: DIGEST, apart: ["release.module.differs"] }]);
});

test("bytes: a release table apart differs in its table alone", async () => {
  const { counts, differing } = await compared({ places: [1] });
  assert.deepEqual(counts, withKey(EQUAL, "release.table", "differs"));
  assert.deepEqual(differing, [{ package: DIGEST, apart: ["release.table.differs"] }]);
});

test("bytes: a form both sides refuse at one form and instruction is refused alike", async () => {
  const { counts, differing } = await compared({ refuses: ["debug"] }, { refuses: ["debug"] });
  assert.deepEqual(counts, { ...withoutForm(EQUAL, "debug"), "debug.refused.alike": 1 });
  assert.deepEqual(differing, []);
});

test("bytes: a form one side refuses is refused on that side only", async () => {
  const { counts, differing } = await compared({ refuses: ["release"] });
  assert.deepEqual(counts, { ...withoutForm(EQUAL, "release"), "release.refused.headOnly": 1 });
  assert.deepEqual(differing, [{ package: DIGEST, apart: ["release.refused.headOnly"] }]);
});

test("bytes: resume places apart differ", async () => {
  const { counts } = await compared({
    resume: [
      [0, ["entry"]],
      [3, ["await"]],
    ],
  });
  assert.deepEqual(counts, { ...withoutKey(EQUAL, "places.equal"), "places.differs": 1 });
});

test("bytes: a family program compiles with its own globals, and one whose release module is apart differs", async () => {
  const programs = [
    { name: NAME, files: [], globals: ["hostValue"] },
    { name: "without its global", files: [], globals: [] },
  ];
  const { counts, differing } = await compareFamilies(
    await sideWith({}),
    await sideWith({ body: "return 2;" }),
    programs,
  );
  const { packages: _, ...planned } = withKey(EQUAL, "release.module", "differs");
  assert.deepEqual(counts, { ...planned, programs: 2, "plan.neither": 1 });
  assert.deepEqual(differing, [{ program: DIGEST, apart: ["release.module.differs"] }]);
});

test("bytes: a program both sides plan counts as planned when its comparison then throws", async () => {
  const programs = [{ name: NAME, files: [], globals: ["hostValue"] }];
  const result = await compareFamilies(
    await sideWith({}),
    await sideWith({ throws: "debug" }),
    programs,
  );
  assert.deepEqual(result, { counts: { errors: 1 }, planned: 1, differing: [], errors: [DIGEST] });
});

test("bytes: no package name reaches the job's output or the report", async (t) => {
  const packages = packagesFolder(t);
  const trees = mkdtempSync(path.join(tmpdir(), "bytes-trees-"));
  t.after(() => rmSync(trees, { recursive: true, force: true }));
  for (const [side, change] of [
    ["base", {}],
    ["head", { body: "return 2;" }],
  ]) {
    const dist = path.join(trees, side, "dist");
    const text = distOf(change);
    for (const file of [
      "playground/package-folder.js",
      "player/runtime/compile-project.js",
      "src/compiler.js",
      "src/compiler/javascript/generate.js",
      "src/compiler/javascript/refusal.js",
      "src/plan/waits.js",
      "src/plan/resume-rows.js",
      "src/runtime/snapshot/checkpoint-json.js",
    ]) {
      mkdirSync(path.dirname(path.join(dist, file)), { recursive: true });
      // (one module for every file, so that each side's `GenerationRefused` is the one its generator throws)
      const generator = `./${path.relative(path.dirname(file), "src/compiler/javascript/generate.js")}`;
      writeFileSync(
        path.join(dist, file),
        file.endsWith("generate.js") ? text : `export * from "${generator}";`,
      );
    }
  }
  const out = path.join(trees, "out");
  mkdirSync(out);
  const job = spawnSync(
    process.execPath,
    [SHARD_SCRIPT, path.join(trees, "base"), path.join(trees, "head"), packages, "0", "1", "token"],
    { encoding: "utf8", env: { ...process.env, SX_OUT: out } },
  );
  assert.equal(job.status, 0, job.stderr);
  const result = JSON.parse(readFileSync(path.join(out, "bytes.json"), "utf8"));
  assert.equal(result.counts["release.module.differs"], 1);
  const { lines } = reportOf([{ id: "1", outcome: "done", result }]);
  for (const text of [job.stdout, job.stderr, JSON.stringify(result), JSON.stringify(lines)])
    for (const part of [NAME, "Creator", packages]) assert.ok(!text.includes(part), part);
});

test("bytes: the report sums the shards and is incomplete without each shard of one run once", () => {
  const shard = (index, counts, differing = [], run = "token", planned = 0) => ({
    id: `job${index}`,
    outcome: "done",
    result: { run, shard: index, shards: 2, counts, planned, differing, errors: [] },
  });
  const apart = { package: "0123456789abcdef", apart: ["places.differs"] };
  assert.deepEqual(
    reportOf([
      shard(0, { packages: 1, "plan.neither": 1 }),
      shard(1, { packages: 2, "places.differs": 1, "plan.neither": 1 }, [apart]),
    ]),
    {
      lines: [
        { jobs: 2, planned: 0, counts: { packages: 3, "places.differs": 1, "plan.neither": 2 } },
        {
          verdict: "differs",
          differing: [apart],
          errors: [],
          failed: [],
          notEnded: [],
          missing: [],
        },
      ],
      status: 1,
    },
  );
  assert.equal(
    reportOf([
      shard(0, { packages: 2, "plan.equal": 1, "plan.neither": 1 }, [], "token", 1),
      shard(1, { packages: 1, errors: 1 }, [], "token", 1),
    ]).lines[0].planned,
    2,
  );
  // A shard written before it counted `planned`: its plans, unless a package threw there.
  const saved = (index, counts) => {
    const { planned: _, ...result } = shard(index, counts).result;
    return { id: `job${index}`, outcome: "done", result };
  };
  const savedPlanned = (counts) =>
    reportOf([shard(0, { packages: 1, "plan.equal": 1 }, [], "token", 1), saved(1, counts)])
      .lines[0].planned;
  assert.equal(savedPlanned({ packages: 2, "plan.equal": 1, "plan.differs": 1 }), 3);
  assert.equal(savedPlanned({ packages: 2, "plan.equal": 1, errors: 1 }), null);
  assert.equal(reportOf([shard(0, { packages: 1 }), shard(1, { packages: 1 })]).status, 0);
  const { lines, status } = reportOf([shard(0, { packages: 1 }), shard(0, { packages: 1 })]);
  assert.deepEqual([lines[1].verdict, lines[1].missing, status], ["incomplete", [0, 1], 3]);
  const failedOne = {
    verdict: "incomplete",
    differing: [],
    errors: [],
    failed: ["job1"],
    notEnded: [],
    missing: [1],
  };
  for (const other of [
    shard(1, { packages: 1 }, [], "another"),
    { id: "job1", outcome: "failed" },
    { id: "job1", outcome: "no readable result" },
    { id: "job1", outcome: "no results" },
  ])
    assert.deepEqual(reportOf([shard(0, { packages: 1 }), other]).lines[1], failedOne);
  // (no shard's count known, so none missing)
  assert.equal(reportOf([{ id: "job0", outcome: "not ended" }]).status, 3);
});

test("bytes: a report names a running job with no results not ended, and the command again, and an ended one failed", (t) => {
  const home = mkdtempSync(path.join(tmpdir(), "bytes-home-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const [running, failed] = ["0123456789abcd", "0123456789abce"];
  // (a wait whose bound ran out, and the jobs' states; the failed one's results were not collected)
  const states = JSON.stringify([
    { id: running, state: "running" },
    { id: failed, state: "failed" },
  ]);
  writeFileSync(
    path.join(home, "sx-job"),
    `#!/bin/sh\n[ "$1" = status ] && echo '${states}' && exit 0\nexit 3\n`,
    { mode: 0o755 },
  );
  const reported = spawnSync(
    process.execPath,
    [REPORT_SCRIPT, "report", "--owner", "o", running, failed],
    { encoding: "utf8", env: { ...process.env, HOME: home, PATH: `${home}:${process.env.PATH}` } },
  );
  assert.equal(reported.status, 3, reported.stderr);
  assert.deepEqual(JSON.parse(reported.stdout.split("\n")[1]), {
    verdict: "incomplete",
    differing: [],
    errors: [],
    failed: [failed],
    notEnded: [running],
    missing: [],
  });
  for (const words of [
    "1 of 2 jobs not ended",
    `node tools/generated-comparison/bytes.mjs report --owner o ${running} ${failed}`,
  ])
    assert.ok(reported.stderr.includes(words), reported.stderr);
});

function withKey(counts, part, outcome) {
  return { ...withoutKey(counts, `${part}.equal`), [`${part}.${outcome}`]: 1 };
}

function withoutKey(counts, key) {
  return Object.fromEntries(Object.entries(counts).filter(([name]) => name !== key));
}

function withoutForm(counts, form) {
  return Object.fromEntries(
    Object.entries(counts).filter(([name]) => !name.startsWith(`${form}.`)),
  );
}
