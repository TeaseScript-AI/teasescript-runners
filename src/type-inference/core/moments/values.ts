import type { ValueKind } from "../../../values/value-kinds.js";
import {
  type Allowed,
  EVERY,
  FRACTION,
  kindBits,
  KINDS,
  NULL,
  WHOLE,
} from "../narrowing/kind-bits.js";
import { drop, find, type Held, keep, type Merge, type Tree, Trees } from "./maps.js";
import { Pairs } from "./pairs.js";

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
/** What its place ever took, read where this moment is not known. */
export const SUMMED: Marks = 1 << 6;
/** A test proved its number whole, whatever its place may hold. */
const PROVED: Marks = 1 << 7;
/** No value passes the test before it: it is what the code there is written for, and brings nothing to a place. */
export const UNMET: Marks = 1 << 8;

/** A type of several collection types, whose elements stand joined in it: no failed test for it rules a collection out. */
export const SEVERAL: Marks = 1 << 9;
/**
 * What any call may pass: what this has no word on may be anything, a property that is not among its parts, or an element
 * where it has none.
 */
export const OPEN: Marks = 1 << 10;

export const LIST = kindBits("list");
export const SET = kindBits("set");
export const DICT = kindBits("dict");
export const OBJECT = kindBits("object");
export const COLLECTIONS = LIST | SET | DICT;
/** Deeper structures than this are not known: a list put into itself on each turn of a loop must end. */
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
  /** The types of a collection that it is none of, by a failed test each; only of what any call may pass. */
  readonly without: Tree<Value> | null;
}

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

/** The fields of a value, but what is worked out from them. */
type Made = Partial<Omit<Value, "id" | "depth">>;
type Known<T> = Map<number, T>;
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

export class Values {
  #made = 0;
  readonly #values = new Map<string, Value>();
  /** The number of each property name met. */
  readonly names = new Map<string, number>();
  readonly #joins = new Pairs<Value>();
  readonly trees: Trees<Value>;
  /** The value of code that gives none: nothing arrives. */
  readonly nothing: Value;
  readonly unknown: Value;
  /** Data from outside, `null` among what it may be. */
  readonly outside: Value;
  /** What any call may pass a parameter without a written type. */
  readonly any: Value;

  /** `charge` is called once for each value and each tree made. */
  public constructor(private readonly charge: () => void) {
    const next = (): number => {
      charge();
      return ++this.#made;
    };
    this.trees = new Trees(next);
    this.nothing = this.of(0);
    this.unknown = this.of(0, { marks: UNKNOWN });
    this.outside = this.of(NULL, { marks: OUTSIDE });
    this.any = this.of(EVERY, { marks: OPEN, element: null, parts: null });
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
  public of(kinds: Allowed, made: Made = {}): Value {
    const unsaid = (kinds & COLLECTIONS) === 0 ? null : this.unknown;
    const { element = unsaid, parts = null, cells = null, length = -1 } = made;
    const without = (kinds & COLLECTIONS) === 0 ? null : (made.without ?? null);
    let { marks = 0 } = made;
    if (made.parts === undefined && (kinds & OBJECT) !== 0) marks |= PARTIAL;
    if ((kinds & WHOLE) === 0 || (kinds & FRACTION) !== 0) marks &= ~PROVED;
    if ((kinds & NULL) !== 0) marks &= ~UNASKED;
    const depth = 1 + Math.max(element?.depth ?? 0, parts?.depth ?? 0, cells?.depth ?? 0);
    if (depth > DEEPEST) return this.unknown;
    const key = `${kinds}.${marks}.${element?.id ?? 0}.${parts?.id ?? 0}.${cells?.id ?? 0}.${length}.${without?.id ?? 0}`;
    let value = this.#values.get(key);
    if (value === undefined) {
      this.charge();
      value = { id: ++this.#made, depth, kinds, marks, element, parts, cells, length, without };
      this.#values.set(key, value);
    }
    return value;
  }

  /** `value` with some fields replaced. */
  public with(value: Value, made: Made): Value {
    return value === this.unknown
      ? value
      : this.of(made.kinds ?? value.kinds, { ...value, ...made });
  }

  /** What `a` or `b` may be. At most `DEEPEST` times a map's 33 calls deep: each joins two values one level down. */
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
      const collections = [a, b].filter((value) => (value.kinds & COLLECTIONS) !== 0);
      joined = this.of(kinds, {
        marks,
        element: this.#either(this.#elementOf(a), this.#elementOf(b)),
        parts: this.trees.merge(a.parts, b.parts, this.#sums[this.#lacks(a)]![this.#lacks(b)]!),
        cells,
        length,
        without:
          collections.length === 2
            ? this.trees.merge(a.without, b.without, this.trees.agreed)
            : (collections[0]?.without ?? null),
      });
      this.#joins.set(first, second, joined);
    }
    return joined;
  }

  #either(a: Value | null, b: Value | null): Value | null {
    return a === null ? b : b === null ? a : this.join(a, b);
  }

