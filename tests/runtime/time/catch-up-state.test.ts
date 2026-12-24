import assert from "node:assert/strict";
import baseTest from "node:test";

import type { PlaceOwner } from "../../../src/runtime/chain/chain.js";
import type { GeneratedRuntimeSession } from "../../../src/runtime/chain/session.js";
import type { ActionCompletedEvent } from "../../../src/runtime/events.js";
import type { CatchUpState } from "../../../src/runtime/operations/catch-up-state.js";
import {
  type CatchUpExecution,
  catchUpThrough,
} from "../../../src/runtime/operations/observe-time.js";
import { createSourcePosition, createSourceSpan } from "../../../src/source.js";
import { opened } from "./timer-play.js";
import { skipping } from "../../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

// Catch-up over a state whose delays and reading times carry their await's place, as a generated session's do, with the
// queued block that may start and the parked actions answered by the session instead of read from the state.

/** A generated session's catch-up state: its waits, their settlements and a handoff owned by their await's place. */
type State = CatchUpState<PlaceOwner>;

const SPAN = createSourceSpan(createSourcePosition(0, 0, 0), createSourcePosition(1, 0, 1));

/** A place-only session's catch-up: whether a block runs and what it parked as given, other work refused. */
function placeExecution(
  blockRunning: boolean,
  parked: readonly NonNullable<State["foregroundAction"]>[],
  continued: number[],
): CatchUpExecution<State> {
  return {
    continueAfter: (_state, settlement) => {
      continued.push(settlement.place);
    },
    spanOf: () => SPAN,
    cloneSettlement: (settlement) => ({ ...settlement }),
    settlementOwner: (action) => ({ place: action.place }),
    nextBlock: (state) => (blockRunning ? null : (state.pendingTimerHandlers[0] ?? null)),
    parkedActions: () => parked,
    requestOwner: (_state, resume) => ({ place: resume }),
    settleOtherWork: (due) => {
      throw new Error(`A place-only session does not settle ${due.kind} work.`);
    },
    queueClick: () => {
      throw new Error("A place-only session admits no click.");
    },
    higherBlocks: new Set(),
  };
}

/** What a catch-up did: its error, its events, the state after it, and the places it continued after. */
interface Outcome {
  readonly error: string | null;
  readonly events: readonly ActionCompletedEvent<PlaceOwner>[];
  readonly state: State;
  readonly continued: readonly number[];
}

/** A fresh session of `source` that `prepare` ran to a wait. */
async function prepared(source: string, prepare: (session: GeneratedRuntimeSession) => void) {
  const { session } = await opened(source);
  prepare(session);
  return session;
}

/**
 * One observation up to the deadline of the wait `session` stands at, caught up on a copy of its state with `answers` for
 * the running block and its parked action; `adjust` changes that copy first.
 */
function caughtUp(
  session: GeneratedRuntimeSession,
  answers: { readonly blockRunning: boolean; readonly parked: boolean },
  adjust: (state: State) => void = () => undefined,
): Outcome {
  const state: State = structuredClone(session.inspectState().state);
  adjust(state);
  const action = state.foregroundAction;
  assert.ok(action?.kind === "delay" || action?.kind === "chatPacingGate");
  state.observedSessionTimeMs = action.deadlineMs;
  const suspended = session
    .view()
    .interruptions.flatMap(({ suspendedAction }) => suspendedAction ?? []);
  const events: ActionCompletedEvent<PlaceOwner>[] = [];
  const continued: number[] = [];
  let error: string | null = null;
  try {
    catchUpThrough(
      state,
      events,
      null,
      placeExecution(answers.blockRunning, answers.parked ? suspended : [], continued),
    );
  } catch (thrown) {
    error =
      thrown instanceof Error ? `${thrown.constructor.name}: ${thrown.message}` : String(thrown);
  }
  return { error, events, state, continued };
}

const run = (session: GeneratedRuntimeSession): void => {
  session.run();
};
/** A timer's block starts at 1 s and waits in it. */
const blockWaits = (session: GeneratedRuntimeSession): void => {
  session.run();
  session.observeTime(1_000, []);
  session.run();
};

