import type { SyntaxEvidence } from "../graph.js";
import {
  CONVERSIONS,
  FILE_TEXT_FUNCTIONS,
  isConversion,
  type ConversionResult,
} from "../../conversions.js";
import { dictMethod, dictProperty } from "../../dict-operations.js";
import { HANDLE_KINDS, handleMethod } from "../../handle-members.js";
import { LOCK_CALLS } from "../../capture-call.js";
import { listMethod, listProperty } from "../../list-methods.js";
import {
  isNumericFunction,
  NUMERIC_CONTRACTS,
  type NumericArgument,
  type NumericFunction,
} from "../../numeric-functions.js";
import { isRandomFunction, RANDOM_CONTRACTS, type RandomFunction } from "../../random-functions.js";
import {
  CALENDAR_DURATION_PARTS,
  CLOCK_CONTRACTS,
  hasTemporalField,
  isCalendarDurationPart,
  isClockFunction,
  isTemporalKind,
  isTemporalMethod,
  TEMPORAL_FIELDS,
  TEMPORAL_METHODS,
} from "../../temporal-builtins.js";
import { isTextMethod, TEXT_METHODS, type TextResult } from "../../text-operations.js";
import { TAG_QUERY_MATCHES } from "../../tag-query.js";
import { PERSON_FIELDS, SPEAKER_NAME_LISTS } from "../../speaker-terms.js";
import type { ValueKind } from "../../values/value-kinds.js";

/*
 * What each built-in operation does to the values the core follows, by the category the core is to read instead
 * of a name (accepted record, `solver-and-work.md#section-category-extensibility`). A `METHODS` row gives a result
 * alone: argument checks and the run stand elsewhere (README, "a built-in list method"). What a method does to its
 * receiver's elements, the selections and the conversions come from the language's own tables, as the runtime's do.
 */

/** What a method of a collection does and gives. */
export interface MethodCategory {
  /**
   * What it does to the elements of its receiver in place, as its contracts say (`ListMethod.changes`,
   * `DictMethod.changes`): `clears` leaves none (F6), `removes` may take any of them, so every remaining one is possible
   * and none may remain (F7).
   */
  readonly receiver?: "clears" | "removes";
  readonly gives:
    /** F25: its declared result, on a collection or a date or time value (on text, `declaredResult`). */
    | { readonly kind: "declared"; readonly kinds: readonly ValueKind[] }
    /** F7: an element it removed (from a dict, its value), or `null` from a list or set where `null` says so. */
    | { readonly kind: "removed"; readonly fromList: "element" | "null" }
    /** F10: a new list or set of the receiver's elements, which may hold none where it takes a count. */
    | { readonly kind: "copy"; readonly into: "list" | "set"; readonly mayHoldNone: boolean };
}

const declared = (...kinds: readonly ValueKind[]): MethodCategory => ({
  gives: { kind: "declared", kinds },
});

/** The methods of the built-in values the core models that remove none of their receiver's elements, by name. */
const METHODS: Readonly<Record<string, MethodCategory>> = {
  // a date or time value's method: its contract's one result (V30 §35); first, so that a row below of the same name
  // stays as it is
  ...Object.fromEntries(
    Object.entries(TEMPORAL_METHODS).map(([name, method]) => [name, declared(method.result)]),
  ),
  contains: declared("boolean"),
  count: declared("integer"),
  indexOf: declared("integer", "null"),
  lastIndexOf: declared("integer", "null"),
  join: declared("string"),
  uppercase: declared("string"),
  lowercase: declared("string"),
  trim: declared("string"),
  sort: declared("null"),
  shuffle: declared("null"),
  reverse: declared("null"),
  toSet: { gives: { kind: "copy", into: "set", mayHoldNone: false } },
  toList: { gives: { kind: "copy", into: "list", mayHoldNone: false } },
  take: { gives: { kind: "copy", into: "list", mayHoldNone: true } },
  takeLast: { gives: { kind: "copy", into: "list", mayHoldNone: true } },
};

