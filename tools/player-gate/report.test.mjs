// The cost report's one deciding function over its cells (`cells.mjs`), the report's refusals (`report.mjs`), and the
// derivations at their boundaries (`lib/measure.mjs`, `scenarios/keep.mjs`), on synthetic records.
import assert from "node:assert/strict";
import test from "node:test";
import { AXES, allCells, cellName, classify } from "./cells.mjs";
import { buildReport } from "./report.mjs";
import { parseRow } from "./lib/records.mjs";
import { playable, turnTimes } from "./lib/measure.mjs";
import {
  MissingEvidence,
  NULLABLE,
  nullable,
  ReversedInterval,
  strictRecord,
} from "./lib/evidence.mjs";
import { hiddenCapture, keepOutcome } from "./scenarios/keep.mjs";
import { isHeadline, NUMBERS } from "./validate.mjs";
import { releaser } from "./lib/release.mjs";
import { clearOriginsThrough } from "./lib/cdp.mjs";
import { BASES, clone } from "./fixtures.mjs";

test("every cell is decided in both phases, and every axis value is required somewhere", () => {
  const required = ["r0", "r1"].flatMap((phase) =>
    allCells().filter((cell) => classify(cell, phase).required),
  );
  for (const [axis, values] of Object.entries(AXES))
    for (const value of values)
      assert.ok(
        required.some((cell) => cell[axis] === value),
        `no required cell has ${axis} '${value}'`,
      );
});

test("the exclusions name their reasons, and Worker Playroom sessions are required only in the second phase", () => {
  const decide = (cell, phase = "r1") =>
    classify(
      { script: "DisciplineClinic", route: "source", backend: "main", engine: "chromium", ...cell },
      phase,
    );
  assert.equal(decide({ scenario: "taps", engine: "firefox" }).reason, "no CDP touch input");
  assert.equal(decide({ scenario: "session", backend: "worker" }, "r0").rule, "worker Playroom");
  assert.equal(decide({ scenario: "session", backend: "worker" }, "r1").required, true);
  assert.equal(
    decide({ scenario: "keepDurable", script: "CelebWorship", engine: "pixel" }).required,
    true,
  );
  assert.equal(decide({ scenario: "keepDurable", script: "CelebWorship" }).rule, "phone only");
});

test("a value outside the axes is refused, never skipped", () => {
  assert.throws(
    () =>
      classify(
        {
          scenario: "session",
          script: "CelebWorship",
          route: "source",
          backend: "main",
          engine: "safari",
        },
        "r0",
      ),
    /no value of the axis 'engine'/u,
  );
  assert.throws(
    () =>
      classify(
        {
          scenario: "session",
          script: "CelebWorship",
          route: "source",
          backend: "main",
          engine: "pixel",
        },
        "r2",
      ),
    /no phase/u,
  );
});

/** The report over `rows`, each parsed first, as the CLI does (`report.mjs`). */
const reportOf = (rows, phase, artifacts) =>
  buildReport(
    rows.map((row) => parseRow(row)),
    phase,
    artifacts,
  );

const row = (cell, ok, result = {}) => ({
  route: "source",
  backend: "main",
  script: "CelebWorship",
  version: "1",
  build: "dist/player-app",
  commit: null,
  ok,
  result,
  ...cell,
});
const name = (cell) =>
  cellName({
    scenario: "session",
    script: "CelebWorship",
    route: "source",
    backend: "main",
    engine: "chromium",
    ...cell,
  });
/** The incomplete entries of the cell named `named` and of its sub-cells (`report.mjs` `SUB_CELLS`). */
const entriesOf = (report, named) =>
  report.incomplete.filter(
    (line) => line.startsWith(`- ${named}:`) || line.startsWith(`- ${named} / `),
  );

test("the report fails on a row for an excluded cell", () => {
  assert.throws(
    () =>
      reportOf(
        [row({ scenario: "taps", engine: "webkit", script: "DisciplineClinic" }, true)],
        "r0",
      ),
    /excluded cell/u,
  );
});

