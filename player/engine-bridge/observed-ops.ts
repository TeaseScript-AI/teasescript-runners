import type { OpArgs, SessionOp } from "./op-catalogue.js";

/*
 * The session ops that carry the page's time observation in their own arguments (`observe`), which the host makes first
 * (`observedForOperation`): one message, not two (#6970). An op that admits `observe` without its row, or a row whose
 * op does not, fails to compile. A permanent button's press, an asked draw and an answer after a sleep send an
 * `observeInput` first instead.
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
