/**
 * What the built-in functions, methods and properties take and give (V30 §8, §13, §16, §40): one row for each. One that
 * has no row here is refused by name.
 */
import { Allowed } from "./allowed.js";
import { type Change, type Row, row } from "./forms.js";
import { type Kinds, type KindTable, NUMBERS, OPEN, type PlainSide } from "./kinds.js";

const number = Allowed.only(...NUMBERS, ...OPEN);
const text = Allowed.only("string", ...OPEN);
const something = Allowed.not("null");
const of =
  (...sides: readonly PlainSide[]): Row["gives"] =>
  (_, table) =>
    table.of(...sides);
/** What an input is, without the `null` that stops it there. */
const same: Row["gives"] = (inputs, table) =>
  inputs.reduce((all, kinds) => all.or(kinds), table.none).drop("null");
const itemsOf: Row["gives"] = ([list], table) => orUnknown(list?.items, table);
const orUnknown = (kinds: Kinds | undefined, table: KindTable): Kinds =>
  kinds === undefined || kinds.isEmpty ? table.of("unknown") : kinds;
/** What is read out of a text; a default may give `null`. */
const readAs =
  (side: PlainSide): Row["gives"] =>
  ([, ...others], table) =>
    others.reduce((all, other) => all.or(other.only("null")), table.of(side));

/**
 * What a save or JSON gives: of the kind of its default, where that says one, and else from outside (ADR 0044, rule 4).
 * The `null` of a default is the script's own (reading 10 of 208662). The default is the last input.
 */
export const loaded: Row = row("load", {
  isOutside: true,
  gives: ([, other], table) => {
    const own = other ?? table.none;
    return (own.says ? own : table.of("outside")).or(own.only("null"));
  },
});

const calculated = (needs: readonly Allowed[]): Partial<Row> => ({
  needs,
  gives: of("calculated"),
});
const whole: Partial<Row> = {
  needs: [Allowed.only(...NUMBERS, ...OPEN, "duration")],
  gives: of("integer"),
};
const conversion = (needs: Allowed, side: PlainSide): Partial<Row> => ({
  needs: [needs],
  gives: readAs(side),
});
const waiting: Partial<Row> = { gives: of("string", "null"), waits: true };
/** A stored file is a text, and the script waits while the Playroom reads or stores it (V30 §13, §33). */
const ofFile: Partial<Row> = { needs: [text], gives: of("string"), waits: true };
const among: Partial<Row> = {
  needs: [something, something, something, something],
  gives: (inputs, table) => (inputs.length === 1 ? itemsOf(inputs, table) : same(inputs, table)),
};
const FUNCTIONS: Readonly<Record<string, Partial<Row>>> = {
  ...Object.fromEntries(
    "sqrt ln exp log10 sin cos tan asin acos atan toDeg toRad"
      .split(" ")
      .map((name) => [name, calculated([something])]),
  ),
  pow: calculated([number, number]),
  atan2: { needs: [number, number], gives: of("angle") },
  round: whole,
  floor: whole,
  ceil: whole,
  sign: whole,
  abs: { needs: [something], gives: same },
  mod: { needs: [number, number], gives: same },
  clamp: { needs: [number, number, number], gives: same },
  min: among,
  max: among,
  sum: { needs: [something], gives: itemsOf },
  average: calculated([something]),
  median: calculated([something]),
  random: { gives: of("calculated") },
  randomNormal: { gives: of("calculated") },
  randomInteger: { needs: [something], gives: of("integer") },
  chance: { needs: [something], gives: of("boolean") },
  percentChance: { needs: [something], gives: of("boolean") },
  toInteger: conversion(Allowed.only(...NUMBERS, "string", ...OPEN), "integer"),
  toNumber: conversion(Allowed.only(...NUMBERS, "string", ...OPEN), "calculated"),
  toBoolean: conversion(Allowed.only("boolean", "string", ...OPEN), "boolean"),
  toString: { needs: [something], gives: of("string") },
  toDuration: conversion(something, "duration"),
  toDate: conversion(something, "date"),
  toTime: conversion(something, "time"),
  toDateTime: conversion(something, "datetime"),
  toAbsoluteDateTime: conversion(something, "absoluteDateTime"),
  toRegex: conversion(text, "regex"),
  toBase64: { needs: [something], gives: of("string") },
  fromBase64: { needs: [something], gives: of("string") },
  fromJson: { needs: [something], gives: loaded.gives, isOutside: true },
  toJson: { gives: of("string") },
  escapeMarkup: { needs: [text], gives: of("string") },
  hashText: { needs: [text], gives: of("string") },
  hashFile: ofFile,
  fileToBase64: ofFile,
  // (the default of another kind than text has its place in a written union that holds both, V30 §18)
  fileFromBase64: {
    needs: [text],
    gives: ([, other], table) => table.of("string").or(other ?? table.none),
    waits: true,
  },
  randomWeighted: {
    needs: [Allowed.only("dict", "list", ...OPEN), text],
    gives: ([of], table) => weighted(of ?? table.none, table),
  },
  script: { needs: [text], gives: of("script") },
  getAbsoluteDateTime: { gives: of("absoluteDateTime") },
  getDateTime: { gives: of("datetime") },
  getDate: { gives: of("date") },
  getTime: { gives: of("time") },
  takePhoto: waiting,
  askImage: waiting,
};
export function functionRow(name: string): Row | null {
  const own = Object.hasOwn(FUNCTIONS, name) ? FUNCTIONS[name] : undefined;
  return own === undefined ? null : row(name, own);
}
/** A key of a dict, or an item of a list (V30 §4, "Weighted choice"). */
function weighted(of: Kinds, table: KindTable): Kinds {
  if (of.isOpen) return table.of("unknown");
  const ofDict = of.hasShape("dict") ? table.of("string") : table.none;
  const items = of.collections
    .filter(({ shape }) => shape === "list")
    .reduce((all, list) => all.or(orUnknown(list.items, table)), table.none);
  return ofDict.or(items);
}

