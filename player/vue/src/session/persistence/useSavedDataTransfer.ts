import type { Ref } from "vue";
import { browserMediaUrls } from "../../../../media/browser-capture.js";
import {
  CapturedMediaNotStoredError,
  CapturedMediaStore,
  type CapturedMediaRepository,
} from "../../../../media/captured-media.js";
import {
  withCapturedMedia,
  type CapturedMediaStorage,
} from "../../../../media/captured-media-persistence.js";
import type { ImageDecoder } from "../../../../media/image-file.js";
import {
  persistenceOwnership as ownershipWhile,
  StaleOperation,
  type PersistenceOwnership,
} from "../../../../persistence/persistence-ownership.js";
import type { ScriptStorageProvider } from "../../../../persistence/script-storage.js";
import {
  settlingWrite,
  type KeptSessionStore,
  type SessionImports,
} from "../../../../persistence/kept-sessions.js";
import type { SavedDataHost } from "../../../../persistence/saved-data.js";
import type { PageRecorder } from "../../../../persistence/debug-recording/page-recorder.js";
import {
  checkStorageTransferImages,
  collectSavedScript,
  remapCapturedMediaReferences,
  StorageTransferError,
  type CheckedTransferImage,
  type SavedScript,
  type StorageBundle,
  type StorageBundleScript,
} from "../../../../persistence/storage-transfer.js";
import type { RuntimeScriptStorageEntrySnapshot } from "../../../../../src/index.js";
import type {
  SavedDataImportReview,
  SavedDataImportScript,
} from "../../../../persistence/transfer-reviews.js";
import type { useKeptSession } from "./useKeptSession.js";
import type { useSavedValues } from "./useSavedValues.js";

/*
 * Export and import of saved data, of this script and of every script the browser keeps, moved from `usePlayerSession`
 * unchanged.
 */

/** The Playroom's options the saved data's export and import read, as `PlayerSessionOptions` documents them. */
export interface SavedDataTransferOptions {
  readonly recorder?: PageRecorder;
  readonly keptSessions?: KeptSessionStore;
  readonly sessionImports?: SessionImports;
  readonly savedData?: SavedDataHost;
  readonly scriptStorage?: ScriptStorageProvider;
  readonly capturedMedia?: { readonly repository: CapturedMediaRepository | null };
}

/** What the saved data's export and import need from the Playroom's session composable. */
interface SavedDataTransferHost {
  readonly options: SavedDataTransferOptions;
  readonly scriptStorage: ScriptStorageProvider | undefined;
  readonly normalStorage: ScriptStorageProvider | undefined;
  readonly room: Readonly<Ref<"normal" | "debug">>;
  readonly capturedMedia: CapturedMediaStore;
  readonly capturedMediaPersistence: CapturedMediaStorage | undefined;
  readonly decodeImage: ImageDecoder;
  readonly importing: Readonly<Ref<boolean>>;
  readonly clearing: Readonly<Ref<boolean>>;
  readonly holdImporting: () => () => void;
  readonly readScriptStorage: ReturnType<typeof useSavedValues>["readScriptStorage"];
  readonly applyScriptStorage: ReturnType<typeof useSavedValues>["applyScriptStorage"];
  readonly operationStorage: (owner: PersistenceOwnership) => ScriptStorageProvider;
  readonly operationReplacement: (
    owner: PersistenceOwnership,
    entries: readonly RuntimeScriptStorageEntrySnapshot[],
    replace: () => Promise<void>,
  ) => Promise<void>;
  readonly keptOwner: ReturnType<typeof useKeptSession>;
  readonly nextPreparation: () => number;
  readonly persistenceOwnership: (owner?: number | null) => PersistenceOwnership;
  readonly owned: (
    ownership: PersistenceOwnership,
    operation: () => Promise<void>,
  ) => Promise<boolean>;
  readonly inspecting: Readonly<Ref<boolean>>;
  readonly endSession: () => void;
  readonly retireRewind: (by: "clear" | "import" | "loss") => void;
  /** Whether a session runs, waits for Continue, or is starting; read when used. */
  readonly sessionInProgress: () => Readonly<Ref<boolean>>;
}

