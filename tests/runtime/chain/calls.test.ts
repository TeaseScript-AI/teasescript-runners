import assert from "node:assert/strict";

import { loadBuild, type ProgramFunction, type Region } from "../../../src/runtime/chain/build.js";
import type { ChainFrame } from "../../../src/runtime/chain/chain.js";
import {
  createFreshGeneratedSession,
  type GeneratedRuntimeSession,
  restoreGeneratedSession,
} from "../../../src/runtime/chain/session.js";
import type { GeneratedLibrary } from "../../../src/runtime/entries/library.js";
import type { NativeValue } from "../../../src/runtime/native/values/native-value.js";
import type { FreshRuntimeOptions } from "../../../src/runtime/snapshot/state.js";
import { waitingFixture } from "../../helpers/generated-waiting/waiting-side.js";
import { expectedTest, fieldOf, playFixture } from "../../helpers/expected-play/expected-play.js";
import { sameOrdered } from "./stop-state.js";
import { placesOf } from "../../helpers/plan-facts.js";

// Author calls on the chain: the call fixtures in `tests/helpers/generated-waiting/`, played as their
// rows state and driven through the session's operations.

const test = expectedTest(import.meta.url);
const FRESH = { seed: 7 };

/** Every region a program gives, files and functions, wrapped by `wrap`. */
function wrapped(
  program: ProgramFunction<GeneratedLibrary>,
  wrap: (region: Region, name: string) => Region,
): ProgramFunction<GeneratedLibrary> {
  return (rt) => {
    const parts = program(rt);
    const functions: Record<number, Region> = {};
    for (const [id, region] of Object.entries(parts.functions))
      functions[Number(id)] = wrap(region, `function ${id}`);
    return { files: parts.files.map((region, index) => wrap(region, `file ${index}`)), functions };
  };
}

/**
 * A fresh session of fixture `name` whose regions count their entries in `entries`, by region, and throw past `limit`
 * entries in all: a frame re-entered at the wrong place would otherwise run again and again.
 */
async function counted(
  name: string,
  entries: Map<string, number>,
  limit: number,
  fresh: FreshRuntimeOptions = FRESH,
): Promise<GeneratedRuntimeSession> {
  const fixture = await waitingFixture(name);
  let all = 0;
  const program = wrapped(fixture.program, (region, named) => (frame) => {
    all += 1;
    if (all > limit) throw new Error(`more than ${limit} entries`);
    entries.set(named, (entries.get(named) ?? 0) + 1);
    return region(frame);
  });
  return createFreshGeneratedSession(loadBuild(fixture.plan, fixture.table, program), fresh);
}

/** Observes the deadline of the session's foreground action. */
function observeDeadline(running: GeneratedRuntimeSession) {
  const action = running.view().foregroundAction;
  assert.ok(action !== null && (action.kind === "delay" || action.kind === "chatPacingGate"));
  return running.observeTime(action.deadlineMs);
}

test("a function that cannot wait runs as a pushed frame: its return lands in the caller's destination, the caller at 2(i + 1)", async () => {
  const entries = new Map<string, number>();
  const running = await counted("call", entries, 10);
  running.run();
  // The root entered at its call place 0 and again at its completed call 2; greet once, its default bound.
  assert.deepEqual(
    [...entries],
    [
      ["file 0", 2],
      ["function 1", 1],
    ],
  );
  const { chain } = running.inspectState();
  assert.equal(chain.length, 1);
  assert.equal(chain[0]?.place, 7);
  assert.deepEqual(chain[0]?.bindings, [{ name: "x", value: "hi!" }]);
});

test("a callee that waits stands above its caller at its call place; its return moves the caller on", async () => {
  const entries = new Map<string, number>();
  const running = await counted("callee-waits", entries, 10);
  running.run();
  const waiting = running.inspectState().chain;
  assert.deepEqual(
    waiting.map(({ kind, place, slots }) => ({ kind, place, slots })),
    [
      { kind: "root", place: 0, slots: [{ unset: true }] },
      { kind: "function", place: 23, slots: ["tick"] },
    ],
  );
  assert.equal(waiting[1]?.functionId, 1);
  observeDeadline(running);
  running.run();
  assert.equal(running.inspectState().chain.at(-1)?.place, 25);
  observeDeadline(running);
  const said = running.run().events.filter((event) => event.kind === "say");
  assert.equal(said.length, 1);
  const { chain } = running.inspectState();
  assert.deepEqual(
    chain.map(({ kind, place, slots, bindings }) => ({ kind, place, slots, bindings })),
    [
      {
        kind: "root",
        place: 9,
        slots: [{ unset: true }],
        bindings: [{ name: "x", value: "tick." }],
      },
    ],
  );
  assert.deepEqual(
    [...entries],
    [
      ["file 0", 2],
      ["function 1", 3],
    ],
  );
});

