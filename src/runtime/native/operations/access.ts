import { isDictProperty, missingDictPropertyMessage } from "../../../dict-operations.js";
import { isCalledProperty } from "../../../list-methods.js";
import { validateCallReceiver } from "../../expression-rules/assignment.js";
import type { PlanSourceLocation } from "../../../plan/model.js";
import type { SourceSpan as RichSourceSpan } from "../../../source.js";
import { stringLength, unknownTextMemberMessage } from "../../../text-operations.js";
import { fault } from "../../errors.js";
import {
  collectionProperty,
  emptyCollection,
  leafProperty,
  listPositionValue,
  type Missing,
  missingKeyValue,
  missingObjectProperty,
  notIndexableValue,
  STOPS,
} from "../../values/access-rules.js";
import { listHasPosition } from "../../values/collection-operations.js";
import { dictKeyValue } from "../../values/literal-rules.js";
import type { LabelSource } from "../../values/value-text.js";
import { fromCanonical, toCanonical } from "../values/codec.js";
import { copyNativeValue } from "../values/copy.js";
import { NativeSet } from "../values/native-set.js";
import {
  NativeDict,
  NativeObject,
  type NativeValue,
  type NativeView,
} from "../values/native-value.js";
import { readSpeakerProperty, type SpeakerReads } from "./speakers.js";

// Reading a property or an element of a native value, and checking an index store's target: the walk is native, the
// rules and messages are `../../values/access-rules.ts`', and a value is made canonical only for a failure's message.

type SourceSpan = RichSourceSpan | PlanSourceLocation;

/** An index read's receiver and index as the source spells them, and the places its failures name. */
export interface IndexContext {
  /** The receiver as a message names it (`receiverLabel`). */
  readonly owner: string | null;
  /** The index as a list position names it. */
  readonly index: string | null;
  /** The index as a dict key names it (`planLabel`). */
  readonly key: string | null;
  readonly indexSpan: SourceSpan;
  readonly span: SourceSpan;
}

/** An index store's context: also where its index is read, on the accepted list or dict receiver, before its check. */
export interface IndexStoreContext extends IndexContext {
  read(key: NativeValue): void;
}

/** Only a list or a dict is indexed: `TSR004` for a set, `TSR008` for any other value. */
export function checkIndexable(value: NativeValue, owner: string | null, span: SourceSpan): void {
  if (!Array.isArray(value) && !(value instanceof NativeDict))
    throw notIndexableValue("TSR008", owner, toCanonical(value), span);
}

/**
 * `value[index]`, `value` checked as indexable after its index was evaluated (`checkIndexable`): the element itself,
 * not a copy.
 */
export function indexValue<M extends undefined>(
  value: NativeValue,
  index: NativeValue,
  context: IndexContext,
  missing: Missing<M>,
): NativeValue | M {
  checkIndexable(value, context.owner, context.span);
  if (value instanceof NativeDict) {
    const key =
      typeof index === "string"
        ? index
        : dictKeyValue(toCanonical(index), context.key, context.indexSpan);
    const entry = value.entries.get(key);
    if (entry === undefined)
      return missing(
        () => missingKeyValue(key, context.owner, context.key, context.span),
        key,
        value.entries,
      );
    return entry;
  }
  if (!Array.isArray(value))
    throw new Error("checkIndexable passed a value that is no list or dict.");
  const position = listPositionValue(
    value.length,
    typeof index === "number" ? index : toCanonical(index),
    "read",
    context,
    context.indexSpan,
    missing,
  );
  return position === undefined ? position : value[position]!;
}

/** The value at `selector` of a list or dict; `undefined` for any other receiver, or no such element or key. */
export function elementAt(object: NativeValue, selector: NativeValue): NativeValue | undefined {
  if (Array.isArray(object))
    return typeof selector === "number" && listHasPosition(object.length, selector)
      ? object[selector]
      : undefined;
  if (object instanceof NativeDict)
    return typeof selector === "string" ? object.entries.get(selector) : undefined;
  return undefined;
}

/**
 * An index store's target check: `TSR004` for a set; for a dict, `key` as a dict key (`dictKeyValue`, at
 * `context.indexSpan`); `TSR005` for any other value but a list; for a list, `key` as a position to assign
 * (`listPositionValue`).
 */
