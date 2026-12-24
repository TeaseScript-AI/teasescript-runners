import type { BuildIdentity } from "../../engine-bridge/protocol.js";
import { textSha256 } from "../../../src/text-hash.js";
import { isRecord } from "../../../src/values/records.js";
import { count, type RecordingLink } from "./recording-link.js";
import type { HeldText, ThinnedRow } from "./held-text.js";
import {
  chained,
  chainedUnits,
  type JournalHead,
  type RecordingRows,
  type WireRow,
} from "./recording-journal.js";

/**
 * Debug's recordings in this browser (#3040, docs/DEBUGGER.md "Recording"): each in an IndexedDB database of its own,
 * `teasescript-recording-`, its script's key and a UUID, whose Web Lock of the same name its page holds while it uses
 * it. Deleting a database gives its room back at once, where deleting rows does not (#3040 comment 68192).
 */
const PREFIX = "teasescript-recording-";
/** The version of a recording's database; other stores or rows take the next number. */
const RECORDING_DATABASE_VERSION = 1;
const ROWS = "wire";
const HEAD = "head";
// The key, in the head's store, of the journal's end after the last batch committed (`JournalHead`).
const END = "end";

/** What recordings need of the browser. */
export interface RecordingEnvironment {
  readonly factory: IDBFactory;
  readonly locks: LockManager;
  readonly uuid: () => string;
  /** SHA-256 of `text`'s UTF-8, in lowercase hexadecimal. */
  readonly digest: (text: string) => Promise<string>;
}

/** The browser's, or `null` without IndexedDB, Web Locks or the browser's crypto. */
export function browserRecordingEnvironment(): RecordingEnvironment | null {
  const { indexedDB, navigator, crypto } = globalThis;
  if (indexedDB === undefined || navigator?.locks === undefined || crypto?.subtle === undefined)
    return null;
  return {
    factory: indexedDB,
    locks: navigator.locks,
    uuid: () => crypto.randomUUID(),
    digest: async (text) =>
      [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)))]
        .map((byte) => byte.toString(16).padStart(2, "0"))
        .join(""),
  };
}

/**
 * The start of the names of the script `scope`'s recordings: an opaque, stable key, so that a Clear finds them by name
 * (design round 6, #3040 comment 68207).
 */
export async function scriptNames(env: RecordingEnvironment, scope: string): Promise<string> {
  return `${PREFIX}${(await env.digest(scope)).slice(0, 32)}-`;
}

/** The lock that orders a script's new recordings against its Clear; no database has its name. */
const scriptLock = (names: string) => `${names}lock`;

/** Runs `work` under the lock that orders the script's new recordings (`names`, `scriptNames`) against its Clear. */
export async function inScriptOrder<T>(
  env: RecordingEnvironment,
  names: string,
  work: () => Promise<T>,
): Promise<T> {
  return await env.locks.request(scriptLock(names), work);
}

/**
 * Runs `work` on the head store of recording `name` in one transaction of `mode`, whose writes are on disk once it
 * settles; resolves with what `work`'s request read, or `null` where no such recording exists. Rejects where the
 * recording could not be opened, read or written.
 */
export function inRecordingHead<T>(
  factory: IDBFactory,
  name: string,
  mode: IDBTransactionMode,
  work: (store: IDBObjectStore) => IDBRequest<T> | null,
): Promise<{ readonly result: T | undefined } | null> {
  return new Promise((resolve, reject) => {
    let missing = false;
    const opening = factory.open(name, RECORDING_DATABASE_VERSION);
    // An upgrade means there is no such database: the abort leaves none.
    opening.onupgradeneeded = () => {
      missing = true;
      opening.transaction?.abort();
    };
    opening.onerror = () =>
      missing
        ? resolve(null)
        : reject(asError(opening.error ?? new Error(`${name} could not be opened.`)));
    opening.onsuccess = () => {
      const db = opening.result;
      try {
        const transaction = db.transaction(HEAD, mode, { durability: "strict" });
        const request = work(transaction.objectStore(HEAD));
        transaction.oncomplete = () => {
          db.close();
          resolve({ result: request?.result });
        };
        transaction.onabort = () => {
          db.close();
          reject(asError(transaction.error ?? new Error(`${name}'s head was not written.`)));
        };
      } catch (error) {
        db.close();
        reject(asError(error));
      }
    };
  });
}