test("the depth counts the calls running, not the bottom root: at maxCallDepth 1 a call in f fails the session with TSR047 at its place, as its row states", async () => {
  const fresh = { ...FRESH, maxCallDepth: 1 };
  // The play to the failure, its fault and the state after each as its row states them.
  const played = await playFixture("depth", {
    fresh,
    operations: [
      { kind: "run" },
      { kind: "observeTime", nowMs: 1000, reports: [] },
      { kind: "run" },
    ],
    continued: true,
  });
  assert.equal(played.failure?.code, "TSR047");
  const running = await counted("depth", new Map(), 10, fresh);
  running.run();
  // f waits at depth 1: its call was admitted.
  assert.deepEqual(
    running.inspectState().chain.map(({ kind, place }) => [kind, place]),
    [
      ["root", 0],
      ["function", 23],
    ],
  );
  observeDeadline(running);
  const ran = running.run();
  // The failure a page reads, whole and in order: the one the row's last state holds.
  sameOrdered("depth", fieldOf(played.operations.at(-1)?.state, "failure"), running.view().failure);
  assert.deepEqual(
    ran.events.map((event) => event.kind),
    ["runtimeFailure"],
  );
  // f's catch wrote its frame at the call's place, 2 · 12; nothing was pushed.
  assert.deepEqual(
    running.inspectState().chain.map(({ kind, place }) => [kind, place]),
    [
      ["root", 0],
      ["function", 24],
    ],
  );
});

test("a naive recursive function returns its value through the chain", async () => {
  const fixture = await waitingFixture("fib");
  const running = createFreshGeneratedSession(
    loadBuild(fixture.plan, fixture.table, fixture.program),
    FRESH,
  );
  running.run();
  assert.deepEqual(running.inspectState().chain[0]?.bindings, [{ name: "r", value: 6765 }]);
});

test("a fork of a callee standing above its caller copies their one activation record once: both frames share the copy", async () => {
  const running = await counted("shared", new Map(), 20);
  running.run();
  const fork = running.fork();
  observeDeadline(fork);
  fork.run();
  // mark set `seen` in the record it shares with main, which main read after the call.
  assert.deepEqual(fork.inspectState().chain[0]?.bindings, [{ name: "seen", value: "tick" }]);
  assert.deepEqual(running.inspectState().chain[0]?.bindings, [{ name: "seen", value: "none" }]);
  observeDeadline(running);
  running.run();
  assert.deepEqual(running.inspectState(), fork.inspectState());
});

test("a function frame's slots are read with its own region's facts: its loop's source from its position on", async () => {
  const running = await counted("walk", new Map(), 20);
  running.run();
  const walking = running.inspectState().chain[1];
  assert.deepEqual(walking?.slots, [
    { kind: "list", items: ["a", "b"] },
    "a",
    { loopSource: { items: ["b"], start: 0, length: 2 } },
    1,
  ]);
});

test("the driver copies a returned value into the caller's destination", async () => {
  const fixture = await waitingFixture("call");
  const returned: NativeValue[] = ["kept"];
  const stored: unknown[] = [];
  const program = wrapped(fixture.program, (region, named) => (frame) => {
    if (named === "function 1") return returned;
    if (frame.place === 2) {
      stored.push(frame.slots[0]);
      throw new Error("stored");
    }
    return region(frame);
  });
  const running = createFreshGeneratedSession(
    loadBuild(fixture.plan, fixture.table, program),
    FRESH,
  );
  assert.throws(() => running.run(), /stored/);
  assert.deepEqual(stored, [["kept"]]);
  assert.notEqual(stored[0], returned);
});

test("a call's arguments are evaluated in order and bound each to its own parameter; a list argument is the caller's copy", async () => {
  const running = await counted("arguments", new Map(), 20);
  running.run();
  // `take` added 9 + 10 to the copy of `xs` taken before `change` added 2; main added 88 to what `take` returned.
  assert.deepEqual(running.inspectState().chain[0]?.bindings, [
    { name: "order", value: "abc" },
    { name: "xs", value: { kind: "list", items: [1, 2] } },
    { name: "answer", value: { kind: "list", items: [1, 19, 88] } },
  ]);
});

