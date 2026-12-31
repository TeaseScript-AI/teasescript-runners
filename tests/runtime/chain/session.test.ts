import assert from "node:assert/strict";
import { testPlace } from "../../helpers/resume-place.js";
import { readdirSync } from "node:fs";

import { PlanControlFlow } from "../../../src/plan/control-flow.js";
import { type InstructionPlan, startupDeclarations } from "../../../src/plan/model.js";
import { resumeRows } from "../../../src/plan/resume-rows.js";
import { planWaits } from "../../../src/plan/waits.js";
import {
  GeneratedBuildRefused,
  loadBuild,
  type ProgramFunction,
} from "../../../src/runtime/chain/build.js";
import {
  type ChainFrame,
  chainRoots,
  copyFrame,
  frameRoots,
  rootFrame,
} from "../../../src/runtime/chain/chain.js";
import { generatedExecution } from "../../../src/runtime/chain/driver.js";
import { createActivationRecord } from "../../../src/runtime/snapshot/save-records.js";
import {
  createFreshGeneratedSession,
  freshGeneratedState,
  generatedSessionState,
  type GeneratedEvent,
  type GeneratedRuntimeSession,
} from "../../../src/runtime/chain/session.js";
import { validatedPlanSha256 } from "../../../src/plan/plan-hash.js";
import { awaitEntries } from "../../../src/runtime/entries/await.js";
import { RUNTIME_ABI } from "../../../src/runtime/entries/abi.js";
import type { GeneratedLibrary } from "../../../src/runtime/entries/library.js";
import type { NativeValue } from "../../../src/runtime/native/values/native-value.js";
import { RuntimeSessionError } from "../../../src/runtime/errors.js";
import { RuntimeDebugContext } from "../../../src/runtime/debug/debug-trace.js";
import { dropUnreachableRecordsFrom } from "../../../src/runtime/snapshot/record-collection.js";
import type { SerializableRuntimeValue } from "../../../src/values/value-shapes.js";
import { compileValidPlan } from "../../helpers/compile-valid-plan.js";
import { OLDER_LEVELS, OTHER_LEVELS } from "../../helpers/interface-levels.js";
import type { MalformedTable } from "../../helpers/malformed-table.js";
import {
  checkSayStaging,
  checkSpeakerStaging,
} from "../../helpers/generated-play/session-state-contract.js";
import { directState } from "../../helpers/expected-play/direct-state.js";
import { ProgramTable } from "../../../src/compiler/javascript/places.js";
import { planAnalyses } from "../../../src/plan/plan-analyses.js";
import { expectedTest, fieldOf, playFixture } from "../../helpers/expected-play/expected-play.js";
import {
  FIXTURE_COMPILE_OPTIONS,
  waitingFixture,
  waitingPlan,
  withHooks,
} from "../../helpers/generated-waiting/waiting-side.js";
import type { GeneratedTable } from "../../../src/plan/generated-table.js";

// A session of generated code run to a stop and on: the fixtures in `tests/helpers/generated-waiting/`,
// played as their rows state and driven through the session's operations.

const test = expectedTest(import.meta.url);
const FRESH = { seed: 7 };

/** A fresh session of fixture `name`, its program wrapped by `wrap` when given. */
async function session(
  name: string,
  wrap: (program: ProgramFunction<GeneratedLibrary>) => ProgramFunction<GeneratedLibrary> = (
    program,
  ) => program,
): Promise<GeneratedRuntimeSession> {
  const fixture = await waitingFixture(name);
  return createFreshGeneratedSession(loadBuild(fixture.table, wrap(fixture.program)), FRESH);
}

/** A program whose root region counts its entries in `count`, and throws when `fail` says so for an entry. */
function counted(
  count: { entries: number },
  fail: (entry: number) => boolean,
): (program: ProgramFunction<GeneratedLibrary>) => ProgramFunction<GeneratedLibrary> {
  return (program) => (rt) => {
    const parts = program(rt);
    return {
      ...parts,
      files: parts.files.map((file) => (frame) => {
        count.entries += 1;
        if (fail(count.entries)) throw new Error(`entry ${count.entries}`);
        return file(frame);
      }),
    };
  };
}

