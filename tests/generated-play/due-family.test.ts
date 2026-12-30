import assert from "node:assert/strict";
import baseTest from "node:test";

import { generateJavaScript } from "../../src/compiler/javascript/generate.js";
import { interactionDeadlineMs } from "../../src/runtime/actions/model.js";
import {
  type MediaCore,
  mediaSampleReaches,
  nextBlockMediaEvent,
} from "../../src/runtime/background/media.js";
import { createFreshGeneratedSession } from "../../src/runtime/chain/session.js";
import {
  recordObservation,
  validateObservation,
} from "../../src/runtime/operations/observe-time.js";
import { runtimeBlockWork } from "../../src/runtime/operations/timed-work.js";
import type { InterpreterEvent } from "../../src/runtime/events.js";
import { compileValidPlan } from "../helpers/compile-valid-plan.js";
import { apply, loadPlay } from "../helpers/expected-play/trace.js";
import { type DueCell, dueFamily } from "../helpers/generated-play/due-family.js";
import {
  type ComparedSession,
  type MediaProgressReport,
} from "../helpers/generated-play/generated-side.js";
import { playGenerated } from "../helpers/generated-play/generated-play.js";
import { PlayHost } from "../helpers/generated-play/fixtures.js";
import {
  type HostOperation,
  outcomeKind,
  Play,
  type PlayEnding,
  type PlayedSession,
} from "../helpers/generated-play/play.js";
import { chooseDueSample } from "../helpers/generated-play/sample-time.js";
import { waitingSide } from "../helpers/generated-waiting/waiting-side.js";
import { emittedBuild } from "../helpers/type-core/emitted-build.js";
import { skipping } from "../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

// The due step's family (plan 2 of #4448 and #4464): the generated tables played on generated code, then the sample
// rule's numeric rows on generated sessions, each with values written beforehand from the plan's expected results.

function says(events: readonly unknown[]): string[] {
  const texts: string[] = [];
  for (const event of events)
    if (typeof event === "object" && event !== null && "kind" in event && event.kind === "say")
      if ("text" in event && typeof event.text === "string") texts.push(event.text);
  return texts;
}

/** `cell` played on its generated code under the due clock (restored at every stop where asked): what it watches said. */
async function playCell(cell: DueCell, restoreAtStops = false) {
  const plan = compileValidPlan(cell.source);
  const events: InterpreterEvent[] = [];
  const samples: number[] = [];
  const due = { observations: 0, unresolved: 0, samples };
  const played = await playGenerated({
    plan,
    fresh: { seed: 7, ...(cell.persistent ? { persistentScriptStorage: true } : {}) },
    clock: "due",
    due,
    events,
    restoreAtStops,
    generate: (compiled) => generateJavaScript(compiled, { unadmitted: "stop" }),
    ...(cell.presses === undefined ? {} : { presses: cell.presses }),
    ...(cell.end === undefined ? {} : { end: cell.end }),
  });
  return { played, said: says(events).filter((text) => cell.watch.includes(text)), due };
}

/** Asserts that `cell`'s play gave its oracle's samples, says and ending; a cell that names no ending halts. */
async function checkCell(cell: DueCell, restoreAtStops = false): Promise<void> {
  const name = `${cell.table}:${cell.key.join("/")}${restoreAtStops ? " (restored)" : ""}`;
  const { played, said, due } = await playCell(cell, restoreAtStops);
  assert.deepEqual(due.samples, cell.samples, name);
  assert.equal(due.observations, cell.samples.length, name);
  assert.equal(due.unresolved, cell.unresolved, name);
  if (cell.tie === true) {
    // Blocks due at one time come in the runtime's order, all before the answer's say.
    assert.deepEqual(said.slice(0, -1).sort(), cell.says!.slice(0, -1).sort(), name);
    assert.equal(said.at(-1), cell.says!.at(-1), name);
  } else if (cell.says !== undefined) assert.deepEqual(said, cell.says, name);
  if (cell.ended !== undefined) assert.deepEqual([played.ended, played.answers], cell.ended, name);
  else assert.equal(played.ended, "halted", name);
}

