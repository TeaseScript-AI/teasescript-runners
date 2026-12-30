import type { RandomDrawPendingOutcome } from "../random/random-control.js";
import { type InstructionPlan, mainSourceSpan } from "../../plan/model.js";
import { positiveSafeInteger } from "../../plan/validation-support.js";
import type { PermanentButtonPressedEvent } from "../events.js";
import {
  type ButtonActionIn,
  buttonBusy,
  type ButtonRemovalState,
  shownPermanentButton,
} from "../background/permanent-buttons.js";
import type { RuntimeSnapshot } from "../snapshot/state.js";
import { type ParkedActions, owedCompletionEvents, takeSequenceOwing } from "./support.js";
import { copySpan } from "../../plan/source-location.js";

export type PermanentButtonPressOutcome =
  | RandomDrawPendingOutcome
  /**
   * The click's block is queued at the scene time, or the click is admitted and its block queued after catch-up settles
   * the work due through the observed time; the block starts when dispatch allows.
   */
  | { readonly kind: "pressed"; readonly buttonId: number }
  /** The button's click is admitted or queued or its block runs, so the button is inactive. */
  | { readonly kind: "busy"; readonly buttonId: number }
  /** The button was shown but has been removed since. */
  | { readonly kind: "removedButton"; readonly buttonId: number }
  | { readonly kind: "unknownButton"; readonly buttonId: number }
  /**
   * The script is running, scene time has not caught up with the observed time while nothing holds it, or a due block
   * must run first. The host runs the engine and then retries if the button is still shown.
   */
  | { readonly kind: "executionPending"; readonly buttonId: number }
  | { readonly kind: "invalidPayload"; readonly message: string };

/** The state a press reads and changes, in any session. */
export interface PressState
  extends
    ButtonRemovalState,
    Pick<RuntimeSnapshot, "status" | "observedSessionTimeMs" | "nextPermanentButtonId"> {}

/**
 * How a session presses its buttons: the buttons whose blocks run now (`running`), whether a queued block may start
 * now (`mayStart`), whether a storage write holds catch-up (`held`), the actions the running blocks parked (`parked`),
 * and a click's queue entry (`entry`).
 */
export interface ButtonPress<S extends PressState> {
  readonly running: readonly number[];
  mayStart(): boolean;
  held(): boolean;
  readonly parked: ParkedActions;
  entry(action: ButtonActionIn<S>, dueAtMs: number): S["pendingTimerHandlers"][number];
}

/**
 * A press of `buttonId` on any session's state, after its random-draw check: a payload that is no button's ID or
 * a failed session `invalidPayload`; a button not shown `removedButton` below the next ID, else `unknownButton`; a busy
 * one `busy`; a session not waiting or with a block that may start `executionPending`. Behind a held catch-up, or after
 * admitted clicks, the click is admitted at the observed time; else behind it is `executionPending`, otherwise queued.
 */
export function pressButton<S extends PressState>(
  plan: InstructionPlan,
  current: S,
  buttonId: unknown,
  press: ButtonPress<S>,
): {
  readonly events: readonly PermanentButtonPressedEvent[];
  readonly outcome: Exclude<PermanentButtonPressOutcome, RandomDrawPendingOutcome>;
} {
  if (!positiveSafeInteger(buttonId)) {
    return {
      events: [],
      outcome: {
        kind: "invalidPayload",
        message: "A permanent button press needs the button's ID, a positive safe integer.",
      },
    };
  }
  if (current.status === "failed") {
    return {
      events: [],
      outcome: {
        kind: "invalidPayload",
        message: "The session has failed and accepts no further input.",
      },
    };
  }
  const action = shownPermanentButton(current, buttonId);
  if (action === undefined) {
    return {
      events: [],
      outcome: {
        kind: buttonId < current.nextPermanentButtonId ? "removedButton" : "unknownButton",
        buttonId,
      },
    };
  }
  if (buttonBusy(current, press.running, buttonId)) {
    return { events: [], outcome: { kind: "busy", buttonId } };
  }
  if (current.status !== "waiting" || press.mayStart()) {
    return { events: [], outcome: { kind: "executionPending", buttonId } };
  }
  const behind = current.currentSessionTimeMs < current.observedSessionTimeMs;
  const admit = current.admittedPresses.length > 0 || (behind && press.held());
  if (behind && !admit) {
    return { events: [], outcome: { kind: "executionPending", buttonId } };
  }
  const sequence = takeSequenceOwing(current, owedCompletionEvents(current, press.parked));
  if (admit)
    current.admittedPresses.push({ buttonId, observedAtMs: current.observedSessionTimeMs });
  // Everything queued is due no later than now, so the click keeps the queue in due order at its end.
  else current.pendingTimerHandlers.push(press.entry(action, current.currentSessionTimeMs));
  const event: PermanentButtonPressedEvent = Object.freeze({
    kind: "permanentButtonPressed",
    sequence,
    buttonId,
    text: action.button.text,
    span: copySpan(plan.instructions[action.owningInstruction]?.span ?? mainSourceSpan(plan)),
  });
  return { events: [event], outcome: { kind: "pressed", buttonId } };
}
