import { captureExternalData } from "../../external-data-capture.js";
import { type InstructionPlan } from "../../plan/model.js";
import type { AwaitResumePlace } from "../../plan/resume-rows.js";
import { positiveSafeInteger } from "../../plan/validation-support.js";
import { MAX_RUNTIME_SESSION_TIME_MS, validSessionTime } from "../snapshot/state.js";
import {
  type ForegroundActionOf,
  type SessionMediaAction,
  requiredActionCompletionEvents,
  type TimedAction,
  type TimedActionCore,
  type TimedSettlementCore,
} from "../actions/model.js";
import { isPlainRecord } from "../values/plain-data.js";
import type { TimeObservationOutcome } from "./model.js";
import { skipSilentRounds } from "../background/timers.js";
import {
  nextMediaEvent,
  pruneMediaPoints,
  recordMediaProgress,
  repeatsSilently,
  skipSilentPasses,
} from "../background/media.js";
import {
  applyMediaEvent,
  type MediaEvents,
  type MediaHooks,
  type MediaState,
  mediaSpan,
} from "./media-lifecycle.js";
import {
  expireTimerAction,
  RoundRecorder,
  type TimerActionIn,
  type TimerEvents,
  type TimerHooks,
  timerHandlerHoldsCatchUp,
  type TimerState,
} from "./timer-lifecycle.js";
import { type TraceStore } from "../debug/debug-trace.js";
import { owedCompletionEvents, takeSequenceOwing } from "./support.js";
import {
  type RandomControl,
  RandomSuspension,
  type RandomRootOperation,
} from "../random/random-control.js";
import type { SourceSpan } from "../../source.js";
import { type DueWork, type OtherDueWork, timedWorkOf } from "./timed-work.js";
import type {
  CatchUpState,
  CompletionSink,
  QueuedBlock,
  RequestOwnerOf,
  SettlementOwnerOf,
} from "./catch-up-state.js";

export { runtimeTimedWork, type RuntimeTimedWork } from "./timed-work.js";
import { randomDrawPending } from "./model.js";

/** One Playroom sample of media playback: the active playback time of `segment` so far. */
export interface MediaProgressReport {
  readonly mediaId: number;
  readonly segment: number;
  readonly progressMs: number;
}

/**
 * Catching up any session's state `S`, through `execution`'s answers and dispatch for that state. A draw that pauses
 * records the operation `root` it interrupted, which resuming finishes, and for Step to event whether it had committed
 * an event before the unit.
 */
export function catchUpThrough<S extends CatchUpState<SettlementOwnerOf<S>>>(
  current: S,
  events: CompletionSink<SettlementOwnerOf<S>>,
  control: RandomControl | null,
  execution: CatchUpExecution<S>,
  root: RandomRootOperation = "dueWork",
  eventsBefore: () => boolean = () => false,
): RandomControl | null {
  try {
    processDueWorkThrough(current, events, execution);
  } catch (error) {
    if (!(error instanceof RandomSuspension)) throw error;
    current.randomControl = {
      forcedChoices: current.randomControl?.forcedChoices ?? 0,
      pending: {
        draw: error.draw,
        unit: "dueWork",
        root,
        instructionBudget: null,
        instructionsUsed: null,
        eventsBefore: root === "stepToEvent" && eventsBefore(),
        forced: error.journal.forced,
        builtinResults: error.journal.builtinResults,
      },
    };
  }
  if (control !== null && control.receipts.length > 0)
    current.randomControl = {
      forcedChoices: (current.randomControl?.forcedChoices ?? 0) + control.receipts.length,
      pending: current.randomControl?.pending ?? null,
    };
  return control;
}

/**
 * An observation of any session's state, before its catch-up: why it is refused, changing nothing, or `null` once the
 * observed time and the samples of running media are recorded. The whole batch is checked first; a failed session
 * records the time but no playback.
 */
