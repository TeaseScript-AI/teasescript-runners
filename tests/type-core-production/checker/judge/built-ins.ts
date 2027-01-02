/** The built-in functions and methods that the judge plays, each with the kind it gives where that is always one. */
import type { TypeAnnotation } from "../../../../src/ast.js";
import { type Fate, type Typed, UNKNOWN } from "./answers.js";
import type { PlaceKind } from "./places.js";
import type { Why } from "./stops.js";
import {
  copied,
  fromOutside,
  kindOf,
  type ListValue,
  listOf,
  type MomentValue,
  type RegexValue,
  same,
  textOf,
  type Value,
} from "./values.js";
import { fits } from "./written.js";

/** What a call hands to a built-in: its arguments, a default that runs only when it is needed, and the play around it. */
export interface Call {
  readonly positional: readonly Value[];
  readonly named: ReadonlyMap<string, Value>;
  readonly fallback: (() => Value) | null;
  /** The written type that the value lands in directly. */
  readonly into: TypeAnnotation | null;
  readonly fate: Fate;
  readonly typed: Typed;
  fail(why: Why, text: string): never;
  /** A question or a window: the player answers, and blocks may run meanwhile. */
  asks(answers: readonly Value[]): Value;
  /** The engine works on something, and blocks may run behind the line. */
  works(): void;
}
interface Row {
  readonly gives: PlaceKind | null;
  readonly run: (call: Call) => Value;
}
const row = (gives: PlaceKind | null, run: Row["run"]): Row => ({ gives, run });

function given(call: Call, at: number, name: string): Value | undefined {
  return call.positional[at] ?? (call.named.has(name) ? call.named.get(name) : call.positional[at]);
}
function textIn(call: Call, value: Value | undefined): string {
  if (typeof value === "string") return value;
  return call.fail(value == null ? "null" : "kind", `a text is asked, not ${kindText(value)}`);
}
function numberIn(call: Call, value: Value | undefined): number {
  if (typeof value === "number") return value;
  return call.fail(value == null ? "null" : "kind", `a number is asked, not ${kindText(value)}`);
}
function wholeIn(call: Call, value: Value | undefined): number {
  const own = numberIn(call, value);
  return Number.isInteger(own) ? own : call.fail("absent", "a whole number is asked");
}
function regexIn(call: Call, value: Value | undefined): RegexValue {
  if (value != null && typeof value === "object" && value.kind === "regex") return value;
  return call.fail(value == null ? "null" : "kind", `a regex is asked, not ${kindText(value)}`);
}
function listIn(call: Call, value: Value | undefined): ListValue {
  if (value != null && typeof value === "object" && (value.kind === "list" || value.kind === "set"))
    return value;
  return call.fail(value == null ? "null" : "kind", `a list is asked, not ${kindText(value)}`);
}
export const kindText = (value: Value | undefined): string =>
  value === undefined ? "nothing" : kindOf(value);

const numeric = (run: (own: number) => number): Row =>
  row("number", (call) => run(numberIn(call, call.positional[0])));
const moment = (kind: MomentValue["kind"], text: string): Row => row(kind, () => ({ kind, text }));

/** `toNumber` and its like: a text that it cannot read gives the default, or stops. */
const conversion = (gives: PlaceKind, read: (value: Value) => Value | undefined): Row =>
  row(gives, (call) => {
    const [value = null] = call.positional;
    const own = read(value);
    if (own !== undefined) return own;
    if (call.fallback !== null) return copied(call.fallback());
    const isReadable = typeof value === "string" || typeof value === "number";
    return call.fail(
      value === null ? "null" : isReadable ? "conversion" : "kind",
      `${kindText(value)} is not converted`,
    );
  });