export function useSavedDataTransfer({
  options,
  scriptStorage,
  normalStorage,
  room,
  capturedMedia,
  capturedMediaPersistence,
  decodeImage,
  importing,
  clearing,
  holdImporting,
  readScriptStorage,
  applyScriptStorage,
  operationStorage,
  operationReplacement,
  keptOwner,
  nextPreparation,
  persistenceOwnership,
  owned,
  inspecting,
  endSession,
  retireRewind,
  sessionInProgress,
}: SavedDataTransferHost) {
  // Writes no state of this page retires: another script's, the player's confirmed ones, and the page-memory discard
  // that finishes values already replaced; made once more where Debug's recording was deleted for a quota refusal.
  // Another script's session imports do not go through it (#5434).
  const confirmed = ownershipWhile(
    () => true,
    () => options.recorder?.relieve() ?? Promise.resolve(false),
  );
  // The session imports through which a saved-data import of the shown script is whole, if the host gives them.
  const sessionImports = options.sessionImports;
  // Without them, an import refuses unless its kept sessions are this page's memory (docs/DATA-AND-API.md#saved-data-transfer).
  const unpairedRefuses = sessionImports === undefined && options.keptSessions !== undefined;
  /** The saved data of every script this browser keeps, for an export; scripts without values are left out. */
  async function savedScripts(): Promise<readonly SavedScript[]> {
    const scopes = new Set(options.savedData?.scopes() ?? []);
    if (scriptStorage) scopes.add(scriptStorage.scope);
    const saved: SavedScript[] = [];
    for (const scope of [...scopes].sort()) {
      const name = options.savedData?.name(scope) ?? null;
      let script: SavedScript;
      // This Playroom's script is read through its own storage, after the saves its session issued; the debug room is
      // never exported.
      if (scope === scriptStorage?.scope) {
        if (room.value === "normal")
          script = await collectSavedScript(scriptStorage, capturedMedia, name);
        else {
          const media = ownStoredMedia(scope);
          try {
            script = await collectSavedScript(normalStorage!, media, name);
          } finally {
            media.close();
          }
        }
      } else if (options.savedData) {
        const media = options.savedData.media(scope);
        try {
          script = await collectSavedScript(options.savedData.provider(scope), media, name);
        } finally {
          media.close();
        }
      } else continue;
      if (script.script.entries.length > 0) saved.push(script);
    }
    return saved;
  }
  /**
   * Checks exported saved data for an import, all of it, photos included, and compares each script with what this
   * browser keeps now; nothing changes yet. Rejects with a `StorageTransferError` naming the problem.
   */
  async function reviewSavedDataImport(bundle: StorageBundle): Promise<SavedDataImportReview> {
    const images = await checkStorageTransferImages(bundle.images, decodeImage);
    const scripts: SavedDataImportScript[] = [];
    for (const script of bundle.scripts) {
      const own = script.scope === scriptStorage?.scope;
      if (!own && !options.savedData)
        throw new StorageTransferError(
          "This Playroom can import only the saved data of the Tease it shows.",
        );
      let current: readonly RuntimeScriptStorageEntrySnapshot[];
      try {
        current = own
          ? await (room.value === "normal" ? scriptStorage! : normalStorage!).load()
          : await options.savedData!.provider(script.scope).load();
      } catch {
        throw new StorageTransferError(
          "This browser's saved data can't be read, so nothing can be imported.",
        );
      }
      scripts.push({
        scope: script.scope,
        name: script.name ?? options.savedData?.name(script.scope) ?? null,
        values: script.entries.length,
        photos: script.photos.length,
        currentValues: current.length,
        // The debug room's session does not use the script's own saved data, so an import does not end it.
        shown: own && room.value === "normal",
      });
    }
    return { bundle, images, scripts };
  }
  /**
   * Imports the chosen scripts of a reviewed bundle, one after another, each whole or not at all but for the kept
   * sessions' page-memory fallback (docs/DATA-AND-API.md#saved-data-transfer, #4944); the rejection names each script that
   * kept its data. The shown script's import is a persistence operation of this page (`persistence-ownership.ts`), so a
   * stale one says nothing; another script's are the player's confirmed writes, which no state of this page retires.
   */
  async function importSavedData(
    review: SavedDataImportReview,
    chosen: ReadonlySet<string>,
  ): Promise<void> {
    if (importing.value || clearing.value)
      throw new StorageTransferError("Saved data can't be replaced right now.");
    // In the debug room an import replaces the script's own saved data, which the debug room and its session do not use.
    const inDebugRoom = room.value === "debug";
    // A shown script its host cannot import whole is refused below, and its session goes on.
    const ownChosen =
      scriptStorage !== undefined &&
      chosen.has(scriptStorage.scope) &&
      !inDebugRoom &&
      !unpairedRefuses;
    const releaseImporting = holdImporting();
    // Debug's rewind could restore this script's earlier saved data over the import, so its history ends too, and so
    // does an inspected state, also one that ended.
    if (ownChosen) {
      if (sessionInProgress().value || inspecting.value) endSession();
      retireRewind("import");
    }
    // Then the import is a preparation of its own: a Continue or Start still being prepared for the script would offer
    // what it replaces. It takes its number after the session it ends, which takes one itself.
    const owner = ownChosen ? nextPreparation() : null;
    const ctx = persistenceOwnership(owner);
    const failed: string[] = [];
    const importScripts = async (): Promise<void> => {
      for (const script of review.bundle.scripts) {
        if (!chosen.has(script.scope)) continue;
        try {
          if (script.scope !== scriptStorage?.scope) {
            await importOtherScript(script, review.images);
            continue;
          }
          // Without durable captured media, imported photos would not outlive this page.
          if (capturedMediaPersistence === undefined && usesImages(script))
            throw new CapturedMediaNotStoredError("This Playroom cannot keep saved photos.");
          if (unpairedRefuses) throw unpaired();
          if (inDebugRoom) await replaceOwnInDebugRoom(ctx, script, review.images);
          else
            await replaceScript(capturedMedia, script, review.images, {
              paired: sessionImports === undefined ? undefined : ctx.imports(sessionImports),
              replacingWith: (entries, replace) => operationReplacement(ctx, entries, replace),
              storage: operationStorage(ctx),
              discard: () => confirmed.kept(keptOwner.keptSessionsNow()).discard(script.scope),
              slot: keptOwner.keepWork,
            });
        } catch (error) {
          // This page's write was refused: the page moved on, and the import goes on with the other scripts.
          if (error instanceof StaleOperation) continue;
          failed.push(
            `${script.name ?? script.scope} (${error instanceof CapturedMediaNotStoredError ? "its photos could not be stored" : "it could not be saved, for example because storage is full"})`,
          );
        }
      }
    };
    // An error no step expects is thrown once the import is done, as before.
    const unexpected = await importScripts().then(
      () => null,
      (error: unknown) => ({ error }),
    );
    // This page's end of the import, while it owns the page: the saved values it stored, then Continue of a kept session
    // a failed import left, else Start. `ranToEnd` says whether that end ran whole, or, with no end of this page's,
    // whether the page still owns the import.
    const ranToEnd =
      owner !== null
        ? await owned(ctx, async () => {
            ctx.check();
            const stored = await readScriptStorage(operationStorage(ctx), ctx);
            ctx.commit(() => applyScriptStorage(stored));
            releaseImporting();
            if (!sessionInProgress().value && (await keptOwner.prepareKept(owner, ctx)) === null)
              throw new StaleOperation();
          })
        : ctx.current();
    keptOwner.endOwnership(ctx);
    releaseImporting();
    if (unexpected !== null) throw unexpected.error;
    // A stale import says nothing: the page moved on.
    if (failed.length > 0 && ranToEnd)
      throw new StorageTransferError(
        `Not imported, and their saved data is unchanged: ${failed.join("; ")}. Any other chosen Tease was imported.`,
      );
  }
  /** Replaces the script's own saved data while the debug room is shown, for the persistence operation `ctx`. */
  async function replaceOwnInDebugRoom(
    ctx: PersistenceOwnership,
    script: StorageBundleScript,
    images: readonly CheckedTransferImage[],
  ): Promise<void> {
    const media = ownStoredMedia(script.scope);
    const storage = withCapturedMedia(options.scriptStorage!, media);
    try {
      await replaceScript(media, script, images, {
        paired: sessionImports === undefined ? undefined : ctx.imports(sessionImports),
        replacingWith: (entries, replace) => storage.replacingWith(ctx, entries, replace),
        storage: storage.forOperation(ctx),
        discard: () => confirmed.kept(keptOwner.keptSessionsNow()).discard(script.scope),
        slot: keptOwner.keepWork,
      });
    } finally {
      await storage.drain();
      media.close();
    }
  }
  /**
   * Imports another script's saved data, which this page does not show, with their photos. These are the player's
   * confirmed writes; no state of this page retires them.
   */
  async function importOtherScript(
    script: StorageBundleScript,
    images: readonly CheckedTransferImage[],
  ): Promise<void> {
    const { storage, media, sessionImports } = options.savedData!.persistence(script.scope);
    try {
      if (sessionImports === undefined && options.keptSessions !== undefined) throw unpaired();
      await replaceScript(media, script, images, {
        paired: sessionImports,
        replacingWith: (entries, replace) => storage.replacingWith(confirmed, entries, replace),
        storage,
        discard: () => keptOwner.keptSessionsNow().discard(script.scope),
        slot: (work) => work(),
      });
    } finally {
      await storage.close();
      media.close();
    }
  }
  /** The script's own stored photos while the debug room is shown; close it after use. */
  function ownStoredMedia(scope: string): CapturedMediaStore {
    return new CapturedMediaStore(
      options.capturedMedia?.repository ?? null,
      browserMediaUrls,
      scope,
    );
  }

  return { savedScripts, reviewSavedDataImport, importSavedData };
}

