import assert from "node:assert/strict";
import { testPlace } from "../../helpers/resume-place.js";
import { readFileSync } from "node:fs";

import type { InstructionPlan } from "../../../src/plan/model.js";
import { loadBuild } from "../../../src/runtime/chain/build.js";
import {
  createFreshGeneratedSession,
  restoreGeneratedSession,
} from "../../../src/runtime/chain/session.js";
import type { GeneratedLibrary } from "../../../src/runtime/entries/library.js";
import type { StorageWriteConstant } from "../../../src/runtime/entries/storage.js";
import type { RuntimeScriptStorageEntrySnapshot } from "../../../src/runtime/host-data/script-storage.js";
import type { FreshRuntimeOptions } from "../../../src/runtime/snapshot/state.js";
import type {
  SerializableRuntimeObject,
  SerializableRuntimeValue,
} from "../../../src/values/value-shapes.js";
import { compileValidPlan } from "../../helpers/compile-valid-plan.js";
import type { PlayClock, PlayPolicy } from "../../helpers/generated-play/play.js";
import { projectEvents } from "../../helpers/generated-play/record.js";
import { expectedTest, playFixture } from "../../helpers/expected-play/expected-play.js";
import {
  FIXTURE_COMPILE_OPTIONS,
  waitingFixture,
} from "../../helpers/generated-waiting/waiting-side.js";
import { FRESH_STATE, sameOrdered, stopIs } from "./stop-state.js";

// Script storage in a session of generated code: loads with their defaults and repairs, saves and deletes that wait
// for the host when storage is persistent, stored values a session starts with and edits from outside, played as their
// rows state or stated by hand, over the `storage` fixtures in `tests/helpers/generated-waiting/modules/`.

const test = expectedTest(import.meta.url);
const LOCAL: FreshRuntimeOptions = { seed: 7 };
const PERSISTENT: FreshRuntimeOptions = { seed: 7, persistentScriptStorage: true };

/**
 * A play: its fixture, its session's options, which answers a record run gives (`play`, `clock`), and how it ends; the
 * warnings its fixture compiles with, by code in compiler order, are stated apart from its row.
 */
interface StoragePlay {
  readonly name: string;
  readonly fresh: FreshRuntimeOptions;
  readonly play: PlayPolicy;
  readonly ended: "halted" | "failed";
  readonly clock?: PlayClock;
  readonly warnings?: readonly string[];
}

/** Script storage of `entries`, in their order. */
const stored = (
  entries: Record<string, SerializableRuntimeValue>,
): RuntimeScriptStorageEntrySnapshot[] =>
  Object.entries(entries).map(([key, value]) => ({ key, value }));

