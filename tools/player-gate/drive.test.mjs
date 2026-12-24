// What `drive.mjs` refuses (`cells.mjs`), derives and passes or fails a sample by (`lib/measure.mjs`, `scenarios/`), writes
// (`lib/sample-row.mjs`) and releases, on synthetic records.
import assert from "node:assert/strict";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { requireCell } from "./cells.mjs";
import {
  firstSave,
  playable,
  requestsOf,
  SETTLED,
  turnTimes,
  workerStart,
} from "./lib/measure.mjs";
import {
  MissingEvidence,
  NULLABLE,
  nullable,
  ReversedInterval,
  strictRecord,
} from "./lib/evidence.mjs";
import { sampleRow } from "./lib/sample-row.mjs";
import { hiddenCapture, keepOutcome } from "./scenarios/keep.mjs";
import { keysCasePassed } from "./scenarios/keys.mjs";
import { tapCounts } from "./scenarios/taps.mjs";
import { releaser } from "./lib/release.mjs";
import { clearOriginsThrough } from "./lib/cdp.mjs";

test("the driver takes each scenario, script, backend and engine it runs, and refuses any other", () => {
  const cell = (scenario, script, backend, engine) => ({
    scenario,
    script,
    route: "source",
    backend,
    engine,
  });
  for (const run of [
    ["session", "DisciplineClinic", "worker", "chromium"],
    ["sessionInstrumented", "CelebWorship", "worker", "firefox"],
    ["aa", "CelebWorship", "main", "chromium"],
    ["taps", "DisciplineClinic", "main", "pixel"],
    ["keepHandler", "CelebWorship", "main", "webkit"],
    ["keepCompletion", "CelebWorship", "worker", "pixel"],
    ["keepDurable", "CelebWorship", "worker", "pixel"],
    ["demo", "demo", "main", "firefox"],
    ["keys", "answer-flight", "worker", "webkit"],
  ])
    requireCell(cell(...run));
  const run = cell("session", "CelebWorship", "main", "pixel");
  for (const axis of Object.keys(run))
    assert.throws(() => requireCell({ ...run, [axis]: "other" }), {
      message: `'other' is no value of the axis '${axis}'`,
    });
});

/** A probe state at `t`, drawn at `frame` (added last, absent until then): nothing shown but what `extra` says. */
const state = (t, frame, extra) => ({
  t,
  start: null,
  control: null,
  buttons: [],
  composer: null,
  ...extra,
  frame,
});
/** That `run` refuses an interval, by the interval's name and its two times. */
const reversed = (run, what, from, to) =>
  assert.throws(run, (error) => {
    assert.ok(error instanceof ReversedInterval);
    assert.equal(error.message, `reversed interval: ${what} runs from ${from} to ${to}`);
    return true;
  });

test("playable is the Playroom's own two intervals, and a timestamp outside its boundaries is refused", () => {
  const go = { control: 2, buttons: [{ label: "Go", enabled: true }] };
  const press = { type: "pointerdown", t: 560, ts: 555, trusted: true };
  /** A page that shows `label` enabled at 500, is pressed at 555 and shows its first control at 700, then goes on. */
  const page = (label, change) => ({
    states: [
      state(400, 410, { start: { label, enabled: false } }),
      state(500, 510, { start: { label, enabled: true } }),
      state(700, 716, go),
      state(950, 960, { ...go, control: 3 }),
    ],
    inputs: [{ ...press, t: 450, ts: 445 }, press, { ...press, type: "click", t: 900, ts: 899 }],
    ...change,
  });
  for (const label of ["Start", "Continue"])
    assert.deepEqual(playable(page(label), label), {
      ok: true,
      enabledMs: 500,
      enabledFrameMs: 510,
      inputMs: 555,
      enabledToInputMs: 45,
      inputToControlMs: 161,
      playableMs: 671,
    });
  const [disabled, shown, control] = page("Start").states;
  // An answer in the message field is a control as well; one that asks nothing, or a disabled one, is none.
  const composer = (change) => ({
    states: [shown, state(700, 716, { composer: { enabled: true, asks: true, ...change } })],
  });
  assert.equal(playable(page("Start", composer({})), "Start").playableMs, 671);
  const none = "no enabled control after Start's input";
  for (const [change, reason] of [
    [{ states: [disabled, control] }, "Start was never shown enabled"],
    [{ states: [{ ...shown, frame: undefined }, control] }, "Start enabled has no frame"],
    [{ inputs: [] }, "no trusted input after Start was enabled"],
    [{ inputs: [{ ...press, trusted: false }] }, "no trusted input after Start was enabled"],
    [{ inputs: [{ ...press, type: "keydown" }] }, "no trusted input after Start was enabled"],
    [{ states: [shown] }, none],
    [{ states: [shown, { ...control, start: shown.start }] }, none],
    [{ states: [shown, state(700, 716, { buttons: [{ enabled: false }] })] }, none],
    [composer({ enabled: false }), none],
    [composer({ asks: false }), none],
    [{ states: [shown, { ...control, frame: undefined }] }, "the first control has no frame"],
  ])
    assert.deepEqual(playable(page("Start", change), "Start"), { ok: false, reason });
  assert.equal(playable(page("Start"), "Continue").reason, "Continue was never shown enabled");
  for (const type of ["touchstart", "click"])
    assert.ok(playable(page("Start", { inputs: [{ ...press, type }] }), "Start").ok, type);
  const at = (ts) => () => playable(page("Start", { inputs: [{ ...press, ts }] }), "Start");
  reversed(at(400), "Start enabled → its input", 500, 400);
  reversed(at(505), "Start's frame → its input", 510, 505);
  reversed(at(717), "Start's input → the first control's frame", 717, 716);
  for (const [states, what, from, to] of [
    [[{ ...shown, frame: 490 }, control], "Start enabled: its event → its frame", 500, 490],
    [[shown, { ...control, frame: 690 }], "the first control: its event → its frame", 700, 690],
  ])
    reversed(() => playable(page("Start", { states }), "Start"), what, from, to);
});

