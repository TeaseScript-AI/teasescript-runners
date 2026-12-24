import { repairedObject, type TypePlan, type TypePropertyPlan } from "../../plan/model.js";
import {
  addOwnedSerializableSetValue,
  cloneCapturedSerializableValue,
  getSerializableDictEntry,
} from "./serializable-values.js";
import type {
  SerializableRuntimeProperty,
  SerializableRuntimeSet,
  SerializableRuntimeValue,
} from "../../values/value-shapes.js";
import { isDict, isList, isObject, isSet } from "../../values/value-predicates.js";
import {
  jsonAbandonedReading,
  jsonFieldMismatch,
  jsonKindMismatch,
  matchesValueType,
} from "./value-types.js";
import { VALUE_KIND_NAMES } from "../../values/value-kinds.js";

/*
 * Reading a value as the type a script expects of it, field by field (ADR 0021 rules 2.6 and 6.5): what `fromJson`
 * reads, and what a `load` finds stored. JSON reads a JSON object, which parses to a dict, as an object where the type
 * is one; a stored value is read as it is. A list, set or dict of records is read element by element, its default's
 * first element or value the template of each. Deep values are read without native recursion.
 */

type ObjectPlan = Extract<TypePlan, { kind: "object" }>;

/**
 * What a reading gives for a value that does not fit its type, or a field that is missing: never a value, so that no
 * valid value, `null` included, is taken for one (ADR 0021 rule 2.6).
 */
const MISFIT: unique symbol = Symbol("misfit");

/** One step of a path from the value read: a property's name, a list's or set's index, or a dict's key. */
export type FieldStep = string | number | { readonly key: string };

/**
 * A path from the value read, as its last step and the path above it (`null` at the value): parts below one part share
 * its path, so a reading links each step once and a warning alone spells a path out (`fieldPathText`).
 */
export interface FieldPath {
  readonly step: FieldStep;
  readonly up: FieldPath | null;
}

/**
 * A part of the value read that needs the default, a record's field or a collection's element: its path from the
 * value, and what the value holds there.
 */
export interface MissingField {
  readonly path: FieldPath;
  /** The value found there, or `undefined` for a missing field. */
  readonly found: SerializableRuntimeValue | undefined;
  readonly type: TypePlan;
  /** In a merge (`mergedReading`): a present field its donor record omits, left out of JSON and kept stored. */
  readonly omitted?: true;
}

/** The part of JSON because of which another does not read whole; `found` is `undefined` for a missing field. */
export interface JsonMisfit {
  /** Its path from the JSON, or `null` for the whole JSON. */
  readonly path: FieldPath | null;
  readonly found: SerializableRuntimeValue | undefined;
}

/**
 * How a value reads as a type: whole, as the type reads it (JSON objects as objects); by field, with the `fields` the
 * default supplies (`readExpected`); or not at all, which takes the whole default, because of the part `at`.
 */
export type ExpectedReading =
  | { readonly kind: "whole"; readonly value: SerializableRuntimeValue }
  | { readonly kind: "fields"; readonly fields: readonly MissingField[] }
  | { readonly kind: "none"; readonly at: JsonMisfit & { readonly type: TypePlan } };

/**
 * Whether `type` takes every value: the type of a property that nothing settles, a `null` in an object default (F18),
 * which JSON may leave out without a warning (ADR 0021 rule 2.6).
 */
function takesEveryValue(type: TypePlan): boolean {
  if (type.kind !== "union") return false;
  const open = new Set(
    type.members.flatMap((member) =>
      member.kind === "object"
        ? member.properties.length === 0
          ? ["object"]
          : []
        : "element" in member
          ? member.element === null
            ? [member.kind]
            : []
          : [member.kind],
    ),
  );
  return VALUE_KIND_NAMES.every((kind) => open.has(kind));
}

/** A record's fields by name: an object's properties, indexed once, or for JSON a dict's entries, which are. */
function fieldsOf(
  record: SerializableRuntimeValue,
  json: boolean,
): (name: string) => SerializableRuntimeValue | undefined {
  if (isObject(record)) {
    const fields = new Map(record.properties.map((property) => [property.name, property.value]));
    return (name) => fields.get(name);
  }
  if (json && isDict(record)) return (name) => getSerializableDictEntry(record, name)?.value;
  return () => undefined;
}

/** Whether a value is a record that an object type reads field by field: an object, or for JSON a dict. */
function isRecordValue(value: SerializableRuntimeValue, json: boolean): boolean {
  return isObject(value) || (json && isDict(value));
}

/**
 * The object type a record reads by field as `type` (`readExpected`, `repairedRecord`): the type itself, or a union's
 * object member where no other member takes the record as it is, as for an `object?` (#1223); `undefined` for a value
 * that is no record, or any other type.
 */
