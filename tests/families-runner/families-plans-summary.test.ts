import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { framedRecord, framedText } from "../helpers/families-runner/families-runner-stand-ins.js";

/** A plan or diagnostics digest as the runner writes one (sha256's first 32 hex digits), here of `label`. */
const digest = (label: string) => createHash("sha256").update(label).digest("hex").slice(0, 32);

const tool = resolve("tests/families/plans.mjs");

test("the plans summary names what differs in a demand row, gives it one class, and which tree's output the allowance stops (#2341)", (t) => {
  const folder = mkdtempSync(join(tmpdir(), "families-plans-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const compile = (plan: string, diagnostics: string, more: Record<string, unknown> = {}) => ({
    plan: digest(plan),
    diagnostics: digest(diagnostics),
    checks: 1,
    error: null,
    trace: "1/5/00",
    questions: "1/00",
    units: 5,
    allowance: 0,
    stopped: null,
    outside: null,
    thrown: null,
    analysed: false,
    ...more,
  });
  // (in "reversed" the trees' unstopped compiles differ, so that a row read against the other tree's names the other
  // tree; in "forward, unshared" they agree, so that a row can differ in its questions or work alone)
  const apart = { base: compile("A", "d"), head: compile("B", "e") };
  const alike = { base: compile("P", "d"), head: compile("P", "d") };
  const modes = [
    {
      mode: "reversed",
      ...apart,
      same: false,
      demands: [
        // (the base's output at the allowance is the head's unstopped plan, not its own: the base's stop alone)
        {
          demand: 64,
          base: compile("B", "d", { questions: "2/00", trace: "1/4/00", units: 4 }),
          head: compile("B", "e", { questions: "3/00", trace: "1/6/00", units: 6 }),
        },
        {
          demand: 16,
          base: compile("X", "d", { trace: "1/4/00", units: 4 }),
          head: compile("Y", "e", { trace: "1/3/00", units: 3 }),
        },
      ],
    },
    {
      mode: "forward, unshared",
      ...alike,
      same: true,
      demands: [
        {
          demand: 32,
          base: compile("P", "d", { questions: "2/00" }),
          head: compile("P", "d", { questions: "3/00" }),
        },
        {
          demand: 8,
          base: compile("P", "d", { trace: "1/4/00", units: 4 }),
          head: compile("P", "d", { trace: "1/3/00", units: 3 }),
        },
      ],
    },
  ];
  const file = join(folder, "records.jsonl");
  writeFileSync(
    file,
    framedText(
      "set",
      { set: "s" },
      [{ set: "s", name: "n", key: "a".repeat(64), runs: 6, differing: 5, modes }],
      {},
    ),
  );
  const ran = spawnSync(process.execPath, [tool, "summary", file], { encoding: "utf8" });
  assert.equal(ran.status, 0, ran.stderr);
  const [countsLine, ...lines] = ran.stdout.trim().split("\n");
  const counts = JSON.parse(countsLine!);
  assert.deepEqual(
    ["demand", "demandPublication", "demandQuestions", "demandWork"].map((key) => counts[key]),
    [4, 2, 1, 1],
  );
  assert.deepEqual(
    ["Base", "Head", "Both", "Neither"].map((who) => counts[`demandStops${who}`]),
    [1, 0, 1, 2],
  );
  const own = "(against its own unstopped compile, base:";
  const checks = "checks 1/1 → 1/1 (unstopped/at the allowance)";
  assert.deepEqual(lines.slice(1), [
    `s n mode "reversed": at demand allowance 64 apart (publication): diagnostics, questions, work; stops base ` +
      `${own} plan, questions, work, head: questions, work); ${checks}, units 4 → 6`,
    `s n mode "reversed": at demand allowance 16 apart (publication): plan, diagnostics, work; stops both ` +
      `${own} plan, work, head: plan, work); ${checks}, units 4 → 3`,
    `s n mode "forward, unshared": at demand allowance 32 apart (questions): questions; stops neither ` +
      `${own} questions, head: questions); ${checks}, units 5 → 5`,
    `s n mode "forward, unshared": at demand allowance 8 apart (work): work; stops neither ` +
      `${own} work, head: work); ${checks}, units 4 → 3`,
  ]);
});

