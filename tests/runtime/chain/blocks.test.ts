import assert from "node:assert/strict";

import { loadBuild, type ProgramFunction } from "../../../src/runtime/chain/build.js";
import {
  createFreshGeneratedSession,
  freshGeneratedState,
  restoreGeneratedSession,
  type GeneratedEvent,
  type GeneratedRuntimeSession,
  generatedSessionState,
} from "../../../src/runtime/chain/session.js";
import { awaitResumePlace } from "../../../src/plan/resume-rows.js";
import { testPlace } from "../../helpers/resume-place.js";
import { awaitEntries } from "../../../src/runtime/entries/await.js";
import { interactionEntries } from "../../../src/runtime/entries/interaction.js";
import type { GeneratedLibrary } from "../../../src/runtime/entries/library.js";
import { expectedTest, fieldOf, playFixture } from "../../helpers/expected-play/expected-play.js";
import {
  type WaitingFixture,
  waitingFixture,
  withHooks,
} from "../../helpers/generated-waiting/waiting-side.js";

// Timers' blocks in generated code (#3017): played as their rows state, restored and forked at every stop; what a
// block's region may return, and what `rt.due` and `rt.releaseHandoff` answer.

const test = expectedTest(import.meta.url);
const FRESH = { seed: 7 };
/** The repark row's wall-clock steps: its third tick (475 ms) finds the third block running, the password parked again. */
const REPARK_TICKS_MS = [200, 100, 175, 275];

/** A fresh session of `fixture`, its program changed by `change` if given. */
function fresh(
  fixture: WaitingFixture,
  options: Parameters<typeof createFreshGeneratedSession>[1] = FRESH,
  change: (parts: ReturnType<ProgramFunction<GeneratedLibrary>>) => typeof parts = (parts) => parts,
): GeneratedRuntimeSession {
  return createFreshGeneratedSession(
    loadBuild(fixture.plan, fixture.table, (rt: GeneratedLibrary) => change(fixture.program(rt))),
    options,
  );
}

/** Every event of `session` played from where it stands to its end, observing each delay's deadline. */
function playOut(session: GeneratedRuntimeSession): GeneratedEvent[] {
  const events: GeneratedEvent[] = [];
  for (
    let stops = 0;
    session.view().status !== "halted" && session.view().status !== "failed";
    stops += 1
  ) {
    assert.ok(stops < 50, "the play ends");
    const action = session.view().foregroundAction;
    if (action !== null && "deadlineMs" in action && action.deadlineMs !== null)
      events.push(...session.observeTime(action.deadlineMs).events);
    events.push(...session.run().events);
  }
  return events;
}

/** The says among `events`, and the developer warnings by code. */
function said(events: readonly GeneratedEvent[]): string[] {
  return events.flatMap((event) =>
    event.kind === "say" ? [event.text] : event.kind === "developerWarning" ? [event.code] : [],
  );
}

// `block-dispatch`'s and `block-parks`' plays are their rows in `expected/fixtures.json` (`fixture-plays.ts`).
for (const [name, what, options, ended] of [
  [
    "block-depth",
    "a block above a waiting call calls an author function, whose frame stands above its own",
    FRESH,
    "halted",
  ],
  [
    "block-depth",
    "at maxCallDepth 1 a block starts unchecked above a call and counts as a frame: its own call fails the session",
    { ...FRESH, maxCallDepth: 1 },
    "failed",
  ],
  [
    "block-depth",
    "at maxCallDepth 2 the block's own call is one too many because the block counts as a call frame",
    { ...FRESH, maxCallDepth: 2 },
    "failed",
  ],
  [
    "block-goto",
    "a block's goto leaves the innermost activation, its parked wait unsettled and the queued block of a finished timer of it removed",
    FRESH,
    "halted",
  ],
  [
    "block-call-goto",
    "a block's goto from above a called file leaves that file's activation, not its creator's below it",
    FRESH,
    "halted",
  ],
  [
    "block-goto-left",
    "a persistent timer's block runs in the activation its creator left, and its goto leaves the innermost one",
    FRESH,
    "halted",
  ],
  [
    "block-label",
    "a goto of a label stops the non-persistent timers of the activation it continues and keeps a persistent one, whose block runs on in it",
    FRESH,
    "halted",
  ],
  [
    "block-label-left",
    "a block's goto of a label brings its creator's left activation back in place of the innermost one, or drops the files called above its creator's",
    FRESH,
    "halted",
  ],
  [
    "block-left-creator",
    "a timer without a block that a block starts in its creator's left activation does not keep that activation once the block returned (ADR 0027, decision 6)",
    FRESH,
    "halted",
  ],
  [
    "block-left-transfers",
    "timers without a block, persistent or not, that blocks start in left activations keep them no longer than their block runs, with a call, an end and a goto of a label elsewhere",
    FRESH,
    "halted",
  ],
  [
    "block-left-reenter",
    "a timer without a block keeps its creator while another block may run there, whose goto of a label brings it back and stops it",
    FRESH,
    "halted",
  ],
  [
    "block-call-file",
    "a block calls a file, which waits above it and ends back into the block",
    FRESH,
    "halted",
  ],
] as const)
  test(`${what}, also restored and forked at every stop`, async () => {
    const played = await playFixture(name, {
      fresh: options,
      record: { answers: 100 },
      continued: true,
    });
    assert.equal(played.ending, ended);
  });

