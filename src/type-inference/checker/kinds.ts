/**
 * What a value may be: a set of sides, such as `null`, text, or a list of whole numbers. Each set is made once in its
 * table, so two sets are the same exactly where they are one object, and every answer about one is worked out once.
 */
import type { ValueKind } from "../../values/value-kinds.js";
import type { Allowed } from "./allowed.js";

/** Every kind of value of the language has its side, but for the collections, which have what is in them. */
export type PlainSide =
  | Exclude<ValueKind, "number" | Shape>
  /** A number that surely has decimals, and one that may be whole: out of a sum, or written as `number`. */
  | "fraction"
  | "calculated"
  /** What nobody knows, and what comes from a save, JSON, the host or a library. */
  | "unknown"
  | "outside";
/** Each with its place in a set. */
const PLACES: Readonly<Record<PlainSide, number>> = {
  null: 0,
  boolean: 1,
  integer: 2,
  fraction: 3,
  calculated: 4,
  string: 5,
  duration: 6,
  calendarDuration: 7,
  angle: 8,
  date: 9,
  time: 10,
  datetime: 11,
  absoluteDateTime: 12,
  script: 13,
  regex: 14,
  range: 15,
  object: 16,
  speaker: 17,
  timer: 18,
  media: 19,
  camera: 20,
  permanentButton: 21,
  messageHandle: 22,
  unknown: 23,
  outside: 24,
};
// EVIDENCE: invariant: the record above has these keys and no others.
export const PLAIN_SIDES = Object.keys(PLACES) as readonly PlainSide[];
export const SHAPES = ["list", "set", "dict"] as const;
export type Shape = (typeof SHAPES)[number];

/** One kind of collection: its shape with what its items, or the values of a dict, may be. */
export interface Collection {
  readonly shape: Shape;
  readonly items: Kinds;
  /** 1 for a collection of plain values, one more for each collection in it. */
  readonly depth: number;
  /** In the order in which the table met them. */
  readonly number: number;
}

const bitsOf = (sides: readonly PlainSide[]): number =>
  sides.reduce((all, side) => all | (1 << PLACES[side]), 0);

export const NUMBERS = ["integer", "fraction", "calculated"] as const;
export const OPEN = ["unknown", "outside"] as const;
const NUMBER_BITS = bitsOf(NUMBERS);
const OPEN_BITS = bitsOf(OPEN);
const SILENT_BITS = OPEN_BITS | bitsOf(["null"]);

/** How deep a collection may nest where it is written or stored (`compiler.checker-kind-nesting`). */
const DEEPEST = 255;

export class Kinds {
  /** The same sides one by one, in the order of their making. */
  #each: readonly Kinds[] | null = null;
  #items: Kinds | null = null;
  #says: boolean | null = null;
  readonly #with = new Map<Kinds, Kinds>();

  /** Only the table makes one. `number`: in the order of their making, which hangs on the order of the work. */
  constructor(
    readonly table: KindTable,
    readonly number: number,
    private readonly bits: number,
    readonly collections: readonly Collection[],
  ) {}

  get isEmpty(): boolean {
    return this.bits === 0 && this.collections.length === 0;
  }
  /** Whether one of these sides is among them. */
  has(...sides: readonly PlainSide[]): boolean {
    return (this.bits & bitsOf(sides)) !== 0;
  }
  get isOpen(): boolean {
    return (this.bits & OPEN_BITS) !== 0;
  }
  get hasNumber(): boolean {
    return (this.bits & NUMBER_BITS) !== 0;
  }
  hasShape(shape: Shape): boolean {
    return this.collections.some((each) => each.shape === shape);
  }
  get isOne(): boolean {
    return this.each.length === 1;
  }
  get plain(): readonly PlainSide[] {
    return PLAIN_SIDES.filter((side) => (this.bits & (1 << PLACES[side])) !== 0);
  }

  or(other: Kinds): Kinds {
    if (other === this || other.isEmpty) return this;
    if (this.isEmpty) return other;
    let made = this.#with.get(other);
    if (made === undefined) {
      made = this.table.set(this.bits | other.bits, [
        ...new Set([...this.collections, ...other.collections]),
      ]);
      this.#with.set(other, made);
    }
    return made;
  }
  and(other: Kinds): Kinds {
    if (other === this) return this;
    return this.table.set(
      this.bits & other.bits,
      this.collections.filter((each) => other.collections.includes(each)),
    );
  }
  without(other: Kinds): Kinds {
    if (other === this) return this.table.none;
    return this.table.set(
      this.bits & ~other.bits,
      this.collections.filter((each) => !other.collections.includes(each)),
    );
  }
  drop(...sides: readonly PlainSide[]): Kinds {
    return this.table.set(this.bits & ~bitsOf(sides), this.collections);
  }
  only(...sides: readonly PlainSide[]): Kinds {
    return this.table.set(this.bits & bitsOf(sides), []);
  }
  /** The collections among them alone. */
  get lists(): Kinds {
    return this.table.set(0, this.collections);
  }
  /** What a place or a test lets through. Of what nobody knew, a test on the kind says which it is. */
  allowed(by: Allowed): Kinds {
    const left = this.table.set(
      bitsOf(this.plain.filter((side) => by.takes(side))),
      this.collections.filter((each) => by.takes(each)),
    );
    return by.tells !== null && left.isOpen ? left.known.or(by.tells) : left;
  }
  includes(other: Kinds): boolean {
    return this.or(other) === this;
  }

