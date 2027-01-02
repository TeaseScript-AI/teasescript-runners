/**
 * The one kind of each place (ADR 0044, rules 1, 1b, 7 and 10). A place is a variable, and in it the fields of an
 * object, the items of a list and the values of a dict, each by its path: `bag`, `bag[]`, `room.names[]`. The store
 * that stands first in the text and says a kind decides. Where the text shows the kind of what is stored, the store
 * counts also where it never runs; any other store counts with what the plays bring there.
 */
import type { TypeAnnotation } from "../../../../src/ast.js";
import type { ValueKind } from "../../../../src/values/value-kinds.js";
import { kindOf, type Value } from "./values.js";
import { elementOf, fits } from "./written.js";

/** A whole number and another one are one kind here (rule 1b). */
export type PlaceKind = Exclude<ValueKind, "integer" | "null">;
/** Where a store stands in the text of the project; of two values that one store takes, where each comes from. */
export interface Position {
  readonly file: number;
  readonly offset: number;
  readonly line: number;
  readonly from?: number;
}
export interface Store {
  readonly at: Position;
  readonly kind: PlaceKind;
  /** Whether it came there only with a value from outside that is not the script's own default. */
  readonly isOutside: boolean;
  /** Whether only a play that no answer brings came to this store with it. */
  readonly isForced?: boolean;
  /** Of a store that the text shows in a function: whether a test on a kind keeps some calls from it (rule 6). */
  readonly isTested?: boolean;
}
const placeKindOf = (value: Value): PlaceKind | null => {
  const kind = kindOf(value);
  return kind === "null" ? null : kind === "integer" ? "number" : kind;
};
export const isBefore = (one: Position, other: Position): boolean =>
  one.file !== other.file
    ? one.file < other.file
    : one.offset !== other.offset
      ? one.offset < other.offset
      : (one.from ?? 0) < (other.from ?? 0);

/** What stands in a value, each part by its path. */
export function* partsOf(value: Value, path = ""): Generator<readonly [string, PlaceKind]> {
  const kind = placeKindOf(value);
  if (kind === null) return;
  yield [path, kind];
  if (typeof value !== "object" || value === null) return;
  if (value.kind === "list" || value.kind === "set")
    for (const item of value.items) yield* partsOf(item, path + STEP[value.kind]);
  else if (value.kind === "dict")
    for (const item of value.entries.values()) yield* partsOf(item, path + STEP.dict);
  else if (value.kind === "object")
    for (const [name, field] of value.fields) yield* partsOf(field, `${path}.${name}`);
}
export const STEP = { list: "[]", set: "<>", dict: "{}" } as const;

