import assert from "node:assert/strict";

import { loadBuild } from "../../../src/runtime/chain/build.js";
import {
  createFreshGeneratedSession,
  type GeneratedEvent,
  type GeneratedRuntimeSession,
  restoreGeneratedSession,
} from "../../../src/runtime/chain/session.js";
import type { RuntimeCapabilities } from "../../../src/runtime/host-data/capabilities.js";
import type { SerializableRuntimeValue } from "../../../src/values/value-shapes.js";
import {
  expectedTest,
  fieldOf,
  lastFailure,
  playFixture,
} from "../../helpers/expected-play/expected-play.js";
import {
  type WaitingFixture,
  waitingFixture,
} from "../../helpers/generated-waiting/waiting-side.js";

// The wait family in generated code (#3012): `wait` over a range and the blocking `timer`, played as their rows state,
// saved and restored at every stop; the order of a timer's checks and its range's draw; and that a request and its draw
// are made once.

const test = expectedTest(import.meta.url);
const FRESH = { seed: 7 };

/** A fresh session of `fixture`, with the host's functions `host` gives. */
function fresh(
  fixture: WaitingFixture,
  host: { readonly capabilities?: RuntimeCapabilities } = {},
  seed = FRESH,
): GeneratedRuntimeSession {
  return createFreshGeneratedSession(
    loadBuild(fixture.plan, fixture.table, fixture.program),
    seed,
    host.capabilities?.builtins,
  );
}

/** Observes the deadline of the session's delay. */
function observeDeadline(running: GeneratedRuntimeSession) {
  const action = running.view().foregroundAction;
  assert.ok(action?.kind === "delay");
  return running.observeTime(action.deadlineMs);
}

/** The ids of the delays `events` request, and of those they settle. */
function delays(events: readonly GeneratedEvent[]) {
  return {
    requested: events.flatMap((event) =>
      event.kind === "actionRequested" ? [event.action.actionId] : [],
    ),
    completed: events.flatMap((event) =>
      event.kind === "actionCompleted" ? [event.settlement.actionId] : [],
    ),
  };
}

/**
 * A host whose `hostThing(n)` answers `answers[n]`, one per side: `calls` gets each side's own list of the `n` it was
 * called with.
 */
function answering(
  answers: readonly SerializableRuntimeValue[],
  calls: number[][],
): () => NonNullable<RuntimeCapabilities["builtins"]> {
  return () => {
    const mine: number[] = [];
    calls.push(mine);
    return {
      hostThing: ({ positional }: { positional: readonly unknown[] }) => {
        const n = Number(positional[0]);
        mine.push(n);
        return answers[n] ?? null;
      },
    };
  };
}

test("a timer's display is checked before its label is evaluated, its label before the range is drawn, the range after both", async () => {
  // [the range's start, the display, the label], each case with its code, host calls and draw.
  const cases: readonly [
    string,
    readonly SerializableRuntimeValue[],
    string | null,
    readonly number[],
    boolean,
  ][] = [
    ["valid", [1, "mystery", "Hold"], null, [0, 1, 2], true],
    ["invalid display", [1, "nope", "Hold"], "TSR050", [0, 1], false],
    ["list label", [1, "visible", { kind: "list", items: ["Hold"] }], "TSR021", [0, 1, 2], false],
    [
      "unshowable label",
      [1, "visible", { kind: "range", start: 1, end: 2, inclusive: true }],
      "TSR021",
      [0, 1, 2],
      false,
    ],
    ["negative start", [-1, "hidden", "Hold"], "TSR050", [0, 1, 2], false],
    ["empty range", [5, "hidden", "Hold"], "TSR041", [0, 1, 2], false],
    ["fractional start", [1.5, "hidden", "Hold"], "TSR045", [0, 1, 2], false],
  ];
  for (const [what, answers, code, called, drawn] of cases) {
    // A failed session has no stop before its fault; only the valid case is also restored and forked at its stop.
    const calls: number[][] = [];
    const played = await playFixture("wait-order", {
      fresh: FRESH,
      host: answering(answers, calls),
      record: { answers: 5 },
      warnings: ["TSV078", "TSV078"],
      ...(code === null ? { continued: true as const } : {}),
    });
    assert.equal(played.ending, code === null ? "halted" : "failed", what);
    // Each traversal's host calls: the plain play's and, for the valid case, each continuation's.
    assert.ok(calls.length >= (code === null ? 4 : 1), what);
    for (const each of calls) assert.deepEqual(each, called, what);
    // The first run: its fault, the delay it requests, and the generator after it.
    const [first] = played.operations;
    const requested = (Array.isArray(first?.events) ? first.events : []).filter(
      (event) => fieldOf(event, "kind") === "actionRequested",
    );
    assert.equal(fieldOf(fieldOf(first?.state, "failure"), "code") ?? null, code, what);
    assert.equal(requested.length, code === null ? 1 : 0, what);
    // Every check fails before the draw: only a drawn range moves the generator.
    assert.equal(fieldOf(fieldOf(first?.state, "rng"), "state") !== FRESH.seed, drawn, what);
  }
});