function recordType(
  value: SerializableRuntimeValue,
  type: TypePlan,
  json: boolean,
): ObjectPlan | undefined {
  const object = repairedObject(type);
  if (object === undefined || !isRecordValue(value, json)) return undefined;
  return type.kind === "union" &&
    type.members.some((member) => member !== object && matchesValueType(value, member))
    ? undefined
    : object;
}

/** A record's fields in its own order, as name and value: an object's properties, or a dict's entries. */
function recordFields(
  record: SerializableRuntimeValue,
): readonly { readonly name: string; readonly value: SerializableRuntimeValue }[] {
  if (isObject(record)) return record.properties;
  return isDict(record)
    ? record.entries.map((entry) => ({ name: entry.key, value: entry.value }))
    : [];
}

/**
 * The member of a union that reads `part` by its kind, or `undefined`: a record's object member, unless it is a dict
 * that fits the dict member as it is, which a union reads as it is (else its dict member).
 */
function memberFor(
  part: SerializableRuntimeValue,
  members: readonly TypePlan[],
): TypePlan | undefined {
  if (isList(part)) return members.find((member) => member.kind === "list");
  if (isSet(part)) return members.find((member) => member.kind === "set");
  if (!isRecordValue(part, true)) return undefined;
  const dict = isDict(part) ? members.find((member) => member.kind === "dict") : undefined;
  const object = members.find((member) => member.kind === "object");
  // only a choice between the two reads the dict whole
  if (object === undefined) return dict;
  return dict !== undefined && matchesValueType(part, dict) ? dict : object;
}

/**
 * Whole expected-type reads and union selection: docs/runtime/VALUES-AND-STORAGE.md#json-and-base64-text. `misfit` gets
 * the part of JSON that does not fit, its path below `value`'s own, `path`.
 */
function readWhole(
  value: SerializableRuntimeValue,
  type: TypePlan,
  json: boolean,
  misfit?: { readonly path: FieldPath | null; readonly found: (at: JsonMisfit) => void },
): SerializableRuntimeValue | typeof MISFIT {
  if (!json) return matchesValueType(value, type) ? value : MISFIT;
  interface Frame {
    /** The step to the part at `index`. */
    readonly step: (index: number) => FieldStep;
    readonly parts: readonly (readonly [SerializableRuntimeValue, TypePlan])[];
    readonly build: (read: readonly SerializableRuntimeValue[]) => SerializableRuntimeValue;
    readonly results: SerializableRuntimeValue[];
  }
  /** The frame that reads `part` as `of`, or the part's result where it needs none. */
  const open = (
    part: SerializableRuntimeValue,
    of: TypePlan,
  ): Frame | { readonly result: SerializableRuntimeValue | typeof MISFIT } => {
    // a list, set or dict is read part by part, and is itself where every part is (it fits as it is), so that no level
    // checks the levels below it again
    const collection = isList(part) || isSet(part) || isDict(part);
    if (!collection && matchesValueType(part, of)) return { result: part };
    const member = of.kind === "union" ? memberFor(part, of.members) : of;
    if (member === undefined) return { result: MISFIT };
    if (member.kind === "object") {
      const object = member;
      if (!isRecordValue(part, true)) return { result: MISFIT };
      const parts: (readonly [SerializableRuntimeValue, TypePlan])[] = [];
      const fieldOf = fieldsOf(part, true);
      // a field the type marks maybe absent fits when it is missing (`TypePropertyPlan.presence`)
      const present: TypePropertyPlan[] = [];
      for (const property of object.properties) {
        const field = fieldOf(property.name);
        if (field === undefined) {
          if (property.presence === "maybeAbsent") continue;
          return { result: MISFIT };
        }
        present.push(property);
        parts.push([field, property.type]);
      }
      // the record's other fields between the listed ones, in its own order, where the type keeps them
      const listed = new Map(present.map((property, index) => [property.name, index]));
      const fields = object.keepExtra === true ? recordFields(part) : null;
      return {
        step: (index) => present[index]!.name,
        parts,
        build: (read) => ({
          kind: "object",
          properties:
            fields === null
              ? present.map((property, index) => ({ name: property.name, value: read[index]! }))
              : fields.map((field) => {
                  const index = listed.get(field.name);
                  return {
                    name: field.name,
                    value: index === undefined ? field.value : read[index]!,
                  };
                }),
        }),
        results: [],
      };
    }
    if (member.kind === "list" || member.kind === "set") {
      const items =
        member.kind === "list"
          ? isList(part)
            ? part.items
            : null
          : isSet(part)
            ? part.items
            : null;
      if (items === null) return { result: MISFIT };
      const { kind, element } = member;
      if (element === null) return { result: part };
      return {
        step: (index) => index,
        parts: items.map((item) => [item, element] as const),
        build: (read) =>
          read.every((item, index) => item === items[index]) ? part : { kind, items: [...read] },
        results: [],
      };
    }
    if (member.kind === "dict" && isDict(part)) {
      const { element } = member;
      if (element === null) return { result: part };
      return {
        step: (index) => ({ key: part.entries[index]!.key }),
        parts: part.entries.map((entry) => [entry.value, element] as const),
        build: (read) =>
          read.every((value, index) => value === part.entries[index]!.value)
            ? part
            : {
                kind: "dict",
                entries: part.entries.map((entry, index) => ({
                  key: entry.key,
                  value: read[index]!,
                })),
              },
        results: [],
      };
    }
    return { result: MISFIT };
  };
  const frames: Frame[] = [];
  /** `MISFIT` for `part`, which the last frame reads next. */
  const misfitAt = (part: SerializableRuntimeValue): typeof MISFIT => {
    if (misfit === undefined) return MISFIT;
    let { path } = misfit;
    for (const frame of frames) path = { step: frame.step(frame.results.length), up: path };
    misfit.found({ path, found: part });
    return MISFIT;
  };
  const first = open(value, type);
  if ("result" in first) return first.result === MISFIT ? misfitAt(value) : first.result;
  frames.push(first);
  for (;;) {
    const frame = frames[frames.length - 1]!;
    if (frame.results.length === frame.parts.length) {
      frames.pop();
      const built = frame.build(frame.results);
      if (frames.length === 0) return built;
      frames[frames.length - 1]!.results.push(built);
      continue;
    }
    const [part, of] = frame.parts[frame.results.length]!;
    const next = open(part, of);
    if (!("result" in next)) frames.push(next);
    else if (next.result === MISFIT) return misfitAt(part);
    else frame.results.push(next.result);
  }
}

