import assert from "node:assert/strict";

import { loadBuild } from "../../../src/runtime/chain/build.js";
import {
  createFreshGeneratedSession,
  type GeneratedEvent,
  type GeneratedRuntimeSession,
} from "../../../src/runtime/chain/session.js";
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

// Asynchronous timers without a block in generated code (#3017): played as their rows state, saved and restored at
// every stop and forked; how a transfer and `exit` stop them; what a save of them holds.

const test = expectedTest(import.meta.url);
const FRESH = { seed: 7 };

/** A fresh session of `fixture`. */
function fresh(fixture: WaitingFixture): GeneratedRuntimeSession {
  return createFreshGeneratedSession(
    loadBuild(fixture.plan, fixture.table, fixture.program),
    FRESH,
  );
}

/** Runs `session` to its next stop, observing the deadline of a delay it waits on first; its events. */
function step(session: GeneratedRuntimeSession): readonly GeneratedEvent[] {
  const action = session.view().foregroundAction;
  const observed = action?.kind === "delay" ? session.observeTime(action.deadlineMs).events : [];
  return [...observed, ...session.run().events];
}

/** Every event of `session` played from where it stands to its end. */
function playOut(session: GeneratedRuntimeSession): GeneratedEvent[] {
  const events: GeneratedEvent[] = [];
  for (
    let stops = 0;
    session.view().status !== "halted" && session.view().status !== "failed";
    stops += 1
  ) {
    assert.ok(stops < 50, "the play ends");
    events.push(...step(session));
  }
  return events;
}

/** The timers' settlements among `events`: `[timerId, settlementKind, completedAtMs]`. */
function timerSettlements(events: readonly GeneratedEvent[]): [number, string, number][] {
  return events.flatMap((event) =>
    event.kind === "actionCompleted" && event.settlement.actionKind === "timer"
      ? [
          [
            event.settlement.timerId,
            event.settlement.settlementKind,
            event.settlement.completedAtMs,
          ],
        ]
      : [],
  );
}

for (const [name, what, warnings] of [
  // (V30 §13: each store into a timer's own property is checked when the script runs, with the warning)
  ["timer-async", "timers without a block play to their end", Array<string>(4).fill("TSV043")],
  ["timer-silent", "18 million silent rounds of a 1 ms timer are skipped", []],
  [
    "timer-goto",
    "a goto of a file stops the non-persistent timers of the activation it leaves, from a function frame too",
    [],
  ],
  [
    "timer-call-file",
    "an end stops the non-persistent timers of the called file it leaves; a persistent one finishes in the caller",
    [],
  ],
] as const)
  test(`${what}, also restored and forked at every stop`, async () => {
    const played = await playFixture(name, {
      fresh: FRESH,
      record: { answers: 100 },
      continued: true,
      warnings,
    });
    assert.equal(played.ending, "halted");
  });

test("a computed goto that faults leaves nothing, so the timer it would stop still runs", async () => {
  // `main.tease`'s host argument to `script(...)` warns, V30 §§13, 29: the reference's check runs as the call does
  const fixture = await waitingFixture("timer-goto-fault", ["TSV078"]);
  const session = createFreshGeneratedSession(
    loadBuild(fixture.plan, fixture.table, fixture.program),
    FRESH,
    { hostThing: () => "missing.tease" },
  );
  session.run();
  session.observeTime(1000);
  session.run();
  assert.equal(session.view().failure?.code, "TSR069");
  assert.deepEqual(
    session.view().backgroundActions.map((action) => action.kind),
    ["timer"],
  );
});

test("a repeating timer whose round is zero fails before it exists", async () => {
  const played = await playFixture("timer-zero", { fresh: FRESH, record: { answers: 10 } });
  assert.equal(played.ending, "failed");
  assert.equal(lastFailure(played)?.code, "TSR050");
  assert.deepEqual(fieldOf(played.operations.at(-1)?.state, "backgroundActions"), []);
});

test("the timer play reaches the states its fixture is written for: rounds, a warning, an early end and stops", async () => {
  const events = playOut(
    fresh(await waitingFixture("timer-async", Array<string>(4).fill("TSV043"))),
  );
  assert.equal(
    events.filter((event) => event.kind === "actionRequested" && event.action.kind === "timer")
      .length,
    4,
  );
  assert.deepEqual(
    events.flatMap((event) => (event.kind === "developerWarning" ? [event.code] : [])),
    ["TSW010"],
  );
  // `now` finishes as it starts, `t` at its deadline, `beat` stops after its early end, `odd` stops at `exit`, silently.
  assert.deepEqual(timerSettlements(events), [
    [4, "finished", 0],
    [1, "finished", 2000],
    [2, "stopped", 9000],
  ]);
});

test("a goto stops the timers it leaves at its own time and a save after it names no left activation; a fork's timers are its own, the original's save unchanged", async () => {
  const fixture = await waitingFixture("timer-goto");
  const original = fresh(fixture);
  const before = step(original);
  const save = original.exportSave();
  const forked = playOut(original.fork());
  assert.equal(original.exportSave(), save);
  const atGoto = step(original);
  assert.deepEqual(timerSettlements([...before, ...atGoto]), [
    [2, "stopped", 1000],
    [3, "stopped", 1000],
  ]);
  const saved: unknown = JSON.parse(original.exportSave());
  assert.ok(typeof saved === "object" && saved !== null && "state" in saved);
  // EVIDENCE: test-only: a save of this fixture at the room's wait, whose shape the reader checked as it restored.
  const state = saved.state as {
    activations: unknown[];
    backgroundActions: { timer: { activation: unknown } }[];
  };
  assert.equal(state.activations.length, 1);
  assert.deepEqual(
    state.backgroundActions.map((action) => action.timer.activation),
    [null],
  );
  const after = playOut(original);
  assert.deepEqual(timerSettlements(after), [[1, "finished", 10000]]);
  assert.deepEqual([...atGoto, ...after], forked);
});
