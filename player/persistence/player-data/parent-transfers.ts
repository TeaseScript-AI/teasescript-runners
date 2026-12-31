import type { RuntimeScriptStorageEntrySnapshot } from "../../../src/index.js";
import { serializeValidatedRuntimeJson } from "../../../src/canonical-json.js";
import { randomUuid } from "../../media/captured-media.js";
import { capturedMediaReferences } from "../../media/captured-media-persistence.js";
import type { ImageDecoder } from "../../media/image-file.js";
import type { PlayerEvent } from "../../runtime/runtime-adapter.js";
import {
  capturedMediaReferencesIn,
  endsSession,
  sessionEvents,
  storedObject,
} from "../kept-sessions.js";
import { readGeneratedSave } from "../../../src/generated-route.js";
import {
  loadBuildData,
  type PlayerBuild,
  UNCALLED_PROGRAM,
} from "../../engine-bridge/build-data.js";
import { type KeptBuildIdentity, keptIdentityOf } from "../kept-build-identity.js";
import {
  DebugUnavailable,
  readPlayerTransferFile,
  readPlayerTransferText,
  refuseOtherValues,
  restoreRefusal,
} from "../session-transfer-read.js";
import {
  sessionTransferMedium,
  type SessionTransfer,
  type SessionTransferMedium,
} from "../session-transfer.js";
import {
  checkStorageTransferImages,
  ImportedPartly,
  playerRefusal,
  remapCapturedMediaReferences,
  StorageTransferError,
  type CheckedTransferImage,
  type SavedScript,
  type StorageBundle,
  type StorageBundleScript,
} from "../storage-transfer.js";
import type {
  ExportView,
  PlayerTransferRead,
  SavedDataImportReview,
  SavedDataImportScript,
  SessionExport,
  SessionImportReview,
  SessionTransferRead,
} from "../transfer-reviews.js";
import {
  digestOf,
  continuable,
  keepCandidate,
  Refused,
  stageCandidate,
  type BuildAuthority,
  type OpenedSave,
  type StageCandidate,
} from "./candidate.js";
import type { MediaRecord, Receipt } from "./contract.js";
import type {
  CatalogueStamp,
  ImportCandidate,
  ImportTenure,
  PlayerData,
  Reviewed,
  Scope,
  ScopeCut,
} from "./database.js";
import { savedValuesOf, storedEntries, storedText } from "../script-storage.js";

/**
 * An import whose review the saved data moved past (a Clear, a keep, a save or another import since) is refused, and its
 * review is read again; the player confirms once more (#5456, 78050).
 */
export const REVIEW_CHANGED =
  "The saved data changed since this review. Check it and confirm again.";

/** The scripts a confirmation imported, where another was not (#5456, 79139). */
const importedSome = (names: readonly string[]) => `Imported: ${names.join(", ")}.`;

/** The one target another tab plays, which was not replaced (#5456, 78050 seam 3). */
const PLAYING_ELSEWHERE =
  "This Tease is playing in another tab, so its saved data was not replaced.";

/** What the parent's export and import dialogs need of the frame's Tease, bound by the parent from its launch. */
export interface TransferHost {
  /** The Tease the frame shows, in the parent's database. */
  readonly scope: Scope;
  /** The title the frame shows for it, or `null`. */
  readonly title: string | null;
  readonly build: BuildAuthority;
  /**
   * That build's generated table in `form`, as the host serves it now, with the code its manifest names; `null` where
   * the host has no such form. Loaded for the review of an imported session alone, whose save must decode before it
   * replaces the one that is kept (201281 on #6047).
   */
  readonly tableOf: (
    form: "release" | "debug",
  ) => Promise<{ readonly code: KeptBuildIdentity; readonly table: string } | null>;
  readonly data: PlayerData;
  readonly decodeImage: ImageDecoder;
  /**
   * A committed import replaced the shown Tease's saved data or session, ending its frame's epoch: the frame opens again
   * on the session import's selection, at `continues`, its receipt's kept revision; a saved-data import leaves none
   * (`null`), and the hallway reads afresh. Whether or not the request still holds the page.
   */
  readonly replacedShown: (continues: number | null) => void;
  /**
   * The epoch of the frame the request holds now, under which an import of the shown Tease commits; `null` where no
   * frame shows it, as from the hallway: it then commits as another Tease does.
   */
  readonly epoch: () => number | null;
  /** Whether that commit ends the frame's play: not in its debug room, whose copy plays on. */
  readonly endsShown: boolean;
  /** Whether another tab plays `target`, a Tease the frame does not show; rejects where the browser cannot tell. */
  readonly playingElsewhere: (target: Scope) => Promise<boolean>;
  /**
   * Whether the dialog's request still holds the parent's page: a confirmed import commits no further target once it
   * does not (`parent/main.ts`).
   */
  readonly current: () => boolean;
}