for (const [name, what, ticksMs] of [
  [
    "block-ask",
    "a block that waits parks a password ask, which asks again with the time it stood still and its return counted",
    [1000, 1500],
  ],
  [
    "block-exit",
    "a timer a block starts in its creator's left activation outlives the block, and a block's exit leaves no settled timer only that activation reached",
    [2500, 4000],
  ],
  [
    "block-prepared-text",
    "a block that waits parks a prepared text ask, whose speaker and hint the frame below keeps",
    [1000, 1300],
  ],
  [
    "block-prepared-button",
    "a block that waits parks a prepared button with a time limit, which runs out the block's time later",
    [1000, 1400, 2500],
  ],
  [
    "block-prepared-form",
    "a block that waits parks a prepared form with a time limit, which runs out the block's time later",
    [1000, 1400, 2500],
  ],
  [
    "block-prepared-form-tie",
    "a block whose timer runs out with a prepared form's time limit parks the form, which runs out the block's time later",
    [2000, 2400, 3000],
  ],
  [
    "block-password-repark",
    "a password a block that returned at once counted first is parked by a block that waits and again by one queued meanwhile, its count before its time",
    REPARK_TICKS_MS,
  ],
] as const)
  test(`${what}, observed as a wall clock, also restored and forked at every stop`, async () => {
    const played = await playFixture(name, {
      fresh: FRESH,
      record: { answers: 100, clock: { ticksMs } },
      continued: true,
    });
    assert.equal(played.ending, "halted");
  });

test("the block plays reach the states their fixtures are written for", async () => {
  const asked = fresh(await waitingFixture("block-ask"));
  asked.run();
  asked.observeTime(1000);
  asked.run();
  asked.observeTime(1500);
  asked.run();
  assert.deepEqual(
    Object.entries(asked.view().foregroundAction ?? {}).filter(([key]) =>
      ["pausedMs", "resumes"].includes(key),
    ),
    [
      ["pausedMs", 500],
      ["resumes", 1],
    ],
  );
  // At the wall-clock row's third tick the third block parks the password the second returned to, its count first; a
  // save there restores as it was.
  const repark = await waitingFixture("block-password-repark");
  const reparked = fresh(repark);
  let wallMs = 0;
  for (const tickMs of REPARK_TICKS_MS.slice(0, 3)) {
    wallMs += tickMs;
    reparked.observeTime(wallMs);
    reparked.run();
  }
  const [interruption] = reparked.view().interruptions;
  assert.deepEqual(Object.entries(interruption?.suspendedAction ?? {}).slice(-2), [
    ["resumes", 2],
    ["pausedMs", 275],
  ]);
  const saved = reparked.exportSave();
  assert.equal(
    restoreGeneratedSession(
      loadBuild(repark.plan, repark.table, repark.program),
      saved,
    ).exportSave(),
    saved,
  );
  assert.deepEqual(said(playOut(fresh(await waitingFixture("block-dispatch")))), [
    "zero 2",
    "tick 12",
    "same deadline 12",
    "tick 22",
    "tick 32",
    "stored 32",
  ]);
  assert.deepEqual(said(playOut(fresh(await waitingFixture("block-parks")))), [
    "Read me while the beat goes on.",
    "beat 1",
    "TSW018",
    "beat 2",
    "beat 3",
    "beat 4",
    "beat 5",
    "after 5",
  ]);
  assert.deepEqual(said(playOut(fresh(await waitingFixture("block-goto")))), ["room"]);
  // Only b's timer stops at the goto; main's runs until `exit` stops it, silently.
  const callGoto = playOut(fresh(await waitingFixture("block-call-goto")));
  assert.deepEqual(said(callGoto), ["jump", "c"]);
  assert.deepEqual(
    callGoto.flatMap((event) =>
      event.kind === "actionCompleted" && event.settlement.actionKind === "timer"
        ? [[event.settlement.timerId, event.settlement.settlementKind]]
        : [],
    ),
    [
      [2, "finished"],
      [3, "stopped"],
    ],
  );
  assert.deepEqual(said(playOut(fresh(await waitingFixture("block-goto-left")))), [
    "kept 2",
    "jump 2",
    "c start",
    "kept 3",
    "kept 4",
    "kept 5",
    "c end",
  ]);
  assert.deepEqual(said(playOut(fresh(await waitingFixture("block-label")))), [
    "top 10",
    "kept 11",
    "gone 11",
    "kept 12",
    "top 12",
    "kept 13",
    "kept 14",
    "kept 15",
  ]);
  assert.deepEqual(said(playOut(fresh(await waitingFixture("block-label-left")))), [
    "back 1",
    "b",
    "back 101",
    "room",
    "again",
    "back 1101",
  ]);
});