/**
 * Opens database `name`, created by this request with its stores and its head `head` in the one upgrade transaction.
 * One that exists already is refused and left as it is; so is an upgrade that starts once `expired()` says the opening's
 * deadline passed, which then rolls back before its head.
 */
function openNew(
  factory: IDBFactory,
  name: string,
  head: RecordingHead,
  expired: () => boolean,
): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    let created = false;
    const opening = factory.open(name, RECORDING_DATABASE_VERSION);
    opening.onupgradeneeded = (event) => {
      const upgrade = opening.transaction;
      if (upgrade === null) return;
      if (event.oldVersion !== 0 || expired()) return upgrade.abort();
      opening.result.createObjectStore(ROWS, { keyPath: "ordinal" });
      const heads = opening.result.createObjectStore(HEAD);
      heads.put(head, HEAD);
      heads.put(emptyEnd(head), END);
      created = true;
    };
    opening.onsuccess = () => {
      if (created) return resolve(opening.result);
      opening.result.close();
      reject(new Error(`${name} exists already.`));
    };
    opening.onerror = () => reject(opening.error ?? new Error(`${name} could not be opened.`));
  });
}

/**
 * One read-only transaction of `db` on `stores`, whose requests `make` makes, returning how to read their results:
 * settles with those results once the transaction completed. Once `signal` aborts it starts none, or aborts the one
 * under way and rejects only once that one ended. The one way a recording is read (#3040 comment 82793).
 */
function readTransaction<T>(
  db: IDBDatabase,
  stores: string,
  make: (transaction: IDBTransaction) => () => T,
  signal?: AbortSignal,
): Promise<T> {
  return new Promise((resolve, reject) => {
    const ended = () => new Error(`The read of ${db.name} was ended.`);
    if (signal?.aborted === true) return reject(ended());
    let transaction: IDBTransaction;
    let results: () => T;
    try {
      transaction = db.transaction(stores, "readonly");
      results = make(transaction);
    } catch (error) {
      return reject(asError(error));
    }
    const abort = () => {
      try {
        transaction.abort();
      } catch {
        // Committing already: its end reports it.
      }
    };
    signal?.addEventListener("abort", abort, { once: true });
    transaction.oncomplete = () => {
      signal?.removeEventListener("abort", abort);
      if (signal?.aborted === true) reject(ended());
      else resolve(results());
    };
    transaction.onabort = () => {
      signal?.removeEventListener("abort", abort);
      reject(signal?.aborted === true ? ended() : asError(transaction.error ?? "aborted"));
    };
  });
}

/**
 * Opens database `name` where it exists, never creating it, and reads its head and its journal's end in one transaction
 * (`readTransaction`, with `signal`); closes it where that read fails or is ended.
 */
function openExisting(
  factory: IDBFactory,
  name: string,
  signal?: AbortSignal,
): Promise<{ readonly db: IDBDatabase; readonly head: unknown; readonly end: unknown }> {
  return new Promise((resolve, reject) => {
    const opening = factory.open(name, RECORDING_DATABASE_VERSION);
    // An upgrade means there is no such database: the abort leaves none.
    opening.onupgradeneeded = () => opening.transaction?.abort();
    opening.onsuccess = () => {
      const db = opening.result;
      readTransaction(
        db,
        HEAD,
        (transaction) => {
          const heads = transaction.objectStore(HEAD);
          const head = heads.get(HEAD);
          const end = heads.get(END);
          return () => ({ head: head.result, end: end.result });
        },
        signal,
      ).then(
        ({ head, end }) => resolve({ db, head, end }),
        (error: unknown) => {
          db.close();
          reject(asError(error ?? new Error(`${name}'s head could not be read.`)));
        },
      );
    };
    opening.onerror = () => reject(opening.error ?? new Error(`${name} could not be opened.`));
  });
}

/**
 * The journal's end `end` of a recording whose head is `head`, where that head is this writer's for the script `scope`
 * made by `build` (`recordingHead`); else `null`.
 */
function journalHead(
  head: unknown,
  end: unknown,
  scope: string,
  build: BuildIdentity,
): JournalHead | null {
  const expected = recordingHead(scope, build);
  if (!isRecord(end) || JSON.stringify(head) !== JSON.stringify(expected)) return null;
  const { ordinal, prefix, units, stopped } = end;
  return count(ordinal) &&
    count(units) &&
    typeof prefix === "string" &&
    (ordinal === 0 ? prefix === seedOf(expected) : /^[0-9a-f]{64}$/u.test(prefix)) &&
    typeof stopped === "boolean"
    ? { ordinal, prefix, units, stopped }
    : null;
}