/** The kinds of `events`, and the kind and place of each delay's or reading time's request and settlement. */
function shape(events: readonly GeneratedEvent[]): string[] {
  return events.map((event) => {
    if (event.kind === "actionRequested") {
      const action = event.action;
      return action.kind === "delay" || action.kind === "chatPacingGate"
        ? `actionRequested ${action.kind} ${action.place}`
        : event.kind;
    }
    if (event.kind === "actionCompleted") {
      const settlement = event.settlement;
      return "place" in settlement
        ? `actionCompleted ${settlement.actionKind} ${settlement.place}`
        : event.kind;
    }
    return event.kind;
  });
}

/** Observes the deadline of the session's foreground action. */
function observeDeadline(running: GeneratedRuntimeSession) {
  const action = running.view().foregroundAction;
  assert.ok(action !== null && (action.kind === "delay" || action.kind === "chatPacingGate"));
  return running.observeTime(action.deadlineMs);
}

test("a reading time and a delay are requested, settled by place and continued, through the entries and both events", async () => {
  const running = await session("paced-say");
  // The say's reading time waits at its await, `2 · 0 + 1`.
  assert.deepEqual(shape(running.run().events), ["say", "actionRequested chatPacingGate 1"]);
  assert.equal(running.view().place, 1);
  assert.deepEqual(shape(observeDeadline(running).events), ["actionCompleted chatPacingGate 1"]);
  assert.equal(running.view().status, "running");
  assert.deepEqual(shape(running.run().events), ["say", "actionRequested chatPacingGate 3"]);
  assert.deepEqual(shape(observeDeadline(running).events), ["actionCompleted chatPacingGate 3"]);
  // The wait is instruction 3: its delay and its settlement name its await, 7, never the place before it, 6.
  assert.deepEqual(shape(running.run().events), ["say", "actionRequested delay 7"]);
  const delay = running.view().foregroundAction;
  assert.ok(delay?.kind === "delay");
  const settled = observeDeadline(running);
  assert.deepEqual(shape(settled.events), ["actionCompleted delay 7"]);
  assert.deepEqual(settled.outcome, { kind: "observed", currentSessionTimeMs: delay.deadlineMs });
  assert.equal(running.inspectState().state.lastSettlement?.actionKind, "delay");
});

test("a waiting session runs nothing when run again, and re-enters its frame at its await once the delay settled", async () => {
  const count = { entries: 0 };
  // An entry past the fourth would be a frame re-entered while its delay is pending, again and again.
  const running = await session(
    "wait",
    counted(count, (entry) => entry > 4),
  );
  running.run();
  assert.equal(count.entries, 1);
  const before = running.inspectState();
  assert.deepEqual(running.run().events, []);
  assert.equal(count.entries, 1);
  assert.deepEqual(running.inspectState(), before);
  observeDeadline(running);
  assert.equal(count.entries, 1, "observing time runs no code");
  assert.deepEqual(shape(running.run().events), ["actionRequested delay 5"]);
  assert.equal(count.entries, 2);
});

test("results and views are detached: changing them changes neither the state nor a later result", async () => {
  const running = await session("wait");
  const ran = running.run();
  const request = ran.events[0];
  assert.ok(request?.kind === "actionRequested");
  const before = running.inspectState();
  assert.throws(() => Object.assign(request.action, { deadlineMs: 1 }), TypeError);
  const view = running.view();
  assert.ok(view.foregroundAction !== null);
  assert.throws(() => Object.assign(view.foregroundAction!, { deadlineMs: 1 }), TypeError);
  assert.deepEqual(running.inspectState(), before);
  const kept = running.view().foregroundAction;
  assert.ok(kept?.kind === "delay" && kept.deadlineMs === 1000);
});

