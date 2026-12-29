import type {
  PartCheckPlan,
  PlanSourceLocation,
  TypeCheckPlan,
  TypePlan,
} from "../../plan/model.js";
import type { SourceSpan } from "../../source.js";
import type { StartValueOwner } from "../../start-value-rules.js";
import {
  booleanFromText,
  describeConversionResult,
  numberFromText,
  withoutNegativeZero,
  type ValueConversion,
} from "../../conversions.js";
import { formatAngle } from "../../angle.js";
import { formatDuration } from "../../duration.js";
import { ownFault, RuntimeFault } from "../errors.js";
import { messageText } from "./text-length.js";
import { quotedText } from "./value-text.js";
import type {
  SerializableRuntimeDict,
  SerializableRuntimeList,
  SerializableRuntimeObject,
  SerializableRuntimeSet,
  SerializableRuntimeValue,
} from "../../values/value-shapes.js";
import {
  isAngle,
  isAnyDuration,
  isDict,
  isList,
  isObject,
  isSet,
} from "../../values/value-predicates.js";
import { describeValue, VALUE_KIND_NAMES, VALUE_KINDS } from "../../values/value-kinds.js";
import { ROUND_COUNT_FIX, ROUND_NUMBER_FIX } from "../../loop-rules.js";
import type { FieldPath, FieldStep, JsonMisfit, MissingField } from "./expected-reading.js";
import { copySpan } from "../../plan/source-location.js";

type Span = SourceSpan | PlanSourceLocation;

/** A value that holds no other values, which both forms of a value hold alike: a scalar or a leaf record. */
type TypeLeaf = Exclude<
  SerializableRuntimeValue,
  | SerializableRuntimeList
  | SerializableRuntimeSet
  | SerializableRuntimeObject
  | SerializableRuntimeDict
>;

/**
 * A value as a type check reads it: a list's or set's items, a dict's entries or an object's properties, or a leaf. Each
 * form of a value gives its own (`canonicalParts`; a native value's in `native/values/type-checks.ts`), and one matcher
 * checks both.
 */
export type TypeParts<V> =
  | { readonly kind: "list" | "set"; readonly items: Iterable<V> }
  | { readonly kind: "dict"; readonly entries: Iterable<readonly [string, V]> }
  | { readonly kind: "object"; readonly properties: () => ReadonlyMap<string, V> }
  | TypeLeaf;

/**
 * The type checks below, of values of one form, each value read through that form's `TypeParts`. `start`: whose start
 * value runs, `null` in the story, for a fix hint that works there (`typeFix`).
 */
export interface TypeChecks<V> {
  readonly assertValueType: (
    value: V,
    check: TypeCheckPlan,
    span: Span,
    start?: StartValueOwner | null,
  ) => void;
  readonly assertPartType: (value: V, check: TypeCheckPlan, span: Span) => void;
  readonly assertPartChecks: (value: V, checks: readonly PartCheckPlan[], span: Span) => void;
  readonly assertFallbackType: (
    value: V,
    check: TypeCheckPlan,
    span: Span,
    start?: StartValueOwner | null,
  ) => void;
  readonly matchesValueType: (value: V, type: TypePlan) => boolean;
}

/**
 * The type checks of values that `parts` reads, which gives a scalar back as it is: a fallback's `null`, the fix hint
 * and a nested number's wording read the value itself.
 */
export function typeChecks<V>(parts: (value: V) => TypeParts<V>): TypeChecks<V> {
  return {
    assertValueType: (value, check, span, start = null) =>
      checkValueType(parts, value, check, span, start ?? "expression"),
    assertPartType: (value, check, span) => checkValueType(parts, value, check, span, "part"),
    assertPartChecks: (value, checks, span) => checkParts(parts, value, checks, span),
    assertFallbackType: (value, check, span, start = null) => {
      if (value !== null) checkValueType(parts, value, check, span, start ?? "expression");
    },
    matchesValueType: (value, type) => findTypeMismatch(parts, value, type) === null,
  };
}

