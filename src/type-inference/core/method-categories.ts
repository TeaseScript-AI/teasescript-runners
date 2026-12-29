import type { InteractionExpression } from "../../ast.js";
import { CONVERSIONS, isConversion, type ConversionResult } from "../../conversions.js";
import { dictMethod, dictProperty, type DictMethod } from "../../dict-operations.js";
import { HANDLE_KINDS, handleMethod } from "../../handle-members.js";
import {
  type CORE_RUNTIME_BUILTINS,
  type ClockFunctionName,
  type ConversionName,
  type ListFunctionName,
  type NumericFunctionName,
  type PLATFORM_STANDARD_LIBRARY_PRELUDE,
  type RandomFunctionName,
} from "../../language-facts.js";
import {
  listMethod,
  listProperty,
  type ListMethod,
  type ListMethodResult,
} from "../../list-methods.js";
import {
  CALENDAR_DURATION_PARTS,
  hasTemporalField,
  isCalendarDurationPart,
  isTemporalKind,
  isTemporalMethod,
  TEMPORAL_FIELDS,
  TEMPORAL_METHODS,
  type TemporalMethod,
} from "../../temporal-builtins.js";
import { isTextMethod, TEXT_METHODS, type TextResult } from "../../text-operations.js";
import type { ValueKind } from "../../values/value-kinds.js";

/*
 * What each built-in operation does to the values the core follows, by the category the core is to read instead of a
 * name (accepted record, `solver-and-work.md#section-category-extensibility`), made from the language's own tables, as
 * the runtime's are; `operation-rows/gives.ts` says per operation which of them answers it. Argument checks and the run
 * stand elsewhere (README, "a built-in list method").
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
    | { readonly kind: "copy"; readonly into: "list" | "set"; readonly mayHoldNone: boolean }
    /**
     * A new collection of the receiver's kind of some of its elements, or none (V30 §16). A node answers it by its
     * receiver; over all runs it has no answer yet (#8080, 1c).
     */
    | { readonly kind: "filtered" }
    /** A new collection of the receiver's kind of its elements and the argument's (`joinOperands`). */
    | { readonly kind: "joined" }
    /**
     * No answer: `add` and `addAll`, which the graph holds as stores, and `get`, which has a constraint of its own, each
     * in a shape those do not take, which the screen refuses.
     */
    | { readonly kind: "notModelled" };
}

const declared = (...kinds: readonly ValueKind[]): MethodCategory => ({
  gives: { kind: "declared", kinds },
});

const NOT_MODELLED: MethodCategory = { gives: { kind: "notModelled" } };
const JOINED: MethodCategory = { gives: { kind: "joined" } };
const FILTERED: MethodCategory = { gives: { kind: "filtered" } };

/** The declared results of a collection's or a date or time value's method, by the word of its contract. */
const DECLARED = {
  null: declared("null"),
  boolean: declared("boolean"),
  integer: declared("integer"),
  "integer?": declared("integer", "null"),
  string: declared("string"),
  datetime: declared("datetime"),
  absoluteDateTime: declared("absoluteDateTime"),
} as const satisfies Readonly<
  Record<
    Exclude<ListMethodResult, "element" | "list" | "set" | "same"> | TemporalMethod["result"],
    MethodCategory
  >
>;

/** A copy's category: it may hold none where the method takes a count. */
const copied = (into: "list" | "set", mayHoldNone: boolean): MethodCategory => ({
  gives: { kind: "copy", into, mayHoldNone },
});
const COPIES = {
  list: { whole: copied("list", false), counted: copied("list", true) },
  set: { whole: copied("set", false), counted: copied("set", true) },
} as const;

/** The category of a list's or set's method that takes nothing out of its receiver, by its contract alone. */
function listCategory(method: ListMethod): MethodCategory {
  switch (method.result) {
    case "null":
      return method.changes === "adds" ? NOT_MODELLED : DECLARED.null;
    case "boolean":
    case "integer":
    case "integer?":
    case "string":
      return DECLARED[method.result];
    case "list":
    case "set":
      return COPIES[method.result][
        method.parameters.some((parameter) => parameter.kind === "count") ? "counted" : "whole"
      ];
    case "same":
      return method.elements === "both" ? JOINED : FILTERED;
    case "element":
      return NOT_MODELLED;
    default:
      return method satisfies never;
  }
}