test("an operation that throws ends the session: each listed later call throws with its cause", async () => {
  const running = await session(
    "wait",
    counted({ entries: 0 }, (entry) => entry === 2),
  );
  running.run();
  // An invalid observation is today's outcome, and a refusal before an operation starts: neither changes nor ends it.
  assert.equal(running.observeTime(Number.NaN).outcome.kind, "invalidObservation");
  assert.throws(
    () => running.pressPermanentButton(1, { debugTrace: new RuntimeDebugContext() }),
    TypeError,
  );
  observeDeadline(running);
  assert.throws(() => running.run(), { message: "entry 2" });
  for (const call of [
    () => running.run(),
    () => running.observeTime(5_000),
    () => running.observeTime(Number.NaN),
    () => running.observeTime(5_000, [{}]),
    () => running.completeAction({}),
    () => running.updateInteraction({}),
    () => running.reportMediaLoad(1, {}),
    () => running.pressPermanentButton(1),
    () => running.view(),
    () => running.inspectState(),
    () => running.fork(),
  ])
    assert.throws(call, (error: unknown) => {
      assert.ok(error instanceof RuntimeSessionError);
      assert.ok(error.cause instanceof Error && error.cause.message === "entry 2");
      return true;
    });
});

test("a fork continues on its own: its frame's slots and state are copies", async () => {
  const running = await session("repeat");
  running.run();
  const fork = running.fork();
  const forked = fork.inspectState();
  // The first round waits with one round left and its word set.
  assert.deepEqual(forked.chain[0]?.slots, [1, "tick"]);
  observeDeadline(running);
  const ran = running.run();
  assert.deepEqual(fork.inspectState(), forked);
  observeDeadline(fork);
  assert.deepEqual(fork.run().events, ran.events);
  assert.deepEqual(fork.inspectState(), running.inspectState());
});

test("the chain's roots keep what a slot, a loop's items from its position on and a top-level variable reach", () => {
  const handle = (messageId: number): NativeValue =>
    Object.freeze({ kind: "messageHandle", messageId });
  const frame = rootFrame(0, testPlace(0), { list: Array(3) });
  frame.slots[0] = [handle(1)];
  frame.slots[1] = { items: [handle(2), handle(3)], start: 0, length: 2, base: 0 };
  frame.slots[2] = 1;
  frame.activation.bindings.set("kept", handle(4));
  const records = {
    liveMessages: [1, 2, 3, 4, 5].map((messageId) => ({ messageId, sourceText: "" })),
    settledMedia: [],
    settledTimers: [],
  };
  dropUnreachableRecordsFrom(
    records,
    chainRoots([frame], () => ({
      list: Array(3),
      sources: new Map([[1, { position: 2, pairs: false, loopStart: 0, target: 0 }]]),
      references: new Map(),
      records: new Map(),
    })),
  );
  assert.deepEqual(
    records.liveMessages.map(({ messageId }) => messageId),
    [1, 3, 4],
  );
});

/** A generated table of `plan`, whose code names no place of its own, by generator 3. */
function emptyTable(plan: InstructionPlan): GeneratedTable {
  const table = new ProgramTable(plan, validatedPlanSha256(plan)).table(planAnalyses(plan));
  return { ...table, generator: 3 };
}

test("the build load refuses a table without its generator, interface level, facts or plan's revision, or of an interface level the engine does not run, before the module runs, and takes each level it runs", () => {
  const plan = compileValidPlan("wait 1 s\nexit");
  let ran = false;
  const program = () => {
    ran = true;
    return { files: [], functions: {} };
  };
  const valid = emptyTable(plan);
  const { runtimeAbi: _runtimeAbi, ...withoutLevel } = valid;
  for (const table of [
    withoutLevel,
    { ...valid, generator: 0 },
    { ...valid, facts: undefined },
    { ...valid, runtimeAbi: 1.5 },
    { ...valid, planVersion: "26" },
    { ...valid, planVersion: undefined },
  ] satisfies readonly MalformedTable[])
    assert.throws(() => loadBuild(table, program), TypeError);
  // Another interface's table, whose format is none this runtime knows.
  const runs = [...OLDER_LEVELS.slice(0, 1), RUNTIME_ABI].join(" to ");
  for (const runtimeAbi of OTHER_LEVELS)
    assert.throws(
      () => loadBuild({ runtimeAbi, facts: null } satisfies MalformedTable, program),
      (error) =>
        error instanceof GeneratedBuildRefused &&
        error.reason === "engine interface" &&
        error.message ===
          `The generated table needs engine interface ${runtimeAbi}; this runtime runs ${runs}.`,
    );
  assert.equal(ran, false);
  for (const runtimeAbi of OLDER_LEVELS)
    assert.equal(
      loadBuild({ ...valid, runtimeAbi } satisfies GeneratedTable, program).code.runtimeAbi,
      runtimeAbi,
    );
  const { code, planVersion } = loadBuild(valid, program);
  assert.equal(planVersion, plan.version);
  assert.deepEqual(code, {
    plan: `sha256:${validatedPlanSha256(plan)}`,
    generator: 3,
    runtimeAbi: RUNTIME_ABI,
  });
});