/** A stored object of `properties`, in their order. */
const settings = (
  properties: Record<string, SerializableRuntimeValue>,
): SerializableRuntimeObject => ({
  kind: "object",
  properties: Object.entries(properties).map(([name, value]) => ({ name, value })),
});
/** The plays besides the fixtures' default plays (`fixture-plays.test.ts`). */
const PLAYS: readonly StoragePlay[] = [
  { name: "storage", fresh: LOCAL, play: "first", ended: "halted" },
  { name: "storage", fresh: PERSISTENT, play: "last", ended: "halted" },
  // A wall clock's ticks while a write waits for the host, which holds catch-up as today's does.
  {
    name: "storage",
    fresh: PERSISTENT,
    play: "first",
    ended: "halted",
    clock: { ticksMs: [0, 400, 1000, 2500] },
  },
  {
    name: "storage",
    fresh: { ...PERSISTENT, scriptStorage: stored({ count: "many", name: "Ada" }) },
    play: "first",
    ended: "halted",
  },
  {
    name: "storage",
    fresh: { ...LOCAL, scriptStorage: stored({ count: 4, name: 1 }) },
    play: "last",
    ended: "halted",
  },
  { name: "storage-default-waits", fresh: PERSISTENT, play: "last", ended: "halted" },
  {
    name: "storage-default-waits",
    fresh: { ...PERSISTENT, scriptStorage: stored({ level: 3, other: 4 }) },
    play: "first",
    ended: "halted",
  },
  {
    name: "storage-default-waits",
    fresh: { ...LOCAL, scriptStorage: stored({ level: "x", other: 1.5 }) },
    play: "first",
    ended: "halted",
  },
  { name: "storage-function", fresh: LOCAL, play: "first", ended: "halted", warnings: ["TSV078"] },
  {
    name: "storage-function",
    fresh: PERSISTENT,
    play: "last",
    ended: "halted",
    warnings: ["TSV078"],
  },
  { name: "storage-repair", fresh: LOCAL, play: "first", ended: "halted" },
  {
    name: "storage-repair",
    fresh: { ...LOCAL, scriptStorage: stored({ settings: settings({ volume: 3 }) }) },
    play: "first",
    ended: "halted",
  },
  {
    name: "storage-repair",
    fresh: {
      ...LOCAL,
      scriptStorage: stored({ settings: settings({ volume: "loud", theme: "blue" }) }),
    },
    play: "first",
    ended: "halted",
  },
  {
    name: "storage-repair",
    fresh: { ...PERSISTENT, scriptStorage: stored({ settings: "x" }) },
    play: "first",
    ended: "halted",
  },
  {
    name: "storage-faults",
    fresh: { ...LOCAL, scriptStorage: stored({ mode: 0, count: 3 }) },
    play: "first",
    ended: "halted",
    warnings: ["TSV078", "TSV041"],
  },
  {
    name: "storage-faults",
    fresh: { ...LOCAL, scriptStorage: stored({ mode: 1, which: "k", k: 5 }) },
    play: "first",
    ended: "failed",
    warnings: ["TSV078", "TSV041"],
  },
  {
    name: "storage-faults",
    fresh: { ...PERSISTENT, scriptStorage: stored({ mode: 2, which: "k", k: "text" }) },
    play: "first",
    ended: "failed",
    warnings: ["TSV078", "TSV041"],
  },
  {
    name: "storage-faults",
    fresh: { ...LOCAL, scriptStorage: stored({ which: "k", k: "text", count: "bad" }) },
    play: "first",
    ended: "failed",
    warnings: ["TSV078", "TSV041"],
  },
];

const warnedPlans = new Map<string, InstructionPlan>();

/** Single-file fixture `name`'s plan, with exactly `warnings` as its diagnostics; compiled once per both. */
function warnedPlan(name: string, warnings: readonly string[]): InstructionPlan {
  const key = JSON.stringify([name, warnings]);
  const plan =
    warnedPlans.get(key) ??
    compileValidPlan(
      readFileSync(`tests/helpers/generated-waiting/modules/${name}.tease`, "utf8"),
      FIXTURE_COMPILE_OPTIONS,
      warnings,
    );
  warnedPlans.set(key, plan);
  return plan;
}

test("each storage fixture plays as its row states, plainly and saved, restored and forked at every stop", async () => {
  for (const { name, fresh, play, ended, clock, warnings } of PLAYS) {
    const played = await playFixture(name, {
      fresh,
      record: { policy: play, answers: 10, ...(clock === undefined ? {} : { clock }) },
      continued: true,
      ...(warnings === undefined ? {} : { plan: warnedPlan(name, warnings) }),
    });
    assert.equal(played.ending, ended, `${name} ${JSON.stringify(fresh)} ${String(play)}`);
  }
});

/** The event an edit from outside publishes, at scene time 0. */
const editEvent = (sequence: number, key: string, operation: "set" | "delete") => ({
  kind: "scriptStorageEdited",
  sequence,
  key,
  operation,
  currentSessionTimeMs: 0,
  observedSessionTimeMs: 0,
});