/** The rolling digest a recording with head `head` starts from: the hash of its JSON (`RecordingJournal`). */
function seedOf(head: RecordingHead): string {
  return textSha256(JSON.stringify(head));
}

/** The journal's end of a recording with head `head` before its first row. */
function emptyEnd(head: RecordingHead): JournalHead {
  return { ordinal: 0, prefix: seedOf(head), units: 0, stopped: false };
}

/** How a deletion ended: the database is gone, or it was not deleted. */
type Deletion = "deleted" | "failed";

/**
 * Deletes database `name`; settles once the deletion did or failed, which is reported here. `blocked` is told when
 * another connection keeps it open, which the deletion then waits for.
 */
function remove(factory: IDBFactory, name: string, blocked: () => void): Promise<Deletion> {
  return new Promise((resolve) => {
    const failed = (error: unknown) => {
      console.error(`[playroom] the recording ${name} could not be deleted`, error);
      resolve("failed");
    };
    try {
      const deleting = factory.deleteDatabase(name);
      deleting.onsuccess = () => resolve("deleted");
      deleting.onerror = () => failed(deleting.error);
      deleting.onblocked = blocked;
    } catch (error) {
      failed(error);
    }
  });
}

/** How a held recording ended: deleted, its deletion refused, or let go whole. */
type RecordingEnd = Deletion | "released";

/** A recording this page holds: its rows' storage, and its end, which the first of `release` and `discard` makes. */
export interface HeldRecording extends RecordingRows {
  readonly name: string;
  /** Its UUID, which a keep names (design round 6, #3040 comment 68207). */
  readonly uuid: string;
  /** Its journal's end as it was opened: the empty one for a new recording. */
  readonly head: JournalHead;
  /** The rolling digest its rows start from (`seedOf` its head). */
  readonly seed: string;
  /** Its rows from ordinal `from` through `through`, as written. */
  rows(from: number, through: number): Promise<readonly unknown[]>;
  /** Closes it and lets its lock go; resolves once the lock is free. It stays in the browser until a sweep. */
  release(): Promise<void>;
  /**
   * Closes it and attempts to delete it under its lock, which goes once the attempt settled; resolves once the lock is
   * free, with how it ended: deleted, its deletion refused, or `released` where a release came first.
   */
  discard(): Promise<RecordingEnd>;
}

/**
 * A recording's head (`recordingHead`), which its journal's rolling digest starts from (`RecordingJournal`).
 */
export interface RecordingHead {
  readonly format: 1;
  readonly scope: string;
  readonly build: BuildIdentity;
}

/** The head of a recording of the script `scope`, made by `build`, in this writer's format. */
export function recordingHead(scope: string, build: BuildIdentity): RecordingHead {
  return { format: 1, scope, build };
}

/**
 * Creates and holds a recording of the script `scope` by `build`, its head naming both (`recordingHead`); `existing`
 * opens that UUID's, refused where held elsewhere, gone, or of another script or build. The script's lock orders either
 * against its Clear until opened or `deadline` ms passed, checked at each step (docs/DEBUGGER.md "Recording", #5423).
 * `lost`: closed by the browser or another connection's request. `named`: a new one's UUID, else a fresh one.
 */
