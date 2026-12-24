import { exactDurationMilliseconds } from "../values/temporal-operations.js";
import type { DelayDisplay, DurationUnitPlan } from "../../plan/model.js";
import { rangeStartProblem, rangeText } from "../../range-checks.js";
import { UNIT_AMOUNT_RULE, unitAmountFix } from "../../operand-rules.js";
import {
  isDelayLength,
  isRoundLength,
  negativeDelayMessage,
  sceneTimeMessage,
  zeroRoundMessage,
} from "../../delay-rules.js";
import { isTimerDisplay, timerDisplayMessage } from "../../handle-rules.js";
import type { RangeDraw } from "../expression-rules/draws.js";
import { fault, internalFault } from "../errors.js";
import {
  type ParkedActions,
  assertCounterCanAdvance,
  assertEventSequenceCapacity,
  type OwingState,
  owedCompletionEvents,
  takeSequenceOwing,
} from "../operations/support.js";
import type { SerializableRuntimeValue } from "../../values/value-shapes.js";
import { type RuntimeSnapshot } from "../snapshot/state.js";
import { ACTION_COMPLETION_EVENTS, type DelayActionCore } from "../actions/model.js";
import { futureDeadline } from "../actions/delay.js";
import {
  expireTimerAction,
  RoundRecorder,
  type TimerAction,
  type TimerActionIn,
  type TimerCompletedEvent,
  type TimerHooks,
  type TimerState,
} from "../operations/timer-lifecycle.js";
import { type TimerCore } from "../background/timers.js";
import { describeShownValue, shownChoice } from "../values/value-types.js";
import { isAnyDuration, isDuration, isRange } from "../../values/value-predicates.js";
import { type CheckedLength, checkedLength, DURATION_UNIT_MILLISECONDS } from "../../duration.js";
import { durationFix } from "./support.js";
import { type SourceSpan } from "../expression-rules/support.js";
import { copySpan } from "../../plan/source-location.js";
import type { TraceStore } from "../debug/debug-trace.js";
import type { SourceSpan as EventSpan } from "../../source.js";
import type { RandomControl } from "../random/random-control.js";

/**
 * The fields of a `wait` or a blocking timer that do not name its owner, from its evaluated duration (a range drawn once
 * through `random`), its display and its label: its deadline checked, and its action number and request sequence taken
 * while the completions of the state's actions and of the actions the running blocks interrupted stay reserved, which
 * `positions` finds only once a request is made. `null` for one of no time, which takes neither.
 */
export function delayRequest<
  S extends OwingState &
    Pick<RuntimeSnapshot, "nextEventSequence" | "nextActionId" | "currentSessionTimeMs">,
>(
  snapshot: S,
  positions: { parkedActions(state: S): ParkedActions },
  random: RangeDraw,
  duration: SerializableRuntimeValue,
  unit: DurationUnitPlan | null,
  command: "wait" | "timer",
  display: DelayDisplay,
  label: string | null,
  durationSpan: SourceSpan,
  span: SourceSpan,
): DelayActionCore | null {
  const durationMs = timerDurationMs(random, duration, unit, command, durationSpan).milliseconds;
  const deadlineMs = futureDeadline(snapshot, durationMs, command, durationSpan);
  if (durationMs === 0) return null;
  if (
    !Number.isSafeInteger(snapshot.nextActionId) ||
    snapshot.nextActionId >= Number.MAX_SAFE_INTEGER
  ) {
    throw fault("TSR051", internalFault("The session has used up its action numbers."), span);
  }
  // The wait's request and its completion.
  assertEventSequenceCapacity(snapshot, 1 + ACTION_COMPLETION_EVENTS.delay, span);
  const requestEventSequence = takeSequenceOwing(
    snapshot,
    owedCompletionEvents(snapshot, positions.parkedActions(snapshot)),
  );
  const actionId = snapshot.nextActionId;
  snapshot.nextActionId += 1;
  return {
    kind: "delay",
    actionId,
    createdAtMs: snapshot.currentSessionTimeMs,
    deadlineMs,
    expectedCompletion: "time",
    display,
    label,
    requestEventSequence,
  };
}

