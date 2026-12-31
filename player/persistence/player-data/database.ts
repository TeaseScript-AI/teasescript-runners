import type { HistoryMarks } from "../../debug/debug-history-marks.js";
import type { PlayerEvent } from "../../runtime/runtime-adapter.js";
import type { RecordingLink } from "../debug-recording/recording-link.js";
import { endsSession } from "../kept-sessions.js";
import type { KeptSelection, MediaRecord, Receipt, ReceiptKind } from "./contract.js";
import {
  digestOf,
  type KeepCandidate,
  Refused,
  type StageCandidate,
  type ValueCandidate,
} from "./candidate.js";
import type { Backend, Key, Tx } from "./backend.js";
import type { StorageMove } from "../../../src/storage-slots.js";

/*
 * The parent's player data (docs/DATA-AND-API.md "The parent's port"): per player, Tease and room, the kept session,
 * saved values, files and receipts; per player and Tease, the owning tab's epoch. Each mutation is one transaction:
 * receipt looked up, epoch and dependencies compared, named files selected, rows written, receipt recorded. A refusal
 * writes nothing, so the earlier selection stands.
 */

/**
 * A Tease's room: the Playroom's, `normal`, or the Debug room's, `debug` (DEBUGGER.md "Debug room"), each with its own
 * kept session, saved values and files, under the Tease's one epoch.
 */
export type Room = "normal" | "debug";

/** Whose data a port reaches: the parent binds it from the host's launch and the room chosen, never from a message. */
export interface Scope {
  readonly player: string;
  readonly tease: string;
  readonly room: Room;
}

/** A frame lifetime: its id, which owns the files it staged, and the epoch its tab claimed for the Tease. */
export interface Lifetime {
  readonly id: string;
  readonly epoch: number;
}

/**
 * An import's authority over its target Tease: the epoch it found, which its commit compares as a frame's write does;
 * `ends` where it replaces what the tab's own tenure plays, whose epoch the commit then ends.
 */
export interface ImportTenure {
  readonly epoch: number;
  readonly ends: boolean;
}

interface Head {
  keptRevision: number;
  savedRevision: number;
}

/** A room's cut: its kept and saved revisions, which Debug on's copy binds (95473 on #6097). */
export interface Cut {
  readonly kept: number;
  readonly saved: number;
}
const sameCut = (head: Head, cut: Cut) =>
  head.keptRevision === cut.kept && head.savedRevision === cut.saved;

/** The channel each parent page tells of every commit to its database, which an open export of another hears. */
export const PLAYER_DATA_CHANNEL = "teasescript-player-data";

/** The revisions a review read, which its confirmed write compares: an import both, Clear the saved one. */
export interface Reviewed {
  readonly keptRevision: number;
  readonly savedRevision: number;
}

/** Clear's review: its revisions, and whether Continue was offered for the session selected when it read them. */
export interface ClearReviewed extends Reviewed {
  readonly continueOffered: boolean;
}

/** A Tease's whole data read at one commit: what an export holds. */
export interface ScopeCut extends Reviewed {
  readonly session: KeptSelection | null;
  readonly values: readonly (readonly [string, string])[];
  readonly files: readonly MediaRecord[];
}

/**
 * What an export's view was read at, which its every publication and hand-over compares whole (`handOverCatalogue`):
 * each Tease of the player in the room with a head, by Tease, with both revisions, and the shown Tease's epoch.
 */
export interface CatalogueStamp {
  readonly heads: ReadonlyMap<string, Reviewed>;
  readonly epoch: number;
}

/** An export's catalogue read at one commit: each Tease's cut, the shown one's with its session, and its stamp. */
export interface ExportCatalogue {
  readonly stamp: CatalogueStamp;
  readonly cuts: ReadonlyMap<string, ScopeCut>;
}

/**
 * What an import installs, checked before its transaction: the session to select (`null` for a saved-data import,
 * which ends the kept one), the values that replace the scope's, and the files with their bytes.
 */
export interface ImportCandidate {
  readonly keep: KeepCandidate | null;
  readonly values: readonly (readonly [string, string])[];
  readonly files: readonly StageCandidate[];
  readonly digest: string;
}

interface SessionRow {
  readonly identity: string;
  readonly save: string;
  readonly marks: HistoryMarks;
  readonly recording: RecordingLink | null;
  readonly eventCount: number;
  /** The last retained event's sequence; 0 with none. */
  readonly lastSequence: number;
  /** The selected save's next event sequence, which an append at the retained count may not go back below. */
  readonly next: number;
}