/** A canonical value as a type check reads it: a list and a set as they are, an object's properties named once. */
function canonicalParts(value: SerializableRuntimeValue): TypeParts<SerializableRuntimeValue> {
  if (isList(value) || isSet(value)) return value;
  if (isDict(value)) return { kind: "dict", entries: entryPairs(value) };
  if (isObject(value))
    return {
      kind: "object",
      properties: () =>
        new Map(value.properties.map((property) => [property.name, property.value])),
    };
  return value;
}

function* entryPairs(
  dict: SerializableRuntimeDict,
): Generator<readonly [string, SerializableRuntimeValue]> {
  for (const entry of dict.entries) yield [entry.key, entry.value];
}

const CANONICAL = typeChecks(canonicalParts);

/**
 * Checks that a value the compiler could not know fits the type of the place that receives it (ADR 0021 rule 1.7);
 * a value that does not fit fails with `TSR058`, which names the place and the part that does not fit.
 */
export function assertValueType(
  value: SerializableRuntimeValue,
  check: TypeCheckPlan,
  span: Span,
  start: StartValueOwner | null = null,
): void {
  CANONICAL.assertValueType(value, check, span, start);
}

/**
 * `assertValueType` for a part of a checked value, such as a part a store's plan names or an element `addAll` adds: its
 * sentence gives no fix hint, since the check cannot tell a part written in the source from one of outside data (#1683,
 * #5281).
 */
export function assertPartType(
  value: SerializableRuntimeValue,
  check: TypeCheckPlan,
  span: Span,
): void {
  CANONICAL.assertPartType(value, check, span);
}

/** The checks of the instruction that stores a value: of the value whole, and of the parts its plan names. */
export interface StoreChecks {
  readonly typeCheck?: TypeCheckPlan;
  readonly partChecks?: readonly PartCheckPlan[];
}

/** Only owed checks may select a load's fallback. A broken proof must reach the store and stop there. */
export function storeMismatch(value: SerializableRuntimeValue, checks: StoreChecks): string | null {
  const { typeCheck, partChecks } = checks;
  const whole =
    typeCheck === undefined || typeCheck.proved
      ? null
      : valueTypeMismatch(canonicalParts, value, typeCheck, "expression");
  return (
    whole ?? (partChecks === undefined ? null : partMismatch(canonicalParts, value, partChecks))
  );
}

/** What a checked value is: a whole expression's in the story, one in that owner's start value, or a part of a value. */
type Checked = "expression" | StartValueOwner | "part";

/**
 * `assertValueType`'s message for a value that does not fit, or `null`, with its fix hint only where that value is the
 * checked expression's own (no `part`, and no path below it), the one place a hint is sure to apply (#1683).
 */
function valueTypeMismatch<V>(
  parts: (value: V) => TypeParts<V>,
  value: V,
  check: TypeCheckPlan,
  checked: Checked,
): string | null {
  const mismatch = findMisfittingPart(parts, value, check.type);
  if (mismatch === null) return null;
  const taken =
    mismatch.path === ""
      ? describeShownParts(parts(value))
      : `${describeParts(parts(value))} with ${describeMisfit(parts, mismatch.value)} at ${mismatch.path}`;
  const fix =
    checked !== "part" && mismatch.path === ""
      ? typeFix(mismatch, checked === "expression" ? null : checked)
      : "";
  return `${capitalize(check.place)} holds ${describeType(check.type)}, so it cannot take ${taken}.${fix}`;
}

function checkValueType<V>(
  parts: (value: V) => TypeParts<V>,
  value: V,
  check: TypeCheckPlan,
  span: Span,
  checked: Checked,
): void {
  if (check.proved && confirms(parts, value, check.type)) return;
  const mismatch = valueTypeMismatch(parts, value, check, checked);
  if (mismatch !== null && check.proved)
    throw ownFault("TSR103", "The compiler proved a type that the value does not have.", span);
  if (mismatch !== null) throw new RuntimeFault("TSR058", mismatch, copySpan(span));
}

