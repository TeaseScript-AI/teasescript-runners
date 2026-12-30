import { compareCodePoints } from "../../code-points.js";
import { withoutNegativeZero } from "../../conversions.js";
import { compareAngles } from "../../angle.js";
import { compareDurations, durationFamily, durationParts } from "../../duration.js";
import type { PlanSourceLocation } from "../../plan/model.js";
import type { SourceSpan as RichSourceSpan } from "../../source.js";
import { getArgumentsProblem } from "../../argument-rules.js";
import {
  countProblem,
  LIST_METHODS,
  listArgumentMessage,
  SORT_RULE,
  type ListKind,
  type ListMethod,
} from "../../list-methods.js";
import type { ReadingDictMethod } from "../../dict-operations.js";
import { ROUND_COUNT_FIX } from "../../loop-rules.js";
import { LIST_JOIN } from "../../text-operations.js";
import { checkCollectionLength, MAX_COLLECTION_LENGTH } from "./collection-size.js";
import { fault } from "../errors.js";
import {
  createCapturedSerializableList,
  createCapturedSerializableSet,
  getSerializableDictEntry,
  MemberIndex,
  serializableEquals,
  serializableSetContains,
  valueKey,
} from "./serializable-values.js";
import { describeShownValue } from "./value-types.js";
import { toCanonical } from "../native/values/codec.js";
import { nativeReadEquality } from "../native/values/equality.js";
import { NativeSet } from "../native/values/native-set.js";
import {
  isListView,
  type NativeListView,
  type NativeSetView,
  type NativeValue,
  type NativeView,
} from "../native/values/native-value.js";
import { nativeValueKey } from "../native/values/value-key.js";
import type {
  SerializableRuntimeDict,
  SerializableRuntimeList,
  SerializableRuntimeSet,
  SerializableRuntimeValue,
} from "../../values/value-shapes.js";
import { checkTextArguments } from "./string-operations.js";
import { compareTemporal } from "./temporal-operations.js";
import { checkTextLength, groupedDigits } from "./text-length.js";
import {
  isAngle,
  isAnyDuration,
  isCalendarDuration,
  isList,
  isRange,
  isSet,
  isTemporal,
} from "../../values/value-predicates.js";
import {
  describeValue,
  orderedFamily,
  VALUE_KINDS,
  valueKindOf,
  type OrderedFamily,
} from "../../values/value-kinds.js";

type SourceSpan = RichSourceSpan | PlanSourceLocation;

/**
 * The stable order of sortable values as their old indexes, the lowest first or, `descending`, the highest: numbers
 * (integers and numbers together), text by Unicode code point, durations, angles by size, or date and time values. Every
 * value must be of one of these kinds, and all of the same kind; dates, times, datetimes, and absolute dates and times
 * are four kinds (V30 §35). `by`: the property of the list's objects that the values are; without it, the elements.
 */
export function sortOrder(
  items: readonly SerializableRuntimeValue[],
  span: SourceSpan,
  by?: string,
  descending = false,
): number[] {
  let kind: OrderedFamily | undefined;
  for (const item of items) {
    const itemKind = orderedFamily(valueKindOf(item));
    if (itemKind === undefined)
      throw fault("TSV043", `${SORT_RULE}, not ${describeValue(item)}.`, span);
    if (kind !== undefined && itemKind !== kind)
      throw fault(
        "TSR060",
        `sort() needs ${by === undefined ? "elements" : `values of '${by}'`} of one kind, but this list has ${VALUE_KINDS[kind].plural} and ${VALUE_KINDS[itemKind].plural}.`,
        span,
      );
    kind = itemKind;
  }
  if (kind === "calendarDuration") {
    // Calendar durations order only within one family: months, days, or exact time (ADR 0026).
    const families = new Set(
      items.map((item) =>
        isCalendarDuration(item) ? durationFamily(durationParts(item)) : "zero",
      ),
    );
    families.delete("zero");
    if (families.size > 1 || families.has("mixed"))
      throw fault(
        "TSR060",
        "sort() orders calendar durations of one kind only: months, days, or exact time.",
        span,
      );
  }
  const compare = (left: SerializableRuntimeValue, right: SerializableRuntimeValue): number => {
    if (typeof left === "string" && typeof right === "string")
      return compareCodePoints(left, right);
    if (isAnyDuration(left) && isAnyDuration(right)) {
      const order = compareDurations(left, right);
      return typeof order === "number" ? order : 0;
    }
    if (isAngle(left) && isAngle(right)) return compareAngles(left, right);
    if (isTemporal(left) && isTemporal(right)) return compareTemporal(left, right);
    return sortKey(left) - sortKey(right);
  };
  const direction = descending ? -1 : 1;
  // Ties keep their order in both directions, without relying on the engine's sort.
  return items
    .map((_, index) => index)
    .sort((left, right) => direction * compare(items[left]!, items[right]!) || left - right);
}

