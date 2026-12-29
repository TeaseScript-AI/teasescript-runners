import assert from "node:assert/strict";

import {
  mediaPlaybackProjection,
  stageProjection,
} from "../../../src/runtime/background/media-projection.js";
import { projectPermanentButtons } from "../../../src/runtime/background/permanent-buttons.js";
import { nextBlock } from "../../../src/runtime/chain/blocks.js";
import type { GeneratedBuild } from "../../../src/runtime/chain/build.js";
import type { GeneratedSessionView } from "../../../src/runtime/chain/host-operations.js";
import {
  createFreshGeneratedSession,
  type GeneratedRuntimeSession,
  type GeneratedStateView,
  restoreGeneratedSession,
} from "../../../src/runtime/chain/session.js";
import type { GeneratedLibrary } from "../../../src/runtime/entries/library.js";
import { sessionAnswerPresentation } from "../../../src/runtime/message-presentation.js";
import { recordContinueCaptureIn } from "../../../src/runtime/operations/continue-capture.js";
import { runnable } from "../../../src/runtime/operations/observe-time.js";
import type { RuntimeSessionCallPath } from "../../../src/runtime/debug/session-views.js";
import {
  currentTemporalContext,
  type FreshRuntimeOptions,
} from "../../../src/runtime/snapshot/state.js";
import { copySpan } from "../../../src/plan/source-location.js";
import { type InstructionPlan, mainSourceSpan } from "../../../src/plan/model.js";
import {
  type ExpectedTrace,
  expectedTest,
  fieldOf,
  fixturePlay,
  playFixture,
} from "../../helpers/expected-play/expected-play.js";
import { apply, loadPlay, type PlayOperation } from "../../helpers/expected-play/trace.js";
import { PlayHost } from "../../helpers/generated-play/fixtures.js";
import { droppedKeys, projectEvents, projectRecord } from "../../helpers/generated-play/record.js";
import {
  InstructionOwners,
  instructionState,
  WAITING_FIXTURES,
  waitingFixture,
  waitingSide,
} from "../../helpers/generated-waiting/waiting-side.js";
import { AMSTERDAM, utc } from "../../helpers/runtime/temporal-fixtures.js";
import { canonicalText } from "../../helpers/runtime-state-comparison.js";
import { FRESH_STATE, sameOrdered } from "./stop-state.js";

// The host's reads of a session of generated code and Continue's capture, at every stop of each listed waiting
// fixture's play (`WAITING_FIXTURES`), its frozen row's, plainly and restored at each stop. At each stop one detached
// observation of the session is compared with the row (the fresh one with stated values), and every expectation there
// is computed from that observation alone: a field of it, a rule both engines share applied to it, or stated.

const test = expectedTest(import.meta.url);
const FRESH = { seed: 7 };
const START = utc("2026-10-04T16:00:00");

type SessionState = GeneratedStateView["state"];

/** One detached observation of a session: its state and globals, its view and its call stack, read once each. */
interface Observation {
  readonly state: SessionState;
  readonly globals: GeneratedStateView["globals"];
  readonly view: GeneratedSessionView;
  readonly calls: readonly RuntimeSessionCallPath[];
}

/** An observation verified at a stop, its record the one compared, and the button whose block runs there, stated. */
interface Verified {
  readonly observed: Observation;
  readonly record: ReturnType<typeof recordOf>;
  readonly button: number | null;
}

/** A fresh session's state and globals with each of the fresh options the plays use: `FRESH_STATE` with what they set. */
const FRESH_STARTS = new Map(
  [
    [FRESH, {}, []],
    [{ seed: 7, maxCallDepth: 1 }, { maxCallDepth: 1 }, []],
    [{ seed: 7, persistentScriptStorage: true }, { scriptStoragePersistent: true }, []],
    [
      { seed: 7, playerProfile: { firstName: "Sam", gender: "female", petNames: ["pet", "toy"] } },
      {
        playerProfile: [
          { name: "firstName", value: "Sam" },
          { name: "gender", value: "female" },
          { name: "petNames", value: { kind: "list", items: ["pet", "toy"] } },
        ],
      },
      [],
    ],
    [
      { seed: 7, globals: { zeta: 1, alpha: 2 } },
      {},
      [
        { name: "zeta", value: 1 },
        { name: "alpha", value: 2 },
      ],
    ],
  ].map(([fresh, set, globals]) => [
    canonicalText(fresh),
    { state: { ...FRESH_STATE, ...set }, globals },
  ]),
);