interface FileRow {
  /** The record without its bytes, which the `bytes` store keeps under the same key, so that listing reads no bytes. */
  readonly record: Omit<MediaRecord, "data">;
  /** The digest of the file's bytes, which a later stage of the same reference must repeat. */
  readonly contentDigest: string;
  /** Part of a selection (a keep or a saved value named it); else staged by `stagedBy`'s lifetime alone. */
  readonly selected: boolean;
  readonly stagedBy: string | null;
}

interface ReceiptRow {
  readonly receipt: Receipt;
  readonly digest: string;
}

/**
 * A Clear's owed deletion of the frame's recordings it marked (`debug-recording/owed-deletion.ts`), kept beside the
 * receipts under `OWED` and the Clear's id, written in the Clear's own commit with the saved revision it left; only the
 * frame's report that every recording it marked is gone removes it (#5456: 75415 point 2, 79223 F1).
 */
interface OwedRow {
  readonly owed: { readonly clearId: string; readonly revision: number };
}

/** The key part that sets an owed deletion apart from the receipts, whose ids are strings. */
const OWED = 0;

/** An owed deletion as the parent tells it: the Clear's id and the saved revision its commit left. */
export interface OwedDeletion {
  readonly clearId: string;
  readonly revision: number;
}

/** Thrown by Clear's transaction where the kept selection moved since its review: judged again, then retried. */
export class SelectionMoved extends Error {
  override readonly name = "SelectionMoved";
}

/**
 * Each store's rows: a scope's head, kept session, events by index, values by key, files by reference, each file's bytes
 * as an `ArrayBuffer` (as the Playroom's own store keeps them, `storableCapturedMedia`), receipts by id; a player's
 * Tease's current epoch, for both its rooms.
 */
export interface Rows {
  readonly heads: Head;
  readonly sessions: SessionRow;
  readonly events: string;
  readonly values: string;
  readonly files: FileRow;
  readonly bytes: ArrayBuffer;
  readonly receipts: ReceiptRow | OwedRow;
  readonly owners: number;
}

export const STORES: readonly (keyof Rows)[] = [
  "heads",
  "sessions",
  "events",
  "values",
  "files",
  "bytes",
  "receipts",
  "owners",
];

const prefix = (scope: Scope): Key => [scope.player, scope.tease, scope.room];
const ownerOf = (scope: Pick<Scope, "player" | "tease">): Key => [scope.player, scope.tease];
const LAST_INDEX = Number.MAX_SAFE_INTEGER;

/** The player data over `backend`, one transaction per operation. */
export class PlayerData {
  readonly #backend: Backend<Rows>;

  constructor(backend: Backend<Rows>) {
    this.#backend = backend;
  }

  /** Whether what it commits outlasts this page (`Backend.durable`). */
  get durable(): boolean {
    return this.#backend.durable;
  }