/**
 * What does not fit in `part`, a part of JSON that a reading by field does not walk into and that does not read whole
 * as its type: itself, or a part inside it. No record lacks a field there: the walk meets every such record itself.
 */
function jsonMisfit(part: JsonMisfit & { readonly type: TypePlan }): JsonMisfit {
  let at: JsonMisfit = part;
  if (part.found !== undefined)
    readWhole(part.found, part.type, true, {
      path: part.path,
      found: (inside) => {
        at = inside;
      },
    });
  return at;
}

/** A step of a reading by field (`FieldPath.step`) as one text key, a field's apart from an index's. */
function stepKey(step: FieldStep): string {
  return typeof step === "string"
    ? `.${step}`
    : typeof step === "number"
      ? `[${step}`
      : `{${step.key}`;
}

const REACHES_RECORD = new WeakMap<TypePlan, boolean>();

/** Whether a reading by field can meet a record below `type`: an object type, also inside a union or a collection. */
function reachesRecord(type: TypePlan): boolean {
  const below = (of: TypePlan): readonly TypePlan[] =>
    of.kind === "union"
      ? of.members
      : (of.kind === "list" || of.kind === "set" || of.kind === "dict") && of.element !== null
        ? [of.element]
        : [];
  // each type once, after the types below it, without native recursion
  const pending: [TypePlan, boolean][] = [[type, false]];
  for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
    const [at, after] = next;
    if (REACHES_RECORD.has(at)) continue;
    if (at.kind === "object") REACHES_RECORD.set(at, true);
    else if (after)
      REACHES_RECORD.set(
        at,
        below(at).some((part) => REACHES_RECORD.get(part)),
      );
    else {
      pending.push([at, true]);
      for (const part of below(at)) if (!REACHES_RECORD.has(part)) pending.push([part, false]);
    }
  }
  return REACHES_RECORD.get(type)!;
}

type CollectionPlan = Extract<TypePlan, { kind: "list" | "set" | "dict" }>;

/** How a reading by field walks into a part: a record by its object type, or a collection element by element. */
type Descent =
  | { readonly kind: "record"; readonly type: ObjectPlan }
  | { readonly kind: "collection"; readonly type: CollectionPlan; readonly element: TypePlan };

/**
 * How a reading by field walks into `part` read as `type` (ADR 0021 rules 2.6 and 6.5): a record by its object type
 * (`recordType`), also a union's; a list, set or dict of `type`'s member of its kind whose elements can be records
 * (`reachesRecord`), element by element; else `undefined`, where it reads `part` whole. The one decision of
 * `readExpected`, `mergedReading` and `replaceKeptTexts`.
 */
function descentAt(
  part: SerializableRuntimeValue,
  type: TypePlan,
  json: boolean,
): Descent | undefined {
  const record = recordType(part, type, json);
  if (record !== undefined) return { kind: "record", type: record };
  const member = type.kind === "union" ? memberFor(part, type.members) : type;
  if (member === undefined) return undefined;
  const ofKind =
    member.kind === "list"
      ? isList(part)
      : member.kind === "set"
        ? isSet(part)
        : member.kind === "dict" && isDict(part);
  if (!ofKind) return undefined;
  // EVIDENCE: invariant: the test above leaves a list, set or dict member, of the part's own kind.
  const collection = member as CollectionPlan;
  const element = collection.element;
  return element !== null && reachesRecord(element)
    ? { kind: "collection", type: collection, element }
    : undefined;
}