test("a range's draw made before a deadline past the last scene time fails stays", async () => {
  const played = await playFixture("wait-limit", {
    fresh: FRESH,
    record: { sceneTimeMs: Number.MAX_SAFE_INTEGER },
  });
  assert.equal(played.ending, "failed");
  // The deadline observed, the generator has not moved; the run after it draws and fails.
  const [observed, last] = played.operations.slice(-2);
  assert.equal(observed?.operation.kind, "observeTime");
  assert.equal(fieldOf(fieldOf(observed?.state, "rng"), "state"), FRESH.seed);
  const kinds = (Array.isArray(last?.events) ? last.events : []).map((event) =>
    fieldOf(event, "kind"),
  );
  assert.deepEqual(
    [kinds, lastFailure(played)?.code, fieldOf(last?.state, "foregroundAction")],
    [["runtimeFailure"], "TSR050", null],
  );
  assert.notEqual(fieldOf(fieldOf(last?.state, "rng"), "state"), FRESH.seed);
});

test("a range is drawn and its delay requested once: not again while waiting, in a fork, after a restore or at settlement", async () => {
  const fixture = await waitingFixture("wait-family");
  const build = loadBuild(fixture.plan, fixture.table, fixture.program);
  const running = fresh(fixture);
  const first = delays(running.run().events);
  assert.equal(first.requested.length, 1);
  const saved = running.exportSave();
  const rng = running.inspectState().state.rng.state;
  assert.notEqual(rng, FRESH.seed);
  // Running again while the delay is pending, and observing a time before its deadline, request and draw nothing.
  assert.deepEqual(running.run().events, []);
  assert.equal(running.exportSave(), saved);
  const action = running.view().foregroundAction;
  assert.ok(action?.kind === "delay");
  assert.deepEqual(running.observeTime(action.deadlineMs - 1).events, []);
  assert.deepEqual(running.run().events, []);
  assert.equal(running.inspectState().state.rng.state, rng);
  // A fork and a restore stand where it stands; each settles the delay once and goes on alike, apart from the others.
  const forked = running.fork();
  const restored = restoreGeneratedSession(build, running.exportSave());
  assert.equal(restored.exportSave(), running.exportSave());
  const after = [running, forked, restored].map((session) => {
    const settled = delays(observeDeadline(session).events);
    const next = delays(session.run().events);
    return { settled, next, save: session.exportSave() };
  });
  for (const { settled, next, save } of after) {
    assert.deepEqual(settled, { requested: [], completed: first.requested });
    assert.deepEqual(next.completed, []);
    assert.equal(next.requested.length, 1);
    assert.equal(save, after[0]!.save);
  }
  // Over the whole play, restored at every stop, each delay is requested once and settled once.
  let session = fresh(fixture);
  const events: GeneratedEvent[] = [];
  for (let turn = 0; session.view().status !== "halted"; turn += 1) {
    assert.ok(turn < 50);
    events.push(...session.run().events);
    if (session.view().status === "waiting") events.push(...observeDeadline(session).events);
    session = restoreGeneratedSession(build, session.exportSave());
  }
  const all = delays(events);
  assert.equal(all.requested.length, 10);
  assert.deepEqual(all.completed, all.requested);
  assert.equal(new Set(all.requested).size, all.requested.length);
});

test("a saved timer's display and label restore as saved", async () => {
  const fixture = await waitingFixture("wait-family");
  const build = loadBuild(fixture.plan, fixture.table, fixture.program);
  /** The save at the await `place`, from a session run to it. */
  const saveAt = (place: number) => {
    const running = fresh(fixture);
    running.run();
    for (let turn = 0; running.view().place !== place; turn += 1) {
      assert.ok(turn < 20);
      observeDeadline(running);
      running.run();
    }
    return running.exportSave();
  };
  // `timer mystery (1..=3) s "Hold"`: a static display and a label.
  const hold = saveAt(21);
  assert.equal(restoreGeneratedSession(build, hold).exportSave(), hold);
});
