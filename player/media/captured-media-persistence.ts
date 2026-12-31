import type {
  RuntimeScriptStorageEntrySnapshot,
  SerializableRuntimeValue,
} from "../../src/index.js";
import { isCapturedMediaReference, type CapturedMediaStore } from "./captured-media.js";
import type { PersistenceOwnership } from "../persistence/persistence-ownership.js";
import type { ScriptStorageProvider } from "../persistence/script-storage.js";

/**
 * Captured-media references inside a stored value: list and set items, object property names and values, and dict
 * keys and values. A match is only a candidate: an unknown or forged reference stays ordinary data.
 */
export function capturedMediaReferences(value: SerializableRuntimeValue): Set<string> {
  const found = new Set<string>();
  const pending: SerializableRuntimeValue[] = [value];
  for (let current = pending.pop(); current !== undefined; current = pending.pop()) {
    if (typeof current === "string") {
      if (isCapturedMediaReference(current)) found.add(current);
    } else if (current !== null && typeof current === "object") {
      // Item by item: a wide stored value must not hit the native argument limit of a spread.
      if (current.kind === "list" || current.kind === "set")
        for (const item of current.items) pending.push(item);
      else if (current.kind === "object")
        for (const property of current.properties) pending.push(property.name, property.value);
      else if (current.kind === "dict")
        for (const entry of current.entries) pending.push(entry.key, entry.value);
    }
  }
  return found;
}

/** A script-storage provider that keeps saved captured media durable; `drain` waits for issued work and stops it. */
export interface CapturedMediaStorage extends ScriptStorageProvider {
  /** Resolves once every operation issued so far finished; later operations still run. */
  flush(): Promise<void>;
  /** Rejects later operations and resolves once every issued operation finished. */
  drain(): Promise<void>;
  /**
   * The same storage for one persistence operation (`persistence-ownership.ts`), in the same issue order: `owner` admits
   * each call it makes of the provider and the media store, and applies what promotion stored.
   */
  forOperation(owner: PersistenceOwnership): ScriptStorageProvider;
  /**
   * For `owner`, in the same issue order: stores the media `entries` reference, as their `replace` would, then runs
   * `replace`, which replaces the values itself, as a session import's commit does.
   */
  replacingWith(
    owner: PersistenceOwnership,
    entries: readonly RuntimeScriptStorageEntrySnapshot[],
    replace: () => Promise<void>,
  ): Promise<void>;
}

/**
 * Durable media precedes saved values; failure, ordering and cleanup:
 * docs/DATA-AND-API.md#script-storage-in-the-browser.
 */
export function withCapturedMedia(
  provider: ScriptStorageProvider,
  media: Pick<CapturedMediaStore, "promote">,
): CapturedMediaStorage {
  let queue: Promise<unknown> = Promise.resolve();
  let draining = false;
  const enqueue = <T>(operation: () => Promise<T>): Promise<T> => {
    if (draining) return Promise.reject(new Error("Script storage is closed."));
    const next = queue.then(operation, operation);
    queue = next.catch(() => {});
    return next;
  };
  // The operations on `values`, whose promotion stores through `promote`, in the one issue order.
  const queued = (
    values: ScriptStorageProvider,
    promote: (references: Set<string>) => Promise<void>,
  ): ScriptStorageProvider => ({
    scope: provider.scope,
    load: () => enqueue(() => values.load()),
    write: (key, value, others) =>
      enqueue(async () => {
        await promote(capturedMediaReferences(value));
        await values.write(key, value, others);
      }),
    move: (moves) => enqueue(() => values.move(moves)),
    replace: (entries) =>
      enqueue(async () => {
        for (const entry of entries) await promote(capturedMediaReferences(entry.value));
        await values.replace(entries);
      }),
    clear: () => enqueue(() => values.clear()),
  });
  return {
    ...queued(provider, (references) => media.promote(references)),
    forOperation: (owner) =>
      queued(owner.values(provider), (references) => media.promote(references, owner)),
    replacingWith: (owner, entries, replace) =>
      enqueue(async () => {
        for (const entry of entries)
          await media.promote(capturedMediaReferences(entry.value), owner);
        await replace();
      }),
    async flush() {
      await queue;
    },
    async drain() {
      draining = true;
      await queue;
    },
  };
}

/** Whether a Playroom holds the shared live lock; only `unsupported` and `held` permit durable media writes. */
export type LiveMediaLease = "held" | "unsupported" | "failed";