// The products are the plan's cross reduced as the code rounds accepted: table 2 has no report × interval axis, table 4
// no host-step axis, and no cell asserts its report batch (the numeric rows do).
test("the due family's tables cover each cell of their reduced products once, by a fixture or a named impossibility", () => {
  for (const table of dueFamily()) {
    const product = table.axes.reduce<string[][]>(
      (keys, axis) => keys.flatMap((key) => axis.map((value) => [...key, value])),
      [[]],
    );
    const seen = new Map<string, number>();
    for (const { key } of [...table.cells, ...table.impossible])
      seen.set(key.join("/"), (seen.get(key.join("/")) ?? 0) + 1);
    const expected = new Set(product.map((key) => key.join("/")));
    for (const key of expected) assert.equal(seen.get(key), 1, `${table.name}: ${key}`);
    for (const key of seen.keys())
      assert.ok(expected.has(key), `${table.name}: ${key} is in no product`);
  }
});

for (const table of dueFamily())
  test(`under the due clock each cell of the "${table.name}" table samples, says and ends as its oracle gives`, async () => {
    for (const cell of table.cells) await checkCell(cell);
  });

/** Cells played also saved and restored at every stop: each source, held, parked and moved forms. */
const RESTORED = [
  "block source:timer/none/none",
  "block source:startCue/none/none",
  "block source:interiorCue/blockEarlier/after",
  "block source:finish/none/none",
  "media cursor:at/start/afterSeek/count",
  "media cursor:beforeEnd/interior/resumed/budget",
  "held time:sameWork/medium",
  "held time:laterWork/timer",
  "cutoffs:button/parkedAfterAWait/withinAccrued",
  "cutoffs:formSubmit/parkedUnderItsOwn/beforeCutoff",
];

test("the family's cells restored at every stop give their oracle's samples, says and ending", async () => {
  const cells = dueFamily().flatMap((table) => table.cells);
  for (const name of RESTORED) {
    const cell = cells.find(
      (candidate) => `${candidate.table}:${candidate.key.join("/")}` === name,
    );
    assert.ok(cell !== undefined, name);
    await checkCell(cell, true);
  }
});

// The sample rule's numeric rows: a generated session (in today's view, `waitingSide`) driven to the state of each row,
// then the due step's choice.

const START = 'playAudio async repeat "a.mp3" { at 0 ms { say "start", instant } }';

type Session = ComparedSession & PlayedSession & { readonly exportSave: () => string };

interface Row {
  readonly session: Session;
  readonly said: string[];
}

/** A generated session of `source`'s build from `fresh`, with `options`' random control, in today's view, and its save. */
function generated(
  source: string,
  fresh: Parameters<typeof createFreshGeneratedSession>[1],
  options?: Parameters<typeof createFreshGeneratedSession>[3],
): Session {
  const plan = compileValidPlan(source);
  const build = { ...emittedBuild(plan), plan };
  const session = createFreshGeneratedSession(build, fresh, undefined, options);
  return Object.assign(waitingSide(session, build), { exportSave: () => session.exportSave() });
}

function media(session: PlayedSession): MediaCore[] {
  return session
    .view()
    .backgroundActions.flatMap((action) => (action.kind === "media" ? [action.media] : []));
}

function drain(row: Row): void {
  while (row.session.view().runnable) row.said.push(...says(row.session.run().events));
}

function setup(source: string, durationsMs: readonly number[], persistent = true): Row {
  const row: Row = {
    session: generated(source, { seed: 1, persistentScriptStorage: persistent }),
    said: [],
  };
  drain(row);
  for (const durationMs of durationsMs) load(row, durationMs);
  return row;
}

