import type { DeveloperWarningCode } from "../../diagnostic-codes.js";
import { queueDueBlock } from "./due-blocks.js";
import {
  type InstructionPlan,
  type PlanSourceLocation,
  instructionSourcePath,
  mainSourceSpan,
} from "../../plan/model.js";
import { formatDuration } from "../../duration.js";
import type { SourceSpan } from "../../source.js";
import { type RuntimeTimerSettlementSnapshot, type TimerActionOf } from "../actions/model.js";
import { holdsCatchUp, interruptibleAction } from "../actions/interrupts.js";
import type { ActionCompletedEvent, DeveloperWarningEvent } from "../events.js";
import { sampleRangeInteger } from "../random/random-draws.js";
import { nextXorShift32 } from "../random/random.js";
import { type DrawRecorder, sampleDraw } from "../debug/debug-trace.js";
import { ForcedMark, type RandomControl } from "../random/random-control.js";
import {
  type RuntimeSnapshot,
  type TimerInterruptionOf,
  validSessionTime,
} from "../snapshot/state.js";
import {
  expireTimerRound,
  settledTimerRecord,
  stopTimer,
  type RuntimeTimerRangeSnapshot,
  type TimerCore,
  type RuntimeSettledTimerSnapshot,
} from "../background/timers.js";
import {
  type ActionKind,
  assertEventSequenceCapacity,
  type OwingState,
  owedCompletionEvents,
  settlementSequence,
  takeSequenceOwing,
} from "./support.js";
import { copySpan } from "../../plan/source-location.js";
import type { CatchUpState } from "./catch-up-state.js";

/**
 * Whether a queued block may start now in a session's catch-up state; `blockRunning` says whether a block runs now in
 * the state it is given. It takes the state so that a caller on the per-instruction path passes a function and builds
 * none. It does not see that a play's own block waits for the store of the play's handle (`waitsForStore`,
 * `../chain/blocks.ts`): who starts a block, or says that one starts next, asks that too (the driver's turn, `rt.due`,
 * the event hold's `blockDue`). The others need not: only running on reaches that store, so a host operation that
 * finds a block queued is right to ask for a run first, and no answer's release and no statement stop stands before it.
 */
export function blockMayStart<Owner extends object, S extends CatchUpState<Owner>>(
  state: S,
  blockRunning: (state: S) => boolean,
): boolean {
  if (!timerHandlerQueuedAndUnblocked<Owner, S>(state, blockRunning)) return false;
  const foreground = state.foregroundAction;
  return foreground === null || interruptibleAction(foreground) !== null;
}

/**
 * A queued block waits for a foreground host step that `holdsCatchUp` says holds catch-up, also one made inside a
 * running block. Catch-up holds at the block's due time, so the block still runs at that scene time once the host
 * answers.
 */
export function timerHandlerHoldsCatchUp<Owner extends object>(
  snapshot: CatchUpState<Owner>,
): boolean {
  return (
    snapshot.status === "waiting" &&
    snapshot.foregroundAction !== null &&
    holdsCatchUp(snapshot.foregroundAction) &&
    snapshot.pendingTimerHandlers.length > 0
  );
}

function timerHandlerQueuedAndUnblocked<Owner extends object, S extends CatchUpState<Owner>>(
  state: S,
  blockRunning: (state: S) => boolean,
): boolean {
  if (state.pendingTimerHandlers.length === 0) return false;
  if (state.status !== "ready" && state.status !== "running" && state.status !== "waiting")
    return false;
  if (blockRunning(state)) return false;
  return state.interactionResultHandoff === null;
}

/**
 * The session fields a timer's lifecycle reads and writes, whoever keeps its frames and who started its timers: a
 * runtime snapshot, or a session of generated code's state.
 */
export interface TimerState
  extends
    OwingState,
    Pick<RuntimeSnapshot, "currentSessionTimeMs" | "nextEventSequence" | "rng" | "settledTimers"> {
  readonly backgroundActions: NonNullable<ActionKind>[];
  readonly pendingTimerHandlers: object[];
}

