import type { RequestOp } from "../engine-bridge/op-catalogue.js";

/*
 * The op census of Debug's replay (#3040 design round 10), total over `op-catalogue.ts`; `halt` replays as a stop.
 * Every class is dispatched and its whole reply compared (`replay-host.ts`); `catchUp` steps by its receipt's quota.
 * `unmodelled` rests on what a save does not hold (a plan, a transfer, a run or a ticket): only a recorded refusal at
 * the bridge's admission replays, as it proves no effect.
 */

/** The census class of a recorded request's op. */
export type ReplayClass =
  "command" | "catchUp" | "read" | "control" | "freshTrace" | "stop" | "refusal" | "unmodelled";

export const REPLAY_CENSUS = {
  // The Worker's own.
  prepare: "unmodelled",
  planMetadata: "read",
  teardown: "unmodelled",
  release: "stop",
  // A session's lifecycle and clock.
  start: "unmodelled",
  continue: "command",
  viewCalls: "read",
  // A run's binding, which needs the run state a save does not hold.
  beginRecording: "unmodelled",
  observeTime: "command",
  observeInput: "command",
  stepTime: "command",
  skipPacing: "command",
  beginCatchUp: "catchUp",
  stepCatchUp: "catchUp",
  adoptCatchUp: "catchUp",
  dropCatchUp: "catchUp",
  // Input, resources and media.
  submitComposer: "command",
  selectChoice: "command",
  activateButton: "command",
  cancelForm: "command",
  skipImage: "command",
  openUrl: "command",
  closePopup: "command",
  closeExport: "command",
  cancelImport: "command",
  stepFormField: "command",
  dismissFormField: "command",
  clearFormField: "command",
  draftForm: "command",
  submitForm: "command",
  answerImage: "command",
  importText: "command",
  draftImport: "command",
  pressPermanentButton: "command",
  completeStorageWrite: "command",
  applyStorageEdit: "command",
  answerCapture: "command",
  answerFileStore: "command",
  answerLock: "command",
  reportMediaLoad: "command",
  // Persistence, transfers, diagnostics and source views.
  planText: "read",
  captureKeep: "read",
  captureCheckpoint: "read",
  restoreKept: "unmodelled",
  readTransfer: "unmodelled",
  reviewTransfer: "unmodelled",
  transferCommit: "unmodelled",
  releaseTransfer: "unmodelled",
  retireRun: "unmodelled",
  commitIncident: "unmodelled",
  captureRecording: "unmodelled",
  readRecording: "unmodelled",
  releaseRecording: "unmodelled",
  drawCode: "read",
  codeLines: "read",
  // Debug's form, trace and random control.
  loadDebugForm: "control",
  debugStep: "command",
  debugStepToEvent: "command",
  debugRun: "command",
  debugTracing: "control",
  restartTrace: "control",
  setDebugMode: "command",
  debugView: "freshTrace",
  randomControl: "control",
  adoptRandom: "control",
  releaseRandom: "control",
  resolveDraw: "control",
  randomTried: "control",
  // Ops a generated session refuses after admission.
  captureStorage: "refusal",
  historyRenew: "refusal",
  historyClose: "refusal",
  historyTimeline: "refusal",
  rewindReturn: "refusal",
  rewindBack: "refusal",
  rewindForward: "refusal",
  rewindCommit: "refusal",
  rewindDrop: "refusal",
  rewindAdopt: "refusal",
  captureExport: "refusal",
  exportPrepare: "refusal",
} as const satisfies { readonly [O in RequestOp]: ReplayClass };
