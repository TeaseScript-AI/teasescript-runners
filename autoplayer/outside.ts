// A value from outside a script with one part of it of another kind, for the plays that try what a save or a page could
// hold as well.
import type { SerializableRuntimeValue as Value } from "../src/values/value-shapes.js";
import type { Path } from "./origins.js";

/** The values put in, by the word a type has for their kind. */
const OTHER: ReadonlyMap<string, Value> = new Map<string, Value>([
  ["number", 7],
  ["string", "red"],
  ["boolean", true],
]);
/** The value put in for `kind`, as a script writes it. */
export const otherText = (kind: string): string => JSON.stringify(OTHER.get(kind));
/** So many parts of one value are tried, and so many kinds at each. */
const PARTS = 12;
const KINDS = 2;
const DEEPEST = 6;

/** A part of a value to give another kind. */
export interface Swap {
  readonly path: Path;
  readonly kind: string;
}

/** One step into a value as a reader finds it: `.price`, or `[]` for each element of a list, a set or a dict. */
export const stepText = (name: string | null): string =>
  name === null ? "[]" : `.${/^\w+$/u.test(name) ? name : JSON.stringify(name)}`;

function partsOf(value: Value): readonly (readonly [string | null, Value])[] {
  if (typeof value !== "object" || value === null) return [];
  switch (value.kind) {
    case "list":
    case "set":
      return value.items.map((item) => [null, item]);
    case "dict":
      return value.entries.map((entry) => [null, entry.value]);
    case "object":
      return value.properties.map((each) => [each.name, each.value]);
    default:
      return [];
  }
}

/**
 * What to try with `value`: each of its parts, all elements of a list as one, with a kind that it does not have now and
 * that `takes` says can come there.
 */
export function swapsOf(value: Value, takes: (path: Path, kind: string) => boolean): Swap[] {
  const kinds = new Map<string, { readonly path: Path; readonly now: Set<string> }>();
  const walk = (at: Value, path: Path): void => {
    const key = JSON.stringify(path);
    let part = kinds.get(key);
    if (part === undefined) {
      if (kinds.size === PARTS) return;
      kinds.set(key, (part = { path, now: new Set() }));
    }
    part.now.add(typeof at);
    if (path.length < DEEPEST)
      for (const [step, below] of partsOf(at)) walk(below, [...path, step]);
  };
  walk(value, []);
  return [...kinds.values()].flatMap(({ path, now }) =>
    [...OTHER.keys()]
      .filter((kind) => !now.has(kind) && takes(path, kind))
      .slice(0, KINDS)
      .map((kind) => ({ path, kind })),
  );
}

/** `value` with `swap` made in it, and all else as it was. */
export function swapped(value: Value, { path, kind }: Swap): Value {
  const [step, ...rest] = path;
  if (step === undefined) return OTHER.get(kind)!;
  if (typeof value !== "object" || value === null) return value;
  const next = (part: Value): Value => swapped(part, { path: rest, kind });
  if (value.kind === "list" && step === null) return { ...value, items: value.items.map(next) };
  if (value.kind === "set" && step === null) {
    // A set holds each value once, and its elements can have become the same one.
    const items = new Map(value.items.map(next).map((item) => [JSON.stringify(item), item]));
    return { ...value, items: [...items.values()] };
  }
  if (value.kind === "dict" && step === null)
    return {
      ...value,
      entries: value.entries.map((each) => ({ ...each, value: next(each.value) })),
    };
  if (value.kind === "object" && step !== null)
    return {
      ...value,
      properties: value.properties.map((each) =>
        each.name === step ? { ...each, value: next(each.value) } : each,
      ),
    };
  return value;
}
