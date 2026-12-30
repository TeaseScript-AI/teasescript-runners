import type { ButtonFace, PlanSourceLocation } from "../../plan/model.js";
import type { SourceSpan } from "../../source.js";
import type {
  PermanentButtonActionOf,
  RuntimePermanentButtonSettlementSnapshot,
} from "../actions/model.js";
import type { ActionCompletedEvent } from "../events.js";
import {
  type ActionKind,
  type ParkedActions,
  assertEventSequenceCapacity,
  type OwingState,
  settlementSequence,
} from "../operations/support.js";
import type { RuntimeSnapshot } from "../snapshot/state.js";
import { type RuntimeCaptureSnapshot } from "../scopes/captures.js";
import { copySpan } from "../../plan/source-location.js";

/**
 * Permanent buttons (V30 §28). A shown button is a background action until it is removed; a click queues its block in
 * the shared interrupt queue, where it runs like a timer expiry block. While its click is admitted, or its block is
 * queued or running, the button is inactive.
 */
export interface RuntimePermanentButtonSnapshot extends ButtonFace {
  readonly buttonId: number;
  readonly persist: boolean;
  readonly handlerFunctionId: number;
  /** The root of the activation that showed the button: a transfer that leaves it removes a non-persistent button. */
  readonly rootScopeId: number;
  /** The variables its block shares with the code that showed it. */
  readonly captures: readonly RuntimeCaptureSnapshot[];
}

/** A button without who showed it, which a session of generated code keeps beside its state. */
export type PermanentButtonCore = Omit<RuntimePermanentButtonSnapshot, "rootScopeId" | "captures">;

/** A shown button of any session, whatever record of who showed it its button holds. */
export type PermanentButtonAction = PermanentButtonActionOf<PermanentButtonCore>;

/** A click whose block has not started. It shares the interrupt queue with timer expiry and media cue blocks. */
export interface RuntimePermanentButtonInvocationSnapshot {
  readonly buttonId: number;
  readonly handlerFunctionId: number;
  /** The activation root of its button's block. */
  readonly rootScopeId: number;
  /** Its button's shared variables. */
  readonly captures: readonly RuntimeCaptureSnapshot[];
  /** The scene time of the click. */
  readonly dueAtMs: number;
  /** Always 1: a button cannot be clicked again before its block has run. */
  count: number;
}

/**
 * A click taken behind a storage write that held catch-up, waiting for catch-up to queue its block at `observedAtMs`,
 * after the work due by then (`processDueWorkThrough`); until then the button is inactive and its click survives a save.
 */
export interface RuntimeAdmittedPressSnapshot {
  readonly buttonId: number;
  readonly observedAtMs: number;
}

/** A session of generated code's queue entry of a click on `button`, due at `dueAtMs`; who showed it is kept beside. */
export function coreClick(
  button: PermanentButtonCore,
  dueAtMs: number,
): Omit<RuntimePermanentButtonInvocationSnapshot, "rootScopeId" | "captures"> {
  return {
    buttonId: button.buttonId,
    handlerFunctionId: button.handlerFunctionId,
    dueAtMs,
    count: 1,
  };
}

/**
 * The session fields the button projection reads, without frames, so that a session whose delays carry another owner
 * projects its buttons by the same rule.
 */
export interface PermanentButtonState {
  readonly pendingTimerHandlers: readonly QueuedSource[];
  readonly admittedPresses: readonly RuntimeAdmittedPressSnapshot[];
  readonly backgroundActions: readonly (NonNullable<ActionKind> | PermanentButtonAction)[];
}

/** A queued block of any session by its source, whatever else it names. */
export type QueuedSource =
  { readonly timerId: number } | { readonly mediaId: number } | { readonly buttonId: number };

/** The button actions of a state of type `S`: a snapshot's name who showed them, generated code's do not. */
export type ButtonActionIn<S extends PermanentButtonState> = Extract<
  S["backgroundActions"][number],
  PermanentButtonAction
>;

/** The shown buttons in the order they were shown. */
function permanentButtonActions<S extends PermanentButtonState>(snapshot: S): ButtonActionIn<S>[] {
  return snapshot.backgroundActions.filter(
    // EVIDENCE: invariant: a background action of kind `permanentButton` is one of the state's button actions.
    (action): action is ButtonActionIn<S> => action.kind === "permanentButton",
  );
}

export function shownPermanentButton<S extends PermanentButtonState>(
  snapshot: S,
  buttonId: number,
): ButtonActionIn<S> | undefined {
  return permanentButtonActions(snapshot).find((action) => action.button.buttonId === buttonId);
}

/**
 * The buttons that are inactive: a click of each is admitted or queued, or it is among `running`, the buttons whose
 * blocks run.
 */
