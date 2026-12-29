import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { spawnSync } from "node:child_process";
import { isDeepStrictEqual } from "node:util";
import { readingRecord } from "./base-records.mjs";
import { loadInputs, packageLabels } from "./evidence-inputs.mjs";
import {
  FIXED_LIMIT,
  PACKAGES_LACK,
  assembled,
  evidenceReport,
  partSummary,
  reportLines,
} from "./evidence-report.mjs";
import { FORMS, faultOf } from "./forms.mjs";
import { CLASS, KIND } from "./outcome.mjs";
import { owedList } from "./owed.mjs";
import * as records from "./records.mjs";
import { planText } from "../../tests/families/coverage.mjs";
import { framed, jobId, queueThatRuns, tool, write } from "./test-fixtures.mjs";

// (a fixture's labels as the runners' forms hold them: a digest, a trace, a questions hash, each from its label)
const hexOf = (label) => Buffer.from(String(label)).toString("hex");
const digest = (n) => (v) =>
  v === null || v === undefined || new RegExp(`^[0-9a-f]{${n}}$`).test(v)
    ? v
    : hexOf(v).padEnd(n, "0").slice(0, n);
const traced = (v, units) =>
  /^\d+\/\d+\/[0-9a-f]+$/.test(v) && !v.endsWith("/0") ? v : `0/${units}/${hexOf(v).slice(0, 16)}`;
const asked = (v) => (/^\d+\/[0-9a-f]{2,}$/.test(v) ? v : `0/${hexOf(v).slice(0, 16)}`);
/** A compile's or a run's fields in their raw forms: `digests` of `n` hex digits, the trace and the questions hash. */
const formed = (run, digests, n) => {
  const out = { ...run };
  for (const field of digests) if (field in out) out[field] = digest(n)(out[field]);
  if ("trace" in out) out.trace = traced(out.trace, out.units);
  if ("questions" in out) out.questions = asked(out.questions);
  return out;
};
const K = "c".repeat(64);
const INPUT = "0123456789abcdef";
const BASE = "b".repeat(40);
const HEAD = "e".repeat(40);
const CORPUS = "/w/cases.json";
// (two revisions of a `--data` input, as the queue fingerprints them)
const R1 = "1".repeat(16);
const R2 = "2".repeat(16);
/** The checks job's first line: the checkout it ran in and the base it ran against. */
const OBSERVED = { observed: { head: HEAD, base: BASE } };

const compile = (fields = {}) => formed(compileFields(fields), ["plan", "diagnostics"], 32);
const compileFields = (fields = {}) => ({
  plan: "p",
  diagnostics: "d",
  checks: 0,
  error: null,
  trace: "t",
  questions: "q",
  units: 300,
  allowance: 1000,
  stopped: null,
  outside: null,
  thrown: null,
  analysed: true,
  ...fields,
});
/** A compile given in its labels or already formed, in its raw form (`formed` keeps a formed value as it is). */
const reformed = (c) =>
  c !== null && typeof c === "object" ? formed(c, ["plan", "diagnostics"], 32) : c;
/** A set row's mode, `same` where its compiles' parts are equal, as `plans.mjs` writes it. */
const setMode = (mode, base = compile(), head = base) => {
  const [b, h] = [reformed(base), reformed(head)];
  const parts = ["plan", "diagnostics", "error", "questions", "trace"];
  return { mode, base: b, head: h, same: parts.every((part) => b?.[part] === h?.[part]) };
};
const MODE_NAMES = ["forward", "reversed", "forward, unshared", "reversed, unshared"];
/** A compile that threw a `TypeError` at `at`, as `plans.mjs` records one. */
const threw = (at, message = "m") =>
  compile({
    error: `TypeError: ${message}`,
    plan: null,
    diagnostics: null,
    thrown: `TypeError at ${at}`,
  });
/** A compile whose errors before the checker gave the core no request. */
const unparsed = (fields = {}) =>
  compile({ plan: null, trace: "0/0/0", units: 0, allowance: 0, analysed: false, ...fields });
const refusedBy = (outside) => compile({ error: "CandidateOutsideSlice: x", outside, plan: null });
const setRecord = (name, modes) => ({ set: "corpus", name, key: K, runs: 4, differing: 0, modes });
const each = (base, head) => MODE_NAMES.map((m) => setMode(m, base, head));

const ANALYSIS_DIGESTS = ["answers", "diagnostics", "checks", "counts", "checked"];
const ROUTE_DIGESTS = ["plan", "diagnostics", "checked", "facts"];
const packageRun = (fields = {}, route = {}) => {
  const run = packageFields(fields, route);
  return {
    analysis: formed(run.analysis, ANALYSIS_DIGESTS, 16),
    route: formed(run.route, ROUTE_DIGESTS, 16),
  };
};
const packageFields = (fields = {}, route = {}) => ({
  analysis: {
    error: null,
    answers: "a",
    diagnostics: "d",
    codes: {},
    checks: "c",
    counts: "n",
    checked: "k",
    trace: "t",
    questions: "q",
    units: 600,
    allowance: 1000,
    stopped: null,
    analysed: true,
    ...fields,
  },
  route: {
    plan: null,
    diagnostics: "d",
    codes: {},
    checked: null,
    facts: null,
    error: "CandidateOutsideSlice",
    outside: "slice",
    trace: "t",
    questions: "q",
    units: 1,
    allowance: 1000,
    stopped: null,
    ...route,
  },
});
/**
 * A run as the runner writes one: the analysis, a creator's compile (`fields` over one that gave a plan) and, where that
 * reached the checker and gave no plan, the research route.
 */
const compiledRun = (fields = {}) => {
  const { analysis } = packageRun();
  const passed = { error: null, outside: null, plan: "p", checked: "k", facts: "f" };
  const { route } = packageRun({}, passed);
  const compile = {
    ...formed({ ...packageFields({}, passed).route, ...fields }, ROUTE_DIGESTS, 16),
    text: digest(16)(fields.text ?? null),
    refused: digest(16)(fields.refused ?? null),
    analysed: fields.analysed ?? true,
  };
  return { analysis, compile, ...(compile.plan === null && compile.analysed ? { route } : {}) };
};
/** A creator's compile that the route refused. */
const refusedCompile = {
  error: "CandidateOutsideSlice",
  text: "x",
  outside: "slice",
  plan: null,
  diagnostics: null,
  checked: null,
  facts: null,
};
/** A creator's compile whose files do not parse: the checker not reached. */
const unparsedCompile = { plan: null, checked: null, facts: null, analysed: false };
/** An analysis that threw, as `packages.mjs` records one: no digest made. */
const analysisThrew = (at) => {
  const run = packageRun({ error: `TypeError at ${at}` });
  const { answers, diagnostics, codes, checks, counts, checked, ...threwRun } = run.analysis;
  void [answers, diagnostics, codes, checks, counts, checked];
  return { ...run, analysis: threwRun };
};
/** A package whose files give no core request: no analysis, its compile (no plan) compared. */
const noRequest = (route = { error: null, outside: null }) => ({
  ...packageRun({}, route),
  analysis: { analysed: false, error: null, stopped: null, units: 0, allowance: 0 },
});
const packageMode = (mode, base = packageRun(), head = base) => ({
  mode,
  same: JSON.stringify(base) === JSON.stringify(head),
  base,
  head,
});
const pkg = (name, base, head = base, root = 0) => ({
  name,
  root,
  input: INPUT,
  files: 1,
  differing: 0,
  modes: MODE_NAMES.map((m) => packageMode(m, base, head)),
});

const CASES = "d".repeat(64);
const setPlan = (n) => {
  const plan = {
    plan: 1,
    parts: [
      {
        part: "set",
        comparison: { cases: CASES },
        trees: { base: {}, head: {} },
        places: [],
        assignment: { by: "index", shards: n },
        slots: Array.from({ length: n }, (_, i) => ({ slot: `${i}/${n}`, places: [] })),
        scope: null,
      },
    ],
  };
  return { plan, digest: planText(plan).digest };
};
const setHeader = (i, n) => ({
  plan: { digest: setPlan(n).digest, part: "set", slot: `${i}/${n}` },
  cases: CASES,
});

const writeRecords = (file, rows, header = {}) =>
  write(
    file,
    file.endsWith("plans.jsonl") ? framed("set", { set: "corpus", ...header }, rows, {}) : rows,
  );

