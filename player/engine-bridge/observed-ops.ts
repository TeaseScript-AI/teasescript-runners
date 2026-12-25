import type { OpArgs, SessionOp } from "./op-catalogue.js";

/*
 * The session ops that carry the page's time observation in their own arguments (`observe`), which the host observes
 * first in the same op (`admitsObservation`, `observedForOperation`), one message where an `observeInput` came first
 * (#6970). The table is the set whose declared arguments admit `observe`, no more and no less: an op that admits it
 * without its row, or a row whose op does not, fails to compile. Presses and asked draws keep an `observeInput` first.
 */

/** A session op whose arguments admit the observation. */
export type CarryingOp = {
  [O in SessionOp]: "observe" extends keyof OpArgs<O> ? O : never;
}[SessionOp];

const CARRIES_OBSERVATION = Object.freeze({
  submitComposer: true,
  selectChoice: true,
  activateButton: true,
  stepFormField: true,
  dismissFormField: true,
  clearFormField: true,
  draftForm: true,
  submitForm: true,
  cancelForm: true,
  skipImage: true,
  answerImage: true,
  openUrl: true,
  closePopup: true,
  closeExport: true,
  importText: true,
  cancelImport: true,
  draftImport: true,
  skipPacing: true,
} as const satisfies Record<CarryingOp, true>);

/** Whether `op` carries the observation in its own arguments. */
export const carriesObservation = (op: SessionOp): op is CarryingOp =>
  Object.hasOwn(CARRIES_OBSERVATION, op);
