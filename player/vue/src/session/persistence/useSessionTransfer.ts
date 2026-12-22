import { computed, type Ref } from "vue";
import type { CapturedMediaRecord, CapturedMediaStore } from "../../../../media/captured-media.js";
import type { CapturedMediaStorage } from "../../../../media/captured-media-persistence.js";
import {
  capturedMediaReferencesIn,
  importStateUnreadable,
  type SessionImports,
} from "../../../../persistence/kept-sessions.js";
import { bridgeOf, type PlayerBridge } from "../../../../runtime/player-bridge.js";
import { BridgeRequestError } from "../../../../engine-bridge/client.js";
import {
  StaleOperation,
  type PersistenceOwnership,
} from "../../../../persistence/persistence-ownership.js";
import { IMPORT_UNREADABLE } from "../../../../presentation/notices.js";
import type { PlayerRuntimeRestorePoint } from "../../../../runtime/runtime-adapter.js";
import type { PlayerSession } from "../../../../runtime/runtime-view.js";
import type { ScriptStorageProvider } from "../../../../persistence/script-storage.js";
import type { SavedDataHost } from "../../../../persistence/saved-data.js";
import type { ReleaseName } from "../../../../../playground/package-catalog.js";
import {
  otherVersion,
  sessionMediumRecord,
  sessionTransferMedium,
  type SessionTransferMedium,
} from "../../../../persistence/session-transfer.js";
import { StorageTransferError } from "../../../../persistence/storage-transfer.js";
import type { RuntimeScriptStorageEntrySnapshot } from "../../../../../src/index.js";
import type { PlayerSessionStart, PreparedRelease } from "../sessionStart.js";
import { importRelease } from "../../packageHost.js";
import type { SessionExportUnavailable } from "../../../../persistence/player-data/contract.js";
import type {
  PlayerTransferRead,
  SessionExport,
  SessionImportReview,
  SessionTransferRead,
} from "../../../../persistence/transfer-reviews.js";
import type { useKeptSession } from "./useKeptSession.js";
import { storedValueReferences, type useSavedValues } from "./useSavedValues.js";

/*
 * Export and import of a session of the script this Playroom shows, moved from `usePlayerSession` unchanged.
 */

/** A session import that committed, which this page cannot open now (the owner's words): imported, so not retried. */
export class ImportCommittedUnreadable extends StorageTransferError {}

/** Why no session is imported in the debug room, in the Playroom's words; the parent's import dialog takes the same. */
export const DEBUG_ROOM_SESSION_IMPORT =
  "A session can't be imported into the debug room. Open this Tease outside the debug room and import it there.";

/** Why the session cannot be exported now, in the Playroom's words; the parent's export dialog takes the same. */
export const SESSION_EXPORT_UNAVAILABLE: Readonly<Record<SessionExportUnavailable, string>> = {
  noSessions: "This Playroom does not keep sessions.",
  debugRoom: "A debug session stays in this browser.",
  changing: "Not while saved data changes.",
  notRunning: "Available while a session runs or waits for Continue.",
};

/** The Playroom's options a session's export and import read, as `PlayerSessionOptions` documents them. */
export interface SessionTransferOptions {
  readonly release?: () => ReleaseName | null;
  readonly sessionImports?: SessionImports;
  readonly savedData?: SavedDataHost;
}