// Its play through the references, plainly and saved and restored at each stop, is its row in `expected/fixtures.json`.
test("a module holding prepared references between stops has released the first one by the second stop", async () => {
  // At the second stop, the first reference released and its slot unset.
  const running = await session("reference-store");
  running.run();
  observeDeadline(running);
  running.run();
  assert.deepEqual(
    running.inspectState().chain.map((frame) => frame.slots),
    [[{ unset: true }, { unset: true }]],
  );
});

/**
 * The play of fixture `name` against the test's next row, `hostThing(n)` giving `answer(n)`, as `options` adds: a play
 * continued at every stop, the warnings the fixture's compile gives.
 */
const played = (
  name: string,
  answer?: (n: unknown) => SerializableRuntimeValue,
  options: { readonly continued?: true; readonly warnings?: readonly string[] } = {},
) =>
  playFixture(name, {
    fresh: FRESH,
    record: { answers: 5 },
    ...options,
    ...(answer === undefined
      ? {}
      : {
          host: () => ({
            hostThing: ({ positional }: { positional: readonly unknown[] }) =>
              answer(positional[0]),
          }),
        }),
  });

test("a function that returns holding a prepared reference has it released by the driver, as today's dropped its temporaries: its read frozen by a replaced root and a later store into the root play as its row, also restored and forked at each stop", async () => {
  assert.equal((await played("return-handle", undefined, { continued: true })).ending, "halted");
});

test("a goto whose destination reads through a prepared reference held across a call has it released by the driver, as today's dropped the activation's temporaries: a tagged one from the root, one from a function above a held handle, and one from a timer's block, played as their rows, also restored and forked at each stop", async () => {
  for (const how of ["tagged", "function"])
    assert.equal(
      (await played("transfer-handle", () => how, { continued: true })).ending,
      "halted",
      how,
    );
  assert.equal(
    (await played("block-transfer-handle", undefined, { continued: true })).ending,
    "halted",
  );
  // The handles held at the stop inside `idx` and at the destination's first stop: in the function case main's saved at
  // its call and `leave`'s, in the block's the block's; none at the room.
  for (const [name, builtins, first] of [
    ["transfer-handle", { hostThing: () => "function" }, 2],
    ["block-transfer-handle", undefined, 1],
  ] as const) {
    const fixture = await waitingFixture(name);
    const seen: { rt?: GeneratedLibrary } = {};
    const running = createFreshGeneratedSession(
      loadBuild(fixture.table, (rt) => {
        seen.rt = rt;
        return fixture.program(rt);
      }),
      FRESH,
      builtins,
    );
    running.run();
    // The block's timer fires at 1 s, under main's wait.
    if (builtins === undefined) {
      running.observeTime(1000);
      running.run();
    }
    assert.equal(seen.rt!.pending, first, name);
    observeDeadline(running);
    running.run();
    assert.equal(seen.rt!.pending, 0, name);
  }
});

test("an index read whose receiver is read through a prepared reference names it by that reference as it stands, at the root and in a function, there also restored and forked at each stop", async () => {
  for (const how of ["box", "function", "lists", "dict", "number"]) {
    // The function's named property handle is held across the stop: restored and forked, it names the receiver as well.
    const options = how === "function" ? { continued: true as const } : {};
    const play = await played("receiver-names", (n) => (n === 1 ? how : 5), {
      ...options,
      warnings: ["TSV043"],
    });
    assert.equal(play.ending, "failed", how);
  }
});

