// The session-data formats the Playroom reads outside the runtime: the checkpoint's revision, the snapshot's and save's
// formats and revisions, the engine interface level, and the check of a well-formed revision; the transfer's and
// plan's come from their own modules. Its admission to the Playroom's main realm stands in
// `player/engine-bridge/inventory.ts`.
export { RUNTIME_ABI } from "./runtime/entries/abi.js";
export { CHECKPOINT_VERSION } from "./runtime/snapshot/checkpoint-json.js";
export {
  positiveSafeInteger,
  RUNTIME_SNAPSHOT_FORMAT,
  RUNTIME_SNAPSHOT_VERSION,
  SAVE_FORMAT,
  SAVE_VERSION,
} from "./runtime/snapshot/snapshot-format.js";