// A successful proof needs no path or mismatch message. In a long list, avoid
// allocating a match frame and building a path for every scalar. Anything this
// cannot confirm goes through the ordinary matcher, including unions of lists.
function scalarKinds(type: TypePlan): number {
  switch (type.kind) {
    case "null":
      return 1;
    case "boolean":
      return 2;
    case "string":
      return 4;
    case "integer":
      return 8;
    case "number":
      return 8 | 16;
    default:
      return 0;
  }
}

function takesScalar(value: unknown, kinds: number): boolean {
  if (typeof value === "number")
    return !!(kinds & 16) || (!!(kinds & 8) && Number.isInteger(value));
  if (typeof value === "string") return !!(kinds & 4);
  if (typeof value === "boolean") return !!(kinds & 2);
  return value === null && !!(kinds & 1);
}

function scalarOptions(type: TypePlan): number {
  if (type.kind !== "union") return scalarKinds(type);
  let kinds = 0;
  for (const member of type.members) kinds |= scalarKinds(member);
  return kinds;
}

function confirms<V>(parts: (value: V) => TypeParts<V>, value: V, type: TypePlan): boolean {
  if (type.kind !== "list" && type.kind !== "set" && type.kind !== "dict" && type.kind !== "object")
    return takesScalar(value, scalarOptions(type));
  const pending: [V, TypePlan][] = [[value, type]];
  while (pending.length) {
    const [item, expected] = pending.pop()!;
    if (takesScalar(item, scalarOptions(expected))) continue;
    const read = parts(item);
    if (isTypeLeaf(read) || read.kind !== expected.kind) return false;
    if (read.kind === "object" && expected.kind === "object") {
      const fields = read.properties();
      for (const property of expected.properties) {
        const held = fields.get(property.name);
        if (held !== undefined) pending.push([held, property.type]);
      }
    } else if (read.kind !== "object" && "element" in expected && expected.element) {
      const kinds = scalarOptions(expected.element);
      if (read.kind === "dict") {
        for (const [, part] of read.entries)
          if (!takesScalar(part, kinds)) pending.push([part, expected.element]);
      } else if (Array.isArray(read.items)) {
        const items: readonly V[] = read.items;
        if (expected.element.kind === "integer") {
          for (let i = 0; i < items.length; i++) if (!Number.isInteger(items[i])) return false;
        } else {
          for (let i = 0; i < items.length; i++) {
            const part = items[i]!;
            if (!takesScalar(part, kinds)) pending.push([part, expected.element]);
          }
        }
      } else {
        for (const part of read.items)
          if (!takesScalar(part, kinds)) pending.push([part, expected.element]);
      }
    }
  }
  return true;
}

/**
 * `assertPartChecks`' message for the first part that does not fit, or `null` (`PartCheckPlan`, #1224): each part's path
 * followed through `value`, a property where an object has it and every element of a list or set or value of a dict, in
 * order; a value without the part passes.
 */
function partMismatch<V>(
  parts: (value: V) => TypeParts<V>,
  value: V,
  checks: readonly PartCheckPlan[],
): string | null {
  // (each object's properties by name, read once for every part that steps into it: no search per part)
  const named = new Map<V, ReadonlyMap<string, V>>();
  for (const check of checks) {
    let reached: V[] = [value];
    for (const step of check.path) {
      const next: V[] = [];
      for (const at of reached) {
        const read = parts(at);
        if (isTypeLeaf(read)) continue;
        if ("property" in step) {
          if (read.kind !== "object") continue;
          let properties = named.get(at);
          if (properties === undefined) {
            properties = read.properties();
            named.set(at, properties);
          }
          const found = properties.get(step.property);
          if (found !== undefined) next.push(found);
        } else if (read.kind === "dict") for (const [, part] of read.entries) next.push(part);
        else if (read.kind !== "object") for (const item of read.items) next.push(item);
      }
      reached = next;
    }
    for (const part of reached) {
      const mismatch = valueTypeMismatch(parts, part, check, "part");
      if (mismatch !== null) return mismatch;
    }
  }
  return null;
}

function checkParts<V>(
  parts: (value: V) => TypeParts<V>,
  value: V,
  checks: readonly PartCheckPlan[],
  span: Span,
): void {
  const mismatch = partMismatch(parts, value, checks);
  if (mismatch !== null) throw new RuntimeFault("TSR058", mismatch, copySpan(span));
}

