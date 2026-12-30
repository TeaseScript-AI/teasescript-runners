import { fromCanonical, toCanonical } from "../native/values/codec.js";
import type { NativeValue } from "../native/values/native-value.js";
import type { PreparedReferenceStep } from "../scopes/prepared-references.js";
import { serializableRecordKeys } from "../values/serializable-values.js";
import type { SerializableRuntimeValue } from "../../values/value-shapes.js";
import { isNativeStackExhaustion } from "../../stack-exhaustion.js";
import { checkpointError } from "./checkpoint-json.js";
import type {
  ActivationRecord,
  SaveRecordLookup,
  SaveRecordNumbering,
  ScopeRecord,
} from "./save-records.js";

// A slot of a save is a value in its canonical encoding, or one of three markers, none of which has a `kind`, so no
// marker reads as a value:
// - `{"unset": true}`: a slot nothing set, `undefined` in life;
// - `{"scope": n}`: a shared record, by its number in the save (`save-records.ts`);
// - `{"reference": {root, path, capturedRoot?, detached}}`: a prepared reference, with the fields of the descriptor in
//   `src/runtime/scopes/prepared-references.ts` and a root that names a slot, a record's binding or a global. How a
//   live descriptor maps to it is not part of this module.

// Every record is written with its keys in one order, which the reader takes as written. Reading takes data a save's
// capture left (`save-envelope.ts`) and runs nothing of it.

/** Where a prepared reference starts: a slot of its own frame, a record's binding, or a global. */
export type SaveReferenceRoot =
  | { readonly slot: number }
  | { readonly scope: ScopeRecord; readonly name: string }
  | { readonly activation: ActivationRecord; readonly name: string }
  | { readonly global: string };

/** A prepared reference as a save holds it, with its record roots as the record objects. */
export class SaveReference {
  public constructor(
    /** `null` only for a detached reference. */
    readonly root: SaveReferenceRoot | null,
    readonly path: readonly PreparedReferenceStep[],
    /** Required for a detached reference, and kept by no other. */
    readonly capturedRoot: NativeValue | undefined,
    readonly detached: boolean,
    /** The last speaker the path reached while it was resolved, which it goes on from (`PathSpeaker`). */
    readonly speaker: { readonly name: string; readonly depth: number } | null,
  ) {
    Object.freeze(this);
  }
}

/** What a slot holds in life: `undefined` is unset. */
export type SaveSlot = NativeValue | undefined | ScopeRecord | SaveReference;

/** A reference's root as a save writes it: records by their numbers. */
export type SavedReferenceRoot =
  | { readonly slot: number }
  | { readonly scope: number; readonly name: string }
  | { readonly activation: number; readonly name: string }
  | { readonly global: string };

export interface SavedReference {
  readonly root: SavedReferenceRoot | null;
  readonly path: readonly PreparedReferenceStep[];
  readonly capturedRoot?: SerializableRuntimeValue;
  readonly detached: boolean;
  readonly speaker?: { readonly name: string; readonly depth: number };
}

/** A slot as a save writes it. */
export type SavedSlot =
  | SerializableRuntimeValue
  | { readonly unset: true }
  | { readonly scope: number }
  | { readonly reference: SavedReference };

/** The canonical value of `value`, every record with its keys in their order. */
export function writeSaveValue(value: NativeValue): SerializableRuntimeValue {
  return structured(() => inKeyOrder(toCanonical(value)), "$");
}

/** The native value of a slot's or a binding's canonical value, as `writeSaveValue` wrote it. */
export function readSaveValue(value: unknown): NativeValue {
  // EVIDENCE: the checksum: the runtime wrote this canonical value.
  const canonical = value as SerializableRuntimeValue;
  return structured(() => fromCanonical(canonical), "$.state");
}

/** The encoding of a slot, numbering the records it names in `records`. */
export function writeSaveSlot(slot: SaveSlot, records: SaveRecordNumbering): SavedSlot {
  if (slot === undefined) return { unset: true };
  if (slot instanceof SaveReference) {
    const root = writeRoot(slot.root, records);
    const path = slot.path.map(writeStep);
    const reference: SavedReference = {
      root,
      path,
      ...(slot.capturedRoot === undefined
        ? {}
        : { capturedRoot: writeSaveValue(slot.capturedRoot) }),
      detached: slot.detached,
      ...(slot.speaker === null
        ? {}
        : { speaker: { name: slot.speaker.name, depth: slot.speaker.depth } }),
    };
    return { reference };
  }
  const scope = records.scopeIndexOf(slot);
  if (scope !== undefined) return { scope };
  // EVIDENCE: invariant: a slot that is neither unset, a reference nor a scope record holds a native value.
  return writeSaveValue(slot as NativeValue);
}

