import assert from "node:assert/strict";
import baseTest from "node:test";

import {
  createFreshGeneratedSession,
  type GeneratedEvent,
  type GeneratedRuntimeSession,
  restoreGeneratedSession,
} from "../../../src/runtime/chain/session.js";
import {
  built,
  CASES,
  compiled,
  drain,
  FRESH,
  freshOf,
  heldAt,
  holdState,
  IMPOSSIBLE,
  ROLES,
  STATES,
} from "./event-holds.cases.js";
import { frozenEntries } from "../../helpers/frozen-files.js";
import { skipping } from "../../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

// Step to event on a session of generated code (#3027 step 4, #4388): each role of the debug table's event rows in each
// state a held place can have, held, saved, restored, forked and released every way, against the session that runs
// without holding and against the batches the interpreter's `stepToEvent` gave (`expected/event-holds.json`).

const stepToEvent = (session: GeneratedRuntimeSession) => session.stepToEvent().events;
const runOn = (session: GeneratedRuntimeSession) => session.runOn().events;

/**
 * Each release of a hold, played on to the end. Step to event saves at each stop it ends at and reads the save back:
 * a hold its settlement does not admit (an `await` row's after a block settled its own wait) is refused there, `TSR101`.
 */
const RELEASES: Readonly<Record<string, (session: GeneratedRuntimeSession) => GeneratedEvent[]>> = {
  "Step to event": (session) =>
    drain(session, (s) => {
      const events = stepToEvent(s);
      if (!["halted", "failed"].includes(s.view().status)) s.exportSave();
      return events;
    }),
  Step: (session) => [...session.step().events, ...drain(session, (s) => s.step().events)],
  Run: (session) => drain(session, runOn),
  "Debug off": (session) => {
    session.setDebugMode(false);
    return drain(session, runOn);
  },
};

test("every role and state of a hold has a source or a named reason, and no source stands for a named one", () => {
  for (const role of ROLES)
    for (const state of STATES) {
      const sources = Object.values(CASES).filter(
        (row) => row.role === role && row.state === state,
      );
      const reason = IMPOSSIBLE[`${role} ${state}`];
      assert.ok(sources.length > 0 !== (reason !== undefined), `${role} × ${state}`);
    }
});

for (const [name, row] of Object.entries(CASES))
  test(`${name}: the hold saves, restores and forks, and every release plays as the session that does not hold`, async () => {
    const plan = compiled(row.files);
    const build = await built(plan);
    const { session, prefix } = heldAt(build, row);
    const stop = session.eventStop()!;
    assert.equal(stop.role, row.role);
    assert.equal(holdState(session), row.state);
    assert.equal(stop.blockDue, row.blockDue);
    assert.equal(session.stepping(), true);
    const save = session.exportSave();
    // A hold runs nothing and moves nothing but the observation.
    const idle = session.fork();
    assert.deepEqual(idle.run().events, []);
    assert.deepEqual(idle.observeTime(120_000).events, []);
    assert.deepEqual(idle.eventStop(), stop);
    const restored = restoreGeneratedSession(build, save);
    assert.equal(restored.exportSave(), save);
    assert.deepEqual(restored.eventStop(), stop);
    assert.equal(restored.stepping(), false);
    assert.deepEqual(restored.run().events, []);
    // The reference: without the host's operations between commands, the session that runs on without holding from the
    // start; with them, the same schedule played on the release form.
    const hosted = row.atHold !== undefined || row.between !== undefined;
    assert.equal(row.reference !== undefined, hosted);
    const reference = hosted
      ? row.reference!(createFreshGeneratedSession(await built(plan, false), FRESH))
      : drain(freshOf(build, row), runOn);
    for (const [release, play] of Object.entries(RELEASES))
      for (const [copy, held] of [
        ["fork", session.fork()],
        ["restore", restoreGeneratedSession(build, save)],
      ] as const)
        assert.deepEqual([...prefix, ...play(held)], reference, `${release}, ${copy}`);
    assert.deepEqual([...prefix, ...RELEASES["Step to event"]!(session)], reference);
  });

/** A command's events as kind and sequence. */
const batch = (events: readonly { readonly kind: string; readonly sequence: number }[]) =>
  events.map(({ kind, sequence }) => `${kind}#${sequence}`);

/** Each Step to event command's batch from `session`, to its end. */
function batches(session: GeneratedRuntimeSession): string[][] {
  const out: string[][] = [];
  for (let command = 0; command < 60; command += 1) {
    const events = batch(session.stepToEvent().events);
    if (events.length === 0) return out;
    out.push(events);
    if (["halted", "failed"].includes(session.view().status)) return out;
  }
  throw new Error("A play did not end in 60 commands.");
}

