// The published-view entry, for reading a session view the engine host published, in the Playroom's main realm too:
// the engine's own pure rules by which a host predicts a form edit and its summary, and finds the timed work, interaction
// deadlines, host waits and media events it schedules observations for, and whether a failure is the engine's own. Each
// reads only what it is given. Its admission to the main realm stands in `player/engine-bridge/inventory.ts`.
export { applyFormUpdate } from "./runtime/actions/form/editing.js";
export { formSummaryOf, type FormSummaryLine } from "./runtime/actions/form/submission.js";
export { actionAwaitsHost } from "./runtime/actions/interrupts.js";
export { interactionDeadlineMs } from "./runtime/actions/model.js";
export {
  mediaTerminalProgressMs,
  nextMediaEvent,
  repeatsSilently,
  type MediaCore,
} from "./runtime/background/media.js";
export { isOwnFault } from "./runtime/errors.js";
export { runtimeTimedWork } from "./runtime/operations/timed-work.js";