/**
 * Checks a selected fallback or default (ADR 0021 rule 7.1, `BinaryExpressionPlan.fallbackCheck`): `null` always passes;
 * any other value is checked as `assertValueType` checks it.
 */
export function assertFallbackType(
  value: SerializableRuntimeValue,
  check: TypeCheckPlan,
  span: Span,
): void {
  CANONICAL.assertFallbackType(value, check, span);
}

/**
 * A value as a message shows it: text, a number, true or false, or a duration or an angle with its bounded value, such
 * as `text (string) "3"`, and any other value by its kind.
 */
export function describeShownValue(value: SerializableRuntimeValue): string {
  if (typeof value === "string") return `text (string) ${quotedText(messageText(value))}`;
  if (typeof value === "number") return String(withoutNegativeZero(value));
  if (typeof value === "boolean") return `${value} (boolean)`;
  if (isAnyDuration(value)) return formatDuration(value);
  if (isAngle(value)) return formatAngle(value);
  return describeValue(value);
}

/** `describeValue` of a value as `TypeParts` read it. */
function describeParts<V>(read: TypeParts<V>): string {
  return isTypeLeaf(read) ? describeValue(read) : VALUE_KINDS[read.kind].description;
}

/** `describeShownValue` of a value as `TypeParts` read it. */
function describeShownParts<V>(read: TypeParts<V>): string {
  return isTypeLeaf(read) ? describeShownValue(read) : VALUE_KINDS[read.kind].description;
}

/** A value that does not fit, or a part of one, as a message names it: a number with its type too, `a number 1.5`. */
function describeMisfit<V>(parts: (value: V) => TypeParts<V>, value: V): string {
  const shown = describeShownParts(parts(value));
  return typeof value === "number" ? `${describeValue(value)} ${shown}` : shown;
}

/** Whether `read` is a leaf: neither a list, set, dict nor object (which no leaf record's kind names). */
function isTypeLeaf<V>(read: TypeParts<V>): read is TypeLeaf {
  if (typeof read !== "object" || read === null) return true;
  return !(
    read.kind === "list" ||
    read.kind === "set" ||
    read.kind === "dict" ||
    read.kind === "object"
  );
}

/**
 * That a conversion cannot convert `value`, and for text why (V30 §13, §35): the compile error for text the compiler can
 * see, and the start of the runtime error, which goes on with what to do.
 */
export function cannotConvert(
  name: string,
  conversion: ValueConversion,
  value: SerializableRuntimeValue,
): string {
  const problem = typeof value === "string" ? (conversion.textProblem(value) ?? "") : "";
  return `${name}(...) cannot convert ${describeShownValue(value)} to ${describeConversionResult(conversion.result)}${problem}.`;
}

/** A value where a message lists the texts it accepts: text as it is quoted, and any other value as `describeShownValue`. */
export function shownChoice(value: SerializableRuntimeValue): string {
  return typeof value === "string" ? quotedText(messageText(value)) : describeShownValue(value);
}

/**
 * How to make a checked expression's value fit: round a fraction, convert text, or check for null. The value of `start`
 * takes no call and no check before it (TSV055), so it rounds and converts in the story and replaces null in place. The
 * story cannot assign a constant, and the plan does not say which global is one: each global's hint names that change.
 * For an integer, text gets `toInteger`, which cuts a fraction; an ask's `wholeNumberFix` offers rounding instead.
 */
