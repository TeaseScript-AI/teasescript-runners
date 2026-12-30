import assert from "node:assert/strict";
import { testPlace } from "../../helpers/resume-place.js";
import { readFileSync } from "node:fs";

import {
  frameRegion,
  type GeneratedBuild,
  loadBuild,
  type ProgramFunction,
  type Region,
} from "../../../src/runtime/chain/build.js";
import { type ChainFrame, rootFrame } from "../../../src/runtime/chain/chain.js";
import {
  createFreshGeneratedSession,
  freshGeneratedState,
  type GeneratedRuntimeSession,
  generatedSessionState,
} from "../../../src/runtime/chain/session.js";
import type { GeneratedLibrary } from "../../../src/runtime/entries/library.js";
import { awaitEntries } from "../../../src/runtime/entries/await.js";
import { RuntimeFault } from "../../../src/runtime/errors.js";
import type { PendingReference } from "../../../src/runtime/native/operations/prepared-references.js";
import { createSourcePosition, createSourceSpan } from "../../../src/source.js";
import {
  FIXTURE_COMPILE_OPTIONS,
  generatedFixture,
  waitingFixture,
  withHooks,
} from "../../helpers/generated-waiting/waiting-side.js";
import { compileValidPlan } from "../../helpers/compile-valid-plan.js";
import { expectedTest, fieldOf, playFixture } from "../../helpers/expected-play/expected-play.js";

// `exit` and faults on the chain: the fixtures in `tests/helpers/generated-waiting/`, played as their rows
// state through the session's end and the operations after it.

const test = expectedTest(import.meta.url);
const FRESH = { seed: 7 };

/** A fresh session of fixture `name`, its regions wrapped by `wrap` when given. */
async function session(
  name: string,
  wrap: (region: Region, named: string) => Region = (region) => region,
  fresh = FRESH,
): Promise<GeneratedRuntimeSession> {
  const fixture = await waitingFixture(name);
  const program: ProgramFunction<GeneratedLibrary> = (rt) => {
    const parts = fixture.program(rt);
    const functions: Record<number, Region> = {};
    for (const [id, region] of Object.entries(parts.functions))
      functions[Number(id)] = wrap(region, `function ${id}`);
    return { files: parts.files.map((region, index) => wrap(region, `file ${index}`)), functions };
  };
  return createFreshGeneratedSession(loadBuild(fixture.plan, fixture.table, program), fresh);
}

/** Runs `running` to its end, observing each wait's deadline. */
function toEnd(running: GeneratedRuntimeSession): void {
  running.run();
  for (let turn = 0; turn < 20; turn += 1) {
    const action = running.view().foregroundAction;
    if (action === null || (action.kind !== "delay" && action.kind !== "chatPacingGate")) return;
    running.observeTime(action.deadlineMs);
    running.run();
  }
}

test("after the end, run and observeTime run nothing and record the time, as their rows state", async () => {
  for (const [name, status] of [
    ["exit-callee", "halted"],
    ["fault-callee", "failed"],
  ] as const) {
    const run = { kind: "run" } as const;
    const at = (nowMs: number) => ({ kind: "observeTime", nowMs, reports: [] }) as const;
    const played = await playFixture(name, {
      fresh: FRESH,
      operations: [run, at(1000), run, at(2000), run, run, at(9000), run],
      continued: true,
    });
    const after = played.operations.slice(5);
    assert.deepEqual(
      after.map(({ events, state }) => [events, fieldOf(state, "status")]),
      [
        [[], status],
        [[], status],
        [[], status],
      ],
      name,
    );
    assert.equal(fieldOf(after[1]?.state, "observedSessionTimeMs"), 9000, name);
  }
});

test("exit from a callee keeps the bottom root frame with its record, its slots unset; every other frame goes", async () => {
  const running = await session("exit-callee");
  toEnd(running);
  const { state, chain } = running.inspectState();
  assert.equal(state.status, "halted");
  // main last saved itself at its call of outer, 2 · 2, holding two()'s result in its first slot.
  assert.deepEqual(
    chain.map(({ kind, place, slots, bindings }) => ({ kind, place, slots, bindings })),
    [
      {
        kind: "root",
        place: 4,
        slots: [{ unset: true }, { unset: true }],
        bindings: [{ name: "answer", value: "kept" }],
      },
    ],
  );
});

