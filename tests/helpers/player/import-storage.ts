/*
 * One browser's saved values and kept sessions as a Playroom that imports sessions has them: the browser-local provider
 * over a storage in memory, its whole-values replacements through the session imports of the kept sessions
 * (`browserScriptStorage`), as `main.ts` wires them.
 */

import {
  browserScriptStorage,
  memoryKeptSessionStore,
  type KeptImportStore,
  type KeptSessionStore,
} from "../../../player/persistence/kept-sessions.js";
import type { ScriptStorageGenerations } from "../../../player/persistence/script-storage.js";
import type { RuntimeScriptStorageEntrySnapshot } from "../../../src/index.js";

/**
 * Browser local storage in memory, in insertion order; `refuse` makes each write of a key it names throw a quota error,
 * `refuseRead` each read, `refuseRemove` each removal, and `refuseKeys` each enumeration of the keys.
 */
export class MemoryStorage implements Storage {
  readonly items = new Map<string, string>();
  refuse: ((key: string) => boolean) | null = null;
  refuseRead: ((key: string) => boolean) | null = null;
  refuseRemove: ((key: string) => boolean) | null = null;
  refuseKeys = false;
  get length(): number {
    return this.items.size;
  }
  clear(): void {
    this.items.clear();
  }
  getItem(key: string): string | null {
    if (this.refuseRead?.(key))
      throw new DOMException("The storage cannot be read.", "SecurityError");
    return this.items.get(key) ?? null;
  }
  key(index: number): string | null {
    if (this.refuseKeys) throw new DOMException("The storage cannot be read.", "SecurityError");
    return [...this.items.keys()][index] ?? null;
  }
  removeItem(key: string): void {
    if (this.refuseRemove?.(key))
      throw new DOMException("The storage cannot be written.", "SecurityError");
    this.items.delete(key);
  }
  setItem(key: string, value: string): void {
    if (this.refuse?.(key)) throw new DOMException("Storage is full.", "QuotaExceededError");
    this.items.set(key, value);
  }
}

/**
 * The generations of a test's saved values kept elsewhere: the head's generation and the import markers, in memory;
 * `replaceAt` hands its entries to `replace`, which throws to refuse them, as a full storage does.
 */
export function headGenerations(
  replace: (entries: readonly RuntimeScriptStorageEntrySnapshot[]) => void = () => {},
): ScriptStorageGenerations {
  let head: string | null = null;
  const markers = new Set<string>();
  let reserved = 0;
  return {
    published: () => head,
    reserve: () => (reserved += 1).toString(16).padStart(32, "0"),
    replaceAt(_scope, generation, entries, marked) {
      replace(entries);
      if (marked) markers.add(generation);
      head = generation;
    },
    markers: () => [...markers],
    unmark: (_scope, generation) => void markers.delete(generation),
  };
}

/** The saved values of `scope` and the kept sessions in `kept`, over one storage in memory. */
export function importStorage(
  scope: string,
  kept: KeptSessionStore & KeptImportStore = memoryKeptSessionStore(),
  storage: Storage = new MemoryStorage(),
) {
  const { scriptStorage, sessionImports } = browserScriptStorage(storage, scope, kept);
  return {
    storage,
    kept,
    provider: scriptStorage,
    sessionImports,
    /** The scope's values as a fresh load reads them. */
    values: (): Promise<readonly RuntimeScriptStorageEntrySnapshot[]> => scriptStorage.load(),
  };
}