/** The written type that holds at a path below a written type; `any` where the creator left open what stands there. */
export function writtenAt(
  type: TypeAnnotation | null,
  path: string,
): TypeAnnotation | "any" | null {
  let own = type;
  for (const step of path.match(/\[\]|<>|\{\}|\.[^.[<{]+/gu) ?? []) {
    if (own === null) return null;
    if (step.startsWith(".")) return null;
    const inner = elementOf(own);
    if (inner === null) return "any";
    own = inner;
  }
  return own;
}

export interface Misfit {
  /** The first store of the place, or null where a written type decides. */
  readonly decidedAt: Position | null;
  readonly kind: PlaceKind | null;
}
/** The places that the value of a store is read from, and what these were filled from, up to a settled one. */
export type SourcesOf = (at: Position, isSettled: (id: string) => boolean) => ReadonlySet<string>;
/** `waiting`: two kinds come, and what comes first hangs on another place that waits too. */
type Settled = Store | "open" | "waiting";

/** What the plays of one round brought to each place, and what the rounds before it settled. */
export class Places {
  readonly #byText: ReadonlyMap<string, readonly Store[]>;
  readonly #sourcesOf: SourcesOf;
  #settled = new Map<string, Settled>();
  /** The places that two kinds came to, once settled: what a later round brings there changes nothing. */
  readonly #pinned = new Map<string, Settled>();
  /** Of these, the ones of a circle, whose kind is a guess until a round without a waiting place shows that it holds. */
  readonly #guessed = new Set<string>();
  #brought = new Map<string, Map<string, Store>>();
  /** The stores, each in its kind of call, that a play came to which can happen. */
  #played = new Set<string>();
  /** The same with the plays that no answer brings. */
  #came = new Set<string>();

  /** `byText`: the stores whose kind the text shows, by the place without its kind of call. */
  constructor(byText: ReadonlyMap<string, readonly Store[]>, sourcesOf: SourcesOf) {
    this.#byText = byText;
    this.#sourcesOf = sourcesOf;
  }

  /** Writes down what a store brings. */
  bring(
    place: PlaceName,
    path: string,
    value: Value,
    at: Position,
    { isOutside, isForced }: { readonly isOutside: boolean; readonly isForced: boolean },
  ): void {
    if (!isForced) this.#played.add(storeKey(place, at));
    this.#came.add(storeKey(place, at));
    for (const [inner, kind] of partsOf(value, path)) {
      const key = keyOf(place, inner);
      const own = this.#brought.get(key) ?? new Map<string, Store>();
      this.#brought.set(key, own);
      const store = `${storeKey(place, at)}:${at.from ?? ""}:${kind}:${String(isForced)}`;
      const known = own.get(store);
      if (known === undefined || (known.isOutside && !isOutside))
        own.set(store, { at, kind, isOutside, isForced });
    }
  }

  /**
   * What is wrong with a value at a place, where `standing` is what the variable holds now. Only a place whose kind
   * nobody can tell asks for that, so once it is emptied it takes another kind (reading 14 of #7927, comment 208662;
   * with the owner as a question since 2 January 2027).
   */
  misfit(
    place: PlaceName,
    path: string,
    value: Value,
    written: TypeAnnotation | null,
    standing: Value,
  ): Misfit | null {
    const type = writtenAt(written, path);
    if (type === "any") return null;
    if (type !== null && !fits(value, type)) return { decidedAt: null, kind: null };
    for (const [inner, kind] of partsOf(value, path)) {
      if (type !== null && writtenAt(written, inner) !== null) continue;
      const settled = this.#settled.get(keyOf(place, inner)) ?? this.#textFirst(place, inner);
      if (settled === undefined || settled === "waiting") continue;
      if (settled === "open") {
        const own = [...partsOf(standing)].find(([at]) => at === inner)?.[1];
        if (own !== undefined && own !== kind) return { decidedAt: null, kind: own };
      } else if (settled.kind !== kind) return { decidedAt: settled.at, kind: settled.kind };
    }
    return null;
  }
  #textFirst = ({ id, call }: PlaceName, path: string): Store | undefined =>
    this.#byText.get(id + path)?.find(({ isTested }) => call === "" || isTested !== true);

  /** Settles each place on what this round brought. Gives whether anything changed. */
  settle(): boolean {
    const settled = new Map<string, Settled>();
    const split = new Map<string, readonly Store[]>();
    const other = new Map<string, Settled>();
    for (const [key, brought] of this.#brought) {
      const [id, path, call] = partsOfKey(key);
      // (what a copy holds is what really stands in its source at that line, so a play that no answer brings says it
      // only of a store that no other play comes to: readings 1 and 6 of #7927)
      const own = [...brought.values()].filter(
        ({ at, isForced }) =>
          isForced !== true || path === "" || !this.#played.has(storeKey({ id, call }, at)),
      );
      const shown = (this.#byText.get(id + path) ?? []).filter(
        ({ at, isTested }) =>
          call === "" || isTested !== true || this.#came.has(storeKey({ id, call }, at)),
      );
      const stores = [...own, ...shown].toSorted((one, other) =>
        isBefore(one.at, other.at) ? -1 : isBefore(other.at, one.at) ? 1 : 0,
      );
      const [first] = stores;
      if (first === undefined) continue;
      const pinned = this.#pinned.get(key);
      if (pinned !== undefined) {
        settled.set(key, pinned);
        if (this.#guessed.has(key) && sayOfKind(pinned) !== first.kind)
          other.set(key, settledOn(stores));
      } else if (stores.every(({ kind }) => kind === first.kind)) settled.set(key, first);
      else split.set(key, stores);
    }
    if (split.size === 0) {
      for (const [key, own] of other) {
        settled.set(key, own);
        this.#pinned.set(key, own);
      }
      this.#guessed.clear();
    }
    for (const [key, own] of this.#untied(split)) {
      settled.set(key, own);
      if (own !== "waiting") this.#pinned.set(key, own);
    }
    const isSame =
      settled.size === this.#settled.size &&
      [...settled].every(([key, own]) => sayOf(own) === sayOf(this.#settled.get(key)));
    this.#settled = settled;
    this.#brought = new Map();
    this.#played = new Set();
    this.#came = new Set();
    return !isSame;
  }
  /**
   * The places to which two kinds came. Their first store decides, once what it copies from is settled itself. Where
   * each of them waits for another one, the known store that stands first in the text settles its own.
   */
  #untied(split: ReadonlyMap<string, readonly Store[]>): ReadonlyMap<string, Settled> {
    const open = new Set([...split.keys()].map((key) => partsOfKey(key)[0]));
    const pinned = new Set([...this.#pinned.keys()].map((key) => partsOfKey(key)[0]));
    const isSettled = (id: string): boolean => pinned.has(id) && !open.has(id);
    const isShown = (key: string, { at }: Store): boolean => {
      const [id, path] = partsOfKey(key);
      return (this.#byText.get(id + path) ?? []).some((own) => own.at.offset === at.offset);
    };
    const untied = new Map<string, Settled>();
    for (const [key, stores] of split) {
      const { at } = stores[0]!;
      const isWaiting =
        !isShown(key, stores[0]!) &&
        [...this.#sourcesOf(at, isSettled)].some((id) => open.has(id) && id !== partsOfKey(key)[0]);
      untied.set(key, isWaiting ? "waiting" : settledOn(stores));
    }
    if ([...untied.values()].some((own) => own !== "waiting")) return untied;
    let next: readonly [string, Store] | null = null;
    for (const [key, stores] of split)
      for (const own of stores)
        if (isShown(key, own) && (next === null || isBefore(own.at, next[1].at))) next = [key, own];
    for (const [key, [own]] of next === null ? split : [])
      if (next === null || isBefore(own!.at, next[1].at)) next = [key, own!];
    if (next !== null) {
      untied.set(...next);
      this.#guessed.add(next[0]);
    }
    return untied;
  }

  /** The kinds of the places of a variable, by its path, for whoever holds them against a written answer. */
  kindsOf(id: string): ReadonlyMap<string, PlaceKind | "open"> {
    const own = new Map<string, PlaceKind | "open">();
    for (const [key, settled] of this.#settled) {
      const [of, path] = partsOfKey(key);
      if (of === id && settled !== "waiting")
        own.set(path, settled === "open" ? settled : settled.kind);
    }
    return own;
  }
}
/** A place by the variable it starts at, and the kind of call it is made in, or "" outside every function. */
export interface PlaceName {
  readonly id: string;
  readonly call: string;
}
const keyOf = ({ id, call }: PlaceName, path: string): string => `${id}\n${call}\n${path}`;
const storeKey = ({ id, call }: PlaceName, { file, offset }: Position): string =>
  `${id} ${call} ${file}:${offset}`;
export const sourceKey = ({ file, offset }: Position): string => `${file}:${offset}`;
const partsOfKey = (key: string): readonly [id: string, path: string, call: string] => {
  const [id = "", call = "", path = ""] = key.split("\n");
  return [id, path, call];
};
const sayOfKind = (settled: Settled): string =>
  typeof settled === "string" ? settled : settled.kind;
const sayOf = (settled: Settled | undefined): string =>
  settled === undefined || typeof settled === "string"
    ? String(settled)
    : `${settled.kind} ${settled.at.file}:${settled.at.offset}`;

/**
 * The first store decides. Where that is one that only a value from outside brings, and another kind comes too, nobody
 * can tell which kind the place has (reading 2 of #7927): `open`.
 */
const settledOn = ([own]: readonly Store[]): Settled => (own!.isOutside ? "open" : own!);