function load(row: Row, durationMs: number): void {
  const medium = media(row.session).find(({ loaded }) => !loaded)!;
  const loaded = row.session.reportMediaLoad(medium.mediaId, { kind: "loaded", durationMs });
  assert.equal(outcomeKind(loaded.outcome), "accepted");
  drain(row);
}

/** Observes `atMs` with the 1× report of each running medium, or with the given progress, or with none. */
function observe(row: Row, atMs: number, progress?: readonly number[] | "none"): string {
  const reports =
    progress === "none"
      ? []
      : media(row.session)
          .filter(({ state, loaded }) => state === "running" && loaded)
          .map((item, index) => {
            const last = item.points.at(-1)!;
            return {
              mediaId: item.mediaId,
              segment: item.segment,
              progressMs: progress?.[index] ?? last.progressMs + (atMs - last.atMs),
            };
          });
  const result = row.session.observeTime(atMs, reports);
  row.said.push(...says(result.events));
  drain(row);
  return String(outcomeKind(result.outcome));
}

function answer(row: Row, payload: Readonly<Record<string, unknown>> = { kind: "activate" }): void {
  const action = row.session.view().foregroundAction!;
  const result = row.session.completeAction(
    {
      actionId: action.actionId,
      actionKind: action.kind,
      ...(action.kind === "interaction" ? { interactionKind: action.interactionKind } : {}),
      payload,
    },
    {},
  );
  assert.equal(outcomeKind(result.outcome), "completed");
  row.said.push(...says(result.events));
  drain(row);
}

/** The due step's choice for `row` within `boundMs`; a chosen sample is observed and the says it gave returned. */
function due(row: Row, boundMs = 60_000) {
  const { operation, unresolved } = chooseDueSample(row.session.view(), boundMs);
  if (operation === null) return { sampleMs: null, unresolved, said: [] };
  const before = row.said.length;
  const result = row.session.observeTime(operation.nowMs, operation.reports);
  assert.equal(outcomeKind(result.outcome), "observed");
  row.said.push(...says(result.events));
  drain(row);
  return {
    sampleMs: operation.nowMs,
    unresolved,
    said: row.said.slice(before),
    reports: operation.reports,
  };
}

// Adjacent doubles are written as a power of two apart: `EPSILON` in [1, 2), half of it below, 64 times it in [64, 128).
const EPSILON = Number.EPSILON;

function seekRow(anchorMs: number): Row {
  const row = setup(
    `let m = ${START}\nshowButton "Setup"\nm.position = 1 ms\nshowButton "Go", timeout: 2 ms\nexit`,
    [2],
  );
  observe(row, anchorMs, [0]);
  answer(row);
  return row;
}

function oneCue(cue: string, cutoffMs: number): Row {
  return setup(
    `let m = playAudio(file: "a.mp3", async: true, repeat: false, endAt: 2 ms) { ${cue} { say "cue", instant } }\nlet clicked = showButton "Go", timeout: ${cutoffMs} ms\nexit`,
    [10_000],
  );
}

function heldResume(): Row {
  const row = setup(
    `let m = playAudio async "a.mp3" { at 1 ms { say "cue", instant } }\nm.pause()\nshowPermanentButton "A" {\n  save 1 as "one"\n  m.resume()\n  save 2 as "two"\n}\nshowPermanentButton "B" { say "B", instant }\nshowButton "Go", timeout: 1000 ms\nexit`,
    [1000],
  );
  row.session.pressPermanentButton(1);
  drain(row);
  row.session.pressPermanentButton(2);
  return row;
}

function passLimitRow(budget: string, partial: boolean): Row {
  const row = setup(
    `playAudio(file: "a.mp3", async: true, repeat: ${budget}) { finish { say "finish", instant } }\nplayAudio async "b.mp3"\nshowButton "Go", timeout: 3 ms\nexit`,
    [1e-16, 10_000],
    false,
  );
  if (partial) {
    const [target] = media(row.session);
    const outcome = row.session.observeTime(0.5, [
      { mediaId: target!.mediaId, segment: target!.segment, progressMs: 1 },
    ]);
    assert.equal(outcomeKind(outcome.outcome), "observed");
    drain(row);
  }
  return row;
}