test("a compound assignment's read of its target through the prepared reference names the receiver by it: a property and a key", async () => {
  for (const how of ["crate", "inventory"]) {
    const present = { kind: "object" as const, properties: [{ name: "present", value: 1 }] };
    assert.equal(
      (await played("compound-names", (n) => (n === 1 ? how : present))).ending,
      "failed",
      how,
    );
  }
});

test("at a stop a frame holds its handle in its reference's slot, rooted at a global, its record's binding or a local's slot", async () => {
  /** The slots of each frame of fixture `name`'s session at its first stop. */
  const slotsAtStop = async (name: string) => {
    const running = await session(name);
    running.run();
    assert.equal(running.view().status, "waiting", name);
    return running.inspectState().chain.map((frame) => frame.slots);
  };
  const unset = { unset: true };
  assert.deepEqual(await slotsAtStop("reference-across-ask"), [
    [{ reference: { root: { global: "dom" }, path: [], detached: false } }, unset],
  ]);
  // Main stands at `f`'s call, `f` at `g`'s with its local `v` set; `g` waits.
  const nested = await slotsAtStop("reference-nested-calls");
  assert.deepEqual(nested[0], [
    { reference: { root: { activation: 0, name: "box" }, path: [], detached: false } },
    unset,
  ]);
  assert.deepEqual(nested[1]!.slice(1), [
    { reference: { root: { slot: 0 }, path: [], detached: false } },
    unset,
  ]);
  // `f` replaced `a.b`: main's reference still holds its root and path, which lead to the new one (V30 §5).
  assert.deepEqual((await slotsAtStop("reference-frozen"))[0]![0], {
    reference: {
      root: { activation: 0, name: "a" },
      path: [{ kind: "property", name: "b" }],
      detached: false,
    },
  });
});

test("a fork at a stop gives each held handle the fork's owners: its stores change the fork's values, not the original's", async () => {
  const running = await session("reference-nested-calls");
  running.run();
  const fork = running.fork();
  /** What `box` and `f`'s `v` hold, or `v`'s frame gone. */
  const values = (side: GeneratedRuntimeSession) => {
    const chain = side.inspectState().chain;
    return [chain[0]!.bindings, chain[1]?.slots[0]];
  };
  const object = (name: string, value: number) => ({
    kind: "object",
    properties: [{ name, value }],
  });
  const before = [[{ name: "box", value: object("n", 0) }], object("x", 0)];
  assert.deepEqual(values(fork), before);
  observeDeadline(fork);
  fork.run();
  assert.equal(fork.view().status, "halted");
  assert.deepEqual(values(fork), [[{ name: "box", value: object("n", 1) }], undefined]);
  assert.deepEqual(values(running), before);
  observeDeadline(running);
  running.run();
  assert.deepEqual(values(running), values(fork));
});

test("a prepared path's index step faults as its rows state: a dict's missing key at the access, a list's position out of range at the key", async () => {
  for (const { receiver, key } of [
    { receiver: { kind: "dict" as const, entries: [] }, key: "b" },
    { receiver: { kind: "list" as const, items: [] }, key: 5 },
  ]) {
    const play = await played("prepare-index-place", (n) => (n === 1 ? receiver : key), {
      warnings: ["TSV043", "TSV043", "TSV043"],
    });
    assert.equal(play.ending, "failed", receiver.kind);
  }
});

test("a module naming a place its table lacks fails at the place's first use with the runtime's own defect", async () => {
  // A missing global's fault is the first use of its place.
  const running = await session("wait", (program) => (rt) => ({
    files: [
      (frame) => {
        rt.global({ name: "missing" }, 999);
        return program(rt).files[0]!(frame);
      },
    ],
    functions: {},
  }));
  assert.throws(
    () => running.run(),
    /Generated code named place 999, which its table does not have/,
  );
});

