import { hasExactKeys } from "../../values/records.js";
import { isStoredAngleRecord } from "../../angle.js";
import {
  isStoredCalendarDurationRecord,
  isStoredDurationRecord,
  isWholeMilliseconds,
  wholeDuration,
} from "../../duration.js";
import { captureExternalData, type ExternalDataFailure } from "../../external-data-capture.js";
import { compileRegex, isCanonicalRegexFlags } from "../../regex.js";
import {
  hasIdentity,
  VALUE_KIND_NAMES,
  VALUE_KINDS,
  valueKindOf,
} from "../../values/value-kinds.js";
import { isLastingId } from "../../lasting-id.js";
import { isValidDate, isValidEpochMilliseconds, isValidTime } from "../../temporal.js";
import { isPlainRecord } from "./plain-data.js";
import type { ScriptFiles } from "./script-files.js";
import { recordValidationTestPeak, recordValidationTestWork } from "../../validation-testing.js";
import type {
  SerializableRuntimeDict,
  SerializableRuntimeDictEntry,
  SerializableRuntimeList,
  SerializableRuntimeObject,
  SerializableRuntimeProperty,
  SerializableRuntimeScalar,
  SerializableRuntimeSet,
  SerializableRuntimeValue,
} from "../../values/value-shapes.js";

export class SerializableValueError extends Error {
  public constructor(
    readonly code: "cyclic" | "invalid",
    message: string,
  ) {
    super(message);
    this.name = "SerializableValueError";
  }
}

export function createSerializableList(
  items: readonly SerializableRuntimeValue[],
): SerializableRuntimeList {
  // EVIDENCE: validation: cloneSerializableValue captures and validates the list and preserves its kind.
  return cloneSerializableValue({
    kind: "list",
    // EVIDENCE: validation: the readonly input is only read during capture; the result has independent mutable items.
    items: items as SerializableRuntimeValue[],
  }) as SerializableRuntimeList;
}

/** Creates an independent list from engine-owned, already validated values. */
export function createCapturedSerializableList(
  items: readonly SerializableRuntimeValue[],
): SerializableRuntimeList {
  return { kind: "list", items: items.map((item) => cloneCapturedSerializableValue(item)) };
}

export function createSerializableObject(
  properties: readonly SerializableRuntimeProperty[],
): SerializableRuntimeObject {
  // EVIDENCE: validation: cloneSerializableValue captures and validates the object and preserves its kind.
  return cloneSerializableValue({
    kind: "object",
    // EVIDENCE: validation: the readonly properties are only read during capture into an independent result.
    properties: properties as SerializableRuntimeProperty[],
  }) as SerializableRuntimeObject;
}

/** Creates an independent object from engine-owned, already validated values. */
export function createCapturedSerializableObject(
  properties: readonly SerializableRuntimeProperty[],
): SerializableRuntimeObject {
  return {
    kind: "object",
    properties: properties.map((property) => ({
      name: property.name,
      value: cloneCapturedSerializableValue(property.value),
    })),
  };
}

export function createSerializableSet(
  items: readonly SerializableRuntimeValue[],
): SerializableRuntimeSet {
  const capture = captureExternalData(items, "$.items");
  if (!capture.ok) throw serializableCaptureError(capture.failure);
  if (!Array.isArray(capture.value)) {
    throw new SerializableValueError("invalid", "Serializable set items must be an array.");
  }

  const failure = validateSerializableValueInternal({ kind: "list", items: capture.value }, "$");
  if (failure !== null) throw new SerializableValueError("invalid", failure);
  // EVIDENCE: validation: the captured items were just validated as runtime values.
  const captured = capture.value as SerializableRuntimeValue[];
  // The capture made new items that nothing else holds, so the set takes them as they are.
  const set: SerializableRuntimeSet = { kind: "set", items: [] };
  for (const item of captured) addOwnedSerializableSetValue(set, item);
  return set;
}

/** Creates a set of copies of engine-owned, already validated values; the first of equal values is kept. */
export function createCapturedSerializableSet(
  items: readonly SerializableRuntimeValue[],
): SerializableRuntimeSet {
  const set: SerializableRuntimeSet = { kind: "set", items: [] };
  for (const item of items) addSerializableSetValue(set, item);
  return set;
}

export function cloneSerializableValue(value: SerializableRuntimeValue): SerializableRuntimeValue {
  const captured = captureAndValidateSerializableValue(value);
  if (captured.failure !== null) {
    throw new SerializableValueError(
      captured.failure.includes("cyclic runtime value") ? "cyclic" : "invalid",
      captured.failure,
    );
  }
  return captured.value!;
}

/**
 * Clones already captured/validated engine data without a second validation pass. Validated data holds only finite
 * numbers, text, truth values, and `null` as primitives, so a primitive is a scalar and is its own copy.
 */
export function cloneCapturedSerializableValue(
  value: SerializableRuntimeValue,
): SerializableRuntimeValue {
  if (typeof value !== "object" || value === null) return value;
  const root = cloneSerializableNode(value);
  if (!isComposite(value)) return root;

  const work: Array<readonly [CompositeValue, CompositeValue]> = [
    [
      value,
      // EVIDENCE: validation: the non-scalar root clone preserves the composite kind of the source.
      root as CompositeValue,
    ],
  ];
  // Each nested record is cloned into its slot; a nested composite is queued to fill its own slots.
  const cloneInto = (nested: SerializableRuntimeRecord): SerializableRuntimeValue => {
    const cloned = cloneSerializableNode(nested);
    if (isComposite(nested)) {
      // EVIDENCE: validation: cloneSerializableNode preserves the composite kind checked on nested.
      work.push([nested, cloned as CompositeValue]);
    }
    return cloned;
  };
  let copiedItems = 0;
  while (work.length > 0) {
    const [source, target] = work.pop()!;
    if (source.kind === "list" || source.kind === "set") {
      // The clone starts with the source's items, so only a record is replaced by its own copy.
      const items = source.items;
      copiedItems += items.length;
      // EVIDENCE: validation: work pairs each list or set source with its newly allocated clone of the same kind.
      const targetItems = (target as SerializableRuntimeList | SerializableRuntimeSet).items;
      // The length is read once: item arrays come in several V8 representations, so a load per round is megamorphic.
      for (let index = 0, length = items.length; index < length; index += 1) {
        const item = items[index]!;
        if (typeof item === "object" && item !== null) targetItems[index] = cloneInto(item);
      }
    } else if (source.kind === "dict") {
      // EVIDENCE: validation: work pairs each dict source with its newly allocated dict clone.
      const targetEntries = (target as SerializableRuntimeDict).entries;
      for (let index = 0; index < source.entries.length; index += 1) {
        const entry = source.entries[index]!;
        const entryValue = entry.value;
        targetEntries[index] = {
          key: entry.key,
          value:
            typeof entryValue === "object" && entryValue !== null
              ? cloneInto(entryValue)
              : entryValue,
        };
      }
    } else {
      // EVIDENCE: validation: the remaining composite source and its paired clone are objects.
      const targetProperties = (target as SerializableRuntimeObject).properties;
      for (let index = 0; index < source.properties.length; index += 1) {
        const property = source.properties[index]!;
        const propertyValue = property.value;
        targetProperties[index] = {
          name: property.name,
          value:
            typeof propertyValue === "object" && propertyValue !== null
              ? cloneInto(propertyValue)
              : propertyValue,
        };
      }
    }
  }
  if (copiedItems > 0) recordValidationTestWork("copiedListItems", copiedItems);
  return root;
}