const compile = (more: Record<string, unknown> = {}) => ({
  plan: digest("p"),
  diagnostics: digest("d"),
  checks: 0,
  error: null,
  trace: "1/5/811c9dc5c2b2ae3d",
  questions: "1/a0",
  units: 5,
  allowance: 0,
  stopped: null,
  outside: null,
  thrown: null,
  analysed: false,
  ...more,
});
const valid = () => ({
  set: "s",
  name: "n",
  key: "c".repeat(64),
  runs: 2,
  differing: 1,
  modes: [
    {
      mode: "reversed",
      base: compile(),
      head: compile(),
      same: true,
      demands: [{ demand: 16, base: compile(), head: compile({ trace: "1/4/a0", units: 4 }) }],
    },
  ],
});
const stopList = (stops: [string, number][]) =>
  stops.map(([phase, allowance]) => ({ allowance, phase }));
const apartStops = {
  count: 2,
  sameSet: false,
  differ: [],
  base: stopList([
    ["walk", 1],
    ["walk", 2],
  ]),
  head: stopList([
    ["walk", 2],
    ["walk", 3],
  ]),
};
const withStops = (r: ReturnType<typeof valid>, stops: Record<string, unknown>) => ({
  ...r,
  modes: [{ ...r.modes[0], stops }],
});
// (each row one fault, which only its own clause refuses; a row whose fault is null passes: the valid records first,
// one with apart stops)
const rows: (readonly [string, (r: ReturnType<typeof valid>) => object | string, RegExp | null])[] =
  [
    ["a valid record", (r) => r, null],
    ["a valid record with apart stops", (r) => withStops(r, apartStops), null],
    ["not JSON", () => "{not json", /no JSON/],
    ["a key that is no hash", (r) => ({ ...r, key: "k" }), /row\.key: no sha256/],
    ["an unknown field", (r) => ({ ...r, extra: 1 }), /row\.extra: no field of its form/],
    ["runs as text", (r) => ({ ...r, runs: "2" }), /row\.runs: no n/],
    ["no modes", (r) => ({ ...r, modes: [] }), /row\.modes: a list of 0/],
    ["a mode twice", (r) => ({ ...r, modes: [r.modes[0], r.modes[0]] }), /a mode twice/],
    [
      "a mode index past 3",
      (r) => ({ ...r, modes: [{ ...r.modes[0], mode: 4 }] }),
      /row\.modes\[0\]\.mode: no t\+/,
    ],
    [
      "questions false",
      (r) => ({ ...r, modes: [{ ...r.modes[0], base: compile({ questions: false }) }] }),
      /base\.questions: no questions n\/hash/,
    ],
    [
      "trace null",
      (r) => ({ ...r, modes: [{ ...r.modes[0], head: compile({ trace: null }) }] }),
      /head\.trace: no trace n\/units\/hash/,
    ],
    [
      "a part missing",
      (r) => ({ ...r, modes: [{ ...r.modes[0], head: { ...compile(), questions: undefined } }] }),
      /head\.questions: missing/,
    ],
    [
      "a plan neither a digest nor null",
      (r) => ({ ...r, modes: [{ ...r.modes[0], base: compile({ plan: 1 }) }] }),
      /base\.plan: of none of its 2 forms/,
    ],
    // (each value format the runner writes, one malformed value a row)
    ...(
      [
        ["a plan of no digest", { plan: "not-a-hash" }, /head\.plan: of none/],
        ["diagnostics of 33 digits", { diagnostics: "b".repeat(33) }, /head\.diagnostics: of none/],
        ["a digest in capitals", { plan: "A".repeat(32) }, /head\.plan: of none/],
        ["an error that is no text", { error: 1 }, /head\.error: of none/],
        ["a trace hash of one word", { trace: "1/5/a" }, /head\.trace: no trace/],
        ["a trace hash of 17 digits", { trace: `1/5/${"a".repeat(17)}` }, /head\.trace: no trace/],
        ["a trace word with a leading zero", { trace: "1/5/00a" }, /head\.trace: no trace/],
        ["a trace count with a leading zero", { trace: "01/5/a0" }, /head\.trace: no trace/],
        ["a questions hash of one word", { questions: "1/a" }, /head\.questions: no questions/],
        [
          "a questions hash of 17 digits",
          { questions: `1/${"a".repeat(17)}` },
          /head\.questions: no questions/,
        ],
        ["units apart from the trace's", { units: 6 }, /units not its trace's/],
      ] as const
    ).map(
      ([label, part, fault]) =>
        [
          label,
          (r: ReturnType<typeof valid>) => ({
            ...r,
            modes: [
              { ...r.modes[0], demands: [{ demand: 16, base: compile(), head: compile(part) }] },
            ],
          }),
          fault,
        ] as const,
    ),
    [
      "checks below zero",
      (r) => ({ ...r, modes: [{ ...r.modes[0], base: compile({ checks: -1 }) }] }),
      /base\.checks: no n/,
    ],
    [
      "same against the parts",
      (r) => ({ ...r, modes: [{ ...r.modes[0], same: false }] }),
      /same that is not/,
    ],
    [
      "a demand side null",
      (r) => ({
        ...r,
        modes: [{ ...r.modes[0], demands: [{ demand: 16, base: null, head: compile() }] }],
      }),
      /demands\[0\]\.base: no object/,
    ],
    [
      "a demand kept though equal",
      (r) => ({
        ...r,
        modes: [{ ...r.modes[0], demands: [{ demand: 16, base: compile(), head: compile() }] }],
      }),
      /do not differ/,
    ],
    [
      "a demand as text",
      (r) => ({
        ...r,
        modes: [{ ...r.modes[0], demands: [{ ...r.modes[0]!.demands[0]!, demand: "16" }] }],
      }),
      /demands\[0\]\.demand: of none of its 2 forms/,
    ],
    [
      "a stall with runs",
      (r) => ({ ...r, stalled: "units", run: null }),
      /row: of none of its 3 forms/,
    ],
    [
      "a stall's run of no tree",
      () => ({
        set: "s",
        name: "n",
        key: "a".repeat(64),
        stalled: "units",
        run: { tree: "both", mode: "forward", at: "natural" },
      }),
      /row\.run\.tree: of none of its 2 forms/,
    ],
    ...(
      [
        // (the runs a stall names, as every runner on main words them: null fault, the record passes)
        [{ at: "natural" }, null],
        [{ at: "demand 16" }, null],
        [{ at: "allowance 1027" }, null],
        [{ at: "analysis" }, null],
        [{ at: "stop search", analysis: 0 }, null],
        [{ at: "stop search, between", analysis: 3 }, null],
        [{ at: "somewhere" }, /row\.run: a run the runner does not name/],
        [{ at: "demand 016" }, /row\.run: a run the runner does not name/],
        [{ at: "natural", analysis: 1 }, /row\.run: a run the runner does not name/],
        [{ at: "stop search" }, /row\.run: a run the runner does not name/],
      ] as const
    ).map(
      ([run, fault]) =>
        [
          `a stall at ${JSON.stringify(run)}`,
          () => ({
            set: "s",
            name: "n",
            key: "a".repeat(64),
            stalled: "units",
            run: { tree: "head", mode: "forward", ...run },
            work: 9,
            allowance: 2,
          }),
          fault,
        ] as const,
    ),
    [
      "a safety net reached",
      () => ({
        set: "s",
        name: "n",
        key: "a".repeat(64),
        uncharged: "safety net 1800 s",
        run: null,
      }),
      null,
    ],
    [
      "a safety net worded otherwise",
      () => ({ set: "s", name: "n", key: "a".repeat(64), uncharged: "timeout", run: null }),
      /row\.uncharged: no safety net reached/,
    ],
    // (#2340: the stops a held mode records, and the lists of both trees where its sets differ)
    [
      "stops unavailable without a reason",
      (r) => withStops(r, { unavailable: 1 }),
      /stops\.unavailable: no t/,
    ],
    [
      "stops with an unknown field",
      (r) => withStops(r, { ...apartStops, extra: 1 }),
      /stops\.extra: no field of its form/,
    ],
    [
      "one tree's list alone",
      (r) => withStops(r, { ...apartStops, head: undefined }),
      /stops\.head: missing/,
    ],
    [
      "lists where the sets are the same",
      (r) => withStops(r, { ...apartStops, sameSet: true }),
      /stops\.base: no field of its form/,
    ],
    [
      "a count not the base's",
      (r) => withStops(r, { ...apartStops, count: 9 }),
      /a count that is not the base's stops/,
    ],
    [
      "lists equal where the sets differ",
      (r) => withStops(r, { ...apartStops, head: apartStops.base }),
      /stop lists equal where the sets differ/,
    ],
    [
      "a stop with an extra field",
      (r) => withStops(r, { ...apartStops, head: [{ allowance: 1, phase: "walk", at: 0 }] }),
      /head\[0\]\.at: no field of its form/,
    ],
    [
      "an allowance as text",
      (r) => withStops(r, { ...apartStops, head: [{ allowance: "1", phase: "walk" }] }),
      /head\[0\]\.allowance: of none/,
    ],
    [
      "a phase that is no text",
      (r) => withStops(r, { ...apartStops, head: [{ allowance: 1, phase: 2 }] }),
      /head\[0\]\.phase: no t/,
    ],
    [
      "a stop list that is no list",
      (r) => withStops(r, { ...apartStops, head: {} }),
      /stops\.head: no list/,
    ],
    [
      // (R19, R21: a tree's allowances and their order are its own, so any it may give passes)
      "stops at any allowance, in any order",
      (r) =>
        withStops(r, {
          ...apartStops,
          head: [
            { allowance: 0, phase: "walk" },
            { allowance: -1, phase: "walk" },
            { allowance: 0.5, phase: "read" },
            { allowance: null, phase: "walk" },
            { allowance: 0, phase: "walk" },
          ],
        }),
      null,
    ],
  ];

test("the decoder refuses each malformed set row of the summary's table, naming its file and line, and the plans summary ends on one, exit 2, printing nothing (#2341)", (t) => {
  const folder = mkdtempSync(join(tmpdir(), "families-plans-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  for (const [at, [label, change, fault]] of rows.entries()) {
    const changed = change(valid());
    const file = join(folder, `row-${at}.jsonl`);
    // (a row that is no JSON as the second line of a record, after its header)
    writeFileSync(
      file,
      typeof changed === "string"
        ? `${framedText("set", { set: "s" }, [], {}).split("\n")[0]}\n${changed}\n`
        : framedText("set", { set: "s" }, [changed], {}),
    );
    // (each row through the decoder the summary reads by; one through the summary itself, which ends on it)
    if (fault === null) framedRecord(file, "set");
    else {
      assert.throws(() => framedRecord(file, "set"), new RegExp(`row-${at}\\.jsonl:2: `), label);
      assert.throws(() => framedRecord(file, "set"), fault, label);
    }
    if (label !== "trace null") continue;
    const ran = spawnSync(process.execPath, [tool, "summary", file], { encoding: "utf8" });
    assert.equal(ran.status, 2, `${label}: ${ran.stdout}`);
    assert.match(ran.stderr, new RegExp(`row-${at}\\.jsonl:2: `), label);
    assert.match(ran.stderr, fault!, label);
    assert.equal(ran.stdout, "", label);
  }
});

test("the plans summary says which tree added, removed or moved each stop, by its phase, or why that is unavailable (#2340)", (t) => {
  const folder = mkdtempSync(join(tmpdir(), "families-plans-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const side = {
    plan: digest("p"),
    diagnostics: digest("d"),
    checks: 0,
    error: null,
    trace: "1/1/a0",
    questions: "1/b0",
    units: 1,
    allowance: 0,
    stopped: null,
    outside: null,
    thrown: null,
    analysed: false,
  };
  /** A stop list as `heldStops` gives it: each phase's allowances ascending, the phases from the highest down. */
  const stopsOf = (phases: [string, number, number][]) =>
    phases.flatMap(([phase, low, high]) =>
      Array.from({ length: high - low + 1 }, (_, i) => ({ allowance: low + i, phase })),
    );
  // (phase names in neither alphabetical nor allowance order; a phase the base alone has, one the head alone has, one
  // shifted by 43, as #2064's analysis units moved, and phase blocks in another order alone; a malformed list is refused, in the summary's table of faults)
  const walk: [string, number, number] = ["walk", 5, 7];
  const publication: [string, number, number] = ["publication", 1121, 1125];
  const extraction: [string, number, number] = ["extraction", 300, 301];
  const entries: [string, { base: unknown[]; head: unknown[] }][] = [
    ["removed", { base: stopsOf([publication, walk]), head: stopsOf([publication]) }],
    ["added", { base: stopsOf([publication]), head: stopsOf([publication, extraction]) }],
    [
      "moved",
      { base: stopsOf([publication, walk]), head: stopsOf([["publication", 1164, 1168], walk]) },
    ],
    ["reordered", { base: stopsOf([publication, walk]), head: stopsOf([walk, publication]) }],
    // (R19, R21: a phase's allowances in another order are no move; any allowance a tree gives is printed as it is)
    ["within a phase", { base: stopsOf([walk]), head: stopsOf([walk]).reverse() }],
    [
      "edges",
      {
        base: [0, null, 0.5].map((allowance) => ({ allowance, phase: "walk" })),
        head: [0, -1].map((allowance) => ({ allowance, phase: "walk" })),
      },
    ],
  ];
  const modes = entries.map(([mode, lists]) => ({
    mode,
    base: side,
    head: side,
    same: true,
    stops: { count: lists.base.length, sameSet: false, differ: [], ...lists },
  }));
  const failing = {
    mode: "failing",
    base: side,
    head: side,
    same: true,
    stops: { unavailable: "the base's unstopped compile failed: Error: no" },
  };
  const file = join(folder, "records.jsonl");
  const record = {
    set: "held",
    name: "c",
    key: "a".repeat(64),
    runs: 6,
    differing: 5,
    modes: [...modes, failing],
  };
  writeFileSync(file, framedText("set", { set: "s" }, [record], {}));
  const ran = spawnSync(process.execPath, [tool, "summary", file, "--list", "100"], {
    encoding: "utf8",
  });
  assert.equal(ran.status, 0, ran.stderr);
  const [countsLine, ...lines] = ran.stdout.trim().split("\n");
  const counts = JSON.parse(countsLine!);
  assert.deepEqual(
    ["stopSet", "stopsAdded", "stopsRemoved", "stopsMoved", "stopsUnavailable"].map(
      (key) => counts[key],
    ),
    [6, 1, 1, 2, 3],
  );
  const apart = (mode: string, count: number) =>
    `held c mode "${mode}": STOP SET apart (main ${count} stops)`;
  assert.deepEqual(lines, [
    apart("removed", 8),
    'held c mode "removed": stop phase "walk" removed: base 5..7 (3), head none (0)',
    apart("added", 5),
    'held c mode "added": stop phase "extraction" added: base none (0), head 300..301 (2)',
    apart("moved", 8),
    'held c mode "moved": stop phase "publication" moved: base 1121..1125 (5), head 1164..1168 (5)',
    apart("reordered", 8),
    'held c mode "reordered": which stops moved is unavailable (the lists differ, no phase does)',
    apart("within a phase", 3),
    'held c mode "within a phase": which stops moved is unavailable (the lists differ, no phase does)',
    apart("edges", 3),
    'held c mode "edges": stop phase "walk" moved: base 0, 0.5, null (3), head -1..0 (2)',
    'held c mode "failing": stop set unavailable (the base\'s unstopped compile failed: Error: no)',
  ]);
});