/** F6: a method that clears its receiver gives `null`. */
const CLEARS: MethodCategory = { receiver: "clears", gives: { kind: "declared", kinds: ["null"] } };

/** F7: a method that removes gives what it removed, or `null` from a list or set where its list contract says so. */
const REMOVES: Readonly<Record<"element" | "null", MethodCategory>> = {
  element: { receiver: "removes", gives: { kind: "removed", fromList: "element" } },
  null: { receiver: "removes", gives: { kind: "removed", fromList: "null" } },
};

/**
 * A method's category, or `undefined` for one the core does not model (its result is the runtime's): a method that
 * removes or clears its receiver's elements has its category from its contracts; one that adds them is a store into
 * them.
 */
export function methodCategory(name: string): MethodCategory | undefined {
  const list = listMethod(name);
  const changes = list?.changes ?? dictMethod(name)?.changes;
  if (changes === "clears") return CLEARS;
  if (changes === "removes") return REMOVES[list?.result === "null" ? "null" : "element"];
  return Object.hasOwn(METHODS, name) ? METHODS[name] : undefined;
}

/** The results of text's methods as declared kinds, for the results a method with a declared result has. */
const TEXT_RESULTS: Readonly<Partial<Record<TextResult, readonly ValueKind[]>>> = {
  boolean: ["boolean"],
  integer: ["integer"],
  "integer?": ["integer", "null"],
  string: ["string"],
  "string?": ["string", "null"],
};

/**
 * Text's methods that give a new list of text (V30 §8), by their result: the list's kinds, its element's, and whether
 * it may hold none. `split`'s and `findAll`'s `string[]`; any other list result is the runtime's.
 */
const TEXT_LISTS: Readonly<
  Partial<
    Record<
      TextResult,
      {
        readonly kinds: readonly ValueKind[];
        readonly element: readonly ValueKind[];
        readonly mayHoldNone: boolean;
      }
    >
  >
> = { "string[]": { kinds: ["list"], element: ["string"], mayHoldNone: true } };

/**
 * F25: what a method with a declared result (`kinds`, a collection's) gives on a receiver of `receiver`'s kind: on text,
 * its text contract's result where text has the method (`reverse` gives text, a list's gives `null`); on an unknown
 * receiver, either one.
 */
export function declaredResult(
  name: string,
  kinds: readonly ValueKind[],
  receiver: string,
): readonly ValueKind[] {
  const text = isTextMethod(name) ? TEXT_RESULTS[TEXT_METHODS[name].result] : undefined;
  if (text === undefined || (receiver !== "string" && receiver !== "unknown")) return kinds;
  return receiver === "string" ? text : [...new Set([...kinds, ...text])];
}

/**
 * A list's, a set's or a dict's method's results as declared kinds, for the results that are one value of a kind the
 * core models; an element, a copy or the receiver's own kind (`same`) are not.
 */
const COLLECTION_RESULTS: Readonly<Partial<Record<string, readonly ValueKind[]>>> = {
  null: ["null"],
  boolean: ["boolean"],
  integer: ["integer"],
  "integer?": ["integer", "null"],
  string: ["string"],
};

/**
 * The methods whose call gives one value of a kind whenever it returns, whatever the receiver was (#3963, #3968): a
 * closed list, each held to its contracts by `tablesResult`.
 */
export const FIXED_RESULTS: Readonly<Record<string, ValueKind>> = {
  toISO: "string",
  formatDate: "string",
  formatTime: "string",
  formatDateTime: "string",
  toAbsoluteDateTime: "absoluteDateTime",
  toDateTime: "datetime",
  toSeconds: "integer",
  toMilliseconds: "integer",
  contains: "boolean",
  startsWith: "boolean",
  endsWith: "boolean",
  matches: "boolean",
  count: "integer",
  join: "string",
  uppercase: "string",
  lowercase: "string",
  trim: "string",
  trimStart: "string",
  trimEnd: "string",
  uppercaseFirst: "string",
  substring: "string",
  replace: "string",
  repeat: "string",
  padStart: "string",
  padEnd: "string",
};