test("no region runs while the program is made: a place named then is refused as no running region's", async () => {
  const call = await waitingFixture("call");
  const operand = { place: 2, label: null, name: null, literal: false };
  const read = { object: operand, index: operand };
  const named: Readonly<Record<string, (rt: GeneratedLibrary) => void>> = {
    declare: (rt) => rt.declare({ name: "x" }, 2),
    binary: (rt) => void rt.binary({ operator: "+", left: operand, right: operand }, 2, 1, 2),
    index: (rt) => void rt.index(read, 2, [1], 0),
    receiver: (rt) => rt.receiver(read, 2, [1]),
  };
  for (const [entry, name] of Object.entries(named)) {
    const early: ProgramFunction<GeneratedLibrary> = (rt) => {
      name(rt);
      return call.program(rt);
    };
    assert.throws(
      () => createFreshGeneratedSession(loadBuild(call.table, early), FRESH).run(),
      /named place 2, which is not of the running frame's region/,
      entry,
    );
  }
});

test("save writes only the slots it is given: a skipped one, as a promoted slot, and the slot array stay", async () => {
  const fixture = await waitingFixture("wait");
  const build = loadBuild(fixture.table, fixture.program);
  const { state, globals, speakers } = freshGeneratedState(build, FRESH);
  const chain: ChainFrame[] = [];
  const rt = awaitEntries(
    generatedSessionState(build, state, globals, speakers, ...withHooks(build, speakers)),
    build,
    { chain, request: null, region: -1 },
  );
  const frame = rootFrame(0, testPlace(0), { list: Array(3) });
  chain[0] = frame;
  frame.slots[1] = [5];
  const slots = frame.slots;
  // Index 1 is a promoted slot: `save` is not given it.
  const values = [1];
  values[2] = 2;
  // The wait's await, a resume row's place.
  const place = [...build.awaits.keys()][0]!;
  rt.save(frame, place, values);
  assert.equal(frame.slots, slots);
  assert.deepEqual(frame.slots, [1, [5], 2]);
  assert.equal(frame.place, place);
});

test("a fork's frame copies a composite value of its activation: changing the copy leaves the original", () => {
  const facts = { list: [], sources: new Map(), references: new Map(), records: new Map() };
  const frame = rootFrame(0, testPlace(0), facts);
  frame.activation.bindings.set("xs", [[7]]);
  const fork = copyFrame(frame, facts, new Map(), new Map());
  const copied = fork.activation.bindings.get("xs");
  assert.ok(Array.isArray(copied) && Array.isArray(copied[0]));
  copied[0].push(8);
  assert.deepEqual(frame.activation.bindings.get("xs"), [[7]]);
});

test("the roots of a loop over pairs start at twice its position: the next round's key and value", () => {
  const facts = {
    list: Array(2),
    sources: new Map([[0, { position: 1, pairs: true, loopStart: 0, target: 0 }]]),
    references: new Map(),
    records: new Map(),
  };
  const frame = rootFrame(0, testPlace(0), facts);
  frame.slots[0] = { items: ["old key", [1], "new key", [2]], start: 0, length: 2, base: 0 };
  frame.slots[1] = 1;
  assert.deepEqual([...frameRoots(frame, facts)], ["new key", [2], 1]);
});

test("an observation back in time keeps the latest time observed, as its row states", async () => {
  const played = await playFixture("wait", {
    fresh: FRESH,
    operations: [
      { kind: "run" },
      { kind: "observeTime", nowMs: 80, reports: [] },
      { kind: "observeTime", nowMs: 20, reports: [] },
    ],
    continued: true,
  });
  assert.equal(fieldOf(played.operations[2]?.state, "observedSessionTimeMs"), 80);
});

test("the generated session's state keeps the stage and commit contract a say is owed", async () => {
  const fixture = await waitingFixture("paced-say");
  const build = loadBuild(fixture.table, fixture.program);
  // The first say's reading time waits at its own await place, `2 * 0 + 1`.
  checkSayStaging(() => {
    const { state, globals, speakers } = freshGeneratedState(build, FRESH);
    return generatedSessionState(build, state, globals, speakers, ...withHooks(build, speakers));
  }, testPlace(1));
});