  /** Each side as a set of its own. */
  get each(): readonly Kinds[] {
    return (this.#each ??= [
      ...this.plain.map((side) => this.table.of(side)),
      ...this.collections.map((each) => this.table.set(0, [each])),
    ]);
  }
  /** What the items of the collections may be. Of what nobody knows, nobody knows what is in it. */
  get items(): Kinds {
    if (this.#items !== null) return this.#items;
    let all = this.table.set(this.bits & OPEN_BITS, []);
    if (this.has("object")) all = all.or(this.table.of("unknown"));
    if (this.has("range")) all = all.or(this.table.of("integer"));
    for (const { items } of this.collections) all = all.or(items);
    return (this.#items = all);
  }
  /** A collection of these items. */
  in(shape: Shape): Kinds {
    return this.table.collection(shape, this);
  }
  /** The same collections with nothing in them. */
  get emptied(): Kinds {
    return this.collections.reduce(
      (all, { shape }) => all.or(this.table.none.in(shape)),
      this.table.none,
    );
  }
  /** Without what nobody knows, at any depth: a list of which nothing is known stays a list. */
  // DEPTH: the nesting of a kind, which `DEEPEST` bounds.
  get knownInside(): Kinds {
    if (!this.isOpenInside) return this;
    return this.collections.reduce(
      (all, { shape, items }) => all.or(items.knownInside.in(shape)),
      this.without(this.lists).known,
    );
  }

  /** Whether they say a kind, at any depth: `null`, an empty list and what nobody knows say none (ADR 0044, rule 10). */
  get says(): boolean {
    return (this.#says ??=
      (this.bits & ~SILENT_BITS) !== 0 || this.collections.some(({ items }) => items.says));
  }
  /** Whether a store of them says something of its place: a kind, or that a collection stands here. */
  get speaks(): boolean {
    return this.collections.length > 0 || this.says;
  }
  /** The sides that say a kind, without what nobody knows at the top. */
  get known(): Kinds {
    return this.drop(...OPEN);
  }
  /** Whether nobody knows something in them, at any depth. */
  get isOpenInside(): boolean {
    return this.isOpen || this.collections.some(({ items }) => items.isOpenInside);
  }
}

/** The sets of one script. */
export class KindTable {
  readonly #sets = new Map<string, Kinds>();
  readonly #collections = new Map<Kinds, Map<Shape, Kinds>>();
  readonly #cut = new Map<Kinds, Map<number, Kinds>>();
  #count = 0;
  readonly none = this.set(0, []);

  /** For `Kinds` alone. */
  set(bits: number, collections: readonly Collection[]): Kinds {
    const sorted =
      collections.length < 2
        ? collections
        : [...collections].sort((left, right) => left.number - right.number);
    const key = `${bits} ${sorted.map(({ number }) => number).join()}`;
    let own = this.#sets.get(key);
    if (own === undefined)
      this.#sets.set(key, (own = new Kinds(this, this.#sets.size, bits, sorted)));
    return own;
  }
  of(...sides: readonly PlainSide[]): Kinds {
    return this.set(bitsOf(sides), []);
  }
  /** What lies deeper than the limit nobody knows. */
  collection(shape: Shape, items: Kinds): Kinds {
    let own = this.#collections.get(items);
    if (own === undefined) this.#collections.set(items, (own = new Map()));
    let made = own.get(shape);
    if (made === undefined) {
      const depth = 1 + depthOf(items);
      made =
        depth > DEEPEST
          ? this.collection(shape, this.of("unknown"))
          : this.set(0, [{ shape, items, depth, number: this.#count++ }]);
      own.set(shape, made);
    }
    return made;
  }
  /** The same kinds with nothing known of what lies deeper than `depth` collections. */
  cut(kinds: Kinds, depth: number): Kinds {
    if (depthOf(kinds) <= depth) return kinds;
    let own = this.#cut.get(kinds);
    if (own === undefined) this.#cut.set(kinds, (own = new Map()));
    let made = own.get(depth);
    if (made === undefined) {
      made = kinds.without(kinds.lists);
      // DEPTH: `depth` levels at most.
      for (const { shape, items } of kinds.collections)
        made = made.or((depth === 1 ? this.of("unknown") : this.cut(items, depth - 1)).in(shape));
      own.set(depth, made);
    }
    return made;
  }
}
const depthOf = ({ collections }: Kinds): number =>
  collections.reduce((most, { depth }) => Math.max(most, depth), 0);
