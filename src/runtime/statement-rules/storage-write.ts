import type { PlanSourceLocation } from "../../plan/model.js";
import type { ProgramFacts } from "../../plan/program-facts.js";
import type { SourceSpan } from "../../source.js";
import { ownFault } from "../errors.js";
import {
  type ParkedActions,
  assertEventSequenceCapacity,
  type OwingState,
  owedCompletionEvents,
  takeSequenceOwing,
} from "../operations/support.js";
import type { ActionRequestedEvent } from "../events.js";
import {
  assertPersistable,
  storageKey,
  storageKeyPlace,
  storageKeyType,
  writeOwnedScriptStorage,
} from "../host-data/script-storage.js";
import { cloneCapturedSerializableValue } from "../values/serializable-values.js";
import type { SerializableRuntimeValue } from "../../values/value-shapes.js";
import type { RuntimeSnapshot } from "../snapshot/state.js";
import {
  ACTION_COMPLETION_EVENTS,
  type ActionOwnerField,
  type RuntimeStorageWriteActionSnapshot,
} from "../actions/model.js";
import { assertValueType } from "../values/value-types.js";

import { copySpan } from "../../plan/source-location.js";

/** A storage write's fields that do not name its owner: what any session's write record holds. */
export type StorageWriteActionCore = Omit<RuntimeStorageWriteActionSnapshot, ActionOwnerField>;

/** The fields a `save` or `delete` reads and writes of a session's state, whose actions keep their events' room. */
export type StorageWriteState = OwingState &
  Pick<
    RuntimeSnapshot,
    | "scriptStorage"
    | "scriptStoragePersistent"
    | "nextActionId"
    | "nextEventSequence"
    | "currentSessionTimeMs"
  >;

/** Where a `save` or `delete` fails: its key, its value (`null` for `delete`), and its instruction. */
export interface StorageWriteSpans {
  readonly key: SourceSpan | PlanSourceLocation;
  readonly value: SourceSpan | PlanSourceLocation | null;
  readonly instruction: SourceSpan | PlanSourceLocation;
}

/**
 * A `save` or `delete` once its operands ran, `value` copied before the key ran: the key's text (`storageKey`), the value
 * persistable (`TSV043`) and of its type; then session-local storage changes at once and `write` is `null`, or the write
 * to the slot waits, `owner`'s fields after its number (`TSR051` when out of numbers), with room for its events and those
 * of the state's actions and of `parked()`.
 */
export function requestStorageWrite<Owner extends object>(
  state: StorageWriteState,
  facts: ProgramFacts,
  value: SerializableRuntimeValue,
  keyValue: SerializableRuntimeValue,
  spans: StorageWriteSpans,
  owner: () => Owner,
  parked: () => ParkedActions,
): { readonly key: string; readonly write: (StorageWriteActionCore & Owner) | null } {
  const use = spans.value === null ? "delete" : "save";
  const { text: key, slot } = storageKey(keyValue, use, spans.key, facts.keys);
  assertPersistable(value, spans.instruction);
  // A saved value has to fit the key's type, which every load of the key relies on (V30 §25).
  const type = value === null ? undefined : storageKeyType(facts, key);
  if (type !== undefined)
    assertValueType(value, { type, place: storageKeyPlace(key) }, spans.value!);
  if (!state.scriptStoragePersistent) {
    // The value was copied before the key ran, so storage takes that copy.
    writeOwnedScriptStorage(state, slot, value);
    return { key, write: null };
  }
  if (!Number.isSafeInteger(state.nextActionId) || state.nextActionId >= Number.MAX_SAFE_INTEGER) {
    throw ownFault("TSR051", "The session has used up its action numbers.", spans.instruction);
  }
  const owed = owedCompletionEvents(state, parked());
  // The request, the completion, a possible failure warning, and every active action's own completions.
  assertEventSequenceCapacity(
    state,
    1 + ACTION_COMPLETION_EVENTS.storageWrite + owed,
    spans.instruction,
  );
  const requestEventSequence = takeSequenceOwing(state, owed);
  const head: Pick<StorageWriteActionCore, "kind" | "actionId"> = {
    kind: "storageWrite",
    actionId: state.nextActionId,
  };
  const tail: Omit<StorageWriteActionCore, "kind" | "actionId"> = {
    createdAtMs: state.currentSessionTimeMs,
    key: slot,
    value,
    requestEventSequence,
  };
  // The owner's fields stand after the action number, as a snapshot's record orders them.
  const write: StorageWriteActionCore & Owner = Object.freeze(
    Object.assign({}, head, owner(), tail),
  );
  state.nextActionId += 1;
  return { key, write };
}

/** The `actionRequested` event of a persistent write `write`, any session's, holding a copy of its value. */
export function storageWriteRequested<Write extends StorageWriteActionCore>(
  write: Write,
  span: SourceSpan | PlanSourceLocation,
): Omit<ActionRequestedEvent<object>, "action"> & { readonly action: Write } {
  return Object.freeze({
    kind: "actionRequested",
    sequence: write.requestEventSequence,
    action: { ...write, value: cloneCapturedSerializableValue(write.value) },
    span: copySpan(span),
  });
}
