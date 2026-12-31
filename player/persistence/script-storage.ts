import type {
  RuntimeScriptStorageEntrySnapshot,
  SerializableRuntimeValue,
} from "../../src/index.js";
import {
  admitScriptStorageEntries,
  validateScriptStorageEntries,
} from "../../src/runtime/host-data/script-storage.js";
import { serializeValidatedRuntimeJson } from "../../src/canonical-json.js";
import type { StorageMove } from "../../src/storage-slots.js";
import { captureExternalData } from "../../src/external-data-capture.js";

/**
 * Persistent script storage for TeaseScript `save`, `load`, and `delete` in one storage scope. The host chooses the
 * scope: it must be stable across runs of the same script and distinguish players that share a browser. Values are
 * ordinary TeaseScript values; this boundary never interprets them, so a layer such as durable captured media can wrap
 * a provider.
 */
export interface ScriptStorageProvider {
  readonly scope: string;
  /**
   * A fresh view of the scope's readable values. It rejects when storage cannot be used, and never reports that as
   * empty. An item it cannot read or validate is left out, as the browser's local provider does, so a successful load
   * proves only the values it returns: a consumer that needs every stored item, such as one reclaiming what no value
   * references, treats an unreadable item's value, and its media, as gone.
   */
  load(): Promise<readonly RuntimeScriptStorageEntrySnapshot[]>;
  /**
   * Resolves once the write is persisted and the values under `others` are gone; a `null` value removes the key, like
   * `save null`. Rejects otherwise. `others` are the other rows of the same key (`StorageSlots.otherRows`). In one write
   * where the store has one. Where it has not, the value goes in first and `others` go after it, in order.
   */
  write(key: string, value: SerializableRuntimeValue, others: readonly string[]): Promise<void>;
  /**
   * Does `moves` in order, of which no `to` is a `from`: puts each value under its other key, over what stands there; a
   * move whose value is gone does nothing. In one write where the store has one. Where it has not, each move is done or
   * not, so that after a cut or a rejection each value stands under a key of its move.
   */
  move(moves: readonly StorageMove[]): Promise<void>;
  /**
   * Replaces every value of the scope with `entries` at once: a later `load` returns exactly them, or, when this
   * rejects, the previous values. Rejects with a `TypeError` when `entries` are not valid script storage.
   */
  replace(entries: readonly RuntimeScriptStorageEntrySnapshot[]): Promise<void>;
  /** Removes every value of the scope at once; resolves once done. */
  clear(): Promise<void>;
}

/**
 * A provider's values as the Playroom takes them where it reads them: a copy, each duration made whole (#4130), the
 * provider's own values unchanged. Values a session could not take make the storage unreadable, as at a Start.
 */
export function admittedStorageEntries(
  loaded: unknown,
): readonly RuntimeScriptStorageEntrySnapshot[] {
  const captured = captureExternalData(loaded, "values");
  if (!captured.ok || admitScriptStorageEntries(captured.value, "values") !== null)
    throw new TypeError("The saved values are not valid script storage.");
  // EVIDENCE: validation: admitScriptStorageEntries accepted the captured copy and made it whole.
  return captured.value as readonly RuntimeScriptStorageEntrySnapshot[];
}

const ITEM_PREFIX = "player-storage:";
const HEAD_PREFIX = "player-storage-head:";
const GENERATION_PREFIX = "player-storage-generation:";
const MARKER_PREFIX = "player-storage-import:";
const PAYLOAD_VERSION = 1;
const GENERATION_PATTERN = /^[0-9a-f]{32}$/u;

/** Browser storage layout and replacement rules: docs/DATA-AND-API.md#script-storage-in-the-browser. */
export function createLocalScriptStorage(
  storage: Storage | undefined,
  scope: string,
): ScriptStorageProvider {
  return {
    scope,
    load: async () => {
      const store = usable(storage);
      const entries: RuntimeScriptStorageEntrySnapshot[] = [];
      for (const item of items(store, scope, head(store, scope))) {
        const value = parsePayload(store.getItem(item.name));
        if (value !== undefined) entries.push({ key: item.key, value });
      }
      return entries;
    },
    // Browser storage keeps each item in a call of its own, and a page can stop between two of them. So a write, and
    // each move below, sets the new item before it removes an old one.
    write: async (key, value, others) => {
      const store = usable(storage);
      const generation = head(store, scope);
      const name = itemName(scope, generation, key);
      // A quota or denial error rejects, so the runtime keeps the previous value.
      if (value === null) store.removeItem(name);
      else store.setItem(name, payload(value));
      for (const other of others) store.removeItem(itemName(scope, generation, other));
    },
    move: async (moves) => {
      const store = usable(storage);
      const generation = head(store, scope);
      for (const { from, to } of moves) {
        const old = itemName(scope, generation, from);
        const item = store.getItem(old);
        if (item === null) continue;
        store.setItem(itemName(scope, generation, to), item);
        store.removeItem(old);
      }
    },
    replace: async (entries) =>
      replaceAt(usable(storage), scope, randomGeneration(), entries, false),
    clear: async () => replaceAt(usable(storage), scope, randomGeneration(), [], false),
  };
}