/** Each row: its state, the due step's expected sample and unresolved count, and the says the sample must give. */
const ROWS: Record<
  string,
  () => readonly [ReturnType<typeof due>, number | null, number, readonly string[]]
> = {
  stalledSeek: () => [due(seekRow(0.25)), 2, 0, ["start"]],
  stalledSeekBelowTheCutoff: () => {
    const row = seekRow(2 * EPSILON);
    const go = row.session.view().foregroundAction;
    assert.ok(go?.kind === "interaction");
    assert.equal(interactionDeadlineMs(go), 2 + 2 * EPSILON);
    return [due(row), 2, 0, ["start"]];
  },
  stalledSeekAtTheBound: () => [due(seekRow(0.25), 2), 2, 0, ["start"]],
  singletonWindow: () => {
    const row = setup(
      `let m = ${START}\nshowButton "Setup"\nm.position = 1 ms\nshowButton "Go", timeout: 2 ms\nexit`,
      [2],
    );
    observe(row, 0.25, "none");
    answer(row);
    observe(row, 2 - EPSILON, "none");
    return [due(row, 2), 2, 0, ["start"]];
  },
  roundedCrossing: () => {
    const row = oneCue("at 1 ms", 3);
    observe(row, 0.2500000000000001, [0.25]);
    return [due(row), 2, 0, ["cue"]];
  },
  publishedArrival: () => {
    const row = oneCue("at 1 ms", 2);
    observe(row, 0.75, [2]);
    return [due(row), 1, 0, ["cue"]];
  },
  exactEndpoint: () => {
    const row = setup(
      'playAudio async "a.mp3" { beforeEnd 1 ms { say "cue", instant } }\nshowButton "Go", timeout: 3 ms\nexit',
      [1.5],
    );
    return [due(row), 1, 0, ["cue"]];
  },
  independentTimer: () => {
    const row: Row = {
      session: generated(
        `timer async 1 ms { say "timer", instant }\nshowButton "Setup"\nlet m = playAudio(file: "a.mp3", async: true, repeat: true, endAt: 2 ms) { at 0 ms { say "start", instant } }\nlet clicked = showButton "Go", timeout: 10 ms\nexit`,
        { seed: 1 },
      ),
      said: [],
    };
    drain(row);
    observe(row, 0.75, "none");
    answer(row);
    load(row, 10_000);
    return [due(row), 0.75 + EPSILON / 2, 0, ["start"]];
  },
  stallAfterWrap: () => {
    const row = setup(`${START}\nshowButton "Setup"\nshowButton "Go", timeout: 1 ms\nexit`, [4]);
    observe(row, 4 * EPSILON, [0]);
    answer(row);
    observe(row, 1, [4]);
    return [due(row), 1 + 3 * EPSILON, 0, ["start"]];
  },
  longStall: () => {
    const row = setup(`${START}\nshowButton "Go", timeout: 3 ms\nexit`, [2 ** 52]);
    observe(row, 1, [2 ** 52]);
    return [due(row), 1.5 + EPSILON, 0, ["start"]];
  },
  heldFractionalArrival: () => {
    const row = heldResume();
    observe(row, 100.25, "none");
    answer(row, { kind: "stored" });
    const sample = due(row);
    answer(row, { kind: "stored" });
    assert.ok(row.said.includes("cue"));
    return [sample, 100.25 + 64 * EPSILON, 0, []];
  },
  heldBelowTheHighWaterMark: () => {
    const row = heldResume();
    observe(row, 100, "none");
    answer(row, { kind: "stored" });
    const sample = due(row);
    answer(row, { kind: "stored" });
    assert.ok(row.said.includes("cue"));
    return [sample, 100 + 64 * EPSILON, 0, []];
  },
  alternatingConfirmation: () => {
    const row = setup(`${START}\nshowButton "Go", timeout: 3 ms\nexit`, [1.75]);
    observe(row, 0.25, [1]);
    observe(row, 1.25 - 3 * EPSILON, "none");
    return [due(row, 1.25 + 5 * EPSILON), 1.25 - 2 * EPSILON, 0, ["start"]];
  },
  clippedAlternatingConfirmation: () => {
    const row = setup(`${START}\nshowButton "Go", timeout: 3 ms\nexit`, [1.75]);
    observe(row, 0.25, [1]);
    observe(row, 1.25, "none");
    return [due(row, 1.25 + 5 * EPSILON), null, 1, []];
  },
  progressAtTheHostLimit: () => {
    const row = setup(`${START}\nshowButton "Go", timeout: 3 ms\nexit`, [Number.MAX_SAFE_INTEGER]);
    observe(row, 1, [Number.MAX_SAFE_INTEGER]);
    return [due(row), null, 0, []];
  },
  overflowFromAnotherMedium: () => {
    const row = setup(
      'playAudio async repeat "wide.mp3"\nplayAudio async "other.mp3"\ntimer async 2 ms { say "timer", instant }\nshowButton "Go", timeout: 3 ms\nexit',
      [Number.MAX_SAFE_INTEGER, 10_000],
    );
    observe(row, 1, [Number.MAX_SAFE_INTEGER, 1]);
    return [due(row), null, 0, []];
  },
  twoRunningMedia: () => {
    const row = setup(
      'playAudio async "a.mp3" { at 2 s { say "cue", instant } }\nplayAudio async "b.mp3"\nshowButton "Go", timeout: 3 s\nexit',
      [10_000, 10_000],
    );
    const sample = due(row);
    assert.equal(sample.reports?.length, 2);
    return [sample, 2000, 0, ["cue"]];
  },
  passLimit: () => [due(passLimitRow("1 ms", false)), null, 1, []],
  passLimitAfterAReport: () => [due(passLimitRow("2 ms", true)), null, 1, []],
  // A timer due beside such a medium is withheld too, and counted as one more window (#4487).
  passLimitBesideATimer: () => {
    const row = setup(
      'playAudio(file: "a.mp3", async: true, repeat: 1 ms) { finish { say "finish", instant } }\ntimer async 1 ms { say "timer", instant }\nshowButton "Go", timeout: 3 ms\nexit',
      [1e-16],
      false,
    );
    return [due(row), null, 2, []];
  },
  passLimitAfterASeek: () => {
    const row = setup(
      'let m = playAudio(file: "a.mp3", async: true, repeat: 1 ms) { finish { say "finish", instant } }\nshowButton "Setup"\nm.position = 0 ms\nplayAudio async "b.mp3"\nshowButton "Go", timeout: 3 ms\nexit',
      [1e-16],
      false,
    );
    observe(row, 1, [0.75]);
    answer(row);
    load(row, 10_000);
    return [due(row), null, 1, []];
  },
  passLimitOverTheRange: () => {
    const row = setup(
      'playAudio(file: "a.mp3", async: true, startAt: 1 ms, repeat: 3 ms) { finish { say "finish", instant } }\nplayAudio async "b.mp3"\nshowButton "Go", timeout: 4 ms\nexit',
      [1 + EPSILON, 10_000],
      false,
    );
    return [due(row), null, 1, []];
  },
  millionPassFinish: () => {
    const row = setup(
      'playAudio(file: "a.mp3", async: true, repeat: 1000000 times) { finish { say "finish", instant } }\nshowButton "Go", timeout: 11000000 ms\nexit',
      [10],
    );
    return [due(row, 20_000_000), 10_000_000, 0, ["finish"]];
  },
  millionPassFinishOnOneDeadline: () => {
    const row = setup(
      'playAudio(file: "a.mp3", async: true, repeat: 1000000 times) { finish { say "finish", instant } }\nshowButton "Go", timeout: 11000000 ms\nexit',
      [0.0000005],
    );
    return [due(row), 1, 0, ["finish"]];
  },
  publishedFinish: () => {
    const row = setup(
      'playAudio(file: "a.mp3", async: true, repeat: 2 times) { finish { say "finish", instant } }\nshowButton "Go", timeout: 2 ms\nexit',
      [1],
    );
    observe(row, 0.75, [4]);
    return [due(row), 1, 0, ["finish"]];
  },
  publishedDepartureBehindItsWrap: () => {
    const row = setup(
      `${START}\nshowPermanentButton "A" { save 1 as "one" }\nshowPermanentButton "B" { say "queued", instant }\nshowButton "Go", timeout: 3 ms\nexit`,
      [0.75],
    );
    observe(row, 0.25);
    row.session.pressPermanentButton(1);
    drain(row);
    row.session.pressPermanentButton(2);
    observe(row, 0.75);
    observe(row, 0.875);
    const sample = due(row);
    answer(row, { kind: "stored" });
    assert.deepEqual(row.said.slice(-2), ["queued", "start"]);
    return [sample, 1, 0, []];
  },
  publishedWrapBeforeItsDeparture: () => {
    const row = setup(`${START}\nshowButton "Go", timeout: 3 ms\nexit`, [0.75]);
    observe(row, 0.75, [0.75]);
    return [due(row), 1, 0, ["start"]];
  },
  coveredCueHeldAcrossACompletion: () => {
    const row = setup(
      'playAudio async "a.mp3" { at 1 ms { say "cue", instant } }\nshowPermanentButton "A" {\n  save 1 as "one"\n  save 2 as "two"\n}\nshowPermanentButton "B" { say "B", instant }\ntimer async 2 ms { say "timer", instant }\nshowButton "Go", timeout: 1000 ms\nexit',
      [10_000],
    );
    row.session.pressPermanentButton(1);
    drain(row);
    row.session.pressPermanentButton(2);
    observe(row, 1);
    answer(row, { kind: "stored" });
    return [due(row), 2, 0, []];
  },
};