type Row = { -readonly [K in keyof SavedDataImportScript]: SavedDataImportScript[K] };
type SessionReview = { -readonly [K in keyof SessionImportReview]: SessionImportReview[K] };

/** The shown Tease's kept session as an export offers it: its events read, and the files it and its values name. */
interface OfferedSession {
  readonly save: string;
  readonly events: readonly PlayerEvent[];
  /** Those its save holds, which its import checks and its Continue brings back. */
  readonly values: ReadonlyMap<string, string>;
  readonly references: ReadonlySet<string>;
}

/**
 * The parent's side of the Playroom's export and import dialogs over its database (#5456): an export reads one commit
 * per Tease and goes out only at the revisions it read (`handOver`); an import is checked here, reviewed against both
 * revisions of each target, and committed per target under one operation id per review (`PlayerData.importCut`).
 * Nothing the frame sends becomes an import's contents.
 */
export function parentTransfers(host: TransferHost) {
  const { scope, data } = host;
  const target = (tease: string): Scope => ({ ...scope, tease });
  const nameOf = (tease: string, name: string | null) =>
    name ?? (tease === scope.tease ? host.title : null);
  const sessions = new Map<string, SessionTransfer>();
  const bundles = new WeakMap<
    SavedDataImportReview,
    {
      readonly reviewed: Map<string, Reviewed>;
      readonly rows: Map<string, Row>;
      readonly done: Set<string>;
      /** Each target's import as first confirmed under this review, its retry the same; a stale target's is made anew. */
      readonly prepared: Map<
        string,
        { readonly operationId: string; readonly candidate: ImportCandidate }
      >;
    }
  >();
  const sessionReviews = new WeakMap<
    SessionImportReview,
    { reviewed: Reviewed; operationId: string; readonly candidate: ImportCandidate }
  >();
  // The stamp each export view was read at, which its publications and hand-overs compare (`handOver`).
  const stamps = new WeakMap<ExportView, CatalogueStamp>();

  /**
   * The export's view at one commit (`PlayerData.exportCatalogue`, design round 2 on #5800): each Tease of the player
   * with saved values, the shown one first, and the shown Tease's kept session, the last point the Playroom kept. That
   * is offered unless `refused` (the frame's lasting reason), its events fail their check or include an ending (`none`; a
   * keep may hold one before its last), the hallway would not offer its Continue (`none`; `continuable`), or the saved
   * values its save holds cannot be read (`none`).
   */
  async function exportView(refused: string | null, none: string): Promise<ExportView> {
    const offered: { session?: OfferedSession } = {};
    const { stamp, cuts } = await data.exportCatalogue(
      scope,
      ({ keptRevision, session, values }) => {
        const references = valueReferences(values);
        // The shown Tease's: another is read without its session.
        if (refused !== null || session === null) return references;
        const events = sessionEvents(session.events.map(storedObject));
        if (events === null || events.some(endsSession)) return references;
        if (!continuable(host.build, scope.room, keptRevision, { ...session, ended: false }))
          return references;
        const saved = host.build.openSave(session.save);
        const held = "refusal" in saved ? null : savedValuesOf(saved.state);
        if (held === null) return references;
        const named = capturedMediaReferencesIn(session.save, events);
        for (const reference of valueReferences([...held])) named.add(reference);
        for (const reference of named) references.add(reference);
        offered.session = { save: session.save, events, values: held, references: named };
        return references;
      },
    );
    const scripts = [...cuts]
      .sort(([a], [b]) => Number(b === scope.tease) - Number(a === scope.tease))
      .map(([tease, cut]) => savedScriptOf(tease, cut))
      .filter((saved) => saved.script.entries.length > 0);
    const { session } = offered;
    const view: ExportView = {
      scripts,
      session: {
        unavailable: refused ?? (session === undefined ? none : null),
        read: async () => sessionExport(session, cuts.get(scope.tease)?.files ?? []),
      },
    };
    stamps.set(view, stamp);
    return view;
  }

  /**
   * Runs `work` (a publication of `view` or of what it holds, a download, a copy) where the catalogue is still at what
   * `view` was read at, in the transaction that compares it; resolves whether it was. Without work, it compares alone,
   * as the export does to see a change (75415 point 3).
   */
  function handOver(view: ExportView, work: () => void): Promise<boolean> {
    const stamp = stamps.get(view);
    if (stamp === undefined) return Promise.resolve(false);
    return data.handOverCatalogue(scope, stamp, work);
  }

  function savedScriptOf(tease: string, cut: ScopeCut): SavedScript {
    const entries = storedEntries(cut.values);
    const files = new Map(cut.files.map((file) => [file.reference, file]));
    const photos: { reference: string; data: Blob }[] = [];
    const seen = new Set<string>();
    let missingPhotos = 0;
    let size = 0;
    for (const entry of entries) {
      size += new TextEncoder().encode(serializeValidatedRuntimeJson(entry.value)).length;
      for (const reference of capturedMediaReferences(entry.value)) {
        if (seen.has(reference)) continue;
        seen.add(reference);
        const file = files.get(reference);
        if (file?.kind !== "image") missingPhotos += 1;
        else {
          photos.push({ reference, data: file.data });
          size += file.data.size;
        }
      }
    }
    return {
      script: {
        scope: tease,
        name: nameOf(tease, null),
        photos: photos.map((photo) => photo.reference),
        entries,
      },
      photos,
      missingPhotos,
      size,
    };
  }

  /**
   * The shown Tease's kept session `offered`, with its values and those of the `files` both name: the last point the
   * Playroom kept, which can trail the step it shows.
   */
  async function sessionExport(
    offered: OfferedSession | undefined,
    stored: ScopeCut["files"],
  ): Promise<SessionExport> {
    if (offered === undefined) throw new Error("No session is offered.");
    const { save, events, values, references } = offered;
    const files = new Map(stored.map((file) => [file.reference, file]));
    const media: SessionTransferMedium[] = [];
    let missing = 0;
    for (const reference of references) {
      const file = files.get(reference);
      if (file === undefined) missing += 1;
      else media.push(await sessionTransferMedium({ ...file, namespace: scope.tease }));
    }
    const made: SessionExport = {
      transfer: {
        scope: scope.tease,
        release: null,
        name: host.title,
        session: { checkpointJson: save, events },
        entries: storedEntries(values),
        media,
      },
      missing,
    };
    return made;
  }

  /** A file's bytes or a pasted text read as an export; a session is kept here until `discardSession` or this dialog goes. */
  async function read(
    input: { readonly bytes: Uint8Array<ArrayBuffer> } | { readonly text: string },
  ): Promise<PlayerTransferRead> {
    const transfer =
      "text" in input
        ? await readPlayerTransferText(input.text)
        : await readPlayerTransferFile(input.bytes);
    if (transfer.kind === "savedData") return transfer;
    const ticket = randomUuid();
    const { session } = transfer;
    sessions.set(ticket, session);
    return {
      kind: "session",
      ticket,
      scope: session.scope,
      release: session.release,
      name: session.name,
      entries: session.entries,
      media: session.media,
      events: session.session.events,
    };
  }

  /** Checks every photo of a saved-data import and reads each target's revisions and values with it. */
  async function review(bundle: StorageBundle): Promise<SavedDataImportReview> {
    const images = await checkStorageTransferImages(bundle.images, host.decodeImage);
    const reviewed = new Map<string, Reviewed>();
    const rows = new Map<string, Row>();
    for (const script of bundle.scripts) {
      const now = await data.reviewOf(target(script.scope));
      reviewed.set(script.scope, now.reviewed);
      rows.set(script.scope, {
        scope: script.scope,
        name: nameOf(script.scope, script.name),
        values: script.entries.length,
        photos: script.photos.length,
        currentValues: now.values,
        shown: script.scope === scope.tease,
      });
    }
    const made: SavedDataImportReview = { bundle, images, scripts: [...rows.values()] };
    bundles.set(made, { reviewed, rows, done: new Set(), prepared: new Map() });
    return made;
  }

  /**
   * Imports each chosen script not yet imported under this review, one transaction each, while the request holds the
   * page. A target the saved data moved past is read again, and the import is refused with the proposal sentence; the
   * others go on, and each that failed is named.
   */
  async function commit(made: SavedDataImportReview, chosen: ReadonlySet<string>): Promise<void> {
    const held = bundles.get(made);
    if (held === undefined) throw new Error("This review is not the parent's.");
    const failed: string[] = [];
    const elsewhere: string[] = [];
    const imported: string[] = [];
    let changed = false;
    const images = new Map(made.images.map((image) => [image.reference, image]));
    for (const script of made.bundle.scripts) {
      if (!chosen.has(script.scope) || held.done.has(script.scope)) continue;
      const at = target(script.scope);
      const name = nameOf(script.scope, script.name) ?? script.scope;
      try {
        let prepared = held.prepared.get(script.scope);
        if (prepared === undefined) {
          prepared = {
            operationId: randomUuid(),
            candidate: await savedDataCandidate(script, images),
          };
          held.prepared.set(script.scope, prepared);
        }
        const tenure = await tenureOf(at);
        // The request is checked after the last wait, with nothing awaited before its commit begins.
        if (!host.current()) break;
        if (tenure === null) throw new Refused("superseded");
        await data.importCut(
          at,
          tenure,
          prepared.operationId,
          prepared.candidate,
          held.reviewed.get(script.scope)!,
        );
        held.done.add(script.scope);
        held.rows.get(script.scope)!.imported = true;
        imported.push(name);
        // The shown Tease's saved data changed before anything else is awaited, whether or not the request still holds
        // the page: its normal room goes to the hallway; a frame in its Debug room plays on (`dialogs.ts`).
        if (script.scope === scope.tease) host.replacedShown(null);
      } catch (error) {
        if (error instanceof Refused && error.refusal === "superseded") {
          elsewhere.push(name);
          continue;
        }
        // A stale target is read again for the next confirmation; one that cannot be read is named as failed.
        const now =
          error instanceof Refused && error.refusal === "stale"
            ? await data.reviewOf(at).catch(() => null)
            : null;
        if (now !== null) {
          changed = true;
          held.prepared.delete(script.scope);
          held.reviewed.set(script.scope, now.reviewed);
          held.rows.get(script.scope)!.currentValues = now.values;
        } else
          failed.push(
            `${name} (${error instanceof Refused && error.refusal === "identityConflict" ? "its photos could not be stored" : "it could not be saved, for example because storage is full"})`,
          );
      }
    }
    if (failed.length === 0 && elsewhere.length === 0 && !changed) return;
    if (failed.length === 0 && !changed && imported.length === 0 && elsewhere.length === 1)
      throw new StorageTransferError(PLAYING_ELSEWHERE);
    failed.push(...elsewhere.map((playing) => `${playing} (it is playing in another tab)`));
    // What committed is named, then what did not, then what the player confirms again.
    const refusals: string[] = imported.length > 0 ? [importedSome(imported)] : [];
    if (failed.length > 0)
      refusals.push(`Not imported, and their saved data is unchanged: ${failed.join("; ")}.`);
    if (changed) refusals.push(REVIEW_CHANGED);
    throw new (imported.length > 0 && !changed ? ImportedPartly : StorageTransferError)(
      refusals.join(" "),
    );
  }

  /**
   * What an import of `at` commits under: the asking frame's epoch for the shown Tease; for another, the epoch now
   * where no tab plays it, else `null`. The epoch is read before the browser's locks are, so a tab that takes the Tease
   * after that has claimed past it, and the commit refuses (`superseded`).
   */
  async function tenureOf(at: Scope): Promise<ImportTenure | null> {
    const shown = at.tease === scope.tease ? host.epoch() : null;
    if (shown !== null) return { epoch: shown, ends: host.endsShown };
    const epoch = await data.epoch(at);
    return (await host.playingElsewhere(at)) ? null : { epoch, ends: false };
  }

  /**
   * Checks a session read for an import against the shown Tease and its build, and reads what it replaces with both
   * revisions at one commit; the checked save, events, values and files wait here for the confirmation.
   */
  async function reviewSession(read: SessionTransferRead): Promise<SessionImportReview> {
    const transfer = sessions.get(read.ticket);
    if (transfer === undefined) throw new Error("This session is not the parent's.");
    try {
      return await reviewedSession(read, transfer);
    } catch (error) {
      // A refused review keeps nothing of the file.
      sessions.delete(read.ticket);
      throw error;
    }
  }

  async function reviewedSession(
    read: SessionTransferRead,
    transfer: SessionTransfer,
  ): Promise<SessionImportReview> {
    if (transfer.scope !== scope.tease)
      throw new StorageTransferError(
        `This session belongs to another Tease, ${transfer.name ?? transfer.scope}. Open that Tease and import it there.`,
      );
    const { checkpointJson, events } = transfer.session;
    if (events.some(endsSession))
      throw new StorageTransferError("This session has ended, so there is nothing to continue.");
    // What it replaces, and the stored files under the references it brings, at one commit; the transaction checks both again.
    const cut = await data.exportCut(
      scope,
      () => new Set(transfer.media.map((medium) => medium.reference)),
      false,
    );
    const stored = new Map(cut.files.map((file) => [file.reference, file]));
    const files: StageCandidate[] = [];
    for (const medium of transfer.media) {
      const record = mediaRecordOf(medium);
      // A refusal outside the reader's closed list reads as the reader's own would (`playerRefusal`).
      const candidate = await stageCandidate({ operationId: randomUuid(), record }).catch(
        (error: unknown) => {
          throw playerRefusal(error, "session");
        },
      );
      const found = stored.get(medium.reference);
      if (found !== undefined && !(await sameFile(found, record)))
        throw new StorageTransferError(
          "This session has a photo or file that doesn't match what's saved here. Try importing it in another browser.",
        );
      files.push(candidate);
    }
    let keep;
    try {
      keep = keepCandidate(
        {
          operationId: randomUuid(),
          kind: "start",
          from: 0,
          base: null,
          changed: [],
          identity: host.build.identity,
          save: checkpointJson,
          events: events.map((event) => JSON.stringify(event)),
          marks: { editedWhileDebugging: null, rewoundWhileDebugging: null },
          recording: null,
          // The save's own stored files are required as it names them; the transaction checks them once installed.
          files: [],
        },
        host.build,
      );
    } catch (error) {
      // The save reader's refusal, classified as the direct Playroom classifies it; events that do not read have none.
      if (error instanceof Refused && error.cause !== undefined)
        throw restoreRefusal(error.cause, checkpointJson);
      throw playerRefusal(error, "session");
    }
    if (keep.opened.ended)
      throw new StorageTransferError("This session has ended, so there is nothing to continue.");
    const build = await readerOf(keep.opened, checkpointJson);
    try {
      // Decoded as a restore decodes it, these exact bytes, which the confirmed import installs (78816).
      readGeneratedSave(build, keep.opened);
    } catch (error) {
      throw restoreRefusal(error, checkpointJson);
    }
    refuseOtherValues(transfer.entries, [...keep.values]);
    const made: SessionReview = {
      transfer: read,
      name: transfer.name ?? host.title,
      currentValues: cut.values.length,
    };
    sessionReviews.set(made, {
      reviewed: { keptRevision: cut.keptRevision, savedRevision: cut.savedRevision },
      operationId: randomUuid(),
      candidate: { keep, files, digest: digestOf(["session.import", checkpointJson]) },
    });
    return made;
  }

  /**
   * The bound build in the form that reads the save `text`, one at a debug stop by the debug form, from the host's table
   * with no program. Throws what the player reads where the host does not give it now.
   */
  async function readerOf({ atDebugStop }: OpenedSave, text: string): Promise<PlayerBuild> {
    const form = atDebugStop ? "debug" : "release";
    try {
      const found = await host.tableOf(form);
      if (found === null) throw new Error("The host has no such form of this package.");
      const build = loadBuildData(found.table, form, found.code, UNCALLED_PROGRAM);
      if (keptIdentityOf(build) !== host.build.identity)
        throw new Error("The host's table is of another build.");
      return build;
    } catch (error) {
      if (atDebugStop)
        throw restoreRefusal(
          new DebugUnavailable("The debug form did not load.", { cause: error }),
          text,
        );
      throw new StorageTransferError(
        "A session can't be imported right now. Try again in a moment.",
        { cause: error },
      );
    }
  }

  /** Imports a reviewed session as one transaction; the frame then opens on it. */
  async function commitSession(made: SessionImportReview): Promise<void> {
    const held = sessionReviews.get(made);
    if (held === undefined) throw new Error("This review is not the parent's.");
    const tenure = await tenureOf(scope);
    // The request is checked after the last wait, with nothing awaited before its commit begins.
    if (!host.current()) throw new Refused("aborted");
    if (tenure === null) throw new StorageTransferError(PLAYING_ELSEWHERE);
    let receipt: Receipt;
    try {
      receipt = await data.importCut(
        scope,
        { epoch: tenure.epoch, ends: true },
        held.operationId,
        held.candidate,
        held.reviewed,
      );
    } catch (error) {
      if (error instanceof Refused && error.refusal === "superseded")
        throw new StorageTransferError(PLAYING_ELSEWHERE);
      if (!(error instanceof Refused && error.refusal === "stale")) throw error;
      const now = await data.reviewOf(scope);
      held.reviewed = now.reviewed;
      // Confirmed again, it is another attempt.
      held.operationId = randomUuid();
      // EVIDENCE: validation: `reviewSession` made every review this map holds as a `SessionReview`.
      (made as SessionReview).currentValues = now.values;
      throw new StorageTransferError(REVIEW_CHANGED);
    }
    host.replacedShown(receipt.keptRevision);
  }

  return {
    exportView,
    handOver,
    read,
    review,
    commit,
    reviewSession,
    commitSession,
    discardSession: (read: SessionTransferRead) => void sessions.delete(read.ticket),
  };
}