/**
 * A part a reading by field walks to: its step from the part above, the part (`undefined`: a missing field), its type,
 * a field's presence (`TypePropertyPlan.presence`), and whether it stands in a collection's element (`under`).
 */
interface Child {
  readonly step: FieldStep;
  readonly part: SerializableRuntimeValue | undefined;
  readonly type: TypePlan;
  readonly site: "field" | "element";
  readonly presence: TypePropertyPlan["presence"];
  readonly under: boolean;
}

/**
 * The parts a reading by field walks to below `part`, which `descent` walks into: a record's listed fields, else its
 * elements; `under`: `part` stands in a collection's element.
 */
function childrenOf(
  part: SerializableRuntimeValue,
  descent: Descent,
  json: boolean,
  under: boolean,
): { readonly count: number; readonly at: (index: number) => Child } {
  if (descent.kind === "record") {
    const fieldOf = fieldsOf(part, json);
    const { properties } = descent.type;
    return {
      count: properties.length,
      at: (index) => {
        const property = properties[index]!;
        return {
          step: property.name,
          part: fieldOf(property.name),
          type: property.type,
          site: "field",
          presence: property.presence,
          under,
        };
      },
    };
  }
  const { element } = descent;
  if (isDict(part))
    return {
      count: part.entries.length,
      at: (index) => {
        const entry = part.entries[index]!;
        return {
          step: { key: entry.key },
          part: entry.value,
          type: element,
          site: "element",
          presence: undefined,
          under: true,
        };
      },
    };
  // EVIDENCE: invariant: a collection descent is of the part's own kind (`descentAt`), here a list or a set.
  const { items } = part as { readonly items: readonly SerializableRuntimeValue[] };
  return {
    count: items.length,
    at: (index) => ({
      step: index,
      part: items[index]!,
      type: element,
      site: "element",
      presence: undefined,
      under: true,
    }),
  };
}

/**
 * How a reading by field takes `child`: walked into; kept, as read whole; absent, a missing field marked maybe absent;
 * supplied by the default, another missing field or one that does not read whole, or an element that does not read
 * whole where its type takes a record, whole from its template; else a misfit, which no default supplies (ADR 0021
 * rules 1.4, 2.6 and 6.5). An unproved missing field reads as the base did (`missingField`).
 */
function childReading(
  child: Child,
  json: boolean,
):
  | { readonly kind: "descent"; readonly descent: Descent }
  | { readonly kind: "kept"; readonly value: SerializableRuntimeValue }
  | { readonly kind: "absent" | "supplied" | "misfit" } {
  const { part, type, site } = child;
  if (part === undefined) return { kind: missingField(child, json) };
  const descent = descentAt(part, type, json);
  if (descent !== undefined) return { kind: "descent", descent };
  const kept = readWhole(part, type, json);
  if (kept !== MISFIT) return { kind: "kept", value: kept };
  return site === "field" || repairedObject(type) !== undefined
    ? { kind: "supplied" }
    : { kind: "misfit" };
}

/**
 * How a reading by field takes a missing field, by its presence: marked maybe absent, it fits; required, the default
 * supplies it; unproved, as the base read it there (#5087): in a collection's element a stored value fits and JSON
 * misfits, which gives the whole default; elsewhere the default supplies it.
 */
function missingField(child: Child, json: boolean): "absent" | "supplied" | "misfit" {
  switch (child.presence) {
    case "maybeAbsent":
      return "absent";
    case "unproved":
      return !child.under ? "supplied" : json ? "misfit" : "absent";
    default:
      return "supplied";
  }
}

/**
 * The fields a field reading takes from the default, as the steps of their paths from the record (`replaceKeptTexts`).
 */
interface SuppliedSteps {
  readonly below: Map<string, SuppliedSteps>;
  supplied: boolean;
}

/** A place on a field reading's record path below which the default supplies no field. */
const NONE_SUPPLIED: SuppliedSteps = { below: new Map(), supplied: false };

/** A place in JSON that holds a part, with the type it is read as there and its field path from a repaired record. */
interface KeptSlot {
  readonly part: SerializableRuntimeValue;
  readonly set: (value: SerializableRuntimeValue) => void;
  /** `null`: every part of it is kept as it is. */
  readonly type: TypePlan | null;
  /** The supplied parts below this one that a field reading names, or `null` below a part that reads whole. */
  readonly at: SuppliedSteps | null;
}

/**
 * File discovery visits only retained JSON values, never key names:
 * docs/runtime/VALUES-AND-STORAGE.md#json-and-base64-text.
 */