export function recordObservation<S extends CatchUpState<SettlementOwnerOf<S>>>(
  current: S,
  suppliedNowMs: unknown,
  mediaReports: unknown,
): Exclude<TimeObservationOutcome, { readonly kind: "observed" }> | null {
  const paused = randomDrawPending(current);
  if (paused !== null) return paused;
  const observation = validateObservation(suppliedNowMs, mediaReports);
  if (observation.kind === "invalidObservation") return observation;
  const { nowMs, reports } = observation;
  current.observedSessionTimeMs = Math.max(current.observedSessionTimeMs, nowMs);
  if (current.status !== "failed") {
    for (const report of reports) {
      const action = current.backgroundActions.find(
        (candidate): candidate is SessionMediaAction => {
          if (candidate.kind !== "media") return false;
          // EVIDENCE: invariant: a session's background action of kind `media` is its media.
          const media = candidate as SessionMediaAction;
          return media.media.mediaId === report.mediaId;
        },
      );
      if (action !== undefined) {
        recordMediaProgress(action.media, report.segment, report.progressMs, nowMs);
      }
    }
  }
  return null;
}

/**
 * Why an observation's time or its media reports are refused, or the time and the reports captured and checked: what
 * `recordObservation` records once no random draw is pending, and what a host can check before it observes.
 */
export function validateObservation(
  suppliedNowMs: unknown,
  mediaReports: unknown,
):
  | Extract<TimeObservationOutcome, { readonly kind: "invalidObservation" }>
  | {
      readonly kind: "valid";
      readonly nowMs: number;
      readonly reports: readonly MediaProgressReport[];
    } {
  if (!validSessionTime(suppliedNowMs))
    return {
      kind: "invalidObservation",
      message: `Time observation must be a finite number from 0 through ${MAX_RUNTIME_SESSION_TIME_MS}.`,
    };
  const reports = parseMediaReports(mediaReports);
  if (reports === null)
    return {
      kind: "invalidObservation",
      message:
        "Media progress reports must be a plain-data list of { mediaId, segment, progressMs } with a positive media ID, a non-negative segment, and a finite non-negative progress.",
    };
  return { kind: "valid", nowMs: suppliedNowMs, reports };
}

/** The due work of any session's state, done through `execution`'s answers and dispatch. */
function processDueWorkThrough<S extends CatchUpState<SettlementOwnerOf<S>>>(
  current: S,
  events: CompletionSink<SettlementOwnerOf<S>>,
  execution: CatchUpExecution<S>,
): void {
  // A failed session is terminal: later observations record time but settle nothing.
  if (current.status === "failed") return;
  for (;;) {
    if (runnable(current, execution)) {
      if (settleHigherDueNow(current, events, execution)) continue;
      return;
    }
    if (timerHandlerHoldsCatchUp<SettlementOwnerOf<S>>(current)) return;
    const due = nextDueWork<SettlementOwnerOf<S>>(current);
    const press = current.admittedPresses[0];
    // An admitted click is input at its time: work due by then goes first, then its block is queued there.
    if (press !== undefined && (due === null || press.observedAtMs < due.deadlineMs)) {
      current.currentSessionTimeMs = Math.max(current.currentSessionTimeMs, press.observedAtMs);
      current.admittedPresses.shift();
      execution.queueClick(current, press.buttonId, press.observedAtMs);
      continue;
    }
    if (due === null) {
      current.currentSessionTimeMs = current.observedSessionTimeMs;
      for (const action of current.backgroundActions) {
        if (action.kind === "media") pruneMediaPoints(action.media, current.currentSessionTimeMs);
      }
      return;
    }
    if (due.kind !== "delay") {
      execution.settleOtherWork(due, current, events);
      continue;
    }
    current.currentSessionTimeMs = Math.max(current.currentSessionTimeMs, due.deadlineMs);
    settleForegroundTimedAction(current, due.action, events, execution);
  }
}

/** Whether a session's state has work to run now: `execution` says which queued block may start in it. */
export function runnable<S extends CatchUpState<SettlementOwnerOf<S>>>(
  state: S,
  execution: Pick<DelayPositions<S>, "nextBlock">,
): boolean {
  if (state.status === "ready" || state.status === "running") return true;
  return state.status === "waiting" && execution.nextBlock(state) !== null;
}