test("a fault in a callee: its catch writes its frame at the fault's instruction, the callers stay as saved", async () => {
  const running = await session("fault-callee");
  toEnd(running);
  const { state, chain } = running.inspectState();
  assert.equal(state.status, "failed");
  assert.deepEqual(
    chain.map(({ kind, place, slots }) => ({ kind, place, slots })),
    [
      { kind: "root", place: 2, slots: [2, { unset: true }] },
      // pick at 2 · 20, its loop's state cleared at the loop's end, `total` 3.
      {
        kind: "function",
        place: 40,
        slots: [
          { kind: "list", items: [1, 2] },
          3,
          { unset: true },
          { unset: true },
          { unset: true },
        ],
      },
    ],
  );
});

test("a failed or halted session is terminal: run enters no region, observeTime settles nothing", async () => {
  for (const name of ["fault-callee", "exit-callee"]) {
    let entries = 0;
    const running = await session(name, (region) => (frame) => {
      entries += 1;
      if (entries > 50) throw new Error("more than 50 entries");
      return region(frame);
    });
    toEnd(running);
    const before = entries;
    assert.deepEqual(running.run().events, []);
    assert.deepEqual(running.observeTime(60_000).events, []);
    assert.deepEqual(running.run().events, []);
    assert.equal(entries, before, name);
  }
});

test("rt.EXIT is a region's result only once exit halted the session; a fault without a place is an internal error", async () => {
  const fixture = await waitingFixture("call");
  const runWith = (greet: (rt: GeneratedLibrary) => Region) => {
    const program: ProgramFunction<GeneratedLibrary> = (rt) => ({
      files: fixture.program(rt).files,
      functions: { 1: greet(rt) },
    });
    return createFreshGeneratedSession(loadBuild(fixture.plan, fixture.table, program), FRESH);
  };
  // main re-entered after an EXIT accepted while running would call greet again and again.
  let entries = 0;
  const exiting = runWith((rt) => () => {
    entries += 1;
    if (entries > 5) throw new Error("more than 5 entries");
    return rt.EXIT;
  });
  assert.throws(() => exiting.run(), /does not return/);
  const span = createSourceSpan(createSourcePosition(0, 0, 0), createSourcePosition(1, 0, 1));
  const unplaced = runWith(() => () => {
    throw new RuntimeFault("TSR001", "no place", span);
  });
  assert.throws(() => unplaced.run(), /without a place of the build is an internal error/);
});

test("rt.fault writes a placed fault's frame once, a promoted index left as it is; anything else it leaves", async () => {
  const fixture = await waitingFixture("wait");
  const build = loadBuild(fixture.plan, fixture.table, fixture.program);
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
  frame.slots[2] = 7;
  const span = createSourceSpan(createSourcePosition(0, 0, 0), createSourcePosition(1, 0, 1));
  const fault = new RuntimeFault("TSR025", "out of range", span).at(1);
  // Index 1 is a promoted slot, an elision; index 2 is unset, present.
  const values: (number | undefined)[] = [1];
  values[2] = undefined;
  rt.fault(fault, frame, values);
  const written = [1, [5], undefined];
  assert.deepEqual(frame.slots, written);
  assert.equal(frame.place, 2 * build.places[1]!.instruction);
  frame.place = testPlace(99);
  rt.fault(fault, frame, [9, 9, 9]);
  rt.fault(new RuntimeFault("TSR025", "no place", span), frame, [9, 9, 9]);
  rt.fault(new Error("not a fault"), frame, [9, 9, 9]);
  assert.deepEqual(frame.slots, written);
  assert.equal(frame.place, 99);
});

