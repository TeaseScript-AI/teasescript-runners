import type {
  RuntimeScriptStorageEntrySnapshot,
  SerializableRuntimeValue,
} from "../../src/index.js";
import {
  admitScriptStorageEntries,
  validateScriptStorageEntries,
} from "../../src/runtime/host-data/script-storage.js";
import { serializeValidatedRuntimeJson } from "../../src/canonical-json.js";
import { captureExternalData } from "../../src/external-data-capture.js";

/**
 * The saved values of one storage scope, read alone: a store changes them only with a decision about the session it
 * keeps for the scope (`KeptSessionStore`). The host chooses the scope: it must be stable across runs of the same script
 * and distinguish players that share a browser.
 */
export interface ScriptStorageProvider {
  readonly scope: string;
  /**
   * A fresh view of the scope's readable values. It rejects when storage cannot be used, and never reports that as
   * empty. An item it cannot read or validate is left out (`storedEntries`), so a successful load proves only the values
   * it returns: a consumer that needs every stored item, such as one reclaiming what no value references, treats an
   * unreadable item's value, and its media, as gone.
   */
  load(): Promise<readonly RuntimeScriptStorageEntrySnapshot[]>;
}

/**
 * Debug's edit of one saved value that no run makes: the last of `rows` that stands holds the key's value
 * (`StorageSlots.rowsOf`), which `expected` has to be, `null` for none. Then `value` stands in the first row and the
 * others go, or all of them where it is `null`. A store makes it whole or not at all, and only where the scope keeps no
 * session, or one that ended, since an unfinished one holds values of its own that its Continue brings back.
 */
export interface ValueEdit {
  readonly rows: readonly [string, ...string[]];
  readonly value: SerializableRuntimeValue;
  readonly expected: SerializableRuntimeValue;
}

/** What a store did with one: `changed`, the stored value is not the one expected; `unfinished`, a session is kept. */
export type EditOutcome = "stored" | "changed" | "unfinished";

/** What a room did with one: the end of the run it shows, stored first, had no room in the browser or was not kept. */
export type RoomEditOutcome = EditOutcome | "endHasNoRoom" | "endNotStored";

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

const STORED_VERSION = 1;

/** The saved values of a save's `state`, by key as each one's stored text; `null` where it holds no valid ones. */
export function savedValuesOf(state: unknown): ReadonlyMap<string, string> | null {
  if (typeof state !== "object" || state === null || !("scriptStorage" in state)) return null;
  try {
    return new Map(storedTexts(admittedStorageEntries(state.scriptStorage)));
  } catch {
    return null;
  }
}

/** A scope's saved values as a database keeps them: each key once, with its `storedText`. */
export type StoredValues = readonly (readonly [string, string])[];

/** A saved value as a database keeps it: text, since a browser's structured clone runs out of stack on deep values. */
export function storedText(value: SerializableRuntimeValue): string {
  return serializeValidatedRuntimeJson({ v: STORED_VERSION, value });
}

/** `storedText` of a value to write under `key`; a `TypeError` when it is not valid script storage. */
export function admittedStoredText(key: string, value: SerializableRuntimeValue): string {
  const failure = validateScriptStorageEntries([{ key, value }], "entries");
  if (failure !== null) throw new TypeError(failure);
  return storedText(value);
}

/** `entries` as a database keeps them. */
export const storedTexts = (entries: readonly RuntimeScriptStorageEntrySnapshot[]): StoredValues =>
  entries.map(({ key, value }) => [key, storedText(value)] as const);

/** The keys whose values differ between `before` and `after`, one that either lacks included. */
export function changedKeys(before: StoredValues, after: StoredValues): readonly string[] {
  const [held, next] = [new Map(before), new Map(after)];
  return [...new Set([...held.keys(), ...next.keys()])].filter(
    (key) => held.get(key) !== next.get(key),
  );
}

/**
 * Whether a key whose rows hold `texts`, in their order and `undefined` for one that does not stand, has the value
 * `expected`, `null` for no readable one.
 */
export function holdsValue(texts: readonly unknown[], expected: SerializableRuntimeValue): boolean {
  const value = texts.map(storedValue).findLast((each) => each !== undefined);
  return value === undefined || expected === null
    ? value === undefined && expected === null
    : storedText(value) === storedText(expected);
}

/** The saved values of a database's rows, each its key and `storedText`; a row that is none is left out. */
export function storedEntries(
  rows: Iterable<readonly [string, unknown]>,
): readonly RuntimeScriptStorageEntrySnapshot[] {
  const entries: RuntimeScriptStorageEntrySnapshot[] = [];
  for (const [key, text] of rows) {
    const value = storedValue(text);
    if (value !== undefined) entries.push({ key, value });
  }
  return entries;
}

function storedValue(text: unknown): SerializableRuntimeValue | undefined {
  if (typeof text !== "string") return undefined;
  let stored: unknown;
  try {
    stored = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (
    typeof stored !== "object" ||
    stored === null ||
    Object.keys(stored).length !== 2 ||
    !("v" in stored) ||
    stored.v !== STORED_VERSION ||
    !("value" in stored)
  )
    return undefined;
  // A value stored before durations were whole (#4130) is made whole as it is read.
  const { value } = stored;
  if (admitScriptStorageEntries([{ key: "", value }], "value") !== null) return undefined;
  // EVIDENCE: validation: admitScriptStorageEntries accepted this value as a storable, non-null entry value.
  return value as SerializableRuntimeValue;
}