function typeFix<V>({ value, type }: TypeMismatch<V>, start: StartValueOwner | null): string {
  const kinds = new Set(
    type.kind === "union" ? type.members.map((member) => member.kind) : [type.kind],
  );
  const called =
    start === null
      ? "."
      : " in the story: a start value cannot call a function." +
        (start.kind === "speaker"
          ? ""
          : ` If '${start.name}' is a 'global const', change that to 'global' first.`);
  if (value === null)
    return start === null
      ? " Check that the value is not null first."
      : " Give a value to use instead of null with 'otherwise'.";
  if (typeof value === "number" && kinds.has("integer") && !kinds.has("number"))
    return start === null ? ROUND_COUNT_FIX : ` ${ROUND_NUMBER_FIX}${called}`;
  if (typeof value === "string") {
    if ((kinds.has("integer") || kinds.has("number")) && numberFromText(value) !== undefined)
      return ` Convert the text with the ${kinds.has("number") ? "toNumber" : "toInteger"} function${called}`;
    if (kinds.has("boolean") && booleanFromText(value) !== undefined)
      return ` Convert the text with the toBoolean function${called}`;
  }
  if ((typeof value === "number" || typeof value === "boolean") && kinds.has("string"))
    return " To use the value as text, put the value into a text with interpolation.";
  return "";
}

/** What a message says a value must be where a whole number is needed: with its range for one that is too large. */
export function wholeNumberRule(value: SerializableRuntimeValue): string {
  return typeof value === "number" && Number.isInteger(value)
    ? `a whole number from ${Number.MIN_SAFE_INTEGER} through ${Number.MAX_SAFE_INTEGER}`
    : "a whole number";
}

/**
 * How to make a number, or text that holds one, whole for an ask, without the sentence's end; `null` where neither
 * works. The creator chooses how to round, also for text; a place with a type, such as a variable, has `typeFix`.
 */
export function wholeNumberFix(value: SerializableRuntimeValue): string | null {
  const held = typeof value === "string" ? numberFromText(value) : value;
  if (typeof held !== "number") return null;
  if (Number.isInteger(held))
    return typeof value === "string" && Number.isSafeInteger(held)
      ? "Convert the text with the toInteger function"
      : null;
  return typeof value === "string"
    ? "Convert the text with the toNumber function and round it with the floor, round or ceil function"
    : ROUND_NUMBER_FIX;
}

/** Whether a value fits a type: the answer of `value is T`, by the same matcher as the runtime type checks. */
export function matchesValueType(value: SerializableRuntimeValue, type: TypePlan): boolean {
  return CANONICAL.matchesValueType(value, type);
}

/**
 * The developer warning for a stored value that does not fit the type a `load` reads it as, which the load ignores
 * (V30 §25), or `null` when the value fits.
 */
export function storedValueMismatch(
  key: string,
  value: SerializableRuntimeValue,
  type: TypePlan,
): string | null {
  const mismatch = findMisfittingPart(canonicalParts, value, type);
  if (mismatch === null) return null;
  const saved =
    mismatch.path === ""
      ? `is ${describeMisfit(canonicalParts, value)}`
      : `has ${describeMisfit(canonicalParts, mismatch.value)} at ${mismatch.path}`;
  return `Storage key ${JSON.stringify(key)} is loaded as ${describeType(type)} here, but the saved value ${saved}. This load uses its default, and the saved value is kept.`;
}

/** A path from the value read as the warnings show it: `items[0].amount`, `["a"].n`. */
function fieldPathText(path: FieldPath | null): string {
  const steps: FieldStep[] = [];
  for (let link = path; link !== null; link = link.up) steps.push(link.step);
  let text = "";
  for (const step of steps.reverse())
    text +=
      typeof step === "string"
        ? `${text === "" ? "" : "."}${step}`
        : typeof step === "number"
          ? `[${step}]`
          : `[${JSON.stringify(messageText(step.key))}]`;
  return text;
}

/**
 * The developer warning `TSW016` for a part of a stored value that a load takes from its default, a field missing or
 * of another type, or an element of another kind; or for a field of another type its default's record omits, which the
 * load keeps (V30 §25, `StorageLoadExpressionPlan.repair`).
 */
export function storedFieldMismatch(key: string, field: MissingField): string {
  const name = fieldPathText(field.path);
  const saved = savedInstead(key, field, name);
  if (field.omitted === true)
    return `${saved}. Its default has no '${name}', so this load keeps the saved one.`;
  return `${saved}. This load takes '${name}' from its default, and the saved value is kept.`;
}