/** The slot a save holds, as `writeSaveSlot` wrote it, its records taken from `records`. */
export function readSaveSlot(value: unknown, records: SaveRecordLookup): SaveSlot {
  if (!isRecord(value) || Object.hasOwn(value, "kind")) return readSaveValue(value);
  if (Object.hasOwn(value, "unset")) return undefined;
  if (Object.hasOwn(value, "scope")) return records.scope(value.scope);
  // EVIDENCE: the checksum: the writer's last marker, `{reference}`.
  return readReference(value.reference as SavedReference, records);
}

function writeRoot(
  root: SaveReferenceRoot | null,
  records: SaveRecordNumbering,
): SavedReferenceRoot | null {
  if (root === null) return null;
  if ("slot" in root) return { slot: root.slot };
  if ("scope" in root) return { scope: records.scope(root.scope), name: root.name };
  if ("activation" in root)
    return { activation: records.activation(root.activation), name: root.name };
  return { global: root.global };
}

/** A step with its keys in their order. */
function writeStep(step: PreparedReferenceStep): PreparedReferenceStep {
  switch (step.kind) {
    case "property":
      return { kind: step.kind, name: step.name };
    case "index":
      return { kind: step.kind, index: step.index };
    case "key":
      return { kind: step.kind, key: step.key };
  }
}

function readReference(saved: SavedReference, records: SaveRecordLookup): SaveReference {
  return new SaveReference(
    readRoot(saved.root, records),
    saved.path.map((step) => ({ ...step })),
    saved.capturedRoot === undefined ? undefined : readSaveValue(saved.capturedRoot),
    saved.detached,
    saved.speaker === undefined ? null : { name: saved.speaker.name, depth: saved.speaker.depth },
  );
}

function readRoot(
  root: SavedReferenceRoot | null,
  records: SaveRecordLookup,
): SaveReferenceRoot | null {
  if (root === null || "slot" in root || "global" in root) return root;
  return "scope" in root
    ? { scope: records.scope(root.scope), name: root.name }
    : { activation: records.activation(root.activation), name: root.name };
}

/**
 * `value` with the keys of every value record in its kind's order (`serializableRecordKeys`), reordered in place:
 * `toCanonical` makes new records, writing lists, sets, objects and dicts in order but copying other records with the
 * keys of the record it was given, which is not always in that order.
 */
function inKeyOrder(value: SerializableRuntimeValue): SerializableRuntimeValue {
  if (!isRecord(value)) return value;
  const work: Record<string, unknown>[] = [value];
  while (work.length > 0) {
    // EVIDENCE: work is non-empty because the loop condition was checked immediately before pop.
    const record = work.pop()!;
    inOrder(record);
    const children = record.items ?? record.entries ?? record.properties;
    if (!Array.isArray(children)) continue;
    const listed = record.kind === "list" || record.kind === "set";
    // A dict's entries and an object's properties hold their value in `value`; toCanonical writes their keys in order.
    for (const child of children) {
      const part = listed ? child : isRecord(child) ? child.value : undefined;
      if (isRecord(part)) work.push(part);
    }
  }
  return value;
}

/** Puts `record`'s keys in the order of its kind, keeping each value. */
function inOrder(record: Record<string, unknown>): void {
  const keys = serializableRecordKeys(String(record.kind));
  const actual = Object.keys(record);
  if (keys === undefined || actual.length !== keys.length)
    throw new Error(`A ${String(record.kind)} value has keys its kind does not list.`);
  if (actual.every((key, index) => key === keys[index])) return;
  for (const key of keys) {
    const part = record[key];
    Reflect.deleteProperty(record, key);
    record[key] = part;
  }
}

/**
 * Runs `step` of reading or writing a save so that a host stack that gives out on a deep value is a structured
 * `TSK002` at `path`, never a raw error.
 */
function structured<T>(step: () => T, path: string): T {
  try {
    return step();
  } catch (error) {
    if (!isNativeStackExhaustion(error)) throw error;
    throw malformed(`${path} is nested deeper than this host can read or write.`, path);
  }
}

/** Whether `value` is an object that is not an array: in captured save data, a plain record. */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Whether `record` has exactly `keys`, in this order. */
export function hasKeys(record: Record<string, unknown>, keys: readonly string[]): boolean {
  const actual = Object.keys(record);
  return actual.length === keys.length && actual.every((key, index) => key === keys[index]);
}

/** Whether `value` is a whole number from 0: a slot's or a record's number. */
export function isIndex(value: unknown): value is number {
  return Number.isSafeInteger(value) && typeof value === "number" && value >= 0;
}

/** `TSK002` at `path`. */
export function malformed(message: string, path: string) {
  return checkpointError("TSK002", message, path);
}
