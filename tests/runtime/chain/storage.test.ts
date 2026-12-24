import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import type { InstructionPlan } from "../../../src/plan/model.js";
import { loadBuild } from "../../../src/runtime/chain/build.js";
import { createFreshGeneratedSession } from "../../../src/runtime/chain/session.js";
import type { GeneratedLibrary } from "../../../src/runtime/entries/library.js";
import type { RuntimeScriptStorageEntrySnapshot } from "../../../src/runtime/host-data/script-storage.js";
import type { FreshRuntimeOptions } from "../../../src/runtime/snapshot/state.js";
import type {
  SerializableRuntimeObject,
  SerializableRuntimeValue,
} from "../../../src/values/value-shapes.js";
import { compileValidPlan } from "../../helpers/compile-valid-plan.js";
import type { PlayClock, PlayPolicy } from "../../helpers/generated-play/play.js";
import { expectedTest, playFixture } from "../../helpers/expected-play/expected-play.js";
import {
  FIXTURE_COMPILE_OPTIONS,
  waitingFixture,
} from "../../helpers/generated-waiting/waiting-side.js";
import { FRESH_STATE, sameOrdered, stopIs } from "./stop-state.js";

// Script storage in a session of generated code: loads with their defaults and repairs, saves and deletes, stored
// values a session starts with and edits from outside, played as their rows state or stated by hand, over the
// `storage` fixtures in `tests/helpers/generated-waiting/modules/`.