test("a fault while a prepared reference is held, at the root and in a function entered after a wait, plays as its rows, also restored and forked at each stop", async () => {
  // A number fails at the store (TSR050); `true` is stored. With no host function both fail at the call (TSR011), the
  // fixtures' default plays (`fixture-plays.test.ts`).
  for (const name of ["reference-fault-root", "reference-fault-callee"])
    for (const [value, ended] of [
      [3, "failed"],
      [true, "halted"],
    ] as const) {
      const played = await playFixture(name, {
        fresh: FRESH,
        host: () => ({ hostThing: () => value }),
        record: { answers: 5 },
        continued: true,
        warnings: ["TSV043"],
      });
      assert.equal(played.ending, ended, `${name} ${value}`);
    }
});

test("rt.fault keeps a handle whose path ended and unsets one still being prepared, given or promoted", async () => {
  const fixture = await waitingFixture("reference-store");
  const build = loadBuild(fixture.plan, fixture.table, fixture.program);
  const { state, globals, speakers } = freshGeneratedState(build, FRESH);
  const chain: ChainFrame[] = [];
  const rt = awaitEntries(
    generatedSessionState(build, state, globals, speakers, ...withHooks(build, speakers)),
    build,
    { chain, request: null, region: -1 },
  );
  const handle = (ended: boolean): PendingReference => ({
    owner: null,
    key: null,
    name: null,
    path: [],
    capturedRoot: 1,
    detached: true,
    speaker: null,
    preparing: ended ? null : { value: 1 },
  });
  const span = createSourceSpan(createSourcePosition(0, 0, 0), createSourcePosition(1, 0, 1));
  // Both slots are prepared references: the first given, the second promoted (left off `values`).
  for (const [given, promoted] of [
    [true, false],
    [false, true],
  ] as const) {
    const frame = rootFrame(0, testPlace(0), { list: Array(2) });
    chain[0] = frame;
    const kept = [handle(given), handle(promoted)];
    frame.slots[1] = kept[1];
    rt.fault(new RuntimeFault("TSR050", "wrong kind", span).at(7), frame, [kept[0]]);
    assert.deepEqual(frame.slots, [given ? kept[0] : undefined, promoted ? kept[1] : undefined]);
    assert.equal(frame.place, 2 * build.places[7]!.instruction);
  }
});

test("a fault in a callee keeps the handles its callers hold, as today's keeps their temporaries", async () => {
  // `reference-nested-calls` with `g` failing, once its wait is over, at a lookup the host puts out of range.
  const source = readFileSync(
    "tests/helpers/generated-waiting/modules/reference-nested-calls.tease",
    "utf8",
  );
  const failing = source.replace("  return 1", "  let xs = [1]\n  return xs[hostThing(1)]");
  assert.notEqual(failing, source);
  const fixture = await generatedFixture(
    compileValidPlan(failing, FIXTURE_COMPILE_OPTIONS, ["TSV043"]),
  );
  const build = loadBuild(fixture.plan, fixture.table, fixture.program);
  const running = createFreshGeneratedSession(build, FRESH, { hostThing: () => 10 });
  toEnd(running);
  assert.equal(running.view().status, "failed");
  const state = running.inspectState();
  assert.equal(state.state.failure?.code, "TSR025");
  assert.deepEqual(state.chain[0]!.slots[0], {
    reference: { root: { activation: 0, name: "box" }, path: [], detached: false },
  });
  assert.deepEqual(state.chain[1]!.slots[1], {
    reference: { root: { slot: 0 }, path: [], detached: false },
  });
});