/**
 * The one kind every value that has the method `name` declares for it (text's, a list's or a set's, a dict's, a date
 * or time value's contract); `undefined` where one declares another kind, or more than one, or something the core does
 * not model, where a handle has the method, or where it changes its receiver's elements or their order (#3706, #3923).
 */
export function tablesResult(name: string): ValueKind | undefined {
  if (HANDLE_KINDS.some((kind) => handleMethod(kind, name) !== undefined)) return undefined;
  const list = listMethod(name);
  const dict = dictMethod(name);
  if (list?.changes !== undefined || dict?.changes !== undefined) return undefined;
  const declared = [
    isTextMethod(name) ? (TEXT_RESULTS[TEXT_METHODS[name].result] ?? []) : null,
    list === undefined ? null : (COLLECTION_RESULTS[list.result] ?? []),
    dict === undefined ? null : (COLLECTION_RESULTS[dict.result] ?? []),
    isTemporalMethod(name) ? [TEMPORAL_METHODS[name].result] : null,
  ].filter((kinds) => kinds !== null);
  const kinds = new Set(declared.flat());
  return declared.length > 0 && declared.every((each) => each.length === 1) && kinds.size === 1
    ? [...kinds][0]
    : undefined;
}

/**
 * The kind a call of the method `name` gives whenever it returns, a listed one whose contracts still give it: one value
 * of it, made anew, whatever the receiver was; the receiver and the arguments still owe their own checks. `undefined`
 * for any other method, whose result is its receiver's items'.
 */
export function fixedDeclaredResult(name: string): ValueKind | undefined {
  const listed = Object.hasOwn(FIXED_RESULTS, name) ? FIXED_RESULTS[name] : undefined;
  return listed !== undefined && tablesResult(name) === listed ? listed : undefined;
}

/**
 * V30 §6, F10, F27: the element a value holds by its kind alone, which a loop visits and a copy of its elements
 * (`toList`) holds: a range's whole numbers, as many as its bounds give and so maybe none, as the range-to-list
 * transfer does not use the bounds (P7 proves only a direct loop's entry). A list's or a set's elements are its own,
 * read below it.
 */
const KIND_ELEMENTS: Readonly<Record<string, ValueKind>> = { range: "integer" };

export function kindElement(kind: string): ValueKind | undefined {
  return Object.hasOwn(KIND_ELEMENTS, kind) ? KIND_ELEMENTS[kind] : undefined;
}

/** C6, F11: whether a property of a list or set selects one of its elements (on an object, its own property). */
export function selectsElement(property: string): boolean {
  return listProperty(property)?.gives === "element";
}

/** F14: whether a property gives the length of a text or a collection (on an object, its own property). */
export function measuresLength(property: string): boolean {
  return listProperty(property)?.gives === "length";
}

/**
 * a dict's property that gives a new list each read, by what the list holds: the dict's values
 * (`values`) or its keys, text (`keys`); on an object, a property of that name is its own (F11).
 */
export function dictList(property: string): "values" | "keys" | undefined {
  const gives = dictProperty(property)?.gives;
  return gives === "values" || gives === "keys" ? gives : undefined;
}

/**
 * A built-in property with a declared result per receiver kind: a temporal value's field or a calendar duration's part
 * (V30 §35), read from the language's tables; `undefined` where a receiver of the kind has no such property.
 */
export function declaredProperty(kind: string, name: string): ValueKind | undefined {
  if (kind === "calendarDuration")
    return isCalendarDurationPart(name) ? CALENDAR_DURATION_PARTS[name].result : undefined;
  return isTemporalKind(kind) && hasTemporalField(kind, name)
    ? TEMPORAL_FIELDS[name].result
    : undefined;
}

/** A clock read's declared kind (V30 §35), as an ask's declared answer, with no external data in it. */
export function clockResult(name: string): ValueKind | undefined {
  return isClockFunction(name) ? CLOCK_CONTRACTS[name].result : undefined;
}

