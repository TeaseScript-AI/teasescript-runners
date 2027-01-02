/** The values of a play, apart from those of the engine, so that the judge owes the engine nothing. */
import type { Block } from "../../../../src/ast.js";
import type { ValueKind } from "../../../../src/values/value-kinds.js";
import { Over } from "./stops.js";

export interface ListValue {
  readonly kind: "list" | "set";
  readonly items: Value[];
}
export interface DictValue {
  readonly kind: "dict";
  readonly entries: Map<string, Value>;
}
export interface ObjectValue {
  readonly kind: "object";
  readonly fields: Map<string, Value>;
}
/** A duration, a calendar duration or an angle. */
export interface AmountValue {
  readonly kind: "duration" | "calendarDuration" | "angle";
  readonly amount: number;
  readonly unit: string;
}
export interface MomentValue {
  readonly kind: "date" | "time" | "datetime" | "absoluteDateTime";
  readonly text: string;
}
export interface RangeValue {
  readonly kind: "range";
  readonly start: number;
  readonly end: number;
}
export interface RegexValue {
  readonly kind: "regex";
  readonly pattern: RegExp;
}
export interface ScriptValue {
  readonly kind: "script";
  readonly path: string;
}
/** A speaker and a handle are one thing that every copy names. */
export interface SpeakerValue {
  readonly kind: "speaker";
  readonly name: string;
  readonly fields: Map<string, Value>;
}
export interface HandleValue {
  readonly kind: "timer" | "media" | "camera" | "permanentButton" | "messageHandle";
  readonly blocks: readonly Block[];
  readonly fields: Map<string, Value>;
}
export type Thing =
  | ListValue
  | DictValue
  | ObjectValue
  | AmountValue
  | MomentValue
  | RangeValue
  | RegexValue
  | ScriptValue
  | SpeakerValue
  | HandleValue;
export type Value = null | boolean | number | string | Thing;

export const listOf = (items: Iterable<Value>): ListValue => ({ kind: "list", items: [...items] });
export const secondsOf = (seconds: number): AmountValue => ({
  kind: "duration",
  amount: seconds * 1000,
  unit: "ms",
});

const MOST_LEVELS = 12;
const MOST_ITEMS = 2000;
/** What a store puts into a place. A play that builds ever deeper or longer values is cut. */
export const copied = (value: Value): Value => copiedAt(value, 0);
function copiedAt(value: Value, level: number): Value {
  if (value === null || typeof value !== "object") return value;
  if (level > MOST_LEVELS) throw new Over(true);
  switch (value.kind) {
    case "list":
    case "set":
      if (value.items.length > MOST_ITEMS) throw new Over(true);
      return { kind: value.kind, items: value.items.map((item) => copiedAt(item, level + 1)) };
    case "dict":
      return { kind: "dict", entries: copiedEntries(value.entries, level + 1) };
    case "object":
      return { kind: "object", fields: copiedEntries(value.fields, level + 1) };
    case "duration":
    case "calendarDuration":
    case "angle":
    case "date":
    case "time":
    case "datetime":
    case "absoluteDateTime":
    case "range":
    case "regex":
    case "script":
    case "speaker":
    case "timer":
    case "media":
    case "camera":
    case "permanentButton":
    case "messageHandle":
      return value;
  }
}
const copiedEntries = (entries: ReadonlyMap<string, Value>, level: number): Map<string, Value> =>
  new Map([...entries].map(([key, value]) => [key, copiedAt(value, level)]));