function numberRead(value: Value): number | undefined {
  if (typeof value === "number") return value;
  if (typeof value !== "string" || !/^\s*[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?\s*$/iu.test(value))
    return undefined;
  return Number(value);
}
const momentRead =
  (kind: MomentValue["kind"], form: RegExp) =>
  (value: Value): Value | undefined => {
    if (value !== null && typeof value === "object" && value.kind === kind) return value;
    return typeof value === "string" && form.test(value.trim())
      ? { kind, text: value.trim() }
      : undefined;
  };

/** What stands in a text from outside: as it is written there, and anything else where nothing says what comes. */
function jsonRead(call: Call): Value {
  const fallback = call.fallback === null ? null : copied(call.fallback());
  const text = textIn(call, call.positional[0]);
  const own = parsed(text, fallback);
  const isFitting = own !== undefined && fitsLike(own, call.into, fallback);
  const first = isFitting ? own : fallback;
  const ways = [first, ...othersLike(call.into, fallback, first)];
  const isKindKnown = call.into !== null || fallback !== null;
  return copied(ways[call.fate.chooseOutside(ways.length, isKindKnown, !isFitting)]!);
}
function parsed(text: string, fallback: Value): Value | undefined {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return undefined;
  }
  const isObject = fallback !== null && typeof fallback === "object" && fallback.kind === "object";
  const read = (part: unknown): Value => {
    if (Array.isArray(part)) return listOf(part.map(read));
    if (typeof part !== "object" || part === null) return fromOutside(part);
    const entries = new Map(Object.entries(part).map(([key, each]) => [key, read(each)]));
    return isObject ? { kind: "object", fields: entries } : { kind: "dict", entries };
  };
  const own = read(raw);
  if (!isObject || own === null || typeof own !== "object" || own.kind !== "object") return own;
  // (a field that is missing or of another kind takes the default's)
  for (const [name, value] of fallback.fields)
    if (!own.fields.has(name) || !fitsLike(own.fields.get(name)!, null, value))
      own.fields.set(name, copied(value));
  return own;
}
/** Whether a stored value goes into what a written type or a default says. */
export function fitsLike(value: Value, into: TypeAnnotation | null, fallback: Value): boolean {
  if (into !== null) return fits(value, into);
  if (fallback === null) return true;
  const [own, other] = [kindOf(value), kindOf(fallback)];
  if (own !== other && !(own === "integer" && other === "number")) return false;
  if (typeof value !== "object" || value === null || typeof fallback !== "object") return true;
  const [item] = fallback.kind === "list" || fallback.kind === "set" ? fallback.items : [];
  return (
    item === undefined ||
    ((value.kind === "list" || value.kind === "set") &&
      value.items.every((each) => fitsLike(each, null, item)))
  );
}
/** What else may come from outside there, each of a kind that the place admits. */
export function othersLike(
  into: TypeAnnotation | null,
  fallback: Value,
  first: Value,
): readonly Value[] {
  const contents = [listOf([1]), listOf(["zz"]), listOf([])];
  const dicts = [1, "zz"].map((value): Value => ({
    kind: "dict",
    entries: new Map([["key", value]]),
  }));
  const all: readonly Value[] = [...UNKNOWN, false, 0, ...contents, ...dicts];
  const isOpen = into === null && fallback === null;
  return (isOpen ? UNKNOWN : all)
    .filter((each) => fitsLike(each, into, fallback) && !same(each, first))
    .slice(0, 4);
}