/** What a session's export and import need from the Playroom's session composable. */
interface SessionTransferHost {
  readonly options: SessionTransferOptions;
  readonly lastStart: Readonly<Ref<PlayerSessionStart | null>>;
  readonly adoptChoice: (choice: PreparedRelease) => void;
  /** The engine's host now, or `null` before it is ready. */
  readonly bridgeNow: () => PlayerBridge | null;
  /** The current connection once it is ready. */
  readonly currentConnection: () => Promise<PlayerBridge>;
  /** How many engine connections this Playroom lost: a session read before a loss is no longer in a live host. */
  readonly losses: () => number;
  readonly session: Readonly<Ref<PlayerSession | null>>;
  /** Observes the shown session's time before the work posted next, as before a keep's capture. */
  readonly observeBeforeExport: () => void;
  readonly room: Readonly<Ref<"normal" | "debug">>;
  readonly scriptStorage: ScriptStorageProvider | undefined;
  readonly capturedMedia: CapturedMediaStore;
  readonly capturedMediaPersistence: CapturedMediaStorage | undefined;
  readonly clearing: Readonly<Ref<boolean>>;
  readonly importing: Readonly<Ref<boolean>>;
  readonly activation: Readonly<
    Ref<{ readonly kind: "start" | "continue"; readonly restored?: PlayerSession } | null>
  >;
  readonly liveSession: () => boolean;
  readonly inspecting: Readonly<Ref<boolean>>;
  readonly sessionInProgress: Readonly<Ref<boolean>>;
  readonly holdImporting: () => () => void;
  readonly endSession: () => void;
  readonly retireRewind: (by: "clear" | "import" | "loss") => void;
  readonly keptOwner: ReturnType<typeof useKeptSession>;
  readonly nextPreparation: () => number;
  readonly persistenceOwnership: (owner?: number | null) => PersistenceOwnership;
  readonly owned: (
    ownership: PersistenceOwnership,
    operation: () => Promise<void>,
  ) => Promise<boolean>;
  readonly operationStorage: (owner: PersistenceOwnership) => ScriptStorageProvider;
  readonly operationReplacement: (
    owner: PersistenceOwnership,
    entries: readonly RuntimeScriptStorageEntrySnapshot[],
    replace: () => Promise<void>,
  ) => Promise<void>;
  readonly readScriptStorage: ReturnType<typeof useSavedValues>["readScriptStorage"];
  readonly applyScriptStorage: ReturnType<typeof useSavedValues>["applyScriptStorage"];
  readonly prepareKept: ReturnType<typeof useKeptSession>["prepareKept"];
}