test("a yield or call failing the registry's count is an internal error before the callee is entered; a function's return, a transfer and exit drop what is held", async () => {
  /**
   * A session of fixture `name` whose regions, on giving the driver `result`, first prepare a reference they hold; the
   * frames its regions were entered with, by region, and the session's library.
   */
  const holding = async (name: string, result: (rt: GeneratedLibrary) => ReturnType<Region>) => {
    const fixture = await waitingFixture(name);
    const entered: [string, ChainFrame][] = [];
    const seen: { rt?: GeneratedLibrary; build?: GeneratedBuild<GeneratedLibrary> } = {};
    const program: ProgramFunction<GeneratedLibrary> = (rt) => {
      seen.rt = rt;
      const parts = fixture.program(rt);
      const wrap =
        (region: Region, named: string): Region =>
        (frame) => {
          entered.push([named, frame]);
          const given = region(frame);
          // At the region's first place.
          const place = seen.build!.placeRegions.indexOf(frameRegion(frame));
          if (given === result(rt)) rt.prepareValue({ keepsRoot: false, last: true }, place, 1);
          return given;
        };
      const functions: Record<number, Region> = {};
      for (const [id, region] of Object.entries(parts.functions))
        functions[Number(id)] = wrap(region, `function ${id}`);
      return {
        files: parts.files.map((region, index) => wrap(region, `file ${index}`)),
        functions,
      };
    };
    // A place at each function's entry, for a function whose code names none of its own.
    const entries = fixture.plan.functions.map(({ entryInstruction }) => entryInstruction);
    const table = { ...fixture.table, places: [...fixture.table.places, ...entries] };
    seen.build = loadBuild(fixture.plan, table, program);
    const running = createFreshGeneratedSession(seen.build, FRESH);
    return { running, entered, rt: () => seen.rt! };
  };
  const internal =
    /handed over to the driver at place \d+ with the registry holding \d+ handles, expected \d+/;
  // A yield, a call: the callee is not entered.
  for (const [name, result] of [
    ["wait", (rt: GeneratedLibrary) => rt.YIELD],
    ["call", (rt: GeneratedLibrary) => rt.CALL],
  ] as const) {
    const { running, entered, rt } = await holding(name, result);
    assert.throws(() => toEnd(running), internal, name);
    assert.deepEqual(new Set(entered.map(([named]) => named)), new Set(["file 0"]), name);
    assert.equal(rt().pending, 0, name);
  }
  // A function's return: the driver releases what the returning frame holds, and its caller continues.
  const { running, entered, rt } = await holding("fault-callee", () => 2);
  running.run();
  assert.deepEqual(
    entered.slice(0, 3).map(([named]) => named),
    ["file 0", "function 1", "file 0"],
  );
  assert.equal(rt().pending, 0);
  // A transfer: the driver releases what the departing frame holds; at the destination's first stop none is held.
  const leaving = await holding("goto-file", (library) => library.GOTO);
  leaving.running.run();
  for (
    let turn = 0;
    turn < 3 && !leaving.entered.some(([named]) => named === "file 1");
    turn += 1
  ) {
    const action = leaving.running.view().foregroundAction;
    assert.ok(action !== null && action.kind === "delay");
    leaving.running.observeTime(action.deadlineMs);
    leaving.running.run();
  }
  assert.ok(leaving.entered.some(([named]) => named === "file 1"));
  assert.equal(leaving.running.view().status, "waiting");
  assert.equal(leaving.rt().pending, 0);
  // `exit` ends the session halted, the reference dropped.
  for (const name of ["exit-root", "exit-callee"]) {
    const ending = await holding(name, (library) => library.EXIT);
    toEnd(ending.running);
    assert.equal(ending.running.view().status, "halted", name);
    assert.equal(ending.rt().pending, 0, name);
  }
});