/**
 * Converts an evaluated `wait`/`timer` duration to milliseconds: a duration value, or a number of the `unit` after it
 * or a range of whole such units, drawn once from the session RNG, with the text a refusal of its length shows. A
 * number without a unit fails. Invalid ranges fail before the draw.
 */
function timerDurationMs(
  random: RangeDraw,
  value: SerializableRuntimeValue,
  unit: DurationUnitPlan | null,
  command: "wait" | "timer",
  span: SourceSpan,
): CheckedLength {
  const range = isRange(value) && unit !== null ? value : null;
  const below =
    range === null
      ? null
      : rangeStartProblem(command, false, range.start, unit!, `this range is ${rangeText(range)}`);
  if (below !== null) throw fault("TSR050", below, span);
  const drawn =
    range === null ? value : random.randomIntegerInRange(range, span, `A ${command}`, "duration");
  const amount =
    isAnyDuration(drawn) && unit === null
      ? exactDurationMilliseconds(drawn, command === "timer" ? "A timer" : "'wait'", span)
      : drawn;
  if (isRange(drawn))
    throw fault(
      "TSR050",
      `A ${command} takes a duration, but this is the range ${rangeText(drawn)}. Give the range a unit, such as '(${rangeText(drawn)}) s'.`,
      span,
    );
  // The unit after the duration is kept apart for a range, but the amount before it is a number as before any unit.
  if (unit !== null && typeof drawn !== "number")
    throw fault(
      "TSR027",
      `${UNIT_AMOUNT_RULE}, but this is ${describeShownValue(drawn)}.${unitAmountFix(unit, isAnyDuration(drawn))}`,
      span,
    );
  if (
    typeof amount !== "number" ||
    (unit === null && !isDuration(drawn)) ||
    !Number.isFinite(amount) ||
    !isDelayLength(amount)
  ) {
    throw fault(
      "TSR050",
      typeof amount === "number" && !isDelayLength(amount) && (unit !== null || isDuration(drawn))
        ? negativeDelayMessage(command, describeShownValue(drawn))
        : `A ${command} takes a duration, but this is ${describeShownValue(drawn)}. ${durationFix(drawn, "30 s")}`,
      span,
    );
  }
  // A number written apart from its unit is made whole as the compile-time check reads it (#4130).
  const length = isDuration(drawn)
    ? { milliseconds: amount, shown: describeShownValue(drawn) }
    : checkedLength(amount * DURATION_UNIT_MILLISECONDS[unit!], describeShownValue(drawn));
  if (!Number.isFinite(length.milliseconds)) {
    throw fault("TSR050", sceneTimeMessage(command), span);
  }
  return length;
}

/** A `startTimer`'s operands once evaluated, its display and label checked, and its plan's flags. */
export interface TimerOperands {
  readonly duration: SerializableRuntimeValue;
  readonly unit: DurationUnitPlan | null;
  readonly display: DelayDisplay;
  readonly label: string | null;
  readonly repeat: boolean;
  readonly persist: boolean;
  readonly handlerFunctionId: number | null;
}

/** What a session adds to a timer's creation: who started it, its event's copy, and what follows its joining. */
export interface TimerCreation<A extends TimerAction> {
  /**
   * Who started the timer, as its record names it (a snapshot's activation root and captures; nothing in a session of
   * generated code, which keeps it beside the timer): taken once the checks passed, before the request's number.
   */
  creator(): Omit<A["timer"], keyof TimerCore>;
  /** A copy of the timer's record for its request event. */
  copy(timer: A["timer"]): A["timer"];
  /** Runs once the timer joined the background work, before its event: `timerEntries` registers its creator here. */
  created(action: A): void;
}

/** A timer's `actionRequested`, which every session's event list takes. */
export interface TimerRequestedEvent<A extends TimerAction> {
  readonly kind: "actionRequested";
  readonly sequence: number;
  readonly action: A;
  readonly span: EventSpan;
}

/**
 * The `timer async` request from its evaluated `operands`, for any session: a repeating range starting below 1
 * (`rangeStartProblem`), before any draw; its first round's length (`timerDurationMs`); a repeating zero round
 * (`isRoundLength`); the deadline; the action and timer numbers and events' room; its creator, background work and
 * `actionRequested` event, a zero one-shot round expired at once. It returns the action. A fault keeps only its draw.
 */
