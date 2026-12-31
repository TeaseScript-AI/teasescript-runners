import assert from "node:assert/strict";
import { beforePlace } from "../../../src/plan/instruction-places.js";
import { isDeepStrictEqual } from "node:util";

import { ProgramTable } from "../../../src/compiler/javascript/places.js";
import { compileProject } from "../../../src/compiler.js";
import type { InstructionPlan } from "../../../src/plan/model.js";
import {
  type GeneratedBuild,
  loadBuild,
  type ProgramFunction,
  type Region,
} from "../../../src/runtime/chain/build.js";
import {
  createFreshGeneratedSession,
  type GeneratedRuntimeSession,
  restoreGeneratedSession,
} from "../../../src/runtime/chain/session.js";
import { type ChainFrame, rootFrame } from "../../../src/runtime/chain/chain.js";
import { emptyCreators } from "../../../src/runtime/chain/creators.js";
import type { GeneratedLibrary } from "../../../src/runtime/entries/library.js";
import { validatedPlanSha256 } from "../../../src/runtime/debug/source-sidecar.js";
import type { ChainCalls } from "../../../src/runtime/entries/await.js";
import { transferEntries } from "../../../src/runtime/entries/transfers.js";
import { RuntimeFault } from "../../../src/runtime/errors.js";
import {
  type WaitingFixture,
  waitingFixture,
} from "../../helpers/generated-waiting/waiting-side.js";
import {
  expectedTest,
  lastFailure,
  playFixture,
} from "../../helpers/expected-play/expected-play.js";
import { planAnalyses } from "../../../src/plan/plan-analyses.js";

// A `goto` of a file on the chain (`src/runtime/chain/`): from a root and from a function frame, played as their rows
// state with and without a save and restore at every stop, the chain it leaves, the saves of a bottom root of another
// file, and the defects `rt.gotoFile` refuses.

const test = expectedTest(import.meta.url);
const FRESH = { seed: 7 };

test("a goto of a file from a root and from a function plays as its rows, also restored and forked at each stop", async () => {
  // `speaker-goto`'s is its default play (`fixture-plays.test.ts`).
  for (const name of ["goto-file", "goto-from-function", "goto-self"]) {
    const played = await playFixture(name, {
      fresh: FRESH,
      record: { answers: 10 },
      continued: true,
    });
    assert.equal(played.ending, "halted", name);
  }
});

/** The host of `goto-computed/`: its `hostThing` gives `destination`, the text main goes to. */
function choosing(destination: string) {
  return () => ({ hostThing: () => destination });
}

test("a computed goto of a file goes to the file its script names, also restored and forked at each stop, and fails where that is no script, no file or a file that runs nothing", async () => {
  const cases: [string, string | null][] = [
    ["room.tease", null],
    ["as text", "TSR058"],
    ["missing.tease", "TSR069"],
    ["notes.tease", "TSR069"],
  ];
  for (const [destination, code] of cases) {
    // A failing destination fails at the goto after the stop the successful one is restored at.
    const played = await playFixture("goto-computed", {
      fresh: FRESH,
      host: choosing(destination),
      record: { answers: 10 },
      // (its host's `next` at the `goto` and in `script(...)`, V30 §13)
      warnings: ["TSV078", "TSV078"],
      ...(code === null ? { continued: true as const } : {}),
    });
    assert.equal(played.ending, code === null ? "halted" : "failed", destination);
    // The failure is the destination's, at the goto.
    assert.equal(lastFailure(played)?.code ?? null, code, destination);
  }
});

test("a picked goto of a file draws its file once from the session's generator, also restored and forked at each stop", async () => {
  // The seed's four draws reach both rooms, so a draw that always took one room would not match its row.
  const played = await playFixture("goto-pick", {
    fresh: FRESH,
    record: { answers: 20 },
    continued: true,
  });
  assert.equal(played.ending, "halted");
});