function sortKey(value: SerializableRuntimeValue): number {
  return typeof value === "number" ? value : 0;
}

/** A value `MemberIndex` keys: a canonical or a native one. */
type Readable = object | string | number | boolean | null;

/** What a reading method gives besides a value of its representation. */
type Scalar = string | number | boolean | null;

/**
 * What the one reader of a list's and a set's reading methods (`readValues`) needs of a representation of values,
 * which it reads as it is: a comparator per search, a value's whole key, list or set items (`null` otherwise), the
 * canonical value a diagnostic shows, and its list and set results, a set keeping the first of equal items (`unique`
 * where they already differ).
 */
interface Reading<V extends Readable> {
  readonly equality: () => (left: V, right: V) => boolean;
  readonly key: (value: V) => string;
  readonly items: (value: V) => readonly V[] | null;
  readonly shown: (value: V) => SerializableRuntimeValue;
  readonly list: (items: readonly V[]) => V;
  readonly set: (items: readonly V[], unique: boolean) => V;
}

/** A receiver as `readValues` reads it: a list's items, or a set's members and its own membership test. */
type ReadReceiver<V> =
  | { readonly kind: "list"; readonly items: readonly V[] }
  | {
      readonly kind: "set";
      readonly members: () => readonly V[];
      readonly has: (value: V) => boolean;
    };

/** Canonical values, as the compiler's fold has them; list and set results are new, a set with its index. */
const CANONICAL: Reading<SerializableRuntimeValue> = {
  equality: () => serializableEquals,
  key: (value) => valueKey(value),
  items: (value) => (isList(value) || isSet(value) ? value.items : null),
  shown: (value) => value,
  list: createCapturedSerializableList,
  set: createCapturedSerializableSet,
};

/** Native values; results may hold parts of what they read, which whoever keeps a result copies (`owned()`). */
const NATIVE: Reading<NativeView> = {
  equality: nativeReadEquality,
  key: (value) => nativeValueKey(value),
  items: (value) =>
    isListView(value)
      ? value
      : typeof value === "object" && value !== null && value.kind === "set"
        ? [...value]
        : null,
  shown: toCanonical,
  list: (items) => items,
  set: (items, unique) => {
    if (unique) return resultSet(items);
    // Bounded, as a set keeps its members: the index keeps only bounded keys while the items are read.
    const kept = valueIndex(NATIVE, [], true);
    return resultSet(items.filter((item) => kept.add(item)));
  },
};

/**
 * The elements of `intersection`, `union`, or `difference`, each once, in the receiver's order; `union` then adds the
 * argument's new elements in its order. Elements compare with the language's `==`.
 */
function setOperationItems<V extends Readable>(
  reading: Reading<V>,
  name: string,
  receiver: readonly V[],
  argument: readonly V[],
): V[] {
  const other = valueIndex(reading, argument, false);
  const result = valueIndex(reading, [], false);
  const items: V[] = [];
  const keep = (item: V): void => {
    if (result.add(item)) items.push(item);
  };
  for (const item of receiver) {
    const wanted =
      name === "union" ||
      (name === "intersection" ? other.find(item) !== undefined : other.find(item) === undefined);
    if (wanted) keep(item);
  }
  if (name === "union") for (const item of argument) keep(item);
  return items;
}

/**
 * `values` indexed for `==` membership tests, not by comparing pairs, text and composites by key: by long keys' hashes
 * where `bounded`, as a set keeps its members, else by whole keys, as a set operation's index passes.
 */
function valueIndex<V extends Readable>(
  reading: Reading<V>,
  values: readonly V[],
  bounded: boolean,
): MemberIndex<V> {
  const index = new MemberIndex<V>(reading.key, bounded, false);
  for (const value of values) index.add(value);
  return index;
}

/** A new set of `items`, which differ (`==`) from each other, as they are: its members are parts of what it read. */
function resultSet(items: NativeListView): NativeSetView {
  const set = new NativeSet();
  for (const item of items) {
    // Each item is a member of a receiver or an argument, which `readNativeCollection` reads natively.
    // EVIDENCE: invariant: the items are native values; whoever keeps the result copies it, members and all.
    set.appendUnindexed(item as NativeValue);
  }
  return set;
}

/**
 * A list's `get` of `length` items, read by `item`: its arguments' check, then the item at the index `positional[0]`
 * names, or `undefined`, owing the default, where that is no position, such as a negative or fractional index, text,
 * or null (#844).
 */