/** A timer's background action, whatever record of who started it its timer holds. */
export type TimerAction = TimerActionOf<TimerCore>;

/** The timer actions of a state of type `S`: a snapshot's name who started them, generated code's do not. */
export type TimerActionIn<S extends TimerState> = Extract<
  S["backgroundActions"][number],
  TimerAction
>;

/**
 * What a timer's lifecycle does that depends on how its session keeps frames and who started its timers
 * (`../chain/creators.ts`).
 */
export interface TimerHooks<S extends TimerState, A extends TimerAction> {
  /** The action a running block of `state` interrupted, whose completion events stay reserved; `null` if none. */
  parkedAction(state: S): ActionKind;
  /** After a timer settled or lost its queued blocks: the session drops what nothing needs any more. */
  released(state: S): void;
  /** Queues the block of `action`'s timer for a round that ended at `dueAtMs`. */
  queue(state: S, action: A, handlerFunctionId: number, dueAtMs: number): void;
  /** A round of `timerId` ended while a block runs: at its deadline (`ranOutMs`, its length), or early (`null`). */
  roundEnded(state: S, timerId: number, ranOutMs: number | null): void;
}

/** Finds the active background action of a handle's timer, if it is still running or paused. */
export function activeTimerAction<S extends TimerState>(
  snapshot: S,
  timerId: number,
): TimerActionIn<S> | undefined {
  for (const action of snapshot.backgroundActions) {
    if (action.kind !== "timer") continue;
    // EVIDENCE: invariant: a background action of kind `timer` is one of the state's timer actions.
    const timer = action as TimerActionIn<S>;
    if (timer.timer.timerId === timerId) return timer;
  }
  return undefined;
}

export function timerRecord<S extends TimerState>(
  snapshot: S,
  timerId: number,
): TimerActionIn<S>["timer"] | RuntimeSettledTimerSnapshot | undefined {
  return (
    activeTimerAction(snapshot, timerId)?.timer ??
    snapshot.settledTimers.find((timer) => timer.timerId === timerId)
  );
}

/**
 * Removes a finished or stopped timer from background work, keeps what its handle reads, and publishes its
 * `actionCompleted`. Timer settlements are not retained as `lastSettlement` because no Playroom completion targets them.
 */
function settleTimerAction<S extends TimerState>(
  snapshot: S,
  action: TimerActionIn<S>,
  span: SourceSpan | PlanSourceLocation,
  events: TimerEvents,
  hooks: TimerHooks<S, TimerActionIn<S>>,
): void {
  const settlementKind = action.timer.state;
  if (settlementKind !== "finished" && settlementKind !== "stopped") {
    throw new Error("Only a finished or stopped timer can settle.");
  }
  assertEventSequenceCapacity(snapshot, 1);
  const completionEventSequence = settlementSequence(
    snapshot,
    action,
    hooks.parkedAction(snapshot),
  );
  snapshot.backgroundActions.splice(snapshot.backgroundActions.indexOf(action), 1);
  snapshot.settledTimers.push(settledTimerRecord(action.timer));
  hooks.released(snapshot);
  const settlement: RuntimeTimerSettlementSnapshot = Object.freeze({
    actionId: action.actionId,
    actionKind: "timer",
    settlementKind,
    timerId: action.timer.timerId,
    owningInstruction: action.owningInstruction,
    requestEventSequence: action.requestEventSequence,
    completionEventSequence,
    completedAtMs: snapshot.currentSessionTimeMs,
  });
  events.push(
    Object.freeze({
      kind: "actionCompleted",
      sequence: completionEventSequence,
      settlement,
      span: copySpan(span),
    } satisfies ActionCompletedEvent<object> & TimerCompletedEvent),
  );
}

/** A timer's `actionCompleted`, which every session's event list takes. */
export interface TimerCompletedEvent {
  readonly kind: "actionCompleted";
  readonly sequence: number;
  readonly settlement: RuntimeTimerSettlementSnapshot;
  readonly span: SourceSpan;
}