/** Records as a runner writes them, read back through the normalisation (`readSet` or `readPackages`). */
function table(read, rows) {
  const folder = mkdtempSync(join(tmpdir(), "compiler-replay-records-"));
  const file = join(folder, read === records.readSet ? "plans.jsonl" : "packages.jsonl");
  try {
    writeRecords(file, rows);
    // (a whitespace-only line is no record)
    if (read === records.readPackages) writeFileSync(file, " \t\n", { flag: "a" });
    return read(file);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}
/** An owed list in the form an owed job writes it (`owed.mjs`). */
const owedLines = (part, sources, shards) => [
  { owed: { part, listed: sources.length, modes: MODE_NAMES, sources } },
  ...shards.map((ids, at) => ({ shard: { at: `${at}/${shards.length}`, sources: ids } })),
  { end: { shards: shards.length, sources: sources.length } },
];
/** A part's summary from its rows in one shard, each owed once, in `role`. */
const summaryOf = (rows, role = "set") => {
  const ids = rows.map((r) => r.id);
  const owed = owedList(owedLines("set", ids, [ids]));
  const { sources, gaps } = assembled(owed, [{ at: "0/1", rows }], role);
  assert.deepEqual(gaps, []);
  return partSummary(sources);
};

test("evidence-report: each record form is read into each tree's facts per mode, and the first part its digests differ in", () => {
  const facts = (fields) => ({
    stopped: null,
    refusal: null,
    place: null,
    analysed: true,
    result: true,
    ...fields,
  });
  const [set] = table(records.readSet, [
    setRecord("s", [
      setMode("forward", compile(), compile({ plan: "q" })),
      setMode("reversed", threw("f (a.js)"), refusedBy("slice")),
    ]),
  ]);
  assert.deepEqual(
    set.modes.map((m) => [m.mode, m.facts, m.apart]),
    [
      ["forward", [facts(), facts()], "plan"],
      [
        "reversed",
        [
          facts({ place: "TypeError at f (a.js)", result: false }),
          facts({ refusal: "slice", result: false }),
        ],
        "error",
      ],
    ],
  );
  assert.deepEqual(
    [set.id, set.name, set.failed, set.invalid],
    [JSON.stringify(["s", K]), "s", null, null],
  );
  const [stall, net] = table(records.readSet, [
    { set: "corpus", name: "a", key: K, stalled: "units", run: null },
    { set: "corpus", name: "b", key: K, uncharged: "safety net 9 s", run: null },
  ]);
  assert.deepEqual(
    [stall.failed, net.failed],
    [
      { reason: "units", bound: false },
      { reason: "safety net 9 s", bound: true },
    ],
  );
  const [p] = table(records.readPackages, [
    {
      ...pkg("p", packageRun(), analysisThrew("f (a.js)"), 1),
      modes: [
        packageMode("forward", packageRun(), analysisThrew("f (a.js)")),
        packageMode(
          "reversed",
          noRequest(),
          packageRun({}, { error: "TypeError at g (b.js)", outside: null }),
        ),
      ],
    },
  ]);
  assert.deepEqual([p.id, p.name], [JSON.stringify([1, "p"]), "p (folder 2)"]);
  // (a route's refusal is its outcome, never also a throw; a route's analysed fact is its package's)
  assert.deepEqual(
    p.modes.map((m) => [m.facts, m.beside.route.facts, m.apart, m.beside.route.apart]),
    [
      [
        [facts(), facts({ place: "TypeError at f (a.js)", result: false })],
        [facts({ refusal: "slice", result: false }), facts({ refusal: "slice", result: false })],
        "error",
        null,
      ],
      [
        [facts({ analysed: false, result: false }), facts()],
        [
          facts({ analysed: false, result: false }),
          facts({ place: "TypeError at g (b.js)", result: false }),
        ],
        "answers",
        "error",
      ],
    ],
  );
  const [hang] = table(records.readPackages, [
    { name: "h", root: 0, input: INPUT, incomplete: "safety net 3600 s" },
  ]);
  assert.deepEqual(hang.failed, { reason: "safety net 3600 s", bound: true });
  // (a line that is no JSON is named, for the loader to report)
  const folder = mkdtempSync(join(tmpdir(), "compiler-replay-records-"));
  try {
    writeRecords(join(folder, "plans.jsonl"), [setRecord("s", each())]);
    writeFileSync(join(folder, "plans.jsonl"), "{ cut", { flag: "a" });
    assert.throws(
      () => records.readSet(join(folder, "plans.jsonl")),
      /plans\.jsonl does not end with a whole line/,
    );
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

test("evidence-report: the set's sources by class on each tree, every cell's move or difference listed, each tree's share", () => {
  const stopped = compile({ stopped: "work", units: 1001 });
  const summary = summaryOf(
    table(records.readSet, [
      setRecord("fine", each()),
      setRecord("repaired", each(stopped, compile())),
      setRecord("gate", each(refusedBy("slice"))),
      setRecord("apart", [
        setMode("forward", compile(), compile({ plan: "q" })),
        ...each().slice(1),
      ]),
      { set: "corpus", name: "stalled", key: K, stalled: "units", run: null },
      // (the same class and place, another message and other work before it: alike, never a difference)
      setRecord(
        "crashes",
        each(threw("f (a.js)", "before"), { ...threw("f (a.js)", "after"), trace: "u" }),
      ),
      setRecord("crashes now", each(compile(), threw("f (a.js)"))),
      setRecord("crashes elsewhere", each(threw("f (a.js)"), threw("g (b.js)"))),
      setRecord(
        "crashes swapped",
        MODE_NAMES.map((m, i) =>
          setMode(
            m,
            i === 0 ? threw("f (a.js)") : compile(),
            i === 1 ? threw("f (a.js)") : compile(),
          ),
        ),
      ),
      setRecord("stops elsewhere", each(stopped, compile({ stopped: "read-depth" }))),
      setRecord("unparsed", each(unparsed())),
      setRecord("unparsed apart", each(unparsed(), unparsed({ diagnostics: "e" }))),
      // (a plan where the checker never ran: no runner writes it, malformed, never the nearest kind)
      setRecord("unparsed planned", each(unparsed({ plan: "p" }))),
      setRecord("unparsed now", each(compile(), unparsed())),
      // (one mode threw alike, another's plans differ: the throw cancels no other mode's comparison)
      setRecord("mixed", [
        setMode("forward", threw("f (a.js)")),
        setMode("reversed", compile(), compile({ plan: "q" })),
        ...each().slice(2),
      ]),
    ]),
  );
  assert.deepEqual(summary.counts, {
    base: {
      completed: 4,
      unanalysed: 2,
      slice: 1,
      limit: 2,
      threw: 4,
      incomplete: 1,
      uncompared: 1,
    },
    head: {
      completed: 3,
      unanalysed: 3,
      slice: 1,
      limit: 1,
      threw: 5,
      incomplete: 1,
      uncompared: 1,
    },
  });
  const named = (list) => [...new Set(list.map((entry) => entry.split(":")[0]))];
  assert.deepEqual(named(summary.moved), [
    "repaired",
    "crashes now",
    "crashes elsewhere",
    "crashes swapped",
    "stops elsewhere",
    "unparsed now",
  ]);
  assert.equal(summary.moved.length, 22);
  // (each cell listed, each source counted once)
  assert.deepEqual([summary.movedSources, summary.differing], [6, 3]);
  for (const entry of [
    "repaired: forward: stopped at the limit work → completed with a result",
    "crashes elsewhere: reversed: threw TypeError at f (a.js) → threw TypeError at g (b.js)",
    "crashes swapped: reversed: completed with a result → threw TypeError at f (a.js)",
    "stops elsewhere: forward: stopped at the limit work → stopped at the limit read-depth",
    "unparsed now: reversed, unshared: completed with a result → no analysis",
  ])
    assert.ok(summary.moved.includes(entry), entry);
  assert.deepEqual(summary.differences, [
    "apart: forward: plan",
    ...MODE_NAMES.map((m) => `unparsed apart: ${m}: diagnostics`),
    "mixed: reversed: plan",
  ]);
  assert.deepEqual(
    [
      summary.completed,
      summary.threwAlike,
      summary.unanalysed,
      summary.limitBoth,
      summary.sliceBoth,
    ],
    [
      2,
      ["crashes: TypeError at f (a.js)", "mixed: TypeError at f (a.js)"],
      ["unparsed", "unparsed apart"],
      ["stops elsewhere"],
      1,
    ],
  );
  assert.deepEqual(summary.failed, ["stalled: units"]);
  assert.equal(summary.malformed.length, 4);
  const planned = "malformed (stopped null, refusal null, place null, analysed false, result true)";
  assert.equal(summary.malformed[0], `unparsed planned: forward: ${planned} → ${planned}`);
  assert.deepEqual([summary.unavailable, summary.exclusions], [[], []]);
  // (each tree's heaviest, with its class on that tree: past its allowance and below the fixed limit)
  assert.deepEqual(
    summary.shares.map(({ heaviest: h }) => [h.name, h.class, h.units, h.today, h.fixed]),
    [
      ["repaired", "limit", 1001, 1.001, 1001 / FIXED_LIMIT],
      ["fine", "completed", 300, 0.3, 300 / FIXED_LIMIT],
    ],
  );
});

test("evidence-report: a package's analysis and its research route compared mode by mode, each exclusion listed, a bound reached counted", () => {
  const route = (fields) => packageRun({}, fields);
  const done = route({ error: null, outside: null, plan: "p" });
  const thrownAt = (at) => route({ error: `TypeError at ${at}`, outside: null });
  const swapped = (name, at) => ({
    ...pkg(name, done),
    modes: MODE_NAMES.map((m, i) => packageMode(m, i === 0 ? at : done, i === 1 ? at : done)),
  });
  const first = summaryOf(
    table(records.readPackages, [
      pkg("a", packageRun()),
      {
        ...pkg("a", packageRun(), packageRun(), 1),
        modes: [
          packageMode("forward", packageRun(), packageRun({ answers: "b", trace: "u" })),
          ...MODE_NAMES.slice(1).map((m) => packageMode(m)),
        ],
      },
      pkg("stops", packageRun({ stopped: "work", units: 1100 })),
      pkg("thrown", analysisThrew("f (src/a.js)")),
      pkg("unparsed", noRequest()),
      // (a route refused where the checker never ran: no runner writes it, its tree uncompared)
      pkg("unparsed refused", noRequest(packageRun().route)),
      { name: "hang", root: 0, input: INPUT, incomplete: "safety net 3600 s" },
    ]),
    "analysis",
  );
  assert.deepEqual(first.counts.base, {
    completed: 2,
    unanalysed: 1,
    slice: 0,
    limit: 1,
    threw: 1,
    incomplete: 1,
    uncompared: 1,
  });
  assert.deepEqual(
    [first.differences, first.threwAlike, first.unanalysed, first.reached, first.malformed.length],
    [["a (folder 2): forward: answers"], ["thrown: TypeError at f (src/a.js)"], ["unparsed"], 1, 4],
  );
  // (the default route refuses alike: excluded and listed for every source that has one, whatever its class)
  assert.deepEqual(
    [first.excludedSources, first.excluded, first.exclusions.length],
    [
      4,
      {
        "matched-route-slice-refusal": 4,
        "matched-route-limit-refusal": 0,
        "matched-route-throw": 0,
      },
      16,
    ],
  );
  assert.equal(
    first.exclusions[0],
    "a: forward route: refused by the route alike (refused by the route)",
  );
  assert.deepEqual(
    [first.shares[0].heaviest.name, first.shares[0].aboveHalf.map((s) => s.name)],
    ["stops", ["a", "a (folder 2)", "thrown"]],
  );
  const routes = summaryOf(
    table(records.readPackages, [
      pkg("compared", done, route({ error: null, outside: null, plan: "p", diagnostics: "e" })),
      // (alike: other work before the throw is no difference, and the route's payload is excluded)
      pkg(
        "threw alike",
        thrownAt("g (src/b.js)"),
        route({ error: "TypeError at g (src/b.js)", outside: null, trace: "u" }),
      ),
      pkg("refused alike", packageRun()),
      pkg("throws now", done, thrownAt("g (src/b.js)")),
      pkg("throws elsewhere", thrownAt("g (src/b.js)"), thrownAt("h (src/c.js)")),
      pkg("refused otherwise", packageRun(), route({ outside: "limit" })),
      pkg(
        "refused at another limit",
        route({ outside: "limit", stopped: "work" }),
        route({ outside: "limit", stopped: "read-depth" }),
      ),
      // (a route stopped alike that returned output: compared, never excluded)
      pkg(
        "stopped alike",
        route({ error: null, outside: null, plan: "p", stopped: "work" }),
        route({ error: null, outside: null, plan: "q", stopped: "work" }),
      ),
      swapped("throws swapped", thrownAt("g (src/b.js)")),
      swapped("analysis swapped", { ...analysisThrew("f (src/a.js)"), route: done.route }),
    ]),
    "analysis",
  );
  assert.deepEqual(
    [routes.completed, routes.differences, routes.excluded, routes.excludedSources],
    [
      9,
      [
        ...MODE_NAMES.map((m) => `compared: ${m} route: diagnostics`),
        ...MODE_NAMES.map((m) => `stopped alike: ${m} route: plan`),
      ],
      {
        "matched-route-slice-refusal": 1,
        "matched-route-limit-refusal": 0,
        "matched-route-throw": 1,
      },
      2,
    ],
  );
  assert.deepEqual(
    [
      ...new Set(
        routes.exclusions.map((e) => e.replace(/: (forward|reversed)(, unshared)? route/u, "")),
      ),
    ],
    [
      "threw alike: threw alike (threw TypeError at g (src/b.js))",
      "refused alike: refused by the route alike (refused by the route)",
    ],
  );
  assert.deepEqual(
    [
      ...new Set(
        routes.moved.map((m) => m.replace(/: (forward|reversed)(, unshared)?( route)?:/u, ":")),
      ),
    ],
    [
      "throws now: completed with a result → threw TypeError at g (src/b.js)",
      "throws elsewhere: threw TypeError at g (src/b.js) → threw TypeError at h (src/c.js)",
      "refused otherwise: refused by the route → refused at the limit",
      "refused at another limit: refused at the limit work → refused at the limit read-depth",
      "throws swapped: threw TypeError at g (src/b.js) → completed with a result",
      "throws swapped: completed with a result → threw TypeError at g (src/b.js)",
      "analysis swapped: threw TypeError at f (src/a.js) → completed with a result",
      "analysis swapped: completed with a result → threw TypeError at f (src/a.js)",
    ],
  );
  assert.equal(routes.moved.length, 20);
  assert.deepEqual([routes.movedSources, routes.differing], [6, 2]);
});

test("evidence-report: in each record form, a mode or a record removed, duplicated, split, moved, copied or foreign at any position leaves its source uncompared, the shard named", () => {
  const forms = {
    set: [
      table(records.readSet, [setRecord("s0", each()), setRecord("s1", each())]),
      table(records.readSet, [{ set: "corpus", name: "s2", key: K, stalled: "units", run: null }]),
    ],
    packages: [
      table(records.readPackages, [pkg("a", packageRun()), pkg("b", packageRun())]),
      table(records.readPackages, [
        { name: "c", root: 0, input: INPUT, incomplete: "safety net 1 s" },
      ]),
    ],
  };
  for (const [name, shards] of Object.entries(forms)) {
    const ids = shards.map((rows) => rows.map((r) => r.id));
    const owed = owedList(owedLines(name, ids.flat(), ids));
    const read = (given) =>
      assembled(
        owed,
        given.map((rows, at) => ({ at: `${at}/2`, rows })),
        name === "set" ? "set" : "analysis",
      );
    const whole = read(shards);
    assert.deepEqual(whole.gaps, [], name);
    assert.deepEqual(
      whole.sources.map((s) => s.base),
      ["completed", "completed", "incomplete"],
      name,
    );
    const unit = (id, m) => `${id} ${m}`;
    /** `given` changed at shard `s`'s row `r`: that source uncompared, each gap named, every other source as it was. */
    const broken = (label, given, s, r, gaps) => {
      const got = read(given);
      const id = shards[s][r].id;
      for (const gap of gaps)
        assert.ok(got.gaps.includes(gap), `${name} ${label}: ${gap} in ${got.gaps.join("; ")}`);
      const at = [...owed.sources.keys()].indexOf(id);
      assert.deepEqual(
        [got.sources[at].base, got.sources[at].head],
        ["uncompared", "uncompared"],
        `${name} ${label}`,
      );
      // (observed by its gap's kind in every mode it owes, never compared)
      assert.deepEqual(
        got.sources[at].cells.map((c) => c.mode),
        owed.modes,
        `${name} ${label}`,
      );
      assert.ok(
        got.sources[at].cells.every(
          (c) => ["G", "H", "F"].includes(c.base) && c.verdict === "uncompared",
        ),
        `${name} ${label}`,
      );
      got.sources.forEach((source, i) => {
        if (i !== at)
          assert.equal(source.base, whole.sources[i].base, `${name} ${label}: ${source.name}`);
      });
    };
    const at = (s, change) => shards.map((rows, i) => (i === s ? change(rows) : rows));
    shards.forEach((rows, s) =>
      rows.forEach((row, r) => {
        const other = 1 - s;
        const units = row.failed !== null ? MODE_NAMES : row.modes.map((m) => m.mode);
        const elsewhere = row.failed !== null ? `${row.id} *` : unit(row.id, units[0]);
        broken(
          `remove ${row.id}`,
          at(s, (rs) => rs.toSpliced(r, 1)),
          s,
          r,
          units.map((m) => `shard ${s}/2: missing ${unit(row.id, m)}`),
        );
        for (let p = 0; p <= rows.length; p += 1)
          broken(
            `duplicate ${row.id} at ${p}`,
            at(s, (rs) => rs.toSpliced(p, 0, row)),
            s,
            r,
            [`shard ${s}/2: two records of ${row.id}`],
          );
        for (let p = 0; p <= shards[other].length; p += 1) {
          const moved = shards.map((rs, i) =>
            i === s ? rs.toSpliced(r, 1) : i === other ? rs.toSpliced(p, 0, row) : rs,
          );
          broken(`move ${row.id} to ${p}`, moved, s, r, [
            `shard ${s}/2: missing ${unit(row.id, units[0])}`,
            `shard ${other}/2: foreign ${elsewhere}`,
          ]);
          // (a copy foreign to another shard breaks its original too)
          broken(
            `copy ${row.id} to ${p}`,
            at(other, (rs) => rs.toSpliced(p, 0, row)),
            s,
            r,
            [`shard ${other}/2: foreign ${elsewhere}`],
          );
        }
        // (a row of a source the part does not owe, at any position: foreign, every owed source as it was)
        for (let p = 0; p <= rows.length; p += 1) {
          const stranger = { ...row, id: JSON.stringify(["elsewhere", K]) };
          const got = read(at(s, (rs) => rs.toSpliced(p, 0, stranger)));
          const mark = row.failed !== null ? `${stranger.id} *` : unit(stranger.id, units[0]);
          assert.ok(got.gaps.includes(`shard ${s}/2: foreign ${mark}`), `${name} stranger at ${p}`);
          assert.deepEqual(
            got.sources.map((x) => x.base),
            whole.sources.map((x) => x.base),
          );
        }
        if (row.failed !== null) return;
        const modes = row.modes;
        const withModes = (list) => at(s, (rs) => rs.toSpliced(r, 1, { ...row, modes: list }));
        modes.forEach((m, q) => {
          broken(`remove mode ${q} of ${row.id}`, withModes(modes.toSpliced(q, 1)), s, r, [
            `shard ${s}/2: missing ${unit(row.id, m.mode)}`,
          ]);
          for (let p = 0; p <= modes.length; p += 1) {
            broken(`duplicate mode ${q} at ${p}`, withModes(modes.toSpliced(p, 0, m)), s, r, [
              `shard ${s}/2: twice ${unit(row.id, m.mode)}`,
            ]);
            broken(
              `foreign mode at ${p}`,
              withModes(modes.toSpliced(p, 0, { ...m, mode: "sideways" })),
              s,
              r,
              [`shard ${s}/2: foreign ${unit(row.id, "sideways")}`],
            );
          }
          // (one swapped for another, so that the count stays what is owed)
          broken(
            `mode ${q} swapped`,
            withModes(modes.toSpliced(q, 1, modes[(q + 1) % modes.length])),
            s,
            r,
            [`shard ${s}/2: missing ${unit(row.id, m.mode)}`],
          );
          // (split into two records that hold every mode between them)
          if (q > 0)
            broken(
              `split at ${q}`,
              at(s, (rs) =>
                rs.toSpliced(
                  r,
                  1,
                  { ...row, modes: modes.slice(0, q) },
                  { ...row, modes: modes.slice(q) },
                ),
              ),
              s,
              r,
              [`shard ${s}/2: two records of ${row.id}`],
            );
        });
      }),
    );
  }
});

/** A job's queue record as the queue writes it for the job this manifest submitted, `fields` over it. */
const meta = (part, name, id, fields = {}) => ({
  id,
  name,
  campaign: `p-${part}`,
  exit: 0,
  outcome: "done",
  oom: [],
  timed_out: false,
  lost_test_files: null,
  worker: "desktop",
  commits: part === "checks" ? {} : { base: BASE, head: HEAD },
  data: part === "checks" ? null : part === "packages" ? { "/k": R1 } : { [CORPUS]: R1 },
  ...fields,
});

/**
 * A results folder of campaign `p` and its manifest (`manifest` with the jobs it names): the set's 16 shards
 * (`setRecords(i)`, the first `setShards` received), its owed job, the packages' one shard (its `messages` where given) and the checks' job, each
 * at its id's folder, none where `checks` is null. `{ root, file, jobs }`.
 */
function evidenceResults({
  setRecords,
  packages = [],
  messages,
  checks = [
    { step: "check-changed", status: 0 },
    { step: "pin-suites", status: 0 },
  ],
  setShards = 16,
  owed = setOwed(),
  manifest: m = manifest(),
}) {
  const root = mkdtempSync(join(tmpdir(), "compiler-replay-evidence-"));
  const jobs = [];
  const job = (part, name, id, files, fields = {}, header = {}) => {
    jobs.push({ id, name, part });
    if (files === null) return;
    const folder = join(root, `p-${part}`, id);
    write(join(folder, "meta.json"), [meta(part, name, id, fields)]);
    for (const [file, rows] of Object.entries(files))
      writeRecords(join(folder, "out", file), rows, header);
  };
  if (m.set) {
    job("plan", "plan", jobId("f", 0), { "plan.json": [setPlan(16).plan] });
    for (let i = 0; i < 16; i += 1)
      job(
        "set",
        `set-${i}of16`,
        jobId("b", i),
        i < setShards
          ? {
              "plans.log": [{ set: "corpus", shard: `${i}/16`, sources: 1, runs: 4 }],
              "plans.jsonl": setRecords(i),
            }
          : null,
        {},
        setHeader(i, 16),
      );
    job("owed", "owed-set", jobId("e", 0), owed === null ? null : { "owed.jsonl": owed });
  }
  if (m.packages.length > 0)
    job("packages", "packages-0of1", jobId("c", 0), {
      "packages.log": [{ packages: "0/1", sources: packages.length, differing: 0, incomplete: 0 }],
      "packages.jsonl": packages,
      ...(messages === undefined ? {} : { "messages.jsonl": messages }),
    });
  const passed = checks?.every((step) => step.status === 0);
  if (checks !== null)
    job(
      "checks",
      "checks",
      jobId("d", 0),
      { "checks.jsonl": [OBSERVED, ...checks] },
      passed ? {} : { exit: 1, outcome: "exit 1" },
    );
  const file = join(root, "manifest.json");
  write(file, [{ ...m, jobs }]);
  return { root, file, jobs };
}
const setIds = Array.from({ length: 16 }, (_, i) => JSON.stringify([`s${i}`, K]));
const setOwed = (fields = {}) =>
  owedLines(
    "set",
    setIds,
    setIds.map((id) => [id]),
  ).map((line) => (line.owed === undefined ? line : { owed: { ...line.owed, ...fields } }));
const packageId = JSON.stringify([0, "a"]);
const packageA = packageLabels([packageId])[packageId];
const manifest = (fields = {}) => ({
  prefix: "p",
  base: BASE,
  head: HEAD,
  set: true,
  packages: ["/k"],
  owed: owedLines("packages", [packageId], [[packageId]]),
  packageShards: 1,
  bound: { timeout: 3600, memory: 6500 },
  tests: [],
  jobs: [],
  inputs: { corpus: CORPUS, packages: { [packageId]: INPUT } },
  ...fields,
});

test("evidence-report: 0 only where every part asked ran whole and completed something and nothing moved or differs in a result, the verdict saying where work alone differs; 3 where the evidence is not whole; else 1, the verdict saying what", () => {
  const fine = (i) => [setRecord(`s${i}`, each())];
  const pkgA = pkg("a", packageRun());
  const LACK = `; ${PACKAGES_LACK}`;
  const folders = [];
  const report = (options, m = manifest(), change = () => {}) => {
    const { root, file } = evidenceResults({ packages: [pkgA], ...options, manifest: m });
    folders.push(root);
    change(root);
    return evidenceReport(loadInputs(file, root));
  };
  const missing = (shard, id) => MODE_NAMES.map((m) => `${shard}: missing ${id} ${m}`);
  const atShard = (n, records) => (i) => (i === n ? records : fine(i));
  try {
    const equal = report({ setRecords: fine });
    assert.deepEqual([equal.status, equal.reasons, equal.notRun], [0, [], []]);
    // (the package's input by its label, which a landing's read-out matches it by)
    assert.deepEqual(equal.parts.packages.labelInputs, { [packageA]: INPUT });
    // (the package's route refused alike: its payload excluded, listed, and the verdict says so)
    assert.equal(equal.verdict, `equal (excluding the listed research-route payloads)${LACK}`);
    assert.equal(equal.parts.packages.exclusions.length, 4);
    assert.deepEqual([equal.parts.set.completed, equal.listed.set], [16, { owed: 16, listed: 16 }]);
    assert.equal(
      report({
        setRecords: fine,
        packages: [pkg("a", packageRun({}, { outside: null, error: null, plan: "p" }))],
      }).verdict,
      `equal${LACK}`,
    );
    // (a shard missing, a package missing, a shard's records lost: each owed unit named, never a count)
    const absent = report({ setRecords: fine, setShards: 15 });
    assert.deepEqual(
      [absent.status, absent.notRun, absent.parts.set.counts.base.uncompared],
      [
        3,
        [
          `set-15of16 (${jobId("b", 15)}): not received`,
          ...missing("set: shard 15/16", setIds[15]),
        ],
        1,
      ],
    );
    const fewer = report({ setRecords: fine, packages: [] });
    assert.deepEqual([fewer.status, fewer.notRun], [3, missing("packages: shard 0/1", packageA)]);
    // (what leaves the set not whole, apart from the packages' and the checks': a landing reads its set by it, #7801)
    assert.deepEqual([absent.setNotRun, fewer.setNotRun], [absent.notRun, []]);
    // (each shard against what it owes: a surplus in one never covers another's shortfall)
    const shifted = report({
      setRecords: (i) => (i === 0 ? [...fine(0), ...fine(1)] : i === 1 ? [] : fine(i)),
    });
    // (shard 1 left with no row: an ended set of no source, which its decoder refuses)
    assert.match(shifted.notRun[0], /^set-1of16: plans\.jsonl: .*summary\.sources: no n\+$/u);
    assert.deepEqual(
      [shifted.status, shifted.notRun.slice(1)],
      [
        3,
        [
          ...MODE_NAMES.map((m) => `set: shard 0/16: foreign ${setIds[1]} ${m}`),
          ...missing("set: shard 1/16", setIds[1]),
        ],
      ],
    );
    // (a gap in one source leaves an intact sibling's difference listed)
    const gapAndDifference = report({
      setShards: 15,
      setRecords: atShard(2, [
        setRecord("s2", [
          setMode("forward", compile(), compile({ plan: "q" })),
          ...each().slice(1),
        ]),
      ]),
    });
    assert.deepEqual(
      [gapAndDifference.status, gapAndDifference.reasons],
      [3, ["set: differs: s2: forward: plan"]],
    );
    // (an owed list missing, empty, or whose enumeration differs from its count: the part not run)
    assert.deepEqual(report({ setRecords: fine, owed: null }).notRun, [
      `set: owed-set (${jobId("e", 0)}): not received`,
    ]);
    assert.deepEqual(report({ setRecords: fine, owed: setOwed({ listed: 17 }) }).notRun, [
      "set: owed 16 of 17 listed",
    ]);
    const empty = report({ setRecords: fine }, manifest({ owed: owedLines("packages", [], []) }));
    assert.deepEqual(
      [empty.status, empty.notRun],
      [3, ["packages: the owed list holds no source"]],
    );
    assert.ok(empty.verdict.endsWith(LACK), empty.verdict);
    // (a source failed: not whole; the time bound reached counted from the assembled sources, two records a gap)
    const hang = { name: "a", root: 0, input: INPUT, incomplete: "safety net 3600 s" };
    const hung = report({ setRecords: fine, packages: [hang] });
    assert.deepEqual(
      [hung.status, hung.parts.packages.reached, hung.notRun],
      [3, 1, [`packages: ${CLASS.incomplete.name}: ${packageA}: safety net 3600 s`]],
    );
    assert.ok(
      reportLines(hung).includes("bound: 3600 s and 6500 MB a package; 1 reached the time bound"),
    );
    const twice = report({ setRecords: fine, packages: [hang, hang] });
    assert.deepEqual(
      [twice.notRun[0], twice.parts.packages.reached],
      [`packages: shard 0/1: two records of ${packageA}`, 0],
    );
    // (the bound line counts the assembled sources that reached the time bound, no other failure)
    const exited = report({ setRecords: fine, packages: [{ ...hang, incomplete: "exit 1" }] });
    for (const r of [twice, exited])
      assert.ok(
        reportLines(r).includes("bound: 3600 s and 6500 MB a package; 0 reached the time bound"),
      );
    // (a source that threw alike on both trees is equal, and listed; a new throw on the head is a move)
    const alike = report({
      setRecords: atShard(2, [
        setRecord("s2", each(threw("f (a.js)", "before"), threw("f (a.js)", "after"))),
      ]),
    });
    assert.deepEqual(
      [alike.status, alike.reasons, alike.parts.set.threwAlike],
      [0, [], ["s2: TypeError at f (a.js)"]],
    );
    const unanalysed = report({ setRecords: atShard(3, [setRecord("s3", each(unparsed()))]) });
    assert.deepEqual(
      [
        unanalysed.status,
        unanalysed.reasons,
        unanalysed.parts.set.completed,
        unanalysed.parts.set.unanalysed,
      ],
      [0, [], 15, ["s3"]],
    );
    // (a difference over sources with no analysis on both trees: apart)
    const reworded = report({
      setRecords: atShard(3, [setRecord("s3", each(unparsed(), unparsed({ diagnostics: "e" })))]),
    });
    assert.deepEqual(
      [reworded.status, reworded.reasons],
      [1, MODE_NAMES.map((m) => `set: differs: s3: ${m}: diagnostics`)],
    );
    const fresh = report({
      setRecords: atShard(2, [setRecord("s2", each(compile(), threw("f (a.js)")))]),
    });
    assert.deepEqual(
      fresh.reasons[0],
      "set: moved: s2: forward: completed with a result → threw TypeError at f (a.js)",
    );
    assert.equal(
      fresh.verdict,
      `apart: sources moved 1, apart in a result 0, in the questions asked alone 0, in their work alone 0${LACK}`,
    );
    // (the charge trace or the ledger's counters alone apart: 0, the verdict saying so, listed apart from the reasons)
    const traced = report({
      setRecords: atShard(2, [setRecord("s2", each(compile(), compile({ trace: "u" })))]),
      packages: [pkg("a", packageRun(), packageRun({ counts: "m" }))],
    });
    assert.deepEqual(
      [traced.status, traced.reasons, traced.work, traced.verdict],
      [
        0,
        [],
        [
          ...MODE_NAMES.map((m) => `work differs: set: s2: ${m}: trace`),
          ...MODE_NAMES.map((m) => `work differs: packages: ${packageA}: ${m}: counts`),
        ],
        `equal but for work: the results equal; sources apart in their work alone (counts, trace) 2 (excluding the listed research-route payloads)${LACK}`,
      ],
    );
    // (one mode threw alike, another's questions differ beside its trace: apart in the questions alone)
    const mixed = report({
      setRecords: atShard(2, [
        setRecord("s2", [
          setMode("forward", threw("f (a.js)")),
          setMode("reversed", compile(), compile({ trace: "u", questions: "r" })),
          ...each().slice(2),
        ]),
      ]),
    });
    assert.deepEqual(
      [mixed.status, mixed.reasons, mixed.work],
      [1, ["set: questions alone: s2: reversed: questions"], []],
    );
    assert.match(mixed.verdict, /^apart in the questions asked alone: .* sources 1, /u);
    // (a malformed record: not whole, each cell named)
    const malformed = report({
      setRecords: atShard(3, [setRecord("s3", each(unparsed({ plan: "p" })))]),
    });
    assert.deepEqual([malformed.status, malformed.notRun.length], [3, 4]);
    assert.ok(
      malformed.notRun[0].startsWith(`set: ${KIND.X.name}: s3: forward: malformed (`),
      malformed.notRun[0],
    );
    // (a route without its stop fact, which no runner writes: malformed, not whole, never a qualified equal)
    const legacyRoute = report({
      setRecords: fine,
      packages: [pkg("a", packageRun({}, { stopped: undefined }))],
    });
    assert.deepEqual([legacyRoute.status, legacyRoute.notRun.length], [3, 4]);
    // (no analysis on both trees, the route's diagnostics changed; a route stopped alike, its plan changed: apart)
    const unanalysedRoute = report({
      setRecords: fine,
      packages: [
        pkg("a", noRequest(), noRequest({ error: null, outside: null, diagnostics: "e" })),
      ],
    });
    assert.deepEqual(
      [unanalysedRoute.status, unanalysedRoute.reasons[0]],
      [1, "packages: nothing completed on both trees"],
    );
    assert.deepEqual(
      unanalysedRoute.reasons.slice(1),
      MODE_NAMES.map((m) => `packages: differs: ${packageA}: ${m} route: diagnostics`),
    );
    const gate = report({ setRecords: (i) => [setRecord(`s${i}`, each(refusedBy("slice")))] });
    assert.deepEqual([gate.status, gate.reasons], [1, ["set: nothing completed on both trees"]]);
    // (a step that failed stops the job: the steps after it did not run, so not whole)
    const failed = report({ setRecords: fine, checks: [{ step: "check-changed", status: 1 }] });
    assert.deepEqual(
      [failed.status, failed.notRun, failed.reasons],
      [3, ["checks: pin-suites not run"], ["checks: check-changed exited 1"]],
    );
    const failing = report({
      setRecords: fine,
      checks: [
        { step: "check-changed", status: 0 },
        { step: "pin-suites", status: 1 },
      ],
    });
    assert.deepEqual([failing.status, failing.reasons], [1, ["checks: pin-suites exited 1"]]);
    const untested = report({ setRecords: fine }, manifest({ tests: ["dist/tests/a.test.js"] }));
    assert.deepEqual([untested.status, untested.notRun], [3, ["checks: tests not run"]]);
    // (a run that asked the checks alone compares nothing: never equal, its exit the checks')
    const alone = manifest({ set: false, packages: [], owed: null });
    const checked = report({ setRecords: fine }, alone);
    assert.deepEqual(
      [checked.status, checked.reasons, checked.verdict],
      [0, [], "checks passed; nothing compared: the run asked the checks alone"],
    );
    const unchecked = report({ setRecords: fine, checks: failing.checks }, alone);
    assert.deepEqual([unchecked.status, unchecked.reasons], [1, ["checks: pin-suites exited 1"]]);
    // (a run queued without the checks is whole over what it asked, and says so; one that lost its checks job is not,
    // #7843)
    const setAlone = manifest({ packages: [], owed: null });
    const lost = report({ setRecords: fine, checks: null }, setAlone);
    assert.deepEqual([lost.status, lost.notRun], [3, ["checks: no checks job recorded"]]);
    const whole = report({ setRecords: fine, checks: null }, { ...setAlone, checks: false });
    assert.deepEqual(
      [whole.status, whole.notRun, whole.verdict],
      [0, [], "equal; the checks not asked"],
    );
    assert.ok(reportLines(whole).includes("checks: not asked"));
  } finally {
    for (const folder of folders) rmSync(folder, { recursive: true, force: true });
  }
});

test("evidence-report: a packages' owed list missing, empty or cut to its end leaves the packages not run, exit 3, and says so", () => {
  const { root, file, jobs } = evidenceResults({
    setRecords: (i) => [setRecord(`s${i}`, each())],
    packages: [pkg("a", packageRun())],
  });
  try {
    for (const [owed, why] of [
      [null, "no owed list"],
      [[], "no owed list"],
      [[{ end: { shards: 1, sources: 1 } }], "no owed list"],
      [
        [{ owed: { part: "packages" } }, { end: { shards: 1, sources: 1 } }],
        "line 1 of the owed list",
      ],
      [
        [
          { owed: { part: "packages", listed: 1, modes: null, sources: [packageId] } },
          { end: { shards: 1, sources: 1 } },
        ],
        "line 1 of the owed list: owed.modes is null, not a list",
      ],
      [
        [
          { owed: { part: "packages", listed: 1, modes: ["forward"], sources: [packageId] } },
          { shard: null },
          { end: { shards: 1, sources: 1 } },
        ],
        "line 2 of the owed list: shard is null, not an object",
      ],
    ]) {
      write(file, [manifest({ owed, jobs })]);
      const ran = spawnSync(
        process.execPath,
        [tool, "evidence-report", "p", "--results", root, "--manifest", file],
        { encoding: "utf8" },
      );
      assert.equal(ran.status, 3, ran.stderr);
      assert.ok(ran.stdout.includes("packages: root 1\n"), ran.stdout);
      assert.ok(ran.stdout.includes(`not run: packages: ${why}`), ran.stdout);
    }
    // (a manifest that is no JSON, or not of its form: not whole, never an uncaught error)
    for (const [text, why] of [
      ["{ cut", "manifest: "],
      [JSON.stringify({ ...manifest({ jobs }), base: "b" }), 'manifest: base is "b", not commit'],
    ]) {
      writeFileSync(file, text);
      const ran = spawnSync(
        process.execPath,
        [tool, "evidence-report", "p", "--results", root, "--manifest", file],
        { encoding: "utf8" },
      );
      assert.equal(ran.status, 3, ran.stderr);
      assert.ok(ran.stdout.includes(`not run: ${why}`), ran.stdout);
    }
    // (whole: the exclusions listed, the verdict qualified, the report written)
    write(file, [manifest({ jobs })]);
    const json = join(root, "report.json");
    const ran = spawnSync(
      process.execPath,
      [tool, "evidence-report", "p", "--results", root, "--manifest", file, "--json", json],
      { encoding: "utf8" },
    );
    assert.equal(ran.status, 0, ran.stderr + ran.stdout);
    const out = ran.stdout.trim().split("\n");
    assert.equal(out[0], `equal (excluding the listed research-route payloads); ${PACKAGES_LACK}`);
    assert.ok(out.includes("packages: owed 1 of 1 listed"), ran.stdout);
    assert.ok(
      out.includes(
        `packages research route excluded: ${packageA}: forward route: refused by the route alike (refused by the route)`,
      ),
      ran.stdout,
    );
    assert.equal(JSON.parse(readFileSync(json, "utf8")).status, 0);
    // (the same manifest read for another prefix is that run's report, never this one's, #8049)
    const other = spawnSync(
      process.execPath,
      [tool, "evidence-report", "q", "--results", root, "--manifest", file],
      { encoding: "utf8" },
    );
    assert.deepEqual([other.status, other.stdout], [2, ""]);
    assert.ok(other.stderr.includes(`${file} records the run p, not q`), other.stderr);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("evidence-report: a package is named by its label and a root by its ordinal, never by a folder name, in its lines, reasons and --json report", () => {
  const ids = ["Rainy Garden", "Second Title"].map((name) => JSON.stringify([0, name]));
  const { root, file } = evidenceResults({
    packages: [pkg("Rainy Garden", packageRun(), packageRun({ answers: "b" }))],
    manifest: manifest({
      set: false,
      // (a package's folder given as a root too, which no job read)
      packages: ["/k", "/k/Rainy Garden"],
      owed: owedLines("packages", ids, [ids]),
      inputs: { corpus: CORPUS, packages: Object.fromEntries(ids.map((id) => [id, INPUT])) },
    }),
  });
  try {
    const json = join(root, "report.json");
    const ran = spawnSync(
      process.execPath,
      [tool, "evidence-report", "p", "--results", root, "--manifest", file, "--json", json],
      { encoding: "utf8" },
    );
    assert.equal(ran.status, 3, ran.stderr + ran.stdout);
    // (each the first 12 hex digits of its name's sha256: a row's, and an owed one not received)
    assert.match(ran.stdout, /^packages: differs: package dab915597b82: all 4 modes: answers$/mu);
    assert.match(
      ran.stdout,
      /^not run: packages: shard 0\/1: missing package e29308776d06 forward$/mu,
    );
    assert.match(ran.stdout, /^packages: root 1, root 2$/mu);
    assert.match(ran.stdout, /^not run: packages: root 2: read at revisions none /mu);
    for (const text of [ran.stdout, readFileSync(json, "utf8")])
      assert.doesNotMatch(text, /Rainy Garden|Second Title/u);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("evidence-report: an owed list's refusal names a package by its label", () => {
  // (`evidence` writes one id twice where two folder names read as one string)
  const id = JSON.stringify([0, "Rainy Garden"]);
  const { root, file } = evidenceResults({
    manifest: manifest({
      set: false,
      owed: owedLines("packages", [id, id], [[id, id]]),
      inputs: { corpus: CORPUS, packages: { [id]: INPUT } },
    }),
  });
  try {
    const r = evidenceReport(loadInputs(file, root));
    assert.ok(
      r.notRun.includes("packages: the owed list holds package dab915597b82 twice"),
      r.notRun.join("\n"),
    );
    assert.doesNotMatch(JSON.stringify(r), /Rainy Garden/u);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("evidence-report: a package is named by its folder name's hash, as `sx-ask` names it, and matched by its id, never by that label: one of an owed one's name in another root is foreign, and shows all 64 digits of its id's", () => {
  const hash = createHash("sha256").update("a").digest("hex").slice(0, 12);
  const [owed, other] = [0, 1].map((root) => JSON.stringify([root, "a"]));
  const { root, file } = evidenceResults({
    packages: [pkg("a", packageRun(), undefined, 1)],
    manifest: manifest({
      set: false,
      owed: owedLines("packages", [owed], [[owed]]),
      inputs: { corpus: CORPUS, packages: { [owed]: INPUT } },
    }),
  });
  try {
    const r = evidenceReport(loadInputs(file, root));
    assert.equal(r.status, 3, r.notRun.join("\n"));
    const [a, b] = [`package ${hash}`, packageLabels([owed, other])[other]];
    assert.match(b, /^package [0-9a-f]{64}$/u);
    assert.ok(r.notRun.includes(`packages: shard 0/1: missing ${a} forward`), r.notRun.join("\n"));
    assert.ok(r.notRun.includes(`packages: shard 0/1: foreign ${b} forward`), r.notRun.join("\n"));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// Each domain's values outside it, written out apart from `forms.mjs`: the generated test below puts each in turn
// where a raw form's description names the domain.
const OUTSIDE = {
  any: [],
  true: [false, 1, "true"],
  false: [true, 0, "false"],
  null: [false, 0, "", {}],
  bool: [0, "true", {}],
  text: [0, true, {}],
  name: ["", 0, true, {}],
  count: [-1, 1.5, "1", true],
  status: [1.5, "0", true],
  object: ["x", [], 0],
  array: [{}, "x", 0],
  digest32: ["", "x", "A".repeat(32), "0".repeat(31), 0],
  digest16: ["", "0".repeat(15), "g".repeat(16), 0],
  sha256: ["", "0".repeat(63), 0],
  commit: ["b", "0".repeat(39), 0],
  job: ["0".repeat(13), "x", 0],
  trace: ["", "t", "0/0/0", 0],
  questions: ["", "q", "0/", 0],
  refusal: ["other", "", 0],
  shard: ["0", "1/1", "x/2", 0],
  "safety net": ["safety net", "net 1 s", 0],
  part: ["areas", "", 0],
  prefix: ["", "a/b", "../x", 0],
  path: ["", "relative/folder", 0],
  revision: ["", "absent", "0".repeat(15), 0],
  "set id": [
    "bad",
    "42",
    "{}",
    '["s0"]',
    `["",${JSON.stringify(K)}]`,
    '["s0","k"]',
    ` ["s0",${JSON.stringify(K)}]`,
    0,
  ],
  "package id": ["bad", "null", "[]", '[-1,"a"]', '[0,""]', '["0","a"]', '[0, "a"]', 0],
  "owed part": ["areas", "", 0],
  corpus: ["areas", "", 0],
  tree: ["middle", "", 0],
  "job name": ["set", "set-0", "areas-0of1", "", 0],
  step: ["build", "", 0],
};
/** The values outside `spec`: its domain's (`OUTSIDE`), null where it is not admitted, or another type than its own. */
function outside(spec) {
  if (typeof spec !== "string") return Object.hasOwn(spec, "orNull") ? [0, "x"] : [null, 0, "x"];
  const [domain, nullable] = spec.split("|");
  assert.ok(Object.hasOwn(OUTSIDE, domain), `no values outside ${domain} in this test`);
  // (null is outside every domain but these, and outside none that admits it)
  return nullable === "null" || domain === "null" || domain === "any"
    ? OUTSIDE[domain]
    : [null, ...OUTSIDE[domain]];
}
const OPTIONAL_KEY = (spec) =>
  spec !== null && typeof spec === "object" ? Object.getOwnPropertySymbols(spec)[0] : undefined;
/**
 * Every field of `value` with the description it has in `spec` (`forms.mjs`): `[path, spec, optional]`, a list's first
 * element and a map's first entry for all of them, a `oneOf`'s alternative the value matches. A field the description
 * does not hold fails the test.
 */
function fieldsOf(spec, value, at = []) {
  if (typeof spec === "string") return [];
  if (Object.hasOwn(spec, "list"))
    return value.length === 0
      ? []
      : [[[...at, 0], spec.list, false], ...fieldsOf(spec.list, value[0], [...at, 0])];
  if (Object.hasOwn(spec, "orNull")) return value === null ? [] : fieldsOf(spec.orNull, value, at);
  if (Object.hasOwn(spec, "map")) {
    const [key] = Object.keys(value);
    return key === undefined
      ? []
      : [
          [[...at, key], spec.map, false, spec.key],
          ...fieldsOf(spec.map, value[key], [...at, key]),
        ];
  }
  if (Object.hasOwn(spec, "oneOf")) {
    const alternative = spec.oneOf.find((form) => faultOf(form, value).fault === null);
    assert.ok(alternative !== undefined, `${at.join(".")}: the witness matches no alternative`);
    return fieldsOf(alternative, value, at);
  }
  // (an open form, the queue's record, holds fields outside its description: those are not read)
  const open = Object.getOwnPropertySymbols(spec).length > 0;
  return Object.keys(value).flatMap((key) => {
    if (open && !Object.hasOwn(spec, key)) return [];
    assert.ok(Object.hasOwn(spec, key), `${[...at, key].join(".")}: no field of its description`);
    const symbol = OPTIONAL_KEY(spec[key]);
    const inner = symbol === undefined ? spec[key] : spec[key][symbol];
    return [
      [[...at, key], inner, symbol !== undefined],
      ...fieldsOf(inner, value[key], [...at, key]),
    ];
  });
}
/**
 * Whether a runner may leave the field at `path` of `form` out: a stalled set source's work and allowance, and a
 * package's creator's compile, which a runner from before #7360 made in no mode (`PACKAGES_LACK`).
 */
const MAY_BE_ABSENT = (form, path) =>
  (form === "set record" && path.length === 1 && ["work", "allowance"].includes(path[0])) ||
  (form === "package record" && path.at(-1) === "compile");
/** `value` with `path` set to `to` (`DELETE` deletes it). */
const DELETE = Symbol("delete");
/** A mutation that moves a map's entry to another key. */
const RENAME = Symbol("rename");
function changed(value, path, to) {
  const copy = structuredClone(value);
  let at = copy;
  for (const key of path.slice(0, -1)) at = at[key];
  if (to?.[RENAME] !== undefined) {
    at[to[RENAME]] = at[path.at(-1)];
    delete at[path.at(-1)];
  } else if (to === DELETE) {
    if (Array.isArray(at)) at.splice(path.at(-1), 1);
    else delete at[path.at(-1)];
  } else at[path.at(-1)] = to;
  return copy;
}

const SMALL = {
  plan: jobId("f", 0),
  set: jobId("b", 0),
  owed: jobId("e", 0),
  packages: jobId("c", 0),
  checks: jobId("d", 0),
};
const smallSetId = JSON.stringify(["s0", K]);
const smallPackageId = JSON.stringify([0, "pkgw"]);
const smallPackage = packageLabels([smallPackageId])[smallPackageId];
/** A whole small run, each file by its path below the results folder, each a list of JSON lines; the manifest's `manifest.json`. */
const smallRun = ({ setRecord: s = setRecord("s0", each()), packageRecord: p } = {}) => ({
  "manifest.json": [
    {
      ...manifest({
        owed: owedLines("packages", [smallPackageId], [[smallPackageId]]),
        inputs: { corpus: CORPUS, packages: { [smallPackageId]: INPUT } },
      }),
      jobs: [
        { id: SMALL.plan, name: "plan", part: "plan" },
        { id: SMALL.set, name: "set-0of1", part: "set" },
        { id: SMALL.owed, name: "owed-set", part: "owed" },
        { id: SMALL.packages, name: "packages-0of1", part: "packages" },
        { id: SMALL.checks, name: "checks", part: "checks" },
      ],
    },
  ],
  [`p-plan/${SMALL.plan}/meta.json`]: [meta("plan", "plan", SMALL.plan)],
  [`p-plan/${SMALL.plan}/out/plan.json`]: [setPlan(1).plan],
  [`p-set/${SMALL.set}/meta.json`]: [meta("set", "set-0of1", SMALL.set)],
  [`p-set/${SMALL.set}/out/plans.log`]: [{ set: "corpus", shard: "0/1", sources: 1, runs: 4 }],
  [`p-set/${SMALL.set}/out/plans.jsonl`]: [s],
  [`p-owed/${SMALL.owed}/meta.json`]: [meta("owed", "owed-set", SMALL.owed)],
  [`p-owed/${SMALL.owed}/out/owed.jsonl`]: owedLines("set", [smallSetId], [[smallSetId]]),
  [`p-packages/${SMALL.packages}/meta.json`]: [meta("packages", "packages-0of1", SMALL.packages)],
  [`p-packages/${SMALL.packages}/out/packages.log`]: [
    { packages: "0/1", sources: 1, differing: 0, incomplete: 0 },
  ],
  [`p-packages/${SMALL.packages}/out/packages.jsonl`]: [
    p ?? pkg("pkgw", packageRun({}, { error: null, outside: null, plan: "p" })),
  ],
  [`p-checks/${SMALL.checks}/meta.json`]: [meta("checks", "checks", SMALL.checks)],
  [`p-checks/${SMALL.checks}/out/checks.jsonl`]: [
    OBSERVED,
    { step: "check-changed", status: 0 },
    { step: "pin-suites", status: 0 },
  ],
});
/** The report of a small run's files (`smallRun`), written to a folder of their own. */
function reportOf(files, header = setHeader(0, 1)) {
  const root = mkdtempSync(join(tmpdir(), "compiler-replay-forms-"));
  try {
    for (const [file, rows] of Object.entries(files)) writeRecords(join(root, file), rows, header);
    return evidenceReport(loadInputs(join(root, "manifest.json"), root));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test("evidence-report: a package that asks fewer questions and charges less, on both routes, has a verdict of its own, its cells counted by field; one with a check, a diagnostic, a plan or a stop apart beside them never has (#7843)", () => {
  const planned = { outside: null, error: null, plan: "p" };
  const fewer = { questions: "8/ab", trace: "u", units: 500 };
  const askedLess = (fields = {}, route = {}) =>
    reportOf(
      smallRun({
        packageRecord: pkg(
          "pkgw",
          packageRun({ questions: "9/ab" }, { ...planned, questions: "9/ab", units: 600 }),
          packageRun({ ...fewer, ...fields }, { ...planned, ...fewer, ...route }),
        ),
      }),
    );
  const once = askedLess();
  assert.deepEqual(
    [once.status, once.verdict],
    [
      1,
      `apart in the questions asked alone: every plan, check, diagnostic and other result equal; sources 1, in their work alone 0; ${PACKAGES_LACK}`,
    ],
  );
  const counted = "4 runs apart, in questions (fewer) 4, trace 4, units (fewer) 4";
  assert.deepEqual(
    reportLines(once).filter((line) => line.includes("runs apart")),
    [`packages: ${counted}`, `packages route: ${counted}`],
  );
  for (const [fields, route, reason] of [
    [{ checks: "e" }, {}, `differs: ${smallPackage}: forward: checks`],
    [{ diagnostics: "e" }, {}, `differs: ${smallPackage}: forward: diagnostics`],
    [{}, { plan: "q" }, `differs: ${smallPackage}: forward route: plan`],
    [{ stopped: "work" }, {}, `moved: ${smallPackage}: forward: completed with a result → `],
  ]) {
    const { verdict, reasons } = askedLess(fields, route);
    assert.match(verdict, /^apart: sources moved [01], apart in a result [01], /u, reason);
    assert.ok(
      reasons.some((given) => given.startsWith(`packages: ${reason}`)),
      reasons.join("\n"),
    );
  }
});

test("evidence-report: a creator's compile of a package is compared by its outcome, its refusal and its results, and counted on each tree; the verdict says what the packages lack where the head's runner made none (#7360)", () => {
  const report = (base, head) => reportOf(smallRun({ packageRecord: pkg("pkgw", base, head) }));
  const refused = compiledRun(refusedCompile);
  const wrong = compiledRun({ plan: null, codes: { TSV043: 1 }, diagnostics: "e" });
  for (const [base, head, status, reason] of [
    [compiledRun(), compiledRun(), 0],
    [refused, refused, 0],
    // (a gate that refuses on one tree alone, on either: that tree's research route has no other to be held to)
    [compiledRun(), refused, 1, "moved: : completed with a result → refused by the route"],
    [refused, compiledRun(), 1, "moved: : refused by the route → completed with a result"],
    [refused, compiledRun({ ...refusedCompile, text: "y" }), 1, "differs: : text"],
    [compiledRun(), wrong, 1, "moved: : completed with a result → completed without a result"],
    [
      wrong,
      compiledRun({ plan: null, codes: { TSV078: 1 }, diagnostics: "e" }),
      1,
      "differs: : codes",
    ],
    [compiledRun(), compiledRun({ trace: "u" }), 0],
  ]) {
    const r = report(base, head);
    assert.equal(r.status, status, reason);
    assert.ok(!r.verdict.includes(PACKAGES_LACK), r.verdict);
    if (reason === undefined) continue;
    const [kind, what] = reason.split(": : ");
    assert.deepEqual(
      r.reasons,
      MODE_NAMES.map((m) => `packages: ${kind}: ${smallPackage}: ${m} compile: ${what}`),
    );
  }
  // (each package's outcome per mode in the JSON; a line for each kind that both trees share, but a plan)
  const moved = report(compiledRun(), refused);
  assert.deepEqual(moved.parts.packages.compiles, {
    [smallPackage]: Object.fromEntries(MODE_NAMES.map((m) => [m, ["P", "S"]])),
  });
  const counted = "packages, each mode compiled as a creator compiles: ";
  const linesOf = (r) =>
    reportLines(r).filter((line) => /^packages(?:, each| compile )/u.test(line));
  assert.deepEqual(linesOf(moved), [
    `${counted}base 4 completed with a result; head 4 refused by the route`,
  ]);
  const inOneMode = pkg("pkgw", compiledRun());
  inOneMode.modes[1] = packageMode("reversed", refused);
  assert.deepEqual(linesOf(reportOf(smallRun({ packageRecord: inOneMode }))), [
    `${counted}base 3 completed with a result, 1 refused by the route; head 3 completed with a result, 1 refused by the route`,
    `packages compile refused by the route on both trees (1): ${smallPackage} (reversed)`,
  ]);
  assert.match(report(compiledRun(), compiledRun({ trace: "u" })).verdict, /^equal but for work/u);
  // (a difference that a refusal, or the errors told in its place, hide from a creator's compile: the route's)
  for (const compile of [refusedCompile, { ...refusedCompile, outside: "limit" }, { plan: null }]) {
    const base = compiledRun(compile);
    const route = { ...base.route, facts: digest(16)("other") };
    assert.deepEqual(
      report(base, { ...base, route }).reasons,
      MODE_NAMES.map((m) => `packages: differs: ${smallPackage}: ${m} route: facts`),
    );
  }
  // (a compile without a plan whose research route is missing, one with a plan that has one, and a compile on one tree
  // alone: no runner writes it)
  const { route, ...unrouted } = refused;
  assert.equal(report(unrouted, refused).status, 3);
  assert.equal(report(compiledRun(), packageRun()).status, 3);
  assert.equal(report({ ...compiledRun(), route }, compiledRun()).status, 3);
  // (what a refused or a returned compile always has, lost on both trees)
  for (const [fields, lost] of [
    [refusedCompile, "text"],
    [refusedCompile, "error"],
    [{}, "diagnostics"],
    [{}, "facts"],
    [{ plan: null }, "checked"],
  ]) {
    const run = compiledRun(fields);
    run.compile[lost] = null;
    assert.equal(report(run, run).status, 3, lost);
  }
  // (a record's value where a digest belongs could be the package's text: named by its field alone)
  const leaking = compiledRun(refusedCompile);
  leaking.compile.text = "PRIVATE, not a digest";
  const leaked = report(leaking, leaking);
  assert.equal(leaked.status, 3);
  assert.ok(!JSON.stringify(leaked).includes("PRIVATE"), leaked.notRun.join("; "));
  assert.ok(
    leaked.notRun.some((why) => why.includes("malformed (modes[0].base.compile.")),
    leaked.notRun.join("; "),
  );
  assert.ok(report(packageRun(), packageRun()).verdict.endsWith(PACKAGES_LACK));
  // (records with and without a creator's compile in one run: of two runners, never whole)
  const files = smallRun();
  const two = ["pkgw", "older"].map((name) => JSON.stringify([0, name]));
  const [m] = files["manifest.json"];
  const packages = Object.fromEntries(two.map((id) => [id, INPUT]));
  files["manifest.json"] = [
    { ...m, owed: owedLines("packages", two, [two]), inputs: { ...m.inputs, packages } },
  ];
  const records = `p-packages/${SMALL.packages}/out/packages.jsonl`;
  const mixed = (older) =>
    reportOf({ ...files, [records]: [pkg("pkgw", compiledRun()), pkg("older", older)] });
  assert.equal(mixed(compiledRun()).status, 0);
  assert.deepEqual(
    [mixed(packageRun()).status, mixed(packageRun()).notRun],
    [3, ["packages: 1 without a creator's compile, which the others have"]],
  );
});

test("evidence-report: every field of every raw form, deleted, null, of another type or outside its domain, on one tree or both, is never 0 and names the record", () => {
  const set = () => `p-set/${SMALL.set}/out/plans.jsonl`;
  const packages = `p-packages/${SMALL.packages}/out/packages.jsonl`;
  const owed = `p-owed/${SMALL.owed}/out/owed.jsonl`;
  // (each raw form, at its file and line, its witness's run, and what names it in the report)
  const targets = [
    ["set record", set(), 0, smallRun(), "s0"],
    [
      "set record",
      set(),
      0,
      smallRun({
        setRecord: {
          set: "corpus",
          name: "s0",
          key: K,
          stalled: "units",
          run: null,
          work: 5,
          allowance: 6,
        },
      }),
      "s0",
    ],
    [
      "set record",
      set(),
      0,
      smallRun({
        setRecord: {
          set: "corpus",
          name: "s0",
          key: K,
          uncharged: "safety net 9 s",
          run: { at: "x" },
        },
      }),
      "s0",
    ],
    ["package record", packages, 0, smallRun(), smallPackage],
    [
      "package record",
      packages,
      0,
      smallRun({ packageRecord: pkg("pkgw", analysisThrew("f (a.js)")) }),
      smallPackage,
    ],
    [
      "package record",
      packages,
      0,
      smallRun({ packageRecord: pkg("pkgw", noRequest()) }),
      smallPackage,
    ],
    ...[{}, refusedCompile, unparsedCompile].map((fields) => [
      "package record",
      packages,
      0,
      smallRun({ packageRecord: pkg("pkgw", compiledRun(fields)) }),
      smallPackage,
    ]),
    [
      "package record",
      packages,
      0,
      smallRun({ packageRecord: { name: "pkgw", root: 0, input: INPUT, incomplete: "exit 1" } }),
      smallPackage,
    ],
    ["owed head", owed, 0, smallRun(), /owed|s0/],
    ["owed shard", owed, 1, smallRun(), /owed|s0/],
    ["owed end", owed, 2, smallRun(), /owed|s0/],
    ["manifest", "manifest.json", 0, smallRun(), /manifest|recorded/],
    ["job record", `p-set/${SMALL.set}/meta.json`, 0, smallRun(), "set-0of1"],
    ["set summary", `p-set/${SMALL.set}/out/plans.log`, 0, smallRun(), "plans.log"],
    [
      "package summary",
      `p-packages/${SMALL.packages}/out/packages.log`,
      0,
      smallRun(),
      "packages.log",
    ],
    ["checks observed", `p-checks/${SMALL.checks}/out/checks.jsonl`, 0, smallRun(), "checks.jsonl"],
    ["check step", `p-checks/${SMALL.checks}/out/checks.jsonl`, 1, smallRun(), "checks.jsonl"],
  ];
  assert.deepEqual(reportOf(smallRun()).status, 0);
  let cases = 0;
  const missed = [];
  for (const [form, file, line, run, name] of targets) {
    const control = reportOf(run);
    const witness = run[file][line];
    const fields = fieldsOf(FORMS[form], witness);
    // (a field no form holds, on the record and each closed object in it)
    const closed = [[[], FORMS[form]], ...fields].filter(
      ([, spec]) =>
        typeof spec !== "string" &&
        !Object.hasOwn(spec, "map") &&
        !Object.hasOwn(spec, "list") &&
        Object.getOwnPropertySymbols(spec).length === 0,
    );
    const stranger = closed.map(([path]) => [[...path, "stranger"], 1]);
    // (a map's key outside its domain)
    const renamed = fields
      .filter(([, , , key]) => key !== undefined && key !== "text")
      .map(([path, , , key]) => [
        path,
        outside(key)
          .filter((v) => typeof v === "string")
          .map((v) => ({ [RENAME]: v })),
      ]);
    for (const [path, values, optional] of [
      // (every field deleted but the few a runner may leave out, named here apart from the descriptions)
      ...fields.map(([path, spec]) => [path, outside(spec), MAY_BE_ABSENT(form, path)]),
      ...stranger.map(([path, value]) => [path, [value], true]),
      ...renamed.map(([path, values]) => [path, values, true]),
    ]) {
      // (a tree's field on one tree, and on both)
      const tree = path.indexOf("base");
      const trees = tree === -1 ? [[path]] : [[path], [path, path.with(tree, "head")]];
      for (const value of [...(optional ? [] : [DELETE]), ...values])
        for (const paths of trees) {
          const lines = run[file].with(
            line,
            paths.reduce((v, p) => changed(v, p, value), witness),
          );
          const r = reportOf({ ...run, [file]: lines });
          const label = `${form}: ${path.join(".")} ${value === DELETE ? "deleted" : value?.[RENAME] !== undefined ? `renamed ${value[RENAME]}` : JSON.stringify(value)} on ${paths.length} tree(s)`;
          const named = r.notRun.join("\n");
          // (a key outside its domain refused by the form itself, not only by a binding that compares it later)
          if (value?.[RENAME] !== undefined && faultOf(FORMS[form], lines[line]).fault === null)
            missed.push(`${label}: its form admits the key`);
          if (
            r.status !== 3 ||
            isDeepStrictEqual(r.notRun, control.notRun) ||
            !(typeof name === "string" ? named.includes(name) : name.test(named))
          )
            missed.push(`${label}: ${r.status}: ${r.notRun.join("; ")}`);
          cases += 1;
        }
    }
  }
  assert.deepEqual(missed.slice(0, 10), [], `${missed.length} of ${cases}`);
  assert.ok(cases > 800, `${cases} cases`);
});

test("evidence-report: only the jobs the manifest submitted are read, each on its trees and inputs; any load that fails is a reason, never an exception", () => {
  const run = smallRun();
  const metaOf = (part) => `p-${part}/${SMALL[part]}/meta.json`;
  const other = "f".repeat(14);
  const foreign = Object.fromEntries(
    Object.entries(run)
      .filter(([file]) => file.startsWith(`p-set/${SMALL.set}/`))
      .map(([file, rows]) => [file.replace(SMALL.set, other), rows]),
  );
  const apart = setRecord("s0", [
    setMode("forward", compile(), compile({ plan: "q" })),
    ...each().slice(1),
  ]);
  foreign[`p-set/${other}/meta.json`] = [meta("set", "set-0of1", other)];
  foreign[`p-set/${other}/out/plans.jsonl`] = [apart];
  // (a second job under the name of one that ran out: never read, and the run not whole)
  const beside = reportOf({ ...run, ...foreign });
  assert.equal(beside.status, 3);
  assert.deepEqual(
    [beside.notRun, beside.parts.set.differences],
    [
      [
        `p-set: ${other} is no job this manifest submitted, nor in place of one: set-0of1 (${SMALL.set}) ran out, and a job that ran out is never replaced`,
      ],
      [],
    ],
  );
  // (a job of another submission in the checks' campaign leaves the set as it is)
  const checks = `p-checks/${SMALL.checks}`;
  const inChecks = reportOf({
    ...run,
    [`p-checks/${other}/meta.json`]: run[`${checks}/meta.json`],
  });
  assert.deepEqual(
    [beside.setNotRun, inChecks.notRun.length, inChecks.setNotRun],
    [beside.notRun, 1, []],
  );
  // (the queue's own earlier attempts of a listed job, kept beside its result: the job's, never read)
  const attempts = Object.fromEntries(
    Object.entries(foreign).map(([file, rows]) => [
      file.replace(other, `${SMALL.set}.superseded1794719283`),
      rows,
    ]),
  );
  const attempted = reportOf({ ...run, ...attempts });
  assert.deepEqual([attempted.status, attempted.notRun], [0, []]);
  const without = Object.fromEntries(
    Object.entries({ ...run, ...foreign }).filter(
      ([file]) => !file.startsWith(`p-set/${SMALL.set}/`),
    ),
  );
  const lost = reportOf(without);
  assert.equal(lost.status, 3);
  assert.ok(lost.notRun.includes(`set-0of1 (${SMALL.set}): not received`), lost.notRun.join("; "));
  const cases = [
    // (a record naming another job, another campaign, other trees, or no runner's ending)
    [{ [metaOf("set")]: [meta("set", "set-0of1", other)] }, "its record names another job"],
    [
      { [metaOf("set")]: [{ ...meta("set", "set-0of1", SMALL.set), campaign: "q-set" }] },
      "its record names another job",
    ],
    [
      {
        [metaOf("packages")]: [
          meta("packages", "packages-0of1", SMALL.packages, {
            commits: { base: BASE, head: BASE },
          }),
        ],
      },
      "ran on other trees than the manifest's",
    ],
    [
      {
        [metaOf("owed")]: [meta("owed", "owed-set", SMALL.owed, { exit: 137, outcome: "killed" })],
      },
      "did not run out",
    ],
    // (the jobs of a part reading two revisions of one input, or a package compiled from another input)
    [
      { [metaOf("owed")]: [meta("owed", "owed-set", SMALL.owed, { data: { [CORPUS]: R2 } })] },
      `read at revisions ${R1} (plan, set-0of1), ${R2} (owed-set)`,
    ],
    [
      {
        [`p-packages/${SMALL.packages}/out/packages.jsonl`]: [
          {
            ...pkg("pkgw", packageRun({}, { error: null, outside: null, plan: "p" })),
            input: "f".repeat(16),
          },
        ],
      },
      "its input is not the one submitted",
    ],
  ];
  // (the checks job in another checkout, against another base, or on trees: it is a checkout's job)
  const checksOf = (observed) => ({
    [`p-checks/${SMALL.checks}/out/checks.jsonl`]: [
      { observed: { ...OBSERVED.observed, ...observed } },
      { step: "check-changed", status: 0 },
    ],
  });
  cases.push(
    [checksOf({ head: BASE }), "ran in another checkout or against another base"],
    [checksOf({ base: HEAD }), "ran in another checkout or against another base"],
    [
      {
        [metaOf("checks")]: [
          meta("checks", "checks", SMALL.checks, { commits: { base: BASE, head: HEAD } }),
        ],
      },
      "ran on other trees than the manifest's",
    ],
    // (a revision the queue never writes: no fingerprint, so no revision a part's jobs can share)
    [
      { [metaOf("owed")]: [meta("owed", "owed-set", SMALL.owed, { data: { [CORPUS]: 0 } })] },
      "its record: ",
    ],
  );
  // (an owed identity of another shape, in the list's head and its shard: refused in the loader, never parsed later)
  for (const bad of ["bad", "null", "42", "{}", '["s0"]', JSON.stringify([0, "pkgw"])])
    cases.push([
      { [`p-owed/${SMALL.owed}/out/owed.jsonl`]: owedLines("set", [bad], [[bad]]) },
      "is no set id",
    ]);
  for (const bad of ["bad", "[]", smallSetId]) {
    const [manifestOf] = run["manifest.json"];
    cases.push([
      {
        "manifest.json": [
          {
            ...manifestOf,
            owed: owedLines("packages", [bad], [[bad]]),
            inputs: { ...manifestOf.inputs, packages: { [bad]: INPUT } },
          },
        ],
      },
      "package id",
    ]);
  }
  for (const [files, why] of cases) {
    const r = reportOf({ ...run, ...files });
    assert.equal(r.status, 3, why);
    assert.ok(
      r.notRun.some((reason) => reason.includes(why)),
      `${why}: ${r.notRun.join("; ")}`,
    );
  }
  const notPlanned = (why, files, header) => {
    const r = reportOf({ ...run, ...files }, header);
    assert.equal(r.status, 3, why);
    for (const reason of [why, "set-0of1: plans.jsonl: its record is not the plan's"])
      assert.ok(
        r.notRun.some((each) => each.includes(reason)),
        `${why}: ${r.notRun.join("; ")}`,
      );
  };
  const planned = setHeader(0, 1);
  notPlanned("a record of another corpus than the plan's", {}, { ...planned, cases: K });
  notPlanned("a record of another plan", {}, { ...planned, plan: { ...planned.plan, digest: K } });
  notPlanned(
    "a record of set 1/2, not set 0/1",
    {},
    { ...planned, plan: { ...planned.plan, slot: "1/2" } },
  );
  notPlanned("out/plan.json is no plan: plan.plan: not 1", {
    [`p-plan/${SMALL.plan}/out/plan.json`]: [{ ...setPlan(1).plan, plan: 2 }],
  });
  // (a part's owed identity refused leaves another part's difference standing)
  const beside2 = reportOf({
    ...smallRun({
      packageRecord: pkg(
        "pkgw",
        packageRun({}, { error: null, outside: null, plan: "p" }),
        packageRun({}, { error: null, outside: null, plan: "q" }),
      ),
    }),
    [`p-owed/${SMALL.owed}/out/owed.jsonl`]: owedLines("set", ["{}"], [["{}"]]),
  });
  assert.equal(beside2.status, 3);
  assert.ok(beside2.parts.packages.differences.length > 0, beside2.notRun.join("; "));
  // (a file cut short or no JSON: a reason naming it)
  const root = mkdtempSync(join(tmpdir(), "compiler-replay-forms-"));
  try {
    for (const [file, why] of [
      [metaOf("packages"), "packages-0of1 (c0000000000000): its record: "],
      [`p-packages/${SMALL.packages}/out/packages.log`, "packages-0of1: packages.log: "],
      [
        `p-packages/${SMALL.packages}/out/packages.jsonl`,
        "packages-0of1: packages.jsonl: line 1 is no JSON",
      ],
      [`p-owed/${SMALL.owed}/out/owed.jsonl`, "owed-set: owed.jsonl: line 1 is no JSON"],
      [`p-checks/${SMALL.checks}/out/checks.jsonl`, "checks.jsonl: line 1 is no JSON"],
      ["manifest.json", "manifest: "],
    ]) {
      rmSync(root, { recursive: true, force: true });
      for (const [name, rows] of Object.entries(run)) write(join(root, name), rows);
      writeFileSync(join(root, file), '{"cut');
      const r = evidenceReport(loadInputs(join(root, "manifest.json"), root));
      assert.equal(r.status, 3, file);
      assert.ok(
        r.notRun.some((reason) => reason.includes(why)),
        `${file}: ${r.notRun.join("; ")}`,
      );
      assert.doesNotThrow(() => reportLines(r));
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("evidence-report: a job stopped or lost before it ran out is replaced by the one that ran out and was asked the same; one asked anything else, or beside a job that ran out, leaves the evidence not whole (#7821)", () => {
  const compared = (runner, rest, file) =>
    `node "$SX_TREE_head/tests/families/${runner}.mjs" "$SX_TREE_base" "$SX_TREE_head" ${rest} --out "$SX_OUT/${file}.jsonl" > "$SX_OUT/${file}.log"`;
  const scripts = {
    plan: `node "$SX_TREE_head/tests/families/plan.mjs" "$SX_OUT" --set 1`,
    set: compared("plans", "corpus --shard 0/1 --timeout 900 --memory 2048", "plans"),
    owed: `node "$SX_TREE_head/tests/families/plans.mjs" corpus --shard 0/1 --owed`,
    packages: compared(
      "packages",
      "--root '/k' --shard 0/1 --timeout 3600 --memory 6500",
      "packages",
    ),
    checks: `node tools/check-changed.mjs --base ${BASE}; node tools/test-output-filter.mjs 'dist/a.test.js'`,
  };
  const [again, second] = ["9".repeat(14), "8".repeat(14)];
  const kept = (fields = {}, jobFields = () => ({})) => {
    const [m] = smallRun()["manifest.json"];
    const jobs = m.jobs.map((j) => ({
      ...j,
      script: scripts[j.part],
      node: "26",
      ...jobFields(j),
    }));
    return { ...m, ...fields, jobs };
  };
  /** The small run whose job of `part` was submitted again under each id of `by`, `fields` over that one's record. */
  const run = (part, by, { first = null, manifest: m = kept(), files = smallRun() } = {}) => {
    const at = `p-${part}/${SMALL[part]}/`;
    const own = Object.entries(files).filter(([file]) => file.startsWith(at));
    const out = { ...files, "manifest.json": [m] };
    const [record] = files[`${at}meta.json`];
    for (const [file] of own) if (first === null) delete out[file];
    if (first !== null) out[`${at}meta.json`] = [{ ...record, ...first }];
    for (const [id, fields] of Object.entries(by)) {
      for (const [file, rows] of own) out[file.replace(SMALL[part], id)] = rows;
      out[`p-${part}/${id}/meta.json`] = [
        {
          ...record,
          id,
          command: ["bash", "-c", scripts[part]],
          inputs: part === "set" ? { "plan/out/plan.json": K } : {},
          in_result: part === "set" ? { plan: SMALL.plan } : {},
          node: "26",
          patch_from_commit: null,
          worktree_onto: null,
          merged_with: {},
          merged: null,
          ...fields,
        },
      ];
    }
    return reportOf(out);
  };
  const whole = reportOf(smallRun());
  const stopped = { exit: null, outcome: "cancelled" };
  const script = (part, from, to) => {
    assert.ok(scripts[part].includes(from), `${part}: ${from}`);
    return { command: ["bash", "-c", scripts[part].replace(from, to)] };
  };
  for (const part of Object.keys(SMALL)) {
    const { name } = kept().jobs.find((j) => j.part === part);
    for (const [first, why] of [
      [null, "not received"],
      [stopped, "did not run out (cancelled)"],
    ]) {
      // (an attempt that was itself stopped is no second job in its place)
      const r = run(part, { [second]: stopped, [again]: {} }, { first });
      assert.deepEqual([r.status, r.verdict, r.notRun, r.again], [0, whole.verdict, [], []], part);
      const line = `replaced: ${name}: ${again}, the same job submitted again, for ${SMALL[part]}, ${why}`;
      assert.ok(reportLines(r).includes(line), reportLines(r).join("\n"));
      // (the scripts hold the packages' folders, and stay in the manifest)
      assert.ok(!JSON.stringify(r).includes("SX_"), part);
    }
    // (without one, the report says how to get it, and only where its manifest could hold it to the first)
    const lost = run(part, {});
    assert.deepEqual([lost.status, lost.again], [3, [SMALL[part]]]);
    assert.ok(reportLines(lost).some((line) => line.includes(`sx-job again ${SMALL[part]};`)));
    assert.deepEqual(run(part, {}, { manifest: smallRun()["manifest.json"][0] }).again, []);
  }
  // (what the replacement found is the run's: a difference in it is one of the run)
  const apart = [setMode("forward", compile(), compile({ plan: "q" })), ...each().slice(1)];
  const differing = smallRun({ setRecord: setRecord("s0", apart) });
  assert.equal(run("set", { [again]: {} }, { files: differing }).status, 1);
  // (the one difference allowed: the base read from an earlier run, never in a run asked with --two-trees)
  const plan = (part) => (part === "set" ? { plan: SMALL.plan } : {});
  const reading = (part) => ({
    command: ["bash", "-c", readingRecord(scripts[part])],
    inputs: { "record/out/f.jsonl": K, ...(part === "set" ? { "plan/out/plan.json": K } : {}) },
    in_result: { record: second, ...plan(part) },
  });
  for (const part of ["set", "packages"])
    assert.equal(run(part, { [again]: reading(part) }).status, 0, part);

  const command = "its command is not the one evidence queued";
  const inputs = "it was not given the inputs evidence gave";
  const cases = [
    // (the four of #7821: other limits, another test list, the head's tree twice, a set shard's limits)
    ["packages", script("packages", "--timeout 3600", "--timeout 60"), command],
    ["packages", script("packages", "--memory 6500", "--memory 65000"), command],
    ["checks", script("checks", "dist/a.test.js", "dist/b.test.js"), command],
    ["packages", script("packages", '"$SX_TREE_base"', '"$SX_TREE_head"'), command],
    ["set", script("set", '"$SX_TREE_base"', '"$SX_TREE_head"'), command],
    ["set", script("set", "--memory 2048", "--memory 512"), command],
    ["set", script("set", "--timeout 900", "--timeout 9"), command],
    // (a command that is no script, or a base read from any other place)
    ["set", { command: ["node", "-e", scripts.set] }, command],
    ["set", { command: undefined }, command],
    ["set", script("set", " --out ", ' --base-record "$SX_TREE_head/plans.jsonl" --out '), command],
    // (a patch, another input, a changed checkout, another Node, other trees)
    ["checks", { inputs: { "patch.diff": K } }, inputs],
    ["checks", { in_result: { tree: second } }, inputs],
    ["set", { in_result: {}, inputs: {} }, inputs],
    ...["plan", "owed", "packages", "checks"].map((p) => [
      p,
      { in_result: { plan: second } },
      inputs,
    ]),
    // (a record beside a script that reads none, and a script that reads one without it)
    ["set", { in_result: { record: second, ...plan("set") } }, inputs],
    ["packages", { ...reading("packages"), in_result: {}, inputs: {} }, inputs],
    ["checks", { in_result: undefined }, "its record names no inputs"],
    ["checks", { inputs: undefined }, "its record names no inputs"],
    ["checks", { patch_from_commit: { "": HEAD } }, "its checkout was changed"],
    ["checks", { worktree_onto: { "": { head: HEAD } } }, "its checkout was changed"],
    ["checks", { merged_with: { "": { sha: BASE } } }, "its checkout was changed"],
    ["checks", { merged: { "": BASE } }, "its checkout was changed"],
    ...["patch_from_commit", "worktree_onto", "merged_with", "merged"].map((field) => [
      "checks",
      { [field]: undefined },
      "its checkout was changed",
    ]),
    ["set", { node: "24" }, "it ran under Node 24, not 26"],
    ["packages", { node: undefined }, "it ran under Node undefined, not 26"],
    ["set", { commits: { base: HEAD, head: HEAD } }, "ran on other trees than the manifest's"],
    ["set", { name: "set-1of2" }, "its name is no job's"],
    ["set", { id: second }, "its record names another job"],
  ];
  const refused = (r, why) => {
    assert.equal(r.status, 3, why);
    assert.ok(
      r.notRun.some((reason) => reason.includes(why)),
      `${why}: ${r.notRun.join("; ")}`,
    );
    assert.ok(!JSON.stringify(r).includes("SX_"), why);
  };
  for (const [part, fields, why] of cases) refused(run(part, { [again]: fields }), why);
  const twoTrees = kept({ twoTrees: true });
  for (const part of ["set", "packages"]) {
    refused(run(part, { [again]: reading(part) }, { manifest: twoTrees }), command);
    const unread = { in_result: { record: second, ...plan(part) } };
    refused(run(part, { [again]: unread }, { manifest: twoTrees }), inputs);
    assert.equal(run(part, { [again]: {} }, { manifest: twoTrees }).status, 0, part);
  }
  refused(run("set", { [again]: {}, [second]: {} }), "2 jobs ran out in its place");
  // (a base of another Node than the head's: the checks run under the head's, the jobs on both trees under the base's)
  for (const [trees, checks] of [
    ["24", "26"],
    ["26", "24"],
  ]) {
    const manifest = kept({}, ({ part }) => ({ node: part === "checks" ? checks : trees }));
    for (const [part, own, other] of [
      ["checks", checks, trees],
      ["set", trees, checks],
    ]) {
      assert.equal(run(part, { [again]: { node: own } }, { manifest }).status, 0, part);
      refused(
        run(part, { [again]: { node: other } }, { manifest }),
        `it ran under Node ${other}, not ${own}`,
      );
    }
  }
  // (one asked something else beside the one that would stand, though it did not run out)
  const other = { ...script("set", "--memory 2048", "--memory 512"), ...stopped };
  refused(run("set", { [again]: {}, [second]: other }), command);
  for (const first of [{}, { exit: 1, outcome: "exit 1" }])
    refused(run("set", { [again]: {} }, { first }), "a job that ran out is never replaced");
  const older = { manifest: smallRun()["manifest.json"][0] };
  refused(run("set", { [again]: {} }, older), "before it kept each job's command and Node");
  // (a manifest that keeps one of the two alone, beside a record without it too: nothing to hold it to, never alike)
  for (const field of ["script", "node"]) {
    const manifest = kept({}, () => ({ [field]: undefined }));
    const without = field === "node" ? { node: undefined } : { command: undefined };
    refused(
      run("set", { [again]: without }, { manifest }),
      "before it kept each job's command and Node",
    );
    assert.deepEqual(run("set", {}, { manifest }).again, [], field);
  }
});

/** A package's line of `package-messages.mjs`, `at` its entries by change, each one new warning. */
const messagesOf = (name, ...changes) => ({
  name,
  root: 0,
  runs: [
    {
      modes: MODE_NAMES,
      unlike: [],
      at: changes.map((change) => ({
        change,
        new: [`warning TSV078 Rainy.tease:3:1 'secret' may fail`],
        gone: [],
        reworded: [],
        ended: null,
        other: false,
      })),
    },
  ],
});
/** The results of three packages, the first two apart in their messages, the last in its work alone. */
const TITLES = ["Rainy Garden", "Second Title", "Third"];
const threePackages = (messages) => {
  const ids = TITLES.map((name) => JSON.stringify([0, name]));
  return evidenceResults({
    packages: TITLES.map((name, k) =>
      pkg(name, compiledRun(), compiledRun(k < 2 ? { diagnostics: "e" } : { trace: "u" })),
    ),
    messages,
    manifest: manifest({
      set: false,
      owed: owedLines("packages", ids, [ids]),
      inputs: { corpus: CORPUS, packages: Object.fromEntries(ids.map((id) => [id, INPUT])) },
    }),
  });
};
const [RAINY, SECOND] = TITLES.map((name) => {
  const id = JSON.stringify([0, name]);
  return packageLabels([id])[id];
});
/** `evidence-report` of `p` in `root` with `more`: its status, its lines of messages and its file of places, no text shown. */
function messagesReported({ root, file }, env = process.env, ...more) {
  const json = join(root, "report.json");
  const places = join(root, "report.messages.txt");
  writeFileSync(places, "of an earlier report\n");
  const args = ["p", "--owner", "o", "--results", root, "--manifest", file, "--json", json];
  const ran = spawnSync(process.execPath, [tool, "evidence-report", ...args, ...more], {
    encoding: "utf8",
    env,
  });
  for (const text of [ran.stdout, readFileSync(json, "utf8")])
    assert.doesNotMatch(text, /Rainy|Second|Third|secret/u);
  return {
    status: ran.status,
    lines: ran.stdout.split("\n").filter((line) => /errors and warnings/u.test(line)),
    places: existsSync(places) ? readFileSync(places, "utf8") : null,
    stderr: ran.stderr,
  };
}

test("evidence-report: the errors and warnings that a package's compile gains, loses or rewords are counted, their places and words in a file beside the report alone; a shard without them is named and changes no verdict (Q-833)", () => {
  const report = (messages) => {
    const results = threePackages(messages);
    try {
      return messagesReported(results);
    } finally {
      rmSync(results.root, { recursive: true, force: true });
    }
  };
  const { status, lines, places } = report([messagesOf(TITLES[0], null)]);
  assert.equal(status, 1);
  assert.deepEqual(lines.slice(0, -1), [
    "packages errors and warnings: new 1 in 1 package (warning TSV078 1); gone 0; reworded 0",
    `packages errors and warnings of ${RAINY}: new warning TSV078 1`,
    `packages errors and warnings NOT TOLD of 1: no line of it: ${SECOND}`,
  ]);
  assert.match(lines.at(-1), /: \/.*\/report\.messages\.txt$/u);
  assert.match(places, new RegExp(`^${RAINY}\\n[^]*'secret' may fail\\n$`, "u"));
  for (const [messages, why] of [
    [undefined, /its shard made none: .*: package \w+, package \w+$/u],
    [
      TITLES.map((name) => ({ name, root: 0, runs: "secret" })),
      /its line is not of its form: package \w+, package \w+$/u,
    ],
  ]) {
    const without = report(messages);
    assert.deepEqual([without.status, without.lines.length, without.places], [1, 1, null]);
    assert.match(without.lines[0], why);
  }
});

test("evidence-report --by-change compiles the packages apart on each commit between that touches src/, in jobs raised with the landing, and lays each message at its change; the report of a list names the command, or the change where one alone touches src/, and that of a branch neither (Q-833)", () => {
  const home = mkdtempSync(join(tmpdir(), "compiler-replay-packages-"));
  const calls = queueThatRuns(home, home);
  const results = threePackages(TITLES.slice(0, 2).map((name) => messagesOf(name, null)));
  const env = { ...process.env, PATH: `${home}:${process.env.PATH}`, HOME: home };
  const commits = [BASE, "1".repeat(40), "2".repeat(40), HEAD];
  /** The commits' titles, and the text of `src/` at the base and at each. */
  const stack = (titles, src) => {
    const log = titles.map((title, k) => `${commits[k + 1]} ${commits[k]}\t${title}`);
    writeFileSync(join(home, "log"), `${log.join("\n")}\n`);
    writeFileSync(
      join(home, "src"),
      commits.map((commit, k) => `${commit}:src ${src[k]}\n`).join(""),
    );
  };
  writeFileSync(
    join(home, "git"),
    `#!/bin/sh\ncase "$1" in log) cat '${home}/log' ;; rev-parse) grep "^$2 " '${home}/src' | cut -d ' ' -f 2 ;; *) exit 1 ;; esac\n`,
    { mode: 0o755 },
  );
  // (the head's step, standing in: every package it is given gains one warning at the last tree)
  mkdirSync(join(home, "head", "tools"), { recursive: true });
  writeFileSync(
    join(home, "head", "tools", "compiler-replay.mjs"),
    `import { readFileSync } from "node:fs";
const told = ${JSON.stringify(messagesOf("", null, "last"))};
const { REASON } = process.env;
for (const line of readFileSync(process.argv[3], "utf8").trim().split("\\n")) {
  const { name, root, modes } = JSON.parse(line);
  if (modes.length !== 4 || modes[0].base.compile.diagnostics === modes[0].head.compile.diagnostics) process.exit(1);
  if (REASON) {
    console.log(JSON.stringify({ name, root, failed: REASON }));
    continue;
  }
  const last = process.argv.findLast((_, k) => process.argv[k - 1] === "--tree").split("=")[0];
  console.log(JSON.stringify({ ...told, name, root }).replace('"last"', JSON.stringify(last)));
}
`,
  );
  const lines = (...more) => messagesReported(results, env, ...more).lines;
  try {
    const list = ["Words (#7)", "One (#1) (#8)", "Two (#9)"];
    stack(list, ["a", "a", "b", "c"]);
    const ask = lines().find((line) => line.includes("the list's"));
    assert.match(ask, /list's 2 that touch src\/ .* evidence-report p --owner o --by-change /u);
    const landing = { ...env, REPLAY_LEVEL: "landing" };
    const { status, lines: said, stderr } = messagesReported(results, landing, "--by-change");
    assert.equal(status, 1, stderr);
    assert.deepEqual(said.slice(1, -1), [
      "packages errors and warnings at #8: none",
      "packages errors and warnings at #9: new 2 in 2 packages (warning TSV078 2); gone 0; reworded 0",
      ...[RAINY, SECOND].map(
        (label) => `packages errors and warnings of ${label}: new warning TSV078 1 at #9`,
      ),
    ]);
    const [job, ...after] = calls();
    assert.deepEqual(
      job.filter((_, k) => job[k - 1] === "--commit"),
      [`base=${BASE}`, `change1=${commits[2]}`, `head=${HEAD}`],
    );
    assert.match(
      job.at(-1),
      /--tree "base=\$SX_TREE_base" --tree "#8=\$SX_TREE_change1" --tree "#9=\$SX_TREE_head"/u,
    );
    const id = `${"0".repeat(13)}2`;
    assert.deepEqual(after, [
      ["priority", "landing", id],
      ["wait", id, "--max", "50m"],
    ]);
    assert.deepEqual(lines("--by-change", "--jobs", id).slice(1, 3), said.slice(1, 3));
    assert.equal(calls().filter(([step]) => step === "--name").length, 1);
    const lost = messagesReported(results, { ...env, LOST: "1" }, "--by-change");
    assert.equal(lost.status, 3);
    // (what the replay told stays, whichever way its changes are not told apart)
    const untold = messagesReported(
      results,
      { ...env, REASON: "its job had no time left for it" },
      "--by-change",
    );
    assert.equal(untold.status, 1);
    for (const [{ lines: kept, places }, why] of [
      [lost, "in no job of its changes that ended well"],
      [untold, "its job had no time left for it"],
    ]) {
      assert.match(kept[0], /: new 2 in 2 packages /u);
      assert.ok(kept[3].includes(`NOT TOLD BY CHANGE of 2: ${why}: package `), kept[3]);
      assert.match(places, /'secret' may fail/u);
    }
    stack(list, ["a", "a", "b", "b"]);
    assert.match(
      lines()[0],
      /^packages errors and warnings, all at #8, the list's one change to src\/: new 2 /u,
    );
    // (a package its shard's job had no time for: the command makes that one alone, on base and head)
    const late = { name: TITLES[1], root: 0, failed: "its job had no time left for it" };
    const memory = () => {
      const job = calls().findLast(([step]) => step === "--name");
      return job[job.indexOf("--mem") + 1];
    };
    const part = threePackages([messagesOf(TITLES[0], null), late]);
    try {
      const { status, lines: some } = messagesReported(part, env);
      assert.equal(status, 1);
      assert.match(some.at(-3), /NOT TOLD of 1: its job had no time left for it: package \w+$/u);
      assert.match(some.at(-2), /errors and warnings of those not told \(.* --by-change /u);
      const { lines: whole } = messagesReported(part, env, "--by-change");
      assert.match(whole[0], /, all at #8, .*: new 2 in 2 packages /u);
      assert.ok(whole.every((line) => !line.includes("NOT TOLD")));
      const own = calls().findLast(([step]) => step === "--name");
      assert.deepEqual(
        own.filter((_, k) => own[k - 1] === "--commit"),
        [`base=${BASE}`, `head=${HEAD}`],
      );
      assert.equal(memory(), "5G");
      // (a branch with a merge, whose changes cannot be told apart, has its rest made all the same)
      writeFileSync(join(home, "log"), `${HEAD} ${commits[1]}\tMerge main\n`);
      const merged = messagesReported(part, env, "--by-change");
      assert.match(merged.lines[0], /^packages errors and warnings: new 2 in 2 packages /u);
      assert.match(merged.stderr, /^the changes are not told apart: /mu);
    } finally {
      rmSync(part.root, { recursive: true, force: true });
    }
    // (one that needed a larger heap: jobs of more memory, beside the one told, at each change of a list)
    stack(list, ["a", "a", "b", "c"]);
    const large = threePackages([
      messagesOf(TITLES[0], null),
      { ...late, failed: "it needs a heap over 3840 MB" },
    ]);
    try {
      const { lines: whole } = messagesReported(large, env, "--by-change");
      assert.match(whole[2], / at #9: new 2 in 2 packages /u);
      assert.equal(memory(), "9G");
    } finally {
      rmSync(large.root, { recursive: true, force: true });
    }
    // (a builder's commits, each titled with the one issue's number)
    stack(["One (#5)", "Two (#5)", "Three (#5)"], ["a", "b", "c", "d"]);
    assert.ok(lines().every((line) => !line.includes("the list's")));
  } finally {
    rmSync(results.root, { recursive: true, force: true });
    rmSync(home, { recursive: true, force: true });
  }
});