  /**
   * Claims the player's Tease for a new owner: its epoch is one above the last, and every mutation of an earlier epoch
   * is refused from this commit on (`superseded`).
   */
  claim(owner: Pick<Scope, "player" | "tease">): Promise<number> {
    return this.#backend.run(["owners"], "readwrite", async (tx) => {
      const epoch = ((await tx.get("owners", ownerOf(owner))) ?? 0) + 1;
      await tx.put("owners", ownerOf(owner), epoch);
      return epoch;
    });
  }

  /** The player's Tease's epoch now: 0 where no tab claimed it yet. */
  epoch(owner: Pick<Scope, "player" | "tease">): Promise<number> {
    return this.#backend.run(
      ["owners"],
      "readonly",
      async (tx) => (await tx.get("owners", ownerOf(owner))) ?? 0,
    );
  }

  /**
   * Calls `decide` with the Tease's epoch inside the transaction that read it, so that no commit (a claim, an import's
   * end of the epoch) orders between the read and what `decide` does; resolves with its answer.
   */
  atEpoch<T>(owner: Pick<Scope, "player" | "tease">, decide: (epoch: number) => T): Promise<T> {
    return this.#backend.run(["owners"], "readonly", async (tx) =>
      decide((await tx.get("owners", ownerOf(owner))) ?? 0),
    );
  }

  /** The scope's kept session, or `null`, with the kept revision it is of. */
  readSession(
    scope: Scope,
  ): Promise<{ readonly selection: KeptSelection | null; readonly keptRevision: number }> {
    return this.#backend.run(["heads", "sessions", "events"], "readonly", async (tx) => {
      const { keptRevision } = (await tx.get("heads", prefix(scope))) ?? fresh();
      const session = await tx.get("sessions", prefix(scope));
      if (session === undefined) return { selection: null, keptRevision };
      const events = (
        await tx.entries("events", [...prefix(scope), 0], [...prefix(scope), LAST_INDEX])
      ).map(([, event]) => event);
      const selection: KeptSelection = {
        identity: session.identity,
        save: session.save,
        events,
        marks: {
          editedWhileDebugging: session.marks.editedWhileDebugging,
          rewoundWhileDebugging: session.marks.rewoundWhileDebugging,
        },
        recording: session.recording,
      };
      return { selection, keptRevision };
    });
  }

  /**
   * Commits `keep` for `lifetime`: a start replaces the selection from event 0; an append of the build `identity`, on
   * the selected kept revision as its base, replaces the retained events from `from`, at most their count, as a direct
   * Playroom's store does, its new events above the retained one before them and its save's next sequence above both.
   * The files it names are selected (`selectNamed`).
   */
  keep(
    scope: Scope,
    lifetime: Lifetime,
    operationId: string,
    identity: string,
    keep: KeepCandidate,
  ): Promise<Receipt> {
    return this.#mutate(scope, lifetime, "keep", operationId, keep.digest, async (tx, head) => {
      const key = prefix(scope);
      const session = await tx.get("sessions", key);
      let lastSequence = 0;
      if (keep.kind === "append") {
        if (keep.base !== head.keptRevision) throw new Refused("stale");
        if (session === undefined || keep.from > session.eventCount) throw new Refused("stale");
        if (session.identity !== identity) throw new Refused("wrongBuild");
        // The retained event before `from`, which the new ones follow.
        lastSequence =
          keep.from === session.eventCount
            ? session.lastSequence
            : keep.from === 0
              ? 0
              : sequenceOf(await tx.get("events", [...key, keep.from - 1]));
        if (keep.sequences !== null && keep.sequences.first <= lastSequence)
          throw new Refused("stale");
        if (lastSequence >= keep.next) throw new Refused("stale");
        // A save that continues the retained events may not go back behind the selected save's cursor.
        if (keep.from === session.eventCount && keep.next < session.next)
          throw new Refused("stale");
        if (keep.from < session.eventCount)
          await tx.deleteRange("events", [...key, keep.from], [...key, LAST_INDEX]);
      } else {
        if (keep.base !== null && keep.base !== head.keptRevision) throw new Refused("stale");
        await tx.deleteRange("events", [...key, 0], [...key, LAST_INDEX]);
      }
      await selectNamed(tx, scope, lifetime.id, keep.required, true);
      await selectNamed(tx, scope, lifetime.id, keep.named, false);
      for (const [index, event] of keep.events.entries())
        await tx.put("events", [...key, keep.from + index], event);
      const row: SessionRow = {
        identity: keep.identity ?? session!.identity,
        save: keep.save,
        marks: keep.marks,
        recording: keep.recording,
        eventCount: keep.from + keep.events.length,
        lastSequence: keep.sequences?.last ?? lastSequence,
        next: keep.next,
      };
      await tx.put("sessions", key, row);
      head.keptRevision += 1;
    });
  }

  /**
   * Copies `source`'s kept session, saved values and selected files with bytes over all `scope` kept, in one commit
   * under `lifetime`'s epoch (DEBUGGER.md "Debug room"): only while `expected` is `current`, both rooms at its cuts and a
   * session kept at the source (else `aborted` or `stale`, nothing touched; 95473 on #6097). With `expected` `null`, its
   * saved values and files alone, into a `scope` never written (else nothing).
   */
  copyInto(
    scope: Scope,
    source: Scope,
    lifetime: Pick<Lifetime, "epoch">,
    operationId: string,
    expected: {
      readonly source: Cut;
      readonly destination: Cut;
      readonly current: () => boolean;
    } | null,
  ): Promise<Receipt> {
    if (
      source.player !== scope.player ||
      source.tease !== scope.tease ||
      source.room === scope.room
    )
      throw new Error("A copy goes from one room of a Tease into its other room.");
    const cuts =
      expected === null
        ? null
        : [
            expected.source.kept,
            expected.source.saved,
            expected.destination.kept,
            expected.destination.saved,
          ];
    const digest = digestOf(["room.copy", source.room, cuts]);
    return this.#mutate(scope, lifetime, "room.copy", operationId, digest, async (tx, head) => {
      const from = prefix(source);
      const to = prefix(scope);
      if (expected === null && (head.keptRevision !== 0 || head.savedRevision !== 0)) return;
      if (expected !== null) {
        if (!expected.current()) throw new Refused("aborted");
        const at = (await tx.get("heads", from)) ?? fresh();
        if (
          !sameCut(at, expected.source) ||
          !sameCut(head, expected.destination) ||
          (await tx.get("sessions", from)) === undefined
        )
          throw new Refused("stale");
      }
      await tx.delete("sessions", to);
      await tx.deleteRange("events", [...to, 0], [...to, LAST_INDEX]);
      await tx.deleteRange("values", [...to, ""], [...to, []]);
      for (const [rowKey] of await tx.entries("files", [...to, ""], [...to, []])) {
        await tx.delete("files", rowKey);
        await tx.delete("bytes", rowKey);
      }
      const session = expected === null ? undefined : await tx.get("sessions", from);
      if (session !== undefined) {
        await tx.put("sessions", to, session);
        for (const [rowKey, event] of await tx.entries(
          "events",
          [...from, 0],
          [...from, LAST_INDEX],
        ))
          await tx.put("events", [...to, rowKey[3]!], event);
      }
      for (const [rowKey, text] of await tx.entries("values", [...from, ""], [...from, []]))
        await tx.put("values", [...to, rowKey[3]!], text);
      for (const [rowKey, row] of await tx.entries("files", [...from, ""], [...from, []])) {
        if (!row.selected) continue;
        const bytes = await tx.get("bytes", rowKey);
        if (bytes === undefined) throw new Error("A stored file has no bytes.");
        await tx.put("files", [...to, rowKey[3]!], { ...row, stagedBy: null });
        await tx.put("bytes", [...to, rowKey[3]!], bytes);
      }
      if (expected !== null) head.keptRevision += 1;
      head.savedRevision += 1;
    });
  }

  /**
   * Deletes the scope's kept session and its events, at the kept revision `expected` (else `stale`); its files stay for
   * the cleanup that reclaims them.
   */
  discard(
    scope: Scope,
    lifetime: Lifetime,
    operationId: string,
    digest: string,
    expected: number,
  ): Promise<Receipt> {
    return this.#mutate(
      scope,
      lifetime,
      "session.discard",
      operationId,
      digest,
      async (tx, head) => {
        if (head.keptRevision !== expected) throw new Refused("stale");
        const key = prefix(scope);
        await tx.delete("sessions", key);
        await tx.deleteRange("events", [...key, 0], [...key, LAST_INDEX]);
        head.keptRevision += 1;
      },
    );
  }

  /** The scope's revisions now, which a review of a Clear or an import reads. */
  revisions(scope: Scope): Promise<Reviewed> {
    return this.#backend.run(["heads"], "readonly", async (tx) => {
      const { keptRevision, savedRevision } = (await tx.get("heads", prefix(scope))) ?? fresh();
      return { keptRevision, savedRevision };
    });
  }

  /**
   * Runs `handOver` where `shown`'s catalogue is still at `stamp`, inside the one transaction that compares it, so that
   * no commit orders between the comparison and the hand-over's start; resolves whether it ran.
   */
  handOverCatalogue(shown: Scope, stamp: CatalogueStamp, handOver: () => void): Promise<boolean> {
    return this.#backend.run(["heads", "owners"], "readonly", async (tx) => {
      const now = await stampOf(tx, shown);
      const same =
        now.epoch === stamp.epoch &&
        now.heads.size === stamp.heads.size &&
        [...now.heads].every(([tease, at]) => {
          const read = stamp.heads.get(tease);
          return read?.keptRevision === at.keptRevision && read.savedRevision === at.savedRevision;
        });
      if (same) handOver();
      return same;
    });
  }

  /** `scope`'s revisions and how many values and files it keeps, read together: an import's review and the hallway's. */
  reviewOf(
    scope: Scope,
  ): Promise<{ readonly reviewed: Reviewed; readonly values: number; readonly files: number }> {
    return this.#backend.run(["heads", "values", "files"], "readonly", async (tx) => {
      const key = prefix(scope);
      const { keptRevision, savedRevision } = (await tx.get("heads", key)) ?? fresh();
      const values = (await tx.entries("values", [...key, ""], [...key, []])).length;
      const files = (await tx.entries("files", [...key, ""], [...key, []])).length;
      return { reviewed: { keptRevision, savedRevision }, values, files };
    });
  }

  /**
   * The export's catalogue at one commit (design round 2 on #5800): each Tease of `shown`'s player in its room with a
   * head, with its values and the files `named` gives, and `shown`, head or none, with its kept session too.
   */
  exportCatalogue(
    shown: Scope,
    named: (read: Pick<ScopeCut, "session" | "values">) => ReadonlySet<string>,
  ): Promise<ExportCatalogue> {
    return this.#backend.run([...CUT_STORES, "owners"], "readonly", async (tx) => {
      const stamp = await stampOf(tx, shown);
      const cuts = new Map<string, ScopeCut>();
      for (const tease of new Set([shown.tease, ...stamp.heads.keys()]))
        cuts.set(tease, await cutOf(tx, { ...shown, tease }, named, tease === shown.tease));
      return { stamp, cuts };
    });
  }

  /**
   * The scope's revisions and its selected session, whether its events end it, read at one commit: what Clear's review
   * judges Continue from (`clearReview`).
   */
  selectedForClear(
    scope: Scope,
  ): Promise<{
    readonly reviewed: Reviewed;
    readonly session: {
      readonly identity: string;
      readonly save: string;
      readonly ended: boolean;
    } | null;
  }> {
    return this.#backend.run(["heads", "sessions", "events"], "readonly", async (tx) => {
      const key = prefix(scope);
      const { keptRevision, savedRevision } = (await tx.get("heads", key)) ?? fresh();
      const session = await tx.get("sessions", key);
      return {
        reviewed: { keptRevision, savedRevision },
        session:
          session === undefined
            ? null
            : {
                identity: session.identity,
                save: session.save,
                ended: await endedByEvents(tx, key, session),
              },
      };
    });
  }

  /**
   * Clears the scope's saved values at the saved revision reviewed (else `stale`) where no Continue was offered (else
   * `unavailable`); a kept selection moved since throws `SelectionMoved` (`clearConfirmed`). The checkpoint, events and
   * files stay; an `owes` mark is written in the same commit. With `session` (97821 on #6097): at both revisions
   * reviewed (else `stale`), Continue offered or not, the session, events, values and files go, and nothing is marked.
   */
  clear(
    scope: Scope,
    lifetime: Lifetime,
    operationId: string,
    digest: string,
    reviewed: ClearReviewed,
    owes: boolean,
    session = false,
  ): Promise<Receipt> {
    return this.#mutate(scope, lifetime, "saved.clear", operationId, digest, async (tx, head) => {
      const key = prefix(scope);
      if (session) {
        if (
          head.keptRevision !== reviewed.keptRevision ||
          head.savedRevision !== reviewed.savedRevision
        )
          throw new Refused("stale");
        await tx.delete("sessions", key);
        await tx.deleteRange("events", [...key, 0], [...key, LAST_INDEX]);
        await tx.deleteRange("values", [...key, ""], [...key, []]);
        for (const [rowKey] of await tx.entries("files", [...key, ""], [...key, []])) {
          await tx.delete("files", rowKey);
          await tx.delete("bytes", rowKey);
        }
        head.keptRevision += 1;
        head.savedRevision += 1;
        return;
      }
      if (head.savedRevision !== reviewed.savedRevision) throw new Refused("stale");
      if (head.keptRevision !== reviewed.keptRevision) throw new SelectionMoved();
      if (reviewed.continueOffered) throw new Refused("unavailable");
      await tx.deleteRange("values", [...key, ""], [...key, []]);
      head.savedRevision += 1;
      if (owes)
        await tx.put("receipts", [...key, OWED, operationId], {
          owed: { clearId: operationId, revision: head.savedRevision },
        } satisfies OwedRow);
    });
  }

  /** The scope's owed deletions, each Clear's whose recordings are not yet all gone, in key order. */
  owedDeletions(scope: Scope): Promise<readonly OwedDeletion[]> {
    return this.#backend.run(["receipts"], "readonly", async (tx) => {
      const key = prefix(scope);
      return (await tx.entries("receipts", [...key, OWED], [...key, OWED, []])).flatMap(
        ([, row]) => ("owed" in row ? [row.owed] : []),
      );
    });
  }

  /** Takes down the mark of Clear `clearId` at `revision`, whose recordings are gone; every other mark stays. */
  deletionDone(
    scope: Scope,
    lifetime: Lifetime,
    operationId: string,
    digest: string,
    clearId: string,
    revision: number,
  ): Promise<Receipt> {
    return this.#mutate(scope, lifetime, "deletion.done", operationId, digest, async (tx) => {
      const key = [...prefix(scope), OWED, clearId];
      const found = await tx.get("receipts", key);
      if (found !== undefined && "owed" in found && found.owed.revision === revision)
        await tx.delete("receipts", key);
    });
  }

  /**
   * The scope's session, values and selected files with their bytes, read in one transaction; with `named`, only the
   * files it names from the session and values read, so that an export reads no bytes it does not carry; without
   * `withSession`, no session or event either (`session` is then `null`).
   */
  exportCut(
    scope: Scope,
    named?: (read: Pick<ScopeCut, "session" | "values">) => ReadonlySet<string>,
    withSession = true,
  ): Promise<ScopeCut> {
    return this.#backend.run(CUT_STORES, "readonly", (tx) => cutOf(tx, scope, named, withSession));
  }

  /**
   * Installs `candidate` where the revisions are the ones its review read (else `stale`): its files stored and
   * selected, one of other contents under a reference refused (`identityConflict`); the values replaced; its session
   * selected from event 0, or the kept one ended for a saved-data import. Both revisions advance. Under `tenure`, the
   * epoch it found (else `superseded`), which the same commit ends where `tenure.ends`.
   */
  importCut(
    scope: Scope,
    tenure: ImportTenure,
    operationId: string,
    candidate: ImportCandidate,
    reviewed: Reviewed,
  ): Promise<Receipt> {
    return this.#mutate(
      scope,
      tenure,
      "saved.import",
      operationId,
      candidate.digest,
      async (tx, head) => {
        if (
          head.keptRevision !== reviewed.keptRevision ||
          head.savedRevision !== reviewed.savedRevision
        )
          throw new Refused("stale");
        if (tenure.ends) await tx.put("owners", ownerOf(scope), tenure.epoch + 1);
        const key = prefix(scope);
        for (const file of candidate.files) {
          const fileKey = [...key, file.record.reference];
          const found = await tx.get("files", fileKey);
          if (found !== undefined) {
            if (found.contentDigest !== file.contentDigest || !sameEntry(found.record, file.record))
              throw new Refused("identityConflict");
            await tx.put("files", fileKey, { ...found, selected: true, stagedBy: null });
            continue;
          }
          const row: FileRow = {
            record: file.record,
            contentDigest: file.contentDigest,
            selected: true,
            stagedBy: null,
          };
          await tx.put("files", fileKey, row);
          await tx.put("bytes", fileKey, file.bytes);
        }
        await tx.deleteRange("values", [...key, ""], [...key, []]);
        for (const [valueKey, text] of candidate.values)
          await tx.put("values", [...key, valueKey], text);
        await tx.deleteRange("events", [...key, 0], [...key, LAST_INDEX]);
        const { keep } = candidate;
        if (keep === null) await tx.delete("sessions", key);
        else {
          for (const reference of keep.required) {
            const row = await tx.get("files", [...key, reference]);
            if (row === undefined || !row.selected) throw new Refused("missingFile");
          }
          for (const [index, event] of keep.events.entries())
            await tx.put("events", [...key, index], event);
          const row: SessionRow = {
            identity: keep.identity!,
            save: keep.save,
            marks: keep.marks,
            recording: keep.recording,
            eventCount: keep.events.length,
            lastSequence: keep.sequences?.last ?? 0,
            next: keep.next,
          };
          await tx.put("sessions", key, row);
        }
        head.keptRevision += 1;
        head.savedRevision += 1;
      },
    );
  }

  /**
   * The scope's saved values in key order, its saved revision, and the files that belong to `lifetime` (`owns`).
   */
  readValues(
    scope: Scope,
    lifetime: string,
  ): Promise<{
    readonly entries: readonly (readonly [string, string])[];
    readonly savedRevision: number;
    readonly files: readonly string[];
  }> {
    return this.#backend.run(["heads", "values", "files"], "readonly", async (tx) => {
      const key = prefix(scope);
      const head = (await tx.get("heads", key)) ?? fresh();
      const rows = await tx.entries("values", [...key, ""], [...key, []]);
      const files = await tx.entries("files", [...key, ""], [...key, []]);
      return {
        entries: rows.map(([rowKey, text]) => [String(rowKey[3]), text] as const),
        savedRevision: head.savedRevision,
        files: files.filter(([, row]) => owns(row, lifetime)).map(([rowKey]) => String(rowKey[3])),
      };
    });
  }

  /**
   * Writes or deletes one saved value and takes the other rows of its key away; the files the frame staged for it must
   * be stored, and they and the other stored files it names are selected (`selectNamed`).
   */
  writeValue(
    scope: Scope,
    lifetime: Lifetime,
    operationId: string,
    write: ValueCandidate,
  ): Promise<Receipt> {
    return this.#mutate(
      scope,
      lifetime,
      "values.write",
      operationId,
      write.digest,
      async (tx, head) => {
        await selectNamed(tx, scope, lifetime.id, write.required, true);
        await selectNamed(tx, scope, lifetime.id, write.named, false);
        const key = [...prefix(scope), write.key];
        if (write.value === null) await tx.delete("values", key);
        else await tx.put("values", key, write.value);
        for (const other of write.others) await tx.delete("values", [...prefix(scope), other]);
        head.savedRevision += 1;
      },
    );
  }

  /** Does `moves` in order (`ScriptStorageProvider.move`); the files that the values name stay as they are. */
  moveValues(
    scope: Scope,
    lifetime: Lifetime,
    operationId: string,
    moves: readonly StorageMove[],
  ): Promise<Receipt> {
    return this.#mutate(
      scope,
      lifetime,
      "values.move",
      operationId,
      digestOf(["values.move", moves.map(({ from, to }) => [from, to])]),
      async (tx, head) => {
        const key = prefix(scope);
        // (all rows at once: one after the other, each round trip would keep the session's first save waiting)
        const texts = await Promise.all(moves.map(({ from }) => tx.get("values", [...key, from])));
        await Promise.all(
          moves.flatMap(({ from, to }, at) => {
            const text = texts[at];
            return text === undefined
              ? []
              : [tx.put("values", [...key, to], text), tx.delete("values", [...key, from])];
          }),
        );
        head.savedRevision += 1;
      },
    );
  }

  /** A file of the scope that belongs to `lifetime` (`owns`), or `null`. */
  readFile(scope: Scope, lifetime: string, reference: string): Promise<MediaRecord | null> {
    return this.#backend.run(["files", "bytes"], "readonly", async (tx) => {
      const key = [...prefix(scope), reference];
      const row = await tx.get("files", key);
      if (row === undefined || !owns(row, lifetime)) return null;
      const bytes = await tx.get("bytes", key);
      if (bytes === undefined) throw new Error("A stored file has no bytes.");
      return { ...row.record, data: new Blob([bytes], { type: row.record.mimeType }) };
    });
  }

  /**
   * Stages a file for `lifetime`, insert-only: under its reference other contents refuse (`identityConflict`); the
   * same contents stand as they are where selected, and else become this lifetime's staged file.
   */
  stage(
    scope: Scope,
    lifetime: Lifetime,
    operationId: string,
    file: StageCandidate,
  ): Promise<Receipt> {
    return this.#mutate(scope, lifetime, "media.stage", operationId, file.digest, async (tx) => {
      const key = [...prefix(scope), file.record.reference];
      const found = await tx.get("files", key);
      if (found !== undefined) {
        if (found.contentDigest !== file.contentDigest || !sameEntry(found.record, file.record))
          throw new Refused("identityConflict");
        if (!found.selected) await tx.put("files", key, { ...found, stagedBy: lifetime.id });
        return;
      }
      const row: FileRow = {
        record: file.record,
        contentDigest: file.contentDigest,
        selected: false,
        stagedBy: lifetime.id,
      };
      await tx.put("files", key, row);
      await tx.put("bytes", key, file.bytes);
    });
  }

  /** Deletes a file `lifetime` staged and no selection took. */
  release(
    scope: Scope,
    lifetime: Lifetime,
    operationId: string,
    reference: string,
    digest: string,
  ): Promise<Receipt> {
    return this.#mutate(scope, lifetime, "media.release", operationId, digest, async (tx) => {
      const key = [...prefix(scope), reference];
      const found = await tx.get("files", key);
      if (found === undefined || found.selected || found.stagedBy !== lifetime.id)
        throw new Refused("stale");
      await tx.delete("files", key);
      await tx.delete("bytes", key);
    });
  }

  /**
   * One mutation's transaction: an exact retry of a committed operation answers its first receipt and writes nothing;
   * the same id with other contents refuses. Else a lifetime whose epoch is no longer the Tease's is refused
   * (`superseded`), and `apply` compares, checks and writes, and the receipt is recorded with the revisions it left.
   */
  #mutate(
    scope: Scope,
    lifetime: Pick<Lifetime, "epoch">,
    kind: ReceiptKind,
    operationId: string,
    digest: string,
    apply: (tx: Tx<Rows>, head: Head) => Promise<void>,
  ): Promise<Receipt> {
    return this.#backend.run(STORES, "readwrite", async (tx) => {
      const key = prefix(scope);
      const done = await tx.get("receipts", [...key, operationId]);
      if (done !== undefined) {
        if (!("receipt" in done) || done.digest !== digest || done.receipt.kind !== kind)
          throw new Refused("identityConflict");
        return done.receipt;
      }
      if (((await tx.get("owners", ownerOf(scope))) ?? 0) !== lifetime.epoch)
        throw new Refused("superseded");
      const head = { ...((await tx.get("heads", key)) ?? fresh()) };
      await apply(tx, head);
      await tx.put("heads", key, head);
      const receipt: Receipt = {
        operationId,
        kind,
        keptRevision: head.keptRevision,
        savedRevision: head.savedRevision,
      };
      await tx.put("receipts", [...key, operationId], { receipt, digest } satisfies ReceiptRow);
      return receipt;
    });
  }
}