/** A saved-data import of one script: its own photos under new references, its values remapped to them. */
async function savedDataCandidate(
  script: StorageBundleScript,
  images: ReadonlyMap<string, CheckedTransferImage>,
): Promise<ImportCandidate> {
  const references = new Map<string, string>();
  const files: StageCandidate[] = [];
  for (const photo of new Set(script.photos)) {
    const image = images.get(photo);
    if (image === undefined) continue;
    const reference = `captured-media:${randomUuid()}:1`;
    references.set(image.reference, reference);
    files.push(
      await stageCandidate({
        operationId: randomUuid(),
        record: {
          reference,
          kind: "image",
          mimeType: image.data.type,
          size: image.data.size,
          width: image.width,
          height: image.height,
          data: image.data,
        },
      }),
    );
  }
  const values = valueRows(
    script.entries.map((entry) => ({
      key: entry.key,
      value: remapCapturedMediaReferences(entry.value, references),
    })),
  );
  return {
    keep: null,
    values,
    files,
    digest: digestOf(["saved.import", script.scope, values, [...references.values()]]),
  };
}

const valueRows = (entries: readonly RuntimeScriptStorageEntrySnapshot[]) =>
  entries.map((entry) => [entry.key, storedText(entry.value)] as const);

/** The photos and files the stored values name. */
function valueReferences(values: ScopeCut["values"]): Set<string> {
  const named = new Set<string>();
  for (const entry of storedEntries(values))
    for (const reference of capturedMediaReferences(entry.value)) named.add(reference);
  return named;
}

function mediaRecordOf(medium: SessionTransferMedium): MediaRecord {
  return {
    reference: medium.reference,
    kind: medium.kind,
    mimeType: medium.type,
    size: medium.bytes.byteLength,
    ...(medium.width === null ? {} : { width: medium.width }),
    ...(medium.height === null ? {} : { height: medium.height }),
    ...(medium.durationMs === null ? {} : { durationMs: medium.durationMs }),
    data: new Blob([medium.bytes], { type: medium.type }),
  };
}

/** Whether a stored file and an imported record are the same file, as the transaction compares them: fields and bytes. */
async function sameFile(stored: MediaRecord, imported: MediaRecord): Promise<boolean> {
  const fields = ["kind", "mimeType", "size", "width", "height", "durationMs"] as const;
  if (fields.some((field) => stored[field] !== imported[field])) return false;
  const [left, right] = await Promise.all([stored.data.arrayBuffer(), imported.data.arrayBuffer()]);
  const a = new Uint8Array(left);
  const b = new Uint8Array(right);
  return a.length === b.length && a.every((byte, index) => byte === b[index]);
}