export function replaceKeptTexts(
  value: SerializableRuntimeValue,
  type: TypePlan,
  replace: (text: string) => string | undefined,
): SerializableRuntimeValue {
  const reading = readExpected(value, type, true);
  if (reading.kind === "none") return value;
  // each path's node made once, from the node of the path above it, which the paths below it share
  const supplied: SuppliedSteps = { below: new Map(), supplied: false };
  if (reading.kind === "fields") {
    const nodes = new Map<FieldPath, SuppliedSteps>();
    for (const field of reading.fields) {
      // the links up to the first with a node, then their nodes made from there down
      const unmade: FieldPath[] = [];
      let link: FieldPath | null = field.path;
      while (link !== null && !nodes.has(link)) {
        unmade.push(link);
        link = link.up;
      }
      let at = link === null ? supplied : nodes.get(link)!;
      for (let index = unmade.length - 1; index >= 0; index -= 1) {
        const made = unmade[index]!;
        const key = stepKey(made.step);
        let next = at.below.get(key);
        if (next === undefined) {
          next = { below: new Map(), supplied: false };
          at.below.set(key, next);
        }
        nodes.set(made, next);
        at = next;
      }
      at.supplied = true;
    }
  }
  let root = value;
  const pending: KeptSlot[] = [
    {
      part: value,
      set: (replaced) => {
        root = replaced;
      },
      type,
      at: reading.kind === "fields" ? supplied : null,
    },
  ];
  for (let slot = pending.pop(); slot !== undefined; slot = pending.pop()) {
    const { part, type: of } = slot;
    if (slot.at?.supplied === true) continue;
    // a field reading walks where `descentAt` walks; any other part it reads whole (`readWhole`), whatever a sibling's
    // repair
    const descent = slot.at !== null && of !== null ? descentAt(part, of, true) : undefined;
    const at = descent === undefined ? null : slot.at;
    if (typeof part === "string") {
      if (of !== null && !matchesValueType(part, of)) continue;
      const replaced = replace(part);
      if (replaced !== undefined) slot.set(replaced);
      continue;
    }
    if (!isList(part) && !isDict(part)) continue;
    // read by its type's member of its kind, as `readWhole` reads it, part by part also where it fits as it is
    let member: TypePlan | null = null;
    if (descent !== undefined) member = descent.type;
    else if (of !== null) {
      const found = of.kind === "union" ? memberFor(part, of.members) : of;
      if (found === undefined) continue;
      member = found;
    }
    const below = (step: FieldStep): SuppliedSteps | null =>
      at === null ? null : (at.below.get(stepKey(step)) ?? NONE_SUPPLIED);
    if (isList(part)) {
      if (member !== null && member.kind !== "list") continue;
      const element = member === null ? null : member.element;
      const { items } = part;
      // last first, so that the stack gives the parts in reading order
      for (let index = items.length - 1; index >= 0; index -= 1)
        pending.push({
          part: items[index] ?? null,
          set: (replaced) => {
            items[index] = replaced;
          },
          type: element,
          at: below(index),
        });
      continue;
    }
    if (member !== null && member.kind !== "dict" && member.kind !== "object") continue;
    const listed =
      member?.kind === "object"
        ? new Map(member.properties.map((property) => [property.name, property.type]))
        : null;
    const keeps = member?.kind === "object" && member.keepExtra === true;
    for (const entry of [...part.entries].reverse()) {
      // an object type keeps its listed properties, the others left out unless it keeps them as they are
      const listedType = listed?.get(entry.key);
      if (listed !== null && listedType === undefined && !keeps) continue;
      pending.push({
        part: entry.value,
        set: (replaced) => {
          entry.value = replaced;
        },
        type: listedType ?? (member?.kind === "dict" ? member.element : null),
        at:
          listed === null
            ? below({ key: entry.key })
            : listedType === undefined
              ? null
              : below(entry.key),
      });
    }
  }
  return root;
}

/**
 * A reading by field walks records and collections of records part by part (`descentAt`). A value whose every part
 * reads whole, or is a missing field that fits, is whole; each other part needs the default, in reading order, but a
 * misfit (`childReading`) makes it none, unless it stands in a stored field, which can take its own default. Any other
 * value or type reads whole or not at all.
 */