/**
 * The batches of each case played straight through (`stepToEvent` after observing 60 s), first frozen from the
 * interpreter when generated code gave the same before its removal (#1695).
 */
const BATCHES = frozenEntries<readonly (readonly string[])[]>(
  "tests/runtime/chain/expected/event-holds.json",
  Object.entries(CASES).flatMap(([name, row]) => (row.between === undefined ? [name] : [])),
  "node tools/test-runner/record-frozen.mjs dist/tests/runtime/chain/event-holds.test.js, after a build",
);

for (const [name, row] of Object.entries(CASES)) {
  if (row.between !== undefined) continue;
  test(`${name}: each command gives the batch the interpreter gave`, async () => {
    const build = await built(compiled(row.files));
    BATCHES.match(name, batches(freshOf(build, row)));
  });
}

/**
 * The block-tail difference ruled a named one (#4388 comment 42337): a block's last event with no stop before the
 * block's return comes with that return's events and its catch-up's, where the interpreter gave two commands. Each
 * case states the generated batch and the state the command ends in.
 */
const TAILS: Readonly<
  Record<
    string,
    {
      readonly source: string;
      readonly host: (session: GeneratedRuntimeSession) => void;
      readonly generated: readonly string[];
      readonly ends: (session: GeneratedRuntimeSession) => void;
    }
  >
> = {
  "a second deadline (R3b)": {
    source:
      'timer async 1 ms {\n  say "A", instant\n}\ntimer async 2 ms {\n  say "B", instant\n}\nwait 10 ms\nexit',
    host: (s) => void s.observeTime(9),
    generated: ["say", "actionCompleted"],
    ends: (session) => {
      const { state } = session.inspectState();
      assert.equal(state.status, "waiting");
      assert.equal(state.currentSessionTimeMs, 2);
      assert.equal(state.pendingTimerHandlers.length, 1);
    },
  },
  "a computed wait (R3c)": {
    source: 'timer async 1 ms {\n  say "A", instant\n}\nlet amount = 4 ms\nwait amount\nexit',
    host: (s) => void s.observeTime(9),
    generated: ["say", "actionCompleted"],
    ends: (session) => {
      assert.equal(session.view().status, "running");
      assert.equal(session.eventStop(), null);
      assert.equal(session.statementStop(), null);
    },
  },
  "a constant wait (R3a)": {
    source: 'timer async 1 ms {\n  say "A", instant\n}\nwait 4 ms\nexit',
    host: (s) => void s.observeTime(9),
    generated: ["say", "actionCompleted"],
    ends: (session) => assert.equal(session.eventStop()?.role, "await"),
  },
  "the return's own overrun warning (R3b)": {
    source:
      'let t = timer(duration: 2 ms, async: true, repeat: true) {\n  wait 2 ms\n  say "A", instant\n}\nwait 10 ms\nexit',
    host: (s) => {
      s.observeTime(2);
      s.run();
      s.observeTime(4);
    },
    generated: ["say", "developerWarning"],
    ends: (session) => {
      const { state } = session.inspectState();
      assert.equal(state.status, "waiting");
      assert.equal(state.currentSessionTimeMs, 4);
      assert.equal(state.observedSessionTimeMs, 4);
      assert.equal(state.pendingTimerHandlers.length, 1);
    },
  },
};

for (const [name, tail] of Object.entries(TAILS))
  test(`a block's tail event comes with the next catch-up's: ${name}`, async () => {
    const plan = compiled({ "main.tease": tail.source });
    const build = await built(plan);
    const session = createFreshGeneratedSession(build, FRESH);
    session.runOn();
    tail.host(session);
    const generated = session.stepToEvent().events.map(({ kind }) => kind);
    assert.deepEqual(generated, tail.generated);
    tail.ends(session);
    const save = session.exportSave();
    assert.equal(restoreGeneratedSession(build, save).exportSave(), save);
  });

test("a release build's session, which ordinary play runs, has no Step to event: it is refused and runs nothing (ADR 0027, decision 4)", async () => {
  const plan = compiled({ "main.tease": 'say "a", instant\nexit' });
  const session = createFreshGeneratedSession(await built(plan, false), FRESH);
  const before = session.exportSave();
  assert.throws(() => session.stepToEvent(), /release build has no event holds/);
  assert.equal(session.exportSave(), before);
});
