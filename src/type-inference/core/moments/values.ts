import type { ValueKind } from "../../../values/value-kinds.js";
import { type Allowed, FRACTION, kindBits, KINDS, NULL, WHOLE } from "../narrowing/kind-bits.js";
import { drop, find, type Held, keep, type Memory, type Merge, type Tree, Trees } from "./maps.js";
import { type PairMemory, Pairs } from "./pairs.js";
import { Numbers, PLACES, Places } from "./places.js";
import { type Askers, Records, type Stores } from "./records.js";

/*
 * What a value may be, as the moment table's walk holds it: the kinds it may be of, and in a word of their own the marks
 * that say how that is known. A value never changes and there is one object per content, so a copy is a pointer.
 */

/** How a value is known, as bits beside its kinds. */
export type Marks = number;
/** Nothing is known of it; it has no kinds and no parts, and what is made of it is not known either. */
export const UNKNOWN: Marks = 1 << 0;
/** Beside its kinds it may be data from outside, of any kind, which decides none (V30 §12). */
export const OUTSIDE: Marks = 1 << 1;
/** An object that may have properties beside its parts, of which nothing is known. */
export const PARTIAL: Marks = 1 << 2;
/** The value of a written union, of which a copy takes the kinds it has at that moment (V30 §12). */
export const UNION: Marks = 1 << 3;
/** A copy of a written union's value that was of several kinds: it decides none of them. */
export const UNSETTLED: Marks = 1 << 4;
/** A body found it so when it began and has not tested it, so a use there may meet a `null` its place may hold (V30 §13). */
export const UNASKED: Marks = 1 << 5;
/**
 * What its place ever took, read where this moment is not known. In the record of a place (`Places`): what one of the parts
 * that share its name took and another did not, so that by that name it is known of neither (`Values.tellApart`).
 */
export const SUMMED: Marks = 1 << 6;
/** A test proved its number whole, whatever its place may hold. */
const PROVED: Marks = 1 << 7;
/** No value passes the test before it: it is what the code there is written for, and brings nothing to a place. */
export const UNMET: Marks = 1 << 8;

/** A type of several collection types, whose elements stand joined in it: no failed test for it rules a collection out. */
export const SEVERAL: Marks = 1 << 9;

/**
 * A part that a growing store put in (`Values.put`): below it stands, beside its own parts, what the stores that signed it
 * (`Value.by`) ever put in. Only a part has the mark, never a value that is read (`Values.whole`).
 */
export const GROWN: Marks = 1 << 10;
/** A grown part of a value of a place whose type is not known: what stands below it is read as such a value's too. */
export const UNTYPED: Marks = 1 << 11;

export const LIST = kindBits("list");
export const SET = kindBits("set");
export const DICT = kindBits("dict");
export const OBJECT = kindBits("object");
export const COLLECTIONS = LIST | SET | DICT;
/** What stands deeper than this in what the script writes out is not known. What it builds ends elsewhere (`Values.put`). */
export const DEEPEST = 14;

export interface Value extends Held {
  readonly kinds: Allowed;
  readonly marks: Marks;
  /** The join of its elements, those it lost included; `null` where it had none. */
  readonly element: Value | null;
  /** An object's properties by their names' numbers. */
  readonly parts: Tree<Value> | null;
  /** A list's elements by position, where `length` is known. */
  readonly cells: Tree<Value> | null;
  /** A list's length where every way gives it the same; -1 where not. */
  readonly length: number;
  /**
   * The steps that made it as it stands in another value (`Values.put`, `Values.remade`), and the place whose type fills
   * it (`PLACES`), but for one with nothing below it.
   */
  readonly by: Stores | null;
  /** The places by whose types a part with `by` was read: what stands below it is as wide as they say (`Values.whole`). */
  readonly as: Stores | null;
}

declare const STANDS_BELOW: unique symbol;
/** What was read of a value that stands below another, which may go back to its level (`Values.level`). */
export type Below = Value & { readonly [STANDS_BELOW]: true };
declare const MAY_STAND_BELOW: unique symbol;
/**
 * A value that may be put below another. What the script holds is a `Value`, and only `Values.put` makes one of these of
 * it: a store or a form of literal that does without does not compile, so none can make a value grow unseen.
 */
export type Part = Below & { readonly [MAY_STAND_BELOW]: true };

/** The value kinds of `kinds`, a number that may be whole and not as `number`. */
export function kindsIn(kinds: Allowed): ValueKind[] {
  return KINDS.filter((kind, at) =>
    kind === "integer" ? (kinds & (WHOLE | FRACTION)) === WHOLE : (kinds & (1 << at)) !== 0,
  );
}

/** Whether `kinds` holds two kinds or more beside `null`. */
const several = (kinds: Allowed): boolean => {
  const own = (kinds & FRACTION) === 0 ? kinds & ~NULL : kinds & ~(NULL | WHOLE);
  return (own & (own - 1)) !== 0;
};

/** What stands at a store's number in a map of stores, and at the two below. */
const SIGNED: Held = { id: 0, depth: 0 };
/** Among the stores of a part: on another way it is there by none of them. */
const NO_STORE = 1 << 30;
/** Among the stores in a value: a collection stands in it whose elements may come by its place's type (`awaits`). */
const EMPTY = NO_STORE + 1;

/** Whether it is a collection that has no elements, or one of no kind. */
const isEmpty = ({ kinds, marks, element }: Value): boolean =>
  (kinds & COLLECTIONS) !== 0 && (element === null ? (marks & GROWN) === 0 : element.kinds === 0);

/**
 * Whether a collection's elements are still to come by its place's, `type`: it has none, or one of no kind with something
 * below it, which is what a store below an element left that was not there. That one is an object or a collection by then,
 * so a type of others says nothing of it.
 */
const awaits = ({ element }: Value, type: Value): boolean => {
  if (element === null) return true;
  if (element.kinds !== 0 || (element.marks & OUTSIDE) !== 0) return false;
  const shape =
    (element.parts === null ? 0 : OBJECT) | (element.element === null ? 0 : COLLECTIONS);
  return shape !== 0 && (type.kinds & ~(shape | NULL)) === 0;
};