/** A fresh session's interrupt and calls: no block runs, no call is active. */
const FRESH_STOP = { interrupt: { action: null, atMs: null }, calls: [] };

/** `expected` and `actual` are equal, ordered (`sameOrdered`), and `actual`'s arrays plain (`plainArrays`). */
function same(label: string, expected: unknown, actual: unknown): void {
  sameOrdered(label, expected, actual);
  plainArrays(label, actual);
}

/** No array in `value` holds an own enumerable key besides its indices, which `sameOrdered` does not see. */
function plainArrays(label: string, value: unknown): void {
  const work: unknown[] = [value];
  while (work.length > 0) {
    const value = work.pop();
    if (typeof value !== "object" || value === null) continue;
    if (Array.isArray(value)) {
      const extra = Object.keys(value).filter((key) => !/^(0|[1-9]\d*)$/.test(key));
      if (extra.length > 0) assert.fail(`${label}: an array holds the keys ${extra.join(", ")}`);
    }
    work.push(...Object.values(value));
  }
}

/** `session` observed once: each read detached, so that nothing read later changes what was verified. */
function observe(session: GeneratedRuntimeSession): Observation {
  const { state, globals } = session.inspectState();
  return structuredClone({ state, globals, view: session.view(), calls: session.callStack() });
}

/**
 * Where generated code publishes a key the record drops: a permanent button's action names its instruction, which no
 * record compares. Every other key of an observation is in its record.
 */
const DROPPED = new Set(["$.backgroundActions.N.owningInstruction"]);

/** `value` (a state's fields when `top`) holds no key a record drops but `DROPPED`'s. */
function recordable(label: string, value: unknown, top: boolean): void {
  const dropped = droppedKeys(value, top).filter(
    (path) => !DROPPED.has(path.replace(/\.\d+\./g, ".N.")),
  );
  if (dropped.length > 0) assert.fail(`${label}: a record drops ${dropped.join(", ")}`);
}

/**
 * `observed`'s record after `done`, in the trace's order: events, outcome, interrupt, calls (as published), state. The
 * observation is all in it (`recordable`) but its owners.
 */
function recordOf(
  label: string,
  owners: InstructionOwners,
  observed: Observation,
  done: { readonly events: readonly unknown[]; readonly outcome: unknown },
) {
  recordable(`${label}, the state`, observed.state, true);
  recordable(`${label}, the view`, observed.view, false);
  const { events, outcome, interrupt, state } = projectRecord({
    events: done.events,
    outcome: done.outcome,
    ...instructionState(owners, observed),
  });
  return { events, outcome, interrupt, calls: observed.calls, state };
}

/**
 * The host's reads `verified` gives: the view's fields but `place`, its state's directly, its actions and suspension
 * its record's (owners mapped), the random ones stated; whether it may run, its stage, media, buttons (with the stated
 * running button) and presentations by the rules both engines share on its state, a block running where its calls
 * have one interrupting the path.
 */
function expectedReads({ observed: { state }, record, button }: Verified, plan: InstructionPlan) {
  const blockRunning = record.calls.some((call) => call.interruption !== null);
  return {
    view: {
      status: state.status,
      failure: state.failure,
      currentSessionTimeMs: state.currentSessionTimeMs,
      observedSessionTimeMs: state.observedSessionTimeMs,
      nextEventSequence: state.nextEventSequence,
      runnable: runnable(state, {
        nextBlock: () => (blockRunning ? null : nextBlock(state, [], { higherBlocks: new Set() })),
      }),
      foregroundAction: fieldOf(record.state, "foregroundAction"),
      backgroundActions: fieldOf(record.state, "backgroundActions"),
      interruptions: blockRunning
        ? [{ suspendedAction: record.interrupt.action, startedAtMs: record.interrupt.atMs }]
        : [],
      cameraView: state.cameraView,
      queuedBlocks: state.pendingTimerHandlers.length,
      debugMode: state.debugMode,
      // These plays give no random control: no outcome is chosen, and a session of generated code never stands at a draw.
      randomDraw: null,
      forcedRandomChoices: 0,
    },
    stage: stageProjection(state),
    media: mediaPlaybackProjection(state),
    buttons: projectPermanentButtons(state, button === null ? [] : [button]),
    temporal: currentTemporalContext(state).presentation,
    answer: sessionAnswerPresentation(state, copySpan(mainSourceSpan(plan))),
  };
}