const FUNCTIONS: ReadonlyMap<string, Row> = new Map([
  [
    "chance",
    row("boolean", (call) => {
      const percent = numberIn(call, call.positional[0]);
      return percent >= 100 || (percent > 0 && call.fate.choose(2) === 0);
    }),
  ],
  ["random", row("number", (call) => [0, 0.5, 0.999][call.fate.choose(3)]!)],
  [
    "randomInteger",
    row("number", (call) => {
      const [range = null] = call.positional;
      if (range === null || typeof range !== "object" || range.kind !== "range")
        return call.fail(range === null ? "null" : "kind", "a range is asked");
      const count = range.end - range.start;
      if (count <= 0) return call.fail("absent", "the range holds no number");
      // (of a long range its two ends and what lies beside them)
      const own = call.fate.choose(Math.min(count, 7));
      return own === 6 ? range.end - 1 : range.start + own;
    }),
  ],
  [
    "randomWeighted",
    row(null, (call) => {
      const [from = null] = call.positional;
      if (from === null || typeof from !== "object") return call.fail("kind", "a dict is asked");
      const all: readonly Value[] =
        from.kind === "dict" ? [...from.entries.keys()] : listIn(call, from).items;
      if (all.length === 0) return call.fail("absent", "nothing to choose from");
      return copied(all[call.fate.choose(all.length)]!);
    }),
  ],
  ["toString", row("string", ({ positional: [value = null] }) => textOf(value))],
  ["toNumber", conversion("number", numberRead)],
  [
    "toInteger",
    conversion("number", (value) => {
      const own = numberRead(value);
      return own === undefined || !Number.isInteger(own) ? undefined : own;
    }),
  ],
  [
    "toBoolean",
    conversion("boolean", (value) =>
      typeof value === "boolean"
        ? value
        : value === "true"
          ? true
          : value === "false"
            ? false
            : undefined,
    ),
  ],
  ["toDate", conversion("date", momentRead("date", /^\d{4}-\d\d-\d\d$/u))],
  ["toTime", conversion("time", momentRead("time", /^\d\d:\d\d/u))],
  ["toDateTime", conversion("datetime", momentRead("datetime", /^\d{4}-\d\d-\d\dT\d\d:\d\d/u))],
  [
    "toAbsoluteDateTime",
    conversion(
      "absoluteDateTime",
      momentRead("absoluteDateTime", /^\d{4}-\d\d-\d\dT.*(?:Z|[+-]\d)/u),
    ),
  ],
  ["floor", numeric(Math.floor)],
  ["ceil", numeric(Math.ceil)],
  ["abs", numeric(Math.abs)],
  ["sign", numeric(Math.sign)],
  [
    "round",
    row("number", (call) => {
      const digits = given(call, 1, "decimals");
      const by = 10 ** (digits === undefined ? 0 : wholeIn(call, digits));
      return Math.round(numberIn(call, call.positional[0]) * by) / by;
    }),
  ],
  [
    "sqrt",
    row("number", (call) => {
      const own = numberIn(call, call.positional[0]);
      return own < 0 ? call.fail("absent", "the root of a negative number") : Math.sqrt(own);
    }),
  ],
  ["min", extreme((own, best) => own < best)],
  ["max", extreme((own, best) => own > best)],
  [
    "sum",
    row("number", (call) =>
      listIn(call, call.positional[0]).items.reduce<number>(
        (all, each) => all + numberIn(call, each),
        0,
      ),
    ),
  ],
  ["getDate", moment("date", "2026-10-04")],
  ["getTime", moment("time", "18:30:00")],
  ["getDateTime", moment("datetime", "2026-10-04T18:30:00")],
  ["getAbsoluteDateTime", moment("absoluteDateTime", "2026-10-04T18:30:00Z")],
  ["toJson", row("string", ({ positional: [value = null] }) => textOf(value, true))],
  ["fromJson", row(null, jsonRead)],
  [
    "toRegex",
    row("regex", (call) => {
      try {
        return { kind: "regex", pattern: new RegExp(textIn(call, call.positional[0]), "u") };
      } catch {
        return call.fallback === null
          ? call.fail("conversion", "no regex")
          : copied(call.fallback());
      }
    }),
  ],
  [
    "takePhoto",
    row("string", (call) => {
      call.works();
      return call.fate.choose(2) === 0 ? "photo-1" : null;
    }),
  ],
  [
    "askImage",
    row("string", (call) => {
      const skips = call.named.get("allowSkip") ?? false;
      if (typeof skips !== "boolean") return call.fail("kind", "allowSkip is true or false");
      const question = given(call, 0, "message");
      if (question !== undefined) textIn(call, question);
      return call.asks(skips ? ["image-1", null] : ["image-1"]);
    }),
  ],
  [
    "hashFile",
    row("string", (call) => {
      call.works();
      return `hash of ${textIn(call, call.positional[0])}`;
    }),
  ],
  [
    "fileToBase64",
    row("string", (call) => {
      call.works();
      return Buffer.from(textIn(call, call.positional[0])).toString("base64");
    }),
  ],
  [
    "fileFromBase64",
    row("string", (call) => {
      call.works();
      const text = textIn(call, call.positional[0]);
      if (/^[\w+/=-]{4,}$/u.test(text)) return `file of ${text}`;
      return call.fallback === null
        ? call.fail("conversion", "no Base64")
        : copied(call.fallback());
    }),
  ],
  ["script", row("script", (call) => ({ kind: "script", path: textIn(call, call.positional[0]) }))],
]);
function extreme(isBetter: (own: number, best: number) => boolean): Row {
  return row(null, (call) => {
    const [first = null] = call.positional;
    const isList = first !== null && typeof first === "object" && first.kind === "list";
    const all = isList ? first.items : call.positional;
    if (all.length === 0) return call.fail("absent", "an empty list");
    const order = all.map((each) => orderOf(call, each));
    if (new Set(all.map((each) => kindOf(each).replace("integer", "number"))).size > 1)
      return call.fail("kind", "two kinds");
    let best = 0;
    for (const [i, own] of order.entries()) if (isBetter(own, order[best]!)) best = i;
    return all[best]!;
  });
}
function orderOf(call: Call, value: Value): number {
  if (value !== null && typeof value === "object" && "amount" in value) return value.amount;
  return numberIn(call, value);
}

