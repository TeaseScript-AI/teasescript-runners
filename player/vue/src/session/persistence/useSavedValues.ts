import { computed, ref, shallowRef, watch, type Ref } from "vue";
import type { CapturedMediaStore } from "../../../../media/captured-media.js";
import { capturedMediaReferences } from "../../../../media/captured-media-persistence.js";
import { isWellFormedCapturedMediaReference } from "../../../../media/captured-media.js";
import type { PlayerRuntimeSessionOptions } from "../../../../runtime/runtime-adapter.js";
import {
  hasEnded,
  pendingPlayerRuntimeStorageWrite,
  type PlayerSession,
} from "../../../../runtime/runtime-view.js";
import {
  StaleOperation,
  type PersistenceOwnership,
} from "../../../../persistence/persistence-ownership.js";
import { BridgeRequestError } from "../../../../engine-bridge/client.js";
import {
  playerNoticeKeys,
  playerNotices,
  type PlayerNotices,
} from "../../../../presentation/notices.js";
import {
  admittedStorageEntries,
  type RoomEditOutcome,
  type ScriptStorageProvider,
  storedTexts,
  type ValueEdit,
} from "../../../../persistence/script-storage.js";
import { RETIRED, type InputSectionHost } from "../runtime-input";
import { validateScriptStorageEntries } from "../../../../../src/runtime/host-data/script-storage.js";
import { movedEntries, type StorageSlots } from "../../../../../src/storage-slots.js";
import type {
  RuntimeScriptStorageEntrySnapshot,
  SerializableRuntimeValue,
} from "../../../../../src/index.js";

/*
 * The script's saved values as the session composable keeps and edits them, moved from `usePlayerSession` unchanged: the
 * values read, the script's writes, Debug's edits, the clear, and the marks that saved data changes.
 */

/** What the saved values need from the Playroom's session composable. */
interface SavedValuesHost {
  /**
   * What the route hands over once (`handOverValues`, `useStorageRoute.ts`): the page's own entry point to the saved
   * values, and `whenLanded`, which takes the note of each change that landed on the route shown.
   */
  readonly values: {
    readonly storageProvider: ScriptStorageProvider | undefined;
    readonly whenLanded: (note: () => void) => void;
  };
  readonly capturedMedia: CapturedMediaStore;
  readonly session: Readonly<Ref<PlayerSession | null>>;
  readonly generation: Readonly<Ref<number>>;
  readonly stopped: Readonly<Ref<boolean>>;
  readonly isDisposed: () => boolean;
  /** An input section of the shown session, read when used. */
  readonly inputSection: InputSectionHost;
  /** Ends Debug's rewind history, whose owner is made after this one. */
  readonly retireRewind: (by: "clear" | "import" | "loss") => void;
  /** Ends the shown session without keeping it. */
  readonly endSession: () => void;
  /** Whether the hosting parent's page asks Clear, and shows the hallway after it. */
  readonly askedByParent: () => boolean;
  /** Whether a session runs, waits for Continue, or is starting; read when used. */
  readonly sessionInProgress: () => Readonly<Ref<boolean>>;
  /**
   * The sweep of this script's recordings for the room shown now, which a Clear takes at its press and runs once it
   * cleared: one no other page holds goes, one another connection keeps open once it closes, and one whose deletion
   * fails at a later sweep (docs/DEBUGGER.md "Recording").
   */
  readonly clearRecordings: () => () => Promise<void>;
  /** Revokes a lost Worker's reservation of the recording (`useLossRecovery`), once a Clear was accepted. */
  readonly revokeLoss: () => void;
  /** The Playroom's notices, read when used. */
  readonly notices: () => PlayerNotices;
  /** Whether a restored state is inspected, read when used. */
  readonly inspecting: () => Readonly<Ref<boolean>>;
  /** The prepared Start or Continue, read when used. */
  readonly activation: () => Readonly<Ref<{ readonly kind: "start" | "continue" } | null>>;
  /** Whether a Start or Continue is beginning, read when used. */
  readonly beginning: () => Readonly<Ref<boolean>>;
  /** Where the shown session's release, or that of the Start offered, reads each saved value, read when used. */
  readonly slots: () => StorageSlots | null;
  /** The keeps of the shown session, which store its values with it (`useKeptSession`), read when used. */
  readonly keeps: () => {
    /** Asks to keep the shown session; resolves with whether a keep begun since stored it. */
    readonly settleKeepAttempt: () => Promise<boolean>;
    readonly settleKeepWork: () => Promise<void>;
    readonly editValue: (edit: ValueEdit, owns: () => boolean) => Promise<RoomEditOutcome | null>;
    readonly clearRoom: (endsSession: boolean, cleared: () => void) => Promise<void>;
    readonly keepsUnfinished: () => Promise<boolean>;
    /** Shows Start, or Continue for a session still kept. */
    readonly prepareKept: () => Promise<"continue" | "start" | null>;
    readonly placeSeen: () => number | null;
  };
}

