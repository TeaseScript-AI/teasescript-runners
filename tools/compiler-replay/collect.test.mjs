import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { coverageOf } from "../../tests/families/coverage.mjs";
import { sourceKey } from "../../tests/families/sources.mjs";
import {
  cappedOf,
  cappedText,
  dailyLines,
  report,
  routeOnly,
  setDifference,
  verdict,
} from "./collect.mjs";
import { storedBase } from "./route-text.mjs";
import {
  ROOT,
  apart,
  areaAttempt,
  framed,
  headStore,
  jobId,
  mode,
  planIn,
  planJob,
  ran,
  results,
  same,
  setAttempt,
  tool,
  write,
  writeLibrary,
} from "./test-fixtures.mjs";

test("collect: every shard ran and nothing differs is equal; a shard with no summary is not run, never equal", () => {
  // (three set shards given a record of the base: two read it, one could not, `base-record.mjs`)
  const read = (i) =>
    ({ 0: { job: "j", side: "head" }, 1: { job: "j", side: "head" }, 2: { refused: "why" } })[i];
  const based = results("p", (i) => (i < 3 ? { set: { header: { read: read(i) } } } : {}));
  const equal = results("p", () => ({}));
  const missing = results("p", (i) => (i === 5 ? { area: { ran: false } } : {}));
  try {
    assert.deepEqual(verdict(report("p", equal)), { status: 0, reasons: [] });
    assert.equal(report("p", equal).set.bases, undefined);
    assert.deepEqual(verdict(report("p", based)), { status: 0, reasons: [] });
    const { stdout } = spawnSync(process.execPath, [tool, "collect", "p", "--results", based], {
      encoding: "utf8",
    });
    assert.match(
      stdout,
      /^set shard 0\/16's base: read from j, its head\n.*1\/16.*\nset shard 2\/16's base: why$/mu,
    );
    const { status, reasons } = verdict(report("p", missing));
    assert.equal(status, 3);
    assert.deepEqual(reasons, ["rings: incomplete: slots missing 5/16; 2 places missing"]);
  } finally {
    rmSync(equal, { recursive: true, force: true });
    rmSync(missing, { recursive: true, force: true });
    rmSync(based, { recursive: true, force: true });
  }
});