/** A scope whose host keeps sessions without session imports, through which no import of it can be whole. */
const unpaired = () => new Error("The host's kept sessions take no whole saved-data import.");

/** Where an import of one script's saved data writes, each handle bound to its operation, if any. */
interface ImportTarget {
  /** The scope's session imports; absent only for a kept store in this page's memory. */
  readonly paired: SessionImports | undefined;
  /** Stores the media `entries` reference, then runs `replace`, in the values' issue order. */
  readonly replacingWith: (
    entries: readonly RuntimeScriptStorageEntrySnapshot[],
    replace: () => Promise<void>,
  ) => Promise<void>;
  readonly storage: ScriptStorageProvider;
  /** The kept session's discard in this page's memory, without session imports: the finish, which nothing retires. */
  readonly discard: () => Promise<void>;
  /** Runs the writes: the shown script's as keep work. */
  readonly slot: (work: () => Promise<void>) => Promise<void>;
}

/**
 * Replaces one script's saved data with its imported values, its own photos added under new references first, and ends
 * its kept session with them: whole through session imports, the values' head selecting a staged discard
 * (docs/DATA-AND-API.md#saved-data-transfer); without them, the values, then the page-memory discard. Any other
 * reference in its values, such as another script's photo, stays the text it was.
 */
async function replaceScript(
  media: CapturedMediaStore,
  script: StorageBundleScript,
  images: readonly CheckedTransferImage[],
  target: ImportTarget,
): Promise<void> {
  const { paired, slot } = target;
  const own = new Set(script.photos);
  const references = new Map<string, string>();
  const added: string[] = [];
  try {
    for (const image of images) {
      if (!own.has(image.reference)) continue;
      const stored = media.add("image", image.data, { width: image.width, height: image.height });
      references.set(image.reference, stored.reference);
      added.push(stored.reference);
    }
    const entries = script.entries.map((entry) => ({
      key: entry.key,
      value: remapCapturedMediaReferences(entry.value, references),
    }));
    // Issued saves of an ended session finish first: storage runs its operations in issue order.
    if (paired !== undefined)
      await target.replacingWith(entries, () =>
        slot(() => importValues(paired, script.scope, entries)),
      );
    else
      await slot(async () => {
        await target.storage.replace(entries);
        await target.discard();
      });
  } catch (error) {
    // Media stored before the failure is reclaimed later, as no saved value references it.
    for (const reference of added) media.discard(reference);
    throw error;
  }
}

/**
 * A saved-data import of `scope`, whole: a staged discard of its session (an earlier import settled first), which the
 * values' head selects as it commits `entries`, then the finish. Refused, or stale, before the commit, its unselected
 * stage is dropped where `imports` admits it, else by a later read that decides the scope; after it, a refused or stale
 * finish is owed to a later write, which settles the selected discard first.
 */
async function importValues(
  imports: SessionImports,
  scope: string,
  entries: readonly RuntimeScriptStorageEntrySnapshot[],
): Promise<void> {
  const generation = imports.reserve();
  await settlingWrite(imports, scope, () => imports.stageDiscard(scope, generation));
  try {
    await imports.commit(scope, generation, entries, () => {});
  } catch (error) {
    // A refusal of either kind: an admitted handle throws a stale one at once.
    try {
      await imports.drop(scope, generation);
    } catch {}
    throw error;
  }
  try {
    await imports.finish(scope, generation);
  } catch {}
}

function usesImages(script: StorageBundleScript): boolean {
  return script.photos.length > 0;
}

export type {
  SavedDataImportReview,
  SavedDataImportScript,
} from "../../../../persistence/transfer-reviews.js";