/**
 * The one kind a built-in numeric call or random draw that succeeds has from its contract (V30 §4, §13, §16, §40), by
 * its shape alone: a numeric contract's constant kind, `round`'s by `decimals:`, `pow`'s `number`, a draw's;
 * `undefined` where the result depends on the arguments' kinds (`abs`, `mod`, `clamp`: #3264), and for a weighted
 * choice, whose result `weightedOrLineItems` gives.
 */
export function contractKind(
  name: string,
  positional: number,
  named: readonly string[],
): ValueKind | undefined {
  const takes = (parameters: readonly string[], names: readonly string[] = []): boolean =>
    positional === parameters.length &&
    new Set(named).size === named.length &&
    named.every((key) => names.includes(key));
  if (isNumericFunction(name)) {
    const numeric: NumericFunction = NUMERIC_CONTRACTS[name];
    if (!takes(numeric.parameters, numeric.named)) return undefined;
    // V30 §13: `pow` always gives a `number` (owner, 2026-10-22), where the shared contract, today's checker's, gives
    // an `integer` base with a known whole exponent of at least 0 an `integer` (#2724)
    if (name === "pow") return "number";
    const rule = numeric.result;
    if (typeof rule !== "function") return rule;
    if (name !== "round") return undefined;
    const input: NumericArgument = { type: "number", known: undefined };
    const kind = rule(
      numeric.parameters.map(() => input),
      Object.fromEntries(named.map((key) => [key, input])),
    );
    return kind === "unknown" ? undefined : kind;
  }
  if (!isRandomFunction(name)) return undefined;
  const random: RandomFunction = RANDOM_CONTRACTS[name];
  if (random.takes === "choices") return undefined;
  return takes(random.parameters, random.takes === "numbers" ? random.named : [])
    ? random.result
    : undefined;
}

/**
 * F25: a text value's method with a declared result, of one or two kinds (V30 §8), that the categories above do not
 * give, read from the language's table, a list of text's (`TEXT_LISTS`) included; `undefined` on another kind, and
 * where its result is another list (`capture`), the runtime's.
 */
export function declaredMethod(kind: string, name: string): readonly ValueKind[] | undefined {
  if (kind !== "string") return undefined;
  if (!isTextMethod(name)) return undefined;
  const result = TEXT_METHODS[name].result;
  return TEXT_RESULTS[result] ?? TEXT_LISTS[result]?.kinds;
}

/**
 * The element of a text value's method that gives a list of text (`declaredMethod`): its kinds, and whether the list
 * may hold none; `undefined` on another kind or method.
 */
export function declaredElement(
  kind: string,
  name: string,
): { readonly kinds: readonly ValueKind[]; readonly mayHoldNone: boolean } | undefined {
  if (kind !== "string" || !isTextMethod(name)) return undefined;
  const list = TEXT_LISTS[TEXT_METHODS[name].result];
  return list === undefined ? undefined : { kinds: list.element, mayHoldNone: list.mayHoldNone };
}

/**
 * The first step of a path from `from` on that a built-in value answers by itself, wherever the path ends: a dict's
 * `values` or `keys`, or a declared property; -1 for none.
 */
export function memberStep(
  path: { readonly length: number; at(index: number): string | undefined },
  from: number,
): number {
  for (let index = from; index < path.length; index += 1)
    if (memberName(path.at(index)!)) return index;
  return -1;
}

/** Whether a built-in value answers a step by itself (`memberStep`'s one step). */
export function memberName(step: string): boolean {
  return (
    dictList(step) !== undefined ||
    Object.hasOwn(TEMPORAL_FIELDS, step) ||
    isCalendarDurationPart(step)
  );
}

/**
 * F25, F19a: what the other interactions give: a button's or a popup's duration, a
 * permanent button's or a camera's handle.
 */
const SHOWN: Readonly<Record<string, ValueKind>> = {
  showButton: "duration",
  showPopup: "duration",
  showPermanentButton: "permanentButton",
  showCamera: "camera",
};