/** The developer warning `TSW016` for a load whose default has nothing for a part that needs it (#5087). */
export function storedAbandonedReading(key: string, field: MissingField): string {
  return `${savedInstead(key, field, fieldPathText(field.path))}, and the default has nothing to take it from. This load uses its default, and the saved value is kept.`;
}

/**
 * The developer warning `TSW016` for a load whose repaired value a check it goes to next would refuse, as `mismatch`
 * says (`storeMismatch`).
 */
export function storedRepairRefused(key: string, mismatch: string): string {
  return `Storage key ${JSON.stringify(key)} holds a saved value that cannot be repaired here. ${mismatch} This load uses its default, and the saved value is kept.`;
}

/**
 * What the value saved under `key` holds at `field`, named `name`, instead of its type: nothing, or the value or the
 * part that does not fit. A field whose type nothing settles can only be missing, and no type is named for it (#8391).
 */
function savedInstead(key: string, field: MissingField, name: string): string {
  const storageKey = `Storage key ${JSON.stringify(key)}`;
  if (takesEveryValue(field.type)) return `${storageKey} has no '${name}' in the saved value`;
  const loaded = `${storageKey} is loaded with '${name}' as ${describeType(field.type)} here, but the saved value has`;
  if (field.found === undefined) return `${loaded} no '${name}'`;
  const mismatch = findMisfittingPart(canonicalParts, field.found, field.type);
  return mismatch === null || mismatch.path === ""
    ? `${loaded} ${describeMisfit(canonicalParts, field.found)} there`
    : `${loaded} ${describeMisfit(canonicalParts, mismatch.value)} at '${name}${mismatch.path}'`;
}

/**
 * The developer warning `TSW020` for JSON that `fromJson` cannot read as `type`, not even by field, because of `misfit`
 * in it; the call gives its default.
 */
export function jsonKindMismatch(type: TypePlan, misfit: JsonMisfit): string {
  return `'fromJson(...)' reads this JSON as ${describeType(type)}, but ${jsonInstead(misfit, null)}, so the call gives its default.`;
}

/** What the JSON holds instead of the part at `read` (`null`: the whole JSON): `misfit`, that part or one inside it. */
function jsonInstead({ path, found }: JsonMisfit, read: FieldPath | null): string {
  if (found === undefined) return `the JSON has no '${fieldPathText(path)}'`;
  const shown = describeMisfit(canonicalParts, found);
  return path === read ? `it is ${shown}` : `it has ${shown} at '${fieldPathText(path)}'`;
}

/**
 * The developer warning `TSW020` for a part of JSON that `fromJson` takes from its default: a field missing or of
 * another type, or an element of another kind; or for a field of another type its default's record omits, which the
 * call leaves out. `misfit` is what does not fit in the part.
 */
export function jsonFieldMismatch(field: MissingField, misfit: JsonMisfit): string {
  const name = fieldPathText(field.path);
  const found = jsonInstead(misfit, field.path);
  if (field.omitted === true)
    return `'fromJson(...)' reads '${name}' of this JSON as ${describeType(field.type)}, but ${found}. Its default has no '${name}', so the call leaves it out.`;
  return `'fromJson(...)' reads '${name}' of this JSON as ${describeType(field.type)}, but ${found}, so the call takes '${name}' from its default.`;
}

/** The developer warning `TSW020` for JSON whose default has nothing for a part that needs it (#5087). */
export function jsonAbandonedReading(field: MissingField, misfit: JsonMisfit): string {
  const name = fieldPathText(field.path);
  if (takesEveryValue(field.type))
    return `'fromJson(...)' finds no '${name}' in this JSON, and the default has nothing to take it from, so the call gives its default.`;
  return `'fromJson(...)' reads '${name}' of this JSON as ${describeType(field.type)}, but ${jsonInstead(misfit, field.path)} and the default has nothing to take it from, so the call gives its default.`;
}

interface TypeMismatch<V> {
  readonly value: V;
  readonly type: TypePlan;
  /** The path from the checked value to the part that does not fit, such as `[2].locked`; empty for the value. */
  readonly path: string;
}

