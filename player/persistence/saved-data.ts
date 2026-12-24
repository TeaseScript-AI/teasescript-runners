import {
  browserScriptStorage,
  keepsImports,
  keptPhotoReferences,
  type KeptSessionStore,
  type SessionImports,
} from "./kept-sessions.js";
import { browserMediaUrls } from "../media/browser-capture.js";
import { CapturedMediaStore, type CapturedMediaRepository } from "../media/captured-media.js";
import {
  browserCapturedMediaLocks,
  capturedMediaStorage,
  type CapturedMediaLocks,
  type CapturedMediaPersistence,
} from "../media/captured-media-persistence.js";
import {
  createLocalScriptStorage,
  listLocalScriptStorageScopes,
  type ScriptStorageProvider,
} from "./script-storage.js";

const NAME_PREFIX = "player-storage-name:";

/**
 * The saved data of every script this browser has played, as the player's own: what export and import of all saved
 * data read and write, whichever script the Playroom shows. A script's data stays in its own scope.
 */
export interface SavedDataHost {
  /** The scopes this browser keeps saved data for, in name order; rejects when storage cannot be used. */
  scopes(): readonly string[];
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
    /** The scope's session imports, through which an import of its saved data is whole; absent without them. */
    readonly sessionImports?: SessionImports;
  };
}

/** The saved data in this browser's local storage and captured-media repository. */
export function browserSavedData(
  storage: Storage | undefined,
  repository: CapturedMediaRepository | null,
  keptSessions?: KeptSessionStore,
  locks: CapturedMediaLocks = browserCapturedMediaLocks(),
): SavedDataHost {
  // A scope's whole-values replacements go through the session imports of the kept sessions, as its Playroom's do.
  const stores = (
    scope: string,
  ): { readonly scriptStorage: ScriptStorageProvider; readonly sessionImports?: SessionImports } =>
    keepsImports(keptSessions)
      ? browserScriptStorage(storage, scope, keptSessions)
      : { scriptStorage: createLocalScriptStorage(storage, scope) };
  return {
    scopes: () => listLocalScriptStorageScopes(storage),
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
    provider: (scope) => stores(scope).scriptStorage,
    media: (scope) => new CapturedMediaStore(repository, browserMediaUrls, scope),
    persistence(scope) {
      const media = new CapturedMediaStore(repository, browserMediaUrls, scope);
      const { scriptStorage, sessionImports } = stores(scope);
      return {
        // The photos a script's kept session uses stay stored, as its
        // Playroom keeps them (docs/ui/playroom-ui/START-RESUME-AND-END-A-SESSION.md "Session start").
        storage: capturedMediaStorage(
          scriptStorage,
          media,
          locks,
          keptPhotoReferences(keptSessions, sessionImports),
        ),
        media,
        ...(sessionImports && { sessionImports }),
      };
    },
  };
}