/** A complete headline session on `engine` and `backend` (`fixtures.mjs`), a copy the test may change. */
const sessionResult = ({ engine = "chromium", backend = "main" } = {}) =>
  clone(BASES[`session ${engine} ${backend}`].result);
/** An A/A arm's probe records (`fixtures.mjs`), a copy. */
const aaProbe = () => clone(BASES["aa chromium full"].result.probe);
/** The instrumented cohort's result on a worker build (`fixtures.mjs`), a copy. */
const instrumented = () => clone(BASES["sessionInstrumented chromium worker"].result);
const ARTIFACTS = [{ build: "main", files: [], totals: {} }];

test("a sample counts only with every required field that applies; missing evidence is incomplete", () => {
  const complete = reportOf(
    [
      row({ scenario: "session", engine: "chromium" }, true, sessionResult()),
      row({ scenario: "session", engine: "firefox" }, true, sessionResult({ engine: "firefox" })),
    ],
    "r0",
    ARTIFACTS,
  );
  assert.ok(name({}) in complete.summary);
  // Firefox has no CDP: its bytes, heap and long tasks do not apply and are left out, not printed as a dash.
  assert.ok(name({ engine: "firefox" }) in complete.summary);
  assert.ok(
    !Object.keys(complete.summary[name({ engine: "firefox" })]).some((label) =>
      label.startsWith("heap"),
    ),
  );

  // An ok row with no measurements: incomplete, with what is missing.
  const empty = reportOf([row({ scenario: "session", engine: "chromium" }, true)], "r0", ARTIFACTS);
  const line = empty.incomplete.find((text) => text.includes(name({})));
  assert.match(line, /1 failing the kit's checks; missing evidence: row.result.probe/u);
  // A missing heap milestone or an unfinished request is missing evidence too.
  const noHeap = sessionResult();
  noHeap.memory = noHeap.memory.filter((reading) => reading.at !== "startEnabled");
  const unfinished = sessionResult();
  unfinished.bytes.requests.push({
    target: "page",
    finished: false,
    failed: null,
    encodedBytes: null,
  });
  for (const result of [noHeap, unfinished])
    assert.ok(
      reportOf(
        [row({ scenario: "session", engine: "chromium" }, true, result)],
        "r0",
        ARTIFACTS,
      ).incomplete.some((text) => text.includes(name({}))),
    );
  // Each of these alone leaves the sample incomplete, since every field is derived again from the records: a failed
  // turn; a missing byte length; emptied cold states; summaries that claim otherwise. (No
  // transactions, aborted ones, feedback before input and a reversed save are the relation rows' (`relations.mjs`).)
  const variants = {
    failedTurn: (r) => r.turns.push({ ok: false, reason: "Turn 1 did not settle" }),
    noLength: (r) => delete r.bytes.requests[0].encodedBytes,
    emptiedStates: (r) => (r.probe.cold.states = []),
    // A second turn without feedback: the median of the first would hide it.
    missingFeedback: (r) => {
      r.probe.repeat.inputs.push({ type: "pointerdown", t: 1000, ts: 999, trusted: true });
      r.probe.repeat.states.push({ ...r.probe.repeat.states[2], t: 1050, frame: 1060, control: 4 });
      r.turns.push({ turn: 1, ok: true, sentAt: 990, before: r.probe.repeat.states[2], end: null });
    },
  };
  for (const [what, change] of Object.entries(variants)) {
    const result = sessionResult();
    change(result);
    // A summary the row carries is never read.
    result.firstSave = { ok: true, startToCommitMs: 1 };
    assert.ok(
      reportOf(
        [row({ scenario: "session", engine: "chromium" }, true, result)],
        "r0",
        ARTIFACTS,
      ).incomplete.some((text) => text.includes(name({}))),
      what,
    );
  }
  // One failing sample beside good ones fails the cell: it is never left out of a median for the others to stand for it.
  const bad = sessionResult();
  bad.probe.cold.transactions[0].end = 0;
  const mixed = reportOf(
    [
      row({ scenario: "session", engine: "chromium" }, true, sessionResult()),
      row({ scenario: "session", engine: "chromium" }, true, bad),
    ],
    "r0",
    ARTIFACTS,
  );
  assert.ok(!(name({}) in mixed.summary));
  assert.ok(mixed.incomplete.some((text) => text.includes(name({})) && text.includes("1 failing")));
  // No artifact inventory: incomplete.
  assert.ok(reportOf([], "r0").incomplete.includes("- artifacts: no inventory given"));
});

test("a worker build needs its engine Worker's start and heap; the A/A run needs both arms", () => {
  const cell = { scenario: "session", engine: "chromium", backend: "worker" };
  const withoutWorker = sessionResult({ backend: "worker" });
  withoutWorker.probe.cold.workers = [];
  const report = reportOf([row(cell, true, withoutWorker)], "r1", ARTIFACTS);
  assert.match(
    report.incomplete.find((text) => text.includes(name({ backend: "worker" }))),
    /Worker: construction → ready/u,
  );
  const aa = (arm) => row({ scenario: "aa", engine: "chromium" }, true, { arm, probe: aaProbe() });
  const one = reportOf([aa("full"), aa("full")], "r0", ARTIFACTS);
  assert.ok(one.incomplete.some((text) => text.includes("no minimal arm")));
  const both = reportOf([aa("full"), aa("minimal")], "r0", ARTIFACTS);
  assert.ok(!both.incomplete.some((text) => text.includes(name({ scenario: "aa" }))));
  // An A/A arm with emptied states has no playable time.
  const emptied = aa("minimal");
  emptied.result.probe.states = [];
  assert.ok(
    reportOf([aa("full"), emptied], "r0", ARTIFACTS).incomplete.some(
      (text) =>
        text.includes(name({ scenario: "aa" })) && text.includes("1 failing the kit's checks"),
    ),
  );
});

test("the instrumented Worker cell needs its logs, not the headline's byte account; emptied records refuse it", () => {
  const cell = { scenario: "sessionInstrumented", engine: "chromium", backend: "worker" };
  const named = name({ scenario: "sessionInstrumented", backend: "worker" });
  assert.ok(
    !reportOf([row(cell, true, instrumented())], "r1", ARTIFACTS).incomplete.some((text) =>
      text.includes(named),
    ),
  );
  for (const change of [
    (r) => (r.diagnostics.workerLogs.cold = []),
    (r) => delete r.diagnostics.timeOrigins,
    (r) => (r.diagnostics.bridgeLogs.cold = []),
  ]) {
    const result = instrumented();
    change(result);
    assert.ok(
      reportOf([row(cell, true, result)], "r1", ARTIFACTS).incomplete.some((text) =>
        text.includes(named),
      ),
    );
  }
});

test("a keep trial's recorded outcome must be its records' own", () => {
  const cell = { scenario: "keepHandler", engine: "chromium" };
  const trial = (records) =>
    row(cell, true, {
      outcome: "completed",
      hiddenAt: 100,
      scope: "s",
      baselineMs: 5,
      lifecycle: [{ type: "visibilitychange", t: 100, visibility: "hidden" }],
      transactions: [
        {
          start: 200,
          end: 300,
          outcome: "complete",
          puts: [{ store: "sessions", scope: "s", observedMs: 9 }],
        },
      ],
      ...records,
    });
  const named = name({ scenario: "keepHandler" });
  assert.ok(
    !reportOf([trial({})], "r0", ARTIFACTS).incomplete.some((text) => text.includes(named)),
  );
  // No transactions, or no hiding in the lifecycle records: the outcome is not the records' own.
  for (const records of [{ transactions: [] }, { lifecycle: [] }])
    assert.ok(
      reportOf([trial(records)], "r0", ARTIFACTS).incomplete.some((text) => text.includes(named)),
      JSON.stringify(records),
    );
});

test("playable is the Playroom's own two intervals, and a timestamp outside its boundaries is refused", () => {
  const state = (t, frame, extra) => ({
    t,
    frame,
    start: null,
    control: null,
    buttons: [],
    composer: null,
    ...extra,
  });
  const gate = {
    states: [
      state(500, 510, { start: { label: "Start", enabled: true } }),
      state(700, 716, { control: 2, buttons: [{ label: "Go", enabled: true }] }),
    ],
    inputs: [{ type: "pointerdown", t: 560, ts: 555, trusted: true }],
  };
  assert.deepEqual(playable(gate, "Start"), {
    ok: true,
    enabledMs: 500,
    enabledFrameMs: 510,
    inputMs: 555,
    enabledToInputMs: 45,
    inputToControlMs: 161,
    playableMs: 671,
  });
  // An input stamped before Start was enabled is a reversed interval.
  const early = { ...gate, inputs: [{ type: "pointerdown", t: 560, ts: 400, trusted: true }] };
  assert.throws(() => playable(early, "Start"), ReversedInterval);
});

test("a turn settles at an enabled control of another action, even with the same label; neither settled nor ended fails", () => {
  const next = (control, t) => ({
    t,
    frame: t + 10,
    start: null,
    control,
    buttons: [{ label: "Next", enabled: true }],
    composer: null,
  });
  const before = next(1, 100);
  const gate = {
    states: [before, next(2, 300)],
    changes: [{ t: 250, frame: 262 }],
    rowChanges: [],
    rows: [],
    inputs: [{ type: "pointerdown", t: 201, ts: 200, trusted: true }],
  };
  assert.deepEqual(turnTimes(gate, 150, before), {
    ok: true,
    submissionMs: 200,
    feedbackMs: 62,
    firstScriptRowMs: null,
    settledMs: 110,
    settledBy: "control",
  });
  const unsettled = { ...gate, states: [before] };
  assert.equal(turnTimes(unsettled, 150, before).ok, false);
  assert.equal(turnTimes(unsettled, 150, before, "ended").end, "ended");
});

test("a hidden capture counts only while hidden; one committed after resume is its own outcome", () => {
  const gate = (end) => ({
    lifecycle: [{ type: "visibilitychange", t: 30_100, visibility: "visible" }],
    transactions: [
      {
        start: end - 50,
        end,
        outcome: "complete",
        puts: [{ store: "sessions", scope: "s", observedMs: 9 }],
      },
    ],
  });
  const resumed = hiddenCapture(gate(30_200), 100, "s", 5);
  assert.equal(resumed.kept, undefined);
  assert.notEqual(resumed.keptAfterResume, undefined);
  assert.notEqual(hiddenCapture(gate(20_000), 100, "s", 5).kept, undefined);
});

test("a run's release clears the Pixel's origins before it closes the browser, goes on past a failure, and runs once", async () => {
  const steps = [];
  const run = {
    opened: {
      clearOrigins: async (origins) => steps.push(`clear ${origins.join(",")}`),
      close: async () => {
        steps.push("close");
        throw new Error("lost");
      },
    },
    origins: ["http://localhost:1"],
    reverses: [1],
    removeReverse: (port) => steps.push(`reverse ${port}`),
    hosts: [{ close: async () => steps.push("host") }],
  };
  const release = releaser(run);
  const [first, second] = await Promise.all([release(), release()]);
  assert.equal(first, second);
  assert.deepEqual(steps, ["clear http://localhost:1", "close", "reverse 1", "host"]);
  assert.deepEqual(first, [{ step: "browser", error: "lost" }]);
});

test("a hidden capture committed after the 30 s but before the page showed again is late, not after resume", () => {
  const gate = {
    lifecycle: [{ type: "visibilitychange", t: 32_000, visibility: "visible" }],
    transactions: [
      {
        start: 30_400,
        end: 30_500,
        outcome: "complete",
        puts: [{ store: "sessions", scope: "s", observedMs: 9 }],
      },
    ],
  };
  const found = hiddenCapture(gate, 100, "s", 5);
  assert.equal(found.kept, undefined);
  assert.equal(found.keptAfterResume, undefined);
  assert.notEqual(found.keptLate, undefined);
});

test("a turn settles at an update of a message shown before it, and a new row at its first positive-opacity frame", () => {
  const before = {
    t: 100,
    frame: 110,
    start: null,
    control: 1,
    buttons: [{ label: "Next", enabled: true }],
    composer: null,
  };
  const base = {
    states: [before],
    changes: [{ t: 250, frame: 262 }],
    rowChanges: [],
    inputs: [{ type: "pointerdown", t: 201, ts: 200, trusted: true }],
  };
  const updated = turnTimes(
    {
      ...base,
      rows: [{ id: "m1", speaker: "mistress", t: 50, frame: 60, shownFrame: 70 }],
      rowChanges: [{ id: "m1", t: 250, frame: 262 }],
    },
    150,
    before,
  );
  assert.equal(updated.settledBy, "row update");
  assert.equal(updated.settledMs, 62);
  const entering = turnTimes(
    {
      ...base,
      rows: [{ id: "m2", speaker: "mistress", t: 220, frame: 230, shownFrame: 600 }],
      rowChanges: [],
    },
    150,
    before,
  );
  assert.equal(entering.settledMs, 400);
  // An update of a row not yet shown at the input settles nothing; the row settles when it shows.
  const unseen = turnTimes(
    {
      ...base,
      rows: [{ id: "m3", speaker: "mistress", t: 50, frame: 60, shownFrame: 600 }],
      rowChanges: [{ id: "m3", t: 250, frame: 262 }],
    },
    150,
    before,
  );
  assert.equal(unseen.ok, false);
});

test("clearing the run's origins attempts each origin and the cache after an earlier failure", async () => {
  const sent = [];
  const cdp = {
    send: async (method, params) => {
      sent.push(params?.origin ?? method);
      if (params?.origin === "http://localhost:1") throw new Error("gone");
    },
  };
  await assert.rejects(
    clearOriginsThrough(cdp, ["http://localhost:1", "http://localhost:2"]),
    /localhost:1: gone/u,
  );
  assert.deepEqual(sent, ["http://localhost:1", "http://localhost:2", "Network.clearBrowserCache"]);
});

test("every scenario's timing cell is in the headline summary, and every cell says what its validation claims", () => {
  const cell = { scenario: "keepHandler", engine: "chromium" };
  const report = reportOf(
    [
      row(cell, true, {
        outcome: "completed",
        scope: "s",
        baselineMs: 5,
        lifecycle: [{ type: "visibilitychange", t: 100, visibility: "hidden" }],
        transactions: [
          {
            start: 200,
            end: 300,
            outcome: "complete",
            puts: [{ store: "sessions", scope: "s", observedMs: 9 }],
          },
        ],
      }),
    ],
    "r0",
    ARTIFACTS,
  );
  const named = name({ scenario: "keepHandler" });
  assert.ok(named in report.summary);
  assert.match(
    report.text,
    /Validated: each value derives from records whose structure, domains, order relations and needed evidence passed the kit's validation; it does not say that a derivation pairs the right records or computes the right formula/u,
  );
  assert.ok(!/\bunvalidated\b/iu.test(report.text), "a cell labelled unvalidated");
  assert.match(
    report.text,
    /does not say that a derivation pairs the right records or computes the right formula \(`tools\/player-gate\/README\.md`\)\./u,
  );
  for (const heading of report.text.match(/^## .+ \/ .+$/gmu) ?? [])
    assert.match(heading, /\(measured, validated\)$/u, heading);
});

test("a measured failure is a value: the delayed smoke failing at 50 and 250 ms is a complete cell naming both", () => {
  const report = reportOf([smokeRow(0, 0), smokeRow(50, 1), smokeRow(250, 1)], "r0", ARTIFACTS);
  const named = cellName({
    scenario: "delayedSmoke",
    script: "smoke",
    route: "source",
    backend: "main",
    engine: "chromium",
  });
  assert.ok(named in report.summary);
  assert.match(report.text, /Result: passes at 0 ms; fails at 50 ms and at 250 ms\./u);
});

/** A delayed-smoke row at `delayMs`, with its exit status and its cached flags. */
const smokeRow = (delayMs, exit, ok = exit === 0) => ({
  scenario: "delayedSmoke",
  script: "smoke",
  route: "source",
  backend: "main",
  engine: "chromium",
  delayMs,
  version: null,
  build: `delayed ${delayMs} ms`,
  commit: null,
  ok,
  result: { ok, exit },
});

test("missing or inconsistent session, durability and smoke evidence makes the affected report cells incomplete", () => {
  const incompleteIn = (cell, rows) =>
    reportOf(rows, "r1", ARTIFACTS).incomplete.some((text) => text.includes(name(cell)));
  const session = (change, options) => {
    const result = sessionResult(options);
    change(result);
    return result;
  };
  // A null `ts` on a turn's input; a feedback frame before its change; a Worker without its construction time.
  assert.ok(
    incompleteIn({}, [
      row(
        { scenario: "session", engine: "chromium" },
        true,
        session((r) => (r.probe.repeat.inputs[1].ts = null)),
      ),
    ]),
  );
  assert.ok(
    incompleteIn({}, [
      row(
        { scenario: "session", engine: "chromium" },
        true,
        session((r) => (r.probe.repeat.changes = [{ t: 920, frame: 910 }])),
      ),
    ]),
  );
  assert.ok(
    incompleteIn({ backend: "worker" }, [
      row(
        { scenario: "session", engine: "chromium", backend: "worker" },
        true,
        session((r) => (r.probe.cold.workers[0].constructed = null), { backend: "worker" }),
      ),
    ]),
  );
  // A durable trial without its baseline is missing evidence, not "not durable".
  const durable = { scenario: "keepDurable", script: "CelebWorship", engine: "pixel" };
  assert.ok(
    incompleteIn(durable, [
      row(durable, false, { outcome: "not durable after 1 s", baselineMs: null, storedMs: 9 }),
    ]),
  );
  assert.throws(
    () => keepOutcome("keepDurable", strictRecord({ baselineMs: null, storedMs: 9 })),
    MissingEvidence,
  );
  // A smoke row whose exit says failed while its cached flags say passed.
  const smoke = { scenario: "delayedSmoke", script: "smoke", engine: "chromium" };
  assert.ok(incompleteIn(smoke, [smokeRow(0, 0), smokeRow(50, 1, true), smokeRow(250, 1)]));
});

test("an empty keep lifecycle makes its report cell incomplete", () => {
  const handler = { scenario: "keepHandler", engine: "chromium" };
  const report = reportOf(
    [
      row(handler, false, {
        outcome: "the page never reported hidden",
        scope: "s",
        baselineMs: 5,
        lifecycle: [],
        transactions: [],
      }),
    ],
    "r0",
    ARTIFACTS,
  );
  // A page that never reported hidden gave no evidence; it is no observed negative outcome.
  assert.ok(!(name(handler) in report.summary));
  assert.ok(
    report.incomplete.some(
      (text) => text.includes(name(handler)) && text.includes("a visibilitychange to hidden"),
    ),
  );
});

test("byte phases require request starts and matching phase flags for a complete report cell", () => {
  const session = { scenario: "session", engine: "chromium" };
  const reportWith = (change) => {
    const result = sessionResult();
    change(result);
    return reportOf([row(session, true, result)], "r0", ARTIFACTS);
  };
  const intact = reportWith(() => {});
  assert.deepEqual(entriesOf(intact, name(session)), [], "intact evidence is complete");
  const page = (r) => r.bytes.requests[0];
  // Each fails the byte cell alone; the timings stay as the intact evidence's.
  for (const [what, change] of [
    ["the cached flag deleted", (r) => delete page(r).beforeStartEnabled],
    ["the flag false, the start before the mark", (r) => (page(r).beforeStartEnabled = false)],
    ["the request's start missing", (r) => (page(r).wallTimeMs = null)],
  ]) {
    const failing = reportWith(change);
    assert.deepEqual(failing.summary[name(session)], intact.summary[name(session)], what);
    const entries = entriesOf(failing, name(session));
    assert.equal(entries.length, 1, what);
    assert.ok(entries[0].startsWith(`- ${name(session)} / bytes and counts: `), what);
  }
});

test("nullable reads only the fields that may truly be absent", () => {
  assert.equal(nullable({ frame: null }, "frame"), null);
  assert.throws(
    () => nullable({ beforeStartEnabled: true }, "beforeStartEnabled"),
    /no field that may be absent/u,
  );
  for (const reason of Object.values(NULLABLE))
    assert.ok(typeof reason === "string" && reason.length > 0);
});

test("a reflective read of a strict record reads it strictly: a descriptor's value is wrapped or throws", () => {
  const record = strictRecord({ result: { baselineMs: null, kept: { at: 3 } } });
  assert.throws(
    () => Object.getOwnPropertyDescriptor(record.result, "baselineMs"),
    MissingEvidence,
  );
  assert.throws(
    () => Object.getOwnPropertyDescriptor(record, "result").value.baselineMs,
    MissingEvidence,
  );
  assert.throws(() => ({ ...record.result }), MissingEvidence);
  assert.equal(Object.getOwnPropertyDescriptor(record.result, "kept").value.at, 3);
  assert.equal("kept" in record.result, true);
});

test("the headline summary holds ms and boolean fields only: byte and count fields are their own cell", () => {
  // The field table by unit (`UNITS` in `validate.mjs`), not by label words.
  const fields = Object.values(NUMBERS).flat();
  const headline = new Set(fields.filter(isHeadline).map(([label]) => label));
  const other = new Set(fields.filter((field) => !isHeadline(field)).map(([label]) => label));
  assert.deepEqual(
    [...headline].filter((label) => other.has(label)),
    [],
    "a label in both partitions",
  );
  for (const [label, unit] of fields)
    assert.equal(isHeadline([label, unit]), unit === "ms" || unit === "boolean", label);
  const session = { scenario: "session", engine: "chromium" };
  const rows = [
    row(session, true, sessionResult()),
    row({ scenario: "demo", script: "demo", engine: "chromium" }, true, {
      errors: [],
      turns: 6,
      failed: false,
      ok: true,
    }),
  ];
  const report = reportOf(rows, "r0", ARTIFACTS);
  assert.ok(name(session) in report.summary);
  for (const [cell, table] of Object.entries(report.summary))
    for (const label of Object.keys(table))
      assert.ok(
        headline.has(label.replace(/^(full|minimal) probe: /u, "")),
        `${cell}: "${label}" is no ms or boolean field`,
      );
  const counts = Object.keys(report.outsideHeadline[`${name(session)} / bytes and counts`]);
  for (const label of [
    "served the whole cold page, page, encoded",
    "heap, page (cold), at Start enabled",
    "turns answered",
  ])
    assert.ok(counts.includes(label), label);
  // A byte record's failure, a reader's or a malformed record's, fails the byte cell alone, never the timings
  // (malformed requests among them), through the public report.
  for (const [what, change] of [
    ["no marks", (result) => delete result.bytes.marks],
    ["requests false", (result) => (result.bytes.requests = false)],
    ["requests no array", (result) => (result.bytes.requests = {})],
    ["bytes no object", (result) => (result.bytes = "bytes")],
  ]) {
    const result = sessionResult();
    change(result);
    const failing = reportOf([row(session, true, result)], "r0", ARTIFACTS);
    assert.deepEqual(failing.summary[name(session)], report.summary[name(session)], what);
    const entries = entriesOf(failing, name(session));
    assert.equal(entries.length, 1, what);
    assert.ok(entries[0].startsWith(`- ${name(session)} / bytes and counts: `), what);
  }
});