test("the sample rule's numeric rows sample where the plan's expected results say, and the sample reaches its block", () => {
  for (const [name, row] of Object.entries(ROWS)) {
    const [sample, sampleMs, unresolved, said] = row();
    assert.equal(sample.sampleMs, sampleMs, name);
    assert.equal(sample.unresolved, unresolved, name);
    assert.deepEqual(sample.said, said, name);
  }
});

/** `side` played under the due clock to its end, as `playGenerated` plays one, answering `first`. */
function playSide(side: Session): PlayEnding {
  const host = new PlayHost();
  const play = new Play(side, host, "first", { answers: 10, sceneTimeMs: 60_000 }, "due");
  let operation: HostOperation | PlayEnding = play.first();
  while (typeof operation !== "string") {
    const done = apply(side, operation, host);
    // EVIDENCE: invariant: `waitingSide` gives each event in today's shape (`InstructionOwners.event`).
    operation = play.next(operation, done.outcome, done.events as readonly InterpreterEvent[]);
  }
  return operation;
}

test("the play sends the due step's own 1× batch: a plain medium is reported past its end, not clamped", () => {
  const side = generated(
    'playAudio async "a.mp3"\ntimer async 12 s { say "timer", instant }\nlet a = askText "?"\nsay "got", instant\nexit',
    { seed: 7 },
  );
  const sent: Array<readonly [number, readonly MediaProgressReport[]]> = [];
  const ended = playSide({
    ...side,
    observeTime: (nowMs, reports) => {
      sent.push([nowMs, reports]);
      return side.observeTime(nowMs, reports);
    },
  });
  assert.equal(ended, "halted");
  assert.deepEqual(
    sent[0]?.[1].map(({ progressMs }) => progressMs),
    [12_000],
  );
});