/** What a method gives: sides, the same collection, an item of it, or a list of texts. */
type Gives = readonly PlainSide[] | "same" | "item" | "texts";
const BOOLEAN = ["boolean"] as const;
const INTEGER = ["integer"] as const;
const STRING = ["string"] as const;
const NOTHING = ["null"] as const;
const TEXTS: Readonly<Record<string, Gives>> = {
  contains: BOOLEAN,
  startsWith: BOOLEAN,
  endsWith: BOOLEAN,
  matches: BOOLEAN,
  indexOf: ["integer", "null"],
  lastIndexOf: ["integer", "null"],
  count: INTEGER,
  substring: STRING,
  split: "texts",
  replace: STRING,
  find: ["string", "null"],
  findAll: "texts",
  trim: STRING,
  trimStart: STRING,
  trimEnd: STRING,
  uppercase: STRING,
  lowercase: STRING,
  uppercaseFirst: STRING,
  reverse: STRING,
  repeat: STRING,
  padStart: STRING,
  padEnd: STRING,
};
const COLLECTIONS: Readonly<Record<string, Gives>> = {
  remove: NOTHING,
  removeAt: "item",
  removeFirst: "item",
  removeLast: "item",
  clear: NOTHING,
  sort: NOTHING,
  shuffle: NOTHING,
  reverse: NOTHING,
  contains: BOOLEAN,
  indexOf: ["integer", "null"],
  lastIndexOf: ["integer", "null"],
  count: INTEGER,
  join: STRING,
  intersection: "same",
  union: "same",
  difference: "same",
  take: "same",
  takeLast: "same",
  toSet: "same",
  toList: "same",
  copy: "same",
};
const CHANGES: Readonly<Record<string, Change>> = {
  clear: "clears",
  removeAt: "takes",
  removeFirst: "takes",
  removeLast: "takes",
  remove: "mayTake",
  sort: "orders",
  shuffle: "orders",
  reverse: "orders",
};
const has = (table: Readonly<Record<string, unknown>>, name: string): boolean =>
  Object.hasOwn(table, name);