/**
 * The generations of the browser-local provider's scopes, beside `ScriptStorageProvider`, for a session import
 * (docs/DATA-AND-API.md#script-storage-in-the-browser): which generation a scope's head publishes, and a replacement
 * at a generation reserved beforehand, which an import's marker can precede. Each call is synchronous and throws where
 * the provider's operation would reject.
 */
export interface ScriptStorageGenerations {
  /** The generation the scope's head publishes, `null` for the original layout; throws when it is unreadable. */
  published(scope: string): string | null;
  /** A fresh generation, which no head names yet. */
  reserve(): string;
  /**
   * Replaces the scope's values with `entries` at `generation`, as the provider's `replace` does, `marked` with the
   * import marker written before the head. Writing the head is the replacement; a throw leaves the head and the previous
   * values, and attempts to remove the items and marker it wrote.
   */
  replaceAt(
    scope: string,
    generation: string,
    entries: readonly RuntimeScriptStorageEntrySnapshot[],
    marked: boolean,
  ): void;
  /** The generations the scope's import markers name. */
  markers(scope: string): readonly string[];
  /** Removes the scope's import marker of `generation`. */
  unmark(scope: string, generation: string): void;
}

/** The generations of the scopes the browser-local providers of `storage` keep. */
export function localScriptStorageGenerations(
  storage: Storage | undefined,
): ScriptStorageGenerations {
  return {
    published: (scope) => head(usable(storage), scope),
    reserve: randomGeneration,
    replaceAt: (scope, generation, entries, marked) =>
      replaceAt(usable(storage), scope, generation, entries, marked),
    markers(scope) {
      const store = usable(storage);
      const found: string[] = [];
      for (let index = 0; index < store.length; index += 1) {
        const name = store.key(index);
        const marked = name === null ? null : parseMarkerName(name);
        if (marked !== null && marked.scope === scope) found.push(marked.generation);
      }
      return found;
    },
    unmark: (scope, generation) => usable(storage).removeItem(markerName(scope, generation)),
  };
}

/** Whether `value` names a generation as the browser-local provider writes one. */
export function isGeneration(value: unknown): value is string {
  return typeof value === "string" && GENERATION_PATTERN.test(value);
}

function usable(storage: Storage | undefined): Storage {
  if (!storage) throw new Error("Browser storage is unavailable.");
  return storage;
}

const headName = (scope: string) => HEAD_PREFIX + JSON.stringify(scope);
const markerName = (scope: string, generation: string) =>
  MARKER_PREFIX + JSON.stringify([scope, generation]);

/** The scope's published generation, or `null` for the original layout; throws when the head is unreadable. */
function head(store: Storage, scope: string): string | null {
  const raw = store.getItem(headName(scope));
  if (raw === null) return null;
  const generation = parseHead(raw);
  if (generation === null) throw new Error("The saved script data is unreadable.");
  return generation;
}

function itemName(scope: string, generation: string | null, key: string): string {
  return generation === null
    ? ITEM_PREFIX + JSON.stringify([scope, key])
    : GENERATION_PREFIX + JSON.stringify([scope, generation, key]);
}

/** The scope's items of one generation, or of the original layout for `null`. */
function items(
  store: Storage,
  scope: string,
  generation: string | null,
): readonly { readonly name: string; readonly key: string }[] {
  const found = [];
  for (let index = 0; index < store.length; index += 1) {
    const name = store.key(index);
    const parsed = name === null ? null : parseItemName(name);
    if (parsed !== null && parsed.scope === scope && parsed.generation === generation)
      found.push({ name: name!, key: parsed.key });
  }
  return found;
}

function replaceAt(
  store: Storage,
  scope: string,
  generation: string,
  entries: readonly RuntimeScriptStorageEntrySnapshot[],
  marked: boolean,
): void {
  const failure = validateScriptStorageEntries(entries, "entries");
  if (failure !== null) throw new TypeError(failure);
  if (!isGeneration(generation))
    throw new TypeError("The generation is not one this provider writes.");
  let displaced: string | null | undefined;
  try {
    displaced = head(store, scope);
  } catch {
    // A replacement repairs an unreadable head; the generation it named is unknown, so nothing is removed.
    displaced = undefined;
  }
  const staged: string[] = [];
  try {
    for (const { key, value } of entries) {
      const name = itemName(scope, generation, key);
      store.setItem(name, payload(value));
      staged.push(name);
    }
    if (marked) {
      store.setItem(markerName(scope, generation), "1");
      staged.push(markerName(scope, generation));
    }
    store.setItem(headName(scope), JSON.stringify({ v: PAYLOAD_VERSION, generation }));
  } catch (error) {
    // Nothing refers to an unpublished generation, so removing it cannot affect any reader.
    for (const name of staged) store.removeItem(name);
    throw error;
  }
  // The values are replaced; failing to reclaim the displaced items only leaves them unused.
  try {
    if (displaced !== undefined && displaced !== generation)
      for (const item of items(store, scope, displaced)) store.removeItem(item.name);
  } catch {
    // Unused items are never read again.
  }
}