/** A fresh session of `fixture` run to its first stop. */
function started(fixture: WaitingFixture, program = fixture.program): GeneratedRuntimeSession {
  const session = createFreshGeneratedSession(
    loadBuild(fixture.plan, fixture.table, program),
    FRESH,
  );
  session.run();
  return session;
}

/** The own place of `build`'s first file transfer of `mode` in main.tease, a picked one when `picked`. */
function transferPlace(
  build: GeneratedBuild<GeneratedLibrary>,
  mode: "goto" | "call",
  picked = false,
): number {
  const place = build.places.findIndex(({ instruction, file, span }, index) => {
    const planned = build.facts.sites[instruction]!;
    return (
      file === 0 &&
      planned.kind === "transfer" &&
      planned.mode === mode &&
      (planned.destination.kind === "pick") === picked &&
      isDeepStrictEqual(span, build.instructionSpans[index])
    );
  });
  assert.ok(place >= 0, `no ${mode} in main.tease`);
  return place;
}

/** Observes the deadline of the session's delay, then runs it to its next stop. */
function next(session: GeneratedRuntimeSession): void {
  const action = session.view().foregroundAction;
  assert.ok(action?.kind === "delay");
  session.observeTime(action.deadlineMs);
  session.run();
}

/** Each frame of `session`'s chain: its kind, place, slots and the names its record binds. */
function frames(session: GeneratedRuntimeSession): unknown[] {
  return session
    .inspectState()
    .chain.map((frame) => ({
      kind: frame.kind,
      place: frame.place,
      slots: frame.slots,
      bound: frame.bindings.map(({ name }) => name),
    }));
}

test("a goto of a file replaces the root frame with the destination's at its entry, a fresh record, every slot unset; back in main.tease the startup does not run again", async () => {
  const fixture = await waitingFixture("goto-file");
  const session = started(fixture);
  // main waits at 7 with its global set up once and `mood` bound.
  assert.deepEqual(frames(session), [{ kind: "root", place: 7, slots: [], bound: ["mood"] }]);
  next(session);
  // The room stands in its loop's first round: its own region's three slots, its own record.
  assert.deepEqual(frames(session), [
    {
      kind: "root",
      place: 27,
      slots: ["a", { loopSource: { items: ["b"], start: 0, length: 2 } }, 1],
      bound: ["items"],
    },
  ]);
  next(session);
  next(session);
  // Back in main.tease at its entry: `visits` counted twice, its declaration not run again.
  assert.deepEqual(frames(session), [{ kind: "root", place: 7, slots: [], bound: ["mood"] }]);
  assert.deepEqual(session.inspectState().globals, [{ name: "visits", value: 2 }]);
  next(session);
  assert.equal(session.view().status, "halted");
});

test("a goto of the file that is running starts it again with a fresh record, none of the old bindings kept", async () => {
  const fixture = await waitingFixture("goto-self");
  const session = started(fixture);
  // The first visit has bound `first` and waits before going to itself.
  assert.deepEqual(frames(session), [{ kind: "root", place: 23, slots: [], bound: ["first"] }]);
  next(session);
  // The second visit takes the other way and waits: its record binds nothing yet.
  assert.deepEqual(frames(session), [{ kind: "root", place: 15, slots: [], bound: [] }]);
  next(session);
  assert.equal(session.view().status, "halted");
});

test("a goto of a file from a function removes the function's frame and its caller's root, loop state and all", async () => {
  const fixture = await waitingFixture("goto-from-function");
  const session = started(fixture);
  assert.deepEqual(frames(session), [
    {
      kind: "root",
      place: 2,
      slots: [1, { loopSource: { items: [2], start: 0, length: 2 } }, 1, { unset: true }],
      bound: [],
    },
    { kind: "function", place: 25, slots: [1, 2], bound: [] },
  ]);
  next(session);
  assert.deepEqual(frames(session), [{ kind: "root", place: 33, slots: [], bound: ["where"] }]);
});

