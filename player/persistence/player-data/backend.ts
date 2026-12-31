/*
 * The parent's storage under `PlayerData`: IndexedDB in the browser, and a store in page memory with the same
 * transactions where IndexedDB does not open (the hosted memory fallback). Keys are arrays of numbers, strings and
 * arrays, ordered as IndexedDB orders them: a number before a string before an array.
 */

import { browserDatabase, rowsFromKeys } from "../browser-database.js";
import { PLAYER_DATA_VERSION } from "./contract.js";

export type KeyPart = number | string | KeyPart[];
export type Key = KeyPart[];

/** One transaction's reads and writes over stores whose rows `Rows` types; each resolves inside the transaction. */
export interface Tx<Rows> {
  get<S extends keyof Rows & string>(store: S, key: Key): Promise<Rows[S] | undefined>;
  put<S extends keyof Rows & string>(store: S, key: Key, row: Rows[S]): Promise<void>;
  delete(store: keyof Rows & string, key: Key): Promise<void>;
  /** Deletes every row from `lower` to `upper`, both included. */
  deleteRange(store: keyof Rows & string, lower: Key, upper: Key): Promise<void>;
  /** The rows from `lower` to `upper`, both included, in key order, each with its key. */
  entries<S extends keyof Rows & string>(
    store: S,
    lower: Key,
    upper: Key,
  ): Promise<(readonly [Key, Rows[S]])[]>;
}

/**
 * Runs `work` in one transaction over `stores`, resolving with its result once the transaction completed, or rejecting
 * with what `work` threw (or the store's failure) with nothing of it written.
 */
export interface Backend<Rows> {
  /** Whether what it commits outlasts this page: IndexedDB's does, the memory fallback's does not. */
  readonly durable: boolean;
  run<T>(
    stores: readonly (keyof Rows & string)[],
    mode: "readonly" | "readwrite",
    work: (tx: Tx<Rows>) => Promise<T>,
  ): Promise<T>;
}

const request = <T>(made: IDBRequest<T>) =>
  new Promise<T>((resolve, reject) => {
    made.onsuccess = () => resolve(made.result);
    made.onerror = () => reject(made.error);
  });

/** A row or key read back: what `put` wrote, as the parent's origin runs no code but the parent's. */
function readBack<R>(value: unknown): R {
  // EVIDENCE: validation: a store's rows and keys are only written by `put` with that store's types.
  return value as R;
}

/**
 * Opens the IndexedDB database `name` with `stores`; rejects where IndexedDB is unavailable or refuses, and where the
 * database has other stores, which this Playroom did not write. `values` is the store of the saved values. Its rows are the ones `put` wrote: the parent's origin
 * runs no code but the parent's.
 */
export async function openIndexedDbBackend<Rows>(
  name: string,
  stores: readonly (keyof Rows & string)[],
  values: keyof Rows & string,
): Promise<Backend<Rows>> {
  const open = () =>
    new Promise<IDBDatabase>((resolve, reject) => {
      const opening = indexedDB.open(name, PLAYER_DATA_VERSION);
      opening.onupgradeneeded = () => {
        if (opening.result.objectStoreNames.contains(values))
          rowsFromKeys(opening.transaction!.objectStore(values));
        for (const store of stores)
          if (!opening.result.objectStoreNames.contains(store))
            opening.result.createObjectStore(store);
      };
      opening.onerror = () => reject(opening.error);
      opening.onblocked = () =>
        reject(new DOMException("The player data is blocked.", "InvalidStateError"));
      opening.onsuccess = () => {
        const opened = opening.result;
        const names = [...opened.objectStoreNames];
        if (names.length === stores.length && stores.every((store) => names.includes(store)))
          return resolve(opened);
        opened.close();
        reject(new DOMException("The player data has other stores.", "VersionError"));
      };
    });
  const database = await browserDatabase(open);
  return {
    durable: true,
    run<T>(
      names: readonly (keyof Rows & string)[],
      mode: "readonly" | "readwrite",
      work: (tx: Tx<Rows>) => Promise<T>,
    ): Promise<T> {
      return new Promise((resolve, reject) => {
        const within = (transaction: IDBTransaction) => {
          const store = (name: string) => transaction.objectStore(name);
          const range = (lower: Key, upper: Key) => IDBKeyRange.bound(lower, upper);
          const tx: Tx<Rows> = {
            get: async (name, key) =>
              readBack<Rows[typeof name] | undefined>(await request(store(name).get(key))),
            put: async (name, key, row) => void (await request(store(name).put(row, key))),
            delete: async (name, key) => void (await request(store(name).delete(key))),
            deleteRange: async (name, lower, upper) =>
              void (await request(store(name).delete(range(lower, upper)))),
            entries: async (name, lower, upper) => {
              const [keys, rows] = await Promise.all([
                request(store(name).getAllKeys(range(lower, upper))),
                request(store(name).getAll(range(lower, upper))),
              ]);
              return keys.map(
                (key, index) =>
                  [readBack<Key>(key), readBack<Rows[typeof name]>(rows[index])] as const,
              );
            },
          };
          let outcome: { readonly value: T } | null = null;
          let failure: Error = new DOMException("The transaction was aborted.", "AbortError");
          transaction.oncomplete = () =>
            outcome === null
              ? reject(new DOMException("The transaction ended early.", "AbortError"))
              : resolve(outcome.value);
          transaction.onabort = () => reject(transaction.error ?? failure);
          work(tx).then(
            (value) => {
              outcome = { value };
            },
            (error: unknown) => {
              failure = error instanceof Error ? error : new Error(String(error));
              try {
                transaction.abort();
              } catch {
                // Already finished: its `onabort` or `oncomplete` settles.
              }
              reject(failure);
            },
          );
        };
        database.begin(names, mode, within, reject);
      });
    },
  };
}