test("a function that returns nothing gives its call null", async () => {
  const running = await counted("void", new Map(), 10);
  running.run();
  observeDeadline(running);
  const said = running.run().events.filter((event) => event.kind === "say");
  assert.equal(said.length, 1);
  assert.deepEqual(running.inspectState().chain[0]?.bindings, [{ name: "answer", value: null }]);
});

test("a call's destination that already holds a value is refused, not overwritten", async () => {
  const fixture = await waitingFixture("call");
  let caller: ChainFrame | undefined;
  const program = wrapped(fixture.program, (region, named) => (frame) => {
    const result = region(frame);
    // main's frame as saved at its call, its destination slot given a value before greet returns into it.
    if (named === "file 0" && frame.place === 0) {
      caller = frame;
      frame.slots[0] = "occupied";
    }
    return result;
  });
  const running = createFreshGeneratedSession(
    loadBuild(fixture.plan, fixture.table, program),
    FRESH,
  );
  assert.throws(() => running.run());
  assert.equal(caller?.slots[0], "occupied");
});

test("a region's result is one of the closed list: a call it did not return, or a value of no native kind, ends the session", async () => {
  const fixture = await waitingFixture("call");
  const runWith = (greet: (rt: GeneratedLibrary) => Region) => {
    const program: ProgramFunction<GeneratedLibrary> = (rt) => ({
      files: fixture.program(rt).files,
      functions: { 1: greet(rt) },
    });
    return createFreshGeneratedSession(loadBuild(fixture.plan, fixture.table, program), FRESH);
  };
  const { entryInstruction, endInstruction } = fixture.plan.functions[0]!;
  const dropped = runWith((rt) => () => {
    // At a place of greet's own.
    rt.call(
      placesOf(fixture.table).findIndex(
        ({ instruction }) => instruction >= entryInstruction && instruction < endInstruction,
      ),
      ["again"],
    );
    return "dropped";
  });
  assert.throws(() => dropped.run(), /called without returning rt.CALL/);
  // An object like `rt.CALL`, not it.
  const lookalike = runWith(() => () => Object.freeze({ call: true as const }));
  assert.throws(() => lookalike.run(), /does not return/);
});

test("a view shows an activation record once: its frames share one published view of its bindings", async () => {
  const running = await counted("shared", new Map(), 20);
  running.run();
  const [main, mark] = running.inspectState().chain;
  assert.deepEqual(main?.bindings, [{ name: "seen", value: "none" }]);
  assert.equal(mark?.bindings, main?.bindings);
});

test("a session of generated code calls the host's functions before and after a wait, also restored and forked at every stop", async () => {
  const received: number[][] = [];
  const host = () => {
    const calls: number[] = [];
    received.push(calls);
    return {
      hostThing: ({ positional }: { positional: readonly unknown[] }) => {
        calls.push(Number(positional[0]));
        return `call ${calls.length}`;
      },
    };
  };
  const played = await playFixture("host", {
    fresh: FRESH,
    host,
    record: { answers: 5 },
    continued: true,
  });
  assert.equal(played.ending, "halted");
  // Each traversal's calls, the plain play's and each continuation's, whose restored and forked sessions share a record.
  assert.ok(received.length >= 4);
  for (const calls of received) assert.deepEqual(calls, [1, 2]);
  // Without the function, the play fails at its first call.
  assert.equal(
    (await playFixture("host", { fresh: FRESH, record: { answers: 5 } })).ending,
    "failed",
  );
});

test("a session of generated code admits the host's functions as capabilities.builtins, refusing the listed malformed values by name", async () => {
  const fixture = await waitingFixture("host");
  const build = loadBuild(fixture.plan, fixture.table, fixture.program);
  // Without the function the session fails at its first call: a save of its end.
  const ended = createFreshGeneratedSession(build, FRESH);
  ended.run();
  const text = ended.exportSave();
  for (const [given, message] of [
    [5, "capabilities.builtins must be an object."],
    [null, "capabilities.builtins must be an object."],
    [{ hostThing: 3 }, "capabilities.builtins.hostThing must be a function."],
  ] as const) {
    // EVIDENCE: fixture: values a host outside TypeScript may give.
    const wrong = given as never;
    assert.throws(() => createFreshGeneratedSession(build, FRESH, wrong), { message });
    assert.throws(() => restoreGeneratedSession(build, text, wrong), { message });
  }
});