test("a settled timer's record stays while its block is queued or runs, though no handle reaches it", async () => {
  const session = fresh(await waitingFixture("block-label-left"));
  const settled = () => {
    // EVIDENCE: test-only: a save this runtime wrote, which holds its state.
    const { state } = JSON.parse(session.exportSave()) as {
      state: { settledTimers: { timerId: number }[]; pendingTimerHandlers: unknown[] };
    };
    return [state.settledTimers.map((timer) => timer.timerId), state.pendingTimerHandlers.length];
  };
  session.run();
  session.observeTime(2000);
  session.run();
  session.observeTime(3000);
  assert.deepEqual(settled(), [[3], 1], "queued");
  session.run();
  assert.deepEqual(settled(), [[3], 0], "running");
});

test("a creator a queued block holds in a left activation is read back", async () => {
  const fixture = await waitingFixture("block-left-creator");
  const build = loadBuild(fixture.plan, fixture.table, fixture.program);
  const session = fresh(fixture);
  session.run();
  // At 150 ms, before it runs, the kept timer's queued block alone holds the room's left activation.
  session.observeTime(150);
  const queued = session.exportSave();
  assert.equal(restoreGeneratedSession(build, queued).exportSave(), queued);
});

test("a save holds a retired creator as null, for a timer without a block persistent or not, which the row restores", async () => {
  const fixture = await waitingFixture("block-left-transfers");
  const session = fresh(fixture);
  session.run();
  // Since the first room's block returned at 160 ms, its timers 3 (persistent) and 4 have no creator; at 260 ms, main's
  // wait having stood still for that block's 10 ms, the second call of the room has started timer 6, which keeps its own.
  // The `block-left-transfers` row reads this save back at this stop and requires the same text again.
  session.observeTime(260);
  session.run();
  const saved = session.exportSave();
  // EVIDENCE: test-only: a save this runtime wrote, which holds its state.
  const { state } = JSON.parse(saved) as {
    state: {
      backgroundActions: { kind: string; timer?: { timerId: number; activation: unknown } }[];
    };
  };
  assert.deepEqual(
    state.backgroundActions.flatMap(({ timer }) =>
      timer === undefined ? [] : [[timer.timerId, timer.activation === null]],
    ),
    [
      [3, true],
      [4, true],
      [6, false],
    ],
  );
});

test("once the last block that ran in a left activation returned, generated code holds nothing only it reached (ADR 0027, decision 6)", async () => {
  const generated = fresh(await waitingFixture("block-left-creator"));
  generated.run();
  generated.observeTime(150);
  generated.run();
  generated.observeTime(160);
  generated.run();
  // EVIDENCE: test-only: a save this runtime wrote, which holds its state.
  const { state } = JSON.parse(generated.exportSave()) as {
    state: { settledTimers: { timerId: number }[] };
  };
  // `x`'s timer, 1, is reached only through the room's activation, which its timer's block no longer runs in.
  assert.deepEqual(
    state.settledTimers.map(({ timerId }) => timerId),
    [],
  );
});

test("a failure inside a block keeps the chain with the block's frame where it failed", async () => {
  const session = fresh(await waitingFixture("block-depth"), { ...FRESH, maxCallDepth: 1 });
  playOut(session);
  assert.equal(session.view().failure?.code, "TSR047");
  assert.deepEqual(
    session.inspectState().chain.map((frame) => frame.kind),
    ["root", "function", "block"],
  );
});

test("a fork plays as the original, which it leaves unchanged: inside a running block, and with a creator's left activation", async () => {
  for (const [name, atMs, inBlock] of [
    ["block-parks", 1000, true],
    ["block-goto", 1000, true],
    ["block-goto-left", 3000, false],
  ] as const) {
    const original = fresh(await waitingFixture(name));
    original.run();
    original.observeTime(atMs);
    original.run();
    assert.equal(original.view().interruptions.length > 0, inBlock, name);
    const view = JSON.stringify(original.inspectState());
    const forked = playOut(original.fork());
    assert.equal(JSON.stringify(original.inspectState()), view, name);
    assert.deepEqual(playOut(original), forked, name);
  }
});