test("a goto of a file releases the prepared reference the removed root holds", async () => {
  const fixture = await waitingFixture("reference-goto");
  const seen: { rt?: GeneratedLibrary } = {};
  const session = started(fixture, (rt) => {
    seen.rt = rt;
    return fixture.program(rt);
  });
  // `leave` waits; main's store holds its reference across the call.
  assert.equal(seen.rt?.pending, 1);
  next(session);
  // The room waits: main's root went, and its handle with it.
  assert.equal(seen.rt?.pending, 0);
});

test("a goto of a label from a function resets the root frame at the label: the function's frame gone, every slot unset, the record kept, the handle the root's store held released", async () => {
  const fixture = await waitingFixture("goto-label");
  const seen: { rt?: GeneratedLibrary } = {};
  const session = started(fixture, (rt) => {
    seen.rt = rt;
    return fixture.program(rt);
  });
  // `again` waits; main's store holds its reference across the call, in the loop's first round.
  assert.equal(seen.rt?.pending, 1);
  assert.deepEqual(
    session.inspectState().chain.map(({ kind }) => kind),
    ["root", "function"],
  );
  next(session);
  // From `top` again, the block waits in the loop's first round: only what ran since the label is set.
  assert.equal(seen.rt?.pending, 0);
  assert.deepEqual(frames(session), [
    {
      kind: "root",
      place: 29,
      slots: [
        { unset: true },
        { unset: true },
        1,
        { loopSource: { items: [2], start: 0, length: 2 } },
        1,
        1,
        { unset: true },
        { unset: true },
      ],
      bound: ["box", "keep", "lost", "seen"],
    },
  ]);
  // `let seen` ran again after the label and rebound to the rounds counted by then.
  assert.equal(
    session.inspectState().chain[0]!.bindings.find(({ name }) => name === "seen")?.value,
    1,
  );
});

test("a halted session after a goto of a file keeps that file's root and record; its save restores as such and runs nothing", async () => {
  const fixture = await waitingFixture("goto-from-function");
  const session = started(fixture);
  next(session);
  next(session);
  assert.equal(session.view().status, "halted");
  assert.deepEqual(frames(session), [{ kind: "root", place: 36, slots: [], bound: ["where"] }]);
  const entries = { count: 0 };
  const counted: ProgramFunction<GeneratedLibrary> = (rt) => {
    const parts = fixture.program(rt);
    const count =
      (region: Region): Region =>
      (frame) => {
        entries.count += 1;
        return region(frame);
      };
    return { files: parts.files.map(count), functions: parts.functions };
  };
  const restored = restoreGeneratedSession(
    loadBuild(fixture.plan, fixture.table, counted),
    session.exportSave(),
  );
  assert.deepEqual(restored.inspectState(), session.fork().inspectState());
  restored.run();
  assert.equal(entries.count, 0);
  assert.equal(restored.exportSave(), session.exportSave());
});
test("a save standing in a file a function's goto entered restores at that file's root", async () => {
  const fixture = await waitingFixture("goto-from-function");
  const session = started(fixture);
  next(session);
  // The room waits at 33, the chain's bottom a root of room.tease, entered at 30.
  const save = session.exportSave();
  const build = loadBuild(fixture.plan, fixture.table, fixture.program);
  assert.deepEqual(frames(restoreGeneratedSession(build, save)), frames(session));
});