const ofTime: Partial<Row> = {
  needs: [Allowed.only("timer", "media", ...OPEN)],
  gives: of("null"),
};
/** The methods that only one kind of value has, or that only handles have. */
const OF_ONE_KIND: Readonly<Record<string, Partial<Row>>> = {
  capture: {
    needs: [text, Allowed.only("regex", ...OPEN)],
    gives: (_, table) => table.of("string", "null").in("list").or(table.of("null")),
  },
  pause: ofTime,
  resume: ofTime,
  stop: ofTime,
  // (the name of an enum, which is no value: nobody knows its kind)
  toObject: { needs: [Allowed.only(...OPEN)], gives: of("object") },
};

/** What has no method at all. */
const WITHOUT_METHODS = ["null", "boolean", ...NUMBERS, "duration"] as const;
export function methodRow(name: string): Row | null {
  const own = has(OF_ONE_KIND, name) ? OF_ONE_KIND[name] : undefined;
  if (own !== undefined) return row(name, own);
  const [ofText, ofCollection] = [has(TEXTS, name), has(COLLECTIONS, name)];
  if (!ofText && !ofCollection) return null;
  const given = (gives: Gives, kinds: Kinds, table: KindTable): Kinds => {
    if (gives === "same") return kinds.lists;
    if (gives === "item") return orUnknown(kinds.items, table);
    return gives === "texts" ? table.of("string").in("list") : table.of(...gives);
  };
  return row(name, {
    needs: [
      Allowed.not(
        ...WITHOUT_METHODS,
        ...(ofText ? [] : (["string"] as const)),
        ...(ofCollection ? [] : (["list", "set", "dict"] as const)),
      ),
    ],
    change: CHANGES[name] ?? null,
    gives: ([kinds], table) => {
      let all = table.none;
      if (kinds === undefined) return table.of("unknown");
      if (ofText && kinds.has("string")) all = all.or(given(TEXTS[name]!, kinds, table));
      if (ofCollection && kinds.collections.length > 0) {
        // (the `remove` of a dict gives the value that it takes out)
        const isItem = name === "remove" && kinds.hasShape("dict");
        all = all.or(given(isItem ? "item" : COLLECTIONS[name]!, kinds, table));
      }
      return orUnknown(all, table);
    },
  });
}

const MOMENTS = [
  "date",
  "time",
  "datetime",
  "absoluteDateTime",
  "angle",
  "calendarDuration",
] as const;
const PARTS: ReadonlySet<string> = new Set(
  "year month day hour minute second weekdayNumber dayOfYear weekNumber millisecond".split(" "),
);
const COLLECTION = ["list", "set", "dict"] as const;
export function propertyRow(name: string): Row {
  if (name === "length")
    return row(name, {
      needs: [Allowed.not("null", "boolean", ...NUMBERS, "duration", ...MOMENTS)],
      gives: ([kinds], table) =>
        kinds !== undefined && (kinds.has("string", ...OPEN) || kinds.collections.length > 0)
          ? table.of("integer")
          : table.of("unknown"),
    });
  const never = ["null", "boolean", ...NUMBERS, "string", "duration"] as const;
  if (PARTS.has(name))
    return row(name, {
      needs: [Allowed.not(...never, ...COLLECTION)],
      gives: ([kinds], table) => table.of(kinds?.has(...MOMENTS) === true ? "integer" : "unknown"),
    });
  return row(name, {
    needs: [Allowed.not(...never)],
    gives: ([kinds], table) =>
      table.of(name === "text" && kinds?.has("messageHandle") === true ? "string" : "unknown"),
  });
}