/** Coordination of captured media across every Playroom of one scope, also in other tabs. */
export interface CapturedMediaLocks {
  /**
   * Requests the shared live-Playroom lock; `granted` settles once it is held, or with why it is not. `release` frees it,
   * also while the request is still pending.
   */
  holdLive(scope: string): { readonly granted: Promise<LiveMediaLease>; release(): void };
  /**
   * Runs `work` with the exclusive lock if no Playroom of the scope is live anywhere; returns `false` without running
   * it otherwise, or when locks are unavailable.
   */
  whenIdle(scope: string, work: () => Promise<void>): Promise<boolean>;
}

const lockName = (scope: string) => `teasescript-captured-media:${scope}`;

/** Web Locks coordination; without it no Playroom can prove it is alone, so media is never swept. */
export function browserCapturedMediaLocks(): CapturedMediaLocks {
  const locks = typeof navigator === "undefined" ? undefined : navigator.locks;
  return {
    holdLive(scope) {
      if (locks === undefined)
        return { granted: Promise.resolve("unsupported" as const), release: () => {} };
      const abort = new AbortController();
      let release = () => abort.abort();
      const granted = new Promise<LiveMediaLease>((resolve) => {
        locks
          .request(lockName(scope), { mode: "shared", signal: abort.signal }, () => {
            resolve("held");
            return new Promise<void>((done) => (release = done));
          })
          .catch(() => resolve("failed"));
      });
      return { granted, release: () => release() };
    },
    async whenIdle(scope, work) {
      if (locks === undefined) return false;
      return locks.request(
        lockName(scope),
        { mode: "exclusive", ifAvailable: true },
        async (lock) => {
          if (lock === null) return false;
          await work();
          return true;
        },
      );
    },
  };
}
/** Media of a scope in use besides what its saved values reference, such as by a session kept for a reload. */
export type MediaInUse = (scope: string) => Promise<Iterable<string>>;

/**
 * Removes stored media of the scope that no saved value references any more, nor `inUse` names. It runs only while no
 * Playroom of the scope is live, against a fresh read of the saved values; when either cannot be established it defers.
 */
export async function sweepCapturedMedia(
  provider: ScriptStorageProvider,
  media: CapturedMediaStore,
  locks: CapturedMediaLocks,
  inUse?: MediaInUse,
): Promise<boolean> {
  return locks.whenIdle(provider.scope, async () => {
    const referenced = new Set<string>(inUse === undefined ? [] : await inUse(provider.scope));
    for (const entry of await provider.load())
      for (const reference of capturedMediaReferences(entry.value)) referenced.add(reference);
    await media.sweep(referenced);
  });
}

/** Captured-media persistence for one mounted Playroom; the host passes it to the session as its script storage. */
export interface CapturedMediaPersistence extends CapturedMediaStorage {
  /** Finishes issued storage work, then releases the live lock; call when the Playroom unmounts. */
  close(): Promise<void>;
}

/**
 * Prepares captured-media persistence for a mounted Playroom in the only safe order: an opportunistic sweep while no
 * Playroom of the scope is live, then the shared live lock. Every `load()` and `write()` waits for that preparation, so a
 * Start reads its saved values fresh, and only under the live lock. Without the lock where locks exist, durable media
 * writes are disabled so they can never race another Playroom's sweep.
 */
export function capturedMediaStorage(
  provider: ScriptStorageProvider,
  media: CapturedMediaStore,
  locks: CapturedMediaLocks,
  inUse?: MediaInUse,
): CapturedMediaPersistence {
  let release = () => {};
  const ready = (async () => {
    // A failed sweep only defers reclamation.
    await sweepCapturedMedia(provider, media, locks, inUse).catch(() => false);
    const live = locks.holdLive(provider.scope);
    release = () => live.release();
    if ((await live.granted) === "failed") media.disableDurable();
  })();
  const storage = withCapturedMedia(provider, media);
  return {
    scope: provider.scope,
    load: async () => (await ready, storage.load()),
    write: async (key, value, others) => (await ready, storage.write(key, value, others)),
    move: async (moves) => (await ready, storage.move(moves)),
    replace: async (entries) => (await ready, storage.replace(entries)),
    clear: async () => (await ready, storage.clear()),
    flush: async () => (await ready, storage.flush()),
    drain: () => storage.drain(),
    forOperation(owner) {
      const view = storage.forOperation(owner);
      return {
        scope: provider.scope,
        load: async () => (await ready, view.load()),
        write: async (key, value, others) => (await ready, view.write(key, value, others)),
        move: async (moves) => (await ready, view.move(moves)),
        replace: async (entries) => (await ready, view.replace(entries)),
        clear: async () => (await ready, view.clear()),
      };
    },
    replacingWith: async (owner, entries, replace) => (
      await ready,
      storage.replacingWith(owner, entries, replace)
    ),
    async close() {
      await ready;
      await storage.drain();
      release();
    },
  };
}