/** The category of a dict's method that takes nothing out of its receiver, by its contract alone. */
function dictCategory(method: DictMethod): MethodCategory {
  switch (method.result) {
    case "null":
    case "boolean":
      return DECLARED[method.result];
    case "value":
      return NOT_MODELLED;
    default:
      return method.result satisfies never;
  }
}

/** F6: a method that clears its receiver gives `null`. */
const CLEARS: MethodCategory = { receiver: "clears", gives: { kind: "declared", kinds: ["null"] } };

/** F7: a method that removes gives what it removed, or `null` from a list or set where its list contract says so. */
const REMOVES: Readonly<Record<"element" | "null", MethodCategory>> = {
  element: { receiver: "removes", gives: { kind: "removed", fromList: "element" } },
  null: { receiver: "removes", gives: { kind: "removed", fromList: "null" } },
};

/**
 * A method's category from the contracts of the collections, or of the date and time values, that have it; `undefined`
 * for a name none of them has: text's own methods (`declaredMethod`), a handle's, and a name the language lacks.
 */
export function methodCategory(name: string): MethodCategory | undefined {
  const list = listMethod(name);
  const dict = dictMethod(name);
  const changes = list?.changes ?? dict?.changes;
  if (changes === "clears") return CLEARS;
  if (changes === "removes") return REMOVES[list?.result === "null" ? "null" : "element"];
  if (list !== undefined) return listCategory(list);
  if (dict !== undefined) return dictCategory(dict);
  return isTemporalMethod(name) ? DECLARED[TEMPORAL_METHODS[name].result] : undefined;
}

/** The element of a list a text method gives: its kinds, and whether the list may hold none. */
interface TextElement {
  readonly kinds: readonly ValueKind[];
  readonly mayHoldNone: boolean;
}

/**
 * The results of text's methods (V30 §8) as declared kinds, with the element of `split`'s and `findAll`'s list of text;
 * `undefined` for `capture`'s, the runtime's: a kind that may be `null` makes a later check take `null` also where a
 * test kept it out (#4712), which waits for the walk (#7927).
 */
const TEXT_RESULTS: Readonly<
  Record<
    TextResult,
    { readonly kinds: readonly ValueKind[]; readonly element?: TextElement } | undefined
  >
> = {
  boolean: { kinds: ["boolean"] },
  integer: { kinds: ["integer"] },
  "integer?": { kinds: ["integer", "null"] },
  string: { kinds: ["string"] },
  "string?": { kinds: ["string", "null"] },
  "string[]": { kinds: ["list"], element: { kinds: ["string"], mayHoldNone: true } },
  "string?[]?": undefined,
};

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
  const text = isTextMethod(name) ? TEXT_RESULTS[TEXT_METHODS[name].result]?.kinds : undefined;
  if (text === undefined || (receiver !== "string" && receiver !== "unknown")) return kinds;
  return receiver === "string" ? text : [...new Set([...kinds, ...text])];
}