export function useSavedValues({
  values: { storageProvider: scriptStorage, whenLanded },
  capturedMedia,
  session,
  generation,
  stopped,
  isDisposed,
  inputSection,
  retireRewind,
  endSession,
  askedByParent,
  sessionInProgress,
  clearRecordings,
  revokeLoss,
  notices,
  inspecting,
  activation,
  beginning,
  slots,
  keeps,
}: SavedValuesHost) {
  // The saved data's revision, at whose moves Debug's Storage tab reads the values again: it moves once for each change
  // without a run, each import the route reports landed on the route shown (`whenLanded`), each fresh read
  // (`applyScriptStorage`) and each keep that changed a value (`noteKept`), and never after the Playroom's unmount.
  const savedDataRevision = ref(0);
  const moved = () => {
    if (!isDisposed()) savedDataRevision.value++;
  };
  whenLanded(moved);
  // The stored values that seed the next session, or `null` when storage is session-local: no provider, or one that
  // could not load, such as a browser that denies storage. A session-local run plays normally and keeps nothing.
  const storedEntries = shallowRef<readonly RuntimeScriptStorageEntrySnapshot[] | null>(null);
  // Whether the last read of them failed, which Settings tells beside a Clear it cannot offer.
  const unread = ref(false);
  // The place beside the values read last (`KeptSessionStore.placeSeen`), which a Start's run is bound to.
  let readAt: number | null = null;
  const hasStored = ref(false);
  watch(storedEntries, (entries) => (hasStored.value = (entries?.length ?? 0) > 0), {
    flush: "sync",
  });
  // The references in the stored values that the media store had stored when they were read: the stored files a Start
  // names, with those it holds since.
  let readStoredFiles: ReadonlySet<string> = new Set();
  /**
   * Reads the stored values freshly; call it before the first `prepare`, so the start page knows them. Each Start reads
   * them again (`activate`).
   */
  async function loadScriptStorage(): Promise<void> {
    // The last session's keep, stored or refused, comes before the read.
    await keeps().settleKeepWork();
    applyScriptStorage(await readScriptStorage(scriptStorage));
  }
  /**
   * The stored values read freshly, with the references among them the media store had stored, or `null` when storage
   * could not be read; `undefined` without storage. It changes nothing on the page: `applyScriptStorage` does. For the
   * persistence operation `owner`, `values` are its own (`operationStorage`) and every call is admitted; a refused one
   * rejects with `StaleOperation`.
   */
  async function readScriptStorage(
    values: ScriptStorageProvider | undefined,
    owner?: PersistenceOwnership,
  ): Promise<
    | {
        readonly entries: readonly RuntimeScriptStorageEntrySnapshot[];
        readonly storedFiles: ReadonlySet<string>;
        readonly at: number | null;
      }
    | null
    | undefined
  > {
    if (values === undefined) return undefined;
    try {
      const entries = admittedStorageEntries(await values.load());
      const at = keeps().placeSeen();
      const storedFiles = await capturedMedia
        .knownReferences(storedValueReferences(entries), owner)
        .catch(rejectedUnlessStale(new Set<string>()));
      return { entries, storedFiles, at };
    } catch (error) {
      if (error instanceof StaleOperation) throw error;
      return null;
    }
  }
  /** Shows what `readScriptStorage` read, at once. */
  function applyScriptStorage(read: Awaited<ReturnType<typeof readScriptStorage>>): void {
    // A read that completes after the Playroom's unmount has no page to show it.
    if (isDisposed() || read === undefined) return;
    unread.value = read === null;
    if (read === null) {
      storedEntries.value = null;
      readAt = null;
      notices().publish(playerNotices.storageUnavailable());
      return;
    }
    readStoredFiles = read.storedFiles;
    storedEntries.value = read.entries;
    readAt = read.at;
    savedDataRevision.value++;
    notices().dismiss(playerNoticeKeys.storageUnavailable);
  }
  /**
   * Session options for the script's storage; call it from the Start factory. The references in the stored values that
   * the media store holds, or had stored when they were read, are stored files the session knows, so `toJson` writes
   * them and `fileToBase64` reads them; other text, also text of the same shape, stays text.
   */
  function scriptStorageOptions(): PlayerRuntimeSessionOptions {
    if (storedEntries.value === null) return {};
    const storedFiles = [...storedValueReferences(storedEntries.value)].filter(
      (reference) => readStoredFiles.has(reference) || capturedMedia.knows(reference),
    );
    // Each keep of the session stores its values with it, so the engine asks for no write of its own (#7789).
    return { scriptStorage: storedEntries.value, storedFiles };
  }
  // The writes answered, by session generation and action: a newer session reuses action IDs.
  const writesAnswered = new Set<string>();
  // While a clear runs, no second clear and no Start can begin, so a new session never starts from the values removed.
  const clearing = ref(false);
  // While an import replaces the saved data, no Start, Continue, or clear begins.
  const importing = ref(false);
  // Debug storage edits (DEBUGGER.md "Playroom Debug"), one at a time. A running session takes an edit, which its next
  // `load` returns, and the keep asked then stores it with the session's place; else the store makes it at once, where
  // the scope keeps no unfinished session (`ValueEdit`).
  let editChain: Promise<unknown> = Promise.resolve();
  // When and how often Debug changed the shown session's saved values, as its marks say (the host counts each edit it
  // applied).
  const debugEdits = computed(() => session.value?.marks.editedWhileDebugging ?? null);
  /** Whether a running or waiting session takes an edit now; one that waits for Continue or the camera does not. */
  const liveSession = () =>
    session.value !== null &&
    !stopped.value &&
    (session.value.state.status === "running" || session.value.state.status === "waiting") &&
    activation().value === null &&
    !beginning().value;
  /**
   * The saved values as stored, read freshly and made whole as a session reads them (#4130), each in the row that the
   * shown release has it in: what the next Start reads.
   */
  async function readSavedData(): Promise<readonly RuntimeScriptStorageEntrySnapshot[]> {
    if (!scriptStorage) throw new Error("This script keeps no saved data.");
    const entries = admittedStorageEntries(await scriptStorage.load());
    return movedEntries(entries, slots()?.moves(entries.map(({ key }) => key)) ?? []);
  }
  /**
   * Changes one saved value for Debug, `key` as `readSavedData` has it: `value: null` deletes the key. `expected` is the
   * value the editor started from, `undefined` for a new key; a value that changed meanwhile, in the running session or
   * else in storage, is reported, not overwritten. Values a running session already loaded keep what they loaded.
   */
  function editSavedData(edit: {
    readonly key: string;
    readonly value: SerializableRuntimeValue;
    readonly expected: SerializableRuntimeValue | undefined;
  }): Promise<SavedDataEditResult> {
    // The edit belongs to the session at hand when it was made; a later session, or an unmounted Playroom, never takes it.
    const owner = generation.value;
    const result = editChain.then(() => applySavedDataEdit(edit, owner));
    editChain = result.catch(() => undefined);
    // Debug's rewind waits until the edit settled, made or refused.
    editsInFlight.value++;
    void editChain.then(() => editsInFlight.value--);
    return result;
  }
  async function applySavedDataEdit(
    {
      key,
      value,
      expected,
    }: {
      readonly key: string;
      readonly value: SerializableRuntimeValue;
      readonly expected: SerializableRuntimeValue | undefined;
    },
    owner: number,
  ): Promise<SavedDataEditResult> {
    const failed = (message: string) => ({ kind: "failed", message }) as const;
    const retired = () => isDisposed() || generation.value !== owner;
    const sessionChanged = () => failed("The session changed meanwhile; open the editor again.");
    if (retired()) return sessionChanged();
    if (!scriptStorage || storedEntries.value === null)
      return failed("This browser's saved data can't be read.");
    if (
      importing.value ||
      clearing.value ||
      beginning().value ||
      inspecting().value ||
      activation().value?.kind === "continue"
    )
      return failed("Saved data can't be changed right now.");
    // Its one caller, Debug's editor, gives a value it made whole as it read it (#4130).
    if (value !== null) {
      const problem = validateScriptStorageEntries([{ key, value }], "value");
      if (problem !== null) return failed(problem);
    }
    if (liveSession()) return editInSession({ key, value, expected }, retired);
    // A stopped session that a Continue may still go on with holds values of its own: its keeps store those it changes.
    if (session.value !== null && !hasEnded(session.value))
      return failed("Saved data can't be changed right now.");
    const edited = (row: string, to: SerializableRuntimeValue, from: SerializableRuntimeValue) =>
      keeps().editValue({ key: row, value: to, expected: from }, () => !retired());
    const name = slots()?.nameOf(key);
    const rows = name === undefined ? [key] : slots()!.rowsOf(name);
    // The last row that stands has the key's value. A change is made there, and the next Start moves it; a delete takes
    // the older ones away before it, so that none of them is read instead.
    let last = key;
    let outcome: RoomEditOutcome | null = "stored";
    try {
      const stored = new Map(
        admittedStorageEntries(await scriptStorage.load()).map((entry) => [entry.key, entry.value]),
      );
      const older = rows.filter((row) => stored.has(row));
      last = older.pop() ?? last;
      if (value === null)
        for (const row of older)
          if (outcome === "stored") outcome = await edited(row, null, stored.get(row)!);
      if (outcome === "stored") outcome = await edited(last, value, expected ?? null);
    } catch {
      return failed("The change could not be saved in this browser. Nothing changed.");
    }
    switch (outcome) {
      case null:
        return sessionChanged();
      case "stored": {
        const gone = value === null ? rows : [last];
        const others = (storedEntries.value ?? []).filter((entry) => !gone.includes(entry.key));
        storedEntries.value = value === null ? others : [...others, { key: last, value }];
        moved();
        return { kind: "saved" };
      }
      case "changed":
        return { kind: "changed" };
      case "unfinished":
        return failed(
          "An unfinished session of this Tease still uses its saved data. Start the Tease and play it to the end, or change this while it runs.",
        );
      case "endHasNoRoom":
        return failed(
          "The end of this session couldn't be saved. Free up disk space on this device, then try again.",
        );
      case "endNotStored":
        return failed("The end of this session couldn't be saved, so this value hasn't changed.");
    }
  }
  /** An edit the running session takes, saved once a keep stored it with the session. */
  async function editInSession(
    edit: {
      readonly key: string;
      readonly value: SerializableRuntimeValue;
      readonly expected: SerializableRuntimeValue | undefined;
    },
    retired: () => boolean,
  ): Promise<SavedDataEditResult> {
    const failed = (message: string) => ({ kind: "failed", message }) as const;
    const outcome = await inputSection("storageEdit", async (section) => {
      // Rechecked at the section's turn: input before it may have published meanwhile.
      if (!section.owned() || retired() || !liveSession()) return null;
      try {
        return await section.send(
          "applyStorageEdit",
          { key: edit.key, value: edit.value, expected: edit.expected ?? null },
          "automatic",
        );
      } catch (error) {
        // What the engine threw is reported; a request the bridge failed to carry changed nothing.
        if (error instanceof BridgeRequestError && error.kind === "engine") throw error;
        return null;
      }
    });
    if (outcome === null || outcome === RETIRED)
      return failed("The session changed meanwhile; open the editor again.");
    switch (outcome.kind) {
      case "applied":
        return (await keeps().settleKeepAttempt())
          ? { kind: "saved" }
          : failed("The running session uses this change, but this browser could not save it.");
      case "changed":
        // Its keep, where the browser takes it, lets the tab show the session's value.
        void keeps().settleKeepAttempt();
        return { kind: "changed" };
      case "storageWritePending":
        return { kind: "busy" };
      case "invalidEdit":
        return failed(outcome.message);
      default:
        return failed("Saved data can't be changed right now.");
    }
  }
  const canClearScriptStorage = computed(
    () =>
      scriptStorage !== undefined &&
      storedEntries.value !== null &&
      !clearing.value &&
      !importing.value &&
      !beginning().value &&
      !inspecting().value,
  );
  /**
   * Whether Clear takes a session the player can go on with, which its question then names: one in progress here, or one
   * the store keeps unfinished, as after an end it refused (`keepsUnfinished`).
   */
  const clearEndsSession = async () =>
    sessionInProgress().value || (await keeps().keepsUnfinished());
  /**
   * Settings' Clear, which does what the hallway's does (156207 on #8059): the saved values and the kept session go in
   * one write, and with them a session shown that can go on. Start is then offered here; a hosted room goes to its
   * hallway (`PlayerApp.vue`). Debug's recordings that another page holds go later (`clearRecordings`).
   */
  async function clearScriptStorage(): Promise<ClearOutcome> {
    if (!scriptStorage || !canClearScriptStorage.value) return "failed";
    clearing.value = true;
    const sweep = clearRecordings();
    try {
      // The hosting parent asks its question from this; here the page asked it before.
      const endsSession = askedByParent() && (await clearEndsSession());
      await keeps().clearRoom(endsSession, () => {
        storedEntries.value = [];
        moved();
        if (sessionInProgress().value) endSession();
        // Accepted on either mount (the parent's page answers after its commit), Clear ends Debug's recovery of a lost
        // Worker before the sweep deletes the recording it reads (85666); a declined or failed Clear changes nothing.
        revokeLoss();
        // Debug's rewind could restore the saved data cleared now, so its history ends.
        retireRewind("clear");
      });
      // The recording holds the answers the cleared data came from.
      await sweep();
    } catch (error) {
      // Declined on the hosting parent's page; nothing changed.
      return error instanceof Error && error.name === "ClearDeclined" ? "declined" : "failed";
    } finally {
      clearing.value = false;
    }
    if (session.value === null && !askedByParent()) await keeps().prepareKept();
    return "cleared";
  }
  // The operation that set `importing` last, which alone clears it: a stale one never clears a newer one's.
  let importingHolder: object | null = null;
  /** Marks saved data as changing for the caller; the returned function clears the mark unless another took it. */
  function holdImporting(): () => void {
    const holder = {};
    importingHolder = holder;
    importing.value = true;
    return () => {
      if (importingHolder !== holder) return;
      importingHolder = null;
      importing.value = false;
    };
  }
  /** A fallback for a failed store call of a persistence operation, unless its handle refused the call as stale. */
  function rejectedUnlessStale<T>(fallback: T): (error: unknown) => T {
    return (error) => {
      if (error instanceof StaleOperation) throw error;
      return fallback;
    };
  }
  const editsInFlight = ref(0);

  return {
    scriptStorage,
    storedEntries,
    savedDataRevision,
    loadScriptStorage,
    readScriptStorage,
    applyScriptStorage,
    scriptStorageOptions,
    clearing,
    importing,
    debugEdits,
    liveSession,
    readSavedData,
    editSavedData,
    canClearScriptStorage,
    savedDataUnread: unread,
    clearScriptStorage,
    clearEndsSession,
    holdImporting,
    rejectedUnlessStale,
    editsInFlight,
    /** The saved values read last, which a Start's run holds; `null` where they could not be read. */
    readLast: () =>
      storedEntries.value === null || readAt === null
        ? null
        : { rows: storedTexts(storedEntries.value), at: readAt },
    /** Whether the room shown keeps saved values, as far as this page knows. */
    hasStored,
    /** A keep of a session that holds `count` values was stored; Debug's Storage tab reads again where it wrote any. */
    noteKept(count: number, changed: boolean) {
      hasStored.value = count > 0;
      if (changed) savedDataRevision.value++;
    },
    /**
     * Answers a write the engine still asks for, in a session that began before its keeps stored its values: the next
     * keep stores it.
     */
    watchWrites() {
      watch(
        session,
        (current) => {
          const write = current && pendingPlayerRuntimeStorageWrite(current.state);
          // A stopped session issues no more writes, also when it is published again.
          if (!write || stopped.value) return;
          const sessionGeneration = generation.value;
          const flight = `${sessionGeneration}:${write.actionId}`;
          if (writesAnswered.has(flight)) return;
          writesAnswered.add(flight);
          // In a later task: a script that saves in a loop must not starve input and rendering.
          setTimeout(() => {
            void inputSection("storageWriteDone", async (section) => {
              if (!section.owned() || generation.value !== sessionGeneration) return;
              await section.send(
                "completeStorageWrite",
                { actionId: write.actionId, stored: true },
                "automatic",
              );
            });
          }, 0);
        },
        { flush: "sync" },
      );
    },
  };
}

/** What a Debug storage edit did: saved, or not saved. */
export type SavedDataEditResult =
  | { readonly kind: "saved" }
  /** The running session's own write waits for its answer; nothing changed. */
  | { readonly kind: "busy" }
  /** The saved value changed since the editor read it; nothing was written. */
  | { readonly kind: "changed" }
  | { readonly kind: "failed"; readonly message: string };

/** What Settings' Clear did: `declined` on the hosting parent's page. */
export type ClearOutcome = "cleared" | "declined" | "failed";

/** The captured-media references of the stored values, by their shape: candidates that only the media store can confirm. */
export function storedValueReferences(
  entries: readonly RuntimeScriptStorageEntrySnapshot[],
): Set<string> {
  const references = new Set<string>();
  for (const entry of entries)
    for (const reference of capturedMediaReferences(entry.value))
      if (isWellFormedCapturedMediaReference(reference)) references.add(reference);
  return references;
}
