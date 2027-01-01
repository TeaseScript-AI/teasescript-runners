import type { SourceSpan } from "../../source.js";
import { ownFault } from "../errors.js";
import {
  type ParkedActions,
  assertCounterCanAdvance,
  assertEventSequenceCapacity,
  owedCompletionEvents,
  takeSequenceOwing,
} from "../operations/support.js";
import { type RuntimeSnapshot } from "../snapshot/state.js";
import { ACTION_COMPLETION_EVENTS } from "../actions/model.js";
import {
  type ButtonActionIn,
  type ButtonRemovalState,
  type PermanentButtonAction,
  type PermanentButtonCore,
} from "../background/permanent-buttons.js";

import { copySpan } from "../../plan/source-location.js";
import type { ButtonFace } from "../../plan/model.js";

/** A button's `actionRequested`, which every session's event list takes. */
export interface ButtonRequestedEvent<A extends PermanentButtonAction> {
  readonly kind: "actionRequested";
  readonly sequence: number;
  readonly action: A;
  readonly span: SourceSpan;
}

/**
 * Who shows a button, by the session: `creator` gives the fields its record holds beside the core (a snapshot's
 * `rootScopeId` and `captures`, none for a session of generated code, which keeps them beside its state), and `created`
 * takes the new action before its event is published.
 */
export interface ButtonCreation<A extends PermanentButtonAction> {
  creator(): Omit<A["button"], keyof PermanentButtonCore>;
  created(action: A): void;
}

/**
 * The request of a shown button from its made `face`, for any session: the action numbers (`TSR051` at `span`), the
 * button numbers (`TSR101`) and the room for its request, its removal and the other active actions' completions
 * (`TSR051` at `span`); then who shows it, the background work and its `actionRequested` event. `parked` is the
 * actions the running blocks interrupted, whose completion events stay reserved. It returns the action.
 */
export function buttonRequest<
  S extends ButtonRemovalState & Pick<RuntimeSnapshot, "nextActionId" | "nextPermanentButtonId">,
>(
  snapshot: S,
  creation: ButtonCreation<ButtonActionIn<S>>,
  operands: Pick<PermanentButtonCore, "persist" | "handlerFunctionId"> & {
    readonly face: ButtonFace;
  },
  owningInstruction: number,
  span: SourceSpan,
  events: { push(event: ButtonRequestedEvent<ButtonActionIn<S>>): void },
  parked: ParkedActions,
): ButtonActionIn<S> {
  if (
    !Number.isSafeInteger(snapshot.nextActionId) ||
    snapshot.nextActionId >= Number.MAX_SAFE_INTEGER
  ) {
    throw ownFault("TSR051", "The session has used up its action numbers.", span);
  }
  assertCounterCanAdvance(snapshot.nextPermanentButtonId, "nextPermanentButtonId");
  const owed = (): number => owedCompletionEvents(snapshot, parked);
  // The request, its eventual removal, and the other active actions' completions must stay representable.
  assertEventSequenceCapacity(
    snapshot,
    1 + ACTION_COMPLETION_EVENTS.permanentButton + owed(),
    span,
  );
  const creator = creation.creator();
  const sequence = takeSequenceOwing(snapshot, owed());
  const buttonId = snapshot.nextPermanentButtonId;
  // EVIDENCE: invariant: a button's record is its core with its creator's fields, which `creator` gives.
  const action = {
    kind: "permanentButton",
    actionId: snapshot.nextActionId,
    owningInstruction,
    createdAtMs: snapshot.currentSessionTimeMs,
    requestEventSequence: sequence,
    button: {
      buttonId,
      ...operands.face,
      persist: operands.persist,
      handlerFunctionId: operands.handlerFunctionId,
      ...creator,
    },
  } as ButtonActionIn<S>;
  snapshot.nextActionId += 1;
  snapshot.nextPermanentButtonId += 1;
  snapshot.backgroundActions.push(action);
  creation.created(action);
  events.push(
    Object.freeze({
      kind: "actionRequested",
      sequence,
      action: { ...action, button: { ...action.button } },
      span: copySpan(span),
    } satisfies ButtonRequestedEvent<ButtonActionIn<S>>),
  );
  return action;
}