/**
 * Settles one piece of the work due at the scene time that may queue a block of the higher level, while a basic block is
 * the next to start, so that `nextBlock` chooses among all that are due then. Gives whether there was one.
 */
function settleHigherDueNow<S extends CatchUpState<SettlementOwnerOf<S>>>(
  current: S,
  events: CompletionSink<SettlementOwnerOf<S>>,
  execution: CatchUpExecution<S>,
): boolean {
  const { higherBlocks } = execution;
  if (higherBlocks.size === 0 || current.status !== "waiting") return false;
  const next = execution.nextBlock(current);
  if (next === null || higherBlocks.has(next.handlerFunctionId)) return false;
  for (const work of timedWorkOf<SettlementOwnerOf<S>>(current)) {
    if (work.deadlineMs > current.currentSessionTimeMs) continue;
    if (work.kind !== "timer" && work.kind !== "media") continue;
    const blocks =
      work.kind === "timer"
        ? [work.action.timer.handlerFunctionId]
        : [
            ...work.action.media.cues.map((cue) => cue.functionId),
            work.action.media.finishFunctionId,
          ];
    if (!blocks.some((id) => id !== null && higherBlocks.has(id))) continue;
    execution.settleOtherWork(work, current, events);
    return true;
  }
  return false;
}

/** Media departures happen after other work at the same scene time; everything else is phase 0. */
function workPhase<Owner extends object>(work: DueWork<Owner>): number {
  return work.kind === "media" && work.event.kind === "departure" ? 1 : 0;
}

function precedes(
  left: { readonly deadlineMs: number; readonly phase: number; readonly actionId: number },
  right: { readonly deadlineMs: number; readonly phase: number; readonly actionId: number },
): boolean {
  return (
    left.deadlineMs < right.deadlineMs ||
    (left.deadlineMs === right.deadlineMs &&
      (left.phase < right.phase || (left.phase === right.phase && left.actionId < right.actionId)))
  );
}

/**
 * The earliest timed work due by the observed time, by `(deadline, phase, action ID)`. Catch-up asks it only while no
 * queued block may start, so a block due earlier than a wait's end interrupts the wait first.
 */
function nextDueWork<Owner extends object>(state: CatchUpState<Owner>): DueWork<Owner> | null {
  let earliest: DueWork<Owner> | null = null;
  for (const candidate of timedWorkOf(state)) {
    if (candidate.deadlineMs > state.observedSessionTimeMs) continue;
    if (
      earliest === null ||
      precedes(
        { ...candidate, phase: workPhase(candidate) },
        { ...earliest, phase: workPhase(earliest) },
      )
    ) {
      earliest = candidate;
    }
  }
  return earliest;
}

/**
 * The earliest other timed work, the first admitted click, or the observed time, by `(deadline, phase, action ID)`:
 * at one deadline, the observed time (phase 0, action ID `Infinity`) follows only the work of phase 0; media departures
 * are phase 1 and the admitted click phase 2, after all work at its time; within a phase the lower action ID goes first.
 */
function nextOtherWork<Owner extends object>(
  snapshot: CatchUpState<Owner>,
  actionId: number,
): { readonly deadlineMs: number; readonly phase: number; readonly actionId: number } {
  let boundary = { deadlineMs: snapshot.observedSessionTimeMs, phase: 0, actionId: Infinity };
  const press = snapshot.admittedPresses[0];
  if (press !== undefined && press.observedAtMs < boundary.deadlineMs)
    boundary = { deadlineMs: press.observedAtMs, phase: 2, actionId: Infinity };
  for (const candidate of timedWorkOf<Owner>(snapshot)) {
    const work = { ...candidate, phase: workPhase(candidate) };
    if (candidate.actionId !== actionId && precedes(work, boundary)) {
      boundary = { deadlineMs: work.deadlineMs, phase: work.phase, actionId: work.actionId };
    }
  }
  return boundary;
}

/**
 * What catch-up reads of a session of state `S` around its delays and reading times, whose owner fields
 * `SettlementOwnerOf<S>` gives (a snapshot's: the instruction and its continuation). Each answer reads the state it is
 * handed, so a staged copy answers for itself; the record's own fields are the session's, catch-up only moves its time
 * and settlements.
 */