test("the play counts a window it has no sample for: a silent repeat at the pass limit", () => {
  const row = passLimitRow("1 ms", false);
  const play = new Play(
    row.session,
    new PlayHost(),
    "first",
    { answers: 10, sceneTimeMs: 60_000 },
    "due",
  );
  const next = play.next({ kind: "run" }, null, []);
  assert.equal(typeof next === "object" && next.kind, "completeAction");
  assert.equal(play.dueUnresolved, 1);
  assert.equal(play.dueObservations, 0);
});

test("the play sends no due sample while a random draw is pending, which the host would refuse", () => {
  const session = generated(
    'let t = timer(duration: (1..=2) s, async: true, repeat: true)\ntimer async 6 s { say "late", instant }\nlet answer = askChoice "A", "B"\nexit',
    { seed: 1 },
    { randomControl: { filter: { kinds: ["timerRepeat"] }, mayPause: true } },
  );
  session.run();
  session.observeTime(5000, []);
  assert.notEqual(session.view().randomDraw, null);
  const play = new Play(
    session,
    new PlayHost(),
    "first",
    { answers: 10, sceneTimeMs: 60_000 },
    "due",
  );
  const next = play.next({ kind: "run" }, null, []);
  assert.equal(typeof next === "object" && next.kind, "completeAction");
  assert.equal(play.dueObservations, 0);
});