export async function createRecording(
  env: RecordingEnvironment,
  scope: string,
  build: BuildIdentity,
  deadline: number,
  lost: () => void,
  existing?: string,
  named?: string,
): Promise<HeldRecording> {
  const names = await scriptNames(env, scope);
  const uuid = existing ?? named ?? env.uuid();
  const name = names + uuid;
  let release!: () => void;
  let released = false;
  let acquired!: (held: boolean) => void;
  const holding = new Promise<boolean>((resolve) => (acquired = resolve));
  const freed = env.locks.request(name, { ifAvailable: true }, (lock) => {
    acquired(lock !== null);
    return lock === null ? null : new Promise<void>((resolve) => (release = resolve));
  });
  // A browser can refuse the request itself, which then settles only `freed`.
  if (!(await Promise.race([holding, freed.then(() => false)])))
    throw new Error(`The recording's lock is held: ${name}.`);
  // A hold that ends before the page let it go was taken from it.
  void freed.then(
    () => released || lost(),
    () => released || lost(),
  );
  const letGo = () => {
    released = true;
    release();
  };
  const expiry = new AbortController();
  const ended = new Promise<void>((resolve) =>
    expiry.signal.addEventListener("abort", () => resolve()),
  );
  const expired = ended.then(() => {
    throw new Error(`A new recording did not open within ${deadline} ms.`);
  });
  const until = performance.now() + deadline;
  // Whether the deadline passed; the first check that finds it so ends the opening. The timer is one of these checks.
  const late = () => {
    if (!expiry.signal.aborted && performance.now() >= until) expiry.abort();
    return expiry.signal.aborted;
  };
  let timer = setTimeout(function tick() {
    if (!late()) timer = setTimeout(tick, until - performance.now());
  }, deadline);
  const opened = new Promise<{
    readonly db: IDBDatabase;
    readonly head: unknown;
    readonly end: unknown;
  }>((resolve, reject) => {
    // A request the deadline ends before its grant rejects; a grant after it opens nothing. Once granted, the
    // script's lock goes when the database opened or at the deadline as this page runs, and a late attempt goes on
    // under the recording's lock.
    env.locks
      .request(scriptLock(names), { signal: expiry.signal }, () => {
        if (late()) return reject(new Error("A new recording's turn came after its deadline."));
        const opening =
          existing === undefined
            ? openNew(env.factory, name, recordingHead(scope, build), late).then((db) => ({
                db,
                head: null,
                end: null,
              }))
            : openExisting(env.factory, name);
        opening.then(resolve, reject);
        return Promise.race([opening.then(noop, noop), ended]);
      })
      .catch(reject);
  }).then((opening) => {
    // Too late: the deletion of the database this attempt created is tried under the recording's lock, which goes once
    // that deletion settled; an existing one is left as it is.
    if (!late()) return opening;
    opening.db.close();
    if (existing === undefined) void remove(env.factory, name, () => {}).finally(letGo);
    else letGo();
    return null;
  });
  let opening: { readonly db: IDBDatabase; readonly head: unknown; readonly end: unknown } | null;
  try {
    opening = await Promise.race([opened, expired]);
  } catch (error) {
    if (!expiry.signal.aborted) letGo();
    // An expired open lets its lock go once the late attempt settles.
    else void opened.catch(letGo);
    throw error;
  } finally {
    clearTimeout(timer);
  }
  if (opening === null) throw new Error("A recording opened after its deadline.");
  const connection = opening.db;
  const head =
    existing === undefined
      ? emptyEnd(recordingHead(scope, build))
      : journalHead(opening.head, opening.end, scope, build);
  if (head === null) {
    connection.close();
    letGo();
    throw new Error(`The recording's head is not one of this script and build: ${name}.`);
  }
  connection.onversionchange = () => {
    connection.close();
    lost();
  };
  connection.onclose = lost;
  let closing: Promise<RecordingEnd> | null = null;
  const end = (deleted: boolean) =>
    (closing ??= (async (): Promise<RecordingEnd> => {
      connection.onversionchange = connection.onclose = null;
      connection.close();
      const ended = deleted ? await remove(env.factory, name, () => {}) : "released";
      letGo();
      await freed.catch(() => {});
      return ended;
    })());
  return {
    name,
    uuid,
    head,
    seed: seedOf(recordingHead(scope, build)),
    add: (rows, after, thinned = []) => write(connection, rows, after, thinned),
    rows: (from, through) => read(connection, from, through),
    release: () => end(false).then(noop),
    discard: () => end(true),
  };
}

/** The rows of `db` from ordinal `from` through `through`, as read: external data. */
function read(db: IDBDatabase, from: number, through: number): Promise<readonly unknown[]> {
  return readTransaction(db, ROWS, (transaction) => {
    const reading = transaction.objectStore(ROWS).getAll(IDBKeyRange.bound(from, through));
    return () => reading.result;
  });
}

/** How many rows a lease reads in one transaction (`readCommitted`). */
const LEASE_BATCH = 1024;

/**
 * Recording `name`'s head and rows 1 through `through`, as read, under the page's hold (a lease, #3040 design round 11):
 * opened where it exists only, one read-only transaction per batch, closed before it resolves. Once `signal` aborts, or
 * another connection asks to delete or upgrade it, no later transaction starts, and once the one under way ended the
 * connection closes and it rejects; so it does where the journal's end is before `through`.
 */
