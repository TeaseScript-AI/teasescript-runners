import { keptPhotoReferences, type SavedDataStore, type SessionImports } from "./kept-sessions.js";
import { browserMediaUrls } from "../media/browser-capture.js";
import { CapturedMediaStore, type CapturedMediaRepository } from "../media/captured-media.js";
import {
  browserCapturedMediaLocks,
  capturedMediaStorage,
  type CapturedMediaLocks,
  type CapturedMediaPersistence,
} from "../media/captured-media-persistence.js";
import type { ScriptStorageProvider } from "./script-storage.js";

const NAME_PREFIX = "player-storage-name:";

/**
 * The saved data of every script this browser has played, as the player's own: what export and import of all saved
 * data read and write, whichever script the Playroom shows. A script's data stays in its own scope.
 */
export interface SavedDataHost {
  /** The scopes this browser keeps saved data for, in name order; rejects when storage cannot be used. */
  scopes(): Promise<readonly string[]>;
  /** The script's title as a Playroom last showed it, or `null`. */
  name(scope: string): string | null;
  /** Remembers a script's title for listing its saved data; storage problems are ignored. */
  rememberName(scope: string, name: string): void;
  provider(scope: string): ScriptStorageProvider;
  /** Reads the scope's stored photos; close it after use. */
  media(scope: string): CapturedMediaStore;
  /**
   * Writes the scope as a Playroom of it does: photos durable before the values, under the scope's live lock. Close it
   * after use, which finishes its writes and releases the lock.
   */
  persistence(scope: string): {
    readonly storage: CapturedMediaPersistence;
    readonly media: CapturedMediaStore;
    /** The imports of the store that holds the scope's saved data and its session. */
    readonly sessionImports: SessionImports;
  };
}

/** The saved data in `store` and the captured-media repository, with the scripts' titles in the browser's `storage`. */
export function browserSavedData(
  storage: Storage | undefined,
  repository: CapturedMediaRepository | null,
  store: SavedDataStore,
  locks: CapturedMediaLocks = browserCapturedMediaLocks(),
): SavedDataHost {
  return {
    scopes: () => store.valueScopes(),
    name(scope) {
      try {
        return storage?.getItem(NAME_PREFIX + JSON.stringify(scope)) ?? null;
      } catch {
        return null;
      }
    },
    rememberName(scope, name) {
      try {
        storage?.setItem(NAME_PREFIX + JSON.stringify(scope), name);
      } catch {
        // Without the name, the scope lists by its id.
      }
    },
    provider: (scope) => store.values(scope),
    media: (scope) => new CapturedMediaStore(repository, browserMediaUrls, scope),
    persistence(scope) {
      const media = new CapturedMediaStore(repository, browserMediaUrls, scope);
      return {
        // The photos a script's kept session uses stay stored, as its
        // Playroom keeps them (docs/ui/playroom-ui/START-RESUME-AND-END-A-SESSION.md "Session start").
        storage: capturedMediaStorage(
          store.values(scope),
          media,
          locks,
          keptPhotoReferences(store),
        ),
        media,
        sessionImports: store,
      };
    },
  };
}
