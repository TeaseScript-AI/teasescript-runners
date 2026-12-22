import assert from "node:assert/strict";
import baseTest from "node:test";

import {
  type GeneratedEvent,
  GeneratedRuntimeSession,
} from "../../../src/runtime/chain/session.js";
import { playContinued, playValid } from "../../helpers/runtime/emitted-play.js";
import { skipping } from "../../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

// The runtime tests' plays on generated code (`tests/helpers/runtime/emitted-play.ts`) give a failure as a failure.

const FAILS =
  'say "before", instant\nlet zero = dynamic(0)\nsay "${1 / zero}"\nexit\nfunction dynamic(value) {\n    return value\n}';

test("a play that fails at run time comes back failed, with its fault, never as a completed play", () => {
  const played = playValid(FAILS);
  assert.equal(played.status, "failed");
  assert.equal(played.failure?.code, "TSR036");
  assert.deepEqual(played.said, ["before"]);
});

test("a play across waits that fails ends failed; one expected to halt, one that never waits and one whose fork diverges at an operation are refused", async () => {
  const source = `wait 1 s\n${FAILS}`;
  const played = await playContinued(source, { ending: "failed" });
  assert.equal(played.failure?.code, "TSR036");
  assert.deepEqual(played.said, ["before"]);
  await assert.rejects(playContinued(source), /ends halted/u);
  await assert.rejects(playContinued(FAILS, { ending: "failed" }), /never waits/u);
  // A fork that gives an observation's events with the run after it: the same events in all, but a host sees each
  // operation's apart. The events wait across the forks between the two operations, so none is lost.
  const fork = GeneratedRuntimeSession.prototype.fork;
  let deferred: readonly GeneratedEvent[] = [];
  GeneratedRuntimeSession.prototype.fork = function (this: GeneratedRuntimeSession) {
    const forked = fork.call(this);
    const [observe, run] = [forked.observeTime.bind(forked), forked.run.bind(forked)];
    forked.observeTime = (...args: Parameters<typeof observe>) => {
      const result = observe(...args);
      deferred = result.events;
      return { ...result, events: [] };
    };
    forked.run = (...args: Parameters<typeof run>) => {
      const result = run(...args);
      const events = [...deferred, ...result.events];
      deferred = [];
      return { ...result, events };
    };
    return forked;
  };
  try {
    await assert.rejects(
      playContinued('wait 1 s\nsay "after", instant\nexit'),
      /forked after every stop/u,
    );
  } finally {
    GeneratedRuntimeSession.prototype.fork = fork;
  }
});

test("a play across waits whose fork refuses a host operation, or whose events repeat a sequence number, is refused", async () => {
  const source = 'wait 1 s\nsay "after", instant\nexit';
  const { fork, run } = GeneratedRuntimeSession.prototype;
  // The same events and state, but the observation reported refused.
  GeneratedRuntimeSession.prototype.fork = function (this: GeneratedRuntimeSession) {
    const forked = fork.call(this);
    const observe = forked.observeTime.bind(forked);
    forked.observeTime = (...args: Parameters<typeof observe>) => ({
      ...observe(...args),
      outcome: { kind: "invalidObservation", message: "refused" },
    });
    return forked;
  };
  try {
    await assert.rejects(playContinued(source), /operation is observed/u);
  } finally {
    GeneratedRuntimeSession.prototype.fork = fork;
  }
  GeneratedRuntimeSession.prototype.run = function (this: GeneratedRuntimeSession) {
    const result = run.call(this);
    return { ...result, events: result.events.map((event) => ({ ...event, sequence: 0 })) };
  };
  try {
    await assert.rejects(playContinued(source), /events in sequence order/u);
  } finally {
    GeneratedRuntimeSession.prototype.run = run;
  }
});