export async function readCommitted(
  factory: IDBFactory,
  name: string,
  through: number,
  signal: AbortSignal,
): Promise<{ readonly head: unknown; readonly rows: readonly unknown[] }> {
  signal.throwIfAborted();
  const { db, head, end } = await openExisting(factory, name, signal);
  // Ended by the lease's return, or by another connection that asks to delete or upgrade the database.
  const lease = new AbortController();
  const stop = () => lease.abort();
  signal.addEventListener("abort", stop, { once: true });
  db.onversionchange = stop;
  try {
    if (!isRecord(end) || !count(end["ordinal"]) || end["ordinal"] < through)
      throw new Error(`${name} ends before row ${through}.`);
    const rows: unknown[] = [];
    for (let from = 1; from <= through; from += LEASE_BATCH) {
      const last = Math.min(through, from + LEASE_BATCH - 1);
      const batch = await readTransaction(
        db,
        ROWS,
        (transaction) => {
          const reading = transaction.objectStore(ROWS).getAll(IDBKeyRange.bound(from, last));
          return () => reading.result;
        },
        lease.signal,
      );
      for (const row of batch) rows.push(row);
    }
    return { head, rows };
  } finally {
    signal.removeEventListener("abort", stop);
    db.onversionchange = null;
    db.close();
  }
}

/** How many rows a fork reads and writes at a time. */
const COPY_BATCH = 256;

/**
 * Reads the rows of `source` through the cut `link` in batches, each with the head after it, which `each` takes in
 * turn; rejects, before any batch past a gap, where the rows do not give the cut's ordinal, rolling digest and units
 * (design round 6, #3040 comment 68207). `text` counts each row read.
 */
async function walkThrough(
  source: HeldRecording,
  link: RecordingLink,
  each: (rows: readonly unknown[], head: JournalHead) => Promise<void>,
  text?: HeldText,
): Promise<void> {
  let prefix = source.seed;
  let units = 0;
  let previous: unknown = null;
  for (let from = 1; from <= link.ordinal; from += COPY_BATCH) {
    const through = Math.min(link.ordinal, from + COPY_BATCH - 1);
    const rows = await source.rows(from, through);
    rows.forEach((row, index) => {
      if (!isRecord(row) || row["ordinal"] !== from + index)
        throw new Error(`The recording has no row ${from + index}.`);
      // A payload and its stub, outside the digest, name the descriptor right before them (#3040 comment 94112).
      if (
        (row["kind"] === "savePayload" || row["kind"] === "thinned") &&
        (row["descriptor"] !== row["ordinal"] - 1 || previous !== "save")
      )
        throw new Error(`Row ${from + index} names no descriptor before it.`);
      previous = row["kind"];
      const json = JSON.stringify(row);
      units += chainedUnits(row["kind"], json);
      prefix = chained(prefix, row["kind"], json);
      text?.add(row, json.length);
    });
    if (rows.length !== through - from + 1)
      throw new Error(`The recording ends before row ${through}.`);
    if (through === link.ordinal && (prefix !== link.prefix || units !== link.units))
      throw new Error("The recording's rows do not give the kept cut.");
    await each(rows, { ordinal: through, prefix, units, stopped: false });
  }
}

/** Whether the rows of `source` give the cut `link` (`walkThrough`), counted into `text`. */
export function verifyThrough(
  source: HeldRecording,
  link: RecordingLink,
  take: (rows: readonly unknown[]) => void = () => {},
  text?: HeldText,
): Promise<boolean> {
  return walkThrough(source, link, async (rows) => take(rows), text).then(
    () => true,
    () => false,
  );
}

/**
 * Copies the rows of `source` through the cut `link` to the new recording `target`, counted into `text`; resolves once
 * all committed. A mismatch at the cut rejects after the batches before it were written: the caller discards `target`.
 */
export function copyThrough(
  source: HeldRecording,
  target: HeldRecording,
  link: RecordingLink,
  text?: HeldText,
): Promise<void> {
  return walkThrough(
    source,
    link,
    (rows, head) => {
      // EVIDENCE: validation: `walkThrough` passes rows the recording holds, dense from its first; its last once proved.
      const written = rows as readonly WireRow[];
      return target.add(written, head);
    },
    text,
  );
}