export function readExpected(
  value: SerializableRuntimeValue,
  type: TypePlan,
  json: boolean,
): ExpectedReading {
  const first = descentAt(value, type, json);
  if (first === undefined) {
    const whole = type.kind === "object" ? MISFIT : readWhole(value, type, json);
    return whole === MISFIT
      ? { kind: "none", at: { path: null, found: value, type } }
      : { kind: "whole", value: whole };
  }
  const fields: MissingField[] = [];
  const frames: {
    readonly children: ReturnType<typeof childrenOf>;
    next: number;
    /** The frame's part's path, which its children's link to. */
    readonly path: FieldPath | null;
    /** Whether the frame's part is, or stands in, a record's field. */
    readonly inField: boolean;
  }[] = [{ children: childrenOf(value, first, json, false), next: 0, path: null, inField: false }];
  while (frames.length > 0) {
    const frame = frames[frames.length - 1]!;
    if (frame.next === frame.children.count) {
      frames.pop();
      continue;
    }
    const child = frame.children.at(frame.next++);
    const read = childReading(child, json);
    if (read.kind === "descent") {
      // EVIDENCE: invariant: a descent is only ever found for a part that is there.
      frames.push({
        children: childrenOf(child.part!, read.descent, json, child.under),
        next: 0,
        path: { step: child.step, up: frame.path },
        inField: frame.inField || child.site === "field",
      });
    } else if (read.kind === "supplied" || (read.kind === "misfit" && !json && frame.inField))
      fields.push({
        path: { step: child.step, up: frame.path },
        found: child.part,
        type: child.type,
      });
    else if (read.kind === "misfit")
      return {
        kind: "none",
        at: { path: { step: child.step, up: frame.path }, found: child.part, type: child.type },
      };
  }
  if (fields.length > 0) return { kind: "fields", fields };
  const whole = readWhole(value, type, json);
  return whole === MISFIT
    ? { kind: "none", at: { path: null, found: value, type } }
    : { kind: "whole", value: whole };
}

/**
 * The JSON record `record` as the properties of its own fields, their values as they are, where its type keeps every
 * key (`keepExtra`); else none, and the listed fields are added.
 */
function jsonRecordFields(
  record: SerializableRuntimeValue,
  type: ObjectPlan,
): SerializableRuntimeProperty[] {
  return type.keepExtra === true
    ? recordFields(record).map((field) => ({ name: field.name, value: field.value }))
    : [];
}

/**
 * What a reading by field and its default give together (`mergedReading`): the repaired value with the parts it
 * repaired in reading order, or the first part that needs the default where it has none to give, which takes the whole
 * default.
 */
type MergedReading =
  | {
      readonly kind: "merged";
      readonly value: SerializableRuntimeValue;
      readonly repaired: readonly MissingField[];
      /** Whether a field took its own default, without which the reading would be abandoned. */
      readonly rescued: boolean;
    }
  | { readonly kind: "abandoned"; readonly at: MissingField };

/**
 * `candidate` read by field, repaired from `fallback` (ADR 0021 rules 2.6 and 6.5), walking where `readExpected` walks;
 * a copy of its own. A field the donor record omits stays missing, or is left out of JSON and kept stored. A part that
 * needs the default where that has no record or template abandons the reading, unless a stored field around it takes its
 * own default (`takeFieldDefault`).
 */