/**
 * The reads `session` publishes now: its view but `place` and `flowBreaks`, with its actions owned as a record's are,
 * the view all in that projection and its arrays plain.
 */
function publishedReads(
  label: string,
  session: GeneratedRuntimeSession,
  owners: InstructionOwners,
) {
  const { place: _place, flowBreaks: _flowBreaks, ...view } = session.view();
  recordable(`${label}, the view`, view, false);
  plainArrays(`${label}, the view`, view);
  const owned = (action: Parameters<InstructionOwners["action"]>[0] | null) =>
    projectEvents([action === null ? null : owners.action(action)])[0];
  return {
    view: {
      ...view,
      foregroundAction: owned(view.foregroundAction),
      backgroundActions: view.backgroundActions.map(owned),
      interruptions: view.interruptions.map(({ suspendedAction, startedAtMs }) => ({
        suspendedAction: owned(suspendedAction),
        startedAtMs,
      })),
    },
    stage: session.stageProjection(),
    media: session.mediaPlaybackProjection(),
    buttons: session.permanentButtonProjection(),
    temporal: session.temporalPresentation(),
    answer: session.answerPresentation(),
  };
}

/** The host's reads of `session` at `verified`, each the one `verified` gives. */
function readsAt(
  label: string,
  session: GeneratedRuntimeSession,
  owners: InstructionOwners,
  plan: InstructionPlan,
  verified: Verified,
): void {
  const expected = expectedReads(verified, plan);
  const published = publishedReads(label, session, owners);
  for (const read of ["view", "stage", "media", "buttons", "temporal", "answer"] as const)
    same(`${label}, the ${read}`, expected[read], published[read]);
}

/**
 * Continue's capture of `capture` at `verified`: the outcome and state the shared rule (`recordContinueCaptureIn`)
 * gives on a copy of its state, with its suspended actions, and no events.
 */
function expectedCapture({ observed }: Verified, capture: unknown) {
  const state = structuredClone(observed.state);
  const suspended = observed.view.interruptions.flatMap(
    ({ suspendedAction }) => suspendedAction ?? [],
  );
  const outcome = recordContinueCaptureIn(state, suspended, capture);
  return { outcome, events: [], state };
}

/**
 * Records `capture` on `session` at `verified`: first what `stated` checks of its outcome and the state after it; then
 * the outcome, events and state `expectedCapture` gives; the interrupt and calls still `verified`'s, and the reads
 * agree. Gives the observation after it, verified so.
 */
function captured(
  label: string,
  session: GeneratedRuntimeSession,
  owners: InstructionOwners,
  plan: InstructionPlan,
  verified: Verified,
  capture: unknown,
  stated?: (outcome: unknown, state: SessionState) => void,
): Verified {
  const expected = expectedCapture(verified, capture);
  const done = session.recordContinueCapture(capture);
  const observed = observe(session);
  stated?.(done.outcome, observed.state);
  same(
    `${label}, the capture`,
    { outcome: expected.outcome, events: expected.events },
    { outcome: done.outcome, events: done.events },
  );
  same(`${label}, the state after the capture`, expected.state, observed.state);
  const record = recordOf(label, owners, observed, { events: [], outcome: null });
  same(
    `${label}, captured, the interrupt and calls`,
    { interrupt: verified.record.interrupt, calls: verified.record.calls },
    { interrupt: record.interrupt, calls: record.calls },
  );
  const after = { observed, record, button: verified.button };
  readsAt(`${label}, captured`, session, owners, plan, after);
  return after;
}

/**
 * `played`, a fixture's frozen play, driven again on a session of `build`, restored at each stop with `restore`: the
 * fresh observation stated, each one after an operation the row's record, the reads there, and captures on a fork
 * there, observed and verified too, so the play takes none. `buttons`: the button whose block runs after an operation,
 * by index. Gives the stops inside a call, the statuses met, the session and its last verified observation.
 */