interface MatchFrame<V> {
  readonly value: V;
  readonly type: TypePlan;
  /** The step from the enclosing value, such as `[2]` or `.locked`; empty for a union member. */
  readonly step: string;
  /** The next element, property, or union member to check. */
  next: number;
  /** For a list or set type, the value's items not checked yet. */
  items: Iterator<V> | null;
  /** For a dict type, the value's entries not checked yet. */
  entries: Iterator<readonly [string, V]> | null;
  /** For an object type, the value's properties by name. */
  properties: ReadonlyMap<string, V> | null;
}

/**
 * The part of `value` that does not fit `type`, or `null` when it fits (ADR 0021 rule 4.2): `integer` is a whole
 * number, `number` includes integers, a collection type checks every element or dict value, so an empty collection
 * fits, and an object type checks each listed property that the value has. A part that fits no member of a union is
 * reported at the union. The test has no side effects, and deep values are checked without native recursion.
 */
function findTypeMismatch<V>(
  parts: (value: V) => TypeParts<V>,
  value: V,
  type: TypePlan,
): TypeMismatch<V> | null {
  const frames: MatchFrame<V>[] = [matchFrame(value, type, "")];
  // A part that does not fit inside a union is not a mismatch yet: another member may fit.
  let unions = type.kind === "union" ? 1 : 0;
  let fits = true;
  let mismatch: TypeMismatch<V> | null = null;
  while (frames.length > 0) {
    const frame = frames[frames.length - 1]!;
    const result: MatchFrame<V> | boolean = matchStep(parts, frame, fits);
    if (typeof result !== "boolean") {
      frames.push(result);
      if (result.type.kind === "union") unions += 1;
      continue;
    }
    fits = result;
    if (frame.type.kind === "union") unions -= 1;
    if (!fits && unions === 0 && mismatch === null)
      mismatch = {
        value: frame.value,
        type: frame.type,
        path: frames.map((outer) => outer.step).join(""),
      };
    frames.pop();
  }
  return fits ? null : mismatch;
}

/**
 * `findTypeMismatch` for a message: where it reports a list, set, dict or object at a union, the part inside it that the
 * union's one member of its kind does not take. With several such members no one part is wrong, and the value stays.
 */
function findMisfittingPart<V>(
  parts: (value: V) => TypeParts<V>,
  value: V,
  type: TypePlan,
): TypeMismatch<V> | null {
  let found = findTypeMismatch(parts, value, type);
  while (found !== null && found.type.kind === "union") {
    const read = parts(found.value);
    if (isTypeLeaf(read)) break;
    const sameKind = unionMembers(found.type).filter((member) => member.kind === read.kind);
    if (sameKind.length !== 1) break;
    const inside = findTypeMismatch(parts, found.value, sameKind[0]!);
    if (inside === null) break;
    found = { ...inside, path: found.path + inside.path };
  }
  return found;
}

function matchFrame<V>(value: V, type: TypePlan, step: string): MatchFrame<V> {
  return { value, type, step, next: 0, items: null, entries: null, properties: null };
}

/** The next part of `frame` to check, or its result; `fits` is the result of the part checked last. */
function matchStep<V>(
  parts: (value: V) => TypeParts<V>,
  frame: MatchFrame<V>,
  fits: boolean,
): MatchFrame<V> | boolean {
  const { value, type } = frame;
  switch (type.kind) {
    case "union":
      if (frame.next > 0 && fits) return true;
      if (frame.next === type.members.length) return false;
      return matchFrame(value, type.members[frame.next++]!, "");
    case "list":
    case "set": {
      if (frame.next > 0 && !fits) return false;
      if (frame.items === null) {
        const read = parts(value);
        if (isTypeLeaf(read) || read.kind !== type.kind || !("items" in read)) return false;
        frame.items = read.items[Symbol.iterator]();
      }
      if (type.element === null) return true;
      const item = frame.items.next();
      if (item.done === true) return true;
      const index = frame.next++;
      return matchFrame(item.value, type.element, `[${index}]`);
    }
    case "dict": {
      if (frame.next > 0 && !fits) return false;
      if (frame.entries === null) {
        const read = parts(value);
        if (isTypeLeaf(read) || read.kind !== "dict") return false;
        frame.entries = read.entries[Symbol.iterator]();
      }
      if (type.element === null) return true;
      const entry = frame.entries.next();
      if (entry.done === true) return true;
      frame.next += 1;
      const [key, part] = entry.value;
      return matchFrame(part, type.element, `[${JSON.stringify(messageText(key))}]`);
    }
    case "object": {
      if (frame.next > 0 && !fits) return false;
      if (frame.properties === null) {
        const read = parts(value);
        if (isTypeLeaf(read) || read.kind !== "object") return false;
        if (type.properties.length === 0) return true;
        frame.properties = read.properties();
      }
      while (frame.next < type.properties.length) {
        const property = type.properties[frame.next++]!;
        const nested = frame.properties.get(property.name);
        if (nested !== undefined) return matchFrame(nested, property.type, `.${property.name}`);
      }
      return true;
    }
    case "never":
      // No value fits, so a list of it is only ever empty, as for an element both list types share.
      return false;
    default: {
      const read = parts(value);
      return isTypeLeaf(read) && VALUE_KINDS[type.kind].is(read);
    }
  }
}