/** The fields of a value, but what is worked out from them. */
type Made = Partial<Omit<Value, "id" | "depth">>;
/** Those that code outside this file gives one, `V` as it stands below it. */
type Given<V> = Pick<Made, "marks" | "length"> & {
  readonly element?: V | null;
  readonly parts?: null;
};
type Known<T> = Map<number, T>;
/** What one relation of a value to a type gives, over each level both have, by the two. */
interface Levels {
  readonly known: PairMemory<Value>;
  readonly parts: Merge<Value>;
  readonly cells: PairMemory<Tree<Value> | null>;
}
/** `right`: what comes of a part that the type alone has. */
const levels = (
  both: (value: Value, type: Value, name: number) => Value,
  right: Merge<Value>["right"],
  memory: <T>() => PairMemory<T>,
): Levels => ({
  known: memory(),
  parts: { left: keep, right, both, same: keep, known: memory() },
  cells: memory(),
});
/** What a place's type makes of a value, and whether all that stands counts by then (`Values.countAll`). */
interface Round {
  readonly allCounts: boolean;
  /** By the place that the type stands at; 0 where that makes no difference. */
  readonly reads: Known<Levels>;
  readonly untyped: Known<Value>;
  readonly untypedMaps: Known<Tree<Value> | null>;
}
const round = (allCounts: boolean): Round => ({
  allCounts,
  reads: new Map(),
  untyped: new Map(),
  untypedMaps: new Map(),
});
/** A change of each level of a value: the marks it takes away and adds, and whether list positions stay. */
interface Relabel {
  readonly marks: (value: Value) => Marks;
  readonly cells: boolean;
  readonly known: Known<Value>;
  readonly maps: Known<Tree<Value> | null>;
}

const relabel = (marks: (value: Value) => Marks, cells = true): Relabel => ({
  marks,
  cells,
  known: new Map(),
  maps: new Map(),
});

/** Below a place: the elements, where a property stands by its number. */
const ELEMENTS = -1;

/** Of a part of which nothing below is at hand. */
const NONE = { element: null, parts: null, cells: null, length: -1 };

export class Values {
  #made: number;
  readonly #values = new Map<string, Value>();
  /** The number of each property name met. */
  readonly names = new Map<string, number>();
  readonly #joins = new Pairs<Value>();
  readonly trees: Trees<Value>;
  readonly #sets: Trees<Held>;
  readonly #byNone: Stores;
  /** What the stores that grow ever put in. */
  readonly #records: Records<Value>;
  /** The value of code that gives none: nothing arrives. */
  readonly nothing: Part;
  readonly unknown: Part;
  /** Data from outside, `null` among what it may be. */
  readonly outside: Part;

  /** `charge` is called once for each value and each tree made. `ended`: the values of a walk that has, for `whole` alone. */
  public constructor(
    private readonly charge: () => void,
    askers: Askers,
    ended?: Values,
  ) {
    this.#made = ended === undefined ? 0 : ended.#made;
    this.#places = ended === undefined ? new Places() : ended.#places;
    this.#ended = ended !== undefined;
    const next = (): number => {
      charge();
      return ++this.#made;
    };
    this.trees = new Trees(next);
    this.#sets = new Trees(next);
    this.#byNone = this.#sets.set(null, NO_STORE, SIGNED);
    if (ended === undefined) {
      this.nothing = this.of(0);
      this.unknown = this.of(0, { marks: UNKNOWN });
      this.outside = this.of(NULL, { marks: OUTSIDE });
      this.#records = new Records<Value>(charge, askers, this.#sets, this);
    } else {
      this.#round = round(true);
      ({ nothing: this.nothing, unknown: this.unknown, outside: this.outside } = ended);
      this.#records = new Records<Value>(charge, askers, this.#sets, this, ended.#records);
    }
  }

  /** The number of a property's name. */
  public name(step: string): number {
    let id = this.names.get(step);
    if (id === undefined) this.names.set(step, (id = this.names.size));
    return id;
  }

  /**
   * The one value of its content. Of a collection made without a word on its elements, or an object on its parts, those
   * are not known: only `null` says that there are none.
   */
  public of(kinds: Allowed, made?: Given<Part>): Part;
  public of(kinds: Allowed, made: Made = {}): Value {
    return this.#of(kinds, made);
  }

  #of(kinds: Allowed, made: Made = {}): Value {
    const unsaid = (kinds & COLLECTIONS) === 0 ? null : this.unknown;
    const { length = -1 } = made;
    let { marks = 0, element = unsaid, parts = null, cells = null, by = null, as = null } = made;
    if (made.parts === undefined && (kinds & OBJECT) !== 0) marks |= PARTIAL;
    if ((kinds & WHOLE) === 0 || (kinds & FRACTION) !== 0) marks &= ~PROVED;
    // (a grown part keeps it for what stands below)
    if ((kinds & NULL) !== 0 && (marks & GROWN) === 0) marks &= ~UNASKED;
    let depth = 1 + Math.max(element?.depth ?? 0, parts?.depth ?? 0, cells?.depth ?? 0);
    if (depth > DEEPEST) {
      depth = DEEPEST;
      const cut = (part: Value): Value => this.#cut(part, depth - 1);
      const { maps } = this.#cuts[depth - 1]!;
      ({ element, parts, cells } = this.#each({ element, parts, cells }, cut, maps));
    }
    if (depth === 1 && (marks & GROWN) === 0) by = null;
    if (by === null) {
      as = null;
      marks &= ~UNTYPED;
    }
    const key = `${kinds}.${marks}.${element?.id ?? 0}.${parts?.id ?? 0}.${cells?.id ?? 0}.${length}.${by?.id ?? 0}.${as?.id ?? 0}`;
    let value = this.#values.get(key);
    if (value === undefined) {
      this.charge();
      value = { id: ++this.#made, depth, kinds, marks, element, parts, cells, length, by, as };
      this.#values.set(key, value);
    }
    return value;
  }

  /** `value` with some fields replaced. */
  public with<V extends Value>(value: V, made: Given<Part> & Pick<Made, "kinds">): V;
  public with(value: Value, made: Made): Value {
    return this.#with(value, made);
  }

  #with(value: Value, made: Made): Value {
    return value === this.unknown
      ? value
      : this.#of(made.kinds ?? value.kinds, { ...value, ...made });
  }

  /** What `a` or `b` may be. At most `DEEPEST` times a map's 33 calls deep: each joins two values one level down. */
  public join<V extends Value>(a: V, b: V): V;
  public join(a: Value, b: Value): Value {
    if (a === b || b === this.nothing) return a;
    if (a === this.nothing) return b;
    if (a === this.unknown || b === this.unknown) return this.unknown;
    if (((a.marks ^ b.marks) & UNMET) !== 0) return (a.marks & UNMET) !== 0 ? b : a;
    const first = Math.min(a.id, b.id);
    const second = Math.max(a.id, b.id);
    let joined = this.#joins.get(first, second);
    if (joined === undefined) {
      this.charge();
      const kinds = a.kinds | b.kinds;
      const whole = (value: Value): boolean =>
        (value.kinds & WHOLE) === 0 || (value.marks & PROVED) !== 0;
      const marks = ((a.marks | b.marks) & ~PROVED) | (whole(a) && whole(b) ? PROVED : 0);
      const lists = [a, b].filter((value) => (value.kinds & LIST) !== 0);
      const [cells, length] =
        lists.length === 2
          ? a.length === b.length && a.length >= 0
            ? [this.trees.merge(a.cells, b.cells, this.#sum), a.length]
            : [null, -1]
          : [lists[0]?.cells ?? null, lists[0]?.length ?? -1];
      joined = this.#of(kinds, {
        marks,
        element: this.#either(a.element, b.element),
        parts: this.trees.merge(a.parts, b.parts, this.#sums[this.#lacks(a)]![this.#lacks(b)]!),
        cells,
        length,
        by: a.by === null && b.by === null ? null : this.#united(this.#cameBy(a), this.#cameBy(b)),
        as: this.#united(a.as, b.as),
      });
      this.#joins.set(first, second, joined);
    }
    return joined;
  }

  #either(a: Value | null, b: Value | null): Value | null {
    return a === null ? b : b === null ? a : this.join(a, b);
  }