/** `==`. */
export function same(one: Value, other: Value): boolean {
  if (one === other) return true;
  if (one === null || other === null || typeof one !== "object" || typeof other !== "object")
    return false;
  switch (one.kind) {
    case "list":
      return (
        other.kind === "list" &&
        one.items.length === other.items.length &&
        one.items.every((item, i) => same(item, other.items[i]!))
      );
    case "set":
      return (
        other.kind === "set" &&
        one.items.length === other.items.length &&
        one.items.every((item) => other.items.some((each) => same(item, each)))
      );
    case "dict":
      return other.kind === "dict" && sameEntries(one.entries, other.entries);
    case "object":
      return other.kind === "object" && sameEntries(one.fields, other.fields);
    case "duration":
    case "calendarDuration":
    case "angle":
      return other.kind === one.kind && one.amount === other.amount && one.unit === other.unit;
    case "date":
    case "time":
    case "datetime":
    case "absoluteDateTime":
      return other.kind === one.kind && one.text === other.text;
    case "range":
      return other.kind === "range" && one.start === other.start && one.end === other.end;
    case "regex":
      return other.kind === "regex" && String(one.pattern) === String(other.pattern);
    case "script":
      return other.kind === "script" && one.path === other.path;
    case "speaker":
    case "timer":
    case "media":
    case "camera":
    case "permanentButton":
    case "messageHandle":
      return false;
  }
}
const sameEntries = (one: ReadonlyMap<string, Value>, other: ReadonlyMap<string, Value>): boolean =>
  one.size === other.size &&
  [...one].every(([key, value]) => other.has(key) && same(value, other.get(key)!));

/** The kind of a value, a whole number apart from another one. */
export function kindOf(value: Value): ValueKind {
  if (value === null) return "null";
  if (typeof value === "string") return "string";
  if (typeof value === "boolean") return "boolean";
  if (typeof value === "number") return Number.isInteger(value) ? "integer" : "number";
  return value.kind;
}

/** The notation that `say` shows, and with `isPart` that of a part of a list: a text stands between quotes there. */
export function textOf(value: Value, isPart = false): string {
  if (value === null) return "null";
  if (typeof value === "string") return isPart ? JSON.stringify(value) : value;
  if (typeof value !== "object") return String(value);
  switch (value.kind) {
    case "list":
    case "set":
      return `[${value.items.map((item) => textOf(item, true)).join(", ")}]`;
    case "dict":
      return `dict{ ${entriesText(value.entries, (key) => JSON.stringify(key))} }`;
    case "object":
      return `{ ${entriesText(value.fields, (key) => key)} }`;
    case "duration":
    case "calendarDuration":
    case "angle":
      return `${value.amount} ${value.unit}`;
    case "date":
    case "time":
    case "datetime":
    case "absoluteDateTime":
      return value.text;
    case "range":
      return `${value.start}..${value.end}`;
    case "regex":
      return String(value.pattern);
    case "script":
      return `script("${value.path}")`;
    case "speaker":
      return `<speaker ${value.name}>`;
    case "timer":
    case "media":
    case "camera":
    case "permanentButton":
    case "messageHandle":
      return `<${value.kind}>`;
  }
}
const entriesText = (entries: ReadonlyMap<string, Value>, keyText: (key: string) => string) =>
  [...entries].map(([key, value]) => `${keyText(key)}: ${textOf(value, true)}`).join(", ");

/** The probe's form of a host value or a stored one: `{"kind": "list", "items": […]}`, an object by its `properties`. */
export function fromOutside(raw: unknown): Value {
  if (
    raw === null ||
    typeof raw === "string" ||
    typeof raw === "number" ||
    typeof raw === "boolean"
  )
    return raw;
  if (Array.isArray(raw)) return listOf(raw.map(fromOutside));
  if (typeof raw !== "object") throw new Error(`No value of a script: ${String(raw)}`);
  const own = new Map<string, unknown>(Object.entries(raw));
  const rows = (name: string): readonly unknown[] => {
    const all = own.get(name);
    return Array.isArray(all) ? all : [];
  };
  switch (own.get("kind")) {
    case "list":
      return listOf(rows("items").map(fromOutside));
    case "set":
      return { kind: "set", items: rows("items").map(fromOutside) };
    case "object":
      return { kind: "object", fields: namedRows(rows("properties"), "name") };
    case "dict":
      return { kind: "dict", entries: namedRows(rows("entries"), "key") };
    case undefined:
      return {
        kind: "object",
        fields: new Map([...own].map(([name, value]) => [name, fromOutside(value)])),
      };
    default:
      throw new Error(`No kind of a stored value that the judge reads: ${String(own.get("kind"))}`);
  }
}
function namedRows(rows: readonly unknown[], by: string): Map<string, Value> {
  return new Map(
    rows.map((row) => {
      const own = new Map<string, unknown>(Object.entries(row ?? {}));
      return [String(own.get(by)), fromOutside(own.get("value"))];
    }),
  );
}
