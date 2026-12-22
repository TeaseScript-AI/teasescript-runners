// The canonical JSON entry, for every host that writes validated runtime data as text (the Playroom's kept sessions,
// saved values, exports and transfers, the engine host's, and the development server's publications): the one writer,
// its error and the text limit it writes within. It loads no checkpoint restoration (`checkpoint.ts`). Its admission to
// the Playroom's main realm stands in `player/engine-bridge/inventory.ts`.
export {
  CheckpointError,
  serializeValidatedRuntimeJson,
  stateTooLarge,
} from "./runtime/snapshot/checkpoint-json.js";
export { MAX_TEXT_LENGTH, textLengthLimit } from "./runtime/values/text-length.js";