/** The kinds a method of a category declares; none for another category's result (an element, a copy, a join). */
const declaredKinds = ({ gives }: MethodCategory): readonly ValueKind[] =>
  gives.kind === "declared" ? gives.kinds : [];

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
 * not model, or a list with its elements, where a handle has the method, or where it changes its receiver's elements or
 * their order (#3706, #3923).
 */
export function tablesResult(name: string): ValueKind | undefined {
  if (HANDLE_KINDS.some((kind) => handleMethod(kind, name) !== undefined)) return undefined;
  const list = listMethod(name);
  const dict = dictMethod(name);
  if (list?.changes !== undefined || dict?.changes !== undefined) return undefined;
  const text = isTextMethod(name) ? TEXT_RESULTS[TEXT_METHODS[name].result] : null;
  const declared = [
    text === null ? null : text?.element === undefined ? (text?.kinds ?? []) : [],
    list === undefined ? null : declaredKinds(listCategory(list)),
    dict === undefined ? null : declaredKinds(dictCategory(dict)),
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

/**
 * F25: a text value's method's declared result (V30 §8), read from the language's table; `undefined` on another kind or
 * method, and for `capture`.
 */
export function declaredMethod(kind: string, name: string): readonly ValueKind[] | undefined {
  return kind === "string" && isTextMethod(name)
    ? TEXT_RESULTS[TEXT_METHODS[name].result]?.kinds
    : undefined;
}

/**
 * The element of a text value's method that gives a list (`declaredMethod`); `undefined` on another kind or method.
 */
export function declaredElement(kind: string, name: string): TextElement | undefined {
  return kind === "string" && isTextMethod(name)
    ? TEXT_RESULTS[TEXT_METHODS[name].result]?.element
    : undefined;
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
 * What an interaction gives: F25's declared answer, or one of its options' values (`askChoice`): authored options give
 * their authored kinds, and only an option from external data (a host read, a load, `fromJson`) brings it in, at that
 * option (C9).
 */
export type InteractionCategory =
  | { readonly kind: "asks"; readonly result: ValueKind }
  | { readonly kind: "options" }
  /** `askBooleans` (V30 §20): one boolean per text, in a list never empty, or `null` where it has `cancel:`. */
  | { readonly kind: "toggles" }
  /** `askForm` (V30 §20): an object with a property per field, its answer. */
  | { readonly kind: "form" }
  /** `askImage` (V30 §20, §33): a picture's reference, or `null` where it may give none. */
  | { readonly kind: "image" }
  /** `importText` (V30 §31): the imported text, or `null` when the player cancels. */
  | { readonly kind: "import" };

const asks = (result: ValueKind): InteractionCategory => ({ kind: "asks", result });

/** Every ask by its interaction kind, `askImage` and `importText`. */
const INTERACTIONS: Readonly<
  Record<InteractionExpression["interactionKind"] | "askImage" | "importText", InteractionCategory>
> = {
  text: asks("string"),
  password: asks("string"),
  number: asks("number"),
  integer: asks("integer"),
  date: asks("date"),
  time: asks("time"),
  datetime: asks("datetime"),
  boolean: asks("boolean"),
  booleans: { kind: "toggles" },
  form: { kind: "form" },
  choice: { kind: "options" },
  askImage: { kind: "image" },
  importText: { kind: "import" },
};
const INTERACTION_ROWS: ReadonlyMap<string, InteractionCategory> = new Map(
  Object.entries(INTERACTIONS),
);

export function interactionCategory(name: string): InteractionCategory | undefined {
  return INTERACTION_ROWS.get(name);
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

/** The language's built-ins that no contract table of their own types (`CORE_RUNTIME_BUILTINS`), and the prelude's. */
type OtherBuiltinName =
  | Exclude<
      (typeof CORE_RUNTIME_BUILTINS)[number],
      | RandomFunctionName
      | ConversionName
      | NumericFunctionName
      | ListFunctionName
      | ClockFunctionName
    >
  | (typeof PLATFORM_STANDARD_LIBRARY_PRELUDE)[number];

/**
 * What a built-in of the language that is no conversion gives where it gives one kind: a script reference, or text (a
 * file or hash function's, a lock call's, the prelude's `escapeMarkup`); a function the host gives has none
 * (`undefined`), its result outside data (#5697).
 */
const BUILTINS: Readonly<Record<OtherBuiltinName, ValueKind>> = {
  script: "script",
  fileFromBase64: "string",
  fileToBase64: "string",
  hashText: "string",
  hashFile: "string",
  encryptText: "string",
  encryptFile: "string",
  decryptText: "string",
  decryptFile: "string",
  escapeMarkup: "string",
};
const BUILTIN_ROWS: ReadonlyMap<string, ValueKind> = new Map(Object.entries(BUILTINS));

export function builtinResult(name: string): ValueKind | undefined {
  return BUILTIN_ROWS.get(name);
}
