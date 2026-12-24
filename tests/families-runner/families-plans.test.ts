import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { Worker } from "node:worker_threads";
import { withConsumerOrder } from "../../src/type-inference/core/consumers.js";
import { sharing } from "../../src/type-inference/core/sharing.js";
import { withSolverSeam } from "../../src/type-inference/core/solver.js";
import { HELD_MODES } from "../helpers/type-core-held-host.js";
import { inMode, MODES } from "../helpers/type-core-oracles.js";
import { framedRecord } from "../helpers/families-runner/families-runner-stand-ins.js";

const tool = resolve("tests/families/plans.mjs");

/**
 * Each tree's order of its modes' names (#2342): neither `HELD_MODES`' order, the oracle's `MODES`', nor alphabetical,
 * and no name at the same position in both, so that pairing by position fails every mode.
 */
const ORDERS = {
  base: ["reversed, unshared", "forward", "reversed", "forward, unshared"],
  head: ["forward, unshared", "reversed", "reversed, unshared", "forward"],
};

/**
 * A built tree's modules as the plans comparison loads them: a ledger whose allowance is 1,000 or a test's, and a compile
 * that charges it by its source: `over` 5,000 units (past 4 times the allowance), `slow` 300 after waiting 700 ms in
 * every run (its eight runs together past a 3 s safety net, each within it), `hang` 1 after waiting 6 s, `heavier` and
 * `lighter` 400 and 250 on the head (work apart, the plan not), any other 300;
 * the held family's stop search, one analysis at a test allowance of 10, 300 for `stopped` (30 times that allowance,
 * within 4 times its natural one) and 5,000 for `searched` (past 4 times its natural one), each at its one settled stop
 * 300; `settling` waits 1.8 s in the head's first compile and as the base's next search starts (each within a 3 s
 * net, together past it), `lost` 6 s as its search starts. (#1850: margins of over a second either way, which a loaded
 * worker keeps, where a 0.5 s net left 200 ms.) Each tree's four modes are named as `HELD_MODES`' are, in an order of its
 * own (`ORDERS`), and a compile's plan holds the name of the mode it ran in, so modes paired by position differ. For
 * every record form (R20): `exits` ends its worker; `over at demand <n>` charges 5,000 at that demand, and `overstop`
 * at its stop's allowance; an `apart…` source's plan on the head names its demand and allowance, so every pair differs;
 * the stop search throws for `throws`; the analysis charges 5,000 for `overanalysis` and nothing for
 * `apart-zero-questions`; the one stop of `apart-stop <n>` and `overstop <n>` is at the allowance `<n>`, of any
 * other at 10; and `lists`, `empty-base`, `empty-head` and `duplicates` have a stop list of each tree's own: at edge
 * allowances out of order, empty on one tree, and one allowance twice (#2340).
 */
const MODULES: Record<string, string> = {
  "src/type-inference/core/budget.js": `let test = null;
export class WorkLedger {
  constructor(allowance) {
    this.allowance = allowance;
  }
  charge() {}
}
export const ledger = () => new WorkLedger(test ?? 1000);
export function withTestAllowance(allowance, run) {
  test = allowance;
  try {
    return run();
  } finally {
    test = null;
  }
}
export function withTestDemandAllowance(demand, run) {
  globalThis.demand = demand;
  try {
    return run();
  } finally {
    globalThis.demand = undefined;
  }
}
`,
  "src/compiler.js": `import { ledger } from "./type-inference/core/budget.js";
import { analyseCore } from "./type-inference/core/answers.js";
const wait = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
let settling = import.meta.url.includes("/head/");
let thrown = false;
export function compileProjectWithBackend(files) {
  const source = files[0].source;
  if (source === "settling" && settling) (settling = false), wait(1800);
  if (source === "slow") wait(700);
  if (source === "hang") wait(6000);
  if (source === "failing" && import.meta.url.includes("/base/")) throw new Error("fails");
  if (source === "exits") process.exit(3);
  // (a throw that waits for the compile and its record: the worker's event loop runs it only after both, #2426)
  if (source === "async-after" && !thrown) (thrown = true), setTimeout(() => { throw new Error("async after record"); });
  const over =
    source === "over" ||
    source === \`over at demand \${globalThis.demand}\` ||
    (source.startsWith("overstop") && ledger().allowance !== 1000);
  const head = import.meta.url.includes("/head/");
  // (one question asked on the head alone: its questions apart, its plan and work not)
  if (head && source === "asks") analyseCore({}).at();
  const work = { heavier: head ? 400 : 300, lighter: head ? 250 : 300, hang: 1 }[source];
  ledger().charge("frames", over ? 5000 : (work ?? 300));
  const apart = import.meta.url.includes("/head/") && source.startsWith("apart")
    ? { demand: String(globalThis.demand), allowance: ledger().allowance }
    : {};
  // (the head's plans of a raised version, which no row counts, #8593)
  const plan = { version: head ? 2 : 1, instructions: [], mode: globalThis.heldMode, ...apart };
  return { plan, diagnostics: [] };
}
export const compileSourceWithBackend = (source) => compileProjectWithBackend([{ source }]);
`,
  "src/type-inference/core/backend.js": "export const CORE_BACKEND = {};\n",
  "src/type-inference/core/answers.js": `import { ledger } from "./budget.js";
class Answers {
  at() {}
}
export function analyseCore(request) {
  if (request.source !== undefined && request.source !== "apart-zero-questions")
    ledger().charge("frames", request.source === "overanalysis" ? 5000 : 300);
  return new Answers();
}
`,
  "tests/helpers/type-core-analysis.js": `export const coreRequest = (files) => ({ source: files[0].source });\n`,
  "tests/helpers/type-core-held-host.js": `import { WorkLedger } from "../../src/type-inference/core/budget.js";
const wait = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const names = import.meta.url.includes("/head/") ? ${JSON.stringify(ORDERS.head)} : ${JSON.stringify(ORDERS.base)};
export const HELD_MODES = names.map((name) => ({
  name,
  run: (f) => {
    globalThis.heldMode = name;
    try {
      return f();
    } finally {
      globalThis.heldMode = undefined;
    }
  },
}));
export const heldFamily = () =>
  ["stopped", "searched", "settling", "lost"].map((name) => ({ name, source: name, slice: true }));
let settling = import.meta.url.includes("/base/");
export function heldStops(c, mode) {
  if (c.name === "settling" && settling) (settling = false), wait(1800);
  if (c.name === "lost") wait(6000);
  if (c.name === "throws") throw new Error("search failed");
  mode.run(() => new WorkLedger(10).charge("frames", c.name === "searched" ? 5000 : 300));
  const walk = (...allowances) => allowances.map((allowance) => ({ allowance, phase: "walk" }));
  const lists = {
    lists: [
      [
        { allowance: 0, phase: "walk" },
        { allowance: -1, phase: "walk" },
        { allowance: 0.5, phase: "read" },
        { allowance: NaN, phase: "walk" },
        { allowance: Infinity, phase: "removed" },
      ],
      [
        { allowance: Infinity, phase: "walk" },
        { allowance: 2, phase: "read" },
        { allowance: 10, phase: "added" },
      ],
    ],
    "empty-base": [[], walk(5)],
    "empty-head": [walk(5), []],
    duplicates: [walk(1, 1), walk(1)],
  }[c.name];
  if (lists !== undefined) return lists[import.meta.url.includes("/head/") ? 1 : 0];
  const [, at] = /^(?:apart-stop|overstop) (.+)$/.exec(c.name) ?? [];
  return [{ allowance: at === undefined ? 10 : Number(at), phase: "admission" }];
}
`,
};