/** The methods that change nothing and give a value of their own. */
const METHODS: ReadonlyMap<string, (own: Value, call: Call) => Value | undefined> = new Map<
  string,
  (own: Value, call: Call) => Value | undefined
>([
  ["uppercase", (own) => textDoes(own, (text) => text.toUpperCase())],
  ["lowercase", (own) => textDoes(own, (text) => text.toLowerCase())],
  ["trim", (own) => textDoes(own, (text) => text.trim())],
  [
    "split",
    (own, call) => textDoes(own, (text) => listOf(text.split(textIn(call, call.positional[0])))),
  ],
  [
    "replace",
    (own, call) =>
      textDoes(own, (text) => {
        const [what = null, by] = call.positional;
        const pattern = typeof what === "string" ? what : regexIn(call, what).pattern;
        return text.replace(pattern, textIn(call, by));
      }),
  ],
  [
    "startsWith",
    (own, call) => textDoes(own, (text) => text.startsWith(textIn(call, call.positional[0]))),
  ],
  [
    "endsWith",
    (own, call) => textDoes(own, (text) => text.endsWith(textIn(call, call.positional[0]))),
  ],
  [
    "substring",
    (own, call) =>
      textDoes(own, (text) => {
        const [start, end] = call.positional;
        const from = wholeIn(call, start);
        const to = end === undefined ? text.length : wholeIn(call, end);
        return from < 0 || to > text.length || to < from
          ? call.fail("absent", "outside the text")
          : text.slice(from, to);
      }),
  ],
  [
    "find",
    (own, call) =>
      textDoes(own, (text) => regexIn(call, call.positional[0]).pattern.exec(text)?.[0] ?? null),
  ],
  [
    "findAll",
    (own, call) =>
      textDoes(own, (text) => {
        const { pattern } = regexIn(call, call.positional[0]);
        return listOf(
          [...text.matchAll(new RegExp(pattern, `${pattern.flags.replace("g", "")}g`))].map(
            ([all]) => all,
          ),
        );
      }),
  ],
  [
    "capture",
    (own, call) =>
      textDoes(own, (text) => {
        const found = regexIn(call, call.positional[0]).pattern.exec(text);
        return found === null
          ? null
          : listOf([...found].map((part: string | undefined) => part ?? null));
      }),
  ],
  [
    "contains",
    (own, call) => {
      const [what = null] = call.positional;
      if (typeof own === "string") return own.includes(textIn(call, what));
      if (own === null || typeof own !== "object") return undefined;
      if (own.kind === "dict") return own.entries.has(textIn(call, what));
      return own.kind === "list" || own.kind === "set"
        ? own.items.some((each) => same(each, what))
        : undefined;
    },
  ],
  ["indexOf", (own, call) => placeIn(own, call, (all, is) => all.findIndex(is))],
  ["lastIndexOf", (own, call) => placeIn(own, call, (all, is) => all.findLastIndex(is))],
  [
    "count",
    (own, call) =>
      itemsDo(own, (all) => all.filter((each) => same(each, call.positional[0] ?? null)).length),
  ],
  [
    "get",
    (own, call) => {
      if (own === null || typeof own !== "object") return undefined;
      const [key] = call.positional;
      const found =
        own.kind === "dict"
          ? own.entries.get(textIn(call, key))
          : own.kind === "list"
            ? own.items[wholeIn(call, key)]
            : undefined;
      if (own.kind !== "dict" && own.kind !== "list") return undefined;
      return found === undefined ? copied(call.fallback?.() ?? null) : copied(found);
    },
  ],
  [
    "join",
    (own, call) =>
      itemsDo(own, (all) =>
        all
          .map((each) => textOf(each))
          .join(call.positional[0] === undefined ? ", " : textIn(call, call.positional[0])),
      ),
  ],
  [
    "take",
    (own, call) =>
      itemsDo(own, (all) => listOf(all.slice(0, wholeIn(call, call.positional[0])).map(copied))),
  ],
  [
    "takeLast",
    (own, call) =>
      itemsDo(own, (all) => listOf(all.slice(-wholeIn(call, call.positional[0])).map(copied))),
  ],
  [
    "union",
    (own, call) =>
      itemsDo(own, (all) => listOf(unique([...all, ...listIn(call, call.positional[0]).items]))),
  ],
  [
    "intersection",
    (own, call) =>
      itemsDo(own, (all) =>
        listOf(
          all.filter((each) =>
            listIn(call, call.positional[0]).items.some((other) => same(each, other)),
          ),
        ),
      ),
  ],
  [
    "difference",
    (own, call) =>
      itemsDo(own, (all) =>
        listOf(
          all.filter(
            (each) => !listIn(call, call.positional[0]).items.some((other) => same(each, other)),
          ),
        ),
      ),
  ],
  ["toSet", (own) => itemsDo(own, (all) => ({ kind: "set", items: unique(all) }))],
  [
    "toList",
    (own) => {
      if (own !== null && typeof own === "object" && own.kind === "range")
        return listOf(
          Array.from({ length: Math.max(0, own.end - own.start) }, (_, i) => own.start + i),
        );
      return itemsDo(own, (all) => listOf(all.map(copied)));
    },
  ],
]);
const textDoes = (own: Value, run: (text: string) => Value): Value | undefined =>
  typeof own === "string" ? run(own) : undefined;