/** A backend in page memory: each transaction sees the committed rows and its own writes, applied only on success. */
export function memoryBackend<Rows>(stores: readonly (keyof Rows & string)[]): Backend<Rows> {
  type Row = { readonly key: Key; readonly row: unknown };
  const data = new Map<string, Map<string, Row>>(stores.map((store) => [store, new Map()]));
  let queue: Promise<unknown> = Promise.resolve();
  const between = (rows: Iterable<Row>, lower: Key, upper: Key) =>
    [...rows]
      .filter(({ key }) => compareKeys(key, lower) >= 0 && compareKeys(key, upper) <= 0)
      .sort((a, b) => compareKeys(a.key, b.key));
  return {
    durable: false,
    run: (names, mode, work) => {
      const run = queue.then(async () => {
        const writes = new Map<string, Map<string, Row | null>>();
        const own = (name: string) => {
          const rows = data.get(name);
          if (rows === undefined || !names.some((store) => store === name))
            throw new DOMException("Not in this transaction.", "NotFoundError");
          return rows;
        };
        // The rows of `name` with this transaction's writes: a copy, for the range reads alone.
        const view = (name: string) => {
          const merged = new Map(own(name));
          for (const [id, row] of writes.get(name) ?? []) {
            if (row === null) merged.delete(id);
            else merged.set(id, row);
          }
          return merged;
        };
        const write = (name: string, key: Key, row: Row | null) => {
          if (mode === "readonly")
            throw new DOMException("A read-only transaction.", "ReadOnlyError");
          own(name);
          const pending = writes.get(name) ?? new Map<string, Row | null>();
          writes.set(name, pending.set(JSON.stringify(key), row));
        };
        const tx: Tx<Rows> = {
          get: async (name, key) => {
            const id = JSON.stringify(key);
            const written = writes.get(name)?.get(id);
            const found = written === undefined ? own(name).get(id) : written;
            return found === null || found === undefined
              ? undefined
              : readBack<Rows[typeof name]>(structuredClone(found.row));
          },
          put: async (name, key, row) => write(name, key, { key, row: structuredClone(row) }),
          delete: async (name, key) => write(name, key, null),
          deleteRange: async (name, lower, upper) => {
            for (const { key } of between(view(name).values(), lower, upper))
              write(name, key, null);
          },
          entries: async (name, lower, upper) =>
            between(view(name).values(), lower, upper).map(
              ({ key, row }) => [key, readBack<Rows[typeof name]>(structuredClone(row))] as const,
            ),
        };
        const value = await work(tx);
        for (const [name, rows] of writes)
          for (const [id, row] of rows) {
            if (row === null) own(name).delete(id);
            else own(name).set(id, row);
          }
        return value;
      });
      queue = run.catch(() => {});
      return run;
    },
  };
}

const rank = (part: KeyPart) => (typeof part === "number" ? 0 : typeof part === "string" ? 1 : 2);

/** IndexedDB's order of keys: by type (number, string, array), then by value, arrays element by element. */
function compareKeys(a: KeyPart, b: KeyPart): number {
  if (typeof a === "number" && typeof b === "number") return a - b;
  if (typeof a === "string" && typeof b === "string") return a < b ? -1 : a > b ? 1 : 0;
  if (Array.isArray(a) && Array.isArray(b)) {
    for (let index = 0; index < Math.min(a.length, b.length); index++) {
      const order = compareKeys(a[index]!, b[index]!);
      if (order !== 0) return order;
    }
    return a.length - b.length;
  }
  return rank(a) - rank(b);
}
