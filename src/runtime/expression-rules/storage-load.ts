import type { PlanSourceLocation, TypePlan } from "../../plan/model.js";
import type { SourceSpan } from "../../source.js";
import type { StartValueOwner } from "../../start-value-rules.js";
import {
  findScriptStorageEntry,
  type RuntimeScriptStorageEntrySnapshot,
  type StorageKey,
  storageKeyPlace,
} from "../host-data/script-storage.js";
import { mergedReading, readExpected } from "../values/expected-reading.js";
import type { SerializableRuntimeValue } from "../../values/value-shapes.js";
import {
  assertValueType,
  storedAbandonedReading,
  storedFieldMismatch,
  storedRepairRefused,
  storedValueMismatch,
  type StoreChecks,
  storeMismatch,
} from "../values/value-types.js";

/**
 * What a `load` finds under its key: the stored value that fits, or that its default is needed, whether because nothing
 * is stored there (`missing`), with the stored record the default repairs, else `null`.
 */
export type StoredForLoad =
  | { readonly fits: true; readonly value: SerializableRuntimeValue }
  | {
      readonly fits: false;
      readonly missing: boolean;
      readonly record: SerializableRuntimeValue | null;
    };

/**
 * The stored value of `key` as a `load` of `type` reads it (V30 §25): one that does not fit is ignored, with `TSW016`
 * given to `warn`, and stays stored. With `repair` (`StorageLoadExpressionPlan.repair`) it is read by field
 * (`readExpected`): a value the default repairs is kept for it, unwarned until the repair (`acceptedLoadDefault`).
 */
export function storedForLoad(
  storage: { readonly scriptStorage: RuntimeScriptStorageEntrySnapshot[] },
  { text: key, slot }: StorageKey,
  type: TypePlan | null,
  repair: boolean,
  warn: (message: string) => void,
): StoredForLoad {
  const entry = findScriptStorageEntry(storage, slot);
  if (entry === undefined) return { fits: false, missing: true, record: null };
  if (repair && type !== null) {
    const reading = readExpected(entry.value, type, false);
    if (reading.kind === "whole") return { fits: true, value: entry.value };
    if (reading.kind !== "none") return { fits: false, missing: false, record: entry.value };
  }
  const warning = type === null ? null : storedValueMismatch(key, entry.value, type);
  if (warning === null) return { fits: true, value: entry.value };
  warn(warning);
  return { fits: false, missing: false, record: null };
}

/**
 * A `load`'s default once evaluated, in the stored value's place: it fits the load's `type`, or is `null` (`TSR058` at
 * `span`, naming `key`), then repairs `record`, the stored value its load kept (ADR 0021 rule 6.5), with `TSW016` given
 * to `warn` (`repairedLoad`). `start`: whose start value runs, else `null` (`TypeChecks`).
 */
export function acceptedLoadDefault(
  key: string,
  type: TypePlan | null,
  record: SerializableRuntimeValue | null,
  fallback: SerializableRuntimeValue,
  span: SourceSpan | PlanSourceLocation,
  warn: (message: string) => void,
  stores: () => readonly StoreChecks[],
  start: StartValueOwner | null,
): SerializableRuntimeValue {
  if (type === null) return fallback;
  assertValueType(
    fallback,
    { type: { kind: "union", members: [type, { kind: "null" }] }, place: storageKeyPlace(key) },
    span,
    start,
  );
  return record === null ? fallback : repairedLoad(key, type, record, fallback, warn, stores);
}

/**
 * `record`, the stored value a load of `key` kept for its default, repaired from `fallback`, the default once checked
 * (`mergedReading`): `TSW016` given to `warn` for each part it repaired, or once for the whole default where it has
 * nothing for a part (#5087), or where a rescued value does not fit each of `stores`, the checks of a `save` under the
 * key and of the place the load's result goes to (#8371).
 */
export function repairedLoad(
  key: string,
  type: TypePlan,
  record: SerializableRuntimeValue,
  fallback: SerializableRuntimeValue,
  warn: (message: string) => void,
  stores: () => readonly StoreChecks[],
): SerializableRuntimeValue {
  const merged = mergedReading(record, fallback, type, false);
  if (merged.kind === "abandoned") {
    warn(storedAbandonedReading(key, merged.at));
    return fallback;
  }
  if (merged.rescued)
    for (const checks of stores()) {
      const mismatch = storeMismatch(merged.value, checks);
      if (mismatch === null) continue;
      warn(storedRepairRefused(key, mismatch));
      return fallback;
    }
  for (const field of merged.repaired) warn(storedFieldMismatch(key, field));
  return merged.value;
}
