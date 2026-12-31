import { isRecord } from "../values/records.js";

// The JSON data a table brings beside its module: one description of each part gives its type and its check.

/** Whether the data has a thing of this kind that `number` names: the rows a list has. */
export type Named = (kind: string, number: number) => boolean;

/** What a part of the data has to be. `Value` is its type, which only the compiler sees. */
export interface Part<Value> {
  /**
   * What is wrong with `value`, where it stands first (`.files[2].path must be a text`), or `null` where it fits; `named`
   * is of the data it stands in.
   */
  readonly fault: (value: unknown, named: Named) => string | null;
  readonly describes?: Value;
}

export type ValueOf<P> = P extends Part<infer Value> ? Value : never;

export type Fields = Readonly<Record<string, Part<unknown>>>;
type OptionalNames<F> = {
  [K in keyof F]: F[K] extends { readonly absent: true } ? K : never;
}[keyof F];
/** The record that has these fields, each but those of an `optional` part. */
export type Fielded<F> = { readonly [K in Exclude<keyof F, OptionalNames<F>>]: ValueOf<F[K]> } & {
  readonly [K in OptionalNames<F>]?: ValueOf<F[K]>;
};

function leaf<Value>(fits: (value: unknown) => boolean, wanted: string): Part<Value> {
  const fault = ` must be ${wanted}`;
  return { fault: (value) => (fits(value) ? null : fault) };
}

/** A whole number from 0. */
export const whole = leaf<number>(isWhole, "a whole number from 0");

function isWhole(value: unknown): value is number {
  return Number.isSafeInteger(value) && Number(value) >= 0;
}

/** The number of a thing of this kind that the data has (`Named`). */
export function numberOf(kind: string): Part<number> {
  const fault = ` names no ${kind}`;
  return { fault: (value, named) => (isWhole(value) && named(kind, value) ? null : fault) };
}

export const text = leaf<string>((value) => typeof value === "string", "a text");
export const flag = leaf<boolean>((value) => typeof value === "boolean", "true or false");

/** This one value. */
export function exactly<Value extends string | number | boolean>(value: Value): Part<Value> {
  return leaf((given) => given === value, String(value));
}

export function oneOf<Name extends string>(...names: readonly Name[]): Part<Name> {
  const known = new Set<unknown>(names);
  return leaf((value) => known.has(value), `one of ${names.join(", ")}`);
}

export function nullable<Value>(part: Part<Value>): Part<Value | null> {
  return { fault: (value, named) => (value === null ? null : part.fault(value, named)) };
}

/** A field that its record may leave out. */
export function optional<Value>(part: Part<Value>): Part<Value> & { readonly absent: true } {
  return { fault: part.fault, absent: true };
}

export function list<Value>(item: Part<Value>): Part<readonly Value[]> {
  return {
    fault: (value, named) => {
      if (!Array.isArray(value)) return " must be a list";
      for (let at = 0; at < value.length; at += 1) {
        const fault = item.fault(value[at], named);
        if (fault !== null) return `[${at}]${fault}`;
      }
      return null;
    },
  };
}

/** A list of these two. */
export function pair<First, Second>(
  first: Part<First>,
  second: Part<Second>,
): Part<readonly [First, Second]> {
  return {
    fault: (value, named) => {
      if (!Array.isArray(value) || value.length !== 2) return " must be a list of two";
      const fault = first.fault(value[0], named);
      if (fault !== null) return `[0]${fault}`;
      const other = second.fault(value[1], named);
      return other === null ? null : `[1]${other}`;
    },
  };
}

/** `part`, of which `holds` has to be true as well. */
export function such<Value>(
  part: Part<Value>,
  holds: (value: Value) => boolean,
  wanted: string,
): Part<Value> {
  return {
    fault: (value, named) => {
      const fault = part.fault(value, named);
      if (fault !== null) return fault;
      // EVIDENCE: validation: `part` found no fault in the value just above.
      return holds(value as Value) ? null : ` ${wanted}`;
    },
  };
}