/** Where a timer's lifecycle puts the events it makes: the session's event list. */
export interface TimerEvents {
  push(event: TimerCompletedEvent): void;
}

/**
 * The branches that end a timer's round and so may draw its repeat round (#3027 step 7): each hands
 * the round's producer (`expireTimerAction`) its own recorder.
 */
type RoundRow =
  "storeProperty.timerExpiry" | "method.pauseDueTimer" | "timer.zeroRound" | "dueRound";

/**
 * A deciding branch's recorder of a timer round's repeat draw, as `expireTimerAction` requires it: its row, and the
 * operation's draws and random control as the branch reads them when it runs. No trace is an operation mode (`draws`
 * gives `null`), not a disposition. Its row is part of its type, so a helper typed for one row takes no other; the
 * producer takes any row, so the inventory checks that each is made, with a literal row, in its own branch's body.
 */
export class RoundRecorder<Row extends RoundRow> {
  readonly #row: Row;
  readonly #draws: () => DrawRecorder | null;
  readonly #control: () => RandomControl | null;
  private constructor(
    row: Row,
    draws: () => DrawRecorder | null,
    control: () => RandomControl | null,
  ) {
    this.#row = row;
    this.#draws = draws;
    this.#control = control;
  }
  /**
   * The recorder of `row`, made where its branch is dispatched: the store's and the pause's arms once per session, a
   * due and a zero round per round they settle; it holds two closures and reads them when drawing.
   */
  public static of<Row extends RoundRow>(
    row: Row,
    draws: () => DrawRecorder | null,
    control: () => RandomControl | null,
  ): RoundRecorder<Row> {
    return new RoundRecorder(row, draws, control);
  }
  public get row(): Row {
    return this.#row;
  }
  public draws(): DrawRecorder | null {
    return this.#draws();
  }
  public control(): RandomControl | null {
    return this.#control();
  }
}

/**
 * Ends the current round at `endedAtMs`: the scheduled deadline for natural expiry (`ranOut`), or the current scene time
 * for an explicit `remaining` of zero. Queues the expiry block once and settles a timer that does not repeat. A
 * repeating range's next round is drawn through the deciding branch's `rounds`.
 */
export function expireTimerAction<S extends TimerState, Row extends RoundRow>(
  snapshot: S,
  action: TimerActionIn<S>,
  endedAtMs: number,
  span: SourceSpan | PlanSourceLocation,
  events: TimerEvents,
  hooks: TimerHooks<S, TimerActionIn<S>>,
  rounds: RoundRecorder<Row>,
  ranOut = false,
): void {
  const timer = action.timer;
  const roundMs = timer.roundDurationMs;
  expireTimerRound(timer, endedAtMs, (range) =>
    drawWholeUnits(snapshot, action.owningInstruction, range, rounds),
  );
  // After the draw: a paused draw throws before this, and undoing its unit does not undo the frame.
  hooks.roundEnded(snapshot, timer.timerId, ranOut ? roundMs : null);
  // A next deadline outside the session range, an exhausted anchored round index, or an unanchored round that cannot
  // advance would loop forever; the timer finishes instead. Anchored rounds always advance their index, so rounds
  // shorter than the deadline's resolution may end at the same time without looping.
  if (
    timer.state === "running" &&
    (!validSessionTime(timer.deadlineMs) ||
      (timer.anchoredRounds === null
        ? timer.deadlineMs! <= endedAtMs
        : timer.anchoredRounds >= Number.MAX_SAFE_INTEGER - 1))
  ) {
    // Running time up to the end of the last round is kept, including an anchored sequence's rounds.
    timer.elapsedMs += Math.max(0, endedAtMs - timer.runningSinceMs!);
    timer.state = "finished";
    timer.deadlineMs = null;
    timer.runningSinceMs = null;
    timer.anchoredRounds = null;
  }
  if (timer.handlerFunctionId !== null) {
    hooks.queue(snapshot, action, timer.handlerFunctionId, endedAtMs);
  }
  if (timer.state === "finished") settleTimerAction(snapshot, action, span, events, hooks);
}