test("a block's region returns rt.VOID; a value is a defect", async () => {
  const fixture = await waitingFixture("block-dispatch");
  const session = fresh(fixture, FRESH, (parts) => ({
    ...parts,
    blocks: { ...parts.blocks, 1: () => "a value" },
  }));
  assert.throws(
    () => session.run(),
    /A block region returned at place 38 what the waiting form does not return/,
  );
});

test("rt.due answers whether a queued block may start, only at a boundary", async () => {
  const fixture = await waitingFixture("block-dispatch");
  const build = loadBuild(fixture.plan, fixture.table, fixture.program);
  const { state, globals, speakers } = freshGeneratedState(build, FRESH);
  const rt = awaitEntries(
    generatedSessionState(build, state, globals, speakers, ...withHooks(build, speakers)),
    build,
    { chain: [], request: null, region: -1 },
  );
  state.status = "running";
  assert.equal(rt.due(6), false);
  state.pendingTimerHandlers.push({ timerId: 1, handlerFunctionId: 1, dueAtMs: 0, count: 1 });
  assert.equal(rt.due(6), true);
  assert.throws(() => rt.due(4), /The place 4 is no boundary of the plan/);
  state.interactionResultHandoff = {
    actionKind: "interaction",
    actionId: 1,
    place: awaitResumePlace(testPlace(5)),
    result: "Ada",
  };
  // No block starts while an answer is held.
  assert.equal(rt.due(6), false);
});

test("a release answers whether a queued block may start once the answer is no longer held", async () => {
  const fixture = await waitingFixture("ask");
  const build = loadBuild(fixture.plan, fixture.table, fixture.program);
  const { state, globals, speakers } = freshGeneratedState(build, FRESH);
  const rt = interactionEntries(
    generatedSessionState(build, state, globals, speakers, ...withHooks(build, speakers)),
    build,
    { region: -1 },
  );
  state.status = "running";
  const hold = (): void => {
    state.interactionResultHandoff = {
      actionKind: "interaction",
      actionId: 1,
      place: awaitResumePlace(testPlace(5)),
      result: "Ada",
    };
  };
  hold();
  assert.equal(rt.releaseHandoff(8), false);
  state.pendingTimerHandlers.push({ timerId: 1, handlerFunctionId: 1, dueAtMs: 0, count: 1 });
  hold();
  assert.equal(rt.releaseHandoff(8), true);
  assert.equal(state.interactionResultHandoff, null);
});
test("a save holds a running block, its parked action and the queue", async () => {
  const fixture = await waitingFixture("block-parks");
  const build = loadBuild(fixture.plan, fixture.table, fixture.program);
  const session = fresh(fixture);
  session.run();
  session.observeTime(3000);
  session.run();
  // The beat's block runs, parking the reading time, and its next round is queued.
  const save = session.exportSave();
  assert.equal(restoreGeneratedSession(build, save).exportSave(), save);
});

test("a block queued while a storage write waits, and started once it settled, goes on after the write, as its rows state", async () => {
  const fixture = await waitingFixture("block-write-settled");
  const options = { ...FRESH, persistentScriptStorage: true };
  // The say after the write: the block's caller goes on at a settled action's continuation, not at its instruction.
  const after = fixture.plan.instructions.findIndex(({ kind }) => kind === "storageWrite") + 1;
  for (const outcome of ["stored", "failed"]) {
    const played = await playFixture("block-write-settled", {
      fresh: options,
      operations: [
        { kind: "run" },
        { kind: "observeTime", nowMs: 1000, reports: [] },
        (before) => {
          const action = fieldOf(before[0]?.state, "foregroundAction");
          assert.equal(fieldOf(action, "kind"), "storageWrite", outcome);
          return {
            kind: "completeAction",
            request: {
              actionId: fieldOf(action, "actionId"),
              actionKind: "storageWrite",
              payload: { kind: outcome },
            },
            admission: null,
          };
        },
        { kind: "run" },
      ],
      continued: true,
    });
    const last = played.operations.at(-1)!;
    assert.equal(fieldOf(last.interrupt, "action"), null, outcome);
    const calls = last.calls;
    assert.ok(Array.isArray(calls), outcome);
    assert.deepEqual(
      calls.map((call) => fieldOf(call, "returnInstruction")),
      [after],
      outcome,
    );
  }
});