test("a region's goto comes with the transfer its entry recorded, and only with it", async () => {
  const fixture = await waitingFixture("goto-file");
  const goto = transferPlace(loadBuild(fixture.plan, fixture.table, fixture.program), "goto");
  const wrapped =
    (region: (rt: GeneratedLibrary, frame: Parameters<Region>[0]) => ReturnType<Region>) =>
    (rt: GeneratedLibrary) => ({
      files: [(frame: Parameters<Region>[0]) => region(rt, frame)],
      functions: {},
    });
  // rt.GOTO with nothing recorded.
  assert.throws(
    () =>
      started(
        fixture,
        wrapped((rt) => rt.GOTO),
      ),
    /returned rt\.GOTO at place 0 with no transfer recorded/,
  );
  // A transfer recorded, then a wait's result.
  assert.throws(
    () =>
      started(
        fixture,
        wrapped((rt) => {
          rt.gotoFile(null, goto);
          return rt.YIELD;
        }),
      ),
    /transferred without returning rt\.GOTO/,
  );
  // A second transfer before the region returned for the first request.
  assert.throws(
    () =>
      started(
        fixture,
        wrapped((rt) => {
          rt.gotoFile(null, goto);
          return rt.gotoFile(null, goto);
        }),
      ),
    /transferred before it returned for its earlier request/,
  );
  // An author call, then a transfer, both at places of main's root region.
  assert.throws(
    () =>
      started(
        fixture,
        wrapped((rt) => {
          rt.call(0, []);
          return rt.gotoFile(null, goto);
        }),
      ),
    /transferred before it returned for its earlier request/,
  );
});

/**
 * A project's plan and a build whose library a test calls directly, in main.tease's root region (`inMain`, given its
 * frame), with a table place for its first file transfer and for its first `goto` of a label, if any, and the table.
 */
function directly(files: Record<string, string>): {
  readonly plan: InstructionPlan;
  readonly inMain: (work: (rt: GeneratedLibrary, frame: ChainFrame) => void) => void;
  readonly own: number;
  readonly operand: number | null;
  readonly label: number | null;
  readonly table: ProgramTable;
} {
  const result = compileProject(Object.entries(files).map(([path, source]) => ({ path, source })));
  // A computed destination leaves its file unstarted to the compiler (TSV065), a warning.
  assert.deepEqual(
    result.diagnostics.filter((diagnostic) => diagnostic.severity === "error"),
    [],
  );
  const plan = result.plan!;
  const table = new ProgramTable(plan, validatedPlanSha256(plan));
  const index = plan.instructions.findIndex((instruction) => instruction.kind === "transfer");
  const transfer = plan.instructions[index]!;
  assert.ok(transfer.kind === "transfer");
  const own = table.place(index);
  const operand =
    "value" in transfer.destination ? table.place(index, transfer.destination.value.span) : null;
  const goto = plan.instructions.findIndex((instruction) => instruction.kind === "goto");
  const label = goto < 0 ? null : table.place(goto);
  const inMain = (work: (rt: GeneratedLibrary, frame: ChainFrame) => void): void => {
    // The region stops the session once the work is done, which only this error does.
    const done = new Error("done");
    const program: ProgramFunction<GeneratedLibrary> = (rt) => ({
      files: [
        (frame) => {
          work(rt, frame);
          throw done;
        },
      ],
      functions: {},
    });
    const session = createFreshGeneratedSession(
      loadBuild(plan, table.table(planAnalyses(plan)), program),
      FRESH,
    );
    assert.throws(
      () => session.run(),
      (error) => error === done,
    );
  };
  return { plan, inMain, own, operand, label, table };
}