const fresh = (): Head => ({ keptRevision: 0, savedRevision: 0 });

/** A retained event's sequence: its text is what a keep's check admitted (`sessionEvents`). */
function sequenceOf(event: string | undefined): number {
  const parsed: unknown = event === undefined ? null : JSON.parse(event);
  const sequence =
    typeof parsed === "object" && parsed !== null && "sequence" in parsed ? parsed.sequence : null;
  if (typeof sequence !== "number") throw new Error("A retained event has no sequence.");
  return sequence;
}

/** Whether a file belongs to `lifetime`: selected, which every lifetime of the scope may read, or staged by it. */
const owns = (row: FileRow, lifetime: string) => row.selected || row.stagedBy === lifetime;

const CUT_STORES = ["heads", "sessions", "events", "values", "files", "bytes"] as const;

/** `scope`'s cut in `tx` (`PlayerData.exportCut`). */
async function cutOf(
  tx: Tx<Rows>,
  scope: Scope,
  named: ((read: Pick<ScopeCut, "session" | "values">) => ReadonlySet<string>) | undefined,
  withSession: boolean,
): Promise<ScopeCut> {
  const key = prefix(scope);
  const { keptRevision, savedRevision } = (await tx.get("heads", key)) ?? fresh();
  const session = withSession ? await tx.get("sessions", key) : undefined;
  const events =
    session === undefined
      ? []
      : (await tx.entries("events", [...key, 0], [...key, LAST_INDEX])).map(([, event]) => event);
  const values = (await tx.entries("values", [...key, ""], [...key, []])).map(
    ([rowKey, text]) => [String(rowKey[3]), text] as const,
  );
  const selection: KeptSelection | null =
    session === undefined
      ? null
      : {
          identity: session.identity,
          save: session.save,
          events,
          marks: session.marks,
          recording: session.recording,
        };
  const rows: (readonly [Key, FileRow])[] =
    named === undefined
      ? await tx.entries("files", [...key, ""], [...key, []])
      : (
          await Promise.all(
            [...named({ session: selection, values })].map(async (reference) => {
              const rowKey = [...key, reference];
              const row = await tx.get("files", rowKey);
              return row === undefined ? null : ([rowKey, row] as const);
            }),
          )
        ).filter((found) => found !== null);
  const files: MediaRecord[] = [];
  for (const [rowKey, row] of rows) {
    if (!row.selected) continue;
    const bytes = await tx.get("bytes", rowKey);
    if (bytes === undefined) throw new Error("A stored file has no bytes.");
    files.push({ ...row.record, data: new Blob([bytes], { type: row.record.mimeType }) });
  }
  return { keptRevision, savedRevision, session: selection, values, files };
}