function listGet<V>(
  length: number,
  item: (index: number) => V,
  positional: readonly unknown[],
  named: Readonly<Record<string, unknown>>,
  defaulted: boolean,
  span: SourceSpan,
): V | undefined {
  const problem = getArgumentsProblem("list", positional.length, [
    ...Object.keys(named),
    ...(defaulted ? ["default"] : []),
  ]);
  if (problem !== undefined) throw fault("TSR028", problem.message, span);
  const index = positional[0];
  return typeof index === "number" && listHasPosition(length, index) ? item(index) : undefined;
}

/**
 * A call of a method of a dict that only reads it (`onlyReadsDict`) with a text key: whether the dict has the key, or
 * the key's value, the dict's own, or `undefined` where `get` gives its default. A stored null is a value, so only a
 * missing key gives the default. The evaluator runs it, and the compiler computes known values with it.
 */
export function readDict(
  receiver: SerializableRuntimeDict,
  name: ReadingDictMethod,
  key: string,
): SerializableRuntimeValue | undefined {
  const entry = getSerializableDictEntry(receiver, key);
  switch (name) {
    case "contains":
      return entry !== undefined;
    case "get":
      return entry?.value;
    default: {
      const unhandled: never = name;
      throw new Error(`Dict method '${String(unhandled)}' has no reading implementation.`);
    }
  }
}

/**
 * Whether a list of `length` elements has the position `index`: a whole number from 0 up to below its length. It is no
 * type guard: a caller tests `typeof … === "number"` first, so a number it rejects stays a number (#2019).
 */
export function listHasPosition(length: number, index: number): boolean {
  return Number.isInteger(index) && index >= 0 && index < length;
}

/**
 * A call of a method of a list or set that only reads it (`onlyReadsList`), on canonical values, read as they are
 * (`readValues`): a new canonical result, or a list's `get`'s item itself. The compiler computes known values with it.
 */
export function readCollection(
  receiver: SerializableRuntimeList | SerializableRuntimeSet,
  name: string,
  positional: readonly SerializableRuntimeValue[],
  named: Readonly<Record<string, SerializableRuntimeValue>>,
  defaulted: boolean,
  span: SourceSpan,
  text: (item: SerializableRuntimeValue) => string,
): SerializableRuntimeValue | undefined {
  return readValues(
    CANONICAL,
    isSet(receiver)
      ? {
          kind: "set",
          members: () => receiver.items,
          has: (value) => serializableSetContains(receiver, value),
        }
      : { kind: "list", items: receiver.items },
    name,
    positional,
    named,
    defaulted,
    span,
    text,
  );
}

/**
 * A call of a method of a list or set that only reads it (`onlyReadsList`), on native values, read as they are
 * (`readValues`) and not changed. Its result may hold parts of them.
 */
export function readNativeCollection(
  receiver: NativeListView | NativeSetView,
  name: string,
  positional: readonly NativeView[],
  named: Readonly<Record<string, unknown>>,
  defaulted: boolean,
  span: SourceSpan,
  text: (item: NativeView) => string,
): NativeView | undefined {
  return readValues(
    NATIVE,
    isListView(receiver)
      ? { kind: "list", items: receiver }
      : { kind: "set", members: () => [...receiver], has: (value) => receiver.has(value) },
    name,
    positional,
    named,
    defaulted,
    span,
    text,
  );
}

/**
 * The one reader of a list's and a set's reading methods, on values of one representation (`reading`), with as many
 * arguments as the method takes: its result, or `undefined` when a list's `get` gives its `default:`, which `defaulted`
 * says the call has and `named`, read for its names alone, leaves out. `text` shows an element as `join` joins it. It
 * reads what the method reads: `get` and `take` their items, a search to its match (`count` all), a set's own index.
 */