/** A round's end noted on the running block's `interruption`. */
export function noteRoundEnd(
  interruption: TimerInterruptionOf<unknown>,
  timerId: number,
  ranOutMs: number | null,
): void {
  if (!("timerId" in interruption) || interruption.timerId !== timerId) return;
  if (ranOutMs !== null && interruption.currentRoundInBlock) interruption.endedRoundMs = ranOutMs;
  interruption.currentRoundInBlock = true;
}

/**
 * Developer warning `TSW018` as a timer's block returns normally, once per timer: a whole round of the timer ran out
 * inside the block. Blocks never interrupt each other, so while this repeats, the next round is due at every return and
 * the path the blocks interrupt cannot continue.
 */
export function reportBlockOverrun<S extends TimerState>(
  plan: InstructionPlan,
  snapshot: S,
  interruption: TimerInterruptionOf<unknown>,
  events: { push(event: DeveloperWarningEvent): void },
): void {
  if (!("timerId" in interruption)) return;
  const roundMs = interruption.endedRoundMs;
  if (roundMs === null) return;
  // A stopped timer repeats no more.
  const action = activeTimerAction(snapshot, interruption.timerId);
  if (action === undefined || action.timer.overrunReported) return;
  action.timer.overrunReported = true;
  const span = timerSpan(plan, action.owningInstruction);
  const location = `${instructionSourcePath(plan, action.owningInstruction)}:${span.start.line + 1}`;
  assertEventSequenceCapacity(snapshot, 1);
  events.push(
    Object.freeze({
      kind: "developerWarning",
      // After the block's frame went, no action is parked; the warning discharges one owed completion.
      sequence: takeSequenceOwing(snapshot, owedCompletionEvents(snapshot, null) - 1),
      severity: "warning",
      code: "TSW018" satisfies DeveloperWarningCode,
      message: `The timer at ${location} started its next round before its block had finished, because the block took at least as long as its period of ${formatDuration(roundMs)}. While this repeats, the script after the timer cannot continue. Make the block shorter than the period, or the period longer.`,
      span,
    } satisfies DeveloperWarningEvent),
  );
}

/** `stop()`: cancels the timer and any of its expiry blocks that have not started. */
export function stopTimerAction<S extends TimerState>(
  snapshot: S,
  action: TimerActionIn<S>,
  span: SourceSpan | PlanSourceLocation,
  events: TimerEvents,
  hooks: TimerHooks<S, TimerActionIn<S>>,
): void {
  stopTimer(action.timer, snapshot.currentSessionTimeMs);
  dropQueuedExpiryBlocks(snapshot, action.timer.timerId);
  settleTimerAction(snapshot, action, span, events, hooks);
}

/**
 * `stop()` on a timer handle. An active timer stops as with `stopTimerAction`; a finished one stays finished and loses
 * only its expiry blocks that have not started. A stopped timer has none.
 */
export function stopTimerHandle<S extends TimerState>(
  snapshot: S,
  timerId: number,
  span: SourceSpan | PlanSourceLocation,
  events: TimerEvents,
  hooks: TimerHooks<S, TimerActionIn<S>>,
): void {
  const action = activeTimerAction(snapshot, timerId);
  if (action !== undefined) {
    stopTimerAction(snapshot, action, span, events, hooks);
  } else if (timerRecord(snapshot, timerId)?.state === "finished") {
    dropQueuedExpiryBlocks(snapshot, timerId);
    hooks.released(snapshot);
  }
}

function dropQueuedExpiryBlocks(snapshot: TimerState, timerId: number): void {
  for (let index = snapshot.pendingTimerHandlers.length - 1; index >= 0; index -= 1) {
    const invocation = snapshot.pendingTimerHandlers[index]!;
    if ("timerId" in invocation && invocation.timerId === timerId) {
      snapshot.pendingTimerHandlers.splice(index, 1);
    }
  }
}