/** `shown`'s catalogue stamp in `tx` (`CatalogueStamp`). */
async function stampOf(tx: Tx<Rows>, shown: Scope): Promise<CatalogueStamp> {
  const heads = new Map<string, Reviewed>();
  for (const [key, head] of await tx.entries("heads", [shown.player], [shown.player, []]))
    if (key[2] === shown.room)
      heads.set(String(key[1]), {
        keptRevision: head.keptRevision,
        savedRevision: head.savedRevision,
      });
  return { heads, epoch: (await tx.get("owners", ownerOf(shown))) ?? 0 };
}

/**
 * Whether `session` has ended, read from its last retained event alone: the engine publishes an ending event last
 * (`haltSession`, `failSession` in `src/runtime/operations/session-end.ts`), and an import with one anywhere in its list
 * is refused before it reaches the database (`reviewedSession` in `parent-transfers.ts`).
 */
async function endedByEvents(tx: Tx<Rows>, key: Key, session: SessionRow): Promise<boolean> {
  if (session.eventCount === 0) return false;
  const last = await tx.get("events", [...key, session.eventCount - 1]);
  // EVIDENCE: validation: a retained event's text is one a keep's check admitted as an interpreter event (`sessionEvents`).
  return last !== undefined && endsSession(JSON.parse(last) as PlayerEvent);
}

/**
 * Selects each stored file `named` gives: one staged by another lifetime is `missingFile`, and so is one not stored
 * where `required`; else a reference with no file stored is text, as a script may write one.
 */
async function selectNamed(
  tx: Tx<Rows>,
  scope: Scope,
  lifetime: string,
  named: readonly string[],
  required: boolean,
): Promise<void> {
  for (const reference of named) {
    const key = [...prefix(scope), reference];
    const row = await tx.get("files", key);
    if (row === undefined ? required : !owns(row, lifetime)) throw new Refused("missingFile");
    if (row === undefined) continue;
    if (!row.selected) await tx.put("files", key, { ...row, selected: true, stagedBy: null });
  }
}

function sameEntry(a: Omit<MediaRecord, "data">, b: Omit<MediaRecord, "data">): boolean {
  const fields = [
    "reference",
    "kind",
    "mimeType",
    "size",
    "width",
    "height",
    "durationMs",
  ] as const;
  return fields.every((field) => a[field] === b[field]);
}
