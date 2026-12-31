import type { PlanSourceLocation, StorageKeyPlan, TypePlan } from "../../plan/model.js";
import type { ProgramFacts } from "../../plan/program-facts.js";
import type { SourceSpan } from "../../source.js";
import { fault } from "../errors.js";
import { messageText } from "../values/text-length.js";
import {
  admitCapturedValue,
  containsRuntimeIdentity,
  findRuntimeIdentity,
  validateCapturedSerializableValue,
} from "../values/serializable-values.js";
import type { SerializableRuntimeValue } from "../../values/value-shapes.js";
import { describeShownValue } from "../values/value-types.js";
import { unsavableMessage } from "../../save-rules.js";
import { valueKindOf } from "../../values/value-kinds.js";
import { storageSlots } from "../../storage-slots.js";

/**
 * One value of the session's view of script storage, never `null`, with the row it is stored in as its key: that of the
 * key's lasting ID, or of its text (`storageSlots`).
 */
export interface RuntimeScriptStorageEntrySnapshot {
  readonly key: string;
  value: SerializableRuntimeValue;
}

interface ScriptStorageView {
  readonly scriptStorage: RuntimeScriptStorageEntrySnapshot[];
}

/** A storage key in play: the text the script gives and the slot its value is stored under (`StorageSlots.rowsOf`). */
export interface StorageKey {
  readonly text: string;
  readonly slot: string;
}

/**
 * `value` as the key that `use` loads, saves, or deletes in a release with `keys`: `TSR054` unless it is text, `TSR089`
 * for a text that ends on a lasting ID of `keys` and is none of them, which would open a second key beside the one with
 * that ID. A family's member may end so (`StorageSlots.idInText`).
 */
export function storageKey(
  value: SerializableRuntimeValue,
  use: "load" | "save" | "delete",
  span: SourceSpan | PlanSourceLocation,
  keys: readonly StorageKeyPlan[],
): StorageKey {
  if (typeof value === "string") {
    const slots = storageSlots(keys);
    const id = slots.idInText(value);
    if (id === null) return { text: value, slot: slots.rowsOf(value)[0] };
    throw fault(
      "TSR089",
      `This key ends on a lasting ID, '~${id}', and only a key written as text at a load or a save has one. Use the whole name that the key has there now, without the lasting ID. For a key with '\${', that is the text with its values filled in.`,
      span,
    );
  }
  const fix =
    typeof value === "number"
      ? ` Use "${value}" as the key, or convert the number with the toString function.`
      : use === "load" && typeof value === "boolean"
        ? " If you meant to compare the loaded value, load the value into a variable first and compare the variable."
        : " Use text as the key.";
  throw fault(
    "TSR054",
    `Cannot ${use} with key ${typeof value === "boolean" ? value : describeShownValue(value)}: storage keys must be text (string).${fix}`,
    span,
  );
}

/**
 * The entry for a key. The view is kept sorted by key in UTF-16 code-unit order, so lookups and writes do not scan
 * every entry and the representation does not depend on the order of earlier writes.
 */
export function findScriptStorageEntry(
  view: { readonly scriptStorage: readonly RuntimeScriptStorageEntrySnapshot[] },
  key: string,
): RuntimeScriptStorageEntrySnapshot | undefined {
  const position = entryPosition(view.scriptStorage, key);
  return view.scriptStorage[position]?.key === key ? view.scriptStorage[position] : undefined;
}

/** The type that the value of the key `key`, a text, has to fit (ADR 0021 §6), from the plan's key-ordered table. */
export function storageKeyType(facts: ProgramFacts, key: string): TypePlan | undefined {
  const types = facts.storageTypes;
  let low = 0;
  let high = types.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (types[middle]!.key < key) low = middle + 1;
    else high = middle;
  }
  return types[low]?.key === key ? types[low]!.type : undefined;
}

/** How a runtime type error names a storage key whose type a saved value or default does not fit. */
export function storageKeyPlace(key: string): string {
  return `storage key ${JSON.stringify(key)}`;
}

/**
 * Stores a persistable value that no other value shares, as it is, or removes the key when the value is `null`: a
 * saved value copied before its key ran, an acknowledged write's value, or a captured and validated edit.
 */