test("a turn settles at an enabled control of another action, even with the same label; neither settled nor ended fails", () => {
  const next = (control, t) =>
    state(t, t + 10, { control, buttons: [{ label: "Next", enabled: true }] });
  const before = next(1, 100);
  const press = { type: "pointerdown", t: 201, ts: 200, trusted: true };
  const gate = {
    // (the last turn's press, its change and its row come before this one is sent)
    states: [next(9, 50), before, next(2, 300), next(3, 400)],
    changes: [
      { t: 130, frame: 140 },
      { t: 250, frame: 262 },
      { t: 500, frame: 510 },
    ],
    rowChanges: [],
    rows: [
      { id: "m0", speaker: "mistress", t: 130, frame: 140, shownFrame: 145 },
      { id: "u1", speaker: "user", t: 210, frame: 215, shownFrame: 216 },
    ],
    inputs: [{ ...press, t: 120, ts: 119 }, press],
  };
  const turn = (change, end) => turnTimes({ ...gate, ...change }, 150, before, end);
  const times = { submissionMs: 200, feedbackMs: 62, firstScriptRowMs: null };
  const settled = { ok: true, ...times, settledMs: 110, settledBy: "control" };
  assert.deepEqual(turn({}), settled);
  // The driver's wait asks the same in the page, by its source alone.
  const waited = (change) =>
    runInNewContext(SETTLED(150, before.control), { window: { __gate: { ...gate, ...change } } });
  assert.deepEqual([waited({}), waited({ states: [before] })], [true, false]);
  for (const type of ["touchstart", "keydown"])
    assert.deepEqual(turn({ inputs: [{ ...press, type }] }), settled, type);
  // An answer in the message field settles it too; one that asks nothing, a disabled button or a start page does not.
  const composer = (change) => ({
    states: [
      before,
      state(300, 310, { control: 2, composer: { enabled: true, asks: true, ...change } }),
    ],
  });
  assert.deepEqual(turn(composer({})), settled);
  for (const change of [
    { states: [before] },
    { states: [before, next(1, 300)] },
    { states: [before, { ...next(2, 300), frame: undefined }] },
    { states: [before, { ...next(2, 300), start: { label: "Start", enabled: true } }] },
    { states: [before, state(300, 310, { control: 2, buttons: [{ enabled: false }] })] },
    composer({ enabled: false }),
    composer({ asks: false }),
    // A script row settles a turn by its first drawing or, once drawn before the press, by a drawn change.
    ...[
      [{ speaker: "user" }, { t: 250, frame: 262 }],
      [
        { t: 210, shownFrame: undefined },
        { t: 250, frame: 262 },
      ],
      [{}, { t: 130, frame: 140 }],
      [{}, { t: 250, frame: undefined }],
      [{}, { id: "gone", t: 250, frame: 262 }],
    ].map(([row, change]) => ({
      states: [before],
      rows: [{ id: "m1", speaker: "mistress", t: 50, frame: 60, shownFrame: 70, ...row }],
      rowChanges: [{ id: "m1", ...change }],
    })),
  ])
    assert.deepEqual(turn(change), { ...times, ok: false, reason: "neither settled nor ended" });
  const ended = { ok: true, end: "ended", ...times, settledMs: null };
  assert.deepEqual(turn({ states: [before] }, "ended"), ended);
  for (const [change, reason] of [
    [{ inputs: gate.inputs.slice(0, 1) }, "no input recorded"],
    [{ inputs: [{ ...press, trusted: false }] }, "no input recorded"],
    [{ inputs: [{ ...press, type: "click" }] }, "no input recorded"],
    [{ changes: gate.changes.slice(0, 1) }, "no DOM change after the input"],
    [{ changes: [{ t: 250 }] }, "no feedback frame after the input"],
  ])
    assert.deepEqual(turn(change), { ok: false, reason });
  const at = (ts, change) => () => turn({ inputs: [{ ...press, ts }], ...change });
  reversed(at(270), "the turn's input → its feedback frame", 270, 262);
  const late = { changes: [{ t: 250, frame: 320 }] };
  reversed(at(311, late), "the turn's input → its settlement", 311, 310);
  const early = { states: [before, { ...next(2, 300), frame: 290 }] };
  reversed(() => turn(early), "the settling control: its event → its frame", 300, 290);
  const undrawn = { changes: [{ t: 250, frame: 240 }] };
  reversed(() => turn(undrawn), "the feedback change: its event → its frame", 250, 240);
  const row = { id: "m1", speaker: "mistress", t: 220, frame: 230, shownFrame: 195 };
  reversed(() => turn({ rows: [row] }), "the turn's input → the first script row shown", 200, 195);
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

test("nullable reads only the fields that may truly be absent", () => {
  for (const record of [{ frame: null }, {}]) assert.equal(nullable(record, "frame"), null);
  assert.equal(nullable(strictRecord({ composer: { asks: true } }), "composer").asks, true);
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
  assert.equal(Object.getOwnPropertyDescriptor(record, "gone"), undefined);
});

test("a strict record refuses every write, and a read of a missing value names it", () => {
  const record = strictRecord({ baselineMs: 5, kept: [{ at: null }], none: undefined }, "row");
  for (const write of [
    () => (record.baselineMs = 1),
    () => Object.defineProperty(record, "baselineMs", { value: 1 }),
    () => delete record.baselineMs,
    () => Object.setPrototypeOf(record, null),
    () => Object.preventExtensions(record),
  ])
    assert.throws(write, { name: "TypeError", message: "the evidence at row is read-only" });
  for (const [read, field] of [
    [() => record.none, "row.none"],
    [() => record.kept.find(({ at }) => at), "row.kept.0.at"],
  ])
    assert.throws(read, { name: "MissingEvidence", field, message: `missing evidence: ${field}` });
});

/** What a trial's page kept while hidden: a put of the session `s` with its observed scene time. */
const PUT = { store: "sessions", scope: "s", observedMs: 9 };

test("a keep trial completes by a later scene time than its baseline, committed while hidden or stored", () => {
  const hiding = { type: "visibilitychange", t: 100, visibility: "hidden" };
  // (the publish holds a plan too, and a record that names no session)
  const others = [
    { ...PUT, scope: null, observedMs: 1 },
    { store: "plans", scope: "s", observedMs: null },
  ];
  const trial = ({ put, transaction, after = [], ...rest } = {}) => ({
    scope: "s",
    baselineMs: 5,
    lifecycle: [hiding],
    transactions: [
      {
        start: 200,
        end: 300,
        outcome: "complete",
        puts: [...others, { ...PUT, ...put }],
        ...transaction,
      },
      ...after,
    ],
    ...rest,
  });
  const aborted = { start: 310, end: 320, outcome: "abort", puts: [PUT] };
  assert.deepEqual(keepOutcome("keepHandler", trial({ after: [aborted] })), {
    outcome: "completed",
    completed: true,
    froze: false,
    boundaryMs: 30_100,
    hiddenToCommitMs: 200,
  });
  const showing = { type: "visibilitychange", t: 250, visibility: "visible" };
  for (const [what, change, expected] of [
    ["an earlier scene time", { put: { observedMs: 4 } }, "not observed within 30 s"],
    ["the baseline's own scene time", { put: { observedMs: 5 } }, "not observed within 30 s"],
    ["another session", { put: { scope: "other" } }, "not observed within 30 s"],
    ["an aborted keep", { transaction: { outcome: "abort" } }, "aborted"],
    ["never hidden", { lifecycle: [] }, "the page never reported hidden"],
    ["shown before the commit", { lifecycle: [hiding, showing] }, "completed after resume"],
    ["past the 30 s", { transaction: { end: 30_200 } }, "completed after 30 s, still hidden"],
    [
      "frozen without a keep",
      { transactions: [], lifecycle: [hiding, { type: "freeze", t: 150 }] },
      "suspended",
    ],
  ]) {
    const { outcome, completed } = keepOutcome("keepHandler", trial(change));
    assert.deepEqual([outcome, completed], [expected, false], what);
  }
  const early = trial({ transaction: { end: 90 } });
  reversed(() => keepOutcome("keepHandler", early), "hidden → the commit", 100, 90);
  assert.deepEqual(keepOutcome("keepDurable", { baselineMs: 5, storedMs: 9 }), {
    outcome: "durable after 1 s",
    completed: true,
  });
  for (const storedMs of [5, 4, null])
    assert.deepEqual(keepOutcome("keepDurable", { baselineMs: 5, storedMs }), {
      outcome: "not durable after 1 s",
      completed: false,
    });
  // Without its baseline a trial has no outcome.
  assert.throws(
    () => keepOutcome("keepDurable", { baselineMs: null, storedMs: 9 }),
    MissingEvidence,
  );
});

test("the first save counts only when its transaction completed, with the long tasks it met", () => {
  const plan = { store: "plans", scope: "s", length: 4 };
  const publish = { start: 20, end: 30, outcome: "complete", puts: [PUT, plan] };
  const save = (change, rest) =>
    firstSave(
      {
        // (a publish before the press, and one of a session alone, are not the first save)
        transactions: [
          { ...publish, start: 2, end: 3 },
          { ...publish, start: 12, end: 14, puts: [PUT] },
          { ...publish, ...change },
          { ...publish, start: 40, end: 60 },
        ],
        // (one long task ends at the press, one starts at the commit)
        longTasks: [
          { start: 5, duration: 5 },
          { start: 8, duration: 4 },
          { start: 25, duration: 70 },
          { start: 30, duration: 9 },
        ],
        ...rest,
      },
      10,
    );
  const saved = {
    ok: true,
    outcome: "complete",
    scope: "s",
    planScope: "s",
    startToCommitMs: 20,
    transactionMs: 10,
    planJsonLength: 4,
    longTasksMs: 74,
    longTaskMaxMs: 70,
    longTasksUnavailable: null,
  };
  assert.deepEqual(save({}), saved);
  // (with no other transaction before it)
  assert.deepEqual(save({}, { transactions: [publish], longTasks: [] }), {
    ...saved,
    longTasksMs: 0,
    longTaskMaxMs: null,
  });
  assert.deepEqual(save({}, { longTasks: null, longTasksUnavailable: "unsupported" }), {
    ...saved,
    longTasksMs: null,
    longTaskMaxMs: null,
    longTasksUnavailable: "unsupported",
  });
  assert.deepEqual(save({ outcome: "abort" }), {
    ok: false,
    outcome: "abort",
    reason: "the first save abort",
  });
  assert.deepEqual(save({ outcome: null, end: null }), {
    ok: false,
    outcome: null,
    reason: "the first save never ended",
  });
  assert.deepEqual(save({}, { transactions: [{ ...publish, puts: [PUT] }] }), {
    ok: false,
    reason: "no publish with a session and a plan record after Start",
  });
  reversed(() => save({ start: 31 }), "the first save's transaction", 31, 30);
});

test("a keys case passes by its outcome and without errors; one that is only recorded, without errors", () => {
  const shown = { value: "x", notice: "", entries: 2, dialog: "", pages: 0 };
  const item = { residual: "", error: "", errors: [], expect: shown, after: shown };
  const lost = { after: { ...shown, value: "" } };
  const others = Object.keys(shown).map((field) => ({ after: { ...shown, [field]: "other" } }));
  assert.equal(keysCasePassed(item), true);
  for (const wrong of [...others, { error: "x" }, { errors: ["x"] }])
    assert.equal(keysCasePassed({ ...item, ...wrong }), false, JSON.stringify(wrong));
  assert.equal(keysCasePassed({ ...item, ...lost, residual: "recorded only" }), true);
});

test("an engine Worker's start and each request's reply have their time once they came", () => {
  const photo = { url: "photo.worker.js", engine: false, constructed: 50, ready: 60 };
  const start = (ready, others = [photo]) =>
    workerStart({ workers: [...others, { engine: true, constructed: 100, ready }] });
  assert.equal(workerStart({ workers: [photo] }), null);
  assert.deepEqual(start(null), { constructedMs: 100, readyMs: null, startMs: null });
  for (const others of [[], [photo]])
    assert.deepEqual(start(150, others), { constructedMs: 100, readyMs: 150, startMs: 50 });
  reversed(() => start(90), "the engine Worker's start", 100, 90);
  // (the Worker's ready has no request, and the replies come in another order than the posts)
  const post = (id, at, op) => ({ dir: "post", at, id, op });
  const reply = (id, at) => ({ dir: "reply", at, id });
  const log = [reply(null, 1), post(1, 2, "prepare"), post(8, 3, "start"), post(9, 4, "answer")];
  log.push(post(null, 4, "ready"));
  assert.deepEqual(requestsOf([...log, reply(8, 5), reply(1, 6)]), [
    { op: "prepare", replyAt: 6 },
    { op: "start", replyAt: 5 },
    { op: "answer", replyAt: null },
  ]);
  reversed(() => requestsOf([...log, reply(9, 1)]), "answer's round trip", 4, 1);
});

test("a taps sample counts the taps sent in its window by their first delivery, and one off its point as outside", () => {
  // (the grid: each tap 2 px right of the last)
  const send = (id, sentMs) => ({ id, x: 8 + 2 * id, y: 10, sentMs });
  const delivery = (id, ts, t) => ({ id, t, ts, x: 8 + 2 * id, y: 10 });
  const records = {
    // (the fourth is never delivered, the fifth sent after the window)
    ledger: [send(1, 10), send(2, 25), send(3, 46), send(4, 62), send(5, 120)],
    deliveries: [
      delivery(1, 12, 15),
      delivery(1, 12, 90),
      delivery(2, 27, 47),
      delivery(3, 47, 52),
      delivery(5, 121, 123),
    ],
    window: { fromMs: 0, toMs: 100 },
  };
  assert.deepEqual(tapCounts(records), {
    sent: 4,
    sentInAll: 5,
    answered: 3,
    unanswered: 1,
    outside: 0,
    delay: { n: 3, median: 5, min: 3, max: 20 },
    within16: 2,
    cadence: { n: 4, median: 18.5, min: 15, max: 58 },
  });
  // (one tap, answered in the millisecond it was made)
  const first = { deliveries: [delivery(1, 12, 12)], window: { fromMs: 0, toMs: 20 } };
  const { delay } = tapCounts({ ...records, ...first });
  assert.deepEqual(delay, { n: 1, median: 0, min: 0, max: 0 });
  for (const change of [{ x: 40 }, { y: 40 }, { id: 9 }]) {
    const deliveries = [...records.deliveries, { ...delivery(4, 63, 64), ...change }];
    assert.equal(tapCounts({ ...records, deliveries }).outside, 1, JSON.stringify(change));
  }
  assert.equal(tapCounts({ ...records, deliveries: null }), null);
  assert.equal(tapCounts({ ...records, window: { fromMs: 100, toMs: 0 } }), null);
});

test("a sample's row holds its cell, what it ran on and its result", () => {
  const written = (run) => JSON.parse(JSON.stringify(sampleRow(structuredClone(run))));
  const cell = {
    scenario: "keepHandler",
    script: "CelebWorship",
    route: "source",
    backend: "main",
    engine: "pixel",
  };
  const battery = { level: 80, temperatureC: 31.5, acPowered: false };
  const played = { ok: true, turns: [{ settledMs: 20.5, settledBy: "row" }], errors: [] };
  const { hostPolicy, ...phone } = written({
    cell,
    sample: 2,
    build: { playerApp: null, commit: "0123abc" },
    version: "143.0.7499.52",
    battery,
    result: played,
  });
  assert.equal(typeof hostPolicy, "string");
  assert.deepEqual(phone, {
    ...cell,
    sample: 2,
    build: "dist/player-app",
    commit: "0123abc",
    version: "143.0.7499.52",
    battery,
    ok: true,
    result: played,
  });
  // (a first sample, on a desktop, that failed)
  const failed = { ok: false, error: "Error: lost", turns: [] };
  const desktop = {
    ...cell,
    scenario: "demo",
    script: "demo",
    backend: "worker",
    engine: "webkit",
  };
  const row = written({
    cell: desktop,
    sample: 0,
    build: { playerApp: "gate/instrumented", commit: null },
    version: "27.2",
    battery: null,
    result: failed,
  });
  assert.deepEqual(row, {
    ...desktop,
    sample: 0,
    build: "gate/instrumented",
    commit: null,
    version: "27.2",
    battery: null,
    hostPolicy,
    ok: false,
    result: failed,
  });
});
