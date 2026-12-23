import {
  storableCapturedMedia,
  type CapturedMediaRecord,
  type CapturedMediaRepository,
} from "./captured-media.js";
import { type BrowserDatabase, browserDatabase } from "../persistence/browser-database.js";

const DATABASE_VERSION = 1;
const STORE = "media";

/**
 * Opens browser-local durable storage for captured media. Rejects when IndexedDB is unavailable, blocked, or refused
 * (for example in some private modes); the Playroom then runs without durable captured media. An earlier build kept its
 * media in `teasescript-captured-media`: a sweep reads the values of its own build only, so neither may sweep the other's.
 */
export async function openIndexedDbMediaRepository(
  name = "teasescript-saved-media",
): Promise<CapturedMediaRepository> {
  return repository(await browserDatabase(() => openDatabase(name)));
}

function openDatabase(name: string): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === "undefined") {
      reject(new DOMException("IndexedDB is unavailable.", "NotSupportedError"));
      return;
    }
    const request = indexedDB.open(name, DATABASE_VERSION);
    request.onupgradeneeded = () => {
      request.result.createObjectStore(STORE, { keyPath: ["namespace", "reference"] });
    };
    request.onblocked = () =>
      reject(new DOMException("Captured media storage is blocked.", "InvalidStateError"));
    request.onerror = () => reject(request.error);
    request.onsuccess = () => resolve(request.result);
  });
}

function repository(database: BrowserDatabase): CapturedMediaRepository {
  const read = <T>(request: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> =>
    new Promise((resolve, reject) => {
      const begun = (transaction: IDBTransaction) => {
        const reading = request(transaction.objectStore(STORE));
        reading.onsuccess = () => resolve(reading.result);
        reading.onerror = () => reject(reading.error);
      };
      database.begin([STORE], "readonly", begun, reject);
    });
  return {
    get: async (namespace, reference) =>
      (await read((store) => store.get([namespace, reference]))) ?? null,
    add: async (record: CapturedMediaRecord) => {
      const stored = await storableCapturedMedia(record);
      // `add`, unlike `put`, fails instead of overwriting an existing record.
      return committed(database, (store) => store.add(stored));
    },
    delete: (namespace, reference) =>
      committed(database, (store) => store.delete([namespace, reference])),
    listReferences: async (namespace) => {
      // Every key [namespace, reference] sorts between [namespace] and [namespace, []]: arrays sort after strings.
      const range = IDBKeyRange.bound([namespace], [namespace, []]);
      const keys = await read((store) => store.getAllKeys(range));
      return keys.flatMap((key) =>
        Array.isArray(key) && typeof key[1] === "string" ? [key[1]] : [],
      );
    },
  };
}

/** Resolves once the write transaction committed, not merely when its request succeeded. */
function committed(
  database: BrowserDatabase,
  write: (store: IDBObjectStore) => void,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const begun = (transaction: IDBTransaction) => {
      transaction.oncomplete = () => resolve();
      // A request's error reaches the transaction before the transaction has an error of its own, so it is the cause.
      transaction.onerror = (event) =>
        reject(
          (event.target instanceof IDBRequest ? event.target.error : null) ??
            new DOMException("The write failed.", "UnknownError"),
        );
      transaction.onabort = () =>
        reject(transaction.error ?? new DOMException("The write was aborted.", "AbortError"));
      write(transaction.objectStore(STORE));
    };
    database.begin([STORE], "readwrite", begun, reject);
  });
}