/** A value that is not a scalar: a record with a `kind`. */
type SerializableRuntimeRecord = Exclude<SerializableRuntimeValue, SerializableRuntimeScalar>;

/** A value that holds other values of any kind, which a copy copies in turn. */
type CompositeValue =
  | SerializableRuntimeList
  | SerializableRuntimeSet
  | SerializableRuntimeObject
  | SerializableRuntimeDict;

/** The `kind` of each record that holds other values, whose `==` compares its parts (`VALUE_KINDS`). */
const COMPOSITE_RECORDS: ReadonlySet<string> = new Set(
  VALUE_KIND_NAMES.filter((kind) => VALUE_KINDS[kind].equality === "parts").map(
    (kind) => VALUE_KINDS[kind].stored,
  ),
);

function isComposite(value: SerializableRuntimeRecord): value is CompositeValue {
  return COMPOSITE_RECORDS.has(value.kind);
}

/**
 * Whether a value holds one with an identity (`hasIdentity`), a speaker reference or a handle: identities the runtime
 * allocates for the current session, which host data and stored values cannot carry. Lists, sets, objects, and dicts
 * are checked iteratively at every depth.
 */
export function containsRuntimeIdentity(value: SerializableRuntimeValue): boolean {
  return findRuntimeIdentity(value) !== null;
}

/**
 * The first value with an identity in `value`, a speaker reference or a handle, which exist only in the session: in
 * the order the value is written, as the compiler meets the parts of its type, so a message names the same one.
 */
export function findRuntimeIdentity(
  value: SerializableRuntimeValue,
): SerializableRuntimeValue | null {
  const work: SerializableRuntimeValue[] = [value];
  while (work.length > 0) {
    const current = work.pop()!;
    if (typeof current !== "object" || current === null) continue;
    if (hasIdentity(valueKindOf(current))) return current;
    // Pushed last first, so that the first part is taken next.
    switch (current.kind) {
      case "list":
      case "set":
        for (let index = current.items.length - 1; index >= 0; index -= 1)
          work.push(current.items[index]!);
        break;
      case "object":
        for (let index = current.properties.length - 1; index >= 0; index -= 1)
          work.push(current.properties[index]!.value);
        break;
      case "dict":
        for (let index = current.entries.length - 1; index >= 0; index -= 1)
          work.push(current.entries[index]!.value);
        break;
      default:
        break;
    }
  }
  return null;
}

/**
 * A copy of a record without copies of the values it holds: a list or set starts with the source's items, and an object
 * or dict with empty slots. The caller copies the records it holds into it.
 */
function cloneSerializableNode(value: SerializableRuntimeRecord): SerializableRuntimeValue {
  switch (value.kind) {
    case "set":
      return { kind: "set", items: value.items.slice() };
    case "list":
      return { kind: "list", items: value.items.slice() };
    case "object":
      return { kind: "object", properties: new Array(value.properties.length) };
    case "dict":
      return { kind: "dict", entries: new Array(value.entries.length) };
    default:
      // A record without parts holds only its own fields.
      return { ...value };
  }
}

export function getSerializableProperty(
  object: SerializableRuntimeObject,
  name: string,
): SerializableRuntimeValue | undefined {
  return object.properties.find((property) => property.name === name)?.value;
}

/**
 * A dict builds its index at its first key operation, in work in proportion to its entries, as making it took: a copy,
 * a restored dict, or one from the host is a new dict. `clear()` drops it. The entries change only through the
 * functions below, which keep the index exact. They stay the dict's value, which checkpoints keep, and nothing reads
 * the order of an index.
 */
const dictIndexes = new WeakMap<
  SerializableRuntimeDict,
  Map<string, SerializableRuntimeDictEntry>
>();

function dictIndex(dict: SerializableRuntimeDict): Map<string, SerializableRuntimeDictEntry> {
  let index = dictIndexes.get(dict);
  if (index === undefined) {
    index = new Map();
    for (const entry of dict.entries) index.set(entry.key, entry);
    dictIndexes.set(dict, index);
  }
  return index;
}

/** The entry of a dict key, or `undefined` when the dict has no such key. */
export function getSerializableDictEntry(
  dict: SerializableRuntimeDict,
  key: string,
): SerializableRuntimeDictEntry | undefined {
  return dictIndex(dict).get(key);
}

/**
 * Stores an engine-owned value that no other value shares, as it is, under a key: a new key is added at the end, and a
 * replaced entry keeps its position.
 */
export function setOwnedSerializableDictValue(
  dict: SerializableRuntimeDict,
  key: string,
  value: SerializableRuntimeValue,
): void {
  const index = dictIndex(dict);
  const existing = index.get(key);
  if (existing !== undefined) {
    existing.value = value;
    return;
  }
  const entry = { key, value };
  dict.entries.push(entry);
  index.set(key, entry);
}

/** Keys up to this long are kept as they are: about twice a hashed key, `#` and up to 16 digits. */
const EXACT_KEY_LENGTH = 32;

/**
 * A member's key in a kept index: its whole key when that is short, else `#` and a hash of it, with the whole key in
 * `whole` to tell apart members whose hashes collide; so a kept key has at most 32 code units (`EXACT_KEY_LENGTH`),
 * whatever a set's width or depth. No whole value key starts with `#`.
 */
function memberKey(
  whole: string,
  bounded: boolean,
): { readonly key: string; readonly whole: string | null } {
  return !bounded || whole.length <= EXACT_KEY_LENGTH
    ? { key: whole, whole: null }
    : { key: `#${textHash(whole)}`, whole };
}

/** A 53-bit hash of a text (cyrb53), the same in every host. */
function textHash(text: string): number {
  let first = 0xdeadbeef;
  let second = 0x41c6ce57;
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    first = Math.imul(first ^ code, 2654435761);
    second = Math.imul(second ^ code, 1597334677);
  }
  return finishedHash(first, second);
}

/** cyrb53's final mix of its two 32-bit lanes into 53 bits. */
function finishedHash(first: number, second: number): number {
  first = Math.imul(first ^ (first >>> 16), 2246822507);
  first ^= Math.imul(second ^ (second >>> 13), 3266489909);
  second = Math.imul(second ^ (second >>> 16), 2246822507);
  second ^= Math.imul(first ^ (first >>> 13), 3266489909);
  return 4294967296 * (2097151 & second) + (first >>> 0);
}

/**
 * A set's members by `==`, found by key, not by comparing pairs: numbers, booleans, `null` and, by `textAsItself`, text
 * as themselves (a `Set` compares `-0` and `0` as `==` does, but V8 may flatten a joined text it holds, a copy that
 * lives as long as the text), others under `key`. A kept index (`bounded`) holds a long key as its hash (`memberKey`),
 * so a lookup keys again the members sharing that hash; a passing one holds whole keys.
 */
export class MemberIndex<V extends object | string | number | boolean | null> {
  readonly #scalars = new Set<SerializableRuntimeScalar>();
  readonly #keyed = new Map<string, V[]>();
  readonly #key: (value: V) => string;
  readonly #bounded: boolean;
  readonly #textAsItself: boolean;
  #size = 0;

  /**
   * `key` gives a member's whole key: equal exactly for members equal by `==`, the same each time a value is keyed, and
   * never starting with `#`, which a hashed key takes.
   */
  public constructor(key: (value: V) => string, bounded: boolean, textAsItself: boolean) {
    this.#key = key;
    this.#bounded = bounded;
    this.#textAsItself = textAsItself;
  }

  /** The number of members indexed. */
  public get size(): number {
    return this.#size;
  }