export function checkIndexTarget(
  object: NativeValue,
  key: NativeValue,
  context: IndexStoreContext,
):
  | { readonly kind: "dict"; readonly dict: NativeDict; readonly key: string }
  | { readonly kind: "list"; readonly list: NativeValue[]; readonly index: number } {
  if (object instanceof NativeSet)
    throw notIndexableValue("TSR004", context.owner, toCanonical(object), context.span);
  if (object instanceof NativeDict) {
    context.read(key);
    return {
      kind: "dict",
      dict: object,
      key:
        typeof key === "string"
          ? key
          : dictKeyValue(toCanonical(key), context.key, context.indexSpan),
    };
  }
  if (!Array.isArray(object))
    throw notIndexableValue("TSR005", context.owner, toCanonical(object), context.span);
  context.read(key);
  return {
    kind: "list",
    list: object,
    index: listPositionValue(
      object.length,
      typeof key === "number" ? key : toCanonical(key),
      "assign",
      context,
      context.indexSpan,
      STOPS,
    ),
  };
}

/** What a property read reads of a session: its speakers (`SpeakerReads`), and a handle's property by its rule. */
export interface PropertyReads extends SpeakerReads {
  /** The property `name` of the handle or camera view `value`; `undefined` for a kind generated code holds none of. */
  handleProperty(value: NativeValue, name: string, span: SourceSpan): NativeValue | undefined;
}

/** Checks that `value` has the draw `name`: only a list or a set has `random()`, another is refused as a method call's. */
export function validateDrawReceiver(value: NativeValue, name: string, span: SourceSpan): void {
  if (isCalledProperty(name) && !Array.isArray(value) && !(value instanceof NativeSet))
    validateCallReceiver(toCanonical(value), "random", span);
}

/**
 * The property `name` of `value`, which the source spells `owner.label`: the value itself, not a copy, except a dict's
 * `keys` and `values`, new lists; a speaker's or a handle's from `reads`. `pick` gives the
 * index of a list's or set's `random` element among `count`, `select` the element at an index. `steps` is for `missing`.
 */
export function propertyValue<M extends undefined>(
  reads: PropertyReads,
  value: NativeValue,
  name: string,
  owner: LabelSource,
  span: SourceSpan,
  pick: (
    count: number,
    candidates: Iterable<NativeView>,
    select: (index: number) => NativeValue,
  ) => number,
  missing: Missing<M>,
  steps?: number,
): NativeValue | M {
  if (value instanceof NativeObject) {
    const property = value.properties.get(name);
    if (property === undefined)
      return missing(
        () => missingObjectProperty(owner.label, name, [...value.properties.keys()], span),
        name,
        value.properties,
        steps,
      );
    return property;
  }
  if (Array.isArray(value) || value instanceof NativeSet) {
    const length = Array.isArray(value) ? value.length : value.size;
    const kind = Array.isArray(value) ? "list" : "set";
    const property = collectionProperty(kind, name, span);
    if (property === "length") return length;
    if (length === 0) return missing(() => emptyCollection(property, kind, owner.label, span));
    const select = memberAt(value);
    const index =
      property === "first" ? 0 : property === "last" ? length - 1 : pick(length, value, select);
    return select(index);
  }
  if (typeof value === "string") {
    if (name === "length") return stringLength(value);
    throw fault("TSR017", unknownTextMemberMessage(name, "property"), span);
  }
  if (value instanceof NativeDict) {
    if (!isDictProperty(name))
      throw fault("TSR017", missingDictPropertyMessage(name, owner.label), span);
    if (name === "length") return value.entries.size;
    return name === "keys"
      ? [...value.entries.keys()]
      : [...value.entries.values()].map(copyNativeValue);
  }
  if (typeof value === "object" && value !== null && value.kind === "speakerReference")
    return readSpeakerProperty(reads, value, name, span, missing, steps);
  if (typeof value === "object" && value !== null && READS_SESSION.has(value.kind)) {
    const property = reads.handleProperty(value, name, span);
    if (property === undefined)
      throw new Error(`Generated code cannot read a property of a ${value.kind} yet.`);
    return property;
  }
  return fromCanonical(leafProperty(value, name, owner, span));
}

function setMember(set: NativeSet, index: number): NativeValue {
  let at = 0;
  for (const member of set) if (at++ === index) return member;
  throw new Error(`A set of ${set.size} members has no member at ${index}.`);
}

/**
 * The member of `value` at an index, a set's found by one walk and kept for the last index asked (#3027 step 7): a
 * draw's preview and the branch that reads the selected member ask for the same one.
 */
export function memberAt(
  value: readonly NativeValue[] | NativeSet,
): (index: number) => NativeValue {
  if (!(value instanceof NativeSet)) return (index) => value[index]!;
  const set = value;
  let found: { readonly index: number; readonly member: NativeValue } | null = null;
  return (index) => {
    if (found?.index !== index) found = { index, member: setMember(set, index) };
    return found.member;
  };
}

/** The other kinds whose properties read the session's state (timers, media, messages, buttons, the camera). */
const READS_SESSION: ReadonlySet<string> = new Set([
  "timerHandle",
  "mediaHandle",
  "messageHandle",
  "permanentButtonHandle",
  "cameraView",
]);