function stops(
  label: string,
  played: ExpectedTrace,
  build: GeneratedBuild<GeneratedLibrary>,
  fresh: FreshRuntimeOptions,
  restore: boolean,
  buttons: ReadonlyMap<number, number> = new Map(),
) {
  const owners = new InstructionOwners(build.awaits, build.plan);
  let session = createFreshGeneratedSession(build, fresh);
  const host = new PlayHost();
  const statuses = new Set<string>();
  let insideCall = 0;
  const start = FRESH_STARTS.get(canonicalText(fresh));
  assert.ok(start !== undefined, `${label}: no stated fresh state`);
  const observed = observe(session);
  same(`${label}, fresh, the state`, start, { state: observed.state, globals: observed.globals });
  const record = recordOf(label, owners, observed, { events: [], outcome: null });
  same(`${label}, fresh, the interrupt and calls`, FRESH_STOP, {
    interrupt: record.interrupt,
    calls: record.calls,
  });
  let last: Verified = { observed, record, button: null };
  readsAt(`${label}, fresh`, session, owners, build.plan, last);
  for (const [index, { operation, ...stated }] of played.operations.entries()) {
    const at = `${label}, after operation ${index}`;
    const done = apply(waitingSide(session, build), operation, host);
    if (restore && session.view().status !== "ready")
      session = restoreGeneratedSession(build, session.exportSave());
    last = verify(at, owners, observe(session), done, stated, buttons.get(index) ?? null);
    statuses.add(last.observed.view.status);
    if (last.observed.calls.length > 0) insideCall += 1;
    readsAt(at, session, owners, build.plan, last);
    // Numbered from 1: a malformed capture at the first stop, then one at each, every second with a context.
    const step = index + 1;
    const fork = session.fork();
    let atFork = verify(`${at}, the fork`, owners, observe(fork), done, stated, last.button);
    if (step === 1)
      atFork = captured(`${at}, malformed`, fork, owners, build.plan, atFork, {
        wallClockMs: "soon",
      });
    captured(
      at,
      fork,
      owners,
      build.plan,
      atFork,
      step % 2 === 0
        ? { wallClockMs: START + step * 60_000, temporalContext: AMSTERDAM }
        : { wallClockMs: START + step * 60_000 },
    );
  }
  return { insideCall, statuses, session, last };
}

/** `observed` after `done`, its record compared whole with `stated`, a row's. */
function verify(
  label: string,
  owners: InstructionOwners,
  observed: Observation,
  done: { readonly events: readonly unknown[]; readonly outcome: unknown },
  stated: unknown,
  button: number | null,
): Verified {
  const record = recordOf(label, owners, observed, done);
  same(label, stated, record);
  return { observed, record, button };
}

test("at every stop of each listed waiting fixture's frozen play, the host's reads and a Continue capture are the verified record's, plainly and restored", async () => {
  let insideCall = 0;
  const statuses = new Set<string>();
  for (const entry of WAITING_FIXTURES) {
    const [name, , fresh] = entry;
    const played = await fixturePlay(entry);
    const fixture = await waitingFixture(name);
    const build = await loadPlay(fixture.plan, { fixture });
    for (const restore of [false, true]) {
      const met = stops(`${name}${restore ? " restored" : ""}`, played, build, fresh, restore);
      insideCall += met.insideCall;
      for (const status of met.statuses) statuses.add(status);
    }
  }
  // The plays stop inside a call, and at a parked wait, a halt and a fault, where a capture is recorded or refused.
  assert.ok(insideCall > 0);
  for (const status of ["waiting", "halted", "failed"]) assert.ok(statuses.has(status), status);
});