test("an edit from outside, at every stop of a session that saves and restores there, gives its stated outcome, event and storage", async () => {
  const fixture = await waitingFixture("storage");
  const build = loadBuild(fixture.table, fixture.program);
  let session = createFreshGeneratedSession(build, PERSISTENT);
  const refused = { kind: "invalidEdit", message: "A storage edit must be { key, value }." };
  // The fresh start, then malformed edits before the first run: each refused, changing nothing.
  let stop = stopIs(
    "the start",
    session,
    { state: FRESH_STATE, globals: [] },
    { scriptStoragePersistent: true },
  );
  for (const shape of [
    { key: "a" },
    { key: "a", value: 1, extra: 2 },
    { key: "a", value: Number.NaN },
  ]) {
    const label = JSON.stringify(shape);
    const before = session.inspectState();
    const done = session.applyExternalStorageEdit(shape);
    sameOrdered(label, [refused, []], [done.outcome, done.events]);
    assert.deepEqual(session.inspectState(), before, label);
    stopIs(label, session, stop, {});
  }
  // One edit at each stop, in turn: before the first run, at each pending write, after each settlement, at the end;
  // then the stop's own operation, its writes answered stored, then failed: its outcome, events and the stop after it.
  const count = (value: number) => ({ key: "count", value });
  const name = { key: "name", value: "Bo" };
  /** A span on one line of the fixture, `length` characters from its start. */
  const line = (offset: number, at: number, length: number) => ({
    start: { offset, line: at, column: 0 },
    end: { offset: offset + length, line: at, column: length },
  });
  const write = (sequence: number, actionId: number, place: number, value: number | null) => ({
    kind: "actionRequested",
    sequence,
    action: {
      kind: "storageWrite",
      actionId,
      place,
      createdAtMs: 0,
      key: "count",
      value,
      requestEventSequence: sequence,
    },
    span: actionId === 1 ? line(45, 1, 25) : line(129, 4, 14),
  });
  /** Write `actionId`'s settlement, `outcome`, at event `sequence`: the answer's outcome and its event. */
  const written = (
    actionId: number,
    place: number,
    requested: number,
    sequence: number,
    outcome: string,
  ) => {
    const settlement = {
      actionId,
      actionKind: "storageWrite",
      settlementKind: "completed",
      outcome,
      key: "count",
      place,
      requestEventSequence: requested,
      completionEventSequence: sequence,
      completedAtMs: 0,
    };
    return {
      outcome: { kind: "completed", settlement },
      event: {
        kind: "actionCompleted",
        sequence,
        settlement,
        span: actionId === 1 ? line(45, 1, 25) : line(129, 4, 14),
      },
    };
  };
  const said = (sequence: number, text: string, at: ReturnType<typeof line>) => ({
    kind: "say",
    presentation: {
      kind: "bubble",
      position: null,
      align: null,
      font: null,
      color: null,
      background: null,
    },
    sequence,
    speaker: null,
    content: {
      kind: "messageMarkup",
      blocks: [{ kind: "paragraph", lines: [{ text, spans: [], ending: "" }] }],
      visibleText: text,
    },
    text,
    span: at,
  });
  const stored = written(1, 3, 2, 3, "stored");
  const failed = written(2, 9, 6, 8, "failed");
  const writing = (actionId: number, place: number, value: number | null, sequence: number) => ({
    kind: "storageWrite",
    actionId,
    place,
    createdAtMs: 0,
    key: "count",
    value,
    requestEventSequence: sequence,
  });
  // Per stop: the edit, its outcome, events and the state's fields it changes; then the stop's own operation and its
  // outcome, events and the state's fields that changes.
  const steps: readonly (readonly [
    unknown,
    Readonly<Record<string, unknown>> & { readonly kind: string },
    readonly unknown[],
    Readonly<Record<string, unknown>>,
    string | null,
    {
      readonly outcome: unknown;
      readonly events: readonly unknown[];
      readonly changes: Readonly<Record<string, unknown>>;
    } | null,
  ])[] = [
    [
      count(41),
      { kind: "applied", key: "count", operation: "set" },
      [editEvent(1, "count", "set")],
      { nextEventSequence: 2, scriptStorage: [count(41)] },
      "run",
      {
        outcome: null,
        events: [write(2, 1, 3, 42)],
        changes: {
          nextEventSequence: 3,
          foregroundAction: writing(1, 3, 42, 2),
          nextActionId: 2,
          status: "waiting",
        },
      },
    ],
    [
      name,
      { kind: "storageWritePending", actionId: 1 },
      [],
      {},
      "stored",
      {
        outcome: stored.outcome,
        events: [stored.event],
        changes: {
          nextEventSequence: 4,
          foregroundAction: null,
          lastSettlement: stored.outcome.settlement,
          scriptStorage: [count(42)],
          status: "running",
        },
      },
    ],
    [
      name,
      { kind: "applied", key: "name", operation: "set" },
      [editEvent(4, "name", "set")],
      { nextEventSequence: 5, scriptStorage: [count(42), name] },
      "run",
      {
        outcome: null,
        events: [said(5, "Bo", line(111, 3, 17)), write(6, 2, 9, null)],
        changes: {
          nextEventSequence: 7,
          foregroundAction: writing(2, 9, null, 6),
          nextActionId: 3,
          status: "waiting",
        },
      },
    ],
    [
      { key: 3, value: 1 },
      { kind: "invalidEdit", message: "A storage edit's key must be a string." },
      [],
      {},
      "failed",
      {
        outcome: failed.outcome,
        events: [
          {
            kind: "developerWarning",
            sequence: 7,
            severity: "warning",
            code: "TSW014",
            message: 'delete could not persist "count", so the previous value is kept.',
            span: line(129, 4, 14),
          },
          failed.event,
        ],
        changes: {
          nextEventSequence: 9,
          foregroundAction: null,
          lastSettlement: failed.outcome.settlement,
          status: "running",
        },
      },
    ],
    [
      { key: "count", value: null },
      { kind: "applied", key: "count", operation: "delete" },
      [editEvent(9, "count", "delete")],
      { nextEventSequence: 10, scriptStorage: [name] },
      "run",
      {
        outcome: null,
        events: [
          said(10, "-1", line(181, 6, 17)),
          { kind: "exit", sequence: 11, span: line(199, 7, 4) },
        ],
        changes: { nextEventSequence: 12, status: "halted" },
      },
    ],
    [{ key: "x", value: 1 }, { kind: "invalidState", status: "halted" }, [], {}, null, null],
  ];
  for (const [edit, outcome, events, changes, then, after] of steps) {
    const label = JSON.stringify(edit);
    const before = session.inspectState();
    const done = session.applyExternalStorageEdit(edit);
    sameOrdered(label, [outcome, events], [done.outcome, done.events]);
    // An edit not applied, refused or waiting for a write, changes nothing, its call frames included.
    if (outcome.kind !== "applied") assert.deepEqual(session.inspectState(), before, label);
    const edited = stopIs(label, session, stop, changes);
    stop = edited;
    if (session.view().status !== "ready")
      session = restoreGeneratedSession(build, session.exportSave());
    if (then === null || after === null) continue;
    const ran =
      then === "run"
        ? { ...session.run(), outcome: null }
        : (() => {
            const action = session.view().foregroundAction;
            assert.equal(action?.kind, "storageWrite", label);
            return session.completeAction({
              actionId: action.actionId,
              actionKind: "storageWrite",
              payload: { kind: then },
            });
          })();
    sameOrdered(
      label,
      { outcome: after.outcome, events: after.events },
      { outcome: ran.outcome, events: ran.events },
    );
    stop = stopIs(label, session, edited, after.changes);
  }
  assert.equal(session.view().status, "halted");
});