export interface DelayPositions<in out S extends CatchUpState<SettlementOwnerOf<S>>> {
  /** Where the script continues once `settlement` is made. */
  continueAfter(state: S, settlement: TimedSettlementCore & SettlementOwnerOf<S>): void;
  /** The source span of the place that `record` belongs to. */
  spanOf(record: (TimedActionCore | TimedSettlementCore) & SettlementOwnerOf<S>): SourceSpan;
  /** An independent copy of `settlement`. */
  cloneSettlement(
    settlement: TimedSettlementCore & SettlementOwnerOf<S>,
  ): TimedSettlementCore & SettlementOwnerOf<S>;
  /** The owner fields that `action`'s settlement records. */
  settlementOwner(action: TimedActionCore & SettlementOwnerOf<S>): SettlementOwnerOf<S>;
  /**
   * The queued block that may start now in `state`, or `null`. Where in the script it starts is `blockStartsAt`'s
   * (`../chain/blocks.ts`).
   */
  nextBlock(state: S): QueuedBlock | null;
  /** The actions the running blocks of `state` interrupted, outermost first, whose completion events stay reserved. */
  parkedActions(state: S): readonly ForegroundActionOf<SettlementOwnerOf<S>>[];
  /**
   * The owner of an action requested now in `state`, for the await at `resume`: it holds the fields its settlement's
   * owner takes from it, so the action is one of `state`'s.
   */
  requestOwner(state: S, resume: AwaitResumePlace): RequestOwnerOf<S> & SettlementOwnerOf<S>;
}

/**
 * A session's catch-up: its positions; `settleOtherWork`, which settles due work other than a delay or reading time
 * whole (a timer's round, a media event, a button's timeout) in the state catch-up runs on, its completion events in
 * `events`; and `queueClick`, which queues the block of a shown button's admitted click. One is made per catch-up.
 */
export interface CatchUpExecution<
  in out S extends CatchUpState<SettlementOwnerOf<S>>,
> extends DelayPositions<S> {
  settleOtherWork(
    due: OtherDueWork<SettlementOwnerOf<S>>,
    current: S,
    events: CompletionSink<SettlementOwnerOf<S>>,
  ): void;
  queueClick(current: S, buttonId: number, dueAtMs: number): void;
  /** The blocks of the higher level, by their handler's plan function ID. */
  readonly higherBlocks: ReadonlySet<number>;
}

/**
 * A timer's round due at `deadlineMs`, as catch-up settles it in any session (`hooks` its own): scene time moves to the
 * deadline, the anchored silent rounds due before the next other work are skipped, and the round ends at its deadline.
 */
export function settleDueTimer<S extends CatchUpState<SettlementOwnerOf<S>> & TimerState>(
  current: S,
  action: TimerActionIn<S>,
  deadlineMs: number,
  span: SourceSpan,
  events: TimerEvents,
  hooks: TimerHooks<S, TimerActionIn<S>>,
  trace: TraceStore | null,
  control: RandomControl | null,
): void {
  current.currentSessionTimeMs = Math.max(current.currentSessionTimeMs, deadlineMs);
  // Silent rounds may be skipped only up to the next other work, which could observe or change this timer.
  const boundary = nextOtherWork<SettlementOwnerOf<S>>(current, action.actionId);
  skipSilentRounds(
    action.timer,
    boundary.deadlineMs,
    boundary.phase > 0 || action.actionId < boundary.actionId,
  );
  current.currentSessionTimeMs = Math.max(current.currentSessionTimeMs, action.timer.deadlineMs!);
  trace?.at(action.owningInstruction, current.currentSessionTimeMs);
  expireTimerAction(
    current,
    action,
    action.timer.deadlineMs!,
    span,
    events,
    hooks,
    // The due round's recorder, the driver's own row (#3027 step 7).
    RoundRecorder.of(
      "dueRound",
      () => trace,
      () => control,
    ),
    true,
  );
}

