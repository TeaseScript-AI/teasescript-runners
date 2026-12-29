import type {
  SerializableCameraViewHandle,
  SerializableMediaHandle,
  SerializableMessageHandle,
  SerializablePermanentButtonHandle,
  SerializableRegex,
  SerializableRuntimeAngle,
  SerializableRuntimeCalendarDuration,
  SerializableRuntimeDuration,
  SerializableRuntimeRange,
  SerializableRuntimeScalar,
  SerializableRuntimeTemporal,
  SerializableScriptReference,
  SerializableSpeakerReference,
  SerializableTimerHandle,
} from "../../../values/value-shapes.js";
import type { NativeSet } from "./native-set.js";

/**
 * Ownership: each list, object, dict and set has one holder (a binding, a temporary, or a slot of another collection);
 * storing one that another holder keeps stores a copy (`copyNativeValue`). A rule's result may hold parts of what it
 * read (`NativeView`) until its keeper copies it. An object and a dict are classes over a `Map`, in insertion order; a
 * replaced value keeps its position.
 */
export type NativeValue =
  SerializableRuntimeScalar | NativeList | NativeObject | NativeDict | NativeSet | NativeLeaf;

export type NativeList = NativeValue[];

/**
 * A value that holds no other values and is never changed in place, kept as its frozen canonical record: each kind is
 * listed, so that a new kind of value is classified here (and in `fromCanonical`'s switch) before it can be held.
 */
export type NativeLeaf = Readonly<
  | SerializableRuntimeRange
  | SerializableRuntimeDuration
  | SerializableRuntimeCalendarDuration
  | SerializableRuntimeAngle
  | SerializableRuntimeTemporal
  | SerializableTimerHandle
  | SerializableMediaHandle
  | SerializablePermanentButtonHandle
  | SerializableMessageHandle
  | SerializableCameraViewHandle
  | SerializableSpeakerReference
  | SerializableScriptReference
  | SerializableRegex
>;

/** An object's properties by name, in the order they were first set. */
export class NativeObject {
  public readonly kind = "object";
  public readonly properties: Map<string, NativeValue>;

  public constructor(properties: Map<string, NativeValue> = new Map()) {
    this.properties = properties;
  }
}

/** A dict's entries by key, in insertion order; a removed key added again goes last. */
export class NativeDict {
  public readonly kind = "dict";
  public readonly entries: Map<string, NativeValue>;

  public constructor(entries: Map<string, NativeValue> = new Map()) {
    this.entries = entries;
  }
}

export type NativeComposite = NativeList | NativeObject | NativeDict | NativeSet;

/**
 * A value as a rule reads it: a list, object, dict or set through a read-only type, whose surface keeps the value's
 * contents as they are (a set's `has` may still build the set's index). A native value is a view of itself; a view
 * becomes a value of its own through `copyNativeValue`.
 */
export type NativeView =
  | SerializableRuntimeScalar
  | NativeListView
  | NativeObjectView
  | NativeDictView
  | NativeSetView
  | NativeLeaf;

export type NativeListView = readonly NativeView[];

interface NativeObjectView {
  readonly kind: "object";
  readonly properties: ReadonlyMap<string, NativeView>;
}

interface NativeDictView {
  readonly kind: "dict";
  readonly entries: ReadonlyMap<string, NativeView>;
}

export interface NativeSetView extends Iterable<NativeView> {
  readonly kind: "set";
  readonly size: number;
  has(value: NativeView): boolean;
}

export type NativeCompositeView =
  NativeListView | NativeObjectView | NativeDictView | NativeSetView;

export function isNativeComposite(value: NativeValue): value is NativeComposite;
export function isNativeComposite(value: NativeView): value is NativeCompositeView;
export function isNativeComposite(value: NativeView): boolean {
  return (
    typeof value === "object" &&
    value !== null &&
    (isListView(value) ||
      // By `kind`, which a read-only view has as its class does, and no leaf record has.
      value.kind === "object" ||
      value.kind === "dict" ||
      value.kind === "set")
  );
}

/** Whether `value` is a list: `Array.isArray`, which narrows no read-only array out of a union. */
export function isListView(value: NativeView): value is NativeListView {
  return Array.isArray(value);
}