function busyButtons(snapshot: PermanentButtonState, running: readonly number[]): Set<number> {
  const busy = new Set<number>(running);
  for (const press of snapshot.admittedPresses) busy.add(press.buttonId);
  for (const invocation of snapshot.pendingTimerHandlers)
    if ("buttonId" in invocation) busy.add(invocation.buttonId);
  return busy;
}

/** Whether `buttonId` is among `busyButtons`, without building the set. */
export function buttonBusy(
  snapshot: PermanentButtonState,
  running: readonly number[],
  buttonId: number,
): boolean {
  return (
    running.includes(buttonId) ||
    snapshot.admittedPresses.some((press) => press.buttonId === buttonId) ||
    snapshot.pendingTimerHandlers.some(
      (invocation) => "buttonId" in invocation && invocation.buttonId === buttonId,
    )
  );
}

/** The session fields removing a button changes: its background work, its queue and its event numbers. */
export interface ButtonRemovalState
  extends
    PermanentButtonState,
    OwingState,
    Pick<RuntimeSnapshot, "nextEventSequence" | "currentSessionTimeMs"> {
  readonly pendingTimerHandlers: QueuedSource[];
  readonly admittedPresses: RuntimeAdmittedPressSnapshot[];
  readonly backgroundActions: (NonNullable<ActionKind> | PermanentButtonAction)[];
}

/** A button's removal `actionCompleted`, which every session's event list takes. */
export interface ButtonRemovedEvent {
  readonly kind: "actionCompleted";
  readonly sequence: number;
  readonly settlement: RuntimePermanentButtonSettlementSnapshot;
  readonly span: SourceSpan;
}

/** What removing a button reads and drops of a session beyond its state: a snapshot's or generated code's. */
export interface ButtonHooks<S> {
  /** The actions the running blocks of `state` interrupted, whose completion events stay reserved. */
  parkedActions(state: S): ParkedActions;
  /** After a button went: the session drops what nothing needs any more. */
  released(state: S): void;
}

/**
 * Removes the buttons that match, with their queued and admitted clicks, publishing a `removed` settlement for each. A
 * block that already runs finishes, and its button does not return. Any session's state, `hooks` its own.
 */
export function removePermanentButtons<S extends ButtonRemovalState>(
  snapshot: S,
  removes: (action: ButtonActionIn<S>) => boolean,
  span: SourceSpan | PlanSourceLocation,
  events: { push(event: ButtonRemovedEvent): void },
  hooks: ButtonHooks<S>,
): void {
  const removed = permanentButtonActions(snapshot).filter(removes);
  if (removed.length === 0) return;
  assertEventSequenceCapacity(snapshot, removed.length, span);
  const ids = new Set(removed.map((action) => action.button.buttonId));
  for (let index = snapshot.pendingTimerHandlers.length - 1; index >= 0; index -= 1) {
    const invocation = snapshot.pendingTimerHandlers[index]!;
    if ("buttonId" in invocation && ids.has(invocation.buttonId)) {
      snapshot.pendingTimerHandlers.splice(index, 1);
    }
  }
  for (let index = snapshot.admittedPresses.length - 1; index >= 0; index -= 1) {
    if (ids.has(snapshot.admittedPresses[index]!.buttonId))
      snapshot.admittedPresses.splice(index, 1);
  }
  for (const action of removed) {
    const completionEventSequence = settlementSequence(
      snapshot,
      action,
      hooks.parkedActions(snapshot),
    );
    snapshot.backgroundActions.splice(snapshot.backgroundActions.indexOf(action), 1);
    const settlement: RuntimePermanentButtonSettlementSnapshot = Object.freeze({
      actionId: action.actionId,
      actionKind: "permanentButton",
      settlementKind: "removed",
      buttonId: action.button.buttonId,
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
      } satisfies ActionCompletedEvent<object> & ButtonRemovedEvent),
    );
  }
  hooks.released(snapshot);
}

/** A shown permanent button as a Playroom presents it: in creation order, inactive while `busy`. */
export interface PermanentButtonProjection extends ButtonFace {
  readonly buttonId: number;
  /** Its block is queued or running; a click is not accepted until it has finished. */
  readonly busy: boolean;
}

/** The shown buttons of `snapshot`, where `running` are the buttons whose blocks run now. */
export function projectPermanentButtons(
  snapshot: PermanentButtonState,
  running: readonly number[],
): readonly PermanentButtonProjection[] {
  const busy = busyButtons(snapshot, running);
  return Object.freeze(
    permanentButtonActions(snapshot).map(({ button }) =>
      Object.freeze({
        buttonId: button.buttonId,
        text: button.text,
        ...(button.background === undefined ? {} : { background: button.background }),
        busy: busy.has(button.buttonId),
      }),
    ),
  );
}