export function writeOwnedScriptStorage(
  view: ScriptStorageView,
  key: string,
  value: SerializableRuntimeValue,
): void {
  const entries = view.scriptStorage;
  const position = entryPosition(entries, key);
  const present = entries[position]?.key === key;
  if (value === null) {
    if (present) entries.splice(position, 1);
    return;
  }
  if (present) entries[position]!.value = value;
  else entries.splice(position, 0, { key, value });
}

/** Host-supplied entries in the view's key order; the entries were validated to have unique keys. */
export function sortScriptStorage(
  entries: readonly RuntimeScriptStorageEntrySnapshot[],
): RuntimeScriptStorageEntrySnapshot[] {
  return [...entries].sort((left, right) => (left.key < right.key ? -1 : 1));
}

/** The first position whose key is not below `key`. */
function entryPosition(entries: readonly RuntimeScriptStorageEntrySnapshot[], key: string): number {
  let low = 0;
  let high = entries.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (entries[middle]!.key < key) low = middle + 1;
    else high = middle;
  }
  return low;
}

export function assertPersistable(
  value: SerializableRuntimeValue,
  span: SourceSpan | PlanSourceLocation,
): void {
  const identity = findRuntimeIdentity(value);
  if (identity !== null)
    throw fault(
      "TSV043",
      unsavableMessage(valueKindOf(identity), identity === value ? undefined : valueKindOf(value)),
      span,
    );
}

/**
 * Validates restored script storage, or entries the session made: an array of `{ key, value }` entries with unique
 * string keys and persistable, non-null values, each duration whole. A runtime view (`sorted`) must also be in key
 * order. Returns the first failure message, or `null`.
 */
export function validateScriptStorageEntries(
  value: unknown,
  path: string,
  sorted = false,
): string | null {
  return storageEntriesProblem(value, path, sorted, false);
}

/**
 * `validateScriptStorageEntries` of storage as it comes in from a host, a store or a person (#4130): each value valid
 * by the rules that held before durations were whole is made whole in place, of set members that became equal the
 * first kept. `value` must be the caller's own captured data.
 */
export function admitScriptStorageEntries(value: unknown, path: string): string | null {
  return storageEntriesProblem(value, path, false, true);
}

function storageEntriesProblem(
  value: unknown,
  path: string,
  sorted: boolean,
  admit: boolean,
): string | null {
  if (!Array.isArray(value)) return `${path} must be an array of { key, value } entries.`;
  const keys = new Set<string>();
  let previousKey: string | null = null;
  for (let index = 0; index < value.length; index += 1) {
    const entry: unknown = value[index];
    const entryPath = `${path}[${index}]`;
    if (
      typeof entry !== "object" ||
      entry === null ||
      Array.isArray(entry) ||
      Object.keys(entry).length !== 2 ||
      !Object.hasOwn(entry, "key") ||
      !Object.hasOwn(entry, "value")
    ) {
      return `${entryPath} must be an object with exactly the fields key and value.`;
    }
    // EVIDENCE: validation: the guard above proved a plain object with exactly own key and value fields.
    const { key, value: stored } = entry as { key: unknown; value: unknown };
    if (typeof key !== "string") return `${entryPath}.key must be a string.`;
    if (keys.has(key))
      return `${path} contains the key ${JSON.stringify(messageText(key))} more than once.`;
    if (sorted && previousKey !== null && !(previousKey < key))
      return `${path} must be sorted by key.`;
    keys.add(key);
    previousKey = key;
    const failure = admit
      ? admitCapturedValue(stored, `${entryPath}.value`).failure
      : validateCapturedSerializableValue(stored, `${entryPath}.value`);
    if (failure !== null) return failure;
    // EVIDENCE: validation: the value's validation above accepted this stored value.
    const valid = stored as SerializableRuntimeValue;
    if (valid === null) return `${entryPath}.value must not be null. An absent key has no entry.`;
    if (containsRuntimeIdentity(valid)) {
      return `${entryPath}.value contains a timer, media, or message handle or a speaker reference.`;
    }
  }
  return null;
}