/**
 * Writes `rows`, each of `thinned` over the payload row it names, and the journal's end in one transaction of `db`:
 * settles once committed, rejects once rolled back or refused. Its handlers are set before its first row; a row that
 * throws, or the first that fails, aborts it, so that no row of a failed batch stays and the end stays at the last
 * committed one (design round 7, #3040 comment 68451).
 */
function write(
  db: IDBDatabase,
  rows: readonly WireRow[],
  end: JournalHead,
  thinned: readonly ThinnedRow[],
): Promise<void> {
  return new Promise((resolve, reject) => {
    let transaction: IDBTransaction;
    try {
      transaction = db.transaction([ROWS, HEAD], "readwrite");
    } catch (error) {
      return reject(asError(error));
    }
    let cause: unknown = null;
    const abort = (error: unknown) => {
      cause ??= error;
      try {
        transaction.abort();
      } catch {
        // Committing or finished already: its end reports it.
      }
    };
    transaction.oncomplete = () => resolve();
    transaction.onabort = () =>
      reject(
        asError(cause ?? transaction.error ?? new Error("The recording's write was aborted.")),
      );
    transaction.onerror = (event) => {
      const failed = event.target;
      abort(failed instanceof IDBRequest ? failed.error : null);
    };
    try {
      const store = transaction.objectStore(ROWS);
      // `add`: a row is written once; only a thinned payload's stub is put over it.
      for (const row of rows) store.add(row);
      for (const stub of thinned) store.put(stub);
      transaction.objectStore(HEAD).put(end, END);
    } catch (error) {
      abort(error);
    }
  });
}

function asError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error));
}

function noop(): void {}

/**
 * Deletes every recording no page holds, but those `keep` names; with `scope`, only that script's, under its lock.
 * Each is deleted under its own lock, held until the deletion settles, so that no page takes it meanwhile. A deletion
 * another connection blocks completes once that one closes, and the sweep does not wait for it; one that fails stays
 * for a later sweep. Without `indexedDB.databases()` nothing is found.
 */
export async function sweepRecordings(
  env: RecordingEnvironment,
  options: { readonly keep?: readonly string[]; readonly scope?: string } = {},
): Promise<void> {
  if (typeof env.factory.databases !== "function") return;
  const names = options.scope === undefined ? PREFIX : await scriptNames(env, options.scope);
  const sweep = async () => {
    const listed = await env.factory.databases().catch(() => []);
    for (const { name } of listed)
      if (name !== undefined && name.startsWith(names) && !options.keep?.includes(name))
        await removeUnheld(env, name);
  };
  if (options.scope === undefined) await sweep();
  else await env.locks.request(scriptLock(names), sweep);
}

/**
 * For a write of the player's that the browser refused for quota: deletes every recording no page holds, of any
 * script, and each of `known` (this page's, which a browser without `indexedDB.databases()` lists nowhere), as a sweep
 * does (#3040 comments 69749 point 1, 69764); a deletion another connection blocks is not waited for.
 */
export async function reclaimRecordings(
  env: RecordingEnvironment,
  known: Iterable<string>,
): Promise<void> {
  const listed =
    typeof env.factory.databases === "function"
      ? await env.factory.databases().catch(() => [])
      : [];
  const names = new Set(known);
  for (const { name } of listed) if (name?.startsWith(PREFIX) === true) names.add(name);
  for (const name of names) await removeUnheld(env, name);
}

/**
 * Deletes recording `name` where no page holds it, under its lock, held until the deletion settles. Resolves `true` once
 * it is deleted, or was not there; `false` once a page holds it, another connection blocks the deletion, or it failed.
 * With `wanted`, asked under the lock, one it no longer wants is left as it is and resolves `true`; one it could not
 * ask about, `false`.
 */
export function removeUnheld(
  env: RecordingEnvironment,
  name: string,
  wanted?: () => Promise<boolean>,
): Promise<boolean> {
  return new Promise((settle) => {
    env.locks
      .request(name, { ifAvailable: true }, async (lock) => {
        if (lock === null) return undefined;
        if (wanted !== undefined) {
          const still = await wanted().catch(() => null);
          if (still !== true) return settle(still === false);
        }
        const removing = remove(env.factory, name, () => settle(false));
        void removing.then((deletion) => settle(deletion === "deleted"));
        return removing;
      })
      .then(
        () => settle(false),
        () => settle(false),
      );
  });
}