export function useSessionTransfer({
  options,
  lastStart,
  adoptChoice,
  bridgeNow,
  currentConnection,
  losses,
  session,
  observeBeforeExport,
  room,
  scriptStorage,
  capturedMedia,
  capturedMediaPersistence,
  clearing,
  importing,
  activation,
  liveSession,
  inspecting,
  sessionInProgress,
  holdImporting,
  endSession,
  retireRewind,
  keptOwner,
  nextPreparation,
  persistenceOwnership,
  owned,
  operationStorage,
  operationReplacement,
  readScriptStorage,
  applyScriptStorage,
  prepareKept,
}: SessionTransferHost) {
  // The session imports a session import commits through (docs/DATA-AND-API.md#session-transfer), if the host gives them.
  const sessionImports = options.sessionImports;
  /**
   * The session an export of the session takes (docs/ui/playroom-ui/OPEN-TOOLS-AND-CHANGE-SETTINGS.md "Playroom Settings"): the shown one while it runs or waits, or the
   * one Continue goes on with; or why there is none. A debug room's session stays in its browser.
   */
  const exportableSession = computed(
    ():
      { readonly session: PlayerSession } | { readonly unavailable: SessionExportUnavailable } => {
      if (keptOwner.keptScopeNow() === null || scriptStorage === undefined)
        return { unavailable: "noSessions" };
      if (room.value === "debug") return { unavailable: "debugRoom" };
      if (clearing.value || importing.value) return { unavailable: "changing" };
      const pending = activation.value;
      if (pending?.kind === "continue" && pending.restored !== undefined)
        return { session: pending.restored };
      if (liveSession() && !inspecting.value) return { session: session.value! };
      return { unavailable: "notRunning" };
    },
  );
  /**
   * The session for an export, as it is now: its checkpoint and events, the script's saved values read after the saves it
   * issued, and every photo, recording, or file they use that this browser holds. Rejects with a `StorageTransferError`
   * saying why it cannot be exported, or with the failure that stopped it, such as a lost connection.
   */
  async function exportSession(): Promise<SessionExport> {
    const found = exportableSession.value;
    if ("unavailable" in found)
      throw new StorageTransferError(SESSION_EXPORT_UNAVAILABLE[found.unavailable]);
    const release = heldRelease();
    // The live session is observed first, in its queue ahead of the capture: what it carries is current.
    if (found.session === session.value) observeBeforeExport();
    // A failed capture is the export's own failure, whatever refused it (#3308).
    const capture = await bridgeOf(found.session).read(found.session, "captureCheckpoint");
    const restorePoint: PlayerRuntimeRestorePoint = Object.freeze({
      checkpointJson: capture.checkpointJson,
      events: Object.freeze(found.session.events.slice(0, capture.eventsThrough)),
    });
    let entries: readonly RuntimeScriptStorageEntrySnapshot[];
    try {
      // Issued at once, so storage reads it after the saves the session issued until its state was taken.
      entries = await scriptStorage!.load();
    } catch {
      throw new StorageTransferError(
        "This browser's saved data can't be read, so the session can't be exported.",
      );
    }
    const references = capturedMediaReferencesIn(restorePoint.checkpointJson, restorePoint.events);
    for (const entry of entries)
      for (const reference of storedValueReferences([entry])) references.add(reference);
    const media: SessionTransferMedium[] = [];
    let missing = 0;
    for (const reference of references) {
      const record = await capturedMedia.read(reference);
      if (record === null) missing += 1;
      else media.push(await sessionTransferMedium(record));
    }
    return {
      transfer: {
        scope: keptOwner.keptScopeNow()!,
        release,
        name: options.savedData?.name(keptOwner.keptScopeNow()!) ?? null,
        session: restorePoint,
        entries,
        media,
      },
      missing,
    };
  }
  /**
   * Checks an exported session for an import into the script this Playroom shows, restored under its ticket in the host;
   * the session in progress and the saved values stay. Rejects with the page's own or the host's refusal
   * (`asTransferError`; docs/DATA-AND-API.md#refusals-of-an-import-or-a-kept-session).
   */
  async function reviewSessionImport(transfer: SessionTransferRead): Promise<SessionImportReview> {
    try {
      return await reviewedImport(transfer);
    } catch (error) {
      discardSessionReview(transfer);
      throw error;
    }
  }
  async function reviewedImport(transfer: SessionTransferRead): Promise<SessionImportReview> {
    const host = liveIssuer(transfer);
    if (room.value === "debug") throw new StorageTransferError(DEBUG_ROOM_SESSION_IMPORT);
    if (
      keptOwner.keptScopeNow() === null ||
      keptOwner.scriptPlanNow() === null ||
      scriptStorage === undefined
    )
      throw new StorageTransferError(
        "This Playroom does not keep sessions, so it can't import one.",
      );
    // EVIDENCE: invariant: `useKeptSession` never clears the scope or prepared plan checked non-null above.
    const reviewedOn = { plan: keptOwner.scriptPlanNow()!, release: heldRelease() };
    const target = importRelease(transfer.release, reviewedOn.release);
    let choice: PreparedRelease | null = null;
    if (
      transfer.scope === keptOwner.keptScopeNow() &&
      target !== null &&
      target !== reviewedOn.release
    ) {
      const open = lastStart.value?.openRelease;
      if (open === undefined) throw otherVersion(target);
      const result = await open(target);
      liveIssuer(transfer);
      if (result === "unanswered")
        throw new StorageTransferError(
          "A session can't be imported right now. Try again in a moment.",
        );
      if (result === "gone" || result === "refused") throw otherVersion(target);
      choice = result;
    }
    const plan = choice?.start.plan ?? reviewedOn.plan;
    await asTransferError(
      host.client.request("reviewTransfer", {
        ticket: transfer.ticket,
        scope: keptOwner.keptScopeNow()!,
        plan,
      }),
    );
    liveIssuer(transfer);
    reviews.set(transfer, { reviewedOn, plan, target, choice });
    const saved = new Set(storedValueReferences(transfer.entries));
    // Without durable captured media, a saved value's photo would not outlive this page.
    if (
      capturedMediaPersistence === undefined &&
      transfer.media.some((medium) => saved.has(medium.reference))
    )
      throw new StorageTransferError(
        "This Playroom can't keep saved photos or files, so it can't import this session.",
      );
    // A reference this browser already holds keeps its record, which must be the same, so no reference silently names
    // other media.
    for (const medium of transfer.media) {
      const held = await capturedMedia.read(medium.reference);
      if (held !== null && !(await sameMedium(held, medium)))
        throw new StorageTransferError(
          "This session has a photo or file that doesn't match what's saved here. Try importing it in another browser.",
        );
    }
    let current: readonly RuntimeScriptStorageEntrySnapshot[];
    try {
      current = await scriptStorage.load();
    } catch {
      throw new StorageTransferError(
        "This browser's saved data can't be read, so nothing can be imported.",
      );
    }
    liveIssuer(transfer);
    return {
      transfer,
      name: transfer.name ?? options.savedData?.name(keptOwner.keptScopeNow()!) ?? null,
      currentValues: current.length,
    };
  }
  /**
   * Reads an exported file's bytes or a pasted text of saved data or a session, in the host: saved data whole, a session
   * for `reviewSessionImport`. Rejects with the host's refusal (`asTransferError`;
   * docs/DATA-AND-API.md#refusals-of-an-import-or-a-kept-session).
   */
  async function readTransfer(
    input: { readonly bytes: Uint8Array<ArrayBuffer> } | { readonly text: string },
  ): Promise<PlayerTransferRead> {
    const host = await currentConnection();
    const losing = losses();
    const read = (await asTransferError(host.client.request("readTransfer", input))).result;
    if ("ticket" in read) issuedBy.set(read, { host, losses: losing });
    return read;
  }
  /**
   * The connection that read each session still held for an import, with this Playroom's count of lost connections then.
   * Its ticket names the session in that host only, and another host may issue the same ticket: it is released there,
   * and a read from before a loss is reviewed and imported nowhere.
   */
  const issuedBy = new WeakMap<SessionTransferRead, { host: PlayerBridge; losses: number }>();
  const reviews = new WeakMap<
    SessionTransferRead,
    {
      reviewedOn: { plan: string; release: SessionTransferRead["release"] };
      plan: string;
      target: SessionTransferRead["release"];
      choice: PreparedRelease | null;
    }
  >();
  // The release the host opened (#6334).
  const heldRelease = () => options.release?.() ?? null;
  /**
   * The live connection that read `transfer`; throws when a loss since then took the session it holds, or no
   * connection of this Playroom read it.
   */
  function liveIssuer(transfer: SessionTransferRead): PlayerBridge {
    const issued = issuedBy.get(transfer);
    if (issued === undefined || issued.losses !== losses() || issued.host !== bridgeNow())
      throw new StorageTransferError(
        "The session read for this import was lost with the engine's connection. Read the file again.",
      );
    return issued.host;
  }
  /** The session reads let go of (`discardSessionReview`). */
  const discarded = new WeakSet<SessionTransferRead>();
  /** The live issuer of `transfer`, for an import: a read let go of imports nothing, whatever reviewed it. */
  function importIssuer(transfer: SessionTransferRead): PlayerBridge {
    if (discarded.has(transfer))
      throw new StorageTransferError(
        "The session read for this import was let go of. Read the file again.",
      );
    return liveIssuer(transfer);
  }
  /** The session reads whose imports are under way, which `discardSessionReview` refuses. */
  const importedTickets = new Set<SessionTransferRead>();
  /**
   * Lets go of a session read for an import that will not be imported: cancelled, replaced, or refused. Throws for one
   * whose import runs: that import still needs it, and lets the dialog go of it once it settles.
   */
  function discardSessionReview(transfer: SessionTransferRead): void {
    if (importedTickets.has(transfer))
      throw new Error(
        "A review being imported cannot be discarded: its import still needs the session read for it.",
      );
    discarded.add(transfer);
    const issued = issuedBy.get(transfer);
    // Released only in a host that still holds it: a lost host's tickets went with it, and another may reuse one. The
    // read keeps its issuer, so a later review of it asks that host, which refuses it.
    if (issued !== undefined && issued.losses === losses())
      void issued.host.client
        .request("releaseTransfer", { ticket: transfer.ticket })
        .catch(() => {});
  }
  /**
   * Imports a reviewed session whole or not at all (docs/DATA-AND-API.md#session-transfer), a session of this script in
   * progress ended first: staged beside the kept session once both engine replies are read, committed by the values'
   * head, then finished. Rejects with a `StorageTransferError` saying why nothing was imported, or, committed, why the
   * session cannot be opened now.
   */
  async function importSession(review: SessionImportReview): Promise<void> {
    if (
      importing.value ||
      clearing.value ||
      room.value === "debug" ||
      keptOwner.keptScopeNow() === null ||
      keptOwner.scriptPlanNow() === null ||
      scriptStorage === undefined ||
      sessionImports === undefined
    )
      throw new StorageTransferError(
        "A session can't be imported right now. Try again in a moment.",
      );
    const { transfer } = review;
    importIssuer(transfer);
    const scope = keptOwner.keptScopeNow()!;
    // The plan and release the review was made on, which a Start adopted since replaced: nothing is imported then.
    const reviewed = reviews.get(transfer);
    if (
      reviewed === undefined ||
      reviewed.reviewedOn.plan !== keptOwner.scriptPlanNow() ||
      reviewed.reviewedOn.release !== heldRelease()
    )
      throw new StorageTransferError(
        "A session can't be imported right now. Try again in a moment.",
      );
    const { plan } = reviewed;
    const releaseImporting = holdImporting();
    // A session of this script in progress ends first; Debug's rewind could restore this script's earlier saved data
    // over the import, so its history ends.
    if (sessionInProgress.value || inspecting.value) endSession();
    retireRewind("import");
    // The import is then a preparation of its own: a Continue or Start still being prepared would offer what it
    // replaces. It owns that preparation, in this room and plan tenure; once either moves on, it issues nothing more.
    const owner = nextPreparation();
    const ctx = persistenceOwnership(owner);
    // The session imports, through the import's handles. The values the import stored are shown by its final read, while
    // it owns the page.
    const imported = ctx.imports(sessionImports);
    const nothingImported =
      "Nothing was imported: this browser could not save the session's data, for example because storage is full.";
    let failure: string | null = null;
    // The generation and checkpoint the values' head published, once that committed the import.
    let committed: { readonly generation: string; readonly snapshotJson: string } | undefined;
    let ranToEnd = false;
    importedTickets.add(transfer);
    try {
      ranToEnd = await owned(ctx, async () => {
        const replaceSession = async (): Promise<void> => {
          // A session being kept is kept first, and an import staged before is settled, so no stage replaces one the
          // values select.
          await keptOwner.settleKeepWork();
          ctx.check();
          importIssuer(transfer);
          try {
            await imported.settle(scope);
          } catch (error) {
            if (error instanceof StaleOperation) throw error;
            failure = importStateUnreadable(error)
              ? "This browser's saved data can't be read, so nothing can be imported."
              : nothingImported;
            return;
          }
          ctx.check();
          // The state as the kept session stores it, the read import's validated events written again as JSON, and the
          // plan's text, from the host that read it: nothing of the new import is written before both replies.
          const host = importIssuer(transfer);
          // A reply a loss took is the loss's.
          const lost = (error: unknown): never => {
            if (!(error instanceof StaleOperation)) importIssuer(transfer);
            throw error;
          };
          const read = (
            await ctx
              .admit(() => host.client.request("transferCommit", { ticket: transfer.ticket }))
              .catch(lost)
          ).result;
          ctx.check();
          // EVIDENCE: validation: `transferCommit` replies from the same build with the reviewed state and events.
          const { snapshotJson, eventsJson } = read as {
            readonly snapshotJson: string;
            readonly eventsJson: readonly string[];
          };
          const planJson = (
            await ctx.admit(() => host.client.request("planText", { plan })).catch(lost)
          ).result;
          ctx.check();
          if (typeof planJson !== "string") throw new Error("The host wrote no plan JSON.");
          // Each photo and file is held under the reference the session and the values hold, as a restored kept
          // session's are; a value's is stored when the values are. One held already is the same (`reviewSessionImport`).
          const added = transfer.media.filter((medium) => !capturedMedia.knows(medium.reference));
          ctx.commit(() => {
            for (const medium of added)
              capturedMedia.restoreSessionMedia(
                medium.reference,
                sessionMediumRecord(medium, scope),
              );
          });
          const generation = imported.reserve();
          let staged = false;
          try {
            // The values' photos are stored, in the saved values' issue order, then the stage, the commit and the first
            // finish run as keep work.
            await operationReplacement(ctx, transfer.entries, () =>
              keptOwner.keepWork(async () => {
                ctx.check();
                ctx.commit(() => keptOwner.forgetKeptPoint());
                const references = capturedMediaReferencesIn(snapshotJson, eventsJson);
                await imported.stage(
                  scope,
                  {
                    generation,
                    planJson,
                    snapshotJson,
                    eventsJson,
                    marks: { editedWhileDebugging: null, rewoundWhileDebugging: null },
                    release: reviewed.target,
                  },
                  capturedMedia.sessionRecords(references),
                );
                staged = true;
                // The switch checks again that a loss or a let-go did not take the session read for it.
                await imported.commit(scope, generation, transfer.entries, () => {
                  importIssuer(transfer);
                });
                committed = { generation, snapshotJson };
                // Refused, the import stays committed, and a later read or keep finishes it.
                await imported.finish(scope, generation).catch((error: unknown) => {
                  if (error instanceof StaleOperation) throw error;
                });
              }),
            );
          } catch (error) {
            // Once committed, a later refusal changes nothing of the import.
            if (committed !== undefined) {
              if (error instanceof StaleOperation) throw error;
              return;
            }
            // An unpublished stage selects nothing; one left is dropped by a later read.
            try {
              if (staged) await imported.drop(scope, generation);
              ctx.commit(() => {
                for (const medium of added) capturedMedia.discard(medium.reference);
              });
            } catch {
              // A stale import leaves its page media to the page's next owner.
            }
            if (error instanceof StaleOperation) throw error;
            failure = error instanceof StorageTransferError ? error.message : nothingImported;
          }
        };
        // An error no step expects is thrown once the import prepared, as a stale end is at once.
        const unexpected = await replaceSession().then(
          () => null,
          (error: unknown) => (error instanceof StaleOperation ? Promise.reject(error) : { error }),
        );
        // The import's own preparation, while it owns the page: the saved values it stored, and its Start or Continue.
        ctx.check();
        const stored = await readScriptStorage(operationStorage(ctx), ctx);
        ctx.commit(() => applyScriptStorage(stored));
        // Adopting retires the old plan's persistence operations, including this import's handles.
        const choice = committed === undefined ? null : reviewed.choice;
        if (choice !== null) ctx.commit(() => adoptChoice(choice));
        const offered = await prepareKept(
          owner,
          choice === null ? ctx : persistenceOwnership(owner),
          committed,
        );
        if (offered === null) throw new StaleOperation();
        // Committed, but its own read could not offer a Continue: imported, and not to be opened now. The Continue it
        // offers is that of the session the scope keeps, which another tab's import may have replaced (#4518).
        if (committed !== undefined && offered !== "continue") failure = IMPORT_UNREADABLE;
        if (unexpected !== null) throw unexpected.error;
      });
    } finally {
      importedTickets.delete(transfer);
      releaseImporting();
    }
    // An import the page moved on from before its commit imported nothing; a committed one is the next owner's to show.
    if (!ranToEnd && committed === undefined)
      throw new StorageTransferError(
        "A session can't be imported right now. Try again in a moment.",
      );
    if (failure !== null && ranToEnd)
      throw failure === IMPORT_UNREADABLE
        ? new ImportCommittedUnreadable(failure)
        : new StorageTransferError(failure);
  }

  return {
    exportableSession,
    exportSession,
    readTransfer,
    reviewSessionImport,
    discardSessionReview,
    importSession,
  };
}

/**
 * `request`'s answer; a refusal the host gave as a `StorageTransferError` is one here too, with its words. The bridge
 * carries an error's name and message, not its class (`BridgeRequestError` copies the name onto itself), so a caller
 * that tests `instanceof StorageTransferError` needs the error rebuilt here.
 */
async function asTransferError<T>(request: Promise<T>): Promise<T> {
  try {
    return await request;
  } catch (error) {
    if (error instanceof BridgeRequestError && error.name === "StorageTransferError")
      throw new StorageTransferError(error.message);
    throw error;
  }
}

/** Whether a held record is the medium of an import: the same kind, type, and bytes. */
async function sameMedium(
  record: CapturedMediaRecord,
  medium: SessionTransferMedium,
): Promise<boolean> {
  if (record.kind !== medium.kind || record.mimeType !== medium.type) return false;
  if (record.size !== medium.bytes.length) return false;
  const bytes = new Uint8Array(await record.data.arrayBuffer());
  return bytes.every((byte, index) => byte === medium.bytes[index]);
}

export type {
  PlayerTransferRead,
  SessionExport,
  SessionImportReview,
  SessionTransferRead,
} from "../../../../persistence/transfer-reviews.js";