test("gotoFile takes its destination from the plan's goto at its own place: a value for a plain one or none for a computed one, and a place of another instruction or of an operand are defects that name themselves", () => {
  const plain = directly({
    "main.tease": 'say "main", instant\ngoto "room.tease"',
    "room.tease": "exit",
  });
  plain.inMain((rt) => {
    assert.throws(() => rt.gotoFile(null, plain.own, "room.tease"), /takes no destination value/);
    assert.throws(() => rt.gotoFile(null, 0), /is no goto of a file's own place/);
    // EVIDENCE: test-only: a constant generated code never passes, to show it is refused.
    const constant = {} as never;
    assert.throws(() => rt.gotoFile(constant, plain.own), /takes no constant/);
  });
  const computed = directly({
    "main.tease": 'let next = script("room.tease")\ngoto (next)',
    "room.tease": "exit",
  });
  computed.inMain((rt) => {
    assert.throws(() => rt.gotoFile(null, computed.own), /was given no destination/);
    assert.throws(
      () => rt.gotoFile(null, computed.operand!, "room.tease"),
      /is no goto of a file's own place/,
    );
  });
});

test("gotoLabel takes its label from the plan's goto at its own place; a constant or a file transfer's place is a defect that names itself", () => {
  const project = directly({
    "main.tease": 'label top\nsay "main", instant\nif false {\n  goto top\n}\ngoto "room.tease"',
    "room.tease": "exit",
  });
  project.inMain((rt) => {
    // EVIDENCE: test-only: a constant generated code never passes, to show it is refused.
    const constant = {} as never;
    assert.throws(() => rt.gotoLabel(constant, project.label!), /takes no constant/);
    assert.throws(() => rt.gotoLabel(null, project.own), /is no goto of a label's own place/);
  });
});

test("end takes its place from the plan's end at its own place: a place of a span inside it is a defect that names itself", () => {
  const project = directly({
    "main.tease": 'if false {\n  end\n}\ngoto "room.tease"',
    "room.tease": "exit",
  });
  const index = project.plan.instructions.findIndex((instruction) => instruction.kind === "end");
  const { span } = project.plan.instructions[index]!;
  const inside = project.table.place(index, {
    ...span,
    eo: span.so + 1,
    ec: span.sc + 1,
    el: span.sl,
  });
  const own = project.table.place(index);
  project.inMain((rt) => {
    assert.throws(() => rt.end(null, inside), /is no end's own place/);
    // Its own place passes the check and fails as today's: no file called main.tease.
    assert.throws(
      () => rt.end(null, own),
      (error) => error instanceof RuntimeFault && error.code === "TSR066",
    );
  });
});

test("callFile holds the frame's saved place to its own call: saved at another file call, it is a defect that names itself", () => {
  const project = directly({
    "main.tease": 'call "room.tease"\ncall "room.tease"\nexit',
    "room.tease": "end",
  });
  const [first, second] = project.plan.instructions.flatMap((instruction, index) =>
    instruction.kind === "transfer" && instruction.mode === "call" ? [index] : [],
  );
  const atSecond = project.table.place(second!);
  project.inMain((rt, frame) => {
    rt.save(frame, 2 * first!, []);
    assert.throws(() => rt.callFile(null, atSecond), /without saving at its call/);
    rt.save(frame, 2 * second!, []);
    assert.equal(rt.callFile(null, atSecond), rt.CALL);
  });
});

/** The warnings of `call-computed/` beside its TSV073: its host's values at a `call` and in `script(...)` (V30 §§13, 29). */
const CALL_COMPUTED_WARNINGS = ["TSV078", "TSV078", "TSV078"];

/**
 * `mode`'s entry at the first picked file transfer of the fixture `name`'s main.tease, on a fresh session's state with
 * `request` pending: what it threw, if anything, and whether it drew; its compile gives `warnings`.
 */
async function pickedTransfer(
  name: string,
  mode: "gotoFile" | "callFile",
  warnings: readonly string[] = [],
): Promise<(request: ChainCalls["request"]) => { error: unknown; drawn: boolean }> {
  const fixture = await waitingFixture(name, warnings);
  const build = loadBuild(fixture.plan, fixture.table, fixture.program);
  const place = transferPlace(build, mode === "gotoFile" ? "goto" : "call", true);
  const state = createFreshGeneratedSession(build, FRESH).inspectState().state;
  const main = build.roots[0]!;
  return (request) => {
    const snapshot = { ...state, rng: { ...state.rng } };
    const calls: ChainCalls = {
      chain: [rootFrame(0, main.entry, main.slots, beforePlace(build.places[place]!.instruction))],
      request,
      region: -1,
    };
    const entries = transferEntries(
      // EVIDENCE: test-only: a fresh session's state, the span a transfer leaving none reads, its events, no control.
      { snapshot, events: [], span: () => null, here: () => {}, randomControl: null } as never,
      build,
      calls,
      emptyCreators(),
    );
    try {
      entries[mode](null, place);
      return { error: null, drawn: snapshot.rng.state !== state.rng.state };
    } catch (error) {
      return { error, drawn: snapshot.rng.state !== state.rng.state };
    }
  };
}

test("a picked file transfer refused for a pending request has not drawn from the session's generator; admitted, it draws", async () => {
  const goto = await pickedTransfer("goto-pick", "gotoFile");
  const call = await pickedTransfer("call-computed", "callFile", CALL_COMPUTED_WARNINGS);
  const pending = { end: true, cleanupCommitted: false } as const;
  for (const [refused, message] of [
    [goto(pending), /transferred before it returned for its earlier request/],
    [call(pending), /called a file before it returned for its earlier request/],
  ] as const) {
    assert.match(String(refused.error), message);
    assert.equal(refused.drawn, false, String(message));
  }
  assert.deepEqual(goto(null), { error: null, drawn: true });
  assert.deepEqual(call(null), { error: null, drawn: true });
});

/** The host of `call-computed/`: `hostThing(1)` gives `destination`, `hostThing(2)` `fromB`, the file `b.tease` calls; each call recorded in `received`. */
function calling(destination: string, received: number[][], fromB = "a.tease") {
  return () => {
    const calls: number[] = [];
    received.push(calls);
    return {
      hostThing: ({ positional }: { positional: readonly unknown[] }) => {
        calls.push(Number(positional[0]));
        return positional[0] === 1 ? destination : fromB;
      },
    };
  };
}

test("a computed or picked file call plays as its rows: calls of a file that runs nothing, of a file that exits, of a file calling back the file that called it, failing where its destination is no script, no file or the running file, or where the calls are too deep before the destination is evaluated", async () => {
  // The rows hold each failure's code and place: TSR058 for text, TSR069 for no file or the running file, TSR047 for
  // depth. Each case's host calls are the interpreter's.
  const cases: [string, "halted" | "failed", readonly number[], (number | undefined)?, string?][] =
    [
      ["notes.tease", "halted", [1]],
      ["leave.tease", "halted", [1]],
      ["pick", "halted", [1]],
      ["as text", "failed", [1]],
      ["missing.tease", "failed", [1]],
      ["main.tease", "failed", [1]],
      // main calls a, a calls a picked file and b, b calls b: the running file is the innermost root's, not main's.
      ["a.tease", "failed", [1, 2], undefined, "b.tease"],
      // main calls a, a calls a picked file and b, b calls a, a calls a picked file and b; b's next call is too deep
      // before its host call.
      ["a.tease", "failed", [1, 2], 4],
      // a's picked call is too deep before its draw.
      ["a.tease", "failed", [1], 1],
    ];
  for (const [destination, ended, called, maxCallDepth, fromB] of cases) {
    const fresh = maxCallDepth === undefined ? FRESH : { ...FRESH, maxCallDepth };
    const received: number[][] = [];
    // Only the file that exits waits inside a call.
    const played = await playFixture("call-computed", {
      fresh,
      host: calling(destination, received, fromB),
      record: { answers: 10 },
      warnings: CALL_COMPUTED_WARNINGS,
      ...(destination === "leave.tease" ? { continued: true as const } : {}),
    });
    assert.equal(played.ending, ended, destination);
    // Each traversal's host calls: the plain play's and, where it waits in the call, each continuation's.
    assert.ok(received.length >= (destination === "leave.tease" ? 4 : 1), destination);
    for (const calls of received) assert.deepEqual(calls, called, destination);
  }
});