export function mergedReading(
  candidate: SerializableRuntimeValue,
  fallback: SerializableRuntimeValue,
  type: TypePlan,
  json: boolean,
): MergedReading {
  const first = descentAt(candidate, type, json);
  if (first === undefined) return { kind: "merged", value: fallback, repaired: [], rescued: false };
  interface Frame {
    readonly part: SerializableRuntimeValue;
    readonly descent: Descent;
    readonly children: ReturnType<typeof childrenOf>;
    next: number;
    /** What the default holds here (`donorOf`): the record, or any list, set or dict, whose template supplies. */
    readonly donor: SerializableRuntimeValue | undefined;
    readonly results: (SerializableRuntimeValue | typeof ABSENT)[];
    /** Whether a result is not its part's own, so that the frame builds a new value (`builtFrame`). */
    changed: boolean;
    /** The frame's part's path, which its children's link to. */
    readonly path: FieldPath | null;
    /** How many parts were repaired before the frame's. */
    readonly repairedBefore: number;
  }
  const frameOf = (
    part: SerializableRuntimeValue,
    descent: Descent,
    donor: SerializableRuntimeValue | undefined,
    path: FieldPath | null,
    under: boolean,
  ): Frame => ({
    part,
    descent,
    children: childrenOf(part, descent, json, under),
    next: 0,
    donor,
    results: [],
    // JSON's record is built as an object from its dict
    changed: json && descent.kind === "record",
    path,
    repairedBefore: repaired.length,
  });
  const repaired: MissingField[] = [];
  // each donor record's fields indexed once, a template many elements share included
  const donorFields = new Map<SerializableRuntimeValue, ReturnType<typeof fieldsOf>>();
  /** What a frame's donor gives the part at `step`: a record's field, a collection's template. */
  const donated = (frame: Frame, step: FieldStep): SerializableRuntimeValue | undefined => {
    const { donor } = frame;
    if (donor === undefined) return undefined;
    if (frame.descent.kind === "record") {
      if (typeof step !== "string") return undefined;
      let fields = donorFields.get(donor);
      if (fields === undefined) {
        fields = fieldsOf(donor, false);
        donorFields.set(donor, fields);
      }
      return fields(step);
    }
    if (isList(donor) || isSet(donor)) return donor.items[0];
    return isDict(donor) ? donor.entries[0]?.value : undefined;
  };
  const frames: Frame[] = [
    frameOf(candidate, first, donorOf(first, fallback) ? fallback : undefined, null, false),
  ];
  let rescued = false;
  /**
   * Gives the field around a part the default cannot repair, the nearest whose record the default has, its own default
   * whole where it holds a wrong part (V30 §25); `false` where it gives none. JSON's field takes none, so that no file
   * already stored for it is dropped.
   */
  const takeFieldDefault = (): boolean => {
    if (json) return false;
    for (let index = frames.length - 1; index > 0; index -= 1) {
      const above = frames[index - 1]!;
      const field = above.children.at(above.next - 1);
      if (field.site === "element" || above.donor === undefined) continue;
      const given = donated(above, field.step);
      // EVIDENCE: invariant: a frame is only ever pushed for a part that is there.
      if (given === undefined || matchesValueType(field.part!, field.type)) return false;
      const { path, repairedBefore } = frames[index]!;
      frames.length = index;
      repaired.length = repairedBefore;
      // EVIDENCE: invariant: only the first frame's path is `null`, and the loop ends above it.
      repaired.push({ path: path!, found: field.part, type: field.type });
      above.results.push(given);
      above.changed = true;
      rescued = true;
      return true;
    }
    return false;
  };
  for (;;) {
    const frame = frames[frames.length - 1]!;
    if (frame.next === frame.children.count) {
      frames.pop();
      // a part no repair changed is its own, so that no level above copies it again
      const built = frame.changed
        ? builtFrame(frame.part, frame.descent, frame.results, json)
        : frame.part;
      if (frames.length === 0) {
        // a wrong field its donor record omits is kept and does not fit the load's type, so no field is rescued beside
        // one: the whole default stands, as where nothing is (#8392)
        const kept = rescued ? repaired.find((part) => part.omitted === true) : undefined;
        if (kept !== undefined) return { kind: "abandoned", at: kept };
        return { kind: "merged", value: cloneCapturedSerializableValue(built), repaired, rescued };
      }
      const parent = frames[frames.length - 1]!;
      parent.results.push(built);
      if (built !== frame.part) parent.changed = true;
      continue;
    }
    const child = frame.children.at(frame.next++);
    const read = childReading(child, json);
    if (read.kind === "kept") {
      const kept = json ? read.value : child.part!;
      frame.results.push(kept);
      if (kept !== child.part) frame.changed = true;
      continue;
    }
    if (read.kind === "absent") {
      frame.results.push(ABSENT);
      continue;
    }
    if (read.kind === "descent") {
      // walked as the reading and the file store walk it, its donor the default's part of its kind or none
      const given = donated(frame, child.step);
      // EVIDENCE: invariant: a descent is only ever found for a part that is there.
      frames.push(
        frameOf(
          child.part!,
          read.descent,
          given !== undefined && donorOf(read.descent, given) ? given : undefined,
          { step: child.step, up: frame.path },
          child.under,
        ),
      );
      continue;
    }
    const missing: MissingField = {
      path: { step: child.step, up: frame.path },
      found: child.part,
      type: child.type,
    };
    if (read.kind === "misfit" || frame.donor === undefined) {
      if (takeFieldDefault()) continue;
      return { kind: "abandoned", at: missing };
    }
    const given = donated(frame, child.step);
    if (given === undefined && child.site === "field") {
      if (child.part !== undefined) {
        repaired.push({ ...missing, omitted: true });
        if (json) frame.changed = true;
      }
      frame.results.push(json || child.part === undefined ? ABSENT : child.part);
      continue;
    }
    // a field takes the donor's field; an element the template, which must be a record
    if (given === undefined || (child.site === "element" && !isObject(given))) {
      if (takeFieldDefault()) continue;
      return { kind: "abandoned", at: missing };
    }
    repaired.push(missing);
    frame.results.push(given);
    frame.changed = true;
  }
}

/** A field a merge leaves out of the record it builds (`mergedReading`). */
const ABSENT: unique symbol = Symbol("absent");

/** Whether the default's `value` can supply a part walked by `descent`: an object for a record, a list, set or dict for a collection of any kind. */
function donorOf(descent: Descent, value: SerializableRuntimeValue): boolean {
  return descent.kind === "record"
    ? isObject(value)
    : isList(value) || isSet(value) || isDict(value);
}