const test = expectedTest(import.meta.url);
const FRESH: FreshRuntimeOptions = { seed: 7 };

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
  { name: "storage", fresh: FRESH, play: "first", ended: "halted" },
  {
    name: "storage",
    fresh: { ...FRESH, scriptStorage: stored({ count: "many", name: "Ada" }) },
    play: "first",
    ended: "halted",
  },
  {
    name: "storage",
    fresh: { ...FRESH, scriptStorage: stored({ count: 4, name: 1 }) },
    play: "last",
    ended: "halted",
  },
  { name: "storage-default-waits", fresh: FRESH, play: "last", ended: "halted" },
  {
    name: "storage-default-waits",
    fresh: { ...FRESH, scriptStorage: stored({ level: 3, other: 4 }) },
    play: "first",
    ended: "halted",
  },
  {
    name: "storage-default-waits",
    fresh: { ...FRESH, scriptStorage: stored({ level: "x", other: 1.5 }) },
    play: "first",
    ended: "halted",
  },
  { name: "storage-function", fresh: FRESH, play: "first", ended: "halted", warnings: ["TSV078"] },
  { name: "storage-repair", fresh: FRESH, play: "first", ended: "halted" },
  {
    name: "storage-repair",
    fresh: { ...FRESH, scriptStorage: stored({ settings: settings({ volume: 3 }) }) },
    play: "first",
    ended: "halted",
  },
  {
    name: "storage-repair",
    fresh: {
      ...FRESH,
      scriptStorage: stored({ settings: settings({ volume: "loud", theme: "blue" }) }),
    },
    play: "first",
    ended: "halted",
  },
  {
    name: "storage-repair",
    fresh: { ...FRESH, scriptStorage: stored({ settings: "x" }) },
    play: "first",
    ended: "halted",
  },
  {
    name: "storage-faults",
    fresh: { ...FRESH, scriptStorage: stored({ mode: 0, count: 3 }) },
    play: "first",
    ended: "halted",
    warnings: ["TSV078", "TSV041"],
  },
  {
    name: "storage-faults",
    fresh: { ...FRESH, scriptStorage: stored({ mode: 1, which: "k", k: 5 }) },
    play: "first",
    ended: "failed",
    warnings: ["TSV078", "TSV041"],
  },
  {
    name: "storage-faults",
    fresh: { ...FRESH, scriptStorage: stored({ mode: 2, which: "k", k: "text" }) },
    play: "first",
    ended: "failed",
    warnings: ["TSV078", "TSV041"],
  },
  {
    name: "storage-faults",
    fresh: { ...FRESH, scriptStorage: stored({ which: "k", k: "text", count: "bad" }) },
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

test("an edit from outside before a session runs and once it ended gives its stated outcome, event and storage", async () => {
  const fixture = await waitingFixture("storage");
  const build = loadBuild(fixture.plan, fixture.table, fixture.program);
  const session = createFreshGeneratedSession(build, FRESH);
  const refused = { kind: "invalidEdit", message: "A storage edit must be { key, value }." };
  const start = stopIs("the start", session, { state: FRESH_STATE, globals: [] }, {});
  for (const [shape, outcome] of [
    [{ key: "a" }, refused],
    [{ key: "a", value: 1, extra: 2 }, refused],
    [{ key: "a", value: Number.NaN }, refused],
    [
      { key: 3, value: 1 },
      { kind: "invalidEdit", message: "A storage edit's key must be a string." },
    ],
  ] as const) {
    const label = JSON.stringify(shape);
    const before = session.inspectState();
    const done = session.applyExternalStorageEdit(shape);
    sameOrdered(label, [outcome, []], [done.outcome, done.events]);
    assert.deepEqual(session.inspectState(), before, label);
    stopIs(label, session, start, {});
  }
  /** A span on one line of the fixture, `length` characters from its start. */
  const line = (offset: number, at: number, length: number) => ({
    start: { offset, line: at, column: 0 },
    end: { offset: offset + length, line: at, column: length },
  });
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
  const count = { key: "count", value: 41 };
  const name = { key: "name", value: "Bo" };
  let stop = start;
  for (const [edit, operation, scriptStorage] of [
    [count, "set", [count]],
    [name, "set", [count, name]],
    [{ key: "count", value: null }, "delete", [name]],
    [count, "set", [count, name]],
  ] as const) {
    const label = JSON.stringify(edit);
    // EVIDENCE: test: a save's state holds its next event sequence as a number.
    const sequence = stop.state["nextEventSequence"] as number;
    const done = session.applyExternalStorageEdit(edit);
    sameOrdered(
      label,
      [{ kind: "applied", key: edit.key, operation }, [editEvent(sequence, edit.key, operation)]],
      [done.outcome, done.events],
    );
    stop = stopIs(label, session, stop, { nextEventSequence: sequence + 1, scriptStorage });
  }
  // The script saves 42 as `count`, deletes it again, and reads the edited name, in one run.
  const ran = session.run();
  sameOrdered(
    "the run",
    [
      said(5, "Bo", line(111, 3, 17)),
      said(6, "-1", line(181, 6, 17)),
      { kind: "exit", sequence: 7, span: line(199, 7, 4) },
    ],
    ran.events,
  );
  const ended = stopIs("the end", session, stop, {
    nextEventSequence: 8,
    scriptStorage: [name],
    status: "halted",
  });
  const late = session.applyExternalStorageEdit({ key: "x", value: 1 });
  sameOrdered(
    "after the end",
    [{ kind: "invalidState", status: "halted" }, []],
    [late.outcome, late.events],
  );
  stopIs("after the end", session, ended, {});
});

/** A session of `name`'s build with `fresh`, run to its first stop. */
async function stoppedAt(name: string, fresh: FreshRuntimeOptions) {
  const fixture = await waitingFixture(name);
  const build = loadBuild(fixture.plan, fixture.table, fixture.program);
  const running = createFreshGeneratedSession(build, fresh);
  running.run();
  return { build, running };
}

test("a delete given a value is a defect that ends the session", async () => {
  const fixture = await waitingFixture("storage");
  const build = loadBuild(fixture.plan, fixture.table, (rt: GeneratedLibrary) =>
    fixture.program({
      ...rt,
      storageWrite: (constant, place, value, key) =>
        rt.storageWrite({ ...constant, value: null }, place, value, key),
    }),
  );
  const running = createFreshGeneratedSession(build, FRESH);
  assert.throws(() => running.run(), /A delete takes no value/);
  assert.throws(() => running.view(), /ended when one of its operations threw/);
});

test("the saved values a host reads are a copy: the session keeps its own (ADR 0025 §4)", async () => {
  const { running } = await stoppedAt("storage-default-waits", {
    ...FRESH,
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
    ...FRESH,
    scriptStorage: stored({ other: 1 }),
  });
  const fork = running.fork();
  assert.equal(fork.applyExternalStorageEdit({ key: "other", value: 9 }).outcome.kind, "applied");
  assert.deepEqual(running.inspectState().state.scriptStorage, [{ key: "other", value: 1 }]);
  assert.deepEqual(fork.inspectState().state.scriptStorage, [{ key: "other", value: 9 }]);
});
