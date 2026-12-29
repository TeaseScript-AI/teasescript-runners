/*
 * Debug's recordings in memory, as a page's browser keeps them across pages (`RecordingEnvironment`): the IndexedDB the
 * recording database reaches, each database's stores by name and their values by key, written as each request is
 * made and complete on a microtask; and a page's Web Locks, held one at a time. `opening` holds the creation of a new
 * database until it settles.
 */

type Stores = Map<string, Map<unknown, unknown>>;

/** The browser's key range, which Node lacks: the stores below read the bounds it gives. */
if (!("IDBKeyRange" in globalThis))
  Object.assign(globalThis, {
    IDBKeyRange: { bound: (lower: number, upper: number) => ({ lower, upper }) },
  });

const later = (task: () => void) => queueMicrotask(task);

/**
 * A database's connection: its stores, and transactions that complete on a microtask after they were made. A value is
 * kept by its key, or else by its `ordinal`, the rows' key path.
 */
function connection(name: string, stores: Stores) {
  const store = (named: string) => {
    const values = stores.get(named)!;
    const request = <T>(result: T) => ({ result });
    return {
      add: (value: { readonly ordinal: number }) => {
        values.set(value.ordinal, structuredClone(value));
        return request(undefined);
      },
      put: (value: { readonly ordinal: number }, key?: unknown) => {
        values.set(key ?? value.ordinal, structuredClone(value));
        return request(undefined);
      },
      get: (key: unknown) => request(values.get(key)),
      getAll: ({ lower, upper }: { lower: number; upper: number }) =>
        request(
          [...values]
            .filter(([key]) => typeof key === "number" && key >= lower && key <= upper)
            .sort(([a], [b]) => Number(a) - Number(b))
            .map(([, value]) => structuredClone(value)),
        ),
    };
  };
  const handlers: { onversionchange: (() => void) | null; onclose: (() => void) | null } = {
    onversionchange: null,
    onclose: null,
  };
  return Object.assign(handlers, {
    name,
    close() {},
    createObjectStore(named: string) {
      stores.set(named, new Map());
      return store(named);
    },
    transaction() {
      const made = {
        oncomplete: () => {},
        onabort: () => {},
        error: null,
        abort() {},
        objectStore: store,
      };
      later(() => made.oncomplete());
      return made;
    },
  });
}

/** A page's Web Locks: one holder of each name at a time; `ifAvailable` finds a held one taken. */
function memoryLocks() {
  const holders = new Map<string, Promise<void>>();
  return {
    async request<T>(
      name: string,
      ...given: [LockOptions, (lock: Lock | null) => T] | [(lock: Lock | null) => T]
    ): Promise<Awaited<T>> {
      const [options, callback] = given.length === 2 ? given : [{}, given[0]];
      if (holders.has(name) && options.ifAvailable === true) return await callback(null);
      while (holders.has(name)) await holders.get(name);
      const granted = Promise.resolve(callback({ name, mode: "exclusive" }));
      holders.set(
        name,
        granted.then(
          () => void holders.delete(name),
          () => void holders.delete(name),
        ),
      );
      return granted;
    },
  };
}

/**
 * The recordings of one browser: `env` for a page, the members of a `RecordingEnvironment` the recording database
 * reaches (its locks a page's own, so that a page that closed holds nothing), and the rows and end of each database by
 * name.
 */
export function memoryRecordings(opening: (name: string) => Promise<void> = async () => {}) {
  const databases = new Map<string, Stores>();
  const factory = {
    open(name: string) {
      const request: {
        result: ReturnType<typeof connection> | null;
        error: Error | null;
        transaction: { abort(): void } | null;
        onupgradeneeded: (event: { oldVersion: number }) => void;
        onsuccess: () => void;
        onerror: () => void;
      } = {
        result: null,
        error: null,
        transaction: null,
        onupgradeneeded: () => {},
        onsuccess: () => {},
        onerror: () => {},
      };
      const existing = databases.get(name);
      void (existing === undefined ? opening(name) : Promise.resolve()).then(() =>
        later(() => {
          if (existing !== undefined) {
            request.result = connection(name, existing);
            return request.onsuccess();
          }
          const stores: Stores = new Map();
          let aborted = false;
          request.result = connection(name, stores);
          request.transaction = { abort: () => void (aborted = true) };
          request.onupgradeneeded({ oldVersion: 0 });
          if (aborted) {
            request.error = new DOMException("The upgrade was aborted.", "AbortError");
            return request.onerror();
          }
          databases.set(name, stores);
          request.onsuccess();
        }),
      );
      return request;
    },
    deleteDatabase(name: string) {
      const request = { onsuccess: () => {}, onerror: () => {}, onblocked: () => {} };
      later(() => {
        databases.delete(name);
        request.onsuccess();
      });
      return request;
    },
    databases: () => Promise.resolve([...databases.keys()].map((name) => ({ name, version: 1 }))),
  };
  return {
    env: () => ({
      factory,
      locks: memoryLocks(),
      uuid: () => crypto.randomUUID(),
      digest: async () => "script",
    }),
    rows: (name: string) =>
      [...(databases.get(name)?.get("wire") ?? new Map()).values()].map((row) =>
        structuredClone(row),
      ),
    head: (name: string) => databases.get(name)?.get("head")?.get("end"),
    names: () => [...databases.keys()],
  };
}