/**
 * Script end and `exit` stop every timer and drop queued expiry blocks. This is cleanup of the ended session rather
 * than a sequence of individual settlements, so no events are emitted.
 */
export function stopAllTimersForSessionEnd<S extends TimerState>(snapshot: S): void {
  for (let index = snapshot.backgroundActions.length - 1; index >= 0; index -= 1) {
    if (snapshot.backgroundActions[index]!.kind !== "timer") continue;
    // EVIDENCE: invariant: a background action of kind `timer` is one of the state's timer actions.
    const action = snapshot.backgroundActions[index] as TimerActionIn<S>;
    stopTimer(action.timer, snapshot.currentSessionTimeMs);
    snapshot.backgroundActions.splice(index, 1);
    snapshot.settledTimers.push(settledTimerRecord(action.timer));
  }
  snapshot.pendingTimerHandlers.length = 0;
}

/**
 * Queues one expiry of `timerId`'s block, due at `dueAtMs`, in any session's queue: counted on the entry before it when
 * that is the same timer's, else a new entry from `entry`.
 */
export function queueTimerHandler<I extends { readonly dueAtMs: number; count: number }>(
  queue: I[],
  timerId: number,
  dueAtMs: number,
  entry: () => I,
): void {
  queueDueBlock(
    queue,
    dueAtMs,
    (previous) => "timerId" in previous && previous.timerId === timerId,
    entry,
  );
}

/**
 * Draws a repeat round from the persisted session RNG. Its site is the duration of the timer's start, where its first
 * round was drawn. Its own sampler (#3027 step 7): the round's record, its resolution and its preview in one call.
 */
function drawWholeUnits(
  snapshot: Pick<RuntimeSnapshot, "rng">,
  owningInstruction: number,
  range: RuntimeTimerRangeSnapshot,
  rounds: RoundRecorder<RoundRow>,
): number {
  const trace = rounds.draws();
  const control = rounds.control();
  const length = range.end - range.start + (range.inclusive ? 1 : 0);
  let site: SourceSpan | PlanSourceLocation | null = null;
  if (control !== null) {
    const start = control.plan.instructions[owningInstruction]!;
    site = start.kind === "startTimer" ? start.duration.span : start.span;
    control.checkOrigin(owningInstruction, site, "timerRepeat");
  }
  const drawId = snapshot.rng.state;
  let draws = 0;
  // Always the serialized generator, as a glob's draw (`pickedIndex`), also when the host injected a source.
  const natural = sampleRangeInteger(
    () => {
      draws += 1;
      return nextXorShift32(snapshot.rng);
    },
    range,
    length,
  );
  const facts =
    trace === null || draws === 0
      ? null
      : {
          operation: "timerRepeat" as const,
          span: null,
          choices: length,
          range: {
            kind: "range" as const,
            start: range.start,
            end: range.end,
            inclusive: range.inclusive,
          },
          stateBefore: drawId,
          stateAfter: snapshot.rng.state,
          draws,
        };
  return sampleDraw(trace, facts, () => {
    if (control === null || site === null)
      return { result: natural, forced: false, shown: () => natural };
    const mark = new ForcedMark();
    const resolved = control.resolve(
      owningInstruction,
      site,
      "timerRepeat",
      drawId,
      { kind: "number", value: natural },
      () => ({ kind: "integer", min: range.start, max: range.start + length - 1 }),
      mark,
    );
    if (resolved.kind !== "number")
      throw new Error("A timer round resolved to another kind of outcome.");
    const units = resolved.value;
    return { result: units, forced: mark.forced, shown: () => units };
  });
}

export function timerSpan(plan: InstructionPlan, owningInstruction: number): SourceSpan {
  const location: PlanSourceLocation =
    plan.instructions[owningInstruction]?.span ?? mainSourceSpan(plan);
  return copySpan(location);
}