/** A session of `name`'s build with `fresh`, run to its first stop. */
async function stoppedAt(name: string, fresh: FreshRuntimeOptions) {
  const fixture = await waitingFixture(name);
  const build = loadBuild(fixture.table, fixture.program);
  const running = createFreshGeneratedSession(build, fresh);
  running.run();
  return { build, running };
}

test("a save holds stored values, a pending write and its settlement", async () => {
  const { build, running } = await stoppedAt("storage", {
    ...PERSISTENT,
    scriptStorage: stored({ alpha: 1, name: "Ada" }),
  });
  const pending = running.exportSave();
  assert.deepEqual(JSON.parse(pending).state.foregroundAction, {
    kind: "storageWrite",
    actionId: 1,
    place: 3,
    createdAtMs: 0,
    key: "count",
    value: 1,
    requestEventSequence: 1,
  });
  const action = running.view().foregroundAction!;
  running.completeAction({
    actionId: action.actionId,
    actionKind: "storageWrite",
    payload: { kind: "stored" },
  });
  const settled = running.exportSave();
  assert.equal(restoreGeneratedSession(build, settled).exportSave(), settled);
});

test("a write's constant names its own await, and a delete gives no value: anything else is a defect that ends the session", async () => {
  const fixture = await waitingFixture("storage");
  for (const [change, message] of [
    [
      (constant: StorageWriteConstant): StorageWriteConstant => ({
        ...constant,
        resume: testPlace(9),
      }),
      /names the resume place 9, not its own await/,
    ],
    [
      (constant: StorageWriteConstant): StorageWriteConstant => ({ ...constant, value: null }),
      /A delete takes no value/,
    ],
  ] as const) {
    const build = loadBuild(fixture.table, (rt: GeneratedLibrary) =>
      fixture.program({
        ...rt,
        storageWrite: (constant, place, value, key) =>
          rt.storageWrite(change(constant), place, value, key),
      }),
    );
    const running = createFreshGeneratedSession(build, PERSISTENT);
    assert.throws(() => running.run(), message);
    assert.throws(() => running.view(), /ended when one of its operations threw/);
  }
});