/** A list with an item. */
export function filled<Value>(item: Part<Value>): Part<readonly Value[]> {
  return such(list(item), ({ length }) => length > 0, "must have an item");
}

/** `rows`, each of which follows the one before it, as `follows` says of the two. */
export function ordered<Item>(
  rows: Part<readonly Item[]>,
  follows: (item: Item, before: Item) => boolean,
  wanted: string,
): Part<readonly Item[]> {
  return {
    fault: (value, named) => {
      const fault = rows.fault(value, named);
      if (fault !== null) return fault;
      // EVIDENCE: validation: `rows` found no fault in the value just above.
      const items = value as readonly Item[];
      for (let at = 1; at < items.length; at += 1)
        if (!follows(items[at]!, items[at - 1]!)) return `[${at}] ${wanted}`;
      return null;
    },
  };
}

/** A list of numbers, each above the one before it. */
export function ascending(item: Part<number>): Part<readonly number[]> {
  return ordered(list(item), (each, before) => each > before, "must be above the one before it");
}

/** `rows`, of which no two have one `keyOf`, in an order that means something. */
export function distinct<Item>(
  rows: Part<readonly Item[]>,
  keyOf: (item: Item) => string | number,
): Part<readonly Item[]> {
  return {
    fault: (value, named) => {
      const fault = rows.fault(value, named);
      if (fault !== null) return fault;
      const known = new Set<string | number>();
      // EVIDENCE: validation: `rows` found no fault in the value just above.
      for (const [at, item] of (value as readonly Item[]).entries()) {
        const key = keyOf(item);
        if (known.has(key)) return `[${at}] repeats one before it`;
        known.add(key);
      }
      return null;
    },
  };
}

/** A record with exactly these fields, but that it may leave out an `optional` one. */
export function record<F extends Fields>(fields: F): Part<Fielded<F>> {
  const [names, more]: [string[], string[]] = [[], []];
  for (const [name, part] of Object.entries(fields)) ("absent" in part ? more : names).push(name);
  const parts = names.map((name) => fields[name]!);
  return {
    fault: (value, named) => {
      if (!isRecord(value)) return " must be a record";
      for (let at = 0; at < names.length; at += 1) {
        const name = names[at]!;
        const given = value[name];
        if (given === undefined) return `.${name} is missing`;
        const fault = parts[at]!.fault(given, named);
        if (fault !== null) return `.${name}${fault}`;
      }
      let known = names.length;
      for (const name of more) {
        if (!Object.hasOwn(value, name)) continue;
        const fault = fields[name]!.fault(value[name], named);
        if (fault !== null) return `.${name}${fault}`;
        known += 1;
      }
      // Counted, not listed: a load checks some hundred thousand records, and a list of each one's names is half its time.
      let count = 0;
      for (const _ in value) count += 1;
      if (count === known) return null;
      const unknown = Object.keys(value).find(
        (name) => !names.includes(name) && !more.includes(name),
      );
      return `.${unknown!} has no meaning here`;
    },
  };
}

/** A record of one of these kinds, which its `kind` names, with exactly that kind's fields. */
export function kinds<V extends Readonly<Record<string, Fields>>>(
  each: V,
): Part<{ readonly [K in keyof V]: { readonly kind: K } & Fielded<V[K]> }[keyof V]> {
  const kind = oneOf(...Object.keys(each));
  const parts = new Map(
    Object.entries(each).map(([name, fields]) => [name, record({ kind, ...fields })]),
  );
  return {
    fault: (value, named) => {
      if (!isRecord(value)) return " must be a record";
      const part = typeof value.kind === "string" ? parts.get(value.kind) : undefined;
      return part === undefined
        ? `.kind${kind.fault(value.kind, named)!}`
        : part.fault(value, named);
    },
  };
}