test("the generated session's state keeps a say's stage and commit contract with a running block's parked action", async () => {
  // A timer's block waits, the main wait it interrupted parked: a say then owes the parked action's completion event its
  // number too.
  const fixture = await waitingFixture("timer-block-bridge");
  const build = loadBuild(fixture.table, fixture.program);
  const running = createFreshGeneratedSession(build, FRESH);
  running.run();
  running.observeTime(1_000);
  running.run();
  running.observeTime(3_000);
  const parked = running.inspectState().state.foregroundAction;
  assert.ok(parked?.kind === "delay");
  running.run();
  const block = running.inspectState().chain[1];
  assert.ok(block?.kind === "block" && block.functionId !== undefined);
  const { functionId } = block;
  assert.notEqual(running.view().foregroundAction?.actionId, parked.actionId);
  const paced = await waitingFixture("paced-say");
  const pacedBuild = loadBuild(paced.table, paced.program);
  // The first say's reading time waits at its own await place, `2 * 0 + 1`.
  checkSayStaging(
    () => {
      const { state, globals, speakers } = freshGeneratedState(pacedBuild, FRESH);
      return generatedSessionState(
        pacedBuild,
        state,
        globals,
        speakers,
        ...withHooks(pacedBuild, speakers),
      );
    },
    testPlace(1),
    () => {
      const { state } = directState(fixture.plan, {
        built: fixture.table,
        adopt: running.inspectState(),
      });
      // The running block's frame, which the session keeps private: its interruption holds the main wait it parked,
      // the foreground action before the block ran, which is all a say reads of it.
      const frame: ChainFrame = {
        kind: "block",
        functionId,
        place: testPlace(block.place),
        slots: [],
        activation: createActivationRecord(0, 0),
        captures: [],
        interruption: {
          timerId: 2,
          dueAtMs: 3_000,
          startedAtMs: 3_000,
          suspendedAction: parked,
          currentRoundInBlock: true,
          endedRoundMs: null,
        },
      };
      return {
        ...state,
        execution: generatedExecution(
          build,
          state.speakers,
          [frame],
          () => null,
          () => {
            throw new Error("This state settles no timer round.");
          },
        ),
      };
    },
  );
});

test("the generated session's state keeps the speakers' stage and commit contract", async () => {
  const fixture = await waitingFixture("paced-say");
  const build = loadBuild(fixture.table, fixture.program);
  checkSpeakerStaging(() => {
    const { state, globals, speakers } = freshGeneratedState(build, FRESH);
    return generatedSessionState(build, state, globals, speakers, ...withHooks(build, speakers));
  });
});

test("no resume row stands inside the startup in the single-file fixtures or three startup examples: each row's instruction is at or after its file's entry", () => {
  const modules = "tests/helpers/generated-waiting/modules";
  const fixtures = readdirSync(modules)
    .filter((name) => name.endsWith(".tease"))
    .map((name) => name.slice(0, -".tease".length));
  // Declarations of each kind, the default speaker and the profile copy beside them, and blocks a startup could
  // precede: a timer whose handler stops media, and a button whose handler waits.
  const declaring = [
    "global n = 1\nspeaker vera { }\nspeaker vera\nplayer.copyFrom(playerProfile)\nlet m = n + 1\nwait 1 s\nexit",
    'global n = 1\nlet music = playAudio async "music.mp3"\ntimer async 2 s {\n  music.stop()\n}\nwait 5 s\nexit',
    'speaker vera { }\nglobal d = 2 s\nshowPermanentButton "Add one" {\n  wait d\n}\nwait 1 s\nexit',
  ];
  // (each fixture as `waitingPlan` compiles it, with its `FIXTURE_WARNINGS`)
  const compiled: (readonly [string, () => InstructionPlan])[] = [
    ...fixtures.map((name) => [name, () => waitingPlan(name)] as const),
    ...declaring.map(
      (source) => [source, () => compileValidPlan(source, FIXTURE_COMPILE_OPTIONS)] as const,
    ),
  ];
  for (const [label, compile] of compiled) {
    const plan = compile();
    const flow = new PlanControlFlow(plan);
    for (const place of resumeRows(plan, planWaits(plan)).places.keys()) {
      const instruction = Math.floor(place / 2);
      const file = plan.files[flow.fileOf(Math.min(instruction, plan.instructions.length - 1))]!;
      assert.ok(instruction >= file.entryInstruction, `place ${place} in ${JSON.stringify(label)}`);
    }
  }
  for (const source of declaring)
    assert.ok(startupDeclarations(compileValidPlan(source).instructions).length > 0, source);
});