  /** What stands for a collection's elements; `null` where it had none. */
  #elementOf({ element, marks }: Value): Value | null {
    return element === null && (marks & OPEN) !== 0 ? this.any : element;
  }

  /** What a property is that a value has no part for: 0, not there; 1, data from outside; 2, not known; 3, anything. */
  #lacks({ marks }: Value): 0 | 1 | 2 | 3 {
    if ((marks & PARTIAL) !== 0) return 2;
    return (marks & OUTSIDE) !== 0 ? 1 : (marks & OPEN) !== 0 ? 3 : 0;
  }

  readonly #lacking = [0, 1, 2, 3].map((lacks) => {
    const known = new Map<number, Tree<Value> | null>();
    if (lacks === 0) return keep;
    return (tree: Tree<Value>) =>
      this.trees.each(
        tree,
        (value) => this.join(value, [this.nothing, this.outside, this.unknown, this.any][lacks]!),
        known,
      );
  });
  /** The joins of two objects' parts, by what a part is that the left one (first) or the right one lacks. */
  readonly #sums: readonly (readonly Merge<Value>[])[] = [0, 1, 2, 3].map((left) =>
    [0, 1, 2, 3].map((right) => ({
      left: this.#lacking[right]!,
      right: this.#lacking[left]!,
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
  public madeOf(owner: Value, given: Value): Value {
    return (owner.marks & UNMET) === 0 || given === this.nothing
      ? given
      : this.with(given, { marks: given.marks | UNMET });
  }

  // What stands below a value

  /** A part as its owner's marks leave it. */
  #under(owner: Value, part: Value): Value {
    return this.#dated(owner, (owner.marks & OUTSIDE) === 0 ? part : this.join(part, this.outside));
  }

  /** A part known only for every moment, where its owner is. */
  #dated({ marks }: Value, part: Value): Value {
    return (marks & SUMMED) === 0 ? part : this.with(part, { marks: part.marks | SUMMED });
  }

  /** An element of a collection, whichever it is. */
  public element(owner: Value): Value {
    return owner === this.unknown
      ? owner
      : this.#under(owner, this.#elementOf(owner) ?? this.nothing);
  }

  /** The element at a position, its number as wide as the whole list's (V30 §16). */
  public cell(owner: Value, position: number): Value {
    const own = this.placed(owner, position) ? find(owner.cells, position) : null;
    return own === null || owner.element === null
      ? this.element(owner)
      : this.#under(owner, this.widened(own, owner.element));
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
  public part(owner: Value, name: number): Value {
    if (owner === this.unknown) return owner;
    // (what a call passes may be a built-in value or an object, whose own property may be anything)
    const open = (owner.marks & OPEN) !== 0;
    // (a built-in value computes its property, and a handle's or a speaker's may change by another name, V30 §12, §37)
    if (!open && (owner.kinds & ~(OBJECT | NULL)) !== 0) return this.unknown;
    const own = find(owner.parts, name);
    if (own !== null) return this.#dated(owner, own);
    if ((owner.marks & (OUTSIDE | PARTIAL)) === OUTSIDE) return this.outside;
    if ((owner.marks & PARTIAL) !== 0) return this.unknown;
    return this.#under(owner, open ? this.any : this.nothing);
  }

  // What a change leaves

  /** A collection with one more element; at its end where `last`. */
  public added(owner: Value, element: Value, last: boolean): Value {
    if (owner === this.unknown) return owner;
    const listed = last && owner.length >= 0 && (owner.kinds & LIST) !== 0;
    return this.with(owner, {
      element: this.#either(this.#elementOf(owner), element),
      cells: listed ? this.trees.set(owner.cells, owner.length, element) : null,
      length: listed ? owner.length + 1 : -1,
      without: null,
    });
  }

  /** A list with the element at a known position replaced. */
  public replaced(owner: Value, position: number, element: Value): Value {
    return this.with(owner, {
      element: this.#either(owner.element, element),
      cells: this.trees.set(owner.cells, position, element),
      without: null,
    });
  }

  public property(owner: Value, name: number, part: Value): Value {
    return this.with(owner, { parts: this.trees.set(owner.parts, name, part) });
  }

  /** A collection whose elements may stand elsewhere, or be gone. */
  public unplaced(owner: Value): Value {
    return this.with(owner, { cells: null, length: -1 });
  }

  /** A collection without its elements, which keeps what they were: that is still its type (V30 §12). */
  public emptied(owner: Value): Value {
    return this.with(owner, {
      element: this.#kindOnly(owner.element),
      cells: null,
      length: (owner.kinds & LIST) !== 0 ? 0 : -1,
      without: null,
    });
  }

  /** What an element was, without what decides no kind: `null` and data from outside. */
  #kindOnly(element: Value | null): Value | null {
    if (element === null || element === this.unknown) return element;
    const kinds = element.kinds & ~NULL;
    return kinds === 0 ? null : this.with(element, { kinds, marks: element.marks & ~OUTSIDE });
  }

  /** What a copy into a place without a written type takes: a written union's member, or none of several (V30 §12). */
  public copied(value: Value): Value {
    if ((value.marks & UNION) === 0) return value;
    return this.with(value, {
      marks: (value.marks & ~UNION) | (several(value.kinds) ? UNSETTLED : 0),
    });
  }

  readonly #stored = relabel(({ marks }) => marks & ~(PROVED | UNASKED));
  readonly #asked = relabel(({ marks }) => marks & ~UNASKED);
  readonly #begun = relabel(({ marks, kinds }) =>
    (kinds & NULL) === 0 && (kinds !== 0 || (marks & OUTSIDE) !== 0) ? marks | UNASKED : marks,
  );
  readonly #counted = relabel(({ marks }) => marks & ~UNMET);
  readonly #everyMoment = relabel(
    ({ marks }) => marks & ~(PROVED | UNASKED | SUMMED | UNMET),
    false,
  );

  /** A value as a store hands it on: what a test proved of the place it came from stays behind (V30 §12). */
  public stored(value: Value): Value {
    return this.#relabelled(value, this.#stored);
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
      made = this.with(value, {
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

  // What a place's type makes of a value

  /** One relation of a value to a type, over each level both have. */
  #relation(
    level: (value: Value, type: Value) => Value,
    right: Merge<Value>["right"],
  ): {
    readonly known: Pairs<Value>;
    readonly parts: Merge<Value>;
    readonly cells: (cells: Tree<Value> | null, type: Value) => Tree<Value> | null;
  } {
    const cells = new Map<number, Known<Tree<Value> | null>>();
    return {
      known: new Pairs(),
      parts: { left: keep, right, both: level, same: keep, known: new Pairs() },
      cells: (tree, type) => {
        let known = cells.get(type.id);
        if (known === undefined) cells.set(type.id, (known = new Map()));
        return this.trees.each(tree, (value) => level(value, type), known);
      },
    };
  }

  readonly #widened = this.#relation((value, type) => this.widened(value, type), drop);

  /**
   * A value read from a place that over the whole script is `type`: a number of a `number` place is a `number`, and an
   * empty collection has the element type its place has (V30 §12). A place that took what is not known may have taken a
   * fraction; one that took what a call may pass says nothing of the numbers the function itself puts there.
   */
  // DEPTH: `DEEPEST` times a map's 33: each call reads a value one level down
  public widened(value: Value, type: Value): Value {
    if (type === this.unknown) return this.#untyped(value);
    if (value === type || value.kinds === 0 || type.kinds === 0) return value;
    if ((type.marks & OPEN) !== 0) return value;
    let made = this.#widened.known.get(value.id, type.id);
    if (made === undefined) {
      const wider = (value.kinds & WHOLE) !== 0 && (value.marks & PROVED) === 0;
      const { element } = type;
      const own = this.#elementOf(value);
      made = this.with(value, {
        kinds: value.kinds | (wider ? type.kinds & FRACTION : 0),
        ...(element === null || (value.kinds & COLLECTIONS) === 0
          ? {}
          : {
              element: own === null ? this.#kindOnly(element) : this.widened(own, element),
              cells: this.#widened.cells(value.cells, element),
            }),
        parts: this.trees.merge(value.parts, type.parts, this.#widened.parts),
      });
      this.#widened.known.set(value.id, type.id, made);
    }
    return made;
  }

  readonly #fitted = this.#relation((value, type) => this.fitted(value, type), keep);

  readonly #untypedValues: Known<Value> = new Map();
  readonly #untypedMaps: Known<Tree<Value> | null> = new Map();
  readonly #openedValues: Known<Value> = new Map();
  readonly #openedMaps: Known<Tree<Value> | null> = new Map();

  /** A written type as a call may fill it: what it leaves unsaid, the parts of an `object`, may be anything. */
  // DEPTH: `DEEPEST` times a map's 33: each call opens a type one level down
  public opened(type: Value): Value {
    if (type === this.unknown) return this.any;
    if ((type.kinds & (COLLECTIONS | OBJECT)) === 0) return type;
    let made = this.#openedValues.get(type.id);
    if (made === undefined) {
      made = this.with(type, {
        marks: (type.marks & PARTIAL) === 0 ? type.marks : (type.marks & ~PARTIAL) | OPEN,
        element: type.element === null ? null : this.opened(type.element),
        parts: this.trees.each(type.parts, (part) => this.opened(part), this.#openedMaps),
      });
      this.#openedValues.set(type.id, made);
    }
    return made;
  }

  /** A value of a place whose type is not known: a number may be a fraction, unless a test proved it whole. */
  // DEPTH: `DEEPEST` times a map's 33: each call reads a value one level down
  #untyped(value: Value): Value {
    const { kinds, marks, element } = value;
    if ((kinds & (WHOLE | FRACTION)) === WHOLE && (marks & PROVED) === 0) return this.unknown;
    if ((kinds & (COLLECTIONS | OBJECT)) === 0) return value;
    let made = this.#untypedValues.get(value.id);
    if (made === undefined) {
      const each = (tree: Tree<Value> | null): Tree<Value> | null =>
        this.trees.each(tree, (part) => this.#untyped(part), this.#untypedMaps);
      const none = (kinds & COLLECTIONS) === 0 ? null : this.unknown;
      made = this.with(value, {
        element: element === null ? none : this.#untyped(element),
        parts: each(value.parts),
        cells: each(value.cells),
      });
      this.#untypedValues.set(value.id, made);
    }
    return made;
  }

  /**
   * What a place of the written type `type` holds after a store of `value`, which was checked against it: a value the
   * walk does not know, or that comes from outside, is of the type, and a store no part of which fits leaves the place
   * as it was typed (V30 §12).
   */
  // DEPTH: `DEEPEST` times a map's 33: each call fits a value one level down
  public fitted(value: Value, type: Value): Value {
    if (value === type || value === this.nothing || (type.marks & (UNKNOWN | OUTSIDE)) !== 0)
      return value;
    const kinds = value.kinds & type.kinds;
    if (kinds === 0 || (value.marks & (UNKNOWN | OUTSIDE)) !== 0) return type;
    let made = this.#fitted.known.get(value.id, type.id);
    if (made === undefined) {
      const open = (value.marks & OPEN) !== 0;
      const { element, marks, parts } = open ? this.opened(type) : type;
      made = this.with(value, {
        kinds: kinds | ((kinds & WHOLE) === 0 ? 0 : type.kinds & FRACTION),
        marks: (value.marks & ~(UNION | UNSETTLED | OPEN)) | (marks & (UNION | OPEN)),
        ...(element === null || (kinds & COLLECTIONS) === 0
          ? {}
          : {
              // (a collection of a written union takes every member, whatever it holds)
              element:
                value.element === null || (element.marks & UNION) !== 0
                  ? element
                  : this.fitted(value.element, element),
              cells: this.#fitted.cells(value.cells, element),
            }),
        parts: this.trees.merge(value.parts, parts, this.#fitted.parts),
      });
      this.#fitted.known.set(value.id, type.id, made);
    }
    return made;
  }

  // What a test shows of a value

  /** The kinds a value may be of where it is tested for `type`: no collection, where that test failed before. */
  public kindsFor(value: Value, type: Value): Allowed {
    const failed = find(value.without, type.id) !== null;
    return failed ? value.kinds & ~(type.kinds & COLLECTIONS) : value.kinds;
  }

  /** What a value is of which a test for `type` holds; where none it may be passes, the type, for the code that is there. */
  // DEPTH: `DEEPEST` times a map's 33: each call tests a value one level down
  public passing(value: Value, type: Value): Value {
    if (type === this.unknown) return value;
    const whole = (type.kinds & (WHOLE | FRACTION)) === WHOLE ? PROVED : 0;
    const kinds = this.kindsFor(value, type) & type.kinds;
    const open = (value.marks & (UNKNOWN | OUTSIDE)) !== 0;
    if (kinds === 0 || open)
      return this.with(type, {
        marks:
          (type.marks & ~UNION) |
          whole |
          (several(type.kinds) ? UNSETTLED : 0) |
          (open ? 0 : UNMET),
      });
    if ((value.marks & OPEN) !== 0) {
      const shown = this.opened(type);
      return this.with(shown, {
        kinds,
        marks: (shown.marks & ~UNION) | whole | (several(kinds) ? UNSETTLED : 0),
        parts: this.trees.merge(value.parts, shown.parts, this.trees.over),
      });
    }
    const element =
      value.element === null || type.element === null || (kinds & COLLECTIONS) === 0
        ? value.element
        : this.passing(value.element, type.element);
    return this.with(value, {
      kinds,
      marks: (value.marks & ~UNASKED) | whole,
      element,
      ...(element === value.element ? {} : { cells: null, length: -1 }),
    });
  }

  /** What a value is of which a test for `type` fails: a kind goes only where the type holds all of it. */
  public failing(value: Value, type: Value): Value {
    if (value === this.unknown || type === this.unknown) return value;
    let gone = type.kinds & ~(COLLECTIONS | OBJECT);
    const element = this.#elementOf(value);
    if ((type.marks & SEVERAL) === 0 && this.#covers(type.element, element))
      gone |= type.kinds & COLLECTIONS;
    if ((type.kinds & OBJECT) !== 0 && (type.marks & PARTIAL) !== 0) gone |= OBJECT;
    const kinds = value.kinds & ~gone;
    if (kinds === 0 && (value.marks & OUTSIDE) === 0) return this.nothing;
    return this.with(value, {
      kinds,
      marks: (gone & NULL) === 0 ? value.marks : value.marks & ~UNASKED,
      ...(((element?.marks ?? 0) & OPEN) !== 0 && (kinds & type.kinds & COLLECTIONS) !== 0
        ? { without: this.trees.set(value.without, type.id, type) }
        : {}),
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
    return (type.marks & SEVERAL) === 0 && this.#covers(type.element, held.element);
  }
}
