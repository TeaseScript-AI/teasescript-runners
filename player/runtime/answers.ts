import type { OpResult, SessionOp } from "../engine-bridge/op-catalogue.js";
import type { RequestOrigin } from "./player-bridge.js";

/*
 * Which session requests are the player's answers, and which replies admit them (#5955, 89765): an admitted answer
 * renews the session's save, and one a loss may have lost tells the bell. Each sender names its request's origin; only
 * the player's own act can answer, and only a reply its op's row admits counts.
 */

/** The kinds of `O`'s replies. */
type ReplyKind<O extends SessionOp> = Extract<
  NonNullable<OpResult<O>>,
  { readonly kind: string }
>["kind"];

/** An action's completion: only `completed` takes the answer; a refusal or an earlier settlement does not. */
const ACTION = {
  completed: true,
  alreadySettled: false,
  randomDrawPending: false,
  staleAction: false,
  unknownAction: false,
  suspendedAction: false,
  wrongActionKind: false,
  invalidPayload: false,
  executionPending: false,
} as const;
/** A form's or the composer's completion, whose draft or field update answers nothing. */
const EDITED = { ...ACTION, updated: false, unchanged: false } as const;

/**
 * Each session op: `null` where it never answers, whoever sends it; else whether each of its reply kinds admits the
 * player's answer. An op or a reply kind without a row fails the build; a reply of no kind (`null`) admits nothing.
 */
const ANSWERS = {
  beginCatchUp: null,
  stepCatchUp: null,
  adoptCatchUp: null,
  dropCatchUp: null,
  observeTime: null,
  observeInput: null,
  stepTime: null,
  skipPacing: null,
  continue: null,
  viewCalls: null,
  beginRecording: null,
  reportMediaLoad: null,
  answerCapture: null,
  answerFileStore: null,
  // The player's submission or cancellation of a lock's dialog; the lock's work steps are its service's.
  answerLock: ACTION,
  restartTrace: null,
  setDebugMode: null,
  resolveDraw: null,
  debugStep: null,
  debugStepToEvent: null,
  debugRun: null,
  submitComposer: EDITED,
  selectChoice: ACTION,
  activateButton: ACTION,
  stepFormField: null,
  dismissFormField: null,
  clearFormField: null,
  draftForm: null,
  submitForm: EDITED,
  cancelForm: EDITED,
  skipImage: ACTION,
  answerImage: ACTION,
  openUrl: ACTION,
  closePopup: ACTION,
  closeExport: ACTION,
  importText: ACTION,
  cancelImport: ACTION,
  draftImport: null,
  pressPermanentButton: {
    pressed: true,
    busy: false,
    removedButton: false,
    unknownButton: false,
    randomDrawPending: false,
    invalidPayload: false,
    executionPending: false,
  },
  completeStorageWrite: null,
  applyStorageEdit: null,
} as const satisfies {
  readonly [O in SessionOp]: { readonly [K in ReplyKind<O>]: boolean } | null;
};

/** The session ops that can be the player's answer: those with a row. */
export type AnswerOp = {
  [O in SessionOp]: (typeof ANSWERS)[O] extends null ? never : O;
}[SessionOp];

/**
 * Whether `op` from `origin` is the player's answer, which counts from its send until its reply or a refusal settles
 * it. An op without a row is none.
 */
export function playerAnswer(op: SessionOp, origin: RequestOrigin): boolean {
  return origin === "player" && Object.hasOwn(ANSWERS, op) && ANSWERS[op] !== null;
}

/** Whether `result`, a reply to the player's answer `op`, admits it: a kind its row admits. */
export function admitsAnswer(op: SessionOp, result: unknown): boolean {
  const row: Readonly<Record<string, boolean>> | null = ANSWERS[op];
  const kind =
    typeof result === "object" && result !== null && "kind" in result ? result.kind : null;
  return row !== null && typeof kind === "string" && Object.hasOwn(row, kind) && row[kind] === true;
}