test("the read and the sample check change no record, view or save", () => {
  const row = setup(`${START}\nshowButton "Go", timeout: 3 ms\nexit`, [2]);
  observe(row, 0.25, [0]);
  const before = {
    view: structuredClone(row.session.view()),
    record: structuredClone(row.session.state()),
    save: row.session.exportSave(),
  };
  const [work] = runtimeBlockWork(row.session.view());
  assert.ok(work?.kind === "media" && work.read.kind === "block");
  const frozen = Object.freeze(structuredClone(work.media));
  const read = nextBlockMediaEvent(frozen);
  assert.ok(read?.kind === "block");
  assert.equal(mediaSampleReaches(frozen, read, 2, 1.75), true);
  assert.deepEqual(row.session.view(), before.view);
  assert.deepEqual(row.session.state(), before.record);
  assert.equal(row.session.exportSave(), before.save);
});

test("an observation's refusals keep their order: a pending draw first, then the time, then the reports", async () => {
  const source =
    'let t = timer(duration: (1..=2) s, async: true, repeat: true)\nlet answer = askChoice "A", "B"\nwait 10 s\nexit';
  const plan = compileValidPlan(source);
  const paused = createFreshGeneratedSession(emittedBuild(plan), { seed: 1 }, undefined, {
    randomControl: { filter: { kinds: ["timerRepeat"] }, mayPause: true },
  });
  paused.run();
  paused.observeTime(5000);
  const batch = [{ mediaId: 1, segment: 0, progressMs: 2 ** 53 }];
  const waiting = compileValidPlan('showButton "Go"\nexit');
  const unpaused = createFreshGeneratedSession(
    await loadPlay(waiting, generateJavaScript(waiting, { unadmitted: "stop" })),
    { seed: 1 },
  );
  unpaused.run();
  for (const [time, reports, message] of [
    [-1, [], /Time observation must be/],
    [9000, batch, /Media progress reports must be/],
  ] as const) {
    assert.equal(paused.observeTime(time, reports).outcome.kind, "randomDrawPending");
    const recorded = structuredClone(paused.inspectState().state);
    assert.equal(recordObservation(recorded, time, reports)?.kind, "randomDrawPending");
    const refused = unpaused.observeTime(time, reports).outcome;
    assert.equal(refused.kind, "invalidObservation");
    assert.match("message" in refused ? refused.message : "", message);
    assert.equal(validateObservation(time, reports).kind, "invalidObservation");
  }
});