  /** The member equal (`==`) to `value`, or `undefined`; for a member held as itself, `value`. */
  public find(value: V): V | undefined {
    if (this.#heldAsItself(value)) return this.#scalars.has(value) ? value : undefined;
    const { key, whole } = memberKey(this.#key(value), this.#bounded);
    const bucket = this.#keyed.get(key);
    if (bucket === undefined) return undefined;
    return whole === null ? bucket[0] : bucket.find((item) => this.#key(item) === whole);
  }

  /**
   * Indexes `member`, a value equal to `value` (by default `value` itself), unless a member equal to it is indexed;
   * returns whether it did.
   */
  public add(value: V, member: V = value): boolean {
    if (this.#heldAsItself(value)) {
      if (this.#scalars.has(value)) return false;
      this.#scalars.add(value);
    } else {
      const { key, whole } = memberKey(this.#key(value), this.#bounded);
      const bucket = this.#keyed.get(key);
      if (bucket === undefined) this.#keyed.set(key, [member]);
      else if (whole === null || bucket.some((item) => this.#key(item) === whole)) return false;
      else bucket.push(member);
    }
    this.#size += 1;
    return true;
  }

  /**
   * Removes the member equal (`==`) to `value` from the index: that member (for one held as itself, `value`), or
   * `undefined` where there is none.
   */
  public remove(value: V): V | undefined {
    if (this.#heldAsItself(value)) {
      if (!this.#scalars.delete(value)) return undefined;
      this.#size -= 1;
      return value;
    }
    const { key, whole } = memberKey(this.#key(value), this.#bounded);
    const bucket = this.#keyed.get(key);
    if (bucket === undefined) return undefined;
    const at = whole === null ? 0 : bucket.findIndex((item) => this.#key(item) === whole);
    if (at === -1) return undefined;
    const member = bucket[at]!;
    if (bucket.length === 1) this.#keyed.delete(key);
    else bucket.splice(at, 1);
    this.#size -= 1;
    return member;
  }

  #heldAsItself(value: V): value is V & SerializableRuntimeScalar {
    if (typeof value === "string") return this.#textAsItself;
    return value === null || typeof value !== "object";
  }
}

/**
 * The index of each canonical set's members, built at first use and kept between operations. A set's items change
 * only through the functions below and by `clear()`, which empties them, so a count that no longer matches means the
 * index must be built again; a copy of a set builds its own when first needed.
 */
const setMemberships = new WeakMap<SerializableRuntimeSet, MemberIndex<SerializableRuntimeValue>>();

function membership(set: SerializableRuntimeSet): MemberIndex<SerializableRuntimeValue> {
  const known = setMemberships.get(set);
  if (known !== undefined && known.size === set.items.length) return known;
  const built = new MemberIndex<SerializableRuntimeValue>((value) => valueKey(value), true, false);
  for (const item of set.items) built.add(item);
  setMemberships.set(set, built);
  return built;
}

/** Adds a copy of an engine-owned value unless the set already has an equal (`==`) member; returns whether it did. */
export function addSerializableSetValue(
  set: SerializableRuntimeSet,
  value: SerializableRuntimeValue,
): boolean {
  return addMember(set, value, true);
}

/**
 * Adds an engine-owned value that no other value shares, as it is, unless the set already has an equal (`==`) member;
 * returns whether it did.
 */
export function addOwnedSerializableSetValue(
  set: SerializableRuntimeSet,
  value: SerializableRuntimeValue,
): boolean {
  return addMember(set, value, false);
}

function addMember(
  set: SerializableRuntimeSet,
  value: SerializableRuntimeValue,
  copy: boolean,
): boolean {
  const known = membership(set);
  if (known.find(value) !== undefined) return false;
  const item = copy ? cloneCapturedSerializableValue(value) : value;
  known.add(value, item);
  set.items.push(item);
  return true;
}

export function removeSerializableSetValue(
  set: SerializableRuntimeSet,
  value: SerializableRuntimeValue,
): boolean {
  const member = membership(set).remove(value);
  if (member === undefined) return false;
  set.items.splice(set.items.indexOf(member), 1);
  return true;
}

export function serializableSetContains(
  set: SerializableRuntimeSet,
  value: SerializableRuntimeValue,
): boolean {
  return membership(set).find(value) !== undefined;
}

export function clearSerializableSet(set: SerializableRuntimeSet): void {
  set.items.length = 0;
  setMemberships.delete(set);
}

/**
 * A list, set, object or dict as its key reads it: a list's items in order, a set's in any, or the named parts of an
 * object or a dict. Each form of a value gives its own (`canonicalShape`, `nativeShape`), and one function keys both.
 */
export type KeyShape<V> =
  | { readonly kind: "list" | "set"; readonly items: Iterable<V> }
  | { readonly kind: "object" | "dict"; readonly named: Iterable<readonly [string, V]> };

/**
 * A text that is equal for two values exactly when they are equal (`==`): objects and dicts compare regardless of
 * property or entry order and sets regardless of member order, and handles and speakers by identity. Every text is
 * prefix-free, so the texts of the parts of a value join without ambiguity. Deep values are keyed without native
 * recursion. `ordered.parts` grows by the parts it sorts: a dict's entries, an object's properties, a set's member keys.
 */
export function valueKey(value: SerializableRuntimeValue, ordered?: { parts: number }): string {
  return assembledKey(value, canonicalShape, ordered);
}

/** A canonical value's shape, or its leaf key. */
function canonicalShape(
  value: SerializableRuntimeValue,
): KeyShape<SerializableRuntimeValue> | string {
  const leaf = leafKey(value);
  if (leaf !== undefined) return leaf;
  // EVIDENCE: invariant: leafKey keys every value that is not a list, set, object, or dict.
  const composite = value as CompositeValue;
  switch (composite.kind) {
    case "list":
    case "set":
      return { kind: composite.kind, items: composite.items };
    case "object":
      return {
        kind: "object",
        named: composite.properties.map(({ name, value }) => [name, value] as const),
      };
    case "dict":
      return {
        kind: "dict",
        named: composite.entries.map(({ key, value }) => [key, value] as const),
      };
  }
}

/** The key `valueKey` describes, of a value of either form, whose parts and leaves `shape` gives. */
export function assembledKey<V>(
  value: V,
  shape: (value: V) => KeyShape<V> | string,
  ordered?: { parts: number },
): string {
  interface KeyFrame {
    readonly open: string;
    readonly close: string;
    /** Before each part: an object's property name or a dict's key, as text. */
    readonly labels: readonly string[] | null;
    readonly parts: readonly V[];
    /** For a set, whose members have no order: the member keys are sorted. */
    readonly unordered: boolean;
    readonly keys: string[];
  }
  const frame = (composite: KeyShape<V>): KeyFrame => {
    if ("items" in composite) {
      const set = composite.kind === "set";
      const parts = [...composite.items];
      return {
        open: set ? "(" : "[",
        close: set ? ")" : "]",
        labels: null,
        parts,
        unordered: set,
        keys: [],
      };
    }
    const sorted = [...composite.named].sort(([left], [right]) =>
      left < right ? -1 : left > right ? 1 : 0,
    );
    if (ordered !== undefined) ordered.parts += sorted.length;
    const object = composite.kind === "object";
    return {
      open: object ? "{" : "<",
      close: object ? "}" : ">",
      labels: sorted.map(([name]) => textKey(name)),
      parts: sorted.map(([, part]) => part),
      unordered: false,
      keys: [],
    };
  };
  const root = shape(value);
  if (typeof root === "string") return root;
  const stack: KeyFrame[] = [frame(root)];
  let key = "";
  while (stack.length > 0) {
    const top = stack.at(-1)!;
    if (top.keys.length < top.parts.length) {
      const part = shape(top.parts[top.keys.length]!);
      if (typeof part === "string") top.keys.push(part);
      else stack.push(frame(part));
      continue;
    }
    stack.pop();
    if (top.unordered) {
      if (ordered !== undefined) ordered.parts += top.keys.length;
      top.keys.sort();
    }
    let text = top.open;
    for (let index = 0; index < top.keys.length; index += 1)
      text += (top.labels?.[index] ?? "") + top.keys[index]!;
    text += top.close;
    if (stack.length === 0) key = text;
    else stack.at(-1)!.keys.push(text);
  }
  return key;
}

/** The key of a value that holds no other values, or `undefined` for a list, set, object, or dict. */
export function leafKey(value: SerializableRuntimeValue): string | undefined {
  if (value === null) return "z";
  if (typeof value === "string") return textKey(value);
  if (typeof value === "number") return `n${numberText(value)};`;
  if (typeof value === "boolean") return value ? "t" : "f";
  switch (value.kind) {
    case "duration":
      return `u${numberText(value.milliseconds)};`;
    case "calendarDuration":
      return `U${numberText(value.months)}:${numberText(value.days)}:${numberText(value.milliseconds)};`;
    case "angle":
      return `a${numberText(value.degrees)};`;
    case "date":
      return `d${value.year}-${value.month}-${value.day};`;
    case "time":
      return `c${value.hour}:${value.minute}:${value.second}.${value.millisecond};`;
    case "datetime":
      return `D${value.year}-${value.month}-${value.day}T${value.hour}:${value.minute}:${value.second}.${value.millisecond};`;
    case "absoluteDateTime":
      return `T${value.epochMilliseconds};`;
    case "range":
      return `r${numberText(value.start)}:${numberText(value.end)}:${value.inclusive ? 1 : 0};`;
    case "speakerReference":
      return `p${value.speakerId};`;
    case "timerHandle":
      return `h${value.timerId};`;
    case "mediaHandle":
      return `m${value.mediaId};`;
    case "permanentButtonHandle":
      return `b${value.buttonId};`;
    case "messageHandle":
      return `g${value.messageId};`;
    case "cameraView":
      return "c;";
    case "script":
      return value.lastingId === undefined ? `x${textKey(value.path)}` : `X${value.lastingId};`;
    case "regex":
      return `e${textKey(value.source)}${textKey(value.flags)}`;
    default:
      return undefined;
  }
}

/** Text with its length first, so a key that holds it stays prefix-free. */
function textKey(text: string): string {
  return `s${text.length}:${text}`;
}

/** A number as `==` compares it: `-0` is `0`. */
function numberText(value: number): string {
  return String(value === 0 ? 0 : value);
}

/**
 * Objects compare property names and values regardless of property order, dicts compare keys and values regardless of
 * entry order, lists compare elements in order, and sets compare members regardless of insertion order. Handles and
 * speaker references compare identity, and regexes their pattern and flags.
 */
export function serializableEquals(
  left: SerializableRuntimeValue,
  right: SerializableRuntimeValue,
): boolean {
  // Scalar children are compared as soon as their container is visited, before any nested list, object, or set, and
  // nested values use an explicit stack, so deep values never exhaust the native call stack.
  const pending: DeferredComparison[] = [];
  if (!equalsOrDefer(left, right, pending)) return false;
  while (pending.length > 0) {
    const next = pending.pop()!;
    if (next.kind === "set") {
      const known = membership(next.right);
      if (!next.left.items.every((item) => known.find(item) !== undefined)) return false;
    } else if (next.kind === "list") {
      for (let index = 0; index < next.left.items.length; index += 1) {
        if (!equalsOrDefer(next.left.items[index]!, next.right.items[index]!, pending))
          return false;
      }
    } else if (next.kind === "dict") {
      const rightValues = new Map(next.right.entries.map((entry) => [entry.key, entry.value]));
      for (const entry of next.left.entries) {
        if (!rightValues.has(entry.key)) return false;
        if (!equalsOrDefer(entry.value, rightValues.get(entry.key)!, pending)) return false;
      }
    } else {
      const rightValues = new Map(
        next.right.properties.map((property) => [property.name, property.value]),
      );
      for (const property of next.left.properties) {
        if (!rightValues.has(property.name)) return false;
        if (!equalsOrDefer(property.value, rightValues.get(property.name)!, pending)) return false;
      }
    }
  }
  return true;
}

type DeferredComparison =
  | {
      readonly kind: "list";
      readonly left: SerializableRuntimeList;
      readonly right: SerializableRuntimeList;
    }
  | {
      readonly kind: "object";
      readonly left: SerializableRuntimeObject;
      readonly right: SerializableRuntimeObject;
    }
  | {
      readonly kind: "set";
      readonly left: SerializableRuntimeSet;
      readonly right: SerializableRuntimeSet;
    }
  | {
      readonly kind: "dict";
      readonly left: SerializableRuntimeDict;
      readonly right: SerializableRuntimeDict;
    };

/**
 * Compares two values without descending: a pair of lists, sets, or dicts of equal length or objects with equal
 * property counts is queued in `pending`, and everything else is decided now.
 */
function equalsOrDefer(
  left: SerializableRuntimeValue,
  right: SerializableRuntimeValue,
  pending: DeferredComparison[],
): boolean {
  if (left === null || right === null || typeof left !== "object" || typeof right !== "object")
    return left === right;
  switch (left.kind) {
    case "list":
      if (right.kind !== "list" || right.items.length !== left.items.length) return false;
      pending.push({ kind: "list", left, right });
      return true;
    case "object":
      if (right.kind !== "object" || right.properties.length !== left.properties.length)
        return false;
      pending.push({ kind: "object", left, right });
      return true;
    case "set":
      if (right.kind !== "set" || right.items.length !== left.items.length) return false;
      pending.push({ kind: "set", left, right });
      return true;
    case "dict":
      if (right.kind !== "dict" || right.entries.length !== left.entries.length) return false;
      pending.push({ kind: "dict", left, right });
      return true;
    case "range":
      return (
        right.kind === "range" &&
        right.start === left.start &&
        right.end === left.end &&
        right.inclusive === left.inclusive
      );
    case "duration":
      return right.kind === "duration" && right.milliseconds === left.milliseconds;
    case "calendarDuration":
      return (
        right.kind === "calendarDuration" &&
        right.milliseconds === left.milliseconds &&
        right.months === left.months &&
        right.days === left.days
      );
    case "angle":
      return right.kind === "angle" && right.degrees === left.degrees;
    case "date":
    case "time":
    case "datetime":
    case "absoluteDateTime":
    case "script":
      return right.kind === left.kind && leafKey(right) === leafKey(left);
    case "timerHandle":
      return right.kind === "timerHandle" && right.timerId === left.timerId;
    case "mediaHandle":
      return right.kind === "mediaHandle" && right.mediaId === left.mediaId;
    case "permanentButtonHandle":
      return right.kind === "permanentButtonHandle" && right.buttonId === left.buttonId;
    case "messageHandle":
      return right.kind === "messageHandle" && right.messageId === left.messageId;
    case "cameraView":
      return right.kind === "cameraView";
    case "speakerReference":
      return right.kind === "speakerReference" && right.speakerId === left.speakerId;
    case "regex":
      return right.kind === "regex" && right.source === left.source && right.flags === left.flags;
  }
}

/**
 * A host's or a store's value as it comes in (#4130): captured, valid by the rules that held before durations were
 * whole, then each duration in it made whole, each script reference made as `files` has it (`ScriptFiles.known`) and, of
 * set members that became equal, the first kept. A caller without a build gives no `files`.
 */
export function admitExternalValue(
  value: unknown,
  files: ScriptFiles | null,
  path = "$",
): CapturedSerializableValueResult {
  const capture = captureExternalData(value, path);
  if (!capture.ok) {
    return Object.freeze({
      value: null,
      failure: serializableExternalDataFailureMessage(capture.failure),
    });
  }
  return admitCapturedValue(capture.value, files, path);
}

/**
 * `admitExternalValue` of data that has already passed stable external capture; it makes that data whole in place.
 * The first pass refuses what was refused before (an existing duplicate included); a value valid in it can gain
 * duplicates only by what the second changes, so that one refuses nothing.
 */
export function admitCapturedValue(
  value: unknown,
  files: ScriptFiles | null,
  path = "$",
): CapturedSerializableValueResult {
  const failure =
    validateSerializableValueInternal(value, path, "legacy") ??
    validateSerializableValueInternal(value, path, "admit", files);
  return Object.freeze({
    // EVIDENCE: validation: both passes accepted the captured value when failure is null.
    value: failure === null ? (value as SerializableRuntimeValue) : null,
    failure,
  });
}

/** Validates data that has already passed stable external capture. */
export function validateCapturedSerializableValue(value: unknown, path = "$"): string | null {
  return validateSerializableValueInternal(value, path);
}

interface CapturedSerializableValueResult {
  readonly value: SerializableRuntimeValue | null;
  readonly failure: string | null;
}

function captureAndValidateSerializableValue(
  value: unknown,
  path = "$",
): CapturedSerializableValueResult {
  const capture = captureExternalData(value, path);
  if (!capture.ok) {
    return Object.freeze({
      value: null,
      failure: serializableExternalDataFailureMessage(capture.failure),
    });
  }
  const failure = validateSerializableValueInternal(capture.value, path);
  return Object.freeze({
    // EVIDENCE: validation: validateSerializableValueInternal accepted the captured value when failure is null.
    value: failure === null ? (capture.value as SerializableRuntimeValue) : null,
    failure,
  });
}

/**
 * How a validation treats a duration's amount (#4130): `strict` refuses one that is not whole, as every reader of a
 * session's state does; `legacy` admits it, with the other rules; `admit` makes it whole in place, and each script
 * reference as the release has it, and drops a set's members equal to an earlier one, on a value `legacy` accepted.
 */
type ValidationMode = "strict" | "legacy" | "admit";

/**
 * long-comment -- Bottom-up prints and exact collision fallback prevent repeated deep keying; their lifetime matters.
 * A set's members must differ by `==`, which is checked once all of them are valid. So that nested sets do not key the
 * whole of their members again at every level, each value below a set that is a list, set, object, or dict, or a part
 * of one below a set, gets a print (`compositePrint`) computed once from its parts' prints. A set compares its other
 * members by their exact `leafKey`, and its list, set, object, and dict members by print, and by `valueKey` only
 * within a print they share. The prints live only in this validation's work: those of the finished parts of each value
 * being validated. On ordinary input the extra work is linear in the values below sets and their keys' text, with no
 * sorting; members that share a print cost one `valueKey` each.
 */
function validateSerializableValueInternal(
  value: unknown,
  rootPath: string,
  mode: ValidationMode = "strict",
  files: ScriptFiles | null = null,
): string | null {
  const work: PrintWork = {
    prints: 0,
    parts: 0,
    textUnits: 0,
    exactKeys: 0,
    exactKeyLength: 0,
    exactKeySorted: 0,
    retained: 0,
    retainedPeak: 0,
  };
  try {
    return validateRuntimeValue(value, rootPath, work, mode, files);
  } finally {
    recordPrintWork(work);
  }
}

function validateRuntimeValue(
  value: unknown,
  rootPath: string,
  printWork: PrintWork,
  mode: ValidationMode,
  files: ScriptFiles | null,
): string | null {
  interface ValuePath {
    readonly parent: ValuePath | null;
    readonly segment: string;
  }
  /**
   * Where the prints of the list, set, object, and dict parts of a value go, in order, or `null` where the value
   * needs none: it is not a set and has no set above it.
   */
  type Prints = number[] | null;
  type ValidationWork =
    | {
        readonly kind: "value";
        readonly value: unknown;
        readonly path: ValuePath | null;
        /** The prints of the value holding this one. */
        readonly into: Prints;
      }
    | {
        readonly kind: "list";
        readonly values: readonly unknown[];
        readonly index: number;
        readonly path: ValuePath | null;
        readonly prints: Prints;
      }
    | {
        readonly kind: "object";
        readonly properties: readonly unknown[];
        readonly index: number;
        readonly names: Set<string>;
        readonly path: ValuePath | null;
        readonly prints: Prints;
      }
    | {
        readonly kind: "dict";
        readonly entries: readonly unknown[];
        readonly index: number;
        readonly keys: Set<string>;
        readonly path: ValuePath | null;
        readonly prints: Prints;
      }
    | {
        readonly kind: "unique";
        readonly set: unknown[];
        readonly prints: number[];
        readonly path: ValuePath | null;
      }
    | {
        readonly kind: "leave";
        readonly value: object;
        readonly into: Prints;
        readonly prints: Prints;
      };

  const active = new Set<object>();
  const work: ValidationWork[] = [{ kind: "value", value, path: null, into: null }];
  const nestedPath = (parent: ValuePath | null, segment: string): ValuePath => ({
    parent,
    segment,
  });
  const formatPath = (path: ValuePath | null): string => {
    const segments: string[] = [];
    for (let current = path; current !== null; current = current.parent) {
      segments.push(current.segment);
    }
    return `${rootPath}${segments.reverse().join("")}`;
  };

  while (work.length > 0) {
    const item = work.pop()!;
    if (item.kind === "leave") {
      active.delete(item.value);
      let print: number | null = null;
      if (item.into !== null) {
        // Every list, set, object, or dict below a set keeps its parts' prints.
        // EVIDENCE: validation: a leave item follows the validation of the list, set, object, or dict it leaves.
        print = compositePrint(item.value as CompositeValue, item.prints!, printWork);
      }
      if (item.prints !== null) retainPrints(printWork, -item.prints.length);
      if (print !== null) {
        item.into!.push(print);
        retainPrints(printWork, 1);
      }
      continue;
    }
    if (item.kind === "unique") {
      if (mode === "admit") {
        // EVIDENCE: validation: every member was validated as a runtime value before this work item.
        const dropped = laterEqualMembers(
          item.set as SerializableRuntimeValue[],
          item.prints,
          printWork,
          false,
        );
        if (dropped.length === 0) continue;
        // One compaction pass over the members and one over their prints, so the two stay in step.
        const droppedMembers = new Set(dropped.map(({ member }) => member));
        const droppedPrints = new Set(
          dropped.flatMap(({ print }) => (print === null ? [] : [print])),
        );
        let kept = 0;
        for (let index = 0; index < item.set.length; index += 1)
          if (!droppedMembers.has(index)) item.set[kept++] = item.set[index];
        recordValidationTestWork("admissionMemberMoves", item.set.length);
        item.set.length = kept;
        kept = 0;
        for (let index = 0; index < item.prints.length; index += 1)
          if (!droppedPrints.has(index)) item.prints[kept++] = item.prints[index]!;
        recordValidationTestWork("admissionMemberMoves", item.prints.length);
        item.prints.length = kept;
        retainPrints(printWork, -droppedPrints.size);
        continue;
      }
      // EVIDENCE: validation: every member was validated as a runtime value before this work item.
      if (
        laterEqualMembers(item.set as SerializableRuntimeValue[], item.prints, printWork, true)
          .length > 0
      )
        return `${formatPath(item.path)}.items contains a duplicate member.`;
      continue;
    }
    if (item.kind === "list") {
      if (item.index >= item.values.length) continue;
      work.push({ ...item, index: item.index + 1 });
      work.push({
        kind: "value",
        value: item.values[item.index],
        path: nestedPath(item.path, `.items[${item.index}]`),
        into: item.prints,
      });
      continue;
    }
    if (item.kind === "dict") {
      if (item.index >= item.entries.length) continue;
      const entry = item.entries[item.index];
      const entryPath = nestedPath(item.path, `.entries[${item.index}]`);
      if (
        !isPlainRecord(entry) ||
        !hasExactKeys(entry, DICT_ENTRY_KEYS) ||
        typeof entry.key !== "string"
      ) {
        return `${formatPath(entryPath)} is malformed.`;
      }
      if (item.keys.has(entry.key)) return `${formatPath(entryPath)}.key is duplicated.`;
      item.keys.add(entry.key);
      work.push({ ...item, index: item.index + 1 });
      work.push({
        kind: "value",
        value: entry.value,
        path: nestedPath(entryPath, ".value"),
        into: item.prints,
      });
      continue;
    }
    if (item.kind === "object") {
      if (item.index >= item.properties.length) continue;
      const property = item.properties[item.index];
      const propertyPath = nestedPath(item.path, `.properties[${item.index}]`);
      if (
        !isPlainRecord(property) ||
        !hasExactKeys(property, OBJECT_PROPERTY_KEYS) ||
        typeof property.name !== "string" ||
        property.name.length === 0
      ) {
        return `${formatPath(propertyPath)} is malformed.`;
      }
      if (item.names.has(property.name)) return `${formatPath(propertyPath)}.name is duplicated.`;
      item.names.add(property.name);
      work.push({ ...item, index: item.index + 1 });
      work.push({
        kind: "value",
        value: property.value,
        path: nestedPath(propertyPath, ".value"),
        into: item.prints,
      });
      continue;
    }

    const current = item.value;
    const path = (): string => formatPath(item.path);
    if (current === null || typeof current === "string" || typeof current === "boolean") continue;
    if (typeof current === "number") {
      if (!Number.isFinite(current)) return `${path()} must be a finite number.`;
      continue;
    }
    if (!isPlainRecord(current) || typeof current.kind !== "string") {
      return `${path()} is not a JSON-safe runtime value.`;
    }
    if (active.has(current)) return `${path()} contains a cyclic runtime value.`;

    if (current.kind === "speakerReference") {
      // EVIDENCE: validation: the first condition checks speakerId with Number.isSafeInteger before comparison.
      if (
        !hasExactKeys(current, VALUE_RECORD_KEYS.speakerReference) ||
        !Number.isSafeInteger(current.speakerId) ||
        (current.speakerId as number) < 0 ||
        typeof current.identifier !== "string" ||
        current.identifier.length === 0
      )
        return `${path()} contains a malformed speaker reference.`;
      continue;
    }
    if (
      current.kind === "duration" ||
      current.kind === "calendarDuration" ||
      current.kind === "angle" ||
      TEMPORAL_KEYS.has(current.kind)
    ) {
      const problem = timeRecordProblem(current, mode === "strict");
      if (problem !== null) return `${path()} contains ${problem}.`;
      // The admitted data is its caller's own; a fractional amount is made whole before the record's print is taken.
      // A whole one is not written, so admitting whole data changes nothing.
      if (
        mode === "admit" &&
        (current.kind === "duration" || current.kind === "calendarDuration") &&
        !isWholeMilliseconds(current.milliseconds)
      )
        current.milliseconds = wholeDuration(Number(current.milliseconds)).milliseconds;
      continue;
    }
    if (current.kind === "timerHandle") {
      // EVIDENCE: validation: Number.isSafeInteger establishes the numeric timer ID before comparison.
      if (
        !hasExactKeys(current, VALUE_RECORD_KEYS.timerHandle) ||
        !Number.isSafeInteger(current.timerId) ||
        (current.timerId as number) < 1
      )
        return `${path()} contains a malformed timer handle.`;
      continue;
    }
    if (current.kind === "permanentButtonHandle") {
      // EVIDENCE: validation: Number.isSafeInteger establishes the numeric button ID before comparison.
      if (
        !hasExactKeys(current, VALUE_RECORD_KEYS.permanentButtonHandle) ||
        !Number.isSafeInteger(current.buttonId) ||
        (current.buttonId as number) < 1
      )
        return `${path()} contains a malformed permanent button identifier.`;
      continue;
    }
    if (current.kind === "messageHandle") {
      // EVIDENCE: validation: Number.isSafeInteger establishes the numeric message ID before comparison.
      if (
        !hasExactKeys(current, VALUE_RECORD_KEYS.messageHandle) ||
        !Number.isSafeInteger(current.messageId) ||
        (current.messageId as number) < 1
      )
        return `${path()} contains a malformed message handle.`;
      continue;
    }
    if (current.kind === "cameraView") {
      if (!hasExactKeys(current, VALUE_RECORD_KEYS.cameraView))
        return `${path()} contains a malformed camera view handle.`;
      continue;
    }
    if (current.kind === "mediaHandle") {
      // EVIDENCE: validation: Number.isSafeInteger establishes the numeric media ID before comparison.
      if (
        !hasExactKeys(current, VALUE_RECORD_KEYS.mediaHandle) ||
        !Number.isSafeInteger(current.mediaId) ||
        (current.mediaId as number) < 1
      )
        return `${path()} contains a malformed media handle.`;
      continue;
    }
    if (current.kind === "script") {
      if (
        !hasExactKeys(current, serializableRecordKeys(current)!) ||
        typeof current.path !== "string" ||
        ("lastingId" in current && !isLastingId(current.lastingId))
      )
        return `${path()} contains a malformed script reference.`;
      if (mode === "admit" && files !== null) {
        const { path: named, lastingId } = current;
        const identified = typeof lastingId === "string" ? { lastingId } : {};
        Object.assign(current, files.known({ kind: "script", path: named, ...identified }));
      }
      continue;
    }
    if (current.kind === "regex") {
      if (
        !hasExactKeys(current, VALUE_RECORD_KEYS.regex) ||
        typeof current.source !== "string" ||
        typeof current.flags !== "string" ||
        !isCanonicalRegexFlags(current.flags)
      )
        return `${path()} contains a malformed regex.`;
      const compiled = compileRegex(current.source, current.flags);
      if (!compiled.ok)
        return `${path()} contains a regex that cannot be used: ${compiled.problem}`;
      continue;
    }
    if (current.kind === "range") {
      if (
        !hasExactKeys(current, VALUE_RECORD_KEYS.range) ||
        typeof current.start !== "number" ||
        !Number.isFinite(current.start) ||
        typeof current.end !== "number" ||
        !Number.isFinite(current.end) ||
        typeof current.inclusive !== "boolean"
      )
        return `${path()} contains a malformed range.`;
      continue;
    }
    if (current.kind === "list" || current.kind === "set") {
      if (!hasExactKeys(current, VALUE_RECORD_KEYS.list))
        return `${path()} contains a malformed ${current.kind}.`;
      if (!Array.isArray(current.items)) return `${path()}.items must be an array.`;
      active.add(current);
      const parts = current.kind === "set" || item.into !== null ? [] : null;
      work.push({ kind: "leave", value: current, into: item.into, prints: parts });
      // A set's members are unique by `==`, which is checked once all of them are valid.
      if (current.kind === "set")
        work.push({ kind: "unique", set: current.items, prints: parts!, path: item.path });
      work.push({ kind: "list", values: current.items, index: 0, path: item.path, prints: parts });
      continue;
    }
    if (current.kind === "dict") {
      if (!hasExactKeys(current, VALUE_RECORD_KEYS.dict))
        return `${path()} contains a malformed dict.`;
      if (!Array.isArray(current.entries)) return `${path()}.entries must be an array.`;
      active.add(current);
      const parts = item.into === null ? null : [];
      work.push({ kind: "leave", value: current, into: item.into, prints: parts });
      work.push({
        kind: "dict",
        entries: current.entries,
        index: 0,
        keys: new Set(),
        path: item.path,
        prints: parts,
      });
      continue;
    }
    if (current.kind === "object") {
      if (!hasExactKeys(current, VALUE_RECORD_KEYS.object)) {
        return `${path()} contains a malformed object.`;
      }
      if (!Array.isArray(current.properties)) return `${path()}.properties must be an array.`;
      active.add(current);
      const parts = item.into === null ? null : [];
      work.push({ kind: "leave", value: current, into: item.into, prints: parts });
      work.push({
        kind: "object",
        properties: current.properties,
        index: 0,
        names: new Set(),
        path: item.path,
        prints: parts,
      });
      continue;
    }
    return `${path()}.kind is unsupported.`;
  }
  return null;
}

/** The work of one validation's prints, which tests read (`recordValidationTestWork`). */
interface PrintWork {
  /** The prints of lists, sets, objects, and dicts computed, and the parts they mix. */
  prints: number;
  parts: number;
  /** The UTF-16 units of the leaf keys and labels hashed. */
  textUnits: number;
  /** The `valueKey` calls of members that share a print, and their length. */
  exactKeys: number;
  exactKeyLength: number;
  /** The parts those `valueKey` calls sorted: a dict's entries, an object's properties, a set's member keys. */
  exactKeySorted: number;
  /** The prints held now in the validation's work, and the most held at once. */
  retained: number;
  retainedPeak: number;
}

function retainPrints(work: PrintWork, change: number): void {
  work.retained += change;
  if (work.retained > work.retainedPeak) work.retainedPeak = work.retained;
}

function recordPrintWork(work: PrintWork): void {
  if (work.prints > 0) {
    recordValidationTestWork("setValidationPrints", work.prints);
    recordValidationTestWork("setValidationPrintParts", work.parts);
    recordValidationTestWork("setValidationPrintTextUnits", work.textUnits);
  }
  if (work.exactKeys > 0) {
    recordValidationTestWork("setValidationExactKeys", work.exactKeys);
    recordValidationTestWork("setValidationExactKeyLength", work.exactKeyLength);
    recordValidationTestWork("setValidationExactKeySorted", work.exactKeySorted);
  }
  if (work.retainedPeak > 0)
    recordValidationTestPeak("setValidationPrintsRetainedPeak", work.retainedPeak);
}

/** The tags that keep the prints of a list, set, object, dict, and object property or dict entry apart. */
const LIST_PRINT = 1;
const SET_PRINT = 2;
const OBJECT_PRINT = 3;
const DICT_PRINT = 4;
const PART_PRINT = 5;
const UNORDERED_PART_PRINT = 6;

/** Mixes a sequence of prints into one (cyrb53's steps over their 32-bit halves); the sequence starts with its length. */
class PrintMix {
  #first: number;
  #second: number;

  constructor(tag: number, length: number) {
    this.#first = 0xdeadbeef ^ tag;
    this.#second = 0x41c6ce57 ^ tag;
    this.add(length);
  }

  add(print: number): void {
    const low = print >>> 0;
    const high = (print - low) / 4294967296;
    this.#first = Math.imul(Math.imul(this.#first ^ low, 2654435761) ^ high, 2654435761);
    this.#second = Math.imul(Math.imul(this.#second ^ low, 1597334677) ^ high, 1597334677);
  }

  finish(): number {
    return finishedHash(this.#first, this.#second);
  }
}

/** The print of a value that holds no other values: of its `leafKey`, which `valueKey` gives it too. */
function leafPrint(value: SerializableRuntimeValue, work: PrintWork): number {
  // EVIDENCE: invariant: leafKey keys every value that is not a list, set, object, or dict.
  const key = leafKey(value)!;
  work.textUnits += key.length;
  return textHash(key);
}

/**
 * The print of a validated list, set, object, or dict: equal for values equal by `==`, because it is built from the
 * parts `valueKey` uses, in their order only where `valueKey` keeps it. A list's parts are mixed in order; a set's
 * members, and an object's properties and a dict's entries, each a print of its name or key and its value, in any order
 * (`UnorderedPrintMix`).
 */
function compositePrint(
  value: CompositeValue,
  composites: readonly number[],
  work: PrintWork,
): number {
  let next = 0;
  const partPrint = (part: SerializableRuntimeValue): number => {
    work.parts += 1;
    if (typeof part !== "object" || part === null || !isComposite(part))
      return leafPrint(part, work);
    // EVIDENCE: invariant: each list, set, object, or dict part added its print to `composites`, in order.
    return composites[next++]!;
  };
  const labelled = (label: string, part: SerializableRuntimeValue): number => {
    const key = textKey(label);
    work.textUnits += key.length;
    const print = new PrintMix(PART_PRINT, 2);
    print.add(textHash(key));
    print.add(partPrint(part));
    return print.finish();
  };
  work.prints += 1;
  switch (value.kind) {
    case "list": {
      const print = new PrintMix(LIST_PRINT, value.items.length);
      for (const item of value.items) print.add(partPrint(item));
      return print.finish();
    }
    case "set": {
      const print = new UnorderedPrintMix(SET_PRINT);
      for (const item of value.items) print.add(partPrint(item));
      return print.finish();
    }
    case "object": {
      const print = new UnorderedPrintMix(OBJECT_PRINT);
      for (const property of value.properties) print.add(labelled(property.name, property.value));
      return print.finish();
    }
    case "dict": {
      const print = new UnorderedPrintMix(DICT_PRINT);
      for (const entry of value.entries) print.add(labelled(entry.key, entry.value));
      return print.finish();
    }
  }
}

/**
 * Mixes prints in any order into one: their count, and the sum modulo 2^53 of a mix of each, with no sorting. A sum is
 * weaker than an ordered mix against crafted collisions; set members whose prints then collide cost one `valueKey`
 * each.
 */
class UnorderedPrintMix {
  readonly #tag: number;
  #count = 0;
  /** The sum's low 32 bits and high 21 bits. */
  #low = 0;
  #high = 0;

  constructor(tag: number) {
    this.#tag = tag;
  }

  add(print: number): void {
    const part = new PrintMix(UNORDERED_PART_PRINT, 1);
    part.add(print);
    const mixed = part.finish();
    const low = this.#low + (mixed >>> 0);
    const carry = low >= 4294967296 ? 1 : 0;
    this.#low = low - carry * 4294967296;
    this.#high = (this.#high + Math.floor(mixed / 4294967296) + carry) % 2097152;
    this.#count += 1;
  }

  finish(): number {
    const print = new PrintMix(this.#tag, this.#count);
    print.add(this.#high * 4294967296 + this.#low);
    return print.finish();
  }
}

/**
 * A set's validated members that are equal by `==` to an earlier one, each with the index of its print in
 * `composites` (`null` for a leaf): by `leafKey` for a value that holds no other values, and for a list, set, object,
 * or dict by its print in `composites` (in member order), then by `valueKey` among the members that share it. With
 * `firstOnly` it stops at the first.
 */
function laterEqualMembers(
  members: readonly SerializableRuntimeValue[],
  composites: readonly number[],
  work: PrintWork,
  firstOnly: boolean,
): { member: number; print: number | null }[] {
  const leaves = new Set<string>();
  /** The one member with a print, or the `valueKey`s of the members that share it. */
  const printed = new Map<number, SerializableRuntimeValue | Set<string>>();
  const exactKey = (member: SerializableRuntimeValue): string => {
    const ordered = { parts: 0 };
    const key = valueKey(member, ordered);
    work.exactKeys += 1;
    work.exactKeyLength += key.length;
    work.exactKeySorted += ordered.parts;
    return key;
  };
  const equal: { member: number; print: number | null }[] = [];
  let next = 0;
  for (let index = 0; index < members.length && !(firstOnly && equal.length > 0); index += 1) {
    const member = members[index]!;
    if (typeof member !== "object" || member === null || !isComposite(member)) {
      // EVIDENCE: invariant: leafKey keys every value that is not a list, set, object, or dict.
      const key = leafKey(member)!;
      if (leaves.has(key)) equal.push({ member: index, print: null });
      else leaves.add(key);
      continue;
    }
    // EVIDENCE: invariant: each list, set, object, or dict member added its print to `composites`, in order.
    const ordinal = next++;
    const print = composites[ordinal]!;
    const known = printed.get(print);
    if (known === undefined) {
      printed.set(print, member);
      continue;
    }
    // A validated member is a plain record, never a `Set`.
    const keys = known instanceof Set ? known : new Set([exactKey(known)]);
    const key = exactKey(member);
    if (keys.has(key)) equal.push({ member: index, print: ordinal });
    else keys.add(key);
    printed.set(print, keys);
  }
  return equal;
}

/**
 * The keys of each kind of value record, of a dict's entries and of an object's properties, in the order a save writes
 * them and its reader requires them (`src/runtime/snapshot/save-values.ts`): a save is compared byte for byte.
 * Validation checks only the set (`hasExactKeys`), so checkpoints accept any order.
 */
const VALUE_RECORD_KEYS = {
  list: ["kind", "items"],
  set: ["kind", "items"],
  dict: ["kind", "entries"],
  object: ["kind", "properties"],
  range: ["kind", "start", "end", "inclusive"],
  duration: ["kind", "milliseconds"],
  calendarDuration: ["kind", "months", "days", "milliseconds"],
  angle: ["kind", "degrees"],
  date: ["kind", "year", "month", "day"],
  time: ["kind", "hour", "minute", "second", "millisecond"],
  datetime: ["kind", "year", "month", "day", "hour", "minute", "second", "millisecond"],
  absoluteDateTime: ["kind", "epochMilliseconds"],
  timerHandle: ["kind", "timerId"],
  mediaHandle: ["kind", "mediaId"],
  permanentButtonHandle: ["kind", "buttonId"],
  messageHandle: ["kind", "messageId"],
  cameraView: ["kind"],
  speakerReference: ["kind", "speakerId", "identifier"],
  script: ["kind", "path"],
  regex: ["kind", "source", "flags"],
} as const satisfies Record<
  Exclude<SerializableRuntimeValue, SerializableRuntimeScalar>["kind"],
  readonly string[]
>;
/** Those of a script reference to a file with a lasting ID. */
const IDENTIFIED_SCRIPT_KEYS = [...VALUE_RECORD_KEYS.script, "lastingId"] as const;
const DICT_ENTRY_KEYS = ["key", "value"] as const;
const OBJECT_PROPERTY_KEYS = ["name", "value"] as const;

/** The keys that `record` is to have, in their order, or `undefined` where its `kind` is no value's. */
export function serializableRecordKeys(
  record: Readonly<Record<string, unknown>>,
): readonly string[] | undefined {
  const kind = String(record.kind);
  if (kind === "script" && Object.hasOwn(record, "lastingId")) return IDENTIFIED_SCRIPT_KEYS;
  return Object.hasOwn(VALUE_RECORD_KEYS, kind)
    ? VALUE_RECORD_KEYS[
        // EVIDENCE: validation: Object.hasOwn admitted kind as a key of the table just above.
        kind as keyof typeof VALUE_RECORD_KEYS
      ]
    : undefined;
}

const TEMPORAL_KEYS: ReadonlyMap<string, readonly string[]> = new Map<string, readonly string[]>([
  ["date", VALUE_RECORD_KEYS.date],
  ["time", VALUE_RECORD_KEYS.time],
  ["datetime", VALUE_RECORD_KEYS.datetime],
  ["absoluteDateTime", VALUE_RECORD_KEYS.absoluteDateTime],
]);

/**
 * Why a duration, calendar duration, angle, date, time, datetime, or absolute date and time record is malformed, as a
 * phrase such as "a malformed date", or `null` when it is valid.
 */
function timeRecordProblem(value: Record<string, unknown>, whole: boolean): string | null {
  if (value.kind === "duration")
    return !isStoredDurationRecord(value)
      ? "a malformed duration"
      : whole && !isWholeMilliseconds(value.milliseconds)
        ? "a duration that is not a whole number of milliseconds"
        : null;
  if (value.kind === "angle") return isStoredAngleRecord(value) ? null : "a malformed angle";
  if (value.kind === "calendarDuration")
    return !isStoredCalendarDurationRecord(value)
      ? "a malformed calendar duration"
      : whole && !isWholeMilliseconds(value.milliseconds)
        ? "a calendar duration that is not a whole number of milliseconds"
        : null;
  const kind = value.kind;
  if (typeof kind !== "string") return "a value without a kind";
  const keys = TEMPORAL_KEYS.get(kind);
  if (keys === undefined) return `a ${kind} value`;
  if (
    !hasExactKeys(value, keys) ||
    keys.some((key) => key !== "kind" && typeof value[key] !== "number")
  )
    return `a malformed ${kind}`;
  // Every field other than kind was just checked to be a number.
  const field = (key: string): number => Number(value[key]);
  const date = { year: field("year"), month: field("month"), day: field("day") };
  const time = {
    hour: field("hour"),
    minute: field("minute"),
    second: field("second"),
    millisecond: field("millisecond"),
  };
  const valid =
    kind === "date"
      ? isValidDate(date)
      : kind === "time"
        ? isValidTime(time)
        : kind === "datetime"
          ? isValidDate(date) && isValidTime(time)
          : isValidEpochMilliseconds(field("epochMilliseconds"));
  return valid ? null : `a malformed ${kind}`;
}

function serializableCaptureError(failure: ExternalDataFailure): SerializableValueError {
  const message = serializableExternalDataFailureMessage(failure);
  return new SerializableValueError(failure.kind === "cycle" ? "cyclic" : "invalid", message);
}

function serializableExternalDataFailureMessage(failure: ExternalDataFailure): string {
  switch (failure.kind) {
    case "nonFiniteNumber":
      return `${failure.path} must be a finite number.`;
    case "cycle":
      return `${failure.path} contains a cyclic runtime value.`;
    case "nonJsonSafeValue":
    case "nonPlainObject":
      return `${failure.path} is not a JSON-safe runtime value.`;
  }
}