test("the plans comparison stalls a run past its unit limit, not a slow one, and counts its safety net apart (#1647)", (t) => {
  const folder = mkdtempSync(join(tmpdir(), "families-plans-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  // (two trees, so that each loads its own ledger, as two builds do)
  built(
    folder,
    ["fine", "over", "slow", "hang"].map((s) => [s, s]),
  );
  const plans = (set: string, out: string, ...more: string[]) => {
    const ran = spawnSync(
      process.execPath,
      [
        tool,
        join(folder, "base"),
        join(folder, "head"),
        set,
        "--timeout",
        "3",
        // (a worker's start waits apart from the net, so that a slow start under load is no refusal: #2876)
        "--ready",
        "600",
        "--out",
        out,
        ...more,
      ],
      { encoding: "utf8" },
    );
    const records = framedRecord(out, "set").rows;
    const summary: Record<string, unknown> = JSON.parse(ran.stdout.trim());
    return { ran, records, summary };
  };
  const area = plans("area", join(folder, "area.jsonl"));
  assert.equal(area.ran.status, 1, area.ran.stderr);
  const outcome = (name: string) => {
    const { stalled, uncharged, run, work, allowance, differing } = area.records.find(
      (record) => record.name === `cases.mjs/${name}`,
    )!;
    return { stalled, uncharged, run, work, allowance, differing };
  };
  // (past 4 times its allowance on the base's first run: a stall, by its units, named by its run)
  assert.deepEqual(outcome("over"), {
    stalled: "units",
    uncharged: undefined,
    run: { tree: "base", mode: "reversed, unshared", at: "natural" },
    work: 5000,
    allowance: 1000,
    differing: undefined,
  });
  // (slow, within its limit and each run within the safety net: compared, and equal; a run past the net with no units:
  // uncharged, no stall)
  for (const name of ["fine", "slow"]) assert.equal(outcome(name).differing, 0, name);
  // (each mode by its name, in the base's order, compared with the head's mode of that name: equal, #2342)
  const { modes } = area.records.find((record) => record.name === "cases.mjs/fine")!;
  assert.ok(Array.isArray(modes));
  assert.deepEqual(
    modes.map((entry: Record<string, unknown>) => ({ mode: entry.mode, same: entry.same })),
    ORDERS.base.map((mode) => ({ mode, same: true })),
  );
  assert.deepEqual(outcome("hang"), {
    stalled: undefined,
    uncharged: "safety net 3 s",
    run: { tree: "base", mode: "reversed, unshared", at: "natural" },
    work: undefined,
    allowance: undefined,
    differing: undefined,
  });
  const counted = ({ summary }: { summary: Record<string, unknown> }) => {
    const { sources, resumed, runs, differing, stalled, uncharged, units } = summary;
    return { sources, resumed, runs, differing, stalled, uncharged, units };
  };
  const recorded = { sources: 4, runs: 8, differing: 0, stalled: 1, uncharged: 1, units: 4 };
  assert.deepEqual(counted(area), { ...recorded, resumed: 0 });
  // (again with the same --out: nothing runs again, and the recorded stall and safety net still count)
  const again = plans("area", join(folder, "area.jsonl"));
  assert.equal(again.ran.status, 1, again.ran.stderr);
  assert.deepEqual(counted(again), { ...recorded, resumed: 4 });
  assert.equal(again.records.length, 4);
  // (at a test allowance of 10, 300 units are within 4 times the source's natural allowance, in the stop search and at
  // the stop; the search's own analysis past it is a stall, named by its run; the search's own work is a run of its
  // own for the safety net: after a slow compile it is no safety net reached, and lost, it is named)
  const held = plans("held", join(folder, "held.jsonl"), "--stops");
  assert.equal(held.ran.status, 1, held.ran.stderr);
  assert.deepEqual(
    held.records.map(({ name, stalled, uncharged, run, work, allowance }) => ({
      name,
      stalled,
      uncharged,
      run,
      work,
      allowance,
    })),
    [
      { name: "stopped" },
      {
        name: "searched",
        stalled: "units",
        run: { tree: "base", mode: "reversed, unshared", at: "stop search", analysis: 1 },
        work: 5000,
        allowance: 1000,
      },
      { name: "settling" },
      {
        name: "lost",
        uncharged: "safety net 3 s",
        run: { tree: "base", mode: "reversed, unshared", at: "stop search, between", analysis: 0 },
      },
    ].map((record) => ({
      stalled: undefined,
      uncharged: undefined,
      run: undefined,
      work: undefined,
      allowance: undefined,
      ...record,
    })),
  );
  assert.equal(held.summary.runs, 16);
});

test("the plans comparison resumes a source by its name and key, so a recorded one does not stand for its namesake (#2254)", (t) => {
  const folder = mkdtempSync(join(tmpdir(), "families-plans-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  built(folder, [
    ["twin", "first"],
    ["twin", "second"],
    ["twin", "first"],
  ]);
  const out = join(folder, "area.jsonl");
  const run = (...more: string[]) =>
    spawnSync(
      process.execPath,
      [tool, join(folder, "base"), join(folder, "head"), "area", ...more, "--out", out],
      { encoding: "utf8" },
    );
  const plans = () => {
    const ran = run();
    assert.equal(ran.status, 0, ran.stderr);
    const records = framedRecord(out, "set").rows;
    return { records, resumed: JSON.parse(ran.stdout.trim()).resumed };
  };
  /** A run given `out` that is refused, naming `why`, and leaves the record as it was. */
  const refusedBy = (why: RegExp, ...more: string[]) => {
    const before = readFileSync(out, "utf8");
    const ran = run(...more);
    assert.equal(ran.status, 2, ran.stderr);
    assert.match(ran.stderr, why);
    assert.equal(readFileSync(out, "utf8"), before);
  };
  const [first, second] = plans().records;
  assert.equal(first!.name, second!.name);
  assert.notEqual(first!.key, second!.key);
  const header = `${readFileSync(out, "utf8").split("\n")[0]}\n`;
  // (the first recorded, its run cut short: the second still runs)
  writeFileSync(out, `${header}${JSON.stringify(first)}\n`);
  const resumed = plans();
  assert.equal(resumed.resumed, 1);
  assert.deepEqual(resumed.records, [first, second, first]);
  // (what a cut drops, and nothing else: a last line without its line end, then a whole summary line with no end after
  // it; a whole line of no form at its place is a fault, the resume refused)
  const ended = readFileSync(out, "utf8").split("\n");
  writeFileSync(out, `${ended.slice(0, -2).join("\n")}\n${ended.at(-2)!.slice(0, 9)}`);
  assert.deepEqual(plans(), { records: [first, second, first], resumed: 3 });
  writeFileSync(out, `${header}${JSON.stringify(first)}\n{"summary":false}\n`);
  refusedBy(/:3: row: of none of its 3 forms/u);
  // (a row of no source of this run, here a key no source has, refused; a place the selection holds twice, recorded three
  // times, refused)
  writeFileSync(out, `${header}${JSON.stringify({ ...first, key: "0".repeat(64) })}\n`);
  refusedBy(/holds a row of no source of this run/u);
  writeFileSync(out, `${header}${`${JSON.stringify(first)}\n`.repeat(3)}`);
  refusedBy(/or more than it selects/u);
});

/**
 * A set apart in its work alone is no difference for the exit: 0, its summary counting the sources (`workOnly`), their
 * units moved, head less base, and the rows that rose. A change that claims no work move asks for 1 on one
 * (`--work-differs`); any other row apart, a demand row, a plan or a question here, gives 1 whatever the work, its line
 * counting the modes apart in a plan (`publication`) and in a question alone (`questions`).
 */
test("a set apart in its work alone exits 0 and counts the work it moved, unless --work-differs or another row is apart, which its line counts by class", (t) => {
  const folder = mkdtempSync(join(tmpdir(), "families-plans-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  built(folder, [
    ["heavier", "heavier"],
    ["lighter", "lighter"],
    ["fine", "fine"],
  ]);
  const plans = (...more: string[]) => {
    const ran = spawnSync(
      process.execPath,
      [tool, join(folder, "base"), join(folder, "head"), "area", ...more],
      { encoding: "utf8" },
    );
    const { differing, workOnly, unitsMoved, unitsUp, publication, questions } = JSON.parse(
      ran.stdout.trim(),
    );
    return {
      status: ran.status,
      stderr: ran.stderr,
      counted: { differing, workOnly, unitsMoved, unitsUp, publication, questions },
    };
  };
  // (four modes each: heavier 4 × +100, lighter 4 × -50)
  const moved = {
    differing: 8,
    workOnly: 2,
    unitsMoved: 200,
    unitsUp: 4,
    publication: 0,
    questions: 0,
  };
  const work = plans();
  assert.equal(work.status, 0, work.stderr);
  assert.deepEqual(work.counted, moved);
  const claimed = plans("--work-differs");
  assert.equal(claimed.status, 1, claimed.stderr);
  assert.deepEqual(claimed.counted, moved);
  // (one source's work apart at a demand allowance too: a demand row apart is no compile's work, so the source is no work
  // only, and the exit 1)
  built(folder, [["heavier", "heavier"]]);
  const demanded = plans("--demands", "16");
  assert.equal(demanded.status, 1, demanded.stderr);
  assert.deepEqual(demanded.counted, {
    differing: 8,
    workOnly: 0,
    unitsMoved: 0,
    unitsUp: 0,
    publication: 0,
    questions: 0,
  });
  // (a plan and a question apart beside the work: every row counted apart, the work sources still counted, the plans
  // and the questions apart by class, the exit 1)
  built(folder, [
    ["heavier", "heavier"],
    ["apart", "apart"],
    ["apart-more", "apart-more"],
    ["asks", "asks"],
  ]);
  const both = plans();
  assert.equal(both.status, 1, both.stderr);
  assert.deepEqual(both.counted, {
    differing: 16,
    workOnly: 1,
    unitsMoved: 400,
    unitsUp: 4,
    publication: 8,
    questions: 4,
  });
});

/** Two stand-in trees under `folder`, each with `MODULES` and the area `area` of `cases`. */
function built(folder: string, cases: string[][]): void {
  for (const tree of ["base", "head"]) {
    for (const [file, text] of Object.entries(MODULES)) {
      mkdirSync(join(folder, tree, "dist", file, ".."), { recursive: true });
      writeFileSync(join(folder, tree, "dist", file), text);
    }
    writeFileSync(join(folder, tree, "package.json"), '{ "type": "module" }\n');
    mkdirSync(join(folder, tree, "tests", "families", "area"), { recursive: true });
    cpSync(resolve("tests/families/sources.mjs"), join(folder, tree, "tests/families/sources.mjs"));
    writeFileSync(
      join(folder, tree, "tests/families/area/cases.mjs"),
      `export const cases = ${JSON.stringify(cases)};\n`,
    );
  }
}

test("a plans worker refuses, before its first source, a selection of its own read or corpus bytes other than its run's (#3304)", async (t) => {
  const folder = mkdtempSync(join(tmpdir(), "families-plans-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  built(folder, []);
  const [base, head] = [join(folder, "base"), join(folder, "head")];
  const cases = join(folder, "cases.json");
  const corpus = [{ name: "one", files: [{ name: "main.tease", source: "first" }] }];
  writeFileSync(cases, `${JSON.stringify(corpus)}\n`);
  const env = { ...process.env, CASES_JSON: cases };
  const out = join(folder, "corpus.jsonl");
  const ran = spawnSync(process.execPath, [tool, base, head, "corpus", "--out", out], {
    encoding: "utf8",
    env,
  });
  assert.equal(ran.status, 0, ran.stderr);
  const { header } = framedRecord(out, "set");
  // (the worker's own entry point, given its run's arguments, the recorded corpus digest and a selection digest: its
  // first message)
  const started = (selection: string) =>
    new Promise<{ ready?: boolean; refused?: string }>((done, failed) => {
      const worker = new Worker(tool, {
        env,
        workerData: {
          baseRoot: base,
          headRoot: head,
          set: "corpus",
          stops: false,
          demands: [],
          units: 4,
          select: { shard: 0, shards: 1, only: null, limit: null },
          indices: [0],
          selection,
          cases: header.cases,
        },
      });
      worker.once("message", (message) => {
        void worker.terminate();
        done(message);
      });
      worker.once("error", failed);
    });
  assert.deepEqual(await started(header.selection), { ready: true });
  const refused = /the set changed under the run/;
  assert.match((await started("0".repeat(64))).refused ?? "", refused);
  // (the same cases in other bytes)
  writeFileSync(cases, `${JSON.stringify(corpus, null, 1)}\n`);
  assert.match((await started(header.selection)).refused ?? "", refused);
  // (through the run: an area whose worker reads a source its run did not, a case only a worker sees, selected by the
  // worker's own selection and so refused)
  writeFileSync(
    join(head, "tests/families/area/cases.mjs"),
    'import { isMainThread } from "node:worker_threads";\n' +
      'export const cases = [["one", "first"], ...(isMainThread ? [] : [["two", "second"]])];\n',
  );
  const grown = spawnSync(process.execPath, [tool, base, head, "area"], { encoding: "utf8" });
  assert.equal(grown.status, 2, grown.stderr);
  assert.match(grown.stderr, refused);
});

test("the plans comparison refuses trees whose modes are not the same names once each, before any record (#2342)", (t) => {
  const folder = mkdtempSync(join(tmpdir(), "families-plans-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  built(folder, [["fine", "fine"]]);
  // (each wrong table on either tree, the other tree's as built: a refusal must not depend on which tree is wrong)
  const held = (tree: string) => join(folder, tree, "dist", "tests/helpers/type-core-held-host.js");
  const original = readFileSync(held("base"), "utf8");
  let at = 0;
  /** A table of `names` in place of the tree's four modes, each mode named so (`null` unnamed). */
  const table = (names: (string | null)[]) =>
    `HELD_MODES.splice(0, 4, ...${JSON.stringify(names)}.map((name) => ({ name, run: (f) => f() })));`;
  const wrong = [
    table(["forward", "reversed", "forward, unshared", "sideways"]),
    table(["forward", "reversed", "forward, unshared"]),
    table(["forward", "reversed", "forward, unshared", "forward"]),
    table(["forward", "reversed", "forward, unshared", null]),
    // (a hole: a slot `map` and `some` skip)
    "delete HELD_MODES[1];",
  ];
  for (const tree of ["head", "base"])
    for (const change of wrong) {
      for (const each of ["base", "head"]) writeFileSync(held(each), original);
      writeFileSync(held(tree), `${original}\n${change}\n`);
      at += 1;
      const out = join(folder, `refused-${at}.jsonl`);
      const ran = spawnSync(
        process.execPath,
        [tool, join(folder, "base"), join(folder, "head"), "area", "--out", out],
        { encoding: "utf8" },
      );
      const named = `${tree}: ${change}`;
      assert.equal(ran.status, 2, `${named}: ${ran.stderr}`);
      assert.match(ran.stderr, /held modes are not the same names once each/, named);
      assert.equal(existsSync(out), false, named);
    }
});

test("the plans comparison refuses a shard index outside 0 to N-1 and a selection of no source, before any record (#1072 R48)", (t) => {
  const folder = mkdtempSync(join(tmpdir(), "families-plans-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  built(folder, [["fine", "fine"]]);
  const missing = join(folder, "missing.json");
  writeFileSync(missing, JSON.stringify(["absent"]));
  const cases: [string[], RegExp][] = [
    [["--shard", "1/1"], /is no shard i\/N with 0 <= i < N/],
    [["--shard", "8/8"], /is no shard i\/N with 0 <= i < N/],
    [["--shard", "-1/2"], /is no shard i\/N with 0 <= i < N/],
    [["--shard", "0/0"], /is no shard i\/N with 0 <= i < N/],
    [["--shard", "1/2"], /the selection holds no source of area/],
    [["--only", missing], /the selection holds no source of area/],
    [["--limit", "0"], /the selection holds no source of area/],
  ];
  for (const [at, [options, refusal]] of cases.entries()) {
    const out = join(folder, `refused-${at}.jsonl`);
    const ran = spawnSync(
      process.execPath,
      [tool, join(folder, "base"), join(folder, "head"), "area", ...options, "--out", out],
      { encoding: "utf8" },
    );
    const named = options.join(" ");
    assert.equal(ran.status, 2, `${named}: ${ran.stderr}`);
    assert.match(ran.stderr, refusal, named);
    assert.equal(existsSync(out), false, named);
  }
  const ran = spawnSync(
    process.execPath,
    [
      tool,
      join(folder, "base"),
      join(folder, "head"),
      "area",
      "--shard",
      "0/2",
      "--out",
      join(folder, "ran.jsonl"),
    ],
    { encoding: "utf8" },
  );
  assert.equal(ran.status, 0, ran.stderr);
});

test("the plans comparison hands no source to a worker before it has loaded and checked both trees' modes, so a slow or wrong start writes no record (#2342)", (t) => {
  const folder = mkdtempSync(join(tmpdir(), "families-plans-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  built(folder, [
    ["first", "first"],
    ["second", "second"],
  ]);
  const held = (tree: string) => join(folder, tree, "dist", "tests/helpers/type-core-held-host.js");
  const original = readFileSync(held("base"), "utf8");
  // (one source recorded by a run on good trees: the partly resumed start)
  const resumed = join(folder, "resumed.jsonl");
  const plans = (out: string, ...more: string[]) =>
    spawnSync(
      process.execPath,
      [tool, join(folder, "base"), join(folder, "head"), "area", "--out", out, ...more],
      { encoding: "utf8" },
    );
  assert.equal(plans(resumed).status, 0);
  // (its header and first source, as a run cut short after it leaves them)
  const before = readFileSync(resumed, "utf8")
    .split("\n")
    .slice(0, 2)
    .map((line) => `${line}\n`)
    .join("");
  // (a hole in one tree's table behind an import that outlasts the safety net, on each tree; and a start that is never
  // ready under a net of 0 s: a 0 s net bounds the start. Good trees there would race their
  // finished start against a 1 ms timer, which the start can win)
  const pause = (ms: number) =>
    `Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ${ms});`;
  const delayed =
    "Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 2000);\ndelete HELD_MODES[1];";
  // (readiness is checked before any dispatch or write, whichever tree is slow)
  let at = 0;
  for (const [tree, change, timeout, start] of [
    ["base", delayed, "1", "fresh"],
    ["head", delayed, "1", "resumed"],
    ["base", pause(Infinity), "0", "fresh"],
  ] as const) {
    for (const each of ["base", "head"]) writeFileSync(held(each), original);
    writeFileSync(held(tree), `${original}\n${change}\n`);
    at += 1;
    const out = join(folder, `started-${at}.jsonl`);
    if (start === "resumed") writeFileSync(out, before);
    const ran = plans(out, "--timeout", timeout);
    const named = `${tree} ${start} --timeout ${timeout}`;
    assert.equal(ran.status, 2, `${named}: ${ran.stdout} ${ran.stderr}`);
    assert.match(ran.stderr, /the trees could not be compared/, named);
    assert.equal(
      existsSync(out) ? readFileSync(out, "utf8") : null,
      start === "resumed" ? before : null,
      named,
    );
  }
  // (`--ready` bounds the start apart from the net, #2876. Unless given it is the net: a start that is never ready (its
  // import waits until the worker is terminated, however the runner is scheduled) is refused at the 1 s net. Given, a
  // start that outlasts a 1 s net but not its own wait is compared; and a wait that is no count of seconds is refused.)
  writeFileSync(held("base"), original);
  writeFileSync(held("head"), `${original}\n${pause(Infinity)}\n`);
  const late = plans(join(folder, "late.jsonl"), "--timeout", "1");
  assert.equal(late.status, 2, late.stdout);
  assert.match(late.stderr, /not ready within the safety net, 1 s/);
  for (const each of ["base", "head"]) writeFileSync(held(each), `${original}\n${pause(2000)}\n`);
  const waited = plans(join(folder, "waited.jsonl"), "--timeout", "1", "--ready", "600");
  assert.equal(waited.status, 0, waited.stderr);
  assert.equal(framedRecord(join(folder, "waited.jsonl"), "set").rows.length, 2);
  assert.equal(plans(join(folder, "refused.jsonl"), "--ready", "soon").status, 2);
});

/**
 * A `node --import` module for the runner's process (#2426, R29): the first worker's messages during its first source
 * are held until that worker's real error, delivered after it in their order, and then its exit follows. That is an
 * order Node allows (an error ahead of the messages the worker posted before it), selected so that the test is
 * deterministic; it does not prove every interleaving.
 */
const ERROR_FIRST = `import { createRequire, syncBuiltinESMExports } from "node:module";
const threads = createRequire(import.meta.url)("node:worker_threads");
const Native = threads.Worker;
let made = 0;
threads.Worker = class extends Native {
  first = ++made === 1;
  sourced = false;
  failed = false;
  held = [];
  wrapped = new Map();
  postMessage(...args) {
    this.sourced = true;
    return super.postMessage(...args);
  }
  on(event, listener) {
    if (!this.first || (event !== "message" && event !== "error")) return super.on(event, listener);
    const wrapped = (...args) => {
      if (event === "message" && this.sourced && !this.failed) return void this.held.push([listener, args]);
      listener(...args);
      if (event === "error" && this.sourced) {
        this.failed = true;
        for (const [held, values] of this.held.splice(0)) if (this.wrapped.has(held)) held(...values);
      }
    };
    this.wrapped.set(listener, wrapped);
    return super.on(event, wrapped);
  }
  off(event, listener) {
    const wrapped = this.wrapped.get(listener);
    this.wrapped.delete(listener);
    return super.off(event, wrapped ?? listener);
  }
};
syncBuiltinESMExports();
`;

test("a worker's error delivered before the messages it posted first ends its source in one stall naming the run that threw, and the next source runs on a fresh worker (#2426)", (t) => {
  const folder = mkdtempSync(join(tmpdir(), "families-plans-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  built(folder, [
    ["async-after", "async-after"],
    ["fine-next", "fine-next"],
  ]);
  for (const tree of ["base", "head"]) {
    const held = join(folder, tree, "dist", "tests/helpers/type-core-held-host.js");
    writeFileSync(
      held,
      readFileSync(held, "utf8").replace(
        '["stopped", "searched", "settling", "lost"]',
        '["throws", "stopped"]',
      ),
    );
  }
  const adapter = join(folder, "error-first.mjs");
  writeFileSync(adapter, ERROR_FIRST);
  const plans = (set: string, ...more: string[]) => {
    const out = join(folder, `${set}.jsonl`);
    const ran = spawnSync(
      process.execPath,
      [
        "--import",
        adapter,
        tool,
        join(folder, "base"),
        join(folder, "head"),
        set,
        "--out",
        out,
        ...more,
      ],
      { encoding: "utf8" },
    );
    assert.equal(ran.status, 1, ran.stderr);
    const { rows } = framedRecord(out, "set");
    // (one record a source: a stall is never written twice)
    assert.equal(rows.length, 2, JSON.stringify(rows));
    return rows;
  };
  // (error, its runs, exit: the stall names the run that threw, never none or an earlier one)
  const [threw, stopped] = plans("held", "--stops");
  assert.deepEqual(threw, {
    set: "held",
    name: "throws",
    key: threw!.key,
    stalled: "Error: search failed",
    run: { tree: "base", mode: ORDERS.base[0], at: "stop search, between", analysis: 0 },
  });
  assert.equal(stopped!.name, "stopped");
  assert.equal(stopped!.differing, 0);
  // (error, its runs and its record, exit: the record does not end the source, and the next source runs on a fresh
  // worker, not the one that failed)
  const [failed, next] = plans("area");
  assert.equal(failed!.stalled, "Error: async after record");
  assert.equal(failed!.modes, undefined);
  // (the throw runs once the compiles of every mode and the record are done: the last run is the head's last one)
  assert.deepEqual(failed!.run, { tree: "head", mode: ORDERS.base.at(-1), at: "natural" });
  assert.equal(next!.name, "cases.mjs/fine-next");
  assert.equal(next!.differing, 0);
  assert.equal(next!.stalled, undefined);
});

test("the plans comparison ends with exit 2 where a worker posts a stray message during a source, its record left as it was (#2342)", (t) => {
  const folder = mkdtempSync(join(tmpdir(), "families-plans-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  built(folder, [
    ["first", "first"],
    ["second", "second"],
  ]);
  const held = join(folder, "head", "dist", "tests/helpers/type-core-held-host.js");
  const plans = (out: string, ...more: string[]) =>
    spawnSync(
      process.execPath,
      [tool, join(folder, "base"), join(folder, "head"), "area", "--out", out, ...more],
      { encoding: "utf8" },
    );
  const out = join(folder, "stray.jsonl");
  assert.equal(plans(out).status, 0);
  // (its header and first source, as a run cut short after it leaves them)
  const before = readFileSync(out, "utf8")
    .split("\n")
    .slice(0, 2)
    .map((line) => `${line}\n`)
    .join("");
  writeFileSync(out, before);
  // (the head's first mode posts a message that is neither a run nor a record as it compiles the second source)
  writeFileSync(
    held,
    `${readFileSync(held, "utf8")}
import { parentPort as port } from "node:worker_threads";
const { run } = HELD_MODES[0];
HELD_MODES[0].run = (f) => (port.postMessage({ note: "stray" }), run(f));
`,
  );
  const ran = plans(out);
  assert.equal(ran.status, 2, `${ran.stdout} ${ran.stderr}`);
  assert.match(ran.stderr, /second: its worker posted no record but \{"note":"stray"\}/);
  assert.equal(readFileSync(out, "utf8"), before);
});

test("the runner's records of these sources, a held family and its stops, demands, stalls and safety net at their allowance edges, pass the summary's check (#2341)", (t) => {
  const folder = mkdtempSync(join(tmpdir(), "families-plans-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  // (`--demands` as `map(Number)` reads it, unchecked: zero, negative, fractional, and NaN and Infinity, which JSON
  // records as null)
  const demands = ["16", "0", "-1", "0.5", "NaN", "Infinity"];
  built(folder, [
    ...["fine", "apart", "over", "hang", "exits"].map((name) => [name, name]),
    ...demands.map((demand) => [`over at demand ${demand}`, `over at demand ${demand}`]),
  ]);
  // (the held family of every held form, a stop pair and a stall at each allowance a tree's `heldStops` may give; the
  // waits shortened to 2.5 s against a 1 s safety net)
  const edges = ["0", "-1", "0.5", "NaN", "Infinity"];
  const family = [
    "stopped",
    "searched",
    "overstop",
    "overanalysis",
    "throws",
    "lost",
    "lists",
    "empty-base",
    "empty-head",
    "duplicates",
    "failing",
    ...edges.flatMap((edge) => [`apart-stop ${edge}`, `overstop ${edge}`]),
  ];
  for (const tree of ["base", "head"]) {
    for (const [file, from, to] of [
      [
        "tests/helpers/type-core-held-host.js",
        '["stopped", "searched", "settling", "lost"]',
        JSON.stringify([...family, "apart-zero-questions"]),
      ],
      ["tests/helpers/type-core-held-host.js", "wait(6000)", "wait(2500)"],
      ["src/compiler.js", "wait(6000)", "wait(2500)"],
    ] as const) {
      const at = join(folder, tree, "dist", file);
      writeFileSync(at, readFileSync(at, "utf8").replace(from, to));
    }
  }
  const run = (set: string, ...more: string[]) => {
    const out = join(folder, `${set}.jsonl`);
    const ran = spawnSync(
      process.execPath,
      [
        tool,
        join(folder, "base"),
        join(folder, "head"),
        set,
        "--timeout",
        "1",
        // (a worker's start waits apart from the net, so that a slow start under load is no refusal: #2876)
        "--ready",
        "600",
        "--out",
        out,
        ...more,
      ],
      { encoding: "utf8" },
    );
    assert.equal(ran.status, 1, ran.stderr);
    return out;
  };
  const files = [run("area", "--demands", demands.join(",")), run("held", "--stops")];
  /** A written record, as far as this test reads it. */
  type Written = {
    name: string;
    differing?: number;
    stalled?: string;
    uncharged?: string;
    run?: { at: string };
    modes?: {
      demands?: { demand: unknown }[];
      stops?: {
        differ?: { allowance: unknown }[];
        base?: { allowance: unknown }[];
        head?: { allowance: unknown }[];
        unavailable?: string;
      };
      questions?: { differ: { allowance: unknown }[] };
    }[];
  };
  const records = files.flatMap((file): Written[] => framedRecord(file, "set").rows);
  assert.deepEqual(
    records
      .flatMap((r) => (r.run === undefined ? [] : [`${r.stalled ?? r.uncharged} at ${r.run.at}`]))
      .sort(),
    [
      "Error: search failed at stop search, between",
      "safety net 1 s at natural",
      "safety net 1 s at stop search, between",
      "units at allowance 10",
      ...edges.map((edge) => `units at allowance ${edge}`),
      "units at analysis",
      ...demands.map((demand) => `units at demand ${demand}`),
      "units at natural",
      "units at stop search",
      "worker exit 3 at natural",
    ].sort(),
  );
  const modes = records.flatMap((r) => r.modes ?? []);
  const values = (allowances: unknown[]) =>
    [...new Set(allowances.map((allowance) => JSON.stringify(allowance)))].sort();
  assert.deepEqual(values(modes.flatMap((m) => (m.demands ?? []).map((d) => d.demand))), [
    "-1",
    "0",
    "0.5",
    "16",
    "null",
  ]);
  assert.deepEqual(values(modes.flatMap((m) => (m.stops?.differ ?? []).map((d) => d.allowance))), [
    "-1",
    "0",
    "0.5",
    "10",
    "null",
  ]);
  assert.ok(modes.some((m) => m.questions?.differ.some((d) => d.allowance === 0)));
  // (#2340: both trees' stop lists where the sets differ, at the edges, and a stop search that did not run)
  assert.deepEqual(
    values(
      modes.flatMap((m) =>
        [...(m.stops?.base ?? []), ...(m.stops?.head ?? [])].map((stop) => stop.allowance),
      ),
    ),
    ["-1", "0", "0.5", "1", "10", "2", "5", "null"],
  );
  assert.ok(modes.some((m) => m.stops?.unavailable !== undefined));
  assert.ok(records.some((r) => r.name === "cases.mjs/fine" && r.differing === 0));
  // (and the summary reads every line)
  const summary = spawnSync(process.execPath, [tool, "summary", ...files, "--list", "100000"], {
    encoding: "utf8",
  });
  assert.equal(summary.stderr, "");
  assert.equal(summary.status, 0);
  // (an empty list on either tree, and an allowance twice, each read in every mode: #2340)
  for (const [name, line] of [
    ["empty-base", 'stop phase "walk" added: base none (0), head 5 (1)'],
    ["empty-head", 'stop phase "walk" removed: base 5 (1), head none (0)'],
    ["duplicates", 'stop phase "walk" moved: base 1, 1 (2), head 1 (1)'],
  ])
    assert.equal(
      summary.stdout
        .split("\n")
        .filter((each) => each.startsWith(`held ${name} mode `) && each.endsWith(`: ${line}`))
        .length,
      4,
      name,
    );
});

test("each held mode's name says the settings its run sets, and the oracle's mode of those settings is found by them, not by position (#2342)", () => {
  /** Whether `enter` throws for an order already active: a seam the mode set. */
  const active = (enter: () => void) => {
    try {
      enter();
      return false;
    } catch {
      return true;
    }
  };
  /** The settings a run is in, as observed inside it. */
  const observed = () => {
    const consumers = active(() =>
      withConsumerOrder(
        (list) => [...list],
        () => 0,
      ),
    );
    const solver = active(() => withSolverSeam({}, () => 0));
    assert.equal(consumers, solver, "the consumers' and the solver's orders reversed together");
    return { reversed: consumers, unshared: !sharing() };
  };
  const named = (name: string) => ({
    reversed: name.startsWith("reversed"),
    unshared: name.endsWith(", unshared"),
  });
  assert.deepEqual(HELD_MODES.map((mode) => mode.name).sort(), [
    "forward",
    "forward, unshared",
    "reversed",
    "reversed, unshared",
  ]);
  for (const mode of HELD_MODES) {
    const settings = mode.run(observed);
    assert.deepEqual(settings, named(mode.name), mode.name);
    const oracle = MODES.findIndex(
      (each) => each.reversed === settings.reversed && each.unshared === settings.unshared,
    );
    assert.deepEqual(inMode(MODES[oracle]!, observed), settings, mode.name);
  }
});

test("the plans comparison keeps both trees' stops where they differ, and says a held case's stop search did not run (#2340)", (t) => {
  const folder = mkdtempSync(join(tmpdir(), "families-plans-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  built(folder, [["fine", "fine"]]);
  // (one held case whose stops move by tree, and one whose base compile fails)
  for (const tree of ["base", "head"])
    writeFileSync(
      join(folder, tree, "dist", "tests/helpers/type-core-held-host.js"),
      `export const HELD_MODES = ${JSON.stringify(ORDERS.base)}.map((name) => ({ name, run: (f) => f() }));
export const heldFamily = () => ["moving", "failing"].map((name) => ({ name, source: name, slice: true }));
export const heldStops = () => [{ allowance: ${tree === "head" ? 12 : 10}, phase: "walk" }];
`,
    );
  const out = join(folder, "held.jsonl");
  const ran = spawnSync(
    process.execPath,
    [tool, join(folder, "base"), join(folder, "head"), "held", "--stops", "--out", out],
    { encoding: "utf8" },
  );
  assert.equal(ran.status, 1, ran.stderr);
  const records = framedRecord(out, "set").rows;
  const stopsOf = (name: string) => {
    const { modes } = records.find((record) => record.name === name)!;
    assert.ok(Array.isArray(modes));
    return modes.map((entry: Record<string, unknown>) => entry.stops);
  };
  assert.deepEqual(
    stopsOf("moving"),
    ORDERS.base.map(() => ({
      count: 1,
      sameSet: false,
      differ: [],
      base: [{ allowance: 10, phase: "walk" }],
      head: [{ allowance: 12, phase: "walk" }],
    })),
  );
  assert.deepEqual(
    stopsOf("failing"),
    ORDERS.base.map(() => ({ unavailable: "the base's unstopped compile failed: Error: fails" })),
  );
});

test("a set job under a plan writes the plan's digest and slot in its header, and exits 2 before its first source where the corpus it reads is not the plan's bytes, so collect reads a slot whose replacement ran so as missing (#3304)", (t) => {
  const folder = mkdtempSync(join(tmpdir(), "families-plans-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  built(folder, [["one", "first"]]);
  const [base, head] = [join(folder, "base"), join(folder, "head")];
  const cases = join(folder, "cases.json");
  const corpus = ["a", "b"].map((name) => ({
    name,
    files: [{ name: "main.tease", source: name }],
  }));
  writeFileSync(cases, `${JSON.stringify(corpus)}\n`);
  const env = { ...process.env, CASES_JSON: cases };
  const planFile = join(folder, "plan.json");
  const made = spawnSync(
    process.execPath,
    [
      resolve("tests/families/plan.mjs"),
      base,
      head,
      "--out",
      planFile,
      "--area",
      "area=1",
      "--set",
      "2",
    ],
    { encoding: "utf8", env },
  );
  assert.equal(made.status, 0, made.stderr);
  const results = join(folder, "results");
  type Ran = { name?: string; exit: number; outcome: string; command?: string[] };
  const attempt = (campaign: string, id: string, record: Ran) => {
    mkdirSync(join(results, campaign, id, "out"), { recursive: true });
    writeFileSync(
      join(results, campaign, id, "meta.json"),
      `${JSON.stringify({ oom: [], timed_out: false, lost_test_files: null, ...record })}\n`,
    );
    return join(results, campaign, id, "out");
  };
  writeFileSync(
    join(
      attempt("p-plan", "f0000000000000", { name: "plan", exit: 0, outcome: "done" }),
      "plan.json",
    ),
    readFileSync(planFile),
  );
  const shard = (i: number, id: string, record: Ran) => {
    const out = attempt("p-set", id, { name: `set-${i}of2`, ...record });
    const ran = spawnSync(
      process.execPath,
      [
        tool,
        base,
        head,
        "corpus",
        "--shard",
        `${i}/2`,
        "--out",
        join(out, "plans.jsonl"),
        "--plan",
        planFile,
      ],
      { encoding: "utf8", env },
    );
    writeFileSync(join(out, "plans.log"), ran.stdout);
    return { ran, file: join(out, "plans.jsonl") };
  };
  const done = { exit: 0, outcome: "done" };
  assert.equal(shard(0, "b0000000000000", done).ran.status, 0);
  const whole = shard(1, "b0000000000001", { exit: 143, outcome: "killed at its memory cap" });
  assert.equal(whole.ran.status, 0, whole.ran.stderr);
  assert.deepEqual(framedRecord(whole.file, "set").header.plan, {
    digest: JSON.parse(made.stdout).plan,
    part: "set",
    slot: "1/2",
  });
  writeFileSync(cases, `${JSON.stringify(corpus, null, 1)}\n`);
  const refused = shard(1, "b0000000000002", {
    exit: 2,
    outcome: "exit 2",
    command: ["bash", "-c", ": replaces b0000000000001; true"],
  });
  assert.equal(refused.ran.status, 2, refused.ran.stderr);
  assert.match(refused.ran.stderr, /compares otherwise than the plan \(cases\)/u);
  assert.equal(existsSync(refused.file), false);
  const json = join(folder, "report.json");
  const collected = spawnSync(
    process.execPath,
    [resolve("tools/compiler-replay.mjs"), "collect", "p", "--results", results, "--json", json],
    { encoding: "utf8", env },
  );
  assert.equal(collected.status, 3, collected.stderr);
  const { slots } = JSON.parse(readFileSync(json, "utf8")).coverage.set;
  assert.deepEqual([slots.standing, slots.missing], [["b0000000000000"], ["1/2"]]);
});