export function timerRequest<
  S extends TimerState & Pick<RuntimeSnapshot, "nextActionId" | "nextTimerId">,
>(
  snapshot: S,
  hooks: TimerHooks<S, TimerActionIn<S>>,
  creation: TimerCreation<TimerActionIn<S>>,
  random: RangeDraw,
  operands: TimerOperands,
  owningInstruction: number,
  durationSpan: SourceSpan,
  span: SourceSpan,
  events: { push(event: TimerRequestedEvent<TimerActionIn<S>> | TimerCompletedEvent): void },
  trace: TraceStore | null,
  control: RandomControl | null,
): TimerActionIn<S> {
  const { duration, unit, repeat } = operands;
  const range = repeat && isRange(duration) && unit !== null ? duration : null;
  // A range that allows a zero-length round is rejected before its first round is drawn.
  const zeroRange =
    range === null
      ? null
      : rangeStartProblem("timer", true, range.start, unit!, `this range is ${rangeText(range)}`);
  if (zeroRange !== null) throw fault("TSR050", zeroRange, durationSpan);
  const round = timerDurationMs(random, duration, unit, "timer", durationSpan);
  const roundDurationMs = round.milliseconds;
  if (repeat && !isRoundLength(roundDurationMs))
    throw fault("TSR050", zeroRoundMessage(round.shown), durationSpan);
  const deadlineMs = futureDeadline(snapshot, roundDurationMs, "timer", durationSpan, repeat);
  if (
    !Number.isSafeInteger(snapshot.nextActionId) ||
    snapshot.nextActionId >= Number.MAX_SAFE_INTEGER
  ) {
    throw fault("TSR051", internalFault("The session has used up its action numbers."), span);
  }
  assertCounterCanAdvance(snapshot.nextTimerId, "nextTimerId");
  const owed = (): number => owedCompletionEvents(snapshot, hooks.parkedActions(snapshot));
  // The request, its eventual settlement, and the other active actions' completions must stay representable.
  assertEventSequenceCapacity(snapshot, 1 + ACTION_COMPLETION_EVENTS.timer + owed(), span);
  const timerId = snapshot.nextTimerId;
  const creator = creation.creator();
  const sequence = takeSequenceOwing(snapshot, owed());
  const timer = {
    timerId,
    state: "running",
    display: operands.display,
    label: operands.label,
    repeat,
    persist: operands.persist,
    handlerFunctionId: operands.handlerFunctionId,
    ...creator,
    range:
      range === null || unit === null
        ? null
        : { start: range.start, end: range.end, inclusive: range.inclusive, unit },
    repeatDurationMs: repeat && range === null ? roundDurationMs : null,
    roundDurationMs,
    deadlineMs,
    remainingMs: null,
    elapsedMs: 0,
    runningSinceMs: snapshot.currentSessionTimeMs,
    anchoredRounds: repeat && range === null ? 0 : null,
    overrunReported: false,
  };
  // EVIDENCE: invariant: a timer's record is its core with its creator's fields, which `creator` gives.
  const action = {
    kind: "timer",
    actionId: snapshot.nextActionId,
    owningInstruction,
    createdAtMs: snapshot.currentSessionTimeMs,
    requestEventSequence: sequence,
    timer,
  } as TimerActionIn<S>;
  snapshot.nextActionId += 1;
  snapshot.nextTimerId += 1;
  snapshot.backgroundActions.push(action);
  creation.created(action);
  events.push(
    Object.freeze({
      kind: "actionRequested",
      sequence,
      action: { ...action, timer: creation.copy(action.timer) },
      span: copySpan(span),
    } satisfies TimerRequestedEvent<TimerActionIn<S>>),
  );
  if (roundDurationMs === 0) {
    expireTimerAction(
      snapshot,
      action,
      snapshot.currentSessionTimeMs,
      copySpan(span),
      events,
      hooks,
      // A zero one-shot round: it ends at once and repeats nothing, so it draws nothing.
      RoundRecorder.of(
        "timer.zeroRound",
        () => trace,
        () => control,
      ),
    );
  }
  return action;
}

export function timerDisplay(value: SerializableRuntimeValue, span: SourceSpan): DelayDisplay {
  if (isTimerDisplay(value)) return value;
  throw fault("TSR050", timerDisplayMessage(shownChoice(value)), span);
}