test("a place-only delay and reading time settle at their deadline and continue after their place, with and without a block above the waiting script", async () => {
  for (const [source, prepare, inBlock] of [
    ["wait 1 s\nexit", run, false],
    ['say "first"\nexit', run, false],
    ["timer async 1 s {\n  wait 2 s\n}\nwait 10 s\nexit", blockWaits, true],
    ['timer async 1 s {\n  say "Ping"\n}\nwait 10 s\nexit', blockWaits, true],
  ] as const) {
    const session = await prepared(source, prepare);
    const action = session.view().foregroundAction;
    assert.ok(action?.kind === "delay" || action?.kind === "chatPacingGate", source);
    const sequence = session.inspectState().state.nextEventSequence;
    const caught = caughtUp(session, { blockRunning: inBlock, parked: inBlock });
    assert.equal(caught.error, null, source);
    const settlement = {
      actionId: action.actionId,
      actionKind: action.kind,
      settlementKind: "completed",
      place: action.place,
      requestEventSequence: action.requestEventSequence,
      completionEventSequence: sequence,
      deadlineMs: action.deadlineMs,
      completedAtMs: action.deadlineMs,
    };
    assert.deepEqual(
      caught.events.map((event) => [event.kind, event.settlement]),
      [["actionCompleted", settlement]],
      source,
    );
    assert.deepEqual(caught.state.lastSettlement, settlement, source);
    assert.deepEqual(caught.continued, [action.place], source);
    // The clock stands at the deadline, the wait is gone, the script runs on, and one event number is spent.
    const { currentSessionTimeMs, foregroundAction, status, nextEventSequence } = caught.state;
    assert.deepEqual(
      [currentSessionTimeMs, foregroundAction, status, nextEventSequence],
      [action.deadlineMs, null, "running", sequence + 1],
      source,
    );
  }
});

test("a running block keeps a queued one waiting while its own wait settles, only if the session says it runs", async () => {
  // The second timer's block is queued at 2 s, while the first block waits until 3 s.
  const session = await prepared(
    'timer async 1 s {\n  wait 2 s\n}\ntimer async 2 s {\n  say "second", instant\n}\nwait 10 s\nexit',
    (session) => {
      blockWaits(session);
      session.observeTime(2_000, []);
    },
  );
  const answered = caughtUp(session, { blockRunning: true, parked: true });
  assert.equal(answered.error, null);
  assert.equal(answered.events.length, 1);
  // The block's wait is settled at 3 s and the queued block is kept.
  const settled = answered.state;
  assert.deepEqual(
    [
      settled.status,
      settled.currentSessionTimeMs,
      settled.foregroundAction,
      settled.pendingTimerHandlers.length,
    ],
    ["running", 3_000, null, 1],
  );
  // Without the answer, the queued block looks free to start: catch-up stops and settles nothing.
  const unanswered = caughtUp(session, { blockRunning: false, parked: true });
  assert.deepEqual([unanswered.error, unanswered.events.length], [null, 0]);
  // It stops at 2 s, where the block is queued, its wait and the queued block kept.
  const stopped = unanswered.state;
  assert.deepEqual(
    [
      stopped.status,
      stopped.currentSessionTimeMs,
      stopped.foregroundAction,
      stopped.pendingTimerHandlers.length,
    ],
    ["waiting", 2_000, session.view().foregroundAction, 1],
  );
});

test("the parked action keeps its completion event reserved, only if the session gives it", async () => {
  const session = await prepared("timer async 1 s {\n  wait 2 s\n}\nwait 10 s\nexit", blockWaits);
  const lastNumbers = (state: State) => {
    state.nextEventSequence = Number.MAX_SAFE_INTEGER - 1;
  };
  const answered = caughtUp(session, { blockRunning: true, parked: true }, lastNumbers);
  assert.match(answered.error ?? "", /^RuntimeDataError: /);
  // The refusal keeps the wait and the last numbers, and completes nothing.
  assert.deepEqual(
    [answered.state.foregroundAction, answered.state.nextEventSequence, answered.events],
    [session.view().foregroundAction, Number.MAX_SAFE_INTEGER - 1, []],
  );
  // Without the parked action, the settlement spends the last event number instead.
  const unanswered = caughtUp(session, { blockRunning: true, parked: false }, lastNumbers);
  assert.deepEqual([unanswered.error, unanswered.events.length], [null, 1]);
});