test("the projection keeps a storage write's owner: one owned by another instruction differs", () => {
  const request = (owningInstruction: number) => ({
    kind: "actionRequested",
    sequence: 1,
    action: {
      kind: "storageWrite",
      actionId: 1,
      owningInstruction,
      continuationInstruction: owningInstruction + 1,
      ownerCallFrameId: null,
      scopeDepth: 0,
      loopDepth: 0,
      createdAtMs: 0,
      key: "k",
      value: 1,
      requestEventSequence: 1,
    },
  });
  assert.notDeepEqual(projectEvents([request(1)]), projectEvents([request(4)]));
});

test("the saved values a host reads are a copy: the session keeps its own (ADR 0025 §4)", async () => {
  const { running } = await stoppedAt("storage-default-waits", {
    ...LOCAL,
    scriptStorage: stored({ other: { kind: "list", items: [1] } }),
  });
  const [entry] = running.savedValues();
  assert.deepEqual(entry, { key: "other", value: { kind: "list", items: [1] } });
  const value = entry?.value;
  assert.ok(typeof value === "object" && value !== null && value.kind === "list");
  assert.throws(() => Object.assign(value.items, [99]), TypeError);
  assert.deepEqual(running.savedValues(), [entry]);
});

test("a fork's storage is its own: an edit of one leaves the other as it was", async () => {
  // Stopped at the ask in the first load's default.
  const { running } = await stoppedAt("storage-default-waits", {
    ...LOCAL,
    scriptStorage: stored({ other: 1 }),
  });
  const fork = running.fork();
  assert.equal(fork.applyExternalStorageEdit({ key: "other", value: 9 }).outcome.kind, "applied");
  assert.deepEqual(running.inspectState().state.scriptStorage, [{ key: "other", value: 1 }]);
  assert.deepEqual(fork.inspectState().state.scriptStorage, [{ key: "other", value: 9 }]);
});