export function shownResult(name: string): ValueKind | undefined {
  return Object.hasOwn(SHOWN, name) ? SHOWN[name] : undefined;
}

/** The members of the built-in values that give a declared result whatever their receiver: F14's `length`. */
const MEMBERS: Readonly<Record<string, readonly ValueKind[]>> = { length: ["integer"] };

export function memberResult(name: string): readonly ValueKind[] | undefined {
  return Object.hasOwn(MEMBERS, name) ? MEMBERS[name] : undefined;
}

/**
 * What an interaction gives: F25's declared answer, or one of its options' values (`askChoice`): authored options give
 * their authored kinds, and only an option from external data (a host read, a load, `fromJson`) brings it in, at that
 * option (C9). Any other interaction's answer is the runtime's.
 */
export type InteractionCategory =
  | { readonly kind: "asks"; readonly result: ValueKind }
  | { readonly kind: "options" }
  /** `askBooleans` (V30 §20): one boolean per text, in a list never empty, or `null` where it has `cancel:`. */
  | { readonly kind: "toggles" }
  /** `askForm` (V30 §20): an object with a property per field, its answer. */
  | { readonly kind: "form" }
  /** `importText` (V30 §31): the imported text, or `null` when the player cancels. */
  | { readonly kind: "import" };

/** The interactions with a declared answer, by the collector's interaction kinds. */
const ASKS: Readonly<Record<string, ValueKind>> = {
  text: "string",
  password: "string",
  number: "number",
  integer: "integer",
  date: "date",
  time: "time",
  datetime: "datetime",
  boolean: "boolean",
};

export function interactionCategory(name: string): InteractionCategory | undefined {
  if (Object.hasOwn(ASKS, name)) return { kind: "asks", result: ASKS[name]! };
  if (name === "booleans") return { kind: "toggles" };
  if (name === "form") return { kind: "form" };
  if (name === "importText") return { kind: "import" };
  return name === "choice" ? { kind: "options" } : undefined;
}

/** The answer of an `askForm` field by its written `type:`, as the matching ask answers (V30 §20). */
const FORM_FIELD_ANSWERS = {
  boolean: "boolean",
  integer: "integer",
  number: "number",
  text: "string",
  date: "date",
  time: "time",
  datetime: "datetime",
} as const satisfies Readonly<Record<string, ValueKind>>;

/** The answer kind of a field whose written `type:` is `type`; none for `cycle`, whose options decide it, or another text. */
export function formFieldKind(
  type: string,
): (typeof FORM_FIELD_ANSWERS)[keyof typeof FORM_FIELD_ANSWERS] | undefined {
  return Object.entries(FORM_FIELD_ANSWERS).find(([name]) => name === type)?.[1];
}

/** The kinds of `askBooleans`' answer at a path below it: the list, `null` where it may be cancelled, each element's. */
export function toggleKinds(
  rest: { readonly length: number; at(index: number): string | undefined },
  cancellable: boolean,
): readonly ValueKind[] {
  if (rest.length === 0) return cancellable ? ["list", "null"] : ["list"];
  return rest.length === 1 && rest.at(0) === "element" ? ["boolean"] : [];
}

/**
 * The kinds of a person field of the player profile at a path below it, or `null` for another name: text, or a name
 * list, which holds at least one text (V30 §37; the session's start refuses a profile that holds anything else).
 */
export function personFieldKinds(
  field: string,
  rest: { readonly length: number; at(index: number): string | undefined },
): readonly ValueKind[] | null {
  if (!PERSON_FIELDS.has(field)) return null;
  if (!SPEAKER_NAME_LISTS.has(field)) return rest.length === 0 ? ["string"] : [];
  if (rest.length === 0) return ["list"];
  return rest.length === 1 && rest.at(0) === "element" ? ["string"] : [];
}

/**
 * A media request: `takePhoto()` gives a photo's engine-managed reference, as text, or `null` without a usable camera
 * (V30 §33); `askImage(...)` an image's, or also `null` where it may be skipped (V30 §20, its syntax evidence).
 */