/**
 * Settles one due media event of any session's state at its scene time: one timeline event per iteration, so a queued
 * cue block holds catch-up like a timer expiry.
 */
export function settleDueMedia<S extends MediaState<SettlementOwnerOf<S>>>(
  plan: InstructionPlan,
  current: S,
  due: Extract<OtherDueWork<SettlementOwnerOf<S>>, { readonly kind: "media" }>,
  events: MediaEvents<S>,
  hooks: MediaHooks<S>,
): void {
  current.currentSessionTimeMs = Math.max(current.currentSessionTimeMs, due.deadlineMs);
  const media = due.action.media;
  let event = due.event;
  if (repeatsSilently(media)) {
    // Silent pass ends may be skipped only up to the next other work, which could observe or change this media.
    const boundary = nextOtherWork<SettlementOwnerOf<S>>(current, due.actionId);
    skipSilentPasses(
      media,
      boundary.deadlineMs,
      boundary.phase > 0 || due.actionId < boundary.actionId,
    );
    event = nextMediaEvent(media)!;
    current.currentSessionTimeMs = Math.max(current.currentSessionTimeMs, event.dueAtMs!);
  }
  const span = mediaSpan(plan, due.action.owningInstruction);
  applyMediaEvent(plan, current, due.action, event, events, span, hooks);
}

function settleForegroundTimedAction<S extends CatchUpState<SettlementOwnerOf<S>>>(
  state: S,
  action: TimedAction<SettlementOwnerOf<S>>,
  events: CompletionSink<SettlementOwnerOf<S>>,
  execution: CatchUpExecution<S>,
): void {
  const completionEventSequence = takeSequenceOwing(
    state,
    owedCompletionEvents(state, execution.parkedActions(state)) -
      requiredActionCompletionEvents(action),
  );
  const owner = execution.settlementOwner(action);
  const settlement =
    action.kind === "delay"
      ? timedSettlement(action, "delay", owner, completionEventSequence, state.currentSessionTimeMs)
      : timedSettlement(
          action,
          "chatPacingGate",
          owner,
          completionEventSequence,
          state.currentSessionTimeMs,
        );
  state.foregroundAction = null;
  state.lastSettlement = settlement;
  state.status = "running";
  execution.continueAfter(state, settlement);
  events.push(
    Object.freeze({
      kind: "actionCompleted",
      sequence: completionEventSequence,
      settlement,
      span: execution.spanOf(action),
    } as const),
  );
}

/**
 * The settlement of a delay or reading time that its deadline completes, with `owner`'s fields after its kinds: the
 * order every session's record keeps.
 */
export function timedSettlement<
  Kind extends TimedSettlementCore["actionKind"],
  Owner extends object,
>(
  action: Pick<TimedSettlementCore, "actionId" | "requestEventSequence" | "deadlineMs">,
  actionKind: Kind,
  owner: Owner,
  completionEventSequence: number,
  completedAtMs: number,
): TimedSettlementCore & { readonly actionKind: Kind } & Owner {
  return Object.freeze({
    actionId: action.actionId,
    actionKind,
    settlementKind: "completed" as const,
    ...owner,
    requestEventSequence: action.requestEventSequence,
    completionEventSequence,
    deadlineMs: action.deadlineMs,
    completedAtMs,
  });
}

/** Parses the captured plain data of a host batch; one malformed entry refuses the whole batch. */
function parseMediaReports(value: unknown): MediaProgressReport[] | null {
  const captured = captureExternalData(value);
  if (!captured.ok || !Array.isArray(captured.value)) return null;
  const reports: MediaProgressReport[] = [];
  const entries: readonly unknown[] = captured.value;
  for (const entry of entries) {
    if (!isPlainRecord(entry)) return null;
    const { mediaId, segment, progressMs } = entry;
    if (
      !positiveSafeInteger(mediaId) ||
      typeof segment !== "number" ||
      !Number.isSafeInteger(segment) ||
      segment < 0 ||
      !validSessionTime(progressMs)
    )
      return null;
    reports.push({ mediaId, segment, progressMs });
  }
  return reports;
}