const itemsDo = (own: Value, run: (items: readonly Value[]) => Value): Value | undefined =>
  own !== null && typeof own === "object" && (own.kind === "list" || own.kind === "set")
    ? run(own.items)
    : undefined;
function placeIn(
  own: Value,
  call: Call,
  find: (all: readonly Value[], is: (each: Value) => boolean) => number,
): Value | undefined {
  const [what = null] = call.positional;
  const all = typeof own === "string" ? [...own] : null;
  const at =
    all === null
      ? itemsDo(own, (items) => find(items, (each) => same(each, what)))
      : find(all, (each) => each === textIn(call, what));
  return at === -1 ? null : at;
}
const unique = (all: readonly Value[]): Value[] =>
  all.filter((each, i) => all.findIndex((other) => same(each, other)) === i).map(copied);

export const functionNamed = (name: string): Row["run"] | undefined => FUNCTIONS.get(name)?.run;
export const methodNamed = (name: string) => METHODS.get(name);

/** What can be read of a value with a dot, beside the fields of an object, a speaker and a handle. */
export function propertyOf(own: Value, name: string): Value | undefined {
  if (typeof own === "string") return name === "length" ? own.length : undefined;
  if (own === null || typeof own !== "object") return undefined;
  switch (own.kind) {
    case "list":
    case "set":
      return name === "length" ? own.items.length : undefined;
    case "dict":
      if (name === "length") return own.entries.size;
      if (name === "keys") return listOf(own.entries.keys());
      return name === "values" ? listOf([...own.entries.values()].map(copied)) : undefined;
    case "date":
    case "time":
    case "datetime":
    case "absoluteDateTime": {
      const at = ["year", "month", "day", "hour", "minute", "second"].indexOf(name);
      const numbers = (own.kind === "time" ? `0-0-0T${own.text}` : own.text).match(/\d+/gu) ?? [];
      const found = numbers[at];
      return at < 0 || found === undefined ? undefined : Number(found);
    }
    default:
      return undefined;
  }
}

/** The kind that a call always gives, `null` beside it not counted. */
export const RESULTS: {
  readonly functions: ReadonlyMap<string, PlaceKind>;
  readonly methods: ReadonlyMap<string, PlaceKind>;
} = {
  functions: new Map(
    [...FUNCTIONS].flatMap(([name, { gives }]) => (gives === null ? [] : [[name, gives]])),
  ),
  methods: new Map<string, PlaceKind>([
    ...["uppercase", "lowercase", "trim", "replace", "substring", "find", "join"].map(
      (name): [string, PlaceKind] => [name, "string"],
    ),
    ...["startsWith", "endsWith", "contains"].map((name): [string, PlaceKind] => [name, "boolean"]),
    ...["indexOf", "lastIndexOf", "count"].map((name): [string, PlaceKind] => [name, "number"]),
    ...["split", "findAll", "capture", "take", "takeLast", "union", "toList"].map(
      (name): [string, PlaceKind] => [name, "list"],
    ),
  ]),
};