test("a transfer or a function's return with the registry holding fewer handles than the frames below hold is an internal error: no region runs after the departing one", async () => {
  /**
   * The regions a session of fixture `name` enters, in order, when its file 1 or function 1 releases the first handle
   * main prepared (a frame below's) as it gives what `leaves` admits, run until the driver throws; the last is the
   * departing one, marked.
   */
  const releasing = async (
    name: string,
    where: "files" | "functions",
    leaves: (rt: GeneratedLibrary, given: ReturnType<Region>) => boolean,
  ) => {
    const fixture = await waitingFixture(name);
    const mains: PendingReference[] = [];
    const entered: string[] = [];
    const program: ProgramFunction<GeneratedLibrary> = (rt) => {
      // The library itself below, its `prepareField` noting each handle prepared, main's first.
      const spied: GeneratedLibrary = Object.create(rt, {
        prepareField: {
          value: (...args: Parameters<GeneratedLibrary["prepareField"]>) => {
            const handle = rt.prepareField(...args);
            mains.push(handle);
            return handle;
          },
        },
      });
      const parts = fixture.program(spied);
      let departed = false;
      const watch =
        (region: Region, named: string, departs: boolean): Region =>
        (frame) => {
          entered.push(named);
          const given = region(frame);
          if (departs && !departed && leaves(rt, given)) {
            departed = true;
            entered.push(`${named} departing`);
            rt.release(mains[0]!);
          }
          return given;
        };
      const functions: Record<number, Region> = {};
      for (const [id, region] of Object.entries(parts.functions))
        functions[Number(id)] = watch(
          region,
          `function ${id}`,
          where === "functions" && id === "1",
        );
      return {
        ...parts,
        files: parts.files.map((region, index) =>
          watch(region, `file ${index}`, where === "files" && index === 1),
        ),
        functions,
      };
    };
    const running = createFreshGeneratedSession(
      loadBuild(fixture.plan, fixture.table, program),
      FRESH,
    );
    assert.throws(
      () => toEnd(running),
      /left the driver at place \d+ with the registry holding fewer handles than the frames below hold/,
      name,
    );
    return entered;
  };
  // The called room's `end`: main does not resume.
  const room = await releasing("reference-call-file", "files", (rt, given) => given === rt.GOTO);
  assert.equal(room.at(-1), "file 1 departing");
  // `g`'s return of a value, `f` and main below it holding a handle each: `f` does not resume.
  const callee = await releasing(
    "reference-nested-calls",
    "functions",
    (rt, given) =>
      given !== rt.YIELD &&
      given !== rt.CALL &&
      given !== rt.GOTO &&
      given !== rt.EXIT &&
      given !== rt.VOID,
  );
  assert.equal(callee.at(-1), "function 1 departing");
});

test("a reference's slot holding a released handle, one whose path has not ended, or one another slot holds, at a yield is an internal error", async () => {
  const fixture = await waitingFixture("reference-store");
  for (const [label, held] of [
    [
      "released",
      (rt: GeneratedLibrary) => {
        const handle = rt.prepareValue({ keepsRoot: false, last: true }, 0, 1);
        rt.release(handle);
        return handle;
      },
    ],
    [
      "not ended",
      (rt: GeneratedLibrary) => rt.prepareGlobal({ name: "dom", keepsRoot: false, last: false }, 0),
    ],
    // The second slot holds the first one's handle, and the second handle no slot holds.
    [
      "twice",
      (rt: GeneratedLibrary, frame: ChainFrame) => {
        frame.slots[1] = rt.prepareValue({ keepsRoot: false, last: true }, 0, 1);
        rt.prepareValue({ keepsRoot: false, last: true }, 0, 2);
        return frame.slots[1];
      },
    ],
  ] as const) {
    const program: ProgramFunction<GeneratedLibrary> = (rt) => {
      const root = fixture.program(rt).files[0]!;
      return {
        files: [
          (frame) => {
            const given = root(frame);
            if (given === rt.YIELD) frame.slots[0] = held(rt, frame);
            return given;
          },
        ],
        functions: {},
      };
    };
    const running = createFreshGeneratedSession(
      loadBuild(fixture.plan, fixture.table, program),
      FRESH,
    );
    assert.throws(
      () => running.run(),
      /slot \d holding no handle of the registry's after the first as many as the frames below hold whose path has ended, or one an earlier reference slot holds/,
      label,
    );
  }
});

test("rt.pending counts the references held, read live: 0, 1 after a prepare, 0 after its release", async () => {
  const fixture = await waitingFixture("exit-root");
  const counts: number[] = [];
  const program: ProgramFunction<GeneratedLibrary> = (rt) => {
    const parts = fixture.program(rt);
    return {
      files: [
        (frame) => {
          counts.push(rt.pending);
          const handle = rt.prepareValue({ keepsRoot: false, last: true }, 0, 1);
          counts.push(rt.pending);
          rt.release(handle);
          counts.push(rt.pending);
          return parts.files[0]!(frame);
        },
      ],
      functions: parts.functions,
    };
  };
  createFreshGeneratedSession(loadBuild(fixture.plan, fixture.table, program), FRESH).run();
  assert.deepEqual(counts, [0, 1, 0]);
});