  /** What a property is that a value has no part for: 0, not there; 1, data from outside; 2, not known. */
  #lacks({ marks }: Value): 0 | 1 | 2 {
    return (marks & PARTIAL) !== 0 ? 2 : (marks & OUTSIDE) !== 0 ? 1 : 0;
  }

  readonly #opened = [0, 1, 2].map((lacks) => {
    const known = new Map<number, Tree<Value> | null>();
    if (lacks === 0) return keep;
    return (tree: Tree<Value>) =>
      this.trees.each(
        tree,
        (value) => this.join(value, lacks === 1 ? this.outside : this.unknown),
        known,
      );
  });
  /** The joins of two objects' parts, by what a part is that the left one (first) or the right one lacks. */
  readonly #sums: readonly (readonly Merge<Value>[])[] = [0, 1, 2].map((left) =>
    [0, 1, 2].map((right) => ({
      left: this.#opened[right]!,
      right: this.#opened[left]!,
      both: (a: Value, b: Value) => this.join(a, b),
      same: keep,
      known: new Pairs(),
    })),
  );
  /** Two maps' keys, a value of both joined: a key one of them lacks brought nothing there. */
  readonly #sum: Merge<Value> = this.#sums[0]![0]!;
  public get sum(): Merge<Value> {
    return this.#sum;
  }
  /** Where two ways meet: a key that either lacks is not known there. */
  readonly met: Merge<Value> = { ...this.#sum, left: drop, right: drop, known: new Pairs() };
  /** The left map with what the right one's stores may have put there; a key it lacks stays not known. */
  readonly laid: Merge<Value> = { ...this.#sum, right: drop, known: new Pairs() };

  /** What is made of `owner`: where no value passes the test before that, none comes of it either. */
  public madeOf<V extends Value>(owner: Value, given: V): V;
  public madeOf(owner: Value, given: Value): Value {
    return (owner.marks & UNMET) === 0 || given === this.nothing
      ? given
      : this.#with(given, { marks: given.marks | UNMET });
  }

  // What stands below a value

  /** A part as its owner's marks leave it. */
  #under(owner: Value, part: Value): Value {
    return this.#dated(owner, (owner.marks & OUTSIDE) === 0 ? part : this.join(part, this.outside));
  }

  /** A part known only for every moment, where its owner is. */
  #dated({ marks }: Value, part: Value): Value {
    return (marks & SUMMED) === 0 ? part : this.#with(part, { marks: part.marks | SUMMED });
  }

  /** An element of a collection, whichever it is. */
  public element(owner: Value): Below;
  public element(owner: Value): Value {
    if (owner === this.unknown) return owner;
    return this.#under(owner, owner.element === null ? this.nothing : this.whole(owner.element));
  }

  /** What the elements of a collection are as they stand in it, for another collection; `null` where it had none. */
  public elements(owner: Value): Below | null;
  public elements(owner: Value): Value | null {
    return owner.element;
  }

  /** An element as it stands in a collection, for another one. */
  public elementOf(owner: Value): Below;
  public elementOf(owner: Value): Value {
    if (owner === this.unknown) return owner;
    return this.#under(owner, owner.element ?? this.nothing);
  }

  /** A property as it stands in an object, without what the types it was read by say of it; `null` where there is none. */
  public standing(owner: Value, name: number): Below | null;
  public standing(owner: Value, name: number): Value | null {
    return find(owner.parts, name);
  }

  /** The element at a position of a list as it stands there. */
  public cellStanding(owner: Value, position: number): Below | null;
  public cellStanding(owner: Value, position: number): Value | null {
    return this.placed(owner, position) ? find(owner.cells, position) : null;
  }

  /** A part that stands somewhere, one level of what its stores put in written out in it. */
  public opened(part: Below): Below;
  public opened(part: Value): Value {
    return this.#writtenOut(part);
  }

  #writtenOut(part: Value): Value {
    if ((part.marks & GROWN) === 0) return part;
    const { marks, as } = part;
    const own = this.#withRecord(part);
    return own === this.unknown
      ? own
      : this.#with(own, { marks: own.marks | (marks & UNTYPED), as });
  }

  /** The element at a position, its number as wide as the whole list's (V30 §16). */
  public cell(owner: Value, position: number): Below;
  public cell(owner: Value, position: number): Value {
    const own = this.placed(owner, position) ? find(owner.cells, position) : null;
    return own === null || owner.element === null
      ? this.element(owner)
      : this.#under(owner, this.whole(own));
  }

  /** Whether the element at a position is known apart. */
  public placed(owner: Value, position: number): boolean {
    return (
      (owner.kinds & ~NULL) === LIST &&
      (owner.marks & OUTSIDE) === 0 &&
      position >= 0 &&
      position < owner.length
    );
  }

  /** A property of an object. */
  public part(owner: Value, name: number): Below;
  public part(owner: Value, name: number): Value {
    if (owner === this.unknown) return owner;
    // (a built-in value computes its property, and a handle's or a speaker's may change by another name, V30 §12, §37)
    if ((owner.kinds & ~(OBJECT | NULL)) !== 0) return this.unknown;
    const own = find(owner.parts, name);
    if (own !== null) return this.#dated(owner, this.whole(own));
    if ((owner.marks & (OUTSIDE | PARTIAL)) === OUTSIDE) return this.outside;
    return (owner.marks & PARTIAL) !== 0 ? this.unknown : this.#under(owner, this.nothing);
  }

  // What a change leaves

  /**
   * What was read below a value, to go back to the level that it stood at: there or in a copy. No value is deeper for
   * that, and it keeps its stores. (A value that the script holds is no `Below`, so none goes by here.)
   */
  public level(part: Below): Part;
  public level(part: Value): Value {
    return part;
  }

  /** A collection with one more element; at its end where `last`. */
  public added<V extends Value>(owner: V, element: Part, last: boolean): V;
  public added(owner: Value, element: Part, last: boolean): Value {
    if (owner === this.unknown) return owner;
    const listed = last && owner.length >= 0 && (owner.kinds & LIST) !== 0;
    return this.#with(owner, {
      element: this.#either(owner.element, element),
      cells: listed ? this.trees.set(owner.cells, owner.length, element) : null,
      length: listed ? owner.length + 1 : -1,
    });
  }

  /** A list with the element at a known position replaced. */
  public replaced<V extends Value>(owner: V, position: number, element: Part): V;
  public replaced(owner: Value, position: number, element: Part): Value {
    return this.#with(owner, {
      element: this.#either(owner.element, element),
      cells: this.trees.set(owner.cells, position, element),
    });
  }

  public property<V extends Value>(owner: V, name: number, part: Part): V;
  public property(owner: Value, name: number, part: Part): Value {
    return this.#with(owner, { parts: this.trees.set(owner.parts, name, part) });
  }

  /** A collection whose elements may stand elsewhere, or be gone. */
  public unplaced<V extends Value>(owner: V): V;
  public unplaced(owner: Value): Value {
    return this.#with(owner, { cells: null, length: -1 });
  }

  /** A collection without its elements, which keeps what they were: that is still its type (V30 §12). */
  public emptied<V extends Value>(owner: V): V;
  public emptied(owner: Value): Value {
    return this.#with(owner, {
      element: this.#kindOnly(owner.element),
      cells: null,
      length: (owner.kinds & LIST) !== 0 ? 0 : -1,
    });
  }

  /** What an element was, without what decides no kind: `null` and data from outside. */
  #kindOnly(element: Value | null): Value | null {
    if (element === null || element === this.unknown) return element;
    const kinds = element.kinds & ~NULL;
    return kinds === 0 ? null : this.#with(element, { kinds, marks: element.marks & ~OUTSIDE });
  }

  /** What a copy into a place without a written type takes: a written union's member, or none of several (V30 §12). */
  public copied(value: Value): Value {
    if ((value.marks & UNION) === 0) return value;
    return this.#with(value, {
      marks: (value.marks & ~UNION) | (several(value.kinds) ? UNSETTLED : 0),
    });
  }

  readonly #stored = relabel(({ marks }) => marks & ~(PROVED | UNASKED));
  readonly #asked = relabel(({ marks }) => marks & ~UNASKED);
  readonly #begun = relabel(({ marks, kinds }) =>
    (marks & GROWN) !== 0 || ((kinds & NULL) === 0 && (kinds !== 0 || (marks & OUTSIDE) !== 0))
      ? marks | UNASKED
      : marks,
  );
  readonly #counted = relabel(({ marks }) => marks & ~UNMET);
  readonly #recorded = relabel(({ marks }) => marks & ~(PROVED | UNASKED | SUMMED), false);
  readonly #everyMoment = relabel(
    ({ marks }) => marks & ~(PROVED | UNASKED | SUMMED | UNMET),
    false,
  );

  /** A value as a store hands it on: what a test proved of the place it came from stays behind (V30 §12). */
  public stored(value: Value): Value {
    return this.#unsigned(this.#relabelled(value, this.#stored));
  }

  #unsigned(value: Value): Value {
    return value.by === null ? value : this.#with(value, { by: null });
  }

  /** A value as a place's sum takes it: true at any moment, so without positions. */
  public timeless(value: Value): Value {
    return this.#relabelled(value, this.#everyMoment);
  }

  /** A value as its place's type counts it: a store no value reaches is a store all the same (V30 §12). */
  public counted(value: Value): Value {
    return this.#relabelled(value, this.#counted);
  }

  /** What a body begins with of the values around it: none of the tests made there (V30 §13). */
  public begun(values: Tree<Value> | null): Tree<Value> | null {
    return this.#relabelledAll(values, this.#begun);
  }

  public asked(values: Tree<Value> | null): Tree<Value> | null {
    return this.#relabelledAll(values, this.#asked);
  }

  // DEPTH: `DEEPEST` times a map's 33: each call changes a value one level down
  #relabelled(value: Value, by: Relabel): Value {
    if (value === this.unknown) return value;
    let made = by.known.get(value.id);
    if (made === undefined) {
      made = this.#with(value, {
        marks: by.marks(value),
        element: value.element === null ? null : this.#relabelled(value.element, by),
        parts: this.#relabelledAll(value.parts, by),
        cells: by.cells ? this.#relabelledAll(value.cells, by) : null,
        length: by.cells ? value.length : -1,
      });
      by.known.set(value.id, made);
    }
    return made;
  }

  #relabelledAll(values: Tree<Value> | null, by: Relabel): Tree<Value> | null {
    return this.trees.each(values, (value) => this.#relabelled(value, by), by.maps);
  }

  // What ends growth

  #united(a: Stores | null, b: Stores | null): Stores | null {
    return this.#sets.merge(a, b, this.#sets.over);
  }

  /** The stores that a part is there by; `NO_STORE` where it may hold something and is by none. */
  #cameBy({ by, kinds }: Value): Stores | null {
    if (by !== null || (kinds & (COLLECTIONS | OBJECT)) === 0) return by;
    return this.#byNone;
  }

  readonly #storesOf: Known<Stores | null> = new Map();

  /** The stores that signed something in a value or in a map of them, itself included, with `EMPTY`. */
  // DEPTH: `DEEPEST` times a map's 33: each call reads one side of a map or one level down
  #stores(held: Value | Tree<Value> | null): Stores | null {
    if (held === null) return null;
    let stores = this.#storesOf.get(held.id);
    if (stores === undefined) {
      this.charge();
      const [own, ...below] =
        "kinds" in held
          ? [held.by, held.element, held.parts, held.cells]
          : [null, held.value, held.low, held.high];
      stores = below.reduce((all, each) => this.#united(all, this.#stores(each)), own);
      if ("kinds" in held && isEmpty(held)) stores = this.#sets.set(stores, EMPTY, SIGNED);
      this.#storesOf.set(held.id, stores);
    }
    return stores;
  }

  /** The stores that put something around what they put in themselves. */
  #growing: Stores | null = null;

  /** Those of `stores` that do. */
  #thatGrow(stores: Stores | null): Stores | null {
    return this.#sets.merge(stores, this.#growing, this.#sets.within);
  }

  readonly #folds = this.#byGrowth<Value>();
  /** By the steps around what stands in a value, which are its own where a literal wrote it on one way. */
  readonly #foldedMaps: Known<Memory<Tree<Value> | null>> = new Map();

  /** What was made of a value or of a map of them, for as long as no more of the stores in it grow. */
  #byGrowth<T>(): Memory<T> {
    const known = new Map<number, { readonly made: T; readonly growing: Stores | null }>();
    const growing = (id: number): Stores | null => this.#thatGrow(this.#storesOf.get(id)!);
    return {
      get: (id) => {
        const last = known.get(id);
        return last === undefined || last.growing !== growing(id) ? undefined : last.made;
      },
      set: (id, made) => known.set(id, { made, growing: growing(id) }),
    };
  }

  /**
   * `given` as the store `store` puts it below another value, signed by it; what a literal writes has no store, `null`. A
   * store that puts in what holds something it put in itself grows from then on: of each such part only the kinds go in,
   * and the rest stands in what it ever put in (`Records`). Why every value settles so: "Growth" in the README.
   */
  public put(given: Value, store: number | null): Part;
  public put(given: Value, store: number | null): Value {
    if (store === null || given.depth === 1) return given;
    const by = this.#sets.set(null, store, SIGNED);
    if (find(this.#growing, store) === null && find(this.#stores(given), store) !== null) {
      const around = this.#united(this.#growing, this.#around(given, store));
      this.#growing = this.#sets.merge(this.#stepsOf(around), this.#byNone, this.#sets.less);
    }
    return this.#with(find(this.#growing, store) === null ? given : this.#folded(given), {
      by,
      as: null,
    });
  }

  /** A part that a store put in and that `change` made what it is now: its stores put in something else. */
  public remade(part: Below, change: number): Part;
  public remade<V extends Value>(part: V, change: number): V;
  public remade(part: Value, change: number): Value {
    if (part.by === null) return part;
    const made = this.put(part, change);
    return made.by === null ? made : this.#with(made, { as: part.as });
  }

  readonly #steps: Known<Stores | null> = new Map();

  /** Those that signed a part and are steps of the script, without the places whose types fill it. */
  #stepsOf(by: Stores | null): Stores | null {
    if (by === null) return null;
    let steps = this.#steps.get(by.id);
    if (steps === undefined) {
      steps = by;
      for (const [step] of this.#sets.entries(by))
        if (step > PLACES) steps = this.#sets.merge(steps, this.#only(step), this.#sets.less);
      this.#steps.set(by.id, steps);
    }
    return steps;
  }

  #only(number: number): Stores {
    return this.#sets.set(null, number, SIGNED);
  }

  /** The stores that signed the parts of `value` that `store` signed too, or that hold one it signed: a ring of stores. */
  #around(value: Value, store: number): Stores | null {
    let around: Stores | null = null;
    const pending = [value];
    const read = new Set(pending);
    for (let at = pending.pop(); at !== undefined; at = pending.pop()) {
      this.charge();
      around = this.#united(around, at.by);
      const parts = [...this.trees.entries(at.parts), ...this.trees.entries(at.cells)];
      for (const part of [at.element, ...parts.map(([, each]) => each)])
        if (part !== null && !read.has(part) && find(this.#stores(part), store) !== null) {
          read.add(part);
          pending.push(part);
        }
    }
    return around;
  }

  /** `value` with the kinds alone of each part that a growing store put in; the store counts what stood there as its own. */
  // DEPTH: `DEEPEST` times a map's 33: each call changes a value one level down
  #folded(value: Value): Value {
    if (this.#thatGrow(this.#stores(value)) === null) return value;
    let made = this.#folds.get(value.id);
    if (made === undefined) {
      const owner = this.#stepsOf(value.by);
      const fold = (part: Value): Value => {
        // (what a literal wrote on one way stands there for the steps around it: not for whoever else wrote one like it)
        const mixed = find(part.by, NO_STORE) !== null;
        const by = mixed ? this.#united(part.by, owner) : part.by;
        const own = this.#folded(this.#with(part, { by }));
        if (this.#thatGrow(part.by) === null) return this.#with(own, { by: part.by });
        const { kinds, marks, as } = own;
        const put = this.#with(own, { marks: marks & ~(GROWN | UNTYPED), by: null, as: null });
        this.#records.add(this.#stepsOf(by)!, this.#relabelled(put, this.#recorded));
        const none = { element: null, parts: null, cells: null, length: -1 };
        // (whether parts of it are not known stands with them)
        return this.#of(kinds, { ...none, marks: (marks & ~PARTIAL) | GROWN, by, as });
      };
      const maps = this.#foldedMaps.get(owner?.id ?? 0) ?? this.#byGrowth<Tree<Value> | null>();
      this.#foldedMaps.set(owner?.id ?? 0, maps);
      made = this.#with(value, this.#each(value, fold, maps));
      this.#folds.set(value.id, made);
    }
    return made;
  }

  /** A part of a value as it is read: with what stands below it. */
  public whole(part: Value): Value {
    if (part.by === null) return part;
    const own = this.#own(part);
    return this.#read(part, part.as, own, own);
  }

  /** A part with what its stores put in, without what the types it was read by say of that. */
  #own(part: Value): Value {
    if ((part.marks & GROWN) !== 0) return this.#withRecord(part);
    if (part.as === null && (part.marks & UNTYPED) === 0) return part;
    return this.#with(part, { marks: part.marks & ~UNTYPED, as: null });
  }

  /** `value` as far as it is written out. */
  #written(value: Value): Value {
    const { marks, by } = value;
    return this.#with(value, {
      marks: marks & ~(GROWN | UNTYPED),
      by: this.#stepsOf(by),
      as: null,
    });
  }

  /**
   * `made`, and what `value` is by the type at each of `places`: each reads the value as it stands, since the first to
   * fill an empty collection would leave none to the next. What a name of several parts holds counts once they are told
   * apart: before that, what only one of them took could come back from here as what the others took too.
   */
  #read({ marks }: Value, places: Stores | null, value: Value, made: Value): Value {
    for (const [at] of this.#sets.entries(places)) {
      if (value === this.unknown) return value;
      if (!this.#round.allCounts && this.#places.shared(at)) {
        this.#records.heldBack();
        continue;
      }
      const type = this.#records.give(this.#places.stepsAt(at) ?? this.#only(at));
      made = this.join(made, this.#widened(value, type, at));
    }
    return (marks & UNTYPED) === 0 ? made : this.#untyped(made);
  }

  /** Where more stands of a type than is written out of it: where it was read, and what its stores and places put in. */
  #elsewhere({ as, by, marks }: Value): Stores | null {
    if ((marks & GROWN) === 0) return as;
    const steps = this.#stepsOf(by);
    const places = this.#united(as, this.#sets.merge(by, steps, this.#sets.less));
    if (steps === null || steps === this.#byNone) return places;
    return this.#united(places, this.#only(this.#places.record(steps)));
  }

  #withRecord(part: Value): Value {
    const { kinds, by } = part;
    const marks = part.marks & ~(GROWN | UNTYPED);
    let put = this.#records.give(by!);
    if (put === this.unknown) return this.#of(kinds, { marks, by });
    if ((marks & UNASKED) !== 0) put = this.#relabelled(put, this.#begun);
    // (its own kinds are known, whatever else those stores put in)
    const whole = this.join(this.#with(part, { marks, as: null }), put);
    return this.#with(whole, {
      kinds,
      marks: marks | ((kinds & OBJECT) === 0 ? 0 : whole.marks & PARTIAL),
      by,
      element: (kinds & COLLECTIONS) === 0 ? null : whole.element,
      parts: (kinds & OBJECT) === 0 ? null : whole.parts,
      as: null,
    });
  }

  /** `whole` for when the walk has ended: of the walk it keeps what the stores that grow ever put in alone. */
  public ended(): (part: Value) => Value {
    return readerOf(this, this.charge);
  }

  /** The values and the maps that `cut` made, by how many levels are known of each value in them. */
  readonly #cuts = Array.from({ length: DEEPEST }, () => ({
    values: new Map<number, Value>(),
    maps: new Map<number, Tree<Value> | null>(),
  }));

  /** `value`, of which nothing is known more than `levels` levels deep. */
  // DEPTH: `DEEPEST` times a map's 33: each call cuts a value one level down
  #cut(value: Value, levels: number): Value {
    if (value.depth <= levels) return value;
    if (levels === 1) return this.unknown;
    const { values } = this.#cuts[levels]!;
    let made = values.get(value.id);
    if (made === undefined) {
      const cut = (part: Value): Value => this.#cut(part, levels - 1);
      made = this.#with(value, this.#each(value, cut, this.#cuts[levels - 1]!.maps));
      values.set(value.id, made);
    }
    return made;
  }

  /** What stands in a value, each of it changed; `known` is that change's memory. */
  #each(
    { element, parts, cells }: Pick<Value, "element" | "parts" | "cells">,
    change: (part: Value) => Value,
    known: Memory<Tree<Value> | null>,
  ): Pick<Value, "element" | "parts" | "cells"> {
    return {
      element: element === null ? null : change(element),
      parts: this.trees.each(parts, change, known),
      cells: this.trees.each(cells, change, known),
    };
  }

  // What a place's type makes of a value

  /** A list's elements by position, each as `level` makes it for the element type `type`. */
  #cells(
    cells: Tree<Value> | null,
    { id }: Value,
    level: (part: Value) => Value | null,
    known: Levels["cells"],
  ): Tree<Value> | null {
    return this.trees.each(cells, level, {
      get: (tree) => known.get(tree, id),
      set: (tree, made) => known.set(tree, id, made),
    });
  }

  /**
   * A value read from a place that over the whole script is `type`: a number of a `number` place is a `number`, and an
   * empty collection has the element type its place has (V30 §12). A place that took what is not known may have taken a
   * fraction. Otherwise the value is as it was, and no deeper.
   */
  public widened(value: Value, type: Value, place: number): Value {
    const root = this.#places.root(place);
    this.#types.set(root, type);
    return this.#widened(value, type, root);
  }

  /** What stands at each root by now. */
  readonly #types = new Map<number, Value>();

  /** A list written in place, each of its elements as wide as all of them (V30 §16). */
  public evened(list: Value, literal: number): Value {
    return list.cells === null ? list : this.widened(list, this.timeless(list), literal);
  }

  /** `way`: where `type` stands in its place. At most `DEEPEST` times a map's 33 calls deep, as those below it. */
  #widened(value: Value, type: Value, way: number): Value {
    if (type === this.unknown) return this.#untyped(value);
    if (value === type || value.kinds === 0 || type.kinds === 0) return value;
    const at = this.#standsAt(type, way);
    if (at !== way) this.#places.read(at, way);
    // (a value takes no note where no store put anything in it, and no filling where nothing in it is empty)
    const { known, parts, cells } = this.#levels(at, this.#stores(value) === null);
    let made = known.get(value.id, type.id);
    if (made === undefined) {
      const { element } = type;
      made = this.#with(value, {
        kinds: this.#wide(value, type),
        parts: this.trees.merge(value.parts, type.parts, parts),
      });
      if (element !== null && (value.kinds & COLLECTIONS) !== 0) {
        const below = this.#places.below(at, ELEMENTS);
        made = this.#with(made, {
          element: awaits(value, element)
            ? this.#either(value.element, this.#filling(element, below))
            : this.#partRead(value.element!, element, below),
          cells: this.#cells(
            value.cells,
            element,
            (part) => this.#partRead(part, element, below),
            cells,
          ),
        });
      }
      made = this.#read(type, this.#elsewhere(type), value, made);
      known.set(value.id, type.id, made);
    }
    return made;
  }

  #wide({ kinds, marks }: Value, type: Value): Allowed {
    return kinds | ((kinds & WHOLE) !== 0 && (marks & PROVED) === 0 ? type.kinds & FRACTION : 0);
  }

  /** What was read below: what a store put in stays as that store put it, with a note of the type. */
  #partRead(part: Value, type: Value, at: number): Value {
    if (part.by === null) return this.#widened(part, type, at);
    if (type === this.unknown) return this.#asUntyped(part);
    if (part === type || part.kinds === 0 || type.kinds === 0) return part;
    const kinds = this.#wide(part, type);
    // (a part that has the notes needs no look at what is written out of it)
    if (
      (part.as === null || !this.#within(this.#noted(type, at), part.as)) &&
      !this.#says(type, part)
    )
      return part;
    const as = this.#united(part.as, this.#noted(type, at));
    const marks = part.marks | (type.marks & UNTYPED);
    return as === part.as && kinds === part.kinds && marks === part.marks
      ? part
      : this.#with(part, { kinds, marks, as });
  }

  /** What the parts of `type` stand under where it stands at `way`: the steps that signed it name that place, if any did. */
  #standsAt({ by }: Value, way: number): number {
    const steps = this.#stepsOf(by);
    return steps === null || steps === this.#byNone ? way : this.#places.signed(way, steps);
  }

  readonly #notes = new Pairs<Stores | null>();

  /** The places by which a part is read that stands where `type` does: that place, for what is written out there. */
  #noted(type: Value, at: number): Stores | null {
    let as = this.#notes.get(type.id, at);
    if (as === undefined) {
      as = this.#elsewhere(type);
      if (type.element !== null || type.parts !== null)
        as = this.#sets.set(as, this.#kept(type, at), SIGNED);
      this.#notes.set(type.id, at, as);
    }
    return as;
  }

  /**
   * The place `at`, which holds what is written out of `type` from now on. Once the walk has ended, one that holds nothing
   * else: what one question reads may not make what the next one reads wider.
   */
  #kept(type: Value, at: number): number {
    const written = this.#written(type);
    const place = this.#ended ? this.#places.alone(at, written) : at;
    this.#records.add(this.#only(place), written);
    return place;
  }

  readonly #said = new Pairs<boolean>();
  readonly #saysCells = new Pairs<Tree<Value> | null>();
  readonly #saysMore: Merge<Value> = {
    left: drop,
    right: drop,
    both: (part, type) => (this.#says(type, part) ? type : null),
    same: drop,
    known: new Pairs(),
  };

  /** Whether `type` may say more of `part` than stands there, by what is written out of both. */
  // DEPTH: `DEEPEST` times a map's 33: each call compares two values one level down
  #says(type: Value, part: Value): boolean {
    if (type === part || part.kinds === 0) return false;
    if (type === this.unknown) return true;
    if (type.kinds === 0) return false;
    if (this.#wide(part, type) !== part.kinds) return true;
    if ((type.kinds & part.kinds & (COLLECTIONS | OBJECT)) === 0) return false;
    if ((type.marks & GROWN) !== 0 && (part.marks & GROWN) === 0) return true;
    let says = this.#said.get(part.id, type.id);
    if (says === undefined) {
      this.charge();
      const { element, parts, cells } = part;
      const below = (type.kinds & part.kinds & COLLECTIONS) === 0 ? null : type.element;
      says =
        (type.marks & UNTYPED & ~part.marks) !== 0 ||
        !this.#within(type.as, part.as) ||
        ((type.marks & GROWN) !== 0 && !this.#within(type.by, part.by)) ||
        ((part.marks & GROWN) !== 0 && (below !== null || type.parts !== null)) ||
        (below !== null && (awaits(part, below) || this.#says(below, element!))) ||
        (below !== null &&
          this.#cells(
            cells,
            below,
            (each) => (this.#says(below, each) ? each : null),
            this.#saysCells,
          ) !== null) ||
        this.trees.merge(parts, type.parts, this.#saysMore) !== null;
      this.#said.set(part.id, type.id, says);
    }
    return says;
  }

  #within(some: Stores | null, all: Stores | null): boolean {
    return this.#sets.merge(some, all, this.#sets.less) === null;
  }

  readonly #places: Places;
  readonly #ended: boolean;

  /** `anywhere`: what is made of the values asked for is the same wherever the type stands. */
  #levels(at: number, anywhere: boolean): Levels {
    const id = anywhere ? 0 : at;
    let read = this.#round.reads.get(id);
    if (read === undefined) {
      read = levels(
        (part, type, name) => this.#partRead(part, type, this.#places.below(at, name)),
        drop,
        () => this.#records.memory(),
      );
      this.#round.reads.set(id, read);
    }
    return read;
  }

  /** The elements an empty collection has by its place's: no deeper than that, it says where they stand. */
  #filling(element: Value, at: number): Value | null {
    if ((element.marks & SUMMED) !== 0) return this.unknown;
    const made = this.#kindOnly(element);
    if (made === null || (made.kinds & (COLLECTIONS | OBJECT)) === 0) return made;
    if ((made.marks & GROWN) !== 0 && made.element === null && made.parts === null) return made;
    const own = this.#only(this.#kept(made, at));
    const by = (made.marks & GROWN) === 0 ? own : this.#united(own, made.by);
    const marks = (made.marks & ~PARTIAL) | GROWN;
    return this.#of(made.kinds, { ...NONE, marks, by, as: made.as });
  }

  readonly #fitted = levels(
    (value, type) => this.#fittedPart(value, type),
    keep,
    () => new Pairs(),
  );

  // What a name of several places says of each

  /**
   * Nothing changes any more by what counts so far. A name may stand for several places (`Places`), and its record then
   * holds what any of them does: what one of them does not hold by now is not known by that name.
   */
  public tellApart(): boolean {
    let found = false;
    const shared = new Map<number, Stores | null>();
    for (const [root, steps] of this.#places.sharedNames)
      shared.set(root, this.#united(shared.get(root) ?? null, steps));
    const seen = new Pairs<true>();
    const pending: (readonly [Value, number])[] = [];
    for (const [place, type] of this.#types) pending.push([type, place]);
    for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
      const [type, place] = next;
      if (type.kinds === 0 || seen.get(type.id, place) === true) continue;
      // (several parts share no name here or below)
      const names = shared.get(this.#places.rootOf(place)) ?? null;
      if (!this.#places.shared(place) && !this.#meet(names, this.#stores(type))) continue;
      seen.set(type.id, place, true);
      this.charge();
      const way = this.#only(place);
      const kept = this.#records.standing(way);
      const told = kept === this.nothing ? kept : this.#apart(kept, this.#written(type));
      if (told !== kept) {
        this.#records.add(way, told);
        found = true;
      }
      const at = this.#standsAt(type, place);
      if (type.element !== null) pending.push([type.element, this.#places.below(at, ELEMENTS)]);
      for (const [name, part] of this.trees.entries(type.parts))
        pending.push([part, this.#places.below(at, name)]);
    }
    return found;
  }

  /** Whether some step is in both. */
  #meet(some: Stores | null, others: Stores | null): boolean {
    return this.#sets.merge(some, others, this.#sets.within) !== null;
  }

  readonly #aparts = new Pairs<Value>();

  /** `kept`, the record of a place, with what one of the places of its name, `type`, does not hold marked so. */
  // DEPTH: `DEEPEST` times a map's 33: each call compares two values one level down
  #apart(kept: Value, type: Value): Value {
    if (kept === type || kept === this.unknown || type === this.unknown) return kept;
    let told = this.#aparts.get(kept.id, type.id);
    if (told === undefined) {
      this.charge();
      const more = kept.kinds & ~type.kinds;
      const grown = (kept.marks & GROWN) !== 0 && !this.#within(kept.by, type.by);
      const wider = (more & FRACTION) !== 0 && (type.kinds & WHOLE) !== 0;
      if (wider || grown || !this.#within(kept.as, type.as)) told = this.unknown;
      else {
        const marked = (kept.marks & ~type.marks & (OUTSIDE | UNION | UNSETTLED)) !== 0;
        const { element, parts } = kept;
        const alone = (part: Value): Value => this.#with(part, { marks: part.marks | SUMMED });
        told = this.#with(kept, {
          marks: kept.marks | (more !== 0 || marked ? SUMMED : 0),
          // (an empty collection is as wide as every place it stands at)
          element:
            element === null || type.element === null
              ? element
              : this.#apart(element, type.element),
          parts: this.trees.merge(parts, type.parts, {
            left: (tree) => this.trees.each(tree, alone, new Map()),
            right: drop,
            both: (a, b) => this.#apart(a, b),
            same: keep,
            known: new Pairs(),
          }),
        });
      }
      this.#aparts.set(kept.id, type.id, told);
    }
    return told;
  }

  #round = round(false);

  /**
   * Nothing changes any more, and the names of several parts are told apart, so what they hold counts from now on. So does
   * a collection that has no elements by now: in a place whose type is not known they are not known. Until here it may be
   * what a loop has not filled yet, which its place would then hold for good.
   */
  public countAll(): boolean {
    if (this.#round.allCounts) return false;
    this.#round = round(true);
    return true;
  }

  /** A value of a place whose type is not known: a number may be a fraction, unless a test proved it whole. */
  #untyped(value: Value): Value {
    if (!this.#round.allCounts && find(this.#stores(value), EMPTY) !== null)
      this.#records.heldBack();
    const { kinds, marks } = value;
    if ((kinds & (WHOLE | FRACTION)) === WHOLE && (marks & PROVED) === 0) return this.unknown;
    return (kinds & (COLLECTIONS | OBJECT)) === 0 ? value : this.#levelUntyped(value);
  }

  #asUntyped(value: Value): Value {
    const { kinds, marks } = value;
    if ((kinds & (WHOLE | FRACTION)) === WHOLE && (marks & PROVED) === 0) return this.unknown;
    if ((kinds & (COLLECTIONS | OBJECT)) === 0) return value;
    // (what stands below it is not all at hand here: `whole` reads it so)
    if (value.by !== null) return this.#with(value, { marks: marks | UNTYPED });
    return this.#levelUntyped(value);
  }

  #levelUntyped(value: Value): Value {
    const { kinds, element } = value;
    const { allCounts, untyped, untypedMaps } = this.#round;
    let made = untyped.get(value.id);
    if (made === undefined) {
      const each = (tree: Tree<Value> | null): Tree<Value> | null =>
        this.trees.each(tree, (part) => this.#asUntyped(part), untypedMaps);
      const none = allCounts && (kinds & COLLECTIONS) !== 0 ? this.unknown : null;
      made = this.#with(value, {
        element: element === null ? none : this.#asUntyped(element),
        parts: each(value.parts),
        cells: each(value.cells),
      });
      untyped.set(value.id, made);
    }
    return made;
  }

  /**
   * What a place of the written type `type` holds after a store of `value`, which was checked against it: a value the
   * walk does not know, or that comes from outside, is of the type, and a store no part of which fits leaves the place
   * as it was typed (V30 §12).
   */
  public fitted(value: Value, type: Value): Value {
    return this.#fit(value, type);
  }

  #fittedPart(part: Value, type: Value): Value {
    return this.#madeOtherwise(part, (at) => this.#fit(at, type), this.#typed.of(-1, type.id));
  }

  /** What signs a part that a written type (-1) or a test for one (-2) made what it is, by that type. */
  readonly #typed = new Numbers(EMPTY);

  /** A part as `change` leaves it: signed by `maker` where something else stands below it than its stores put in. */
  #madeOtherwise(part: Value, change: (part: Value) => Value, maker: number): Value {
    const made = change(part);
    if (made === part || part.by === null || made.by === null) return made;
    const { element, parts, cells } = part;
    if (made.element === element && made.parts === parts && made.cells === cells) return made;
    const { as } = part;
    return this.#with(this.put(change(this.#writtenOut(part)), maker), { as });
  }

  #fit(value: Value, type: Value): Value {
    if (value === type || value === this.nothing || (type.marks & (UNKNOWN | OUTSIDE)) !== 0)
      return value;
    const kinds = value.kinds & type.kinds;
    if (kinds === 0 || (value.marks & (UNKNOWN | OUTSIDE)) !== 0) return type;
    let made = this.#fitted.known.get(value.id, type.id);
    if (made === undefined) {
      const { element } = type;
      made = this.#with(value, {
        kinds: kinds | ((kinds & WHOLE) === 0 ? 0 : type.kinds & FRACTION),
        marks: (value.marks & ~(UNION | UNSETTLED)) | (type.marks & UNION),
        ...(element === null || (kinds & COLLECTIONS) === 0
          ? {}
          : {
              // (a collection of a written union takes every member, whatever it holds)
              element:
                // (what stands with the stores of a grown part, an open type says nothing of)
                value.element === null && (value.marks & GROWN) !== 0 && element === this.unknown
                  ? null
                  : value.element === null || (element.marks & UNION) !== 0
                    ? element
                    : this.#fittedPart(value.element, element),
              cells: this.#cells(
                value.cells,
                element,
                (part) => this.#fittedPart(part, element),
                this.#fitted.cells,
              ),
            }),
        parts: this.trees.merge(value.parts, type.parts, this.#fitted.parts),
      });
      this.#fitted.known.set(value.id, type.id, made);
    }
    return made;
  }

  // What a test shows of a value

  /** What a value is of which a test for `type` holds; where none it may be passes, the type, for the code that is there. */
  #passingPart(part: Value, type: Value): Value {
    // (a test of what stands below a grown part reads it from its stores)
    const reads = (part.marks & GROWN) !== 0 && type.element !== null && type !== this.unknown;
    const at = reads && type.element !== this.unknown ? this.#writtenOut(part) : part;
    const passed = (one: Value): Value => this.passing(one, type);
    return this.#madeOtherwise(at, passed, this.#typed.of(-2, type.id));
  }

  public passing<V extends Value>(value: V, type: Value): V;
  public passing(value: Value, type: Value): Value {
    if (type === this.unknown) return value;
    const whole = (type.kinds & (WHOLE | FRACTION)) === WHOLE ? PROVED : 0;
    const kinds = value.kinds & type.kinds;
    const open = (value.marks & (UNKNOWN | OUTSIDE)) !== 0;
    if (kinds === 0 || open)
      return this.#with(type, {
        marks:
          (type.marks & ~UNION) |
          whole |
          (several(type.kinds) ? UNSETTLED : 0) |
          (open ? 0 : UNMET),
      });
    const element =
      value.element === null || type.element === null || (kinds & COLLECTIONS) === 0
        ? value.element
        : this.#passingPart(value.element, type.element);
    return this.#with(value, {
      kinds,
      marks: (value.marks & ~UNASKED) | whole,
      element,
      ...(element === value.element ? {} : { cells: null, length: -1 }),
    });
  }

  /** What a value is of which a test for `type` fails: a kind goes only where the type holds all of it. */
  public failing<V extends Value>(value: V, type: Value): V;
  public failing(value: Value, type: Value): Value {
    if (value === this.unknown || type === this.unknown) return value;
    let gone = type.kinds & ~(COLLECTIONS | OBJECT);
    if ((type.marks & SEVERAL) === 0 && this.#covers(type.element, value.element))
      gone |= type.kinds & COLLECTIONS;
    if ((type.kinds & OBJECT) !== 0 && (type.marks & PARTIAL) !== 0) gone |= OBJECT;
    const kinds = value.kinds & ~gone;
    if (kinds === 0 && (value.marks & OUTSIDE) === 0) return this.nothing;
    return this.#with(value, {
      kinds,
      marks: (gone & NULL) === 0 ? value.marks : value.marks & ~UNASKED,
    });
  }

  /** Whether every element `held` may be is one of `type`. */
  // DEPTH: `DEEPEST`: each call compares the elements one level down
  #covers(type: Value | null, held: Value | null): boolean {
    if (held === null || type === this.unknown) return true;
    if (type === null || (held.marks & (UNKNOWN | OUTSIDE)) !== 0) return false;
    if ((held.kinds & ~type.kinds) !== 0) return false;
    if ((held.kinds & OBJECT) !== 0 && (type.marks & PARTIAL) === 0) return false;
    if ((held.kinds & COLLECTIONS) === 0) return true;
    return (type.marks & SEVERAL) === 0 && this.#covers(type.element, this.whole(held).element);
  }
}

// (out here: a function made in a method may hold what the method belongs to)
function readerOf(ended: Values, charge: () => void): (part: Value) => Value {
  const nobody: Askers = { reads: () => true, grew: () => undefined, heldBack: () => undefined };
  const values = new Values(charge, nobody, ended);
  return (part) => values.whole(part);
}
