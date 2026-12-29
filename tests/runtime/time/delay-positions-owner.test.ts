import assert from "node:assert/strict";
import test from "node:test";

import { copySpan } from "../../../src/plan/source-location.js";
import type { DelayActionCore, TimedSettlementCore } from "../../../src/runtime/actions/model.js";
import type { ActionCompletedEvent, ActionRequestedEvent } from "../../../src/runtime/events.js";
import type {
  CatchUpState,
  CompletionSink,
  RequestOwnerOf,
  SettlementOwnerOf,
} from "../../../src/runtime/operations/catch-up-state.js";
import {
  type CatchUpExecution,
  catchUpThrough,
  type DelayPositions,
  timedSettlement,
} from "../../../src/runtime/operations/observe-time.js";
import { compileValidPlan } from "../../helpers/compile-valid-plan.js";

// The delay family's positions and settlement core take an owner of any shape: this file type-checks an owner that is
// a place alone.

/** An owner that names a place alone. */
interface Place {
  readonly place: number;
}

test("an owner that is a place alone types the positions and builds its settlement, owner after the kinds", () => {
  const plan = compileValidPlan("wait 1 s\nexit");
  const spans = plan.instructions.map((instruction) => copySpan(instruction.span));
  const positions: DelayPositions<CatchUpState<Place>> = {
    continueAfter: () => undefined,
    spanOf: (record) => spans[record.place]!,
    cloneSettlement: (settlement) => ({ ...settlement }),
    settlementOwner: (action) => ({ place: action.place }),
    nextBlock: () => null,
    parkedActions: () => [],
    requestOwner: (_state, resume) => ({ place: resume }),
  };
  const action: DelayActionCore & Place = {
    kind: "delay",
    actionId: 7,
    createdAtMs: 0,
    deadlineMs: 1_000,
    expectedCompletion: "time",
    display: "visible",
    label: null,
    requestEventSequence: 3,
    place: 0,
  };
  const settlement: TimedSettlementCore & Place = timedSettlement(
    action,
    "delay",
    positions.settlementOwner(action),
    4,
    1_000,
  );
  assert.equal(
    JSON.stringify(settlement),
    JSON.stringify({
      actionId: 7,
      actionKind: "delay",
      settlementKind: "completed",
      place: 0,
      requestEventSequence: 3,
      completionEventSequence: 4,
      deadlineMs: 1_000,
      completedAtMs: 1_000,
    }),
  );
  assert.deepEqual(positions.cloneSettlement(settlement), settlement);
  assert.equal(positions.spanOf(settlement), spans[0]);
});

type Assignable<A, B> = [A] extends [B] ? true : false;

type Same<A, B> = Assignable<A, B> extends true ? Assignable<B, A> : false;

test("the request and completion events take an owner that is a place alone", () => {
  const span = copySpan(compileValidPlan("wait 1 s\nexit").instructions[0]!.span);
  const action: DelayActionCore & Place = {
    kind: "delay",
    actionId: 7,
    createdAtMs: 0,
    deadlineMs: 1_000,
    expectedCompletion: "time",
    display: "visible",
    label: null,
    requestEventSequence: 3,
    place: 1,
  };
  const requested: ActionRequestedEvent<Place> = {
    kind: "actionRequested",
    sequence: 3,
    action,
    span,
  };
  const completed: ActionCompletedEvent<Place> = {
    kind: "actionCompleted",
    sequence: 4,
    settlement: timedSettlement(action, "delay", { place: action.place }, 4, 1_000),
    span,
  };
  assert.ok(requested.action.kind === "delay" && requested.action.place === 1);
  assert.ok(completed.settlement.actionKind === "delay" && completed.settlement.place === 1);
  assert.ok(!("owningInstruction" in completed.settlement));
});

test("an owner is invariant: no carrier typed by one owner's events or catch-up takes another owner's", () => {
  // No owner widens to `object`, nor narrows from it, in either event or in catch-up's types.
  const widened: readonly false[] = [
    false satisfies Assignable<ActionRequestedEvent<Place>, ActionRequestedEvent<object>>,
    false satisfies Assignable<ActionCompletedEvent<Place>, ActionCompletedEvent<object>>,
    false satisfies Assignable<ActionRequestedEvent<object>, ActionRequestedEvent<Place>>,
    false satisfies Assignable<ActionCompletedEvent<object>, ActionCompletedEvent<Place>>,
    false satisfies Assignable<ActionRequestedEvent<Place>[], ActionRequestedEvent<object>[]>,
    false satisfies Assignable<ActionCompletedEvent<Place>[], ActionCompletedEvent<object>[]>,
    false satisfies Assignable<CatchUpState<Place>, CatchUpState<object>>,
    false satisfies Assignable<CatchUpState<object>, CatchUpState<Place>>,
    false satisfies Assignable<CompletionSink<Place>, CompletionSink<object>>,
    false satisfies Assignable<CompletionSink<object>, CompletionSink<Place>>,
    false satisfies Assignable<
      CatchUpExecution<CatchUpState<Place>>,
      CatchUpExecution<CatchUpState<object>>
    >,
  ];
  assert.equal(widened.length, 11);

  // The three routes that write a place-only event, each refused where the owner would widen.
  const routes = (
    request: ActionRequestedEvent<Place>,
    completion: ActionCompletedEvent<Place>,
    state: CatchUpState<Place>,
    execution: CatchUpExecution<CatchUpState<Place>>,
  ): void => {
    function erase<O extends object>(
      events: ActionRequestedEvent<O>[],
    ): ActionRequestedEvent<object>[] {
      // @ts-expect-error -- an array of one owner's requests is not an array of every owner's.
      return events;
    }
    // @ts-expect-error -- nor does an array of every owner's requests take a place-only one.
    erase<Place>([]).push(request);
    const completions: ActionCompletedEvent<Place>[] = [];
    // @ts-expect-error -- one owner's completions are not every owner's.
    const everyOwners: ActionCompletedEvent<object>[] = completions;
    // @ts-expect-error -- nor does an array of every owner's completions take a place-only one.
    everyOwners.push(completion);
    const history: ActionCompletedEvent<object>[] = [];
    const sink = {
      push(event: ActionCompletedEvent<object>): void {
        history.push(event);
      },
    };
    // @ts-expect-error -- a sink of every owner's completions takes no place-only one.
    catchUpThrough<CatchUpState<Place>>(state, sink, null, execution);
  };
  assert.equal(typeof routes, "function");
});

test("the positions' state gives both owners, and a generic position reads no frames", () => {
  const placeRequestOwner: Same<RequestOwnerOf<CatchUpState<Place>>, Place> = true;
  const placeSettlementOwner: Same<SettlementOwnerOf<CatchUpState<Place>>, Place> = true;
  const skippableIsNoOwner: Assignable<"skippable", keyof RequestOwnerOf<CatchUpState<Place>>> =
    false;
  assert.ok(placeRequestOwner && placeSettlementOwner);
  assert.equal(skippableIsNoOwner, false);

  const generic = <S extends CatchUpState<SettlementOwnerOf<S>>>(
    positions: DelayPositions<S>,
    state: S,
  ): boolean => {
    // @ts-expect-error -- a catch-up state has no call frames.
    void state.callFrames;
    // @ts-expect-error -- nor scope frames.
    void state.frames;
    // @ts-expect-error -- nor a next instruction.
    void state.nextInstruction;
    return positions.nextBlock(state) !== null;
  };
  assert.equal(typeof generic, "function");
});