export type MediaRequest = "photo" | "image" | "skippable image";

export function mediaRequest(
  family: string,
  name: string,
  evidence: SyntaxEvidence | undefined,
): MediaRequest | undefined {
  if (family === "capture" && name === "takePhoto") return "photo";
  if (family !== "interaction" || name !== "askImage") return undefined;
  return evidence?.kind === "image" && !evidence.skippable ? "image" : "skippable image";
}

/** A media request's answer: its reference, and `null` where it may give none. */
const MEDIA_ANSWERS: Readonly<Record<MediaRequest, readonly ValueKind[]>> = {
  photo: ["string", "null"],
  image: ["string"],
  "skippable image": ["string", "null"],
};

/** A media request's kinds at a path below it: a media request has kinds at its root only (`MEDIA_ANSWERS`). */
export function mediaKinds(
  request: MediaRequest,
  rest: { readonly length: number },
): readonly ValueKind[] {
  return rest.length > 0 ? [] : MEDIA_ANSWERS[request];
}

/** What a conversion gives: a value of its result kind (with its default or `null`), or parsed external data. */
export type ConversionCategory =
  | {
      readonly kind: "converts";
      readonly result: ConversionResult;
      /** Without a default, `null` where the conversion cannot use its value. */
      readonly optional: boolean;
      /** Whether its runtime check admits only the result, or also `null` where `optional`, as a default (`fitsDefault`). */
      readonly checksDefault: boolean;
    }
  /** F18, F19: the data a text holds (`fromJson`), typed by a written type or its default. */
  | { readonly kind: "parses" };

export function conversionCategory(name: string): ConversionCategory | undefined {
  if (!isConversion(name)) return undefined;
  const conversion = CONVERSIONS[name];
  if (conversion.result === "unknown") return { kind: "parses" };
  return {
    kind: "converts",
    result: conversion.result,
    optional: conversion.fallback?.type === "optional",
    checksDefault:
      conversion.fallback?.type === "result" || conversion.fallback?.type === "optional",
  };
}

/**
 * What a built-in of the language that is no conversion gives where it gives one kind: a script reference, or text (a
 * file or hash function's, a lock call's, the prelude's `escapeMarkup`); a function the host gives has none
 * (`undefined`), its result outside data (#5697).
 */
const BUILTINS: Readonly<Record<string, ValueKind>> = {
  script: "script",
  ...Object.fromEntries(
    [...FILE_TEXT_FUNCTIONS.keys(), ...LOCK_CALLS].map((name) => [name, "string"] as const),
  ),
  escapeMarkup: "string",
};

export function builtinResult(name: string): ValueKind | undefined {
  return Object.hasOwn(BUILTINS, name) ? BUILTINS[name]! : undefined;
}

/**
 * The element of the list a tag query gives (`TAG_QUERY_MATCHES`), by its contract's name (`collector.ts`: its catalog
 * and selection); `undefined` for a pick, one match (`tagQueryPick`).
 */
const TAG_QUERY_LISTS: Readonly<Record<string, ValueKind>> = {
  "images.list": TAG_QUERY_MATCHES.images,
  "scripts.list": TAG_QUERY_MATCHES.scripts,
};

export function tagQueryElement(name: string): ValueKind | undefined {
  return Object.hasOwn(TAG_QUERY_LISTS, name) ? TAG_QUERY_LISTS[name] : undefined;
}

/**
 * The one match `showImage tagged` picks (V30 §41), by its contract's name; `undefined` for a list and for the file a
 * `goto tagged` or `call tagged` picks, which the transfer consumes and the runtime answers.
 */
const TAG_QUERY_PICKS: Readonly<Record<string, ValueKind>> = {
  "images.random": TAG_QUERY_MATCHES.images,
};

export function tagQueryPick(name: string): ValueKind | undefined {
  return Object.hasOwn(TAG_QUERY_PICKS, name) ? TAG_QUERY_PICKS[name] : undefined;
}
