import type { ResumePlace } from "../../plan/instruction-places.js";
import type { DelayDisplay, DurationUnitPlan } from "../../plan/model.js";
import { awaitResumePlace } from "../../plan/resume-rows.js";
import { copySpan } from "../../plan/source-location.js";
import type { DelayActionCore } from "../actions/model.js";
import { randomIntegerInRange, type RangeDraw } from "../expression-rules/draws.js";
import type { ActionRequestedEvent } from "../events.js";
import { delayRequest, timerDisplay } from "../statement-rules/timers.js";
import { toCanonical } from "../native/values/codec.js";
import type { NativeValue } from "../native/values/native-value.js";
import type { EntryState, RequestOwnerOf } from "../operations/catch-up-state.js";
import { currentTemporalContext } from "../snapshot/state.js";
import { fieldText } from "../values/value-text.js";
import type { PlaceId, SessionState } from "./library.js";
import { atPlace, sessionDraws } from "./support.js";

/**
 * The entries that wait for time: `wait` and the blocking `timer`, through the rules of `../statement-rules/timers.ts`,
 * and the checks of a timer's operands. A `timer`'s caller evaluates its remaining
 * duration expression first, then evaluates and checks a dynamic display with `timerDisplay`, then evaluates and shows
 * a present label with `timerLabel`.
 */
export interface WaitEntries {
  /**
   * long-comment -- A delay request's checks, draw and effects, in their order, are this entry's; `timer` shares them.
   * `wait <duration>`, a delay with hidden presentation and no label, by `delayRequest`, after the operands' checks:
   * 1. `duration`, a canonical copy, a duration or a number or range with `K.unit`, converted and checked (`TSR027`,
   *    `TSR050`; a range's `TSR045`, `TSR041` before its draw, one natural draw per request from the session's
   *    generator); then the deadline (`TSR050`). Zero requests nothing.
   * 2. Else an action number left and room for the request and its completion (`TSR051` at `P`'s instruction's span),
   *    then the request's and the action's numbers (`delayRequest`, with `state.execution.parkedActions`).
   * 3. The delay, its owner `state.execution.requestOwner` for the await at `K.resume`, frozen in a snapshot's key
   *    order as the foreground action; the status `"waiting"`; an `actionRequested` event with a copy of it, at `P`'s
   *    instruction's span.
   * A failure creates no partial delay request; effects of operands already evaluated and natural draws already made
   * stay, and a failed session keeps its fault state.
   */
  wait(constant: WaitConstant, place: PlaceId, duration: NativeValue): void;
  /**
   * A blocking `timer`, as `wait` but with the timer's diagnostics and its `display` and `label` as given: a valid
   * display, and a label's shown text or `null` for none.
   */
  timer(
    constant: WaitConstant,
    place: PlaceId,
    duration: NativeValue,
    display: DelayDisplay,
    label: string | null,
  ): void;
  /** A timer's evaluated display, a canonical copy checked by `timerDisplay`: `TSR050` at `P`'s span, the operand's. */
  timerDisplay(constant: null, place: PlaceId, value: NativeValue): DelayDisplay;
  /** A timer's evaluated label as a text field shows it (V30 §16, `fieldText`): its faults at `P`'s span, the operand's. */
  timerLabel(constant: null, place: PlaceId, value: NativeValue): string;
}

/**
 * A `wait`'s or a `timer`'s constant: the unit the plan keeps apart from the duration, or `null` when it keeps none;
 * `duration`, the place of the duration's span, where its faults are; `resume`, its instruction's await `2i + 1`.
 */
export interface WaitConstant {
  readonly unit: DurationUnitPlan | null;
  readonly duration: PlaceId;
  readonly resume: ResumePlace;
}

/** A delay's action, frozen, in a snapshot's key order: its kind and number, its owner's fields, then the rest. */
function delayAction<Owner extends object>(
  request: DelayActionCore,
  owner: Owner,
): DelayActionCore & Owner {
  return Object.freeze({
    kind: request.kind,
    actionId: request.actionId,
    ...owner,
    createdAtMs: request.createdAtMs,
    deadlineMs: request.deadlineMs,
    expectedCompletion: request.expectedCompletion,
    display: request.display,
    label: request.label,
    requestEventSequence: request.requestEventSequence,
  });
}

/** A shallow copy of a record, which an event holds so that it is not the state's own. */
function copied<T extends object>(record: T): T {
  return { ...record };
}

/** The wait entries for the session `state` is. */
export function waitEntries<S extends EntryState<S>>(state: SessionState<S>): WaitEntries {
  /** A `wait`'s or a `timer`'s request, made once its display and label are checked. */
  const request = (
    constant: WaitConstant,
    place: PlaceId,
    duration: NativeValue,
    command: "wait" | "timer",
    display: DelayDisplay,
    label: string | null,
  ): void =>
    atPlace(state, place, () => {
      state.ownAwait(place, constant.resume);
      const snapshot = state.snapshot;
      const span = copySpan(state.instructionSpan(place));
      // A range's draw, as the library's random functions draw (`calls.ts`).
      const draws = sessionDraws(state, place);
      const random: RangeDraw = {
        randomIntegerInRange: (range, at, subject, operation) =>
          randomIntegerInRange(draws, range, at, subject, operation),
      };
      const core = delayRequest(
        snapshot,
        state.execution,
        random,
        toCanonical(duration),
        constant.unit,
        command,
        display,
        label,
        copySpan(state.span(constant.duration)),
        span,
      );
      if (core === null) return;
      const owner = state.execution.requestOwner(snapshot, awaitResumePlace(constant.resume));
      const action = delayAction(core, owner);
      snapshot.foregroundAction = action;
      snapshot.status = "waiting";
      const requested: ActionRequestedEvent<RequestOwnerOf<S>> = Object.freeze({
        kind: "actionRequested",
        sequence: core.requestEventSequence,
        action: copied(action),
        span,
      });
      state.events.push(requested);
    });
  return {
    wait: (constant, place, duration) => request(constant, place, duration, "wait", "hidden", null),
    timer: (constant, place, duration, display, label) =>
      request(constant, place, duration, "timer", display, label),
    timerDisplay: (_constant, place, value) =>
      atPlace(state, place, () => timerDisplay(toCanonical(value), copySpan(state.span(place)))),
    timerLabel: (_constant, place, value) =>
      atPlace(state, place, () =>
        fieldText(
          toCanonical(value),
          copySpan(state.span(place)),
          currentTemporalContext(state.snapshot),
        ),
      ),
  };
}
