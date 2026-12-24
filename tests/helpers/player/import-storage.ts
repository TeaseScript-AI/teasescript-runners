import {
  memoryKeptSessionStore,
  type SavedDataStore,
  type SessionImports,
} from "../../../player/persistence/kept-sessions.js";
import type { RuntimeScriptStorageEntrySnapshot } from "../../../src/index.js";
import type { HeldValues } from "./kept-beside.js";

/** One browser's saved values of `scope` and kept sessions, both in `kept`, as `main.ts` gives them to a Playroom. */
export function importStorage(scope: string, kept: SavedDataStore = memoryKeptSessionStore()) {
  const provider = kept.values(scope);
  return { kept, provider, sessionImports: kept, values: () => provider.load() };
}

/** Makes `entries` the saved values of `scope`, as a saved-data import does, which keeps no session. */
export const setValues = (
  store: SessionImports,
  scope: string,
  entries: readonly RuntimeScriptStorageEntrySnapshot[],
): Promise<void> => store.replaceScope(scope, entries, null, () => {});

/** The imports of a page whose kept sessions a test leaves alone: each replaces the values of `provider`. */
export const importsThrough = (provider: HeldValues): SessionImports => ({
  async replaceScope(_scope, entries, _session, admit) {
    admit();
    await provider.replace(entries);
  },
});

/**
 * `kept`, for a test that holds its saved values elsewhere: each import hands them to `replace` inside its transaction,
 * which throws to refuse them.
 */
export function importsInto(
  kept: SavedDataStore,
  replace: (entries: readonly RuntimeScriptStorageEntrySnapshot[]) => void,
): SavedDataStore {
  return {
    ...kept,
    replaceScope: (scope, entries, session, admit) =>
      kept.replaceScope(scope, entries, session, () => {
        admit();
        replace(entries);
      }),
  };
}