test("collect says first that a replay's areas come from two finished stores, and which (--computed)", () => {
  const computed = { base: "a".repeat(40), head: "b".repeat(40) };
  const root = results("p", () => ({ area: { header: { computed } } }));
  try {
    const printed = spawnSync(process.execPath, [tool, "collect", "p", "--results", root], {
      encoding: "utf8",
    });
    assert.equal(printed.status, 0, printed.stderr);
    assert.equal(
      printed.stdout.split("\n")[0],
      `areas compared from two finished stores, no source run again: base ${computed.base}, head ${computed.head}`,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("collect says in one line that the plan's version moved between its commits, and from which to which (#8593)", () => {
  const root = results("p", () => ({}));
  const bin = mkdtempSync(join(tmpdir(), "collect-git-"));
  // (each commit asked for its plan's model gives the next version, or with `SAME` one version)
  writeFileSync(
    join(bin, "git"),
    `#!/bin/sh
case "$2" in *:src/plan/model.ts) ;; *) exit 1 ;; esac
[ -n "$SAME" ] || echo x >> "${bin}/asked"
echo "export const INSTRUCTION_PLAN_VERSION = $((110 + $(cat "${bin}/asked" 2>/dev/null | wc -l)));"
`,
    { mode: 0o755 },
  );
  const lines = (more) => {
    const printed = spawnSync(process.execPath, [tool, "collect", "p", "--results", root], {
      encoding: "utf8",
      env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, ...more },
    });
    assert.equal(printed.status, 0, printed.stderr);
    return printed.stdout.split("\n").filter((line) => line.includes("version"));
  };
  try {
    assert.deepEqual(lines({ SAME: "1" }), []);
    assert.deepEqual(lines({}), [
      "the plan's version moved, 111 → 112: plans are compared without it",
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(bin, { recursive: true, force: true });
  }
});

test("collect counts per area the sources a run of which both sides left unanswered for memory, once a source however many shards name it, and no source cut on one side alone; its verdict fails on them, never reading them as compared (#5429, #5561)", () => {
  const cut = (head) => [
    {
      mode: "src-on",
      check: "publication",
      alike: true,
      by: { base: { reason: "memory", node: 1 }, head: { reason: head, node: 1 } },
    },
  ];
  // (shard 2 names shard 0's source again, by a difference of it, cut there too)
  const again = {
    generator: "g",
    source: "s0.0",
    mode: "src-on",
    check: "publication",
    base: "a".repeat(16),
    head: "b".repeat(16),
  };
  const root = results(
    "p",
    (i) =>
      i < 2
        ? { area: { left: { [`s${i}.0`]: cut(["memory", "questions"][i]) } } }
        : { area: { differences: [again], left: { "s0.0": cut("memory") } } },
    { n: 3, sets: 1, leftOut: [{ generator: "g", name: "s9.0", why: "too large" }] },
  );
  try {
    const r = report("p", root);
    // (every shard admitted: a refused one would leave its cut source uncounted)
    assert.equal(r.coverage.rings.state, "full");
    assert.equal(r.areas.rings.memoryCut, 1);
    // (and the cases its plan leaves out of a store, which landing-read names)
    assert.deepEqual(r.leftOut, { rings: [{ generator: "g", name: "s9.0", why: "too large" }] });
    assert.deepEqual(
      verdict(r).reasons.filter((reason) => /memory/u.test(reason)),
      ["rings: 1 sources cut by memory on both sides, not compared"],
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("collect: a route-only difference stands until a row of its part, place and mode agrees, its place by the key of its own files where a slot holds two sources of one name; an earlier part and a stall row are not route text (#3304)", () => {
  const route = {
    generator: "g",
    source: "s",
    mode: "rev-on",
    check: "publication",
    // (both trees' hashes, as run.mjs writes a difference)
    base: "a".repeat(16),
    head: "b".repeat(16),
    part: 3,
    parts: [4, 4],
  };
  const earlier = { ...route, source: "t", part: 1 };
  const stall = {
    generator: "g",
    source: "u",
    stalled: "SIGKILL",
    at: { tree: "head", mode: "src-on", check: "publication" },
  };
  assert.ok(routeOnly(route) && !routeOnly(earlier) && !routeOnly({ ...route, parts: [4, 5] }));
  const root = results("p", (i) =>
    i === 0 ? { area: { differences: [route, earlier, stall] } } : {},
  );
  try {
    const r = report("p", root);
    assert.deepEqual(
      r.differences.map((d) => [d.source, d.routeOnly]),
      [
        ["s", true],
        ["t", false],
      ],
    );
    assert.equal(verdict(r).status, 1);
    const [s, t] = r.differences.map((d) => d.place);
    const row = (part, place) => ({
      part,
      place,
      mode: "rev-on",
      planEqual: true,
      asideEqual: true,
    });
    const agreed = { ...r, aside: [row("rings", s), row("rings", t)] };
    // (route text set aside agrees; a difference before the route is never set aside)
    assert.deepEqual(verdict(agreed).reasons, ["rings g t rev-on: part 1 of 4/4"]);
    const routed = { ...agreed, differences: r.differences.filter((d) => d.routeOnly) };
    assert.equal(verdict(routed).status, 0);
    const [generator, source] = JSON.parse(s);
    const otherKey = JSON.stringify([generator, source, "0".repeat(64)]);
    for (const other of [
      row("rings", otherKey),
      row("joins", s),
      { ...row("rings", s), mode: "src-on" },
    ])
      assert.equal(verdict({ ...routed, aside: [other] }).status, 1, JSON.stringify(other));
    const apart = {
      ...agreed,
      differences: r.differences.filter((d) => d.routeOnly),
      aside: [{ ...agreed.aside[0], asideEqual: false }],
    };
    assert.equal(verdict(apart).status, 1);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
  const two = mkdtempSync(join(tmpdir(), "compiler-replay-results-"));
  try {
    const of = (text) => ({ files: [{ path: "main.tease", source: text }], globals: [] });
    const [a, b] = [of("a"), of("b")];
    const place = (source) => JSON.stringify(["g", "s", sourceKey(source)]);
    planJob(two, { n: 1, set: null, rings: [[place(b), place(a)]] });
    const line = { generator: "g", source: "s", ...b, ...route };
    const rows = [
      { generator: "g", source: "s", key: sourceKey(b), counts: { runs: 4, differences: 1 } },
      { generator: "g", source: "s", key: sourceKey(a), counts: { runs: 4 } },
    ];
    const header = {
      out: "rings.differences.jsonl",
      area: "rings",
      shard: "0/1",
      roots: ["b", "h"],
      plan: { digest: planIn(two), part: "rings", slot: "0/1" },
    };
    areaAttempt(two, jobId("a", 0), 0, {
      n: 1,
      differences: [line],
      work: framed("work", header, rows, {}, [line]),
    });
    const r = report("p", two);
    assert.equal(r.coverage.rings.state, "full");
    assert.deepEqual(
      r.differences.map((d) => d.place),
      [place(b)],
    );
  } finally {
    rmSync(two, { recursive: true, force: true });
  }
});

test("collect names each source whose route text differs behind an earlier answers part, from both trees' stored runs of its place whose hashes it compared, a refusal or a publication on one tree as apart; a run not read so, a store that does not read included, is unread by why (#4908)", async () => {
  const root = mkdtempSync(join(tmpdir(), "compiler-replay-results-"));
  const [b, h, other] = ["1", "2", "9"].map((digit) => digit.repeat(16));
  const answers = {
    source: "s0.0",
    check: "publication",
    base: b,
    head: h,
    part: 1,
    parts: [4, 4],
  };
  const plain = mkdtempSync(join(tmpdir(), "compiler-replay-results-"));
  try {
    planJob(plain, { n: 1, set: null });
    areaAttempt(plain, jobId("a", 0), 0, { n: 1, differences: [{ ...answers, mode: "src-on" }] });
    const identity = { src: "s", oracles: "o" };
    const compared = { compiled: null, oracles: "o", identity };
    planJob(root, { n: 1, set: null, trees: { base: { stored: "s" }, head: compared } });
    areaAttempt(root, jobId("a", 0), 0, {
      n: 1,
      differences: [
        { ...answers, mode: "src-on" },
        { ...answers, mode: "src-off" },
        { ...answers, mode: "rev-on", base: other },
        // (the route first: apart without a store)
        { ...answers, mode: "rev-off", part: 3 },
        // (a refusal stands for the whole publication; files that parse on one tree only)
        {
          ...answers,
          source: "s0.1",
          mode: "src-on",
          refused: { base: "TypeAnalysisRefused: x", head: null },
        },
        { ...answers, source: "s0.1", mode: "src-off" },
      ],
      header: {
        baseline: "b",
        store: "/job/out/head-store",
        roots: ["h"],
        configuration: { trees: [{ stored: identity }, compared] },
      },
      closing: { stored: `/job/out/head-store/${"4".repeat(40)}/rings/0of1.runs.jsonl` },
    });
    const key = sourceKey({ files: [], globals: [] });
    // (each run as a store keeps it: its value, the units it charged and its allowance)
    const kept = (value) => ({
      value: { unanswered: 0, ...value },
      work: 1,
      allowance: 30_000_000,
    });
    const stored = (hash, routes, unparsed = false) => [
      JSON.stringify({
        generator: "g",
        source: "s0.0",
        key,
        runs: Object.fromEntries(
          ["src-on", "src-off", "rev-on"].map((m, i) => [
            `${m} publication`,
            kept({
              hash: hash.padEnd(64, "0"),
              parts: ["a", "b", "c", routes[i]],
              unparsed: false,
            }),
          ]),
        ),
      }),
      // (another place with the same files, after it)
      JSON.stringify({ generator: "z", source: "s0.0", key, runs: {} }),
      JSON.stringify({
        generator: "g",
        source: "s0.1",
        key,
        runs: {
          "src-off publication": kept({
            hash: hash.padEnd(64, "0"),
            parts: unparsed ? null : ["r"],
            unparsed,
          }),
        },
      }),
    ];
    const out = join(root, "p-areas", jobId("a", 0), "out");
    // (the head's shard as the runner stores it, read through the store's admission)
    mkdirSync(join(out, "head-store"), { recursive: true });
    await headStore(
      join(out, "head-store"),
      "4".repeat(40),
      "rings",
      stored(h, ["x", "r", "r"]).map((line) => JSON.parse(line)),
    );
    const base = (baseline, of) => {
      assert.deepEqual([baseline, of], ["b", identity]);
      return { lines: stored(b, ["r", "r", "r"], true) };
    };
    const r = report("p", root, [], base);
    assert.deepEqual(
      r.differences.map((d) => [d.source, d.mode, d.route]),
      [
        ["s0.0", "src-on", "apart"],
        ["s0.0", "src-off", "alike"],
        ["s0.0", "rev-on", { unread: "a stored run's hash is not the one compared" }],
        ["s0.0", "rev-off", "apart"],
        ["s0.1", "src-on", "apart"],
        ["s0.1", "src-off", "apart"],
      ],
    );
    assert.deepEqual(r.routes, {
      rings: {
        runs: 6,
        apart: 4,
        alike: 1,
        unread: { "a stored run's hash is not the one compared": 1 },
        sources: [
          { place: r.differences[0].place, modes: ["src-on", "rev-off"] },
          { place: r.differences[4].place, modes: ["src-on", "src-off"] },
        ],
      },
    });
    // (a base not read, or a replay that stores neither tree: only the route first stays apart)
    const unread = report("p", root, [], () => ({ why: "w" }));
    assert.deepEqual(unread.routes.rings.unread, { w: 4 });
    // (a head store whose MANIFEST no tool writes: no reader reads its shard, collect neither, #5829)
    const manifest = join(out, "head-store", "4".repeat(40), "MANIFEST");
    const listed = readFileSync(manifest, "utf8").split("\n");
    writeFileSync(manifest, [...listed.slice(0, 5), "capped 0256", ...listed.slice(5)].join("\n"));
    const unadmitted = report("p", root, [], base).routes.rings.unread;
    assert.deepEqual(Object.values(unadmitted), [4]);
    assert.match(Object.keys(unadmitted)[0], /MANIFEST is not one this tool writes/u);
    assert.deepEqual(report("p", plain).routes.rings.unread, {
      "the base's runs are not stored (a replay without --baseline)": 1,
    });
    // (an archive with no temporary folder to unpack it into: why, not a throw)
    const store = join(root, "baselines");
    mkdirSync(store);
    writeFileSync(join(store, "s.k.tar.zst"), "");
    const tmp = process.env.TMPDIR;
    process.env.TMPDIR = join(root, "none");
    try {
      assert.match(storedBase(join(store, "s", "rings"), identity).why, /s\.k\.tar\.zst: ENOENT/u);
    } finally {
      if (tmp === undefined) delete process.env.TMPDIR;
      else process.env.TMPDIR = tmp;
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(plain, { recursive: true, force: true });
  }
});

test("collect: a set mode differing in its diagnostics alone stands until a row of its place and mode agrees", () => {
  assert.equal(setDifference(mode(0)), null);
  assert.equal(setDifference(mode(1, { ...same, diagnostics: "e" })), "diagnostics only");
  assert.equal(
    setDifference(mode(1, { ...same, diagnostics: "e", trace: "u" })),
    "diagnostics and work",
  );
  assert.equal(setDifference(mode(1, { ...same, plan: "x" })), "plan");
  assert.equal(setDifference(mode(1, { ...same, trace: "u" })), "work");
  const records = [
    {
      set: "corpus",
      name: "n",
      key: "0".repeat(64),
      runs: 2,
      differing: 1,
      modes: [mode(0), mode(1, apart("diagnostics"))],
    },
  ];
  const root = results("p", (i) => (i === 0 ? { set: { records } } : {}));
  try {
    const r = report("p", root);
    const place = JSON.stringify(["n", "0".repeat(64)]);
    assert.deepEqual(r.set.differences, [
      { name: "n", place, mode: "reversed", what: "diagnostics only", fields: ["diagnostics"] },
    ]);
    assert.equal(verdict(r).status, 1);
    const row = (at, mode) => ({ part: "set", place: at, mode, planEqual: true, asideEqual: true });
    // (the set's mode "reversed" is the reversed shared one)
    assert.equal(verdict({ ...r, aside: [row(place, "rev-on")] }).status, 0);
    const otherKey = JSON.stringify(["n", "1".repeat(64)]);
    assert.equal(verdict({ ...r, aside: [row(otherKey, "rev-on")] }).status, 1);
    // (a mode named by `HELD_MODES`' name, #2342: "forward, unshared" is src-off, which a position in either table
    // (2 in HELD_MODES', 1 in the oracle's MODES') would not give as rev-on's or src-on's agreement)
    const named = {
      ...r,
      set: { ...r.set, differences: [{ ...r.set.differences[0], mode: "forward, unshared" }] },
    };
    const agreed = (label) => ({ ...named, aside: [row(place, label)] });
    assert.equal(verdict(agreed("src-off")).status, 0);
    for (const label of ["rev-on", "src-on", "rev-off"])
      assert.equal(verdict(agreed(label)).status, 1, label);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("collect classes each part's differing sources by the facts beside its standing attempts, a source without them counted apart, and its verdict and counts are those it gives without them (#2729)", () => {
  const route = {
    mode: "rev-on",
    check: "publication",
    base: "a".repeat(16),
    head: "b".repeat(16),
    part: 1,
    parts: [2, 2],
  };
  const differing = (source) => ({
    ...route,
    source,
    files: [{ path: "main.tease", source }],
    globals: ["hostValue"],
  });
  const records = [
    {
      set: "corpus",
      name: "n",
      key: "0".repeat(64),
      runs: 2,
      differing: 1,
      modes: [mode(0), mode(1, apart("plan"))],
    },
  ];
  const root = results("p", (i) =>
    i === 0
      ? {
          area: {
            differences: [
              differing("s0.0"),
              { ...differing("s0.0"), mode: "src-on" },
              differing("s0.1"),
            ],
          },
          set: { records },
        }
      : {},
  );
  try {
    const without = report("p", root);
    const declined = {
      declined: {
        what: "this assignment",
        site: { path: "main.tease", file: 0, start: 0, end: 1 },
        limit: false,
      },
    };
    const plan = { plan: true, codes: [] };
    const fact = {
      part: "rings",
      place: without.differences[0].place,
      records: 2,
      head: { from: "head run", route: plan, today: plan, plansEqual: true },
      base: { from: "base recompile", route: declined },
      store: {
        run: { mode: "rev-on", check: "publication" },
        stored: "a".repeat(16),
        result: "agrees",
      },
    };
    writeFileSync(
      join(root, "p-areas", jobId("a", 0), "out", "facts.jsonl"),
      // (a line cut short, and a line of the other source's place that is no fact: both unread)
      `${JSON.stringify(fact)}\n{"part": "rings", "pla\n${JSON.stringify({ part: "rings", place: without.differences[2].place })}\n`,
    );
    // (a facts.jsonl that cannot be read: unread, never a verdict)
    mkdirSync(join(root, "p-areas", jobId("a", 1), "out", "facts.jsonl"));
    const r = report("p", root);
    assert.deepEqual(r.facts, {
      rings: {
        sources: 2,
        without: 1,
        classes: { "base declined: this assignment | head plan": 1 },
        store: { agrees: 1 },
        unread: 3,
      },
      set: { sources: 1, without: 1, classes: {}, store: {}, unread: 0 },
    });
    assert.deepEqual(r.classed, {
      rings: { [without.differences[0].place]: "base declined: this assignment | head plan" },
    });
    assert.deepEqual(
      [verdict(r), r.areas, r.set, r.differences],
      [verdict(without), without.areas, without.set, without.differences],
    );
    const printed = spawnSync(process.execPath, [tool, "collect", "p", "--results", root], {
      encoding: "utf8",
    });
    assert.equal(printed.status, verdict(r).status);
    assert.deepEqual(
      printed.stdout.split("\n").filter((line) => line.startsWith("facts ")),
      [
        "facts rings: 2 differing sources, 1 without facts; stored base agrees 1; 3 lines unread",
        "facts rings 1: base declined: this assignment | head plan",
        "facts set: 1 differing sources, 1 without facts",
      ],
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("collect counts each differing source the base's route refuses and the head's answers, and those its facts cannot tell; a line of the facts step before #5759, which holds today's outcome, is read by its route alone", () => {
  const route = {
    mode: "rev-on",
    check: "publication",
    base: "a".repeat(16),
    head: "b".repeat(16),
    part: 1,
    parts: [2, 2],
  };
  // [source, base's route, head's route, "newly" where it is newly answered, null where it is not, or "unclassed" where
  // the facts cannot tell (a base of "skipped" writes a skipped line, of "none" no line)]
  const declined = { declined: { what: "this dict literal", site: {}, limit: false } };
  const plan = { plan: true, diagnostics: ["TSV041 warning main.tease:2"] };
  const error = { plan: false, diagnostics: ["TSV041 error main.tease:2"] };
  const rows = [
    ["plans", declined, plan, "newly"],
    ["errs", declined, error, "newly"],
    ["base failed", { failed: "time limit of 1 s" }, plan, "unclassed"],
    ["base not made", { failed: "sx-tree c: exit 1: no room: x" }, plan, "unclassed"],
    ["head threw", declined, { threw: "TypeError: boom" }, "unclassed"],
    ["skipped", "skipped", plan, "unclassed"],
    ["no fact", "none", plan, "unclassed"],
    ["base answers", plan, plan, null],
    ["head refuses", declined, declined, null],
  ];
  const root = results("p", (i) =>
    i === 0
      ? {
          area: {
            differences: rows.map(([source]) => ({
              ...route,
              source,
              files: [{ path: "main.tease", source }],
              globals: ["hostValue"],
            })),
          },
        }
      : {},
  );
  try {
    const placeOf = (source) =>
      JSON.stringify([
        "g",
        source,
        sourceKey({ files: [{ path: "main.tease", source }], globals: ["hostValue"] }),
      ]);
    // (the newly answered source that plans as an earlier step wrote it: today's other outcome changes nothing)
    const before = { today: { threw: "TypeError: boom" }, plansEqual: null, checks: null };
    writeFileSync(
      join(root, "p-areas", jobId("a", 0), "out", "facts.jsonl"),
      rows
        .filter(([, base]) => base !== "none")
        .map(([source, base, head]) =>
          JSON.stringify(
            base === "skipped"
              ? { part: "rings", place: placeOf(source), records: 1, skipped: "time" }
              : {
                  part: "rings",
                  place: placeOf(source),
                  records: 1,
                  head: { from: "head run", route: head, ...(source === "plans" ? before : {}) },
                  base: { from: "base recompile", route: base },
                  store:
                    source === "base not made"
                      ? { run: null, stored: "", result: "failed", error: base.failed }
                      : null,
                },
          ),
        )
        .map((line) => `${line}\n`)
        .join(""),
    );
    // (into a folder that does not exist: made before the results are read)
    const json = join(root, "new", "report.json");
    const printed = spawnSync(
      process.execPath,
      [tool, "collect", "p", "--results", root, "--json", json],
      { encoding: "utf8" },
    );
    const r = JSON.parse(readFileSync(json, "utf8"));
    assert.deepEqual(r.newly, {
      rings: {
        sources: 2,
        places: rows.filter(([, , , of]) => of === "newly").map(([source]) => placeOf(source)),
        unclassed: 5,
      },
    });
    assert.deepEqual(r.facts.rings.classes["base declined: this dict literal | head plan"], 1);
    assert.deepEqual(r.facts.rings.store, { "not made": 1 });
    assert.equal(r.facts.rings.classes["base failed (time limit of 1 s) | head plan"], 1);
    assert.equal(r.facts.rings.classes["base tree not made (exit 1: no room: x) | head plan"], 1);
    assert.deepEqual(
      printed.stdout
        .split("\n")
        .filter((line) => line.startsWith("newly ") && !line.startsWith("newly at a limit:")),
      [
        "newly rings: 2 sources the base's route refuses and the head's answers; 5 differing sources unclassed (no fact, skipped, a tree not made, or a route failed)",
      ],
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("collect: a stall verdict stalls.mjs refuses, an uncompared stall and a plan apart are never equal", () => {
  const root = results("p", () => ({}));
  try {
    // (shard 0's record of the plan's slot, read whole, recording a store and no baseline, which stalls.mjs refuses)
    const planned = { digest: planIn(root), part: "rings", slot: "0/16" };
    const rows = [0, 1].map((k) => ({ generator: "g", source: `s0.${k}` }));
    const unjudged = framed(
      "work",
      {
        out: "rings.differences.jsonl",
        area: "rings",
        shard: "0/16",
        store: "store",
        plan: planned,
      },
      rows,
      {},
      [],
    );
    areaAttempt(root, jobId("a", 0), 0, { work: unjudged });
    // (a record stalls.mjs refuses: no verdict, never zero stalls)
    const r = report("p", root);
    assert.notEqual(r.stalls.unread, null);
    assert.equal(verdict(r).status, 1);
    assert.match(verdict(r).reasons.join("\n"), /stalls: not judged/u);
    const judged = {
      ...r,
      stalls: { stalled: 2, candidate: 0, unknown: 0, unavailable: 2, unread: null },
    };
    assert.deepEqual(verdict(judged).reasons, ["stalls: 0 candidate, 0 unknown, 2 uncompared"]);
    const plan = {
      ...r,
      stalls: { ...judged.stalls, stalled: 0, unavailable: 0 },
      aside: [{ part: "rings", place: "p", mode: "rev-on", planEqual: false, asideEqual: true }],
    };
    assert.deepEqual(verdict(plan).reasons, ["aside rings p rev-on: plan ≠, text = aside"]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("collect reads the aside records of its campaign's plan and trees, a stored base by the identity its records name, a job that did not run out adding none; any other, or one that does not read whole, is refused (#3304)", () => {
  const root = mkdtempSync(join(tmpdir(), "compiler-replay-results-"));
  try {
    const identity = { src: "s", oracles: "o" };
    const compared = { compiled: null, oracles: "o", identity };
    planJob(root, { n: 1, set: null, trees: { base: { stored: "s" }, head: compared } });
    const configuration = { trees: [{ stored: identity }, compared] };
    areaAttempt(root, jobId("a", 0), 0, {
      n: 1,
      header: { baseline: "b", roots: ["h"], configuration },
    });
    const row = {
      part: "rings",
      place: "p",
      mode: "rev-on",
      planEqual: true,
      textEqual: false,
      asideEqual: true,
      checks: [1, 1],
    };
    const file = (id) => join(root, "p-aside", id, "out", "aside.jsonl");
    const aside = (id, header = {}) =>
      write(
        file(id),
        framed(
          "aside",
          { plan: { digest: planIn(root) }, trees: [compared, compared], ...header },
          [row],
          {},
        ),
      );
    mkdirSync(join(root, "p-aside", jobId("f", 1)), { recursive: true });
    aside(jobId("f", 2));
    assert.deepEqual(report("p", root).aside, [row]);
    const other = { ...compared, identity: { ...identity, oracles: "x" } };
    for (const [header, why] of [
      [
        { plan: { digest: "0".repeat(64) } },
        /p-aside f\w+: a record of another plan than p-plan's/u,
      ],
      [{ trees: [other, compared] }, /p-aside f\w+: the base tree is not the plan's rings's/u],
      [{ trees: [compared, other] }, /p-aside f\w+: the head tree is not the plan's rings's/u],
    ]) {
      aside(jobId("f", 3), header);
      assert.throws(() => report("p", root), why);
    }
    aside(jobId("f", 3));
    writeFileSync(file(jobId("f", 3)), "{}\n", { flag: "a" });
    assert.throws(() => report("p", root), /p-aside f\w+: .*aside\.jsonl ends without/u);
    rmSync(file(jobId("f", 3)));
    mkdirSync(file(jobId("f", 3)));
    assert.throws(() => report("p", root), /p-aside f\w+: .*aside\.jsonl: no file/u);
    const out = join(root, "p-aside", jobId("f", 3), "out");
    rmSync(out, { recursive: true });
    writeFileSync(out, "");
    assert.throws(() => report("p", root), /p-aside f\w+: ENOTDIR/u);
    const done = (id, fields) =>
      write(join(root, "p-aside", id, "meta.json"), [ran("p-aside", fields)]);
    done(jobId("f", 1));
    assert.throws(() => report("p", root), /p-aside f0+1: ENOENT/u);
    done(jobId("f", 1), { exit: 1, outcome: "exit 1" });
    mkdirSync(join(root, "p-aside", jobId("f", 0), "out"), { recursive: true });
    done(jobId("f", 0));
    assert.throws(() => report("p", root), /p-aside f0+: ENOENT/u);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("collect: a shard whose standing attempt's records do not read whole is refused, never equal (#3304)", () => {
  const root = mkdtempSync(join(tmpdir(), "compiler-replay-results-"));
  try {
    planJob(root, { n: 1 });
    areaAttempt(root, jobId("a", 0), 0, { n: 1 });
    write(join(root, "p-set", jobId("b", 0), "meta.json"), [ran("set-0of16")]);
    write(join(root, "p-set", jobId("b", 0), "out", "plans.log"), [{ set: "corpus", sources: 1 }]);
    const out = (campaign, tag) => join(root, campaign, jobId(tag, 0), "out");
    write(join(out("p-areas", "a"), "rings.differences.jsonl"), [{ mode: "src-on" }]);
    const r = report("p", root);
    assert.equal(verdict(r).status, 3);
    const refused = (part) =>
      r.coverage[part].slots.refused.map(({ slot, id, why }) => [slot, id, why]);
    const sidecar = `sidecar: ${out("p-areas", "a")}/rings.differences.jsonl is not the --out file`;
    assert.deepEqual(
      refused("rings").map(([slot, id, why]) => [slot, id, why.slice(0, sidecar.length)]),
      [["0/1", jobId("a", 0), sidecar]],
    );
    assert.deepEqual(refused("set"), [
      ["0/16", jobId("b", 0), `missing: ${out("p-set", "b")}/plans.jsonl: no file`],
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("collect and rerun-stalls read a slot that stands at exit 3 without its work record as refused, exit 3 and exit 2, and refuse a plan that holds a pool, exit 2 (#3304)", () => {
  const root = mkdtempSync(join(tmpdir(), "compiler-replay-results-"));
  const stalls = () =>
    spawnSync(
      process.execPath,
      [tool, "rerun-stalls", "p", "b", "h", "--owner", "o", "--results", root],
      { encoding: "utf8" },
    );
  try {
    planJob(root, { n: 1, set: null });
    areaAttempt(root, jobId("a", 0), 0, { n: 1, record: { exit: 3, outcome: "exit 3" } });
    rmSync(join(root, "p-areas", jobId("a", 0), "out", "rings.work.jsonl"));
    const r = report("p", root);
    assert.equal(verdict(r).status, 3);
    assert.deepEqual(
      r.coverage.rings.slots.refused.map(({ slot }) => slot),
      ["0/1"],
    );
    const missing = stalls();
    assert.equal(missing.status, 2);
    assert.match(missing.stderr, /rings-0of1 stands without its work record/u);
    planJob(root, { rings: [], set: null, assignment: { by: "items" } });
    const pool = /p-plan plans rings as a pool: judge its batches with stalls\.mjs --plan/u;
    assert.throws(() => report("p", root), pool);
    assert.match(stalls().stderr, pool);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("coverageOf names each recorded place that ran without a comparison unresolved, by why, and keeps the part full (#3304)", () => {
  const key = "0".repeat(64);
  const side = (thrown) => ({ thrown });
  const rows = {
    rings: [
      ["compared", {}],
      ["stalled", { stalled: "base" }],
      ["uncharged", { uncharged: "base" }],
      ["exceptions", { counts: { exceptions: 1 } }],
      ["unparsed", { counts: { unparsed: 1 } }],
      ["uncompared", { counts: { uncompared: 2 } }],
    ].map(([source, row]) => ({ generator: "g", source, key, counts: { runs: 4 }, ...row })),
    set: [
      ["compared", { modes: [{ base: side(null), head: side(null) }] }],
      ["thrown", { modes: [{ base: side(null), head: side("TypeError") }] }],
    ].map(([name, row]) => ({ set: "corpus", name, key, ...row })),
  };
  const place = (part, row) =>
    JSON.stringify(part === "set" ? [row.name, key] : [row.generator, row.source, key]);
  const plan = {
    parts: Object.entries(rows).map(([part, of]) => ({
      part,
      places: of.map((row) => place(part, row)),
      assignment: { by: "index", shards: 1 },
      slots: [{ slot: "0/1", places: of.map((_, at) => at) }],
      scope: null,
    })),
  };
  for (const [part, of] of Object.entries(rows)) {
    const read = { header: { shard: "0/1", plan: { digest: "d", part, slot: "0/1" } }, rows: of };
    const value = coverageOf(plan, "d", part, [{ slot: "0/1", id: "a", read }]);
    assert.equal(value.state, "full");
    assert.deepEqual(
      value.unresolved,
      of.slice(1).map((row) => ({ place: place(part, row), why: row.source ?? row.name })),
    );
  }
});

test("coverageOf refuses a record shared out otherwise than its plan: split by costs under an index plan or by other costs under a costs plan, its own shard of another count, an items token or its sibling's, a set record's shard of another count, and a pool's batch with a split; and an area record of another stored base than its part's standing one (#3304)", () => {
  const costs = (text) => createHash("sha256").update(text).digest("hex");
  const apart = (slot) => [slot, "a record shared out otherwise than the plan"];
  const refused = (assignment, headers) => {
    const root = mkdtempSync(join(tmpdir(), "compiler-replay-results-"));
    try {
      planJob(root, { n: 2, set: null, assignment });
      for (const [i, header] of headers.entries())
        areaAttempt(root, jobId("a", i), i, { n: 2, header });
      const r = report("p", root);
      assert.equal(verdict(r).status, 3);
      return r.coverage.rings.slots.refused.map(({ slot, why }) => [slot, why]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  };
  const batch = `items ${"0".repeat(16)}`;
  for (const [assignment, headers, slots] of [
    [undefined, [{ split: costs("a") }, {}], ["0/2"]],
    [
      { by: "costs", costs: costs("a"), shards: 2 },
      [{ split: costs("b") }, { split: costs("b") }],
      ["0/2", "1/2"],
    ],
    [undefined, [{ shard: "0/3" }, {}], ["0/2"]],
    [undefined, [{ shard: batch }, {}], ["0/2"]],
    [undefined, [{ shard: "1/2" }, {}], ["0/2"]],
  ])
    assert.deepEqual(refused(assignment, headers), slots.map(apart));
  const stored = (slot, oracles) => ({
    slot,
    id: slot,
    read: {
      header: {
        shard: slot,
        plan: { digest: "d", part: "rings", slot },
        configuration: { trees: [{ stored: { src: "s", oracles } }, {}] },
      },
      rows: [],
    },
  });
  const twoSlots = {
    parts: [
      {
        part: "rings",
        places: [],
        assignment: { by: "index", shards: 2 },
        slots: ["0/2", "1/2"].map((slot) => ({ slot, places: [] })),
        scope: null,
      },
    ],
  };
  assert.deepEqual(
    coverageOf(twoSlots, "d", "rings", [stored("0/2", "o"), stored("1/2", "x")]).slots.refused,
    [{ slot: "1/2", id: "1/2", why: "a record of another stored base than its part's" }],
  );
  const set = mkdtempSync(join(tmpdir(), "compiler-replay-results-"));
  try {
    planJob(set, { n: 1, set: () => [], sets: 1 });
    setAttempt(set, jobId("b", 0), 0, { n: 1, header: { shard: "0/2" } });
    assert.deepEqual(
      report("p", set).coverage.set.slots.refused.map(({ slot, why }) => [slot, why]),
      [apart("0/1")],
    );
  } finally {
    rmSync(set, { recursive: true, force: true });
  }
  const pool = mkdtempSync(join(tmpdir(), "compiler-replay-results-"));
  try {
    planJob(pool, { n: 1, set: null, assignment: { by: "items" } });
    const plan = { digest: planIn(pool), part: "rings", slot: batch };
    areaAttempt(pool, jobId("a", 0), 0, {
      n: 1,
      header: { shard: batch, plan, split: costs("a") },
    });
    const judged = spawnSync(
      process.execPath,
      [
        join(ROOT, "tests/families/stalls.mjs"),
        join(pool, "p-areas", jobId("a", 0), "out", "rings.work.jsonl"),
        "--plan",
        join(pool, "p-plan", "f0000000000000", "out", "plan.json"),
      ],
      { encoding: "utf8" },
    );
    assert.equal(judged.status, 1, judged.stderr);
    assert.match(judged.stdout, /a record shared out otherwise than the plan/u);
  } finally {
    rmSync(pool, { recursive: true, force: true });
  }
});

/** A stand-in tree's oracle library: each source of `published.mjs` and `stopping.mjs` in one form `run.mjs` writes. */
const formsLibrary = (head) => `import { createHash } from "node:crypto";
export const MODES = [false, true].flatMap((reversed) =>
  [false, true].map((unshared) => ({ reversed, unshared })),
);
const hashed = (text) => createHash("sha256").update(text).digest("hex");
export function publicationHashes(files) {
  const source = files[0].source;
  if (source === "throws" || source === (${head} ? "throws on head" : "throws on base"))
    throw new TypeError("a stand-in exception");
  const answered = ${head} && source !== "left" ? '[1,"z"]' : '[1,"x"]';
  const unanswered = { left: ${head ? 1 : 2}, "left apart": 2 }[source] ?? 0;
  return { parts: ['"A"', '"R"', answered, '"T"'].map(hashed), unanswered };
}
export function stopSet(files) {
  if (${head} && files[0].source === "stops throw on head") throw new TypeError("a stand-in exception");
  return { stops: [[1, "r", "x", ${head ? 2 : 1}]], passes: 1, restarts: 0, outcome: "complete", exhausted: null,
    record: "same" };
}
`;

test("collect reads the rows and --out lines the real run.mjs writes for these sources, reframed under a plan of their places, and an --out line of no form refuses its slot, never equal (#2447, #3304)", () => {
  const directory = mkdtempSync(join(tmpdir(), "compiler-replay-forms-"));
  const root = mkdtempSync(join(tmpdir(), "compiler-replay-results-"));
  try {
    // (the area in one shard, the real run's: its work record ends with its differences)
    areaAttempt(root, jobId("a", 0), 0, { n: 1 });
    const trees = [false, true].map((head) => {
      const tree = join(directory, head ? "head" : "base");
      write(join(tree, "package.json"), [{ type: "module" }]);
      writeLibrary(tree, formsLibrary(head));
      return tree;
    });
    const area = join(directory, "rings");
    mkdirSync(area);
    // (a publication difference; an exception on both trees, on the base alone and on the head alone, and a stops
    // run's on the head alone; a run left unanswered whose answered parts agree, one whose answered parts differ; and a
    // stops run's difference, which has no parts)
    writeFileSync(
      join(area, "published.mjs"),
      `export const cases = ${JSON.stringify(
        ["throws", "left apart", "throws on head", "differs", "throws on base", "left"].map((s) => [
          s,
          s,
        ]),
      )};\n`,
    );
    writeFileSync(
      join(area, "stopping.mjs"),
      'export const cases = [["stops throw on head", "stops throw on head"], ["stops", "stops"]];\n' +
        'export const checks = ["stops"];\n',
    );
    // (shard 0 as the area job writes it: the runner's differences and its summary line)
    const out = join(root, "p-areas", jobId("a", 0), "out");
    const run = spawnSync(
      process.execPath,
      [join(ROOT, "tests/families/run.mjs"), area, ...trees, "--allowances", "natural"].concat([
        "--out",
        join(out, "rings.differences.jsonl"),
        "--work",
        join(out, "rings.work.jsonl"),
      ]),
      { encoding: "utf8" },
    );
    assert.equal(run.status, 1, run.stderr);
    writeFileSync(join(out, "rings.log"), run.stdout);
    const lines = (file) =>
      readFileSync(file, "utf8")
        .trimEnd()
        .split("\n")
        .map((line) => JSON.parse(line));
    const differences = join(out, "rings.differences.jsonl");
    // (the plan of this one shard, its places the run's, and the run's record named by it)
    const ranRecord = lines(join(out, "rings.work.jsonl"));
    const rows = ranRecord.slice(1, -2);
    const digest = planJob(root, {
      set: null,
      rings: [rows.map(({ generator, source, key }) => JSON.stringify([generator, source, key]))],
    });
    const plan = { digest, part: "rings", slot: "0/1" };
    write(
      join(out, "rings.work.jsonl"),
      framed(
        "work",
        { ...ranRecord[0].work, plan },
        rows,
        ranRecord.at(-2).total,
        lines(differences),
      ),
    );
    const modes = ["src-on", "src-off", "rev-on", "rev-off"];
    const apart = (generator, source, text) =>
      modes.map((mode) => `rings ${generator} ${source} ${mode}: ${text}`);
    const expected = [
      "rings: 16 exceptions",
      "rings: 4 unanswered",
      ...apart("published.mjs", "left apart", "part 2 of 4/4"),
      ...apart("published.mjs", "differs", "part 2 of 4/4"),
      ...apart(
        "stopping.mjs",
        "stops",
        "stops natural apart; stops added 0; removed 0; moved 1: r:x (base pass 1 ordinal 1, head pass 1 ordinal 2)",
      ),
    ];
    const r = report("p", root);
    assert.deepEqual(verdict(r), { status: 1, reasons: expected });
    // a line of no form the runner writes, in the differences file its work record ends with: its slot refused, named,
    // never equal (#3304)
    const odd = { generator: "g", source: "s", mode: "src-on", check: "publication", base: 1 };
    writeFileSync(differences, `${JSON.stringify(odd)}\n`, { flag: "a" });
    const record = lines(join(out, "rings.work.jsonl"));
    write(
      join(out, "rings.work.jsonl"),
      framed("work", record[0].work, record.slice(1, -2), record.at(-2).total, lines(differences)),
    );
    const refused = verdict(report("p", root));
    assert.equal(refused.status, 3);
    assert.equal(refused.reasons.length, 1);
    assert.match(
      refused.reasons[0],
      new RegExp(
        `^rings: refused: slot 0/1 \\(${jobId("a", 0)}\\) refused: sidecar: .*:33: line: of none of its \\d+ forms; 8 places missing$`,
        "u",
      ),
    );
  } finally {
    rmSync(directory, { recursive: true, force: true });
    rmSync(root, { recursive: true, force: true });
  }
});

test("collect's first line names a capped replay's cap, the shards it ran none of and how many runs the daily comparison owes it, a line for each of their rows after it (#7282); a full replay against a store's first block, each run whose base answered and that now meets the cost limit or fails for memory, which fails its verdict, or comes near its memory cap, advisory (#5829)", () => {
  // (a part capped in 4 shards whose plan holds only the first two: the last two apart; two rows left to the daily
  // comparison, in four modes, the stops one at each of three allowances)
  const capped = { maxSize: 256, capped: true };
  const daily = [
    { generator: "g.mjs", size: 256, check: "publication", sources: 2 },
    { generator: "g.mjs", size: 64, check: "stops", sources: 1 },
  ];
  const of = cappedOf({
    parts: [
      {
        part: "copies",
        scope: capped,
        comparison: { allowances: [null, 16, 256], daily },
        assignment: { by: "plan", shards: 4 },
        slots: [{ slot: "0/4" }, { slot: "1/4" }],
      },
      {
        part: "set",
        scope: null,
        assignment: { by: "index", shards: 2 },
        slots: [{ slot: "0/2" }],
      },
    ],
  });
  assert.equal(
    cappedText(of),
    "capped at 256: no size above 256 run, nor copies' shards 2-3 of 4 (its heap cases), nor 20 runs the daily comparison on main owes it",
  );
  assert.deepEqual(dailyLines(of), [
    "- copies g.mjs @256 publication: 2 sources, 8 runs",
    "- copies g.mjs @64 stops: 1 source, 12 runs",
  ]);
  assert.equal(
    cappedOf({ parts: [{ part: "set", scope: null, assignment: {}, slots: [] }] }),
    null,
  );
  // (a full replay against a store: each run the store answered (`answeredBefore`) whose head meets a limit)
  const identity = { src: "s", oracles: "o" };
  const compared = { compiled: null, oracles: "o", identity };
  const run = (mode, fields = {}) => ({ mode, check: "publication", ...fields });
  const heapEnd = "exit 134: FATAL ERROR: Reached heap limit Allocation failed";
  const ids = (...modes) => ({ answeredBefore: modes.map((mode) => `${mode} publication`) });
  const shard = () => ({
    area: {
      sources: ["w@1024", "m", "c", "e", "s", "u", "x", "n"],
      // (the near one's `--out` line and its row, as `run.mjs` writes both)
      differences: [
        { source: "n", nearCap: [run("src-on", { tree: "head", peak: 1_900 })], heapLimit: 2048 },
      ],
      header: {
        baseline: "b",
        roots: ["h"],
        configuration: { trees: [{ stored: identity }, compared] },
      },
      rowFields: {
        "w@1024": {
          ...ids("src-on", "src-off"),
          runs: [
            run("src-on", { work: [41_000_000, 93_000_000], peak: [null, 720] }),
            run("src-off", { work: [40_000_000, 90_000_000], peak: [null, 700] }),
          ],
        },
        // (left unanswered for memory on the head alone, the base answered: its own run's figures)
        m: {
          ...ids("src-on", "src-off"),
          runs: [run("src-on", { work: [9, 9] }), run("src-off", { work: [5, 7] })],
          unanswered: [run("src-off", { by: { base: null, head: { reason: "memory", node: 3 } } })],
        },
        c: {
          ...ids("rev-on"),
          stalled: { head: heapEnd },
          at: { tree: "head", mode: "rev-on", check: "publication" },
        },
        // (a process that ended for another reason; a run the store holds no answer of: a base that stalled too, one
        // left unanswered too, a source new since: no limit)
        e: {
          ...ids("rev-on"),
          stalled: { head: "exit 3" },
          at: { tree: "head", mode: "rev-on", check: "publication" },
        },
        s: {
          stalled: { base: heapEnd, head: heapEnd },
          at: { tree: "head", mode: "rev-on", check: "publication" },
        },
        u: {
          unanswered: [
            run("src-on", {
              by: { base: { reason: "memory", node: 1 }, head: { reason: "memory", node: 3 } },
            }),
          ],
        },
        x: {
          unanswered: [run("src-on", { by: { base: null, head: { reason: "memory", node: 3 } } })],
        },
        n: { ...ids("src-on"), nearCap: [run("src-on", { tree: "head", peak: 1_900 })] },
      },
    },
  });
  const trees = { base: { stored: "s" }, head: compared };
  const root = results("p", shard, { n: 1, sets: 1, trees });
  // (the same rows, capped or bounded at 256: a part not of full scope names none)
  const cappedRoot = results("p", shard, { n: 1, sets: 1, trees, scope: capped });
  const boundedRoot = results("p", shard, { n: 1, sets: 1, trees, scope: { maxSize: 256 } });
  try {
    // (its row's place, as the stand-in records key it: in a run's records, its difference's too)
    const place = JSON.stringify([
      "g",
      "w@1024",
      createHash("sha256")
        .update(JSON.stringify(["g", "w@1024"]))
        .digest("hex"),
    ]);
    const fact = {
      part: "rings",
      place,
      records: 1,
      head: {
        from: "head run",
        route: { plan: false, diagnostics: ["TSC012 error main.tease:1"] },
      },
      base: { from: "base recompile", route: { plan: true, diagnostics: [] } },
      store: null,
    };
    for (const folder of [root, cappedRoot, boundedRoot])
      writeFileSync(
        join(folder, "p-areas", jobId("a", 0), "out", "facts.jsonl"),
        `${JSON.stringify(fact)}\n`,
      );
    const printed = spawnSync(
      process.execPath,
      [tool, "collect", "p", "--results", root, "--full-sizes"],
      { encoding: "utf8" },
    );
    assert.equal(printed.status, 1, printed.stdout);
    const lines = printed.stdout.split("\n");
    assert.deepEqual(lines.slice(0, 6), [
      "newly at a limit: 5",
      "- rings g w@1024 src-on publication: meets the cost limit (TSC012); work 41000000 → 93000000 units, peak heap none → 720 MB",
      "- rings g w@1024 src-off publication: meets the cost limit (TSC012); work 40000000 → 90000000 units, peak heap none → 700 MB",
      "- rings g m src-off publication: fails for memory (left unanswered); work 5 → 7 units, peak heap none → none",
      "- rings g c rev-on publication: fails for memory (its process ended); work none → none units, peak heap none → none",
      "- rings g n src-on publication: near its memory cap (advisory: the store keeps no peak of its base); work none → none units, peak heap none → 1900 MB",
    ]);
    // (the advisory one fails no verdict)
    assert.deepEqual(
      lines
        .filter((line) => line.startsWith("newly at a limit: rings"))
        .map((line) => line.split(":")[1]),
      [
        " rings g w@1024 src-on publication",
        " rings g w@1024 src-off publication",
        " rings g m src-off publication",
        " rings g c rev-on publication",
      ],
    );
    const cappedRun = spawnSync(process.execPath, [tool, "collect", "p", "--results", cappedRoot], {
      encoding: "utf8",
    });
    assert.deepEqual(cappedRun.stdout.split("\n").slice(0, 2), [
      "capped at 256: no size above 256 run",
      "newly at a limit: none",
    ]);
    const bounded = spawnSync(process.execPath, [tool, "collect", "p", "--results", boundedRoot], {
      encoding: "utf8",
    });
    assert.equal(bounded.stdout.split("\n")[0], "newly at a limit: none");
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(cappedRoot, { recursive: true, force: true });
    rmSync(boundedRoot, { recursive: true, force: true });
  }
});