test("where a block parks an ask, the reads at each stop and a capture there are the verified record's, and the capture keeps the one the parked ask was shown with", async () => {
  const run: PlayOperation = { kind: "run" };
  const parked: readonly {
    readonly name: string;
    readonly operations: readonly PlayOperation[];
    readonly buttons: ReadonlyMap<number, number>;
  }[] = [
    // A timer's block, due at 1 s while the password ask is open, parks it and waits 500 ms.
    {
      name: "block-ask",
      operations: [run, { kind: "observeTime", nowMs: 1000, reports: [] }, run],
      buttons: new Map(),
    },
    // After the first second the main ask is open; button 1's block parks it and asks in turn.
    {
      name: "button-ask",
      operations: [
        run,
        { kind: "observeTime", nowMs: 1000, reports: [] },
        run,
        { kind: "pressPermanentButton", buttonId: 1 },
        run,
      ],
      buttons: new Map([[4, 1]]),
    },
  ];
  for (const { name, operations, buttons } of parked) {
    const played = await playFixture(name, { fresh: FRESH, operations, continued: true });
    const fixture = await waitingFixture(name);
    const build = await loadPlay(fixture.plan, { fixture });
    const { session, last } = stops(name, played, build, FRESH, false, buttons);
    stops(`${name} restored`, played, build, FRESH, true, buttons);
    // At the last stop an ask shown under the initial capture is parked: a capture at 1 s keeps that capture.
    assert.equal(last.observed.view.interruptions[0]?.suspendedAction?.kind, "interaction", name);
    const owners = new InstructionOwners(build.awaits, build.plan);
    captured(
      `${name}, parked`,
      session,
      owners,
      build.plan,
      last,
      { wallClockMs: START },
      (outcome, state) => {
        assert.deepEqual(outcome, { kind: "recorded", boundaryMs: 1000 }, name);
        assert.deepEqual(
          state.temporalCaptures.map(({ boundaryMs }) => boundaryMs),
          [0, 1000],
          name,
        );
      },
    );
  }
});

test("a capture recorded past the scene time, while catch-up holds, puts its presentation in force only once time reaches it", async () => {
  const run: PlayOperation = { kind: "run" };
  // The first wait settles at 1 s; the observed time runs on to 30 s, where the capture is recorded. The run then
  // settles the later waits on its way and halts at `exit`, and the scene time reaches the observed time.
  const played = await playFixture("wait", {
    fresh: FRESH,
    operations: [run, { kind: "observeTime", nowMs: 30_000, reports: [] }, run],
    continued: true,
  });
  const fixture = await waitingFixture("wait");
  const build = await loadPlay(fixture.plan, { fixture });
  const owners = new InstructionOwners(build.awaits, build.plan);
  const session = createFreshGeneratedSession(build, FRESH);
  const host = new PlayHost();
  const [first, held, reached] = played.operations;
  let at: Verified | undefined;
  for (const [index, { operation, ...stated }] of [first!, held!].entries()) {
    const done = apply(waitingSide(session, build), operation, host);
    at = verify(`operation ${index}`, owners, observe(session), done, stated, null);
  }
  assert.ok(at!.observed.view.currentSessionTimeMs < at!.observed.view.observedSessionTimeMs);
  // The capture is in force from the observed time, after the events the held stop verified.
  const entry = {
    boundaryMs: 30_000,
    sinceEventSequence: fieldOf(held!.state, "nextEventSequence"),
    epochMs: START,
    context: AMSTERDAM,
  };
  const after = captured(
    "held",
    session,
    owners,
    build.plan,
    at!,
    { wallClockMs: START, temporalContext: AMSTERDAM },
    (outcome, state) => {
      assert.deepEqual(outcome, { kind: "recorded", boundaryMs: 30_000 });
      assert.deepEqual(state.temporalCaptures.at(-1), entry);
    },
  );
  assert.notDeepEqual(session.temporalPresentation(), AMSTERDAM.presentation);
  const { operation, ...record } = reached!;
  const done = apply(waitingSide(session, build), operation, host);
  const observed = observe(session);
  assert.deepEqual(observed.state.temporalCaptures.at(-1), entry);
  // The row's play took no capture: the state after the run is the row's with the captures the held one left.
  assert.ok(
    typeof record.state === "object" && record.state !== null && !Array.isArray(record.state),
  );
  const { temporalCaptures } = after.observed.state;
  const end = verify(
    "reached",
    owners,
    observed,
    done,
    { ...record, state: { ...record.state, temporalCaptures } },
    null,
  );
  assert.equal(end.observed.view.status, "halted");
  readsAt("reached", session, owners, build.plan, end);
  assert.deepEqual(session.temporalPresentation(), AMSTERDAM.presentation);
});