/**
 * Whether `type` takes every value: the type of a property that nothing settles, a `null` in an object default (F18),
 * which JSON may leave out without a warning (ADR 0021 rule 2.6).
 */
export function takesEveryValue(type: TypePlan): boolean {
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

/**
 * A plain-language description of the values of `type`, in the compiler's wording. It says each member once: the check
 * of a load's default adds `null` to a type that may hold it already.
 */
export function describeType(type: TypePlan): string {
  const described = unionMembers(type).map((member) => {
    if (member.kind === "list" || member.kind === "set" || member.kind === "dict")
      return member.element === null
        ? `a ${member.kind}`
        : `a ${member.kind} (${typeName(member)})`;
    return member.kind === "never" ? "no value" : VALUE_KINDS[member.kind].description;
  });
  return [...new Set(described)].join(" or ");
}

/** The members of `type` in order, or `type` itself where it is no union; nested unions only add members. */
function unionMembers(type: TypePlan): Exclude<TypePlan, { kind: "union" }>[] {
  const members: Exclude<TypePlan, { kind: "union" }>[] = [];
  const pending: TypePlan[] = [type];
  while (pending.length > 0) {
    const current = pending.pop()!;
    if (current.kind !== "union") members.push(current);
    else
      for (let index = current.members.length - 1; index >= 0; index -= 1)
        pending.push(current.members[index]!);
  }
  return members;
}

/** The type as an annotation writes it, such as `integer[]` or `string?`, built without native recursion. */
function typeName(type: TypePlan): string {
  const frames: { readonly type: TypePlan; readonly names: string[] }[] = [{ type, names: [] }];
  let name = "";
  while (frames.length > 0) {
    const frame = frames[frames.length - 1]!;
    const parts = typeParts(frame.type);
    if (frame.names.length < parts.length) {
      frames.push({ type: parts[frame.names.length]!, names: [] });
      continue;
    }
    name = joinTypeName(frame.type, frame.names);
    frames.pop();
    frames[frames.length - 1]?.names.push(name);
  }
  return name;
}

function typeParts(type: TypePlan): readonly TypePlan[] {
  if (type.kind === "union") return type.members;
  if (
    (type.kind === "list" || type.kind === "set" || type.kind === "dict") &&
    type.element !== null
  )
    return [type.element];
  return [];
}

function joinTypeName(type: TypePlan, names: readonly string[]): string {
  switch (type.kind) {
    case "list":
    case "set":
    case "dict": {
      const element = names[0];
      if (element === undefined) return type.kind;
      const written = element.includes(" | ") ? `(${element})` : element;
      return type.kind === "list" ? `${written}[]` : `${written} ${type.kind}`;
    }
    case "union": {
      const nonNull = names.filter((_, index) => type.members[index]!.kind !== "null");
      return nonNull.length === 1 && names.length === 2 ? `${nonNull[0]}?` : names.join(" | ");
    }
    default:
      return type.kind;
  }
}

function capitalize(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}