/** The stored item of a value, written without recursion so that any value a script can save is stored. */
function payload(value: SerializableRuntimeValue): string {
  return serializeValidatedRuntimeJson({ v: PAYLOAD_VERSION, value });
}

/**
 * The scopes whose items browser local storage holds, in name order: every script this browser keeps saved data for,
 * though some may hold no values now. Rejects when the browser denies storage.
 */
export function listLocalScriptStorageScopes(storage: Storage | undefined): readonly string[] {
  if (!storage) throw new Error("Browser storage is unavailable.");
  const scopes = new Set<string>();
  for (let index = 0; index < storage.length; index += 1) {
    const name = storage.key(index);
    if (name === null) continue;
    const item = parseItemName(name);
    if (item !== null) scopes.add(item.scope);
    else if (name.startsWith(HEAD_PREFIX)) {
      try {
        const scope: unknown = JSON.parse(name.slice(HEAD_PREFIX.length));
        if (typeof scope === "string" && name === HEAD_PREFIX + JSON.stringify(scope))
          scopes.add(scope);
      } catch {
        // Not an item of this provider.
      }
    }
  }
  return [...scopes].sort();
}

function randomGeneration(): string {
  // `crypto.randomUUID()` exists only in secure contexts; `crypto.getRandomValues()` exists everywhere.
  return [...crypto.getRandomValues(new Uint8Array(16))]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

/** The generation a head item names, or `null` when it is unreadable. */
function parseHead(raw: string): string | null {
  let head: unknown;
  try {
    head = JSON.parse(raw);
  } catch {
    return null;
  }
  if (
    typeof head !== "object" ||
    head === null ||
    Array.isArray(head) ||
    Object.keys(head).length !== 2 ||
    !Object.hasOwn(head, "v") ||
    !Object.hasOwn(head, "generation")
  )
    return null;
  // EVIDENCE: validation: the guard above proved a plain object with exactly own v and generation fields.
  const { v, generation } = head as { v: unknown; generation: unknown };
  return v === PAYLOAD_VERSION &&
    typeof generation === "string" &&
    GENERATION_PATTERN.test(generation)
    ? generation
    : null;
}

function parseItemName(
  name: string,
): { readonly scope: string; readonly generation: string | null; readonly key: string } | null {
  const generational = name.startsWith(GENERATION_PREFIX);
  if (!generational && !name.startsWith(ITEM_PREFIX)) return null;
  const prefix = generational ? GENERATION_PREFIX : ITEM_PREFIX;
  try {
    const parsed: unknown = JSON.parse(name.slice(prefix.length));
    // Only the exact name this provider writes counts; an alias such as one with extra spaces is ignored, so it can
    // neither duplicate a key nor survive the key's removal.
    if (
      !Array.isArray(parsed) ||
      parsed.length !== (generational ? 3 : 2) ||
      !parsed.every((part) => typeof part === "string") ||
      name !== prefix + JSON.stringify(parsed)
    )
      return null;
    // EVIDENCE: validation: the guard above proved an array of two or three strings.
    const parts = parsed as string[];
    return generational
      ? { scope: parts[0]!, generation: parts[1]!, key: parts[2]! }
      : { scope: parts[0]!, generation: null, key: parts[1]! };
  } catch {
    return null;
  }
}

/** The scope and generation an import marker's exact name holds, or `null` for any other name. */
function parseMarkerName(
  name: string,
): { readonly scope: string; readonly generation: string } | null {
  if (!name.startsWith(MARKER_PREFIX)) return null;
  try {
    const parsed: unknown = JSON.parse(name.slice(MARKER_PREFIX.length));
    if (
      !Array.isArray(parsed) ||
      parsed.length !== 2 ||
      typeof parsed[0] !== "string" ||
      !isGeneration(parsed[1]) ||
      name !== markerName(parsed[0], parsed[1])
    )
      return null;
    return { scope: parsed[0], generation: parsed[1] };
  } catch {
    return null;
  }
}

/** The stored value, or `undefined` for an unreadable or foreign item, including a stored `null`. */
function parsePayload(raw: string | null): SerializableRuntimeValue | undefined {
  if (raw === null) return undefined;
  let payload: unknown;
  try {
    payload = JSON.parse(raw);
  } catch {
    return undefined;
  }
  if (
    typeof payload !== "object" ||
    payload === null ||
    Array.isArray(payload) ||
    Object.keys(payload).length !== 2 ||
    !Object.hasOwn(payload, "v") ||
    !Object.hasOwn(payload, "value")
  ) {
    return undefined;
  }
  // EVIDENCE: validation: the guard above proved a plain object with exactly own v and value fields.
  const { v, value } = payload as { v: unknown; value: unknown };
  if (v !== PAYLOAD_VERSION) return undefined;
  // A value stored before durations were whole (#4130) is made whole as it is read.
  if (admitScriptStorageEntries([{ key: "", value }], "value") !== null) return undefined;
  // EVIDENCE: validation: admitScriptStorageEntries accepted this value as a storable, non-null entry value.
  return value as SerializableRuntimeValue;
}