function readValues<V extends Readable>(
  reading: Reading<V>,
  receiver: ReadReceiver<V>,
  name: string,
  positional: readonly V[],
  named: Readonly<Record<string, unknown>>,
  defaulted: boolean,
  span: SourceSpan,
  text: (item: V) => string,
): V | Scalar | undefined {
  if (receiver.kind === "set")
    switch (name) {
      case "contains":
        return receiver.has(positional[0]!);
      case "toList":
        return reading.list(receiver.members());
      case "intersection":
      case "union":
      case "difference":
        return reading.set(
          setOperation(reading, "set", name, receiver.members(), positional[0]!, span),
          true,
        );
      default:
        throw new Error(`Set method '${name}' has no reading implementation.`);
    }
  const { items } = receiver;
  if (isSearch(name)) return search(reading, items, name, positional[0]!);
  switch (name) {
    case "get":
      return listGet(items.length, (index) => items[index]!, positional, named, defaulted, span);
    case "toSet":
      return reading.set(items, false);
    case "take":
    case "takeLast": {
      const count = positional[0]!;
      // A number that is not whole is of another type than a count, as the compiler sees it. Rounding a negative one can
      // still leave it below 0, so `countProblem` words that.
      if (typeof count !== "number" || (count >= 0 && !Number.isInteger(count)))
        throw fault(
          "TSV043",
          listArgumentMessage(name, "count", describeShownValue(reading.shown(count)), "other") +
            (typeof count === "number" ? ROUND_COUNT_FIX : ""),
          span,
        );
      const problem = countProblem(name, count);
      if (problem !== undefined) throw fault("TSV043", problem, span);
      // A count beyond the length takes the whole list.
      return reading.list(
        name === "take" ? items.slice(0, count) : items.slice(Math.max(0, items.length - count)),
      );
    }
    case "intersection":
    case "union":
    case "difference":
      return reading.list(setOperation(reading, "list", name, items, positional[0]!, span));
    case "join": {
      checkTextArguments(LIST_JOIN, positional.map(reading.shown), span);
      // EVIDENCE: invariant: checkTextArguments proved that a given separator is text.
      const separator = (positional[0] as string | undefined) ?? ", ";
      let length = separator.length * Math.max(0, items.length - 1);
      const texts = items.map((item) => {
        const shown = text(item);
        length += shown.length;
        return shown;
      });
      checkTextLength(length, "join", span);
      return texts.join(separator);
    }
    default:
      throw new Error(`List method '${name}' has no reading implementation.`);
  }
}

/** A list's method that searches its items for one equal (`==`) to its argument. */
type Search = "contains" | "indexOf" | "lastIndexOf" | "count";

function isSearch(name: string): name is Search {
  return name === "contains" || name === "indexOf" || name === "lastIndexOf" || name === "count";
}

/** A list's search of `items` for `needle`: whether one is equal, the first or last one's index, or how many are. */
function search<V extends Readable>(
  reading: Reading<V>,
  items: readonly V[],
  name: Search,
  needle: V,
): boolean | number | null {
  switch (name) {
    case "contains":
      return findValue(reading, items, needle) >= 0;
    // A value that no element equals has no position: null (#840).
    case "indexOf":
    case "lastIndexOf": {
      const index = findValue(reading, items, needle, name === "lastIndexOf");
      return index < 0 ? null : index;
    }
    case "count": {
      const equals = reading.equality();
      let count = 0;
      for (const item of items) if (equals(item, needle)) count += 1;
      return count;
    }
  }
}

/** The index of the first element equal to `value`, or with `last` of the last one; -1 when there is none. */
function findValue<V extends Readable>(
  reading: Reading<V>,
  items: readonly V[],
  value: V,
  last = false,
): number {
  // A scalar equals only the same scalar, as strict equality compares it; runtime numbers are never NaN.
  if (value === null || typeof value !== "object")
    return last ? items.lastIndexOf(value) : items.indexOf(value);
  const equals = reading.equality();
  for (let step = 0; step < items.length; step += 1) {
    const index = last ? items.length - 1 - step : step;
    if (equals(items[index]!, value)) return index;
  }
  return -1;
}

/**
 * The elements of `intersection`, `union`, or `difference` of the `items` of a list or set of `kind` and `argument`,
 * which may be a list or a set whatever the receiver is.
 */
function setOperation<V extends Readable>(
  reading: Reading<V>,
  kind: ListKind,
  name: "intersection" | "union" | "difference",
  items: readonly V[],
  argument: V,
  span: SourceSpan,
): V[] {
  const other = reading.items(argument);
  if (other === null) {
    const shown = reading.shown(argument);
    throw fault(
      "TSV043",
      listArgumentMessage(
        name,
        "collection",
        describeValue(shown),
        isRange(shown) ? "range" : "other",
      ),
      span,
    );
  }
  const result = setOperationItems(reading, name, items, other);
  const method: ListMethod = LIST_METHODS[name];
  if (method.grows === true)
    checkCollectionLength(
      kind,
      result.length,
      Math.max(items.length, other.length),
      `${name}(...)`,
      span,
    );
  return result;
}

/**
 * Whether `toList()` on the range of whole numbers from `start` to `end` gives more numbers than a list can hold
 * (`MAX_COLLECTION_LENGTH`, V30 §6), and so fails before it builds the list: the message, or `null`. The compiler and
 * the runtime share it.
 */
export function rangeListLengthProblem(
  start: number,
  end: number,
  inclusive: boolean,
): string | null {
  const length = end - start + (inclusive ? 1 : 0);
  if (length <= MAX_COLLECTION_LENGTH) return null;
  const range = `${withoutNegativeZero(start)}${inclusive ? "..=" : ".."}${withoutNegativeZero(end)}`;
  return `toList() can make a list of at most ${groupedDigits(MAX_COLLECTION_LENGTH)} numbers, but ${range} holds ${groupedDigits(length)}. Use a smaller range.`;
}
