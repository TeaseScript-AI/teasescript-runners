import type { InstructionPlan, PlanSourceLocation } from "../../plan/model.js";
import type { SourceSpan } from "../../source.js";
import {
  assertPersistable,
  storageKey,
  storageKeyPlace,
  storageKeyType,
  writeOwnedScriptStorage,
} from "../host-data/script-storage.js";
import type { SerializableRuntimeValue } from "../../values/value-shapes.js";
import type { RuntimeSnapshot } from "../snapshot/state.js";
import { assertValueType } from "../values/value-types.js";

/** Where a `save` or `delete` fails: its key, its value (`null` for `delete`), and its instruction. */
export interface StorageWriteSpans {
  readonly key: SourceSpan | PlanSourceLocation;
  readonly value: SourceSpan | PlanSourceLocation | null;
  readonly instruction: SourceSpan | PlanSourceLocation;
}

/**
 * A `save` or `delete` on any session's state once its operands ran, `value` copied before the key ran: the key
 * (`TSR054`), the value persistable (`TSV043`) and of the key's type (`TSR058`), then storage takes that copy at once.
 * Returns the key.
 */
export function writeStorage(
  state: Pick<RuntimeSnapshot, "scriptStorage">,
  plan: InstructionPlan,
  value: SerializableRuntimeValue,
  keyValue: SerializableRuntimeValue,
  spans: StorageWriteSpans,
): string {
  const key = storageKey(keyValue, spans.value === null ? "delete" : "save", spans.key);
  assertPersistable(value, spans.instruction);
  // A saved value has to fit the key's type, which every load of the key relies on (V30 §25).
  const type = value === null ? undefined : storageKeyType(plan, key);
  if (type !== undefined)
    assertValueType(value, { type, place: storageKeyPlace(key) }, spans.value!);
  writeOwnedScriptStorage(state, key, value);
  return key;
}