/** The value a merge frame builds from its part and the values of its children, in `childrenOf`'s order. */
function builtFrame(
  part: SerializableRuntimeValue,
  descent: Descent,
  results: readonly (SerializableRuntimeValue | typeof ABSENT)[],
  json: boolean,
): SerializableRuntimeValue {
  if (descent.kind === "record") {
    const { properties: listed } = descent.type;
    // JSON's object of the listed fields, or of all its keys; a stored record's other fields kept, in its own order
    const properties: SerializableRuntimeProperty[] = json
      ? jsonRecordFields(part, descent.type)
      : recordFields(part).map((field) => ({ name: field.name, value: field.value }));
    const index = new Map(properties.map((property) => [property.name, property]));
    const absent = new Set<string>();
    listed.forEach((property, at) => {
      const result = results[at]!;
      const existing = index.get(property.name);
      if (result === ABSENT) absent.add(property.name);
      else if (existing !== undefined) existing.value = result;
      else properties.push({ name: property.name, value: result });
    });
    return {
      kind: "object",
      properties:
        absent.size === 0 ? properties : properties.filter((field) => !absent.has(field.name)),
    };
  }
  // EVIDENCE: invariant: only a record's field is ever `ABSENT`.
  const values = results as readonly SerializableRuntimeValue[];
  if (isDict(part))
    return {
      kind: "dict",
      entries: part.entries.map((entry, at) => ({ key: entry.key, value: values[at]! })),
    };
  if (isSet(part)) {
    // the first of equal members is kept, in insertion order; only members of one kind and size can be equal, so only
    // they are keyed, and a member alone of its shape at this level is not keyed here
    const shapes = values.map(shapeOf);
    const counts = new Map<string, number>();
    for (const shape of shapes) counts.set(shape, (counts.get(shape) ?? 0) + 1);
    const groups = new Map<string, SerializableRuntimeSet>();
    const items = values.filter((item, at) => {
      const shape = shapes[at]!;
      if (counts.get(shape) === 1) return true;
      let group = groups.get(shape);
      if (group === undefined) {
        group = { kind: "set", items: [] };
        groups.set(shape, group);
      }
      return addOwnedSerializableSetValue(group, item);
    });
    return { kind: "set", items };
  }
  return { kind: "list", items: [...values] };
}

/** A value's kind and size, which two equal values share (`serializableEquals`): one text for every other value. */
function shapeOf(value: SerializableRuntimeValue): string {
  if (isList(value) || isSet(value)) return `${value.kind}:${value.items.length}`;
  if (isObject(value)) return `object:${value.properties.length}`;
  return isDict(value) ? `dict:${value.entries.length}` : "value";
}

/**
 * Expected-field repair and stored/JSON field order (ADR 0021 rules 2.6 and 6.5):
 * docs/runtime/VALUES-AND-STORAGE.md#json-and-base64-text. `mergedReading`'s value, or `fallback` where it abandons the
 * reading.
 */
export function repairedRecord(
  candidate: SerializableRuntimeValue,
  fallback: SerializableRuntimeValue,
  type: TypePlan,
  json: boolean,
): SerializableRuntimeValue {
  const merged = mergedReading(candidate, fallback, type, json);
  return merged.kind === "merged" ? merged.value : fallback;
}

/**
 * `parsed`, `fromJson`'s JSON, read as `expected` (ADR 0021 rule 2.6): the value when it reads whole; else the call needs
 * its default, with the value the default repairs (`jsonRepaired`), or `null` for JSON of another kind, the one reading
 * `warn` gets a `TSW020` message for here.
 */
export function jsonRead(
  parsed: SerializableRuntimeValue,
  expected: TypePlan,
  warn: (message: string) => void,
): { readonly needed: boolean; readonly value: SerializableRuntimeValue } {
  const reading = readExpected(parsed, expected, true);
  if (reading.kind === "whole") return { needed: false, value: reading.value };
  if (reading.kind === "none") {
    warn(jsonKindMismatch(expected, jsonMisfit(reading.at)));
    return { needed: true, value: null };
  }
  return { needed: true, value: parsed };
}

/**
 * `record`, what `jsonRead` left for the default, repaired from `fallback` once the default ran (#5087, candidate Q):
 * `warn` gets a `TSW020` message for each part it repaired, but a property nothing settles that the JSON lacks, or one
 * for the whole default where the reading is abandoned.
 */
export function jsonRepaired(
  record: SerializableRuntimeValue,
  fallback: SerializableRuntimeValue,
  expected: TypePlan,
  warn: (message: string) => void,
): SerializableRuntimeValue {
  const merged = mergedReading(record, fallback, expected, true);
  if (merged.kind === "abandoned") {
    warn(jsonAbandonedReading(merged.at, jsonMisfit(merged.at)));
    return fallback;
  }
  for (const field of merged.repaired)
    if (!takesEveryValue(field.type)) warn(jsonFieldMismatch(field, jsonMisfit(field)));
  return merged.value;
}
