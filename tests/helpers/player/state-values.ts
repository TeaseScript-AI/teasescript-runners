import {
  playerRuntimeKeptStateJson,
  type PlayerRuntimeSession,
} from "../../../player/runtime/runtime-adapter.js";
import type { PlayerSession } from "../../../player/runtime/runtime-view.js";
import type { RuntimeBindingSnapshot, RuntimeSnapshot } from "../../../src/index.js";
import { SAVE_FORMAT } from "../../../src/runtime/snapshot/snapshot-format.js";
import { hatch } from "../bridge/in-process.js";
import { onHost } from "./host-sessions.js";

/** The fields of a generated build's save that these tests read, as today's snapshot has them (`chain/save.ts`). */
type SavedState = Pick<
  RuntimeSnapshot,
  | "status"
  | "failure"
  | "stageImage"
  | "scriptStorage"
  | "scriptStoragePersistent"
  | "temporalCaptures"
  | "foregroundAction"
  | "storedFiles"
> & {
  readonly chain: readonly { readonly activation: number }[];
  readonly activations: readonly { readonly bindings: RuntimeBindingSnapshot[] }[];
};

/**
 * A session's state from its JSON, as a host keeps it (`playerRuntimeKeptStateJson`: its generated build's save) or
 * checkpoints it (`checkpointStateText`: that save's state); and the root's values, which a save names in its root
 * frame's activation.
 */
export function keptStateOf(json: string) {
  // EVIDENCE: validation: the host wrote it, a save or its state, and validates it when it restores it.
  const kept = JSON.parse(json) as
    { readonly format: typeof SAVE_FORMAT; readonly state: SavedState } | SavedState;
  const state = "state" in kept ? kept.state : kept;
  const bindings = state.activations[state.chain[0]!.activation]!.bindings;
  return { state, values: Object.fromEntries(bindings.map(({ name, value }) => [name, value])) };
}

/** `keptStateOf` the session an in-process host holds. */
export function stateValues(session: PlayerSession) {
  return keptStateOf(hatch(session, playerRuntimeKeptStateJson));
}

const keptStateJson = onHost(playerRuntimeKeptStateJson);

/** `keptStateOf` the session a composable's host holds (`onHost`; load its facade first). */
export function keptState(session: PlayerSession | PlayerRuntimeSession) {
  return keptStateOf(keptStateJson(session));
}

/** The script's stored values that `session`'s save holds, also once the session ended. */
export function savedScriptStorage(session: PlayerRuntimeSession): SavedState["scriptStorage"] {
  // EVIDENCE: validation: the session of generated code wrote it, its save, whose state holds the stored values.
  return (JSON.parse(playerRuntimeKeptStateJson(session)) as { readonly state: SavedState }).state
    .scriptStorage;
}
