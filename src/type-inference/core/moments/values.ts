import { compileChild, type CompileTask, runCompileTask } from "../../../compile-continuation.js";
import type { ValueKind } from "../../../values/value-kinds.js";
import type { PlaceId } from "../../graph.js";
import { unitsBeyond } from "../budget.js";
import { type Allowed, FRACTION, kindBits, KINDS, NULL, WHOLE } from "../narrowing/kind-bits.js";
import { drop, find, type Fold, folded, type Held, keep, type Merge, pairOf, type Tree, Trees } from "./maps.js";

/*
 * What a value may be, as the moment table's walk holds it: the kinds it may be of, and in a word of their own the marks
 * that say how that is known. A value never changes and there is one object per content, so a copy is a pointer.
 */

/** How a value is known, as bits beside its kinds. */
export type Marks = number;
/** From this number on, `Value.from` names a part of a parameter (`Values.partFrom`). */
const PARTS_FROM = 2 ** 40;
/** Nothing is known of it; it has no kinds and no parts, and what is made of it is not known either. */
export const UNKNOWN: Marks = 1 << 0;
/** Beside its kinds it may be data from outside, of any kind, which decides none (V30 §12). */
export const OUTSIDE: Marks = 1 << 1;
/** An object that may have properties beside its parts, of which nothing is known. */
export const PARTIAL: Marks = 1 << 2;
/**
 * The value of a written union, or of a part that a written type leaves open, of which a copy takes the kinds it has at
 * that moment (V30 §12).
 */
export const UNION: Marks = 1 << 3;
/** A copy of such a value that was of several kinds, or a join of tests that proves several families: it decides none. */
export const UNSETTLED: Marks = 1 << 4;
/**
 * A body found it so when it began and has not changed or tested it: a read of its variable there gives all that the
 * variable may hold (`uninherited`), for the body does not inherit the tests around it (V30 §13).
 */
export const UNASKED: Marks = 1 << 5;
/** What its place ever took, read where this moment is not known. */
export const SUMMED: Marks = 1 << 6;
/** A test proved its number whole, whatever its place may hold. */
const PROVED: Marks = 1 << 7;
/** No value passes the test before it: it is what the code there is written for, and brings nothing to a place. */
export const UNMET: Marks = 1 << 8;

/** A test, and no store, says what kinds it is not of: on every way there (TRIAL). */
export const CHECKED: Marks = 1 << 10;
/** A body found it so when it began, and no check stood around the body when it was called or set (TRIAL). */
export const UNCHECKED: Marks = 1 << 11;
/** A test took a `null` from it that some way brought, and no store has replaced it since (TRIAL). */
export const TAKEN: Marks = 1 << 13;

/** It came by a parameter: another call may bring another kind, `null` or an empty collection. */
export const PASSED: Marks = 1 << 12;
/** What an empty collection comes to hold later: a copy of the collection does not take it. */
export const BORROWED: Marks = 1 << 14;
/** Beside the data from outside, a `null` of the script's own, but for a default that stands in for that data. */
export const NULLED: Marks = 1 << 15;
/** A number that may be whole or not, of which nobody says which: it makes no place a `number`. */
export const EITHER: Marks = 1 << 16;
/** A number that on some way is whole and on another not, or that is whole in a place of numbers. */
export const MIXED: Marks = 1 << 18;
/**
 * The data from outside beside its own kinds is held to nothing, as a load by a computed key (V30 §25) or a `return` of
 * an unknown type (V30 §17) gives it: its own kinds decide nothing while no place has checked it.
 */
export const LOOSE: Marks = 1 << 17;
/** A written collection without an element type. Its fallback cannot supply that type (V30 §18). */
export const OPEN_ELEMENT: Marks = 1 << 20;
/** What an operation gives of a value from outside: of one of its kinds, and which one that value decides. */
export const ONE_OF: Marks = 1 << 19;
/** Of these, what arithmetic gives whose operands are all unknown: a value of unknown type, which binds no store (V30 §12). */
export const RECKONED: Marks = 1 << 22;
/** A known fallback types the result even though a value from outside still needs checking (V30 §§16, 18, 40). */
export const DEFAULTED: Marks = 1 << 21;
/** Its variable is not there yet: no declaration has given it a value on any way here (V30 §14). */
const UNDECLARED: Marks = 1 << 23;
export const untypedOutside = ({ outside, marks }: Value): boolean => outside && (marks & DEFAULTED) === 0;
/** Refs of data from outside: no place has checked it yet, and which place did is not known. */
export const RAW = 0;
export const LOST = 1;
/** The place of a reference in a value that a variable holds: that variable itself, named where it is read (`readFrom`). */
const HERE = -2;
/** In `Value.has`: data from outside, a reference, what a body found when it began, a copy of a parameter. */
export const OPEN = 1 << 0;
export const REFERS = 1 << 1;
export const ASKS = 1 << 2;
export const COPIES = 1 << 3;
/** A speaker at this level or in one of the parts. */
export const HAS_SPEAKER = 1 << 4;
/** The step to what a `for` goes through: a dict's keys, any other collection's elements. */
export const EACH = "#each";

/** A type of several collection types, whose elements stand joined in it: no failed test for it rules a collection out. */
export const SEVERAL: Marks = 1 << 9;

export const LIST = kindBits("list");
export const SET = kindBits("set");
export const DICT = kindBits("dict");
export const OBJECT = kindBits("object");
export const SPEAKER = kindBits("speaker");
const BOOLEAN = kindBits("boolean");
export const COLLECTIONS = LIST | SET | DICT;
/** Deeper structures than this are not known: a list put into itself on each turn of a loop must end. */
export const DEEPEST = 14;
/** In `Value.by`: what no store is named for, as a written type's own kinds. */
export const NOBODY = 0;

/**
 * A value: its `kinds` are all that it may be of, but only where it is known. So they can be read only behind `known`,
 * and TypeScript names the value that nobody asked about. `mayBe` and `isOnly` ask at once.
 */
export type Value = KnownValue | OutsideValue | UnknownValue;
/** A value of which `unknown` was asked, so that it names kinds; whether that is all of them, `outside` says. */
export type NamedValue = KnownValue | OutsideValue;

export interface KnownValue extends AnyValue {
  readonly known: true;
  readonly outside: false;
  readonly unknown: false;
  /** All the kinds that it may be of. */
  readonly kinds: Allowed;
  /** Those of its kinds that a way itself brings, with nothing since that may have changed or tested it (TRIAL). */
  readonly bare: Allowed;
}

/** Data from outside may come beside the kinds that the script itself brings, which it names (`namedKinds`). */
export interface OutsideValue extends AnyValue {
  readonly known: false;
  readonly outside: true;
  readonly unknown: false;
}

/** Nothing is known of it (`Values.unknown`): it names no kinds at all, so that none is there says nothing. */
export interface UnknownValue extends AnyValue {
  readonly known: false;
  readonly outside: false;
  readonly unknown: true;
}

/** Compare with it. Who stores that no value comes says why: `values.none(why)`. */
export interface NoneWithoutReason extends Held {}

/**
 * Why no value comes. That nobody knows, that it is not given or not declared yet is none of these: that is
 * `values.unknown`, or a word of its own.
 */
export type WhyNone =
  /** Code that is not reached, a call that does not come back. */
  | "no way leads there"
  /** Of the walk, which asks again when it does; what the script has not done yet at a moment is not this. */
  | "the walk has not come there yet"
  /** What a join starts with. */
  | "a sum of no parts"
  | "the collection holds none"
  | "no value passes the test"
  /** What a store gives that only takes something away. */
  | "the store only takes away"
  /** An operand or an owner that never comes. */
  | "what it is made of never comes"
  /** A map that is a set of keys. */
  | "only the key counts";

/** Compare with it. Who stores data from outside says whose it is: `values.fromOutside(whose)`. */
export interface OutsideWithoutSource extends Held {}

/**
 * Whose data from outside is: it may be of any kind but a speaker (V30 §37), and the place that takes it checks it. What
 * nobody followed is none of these: that is `values.unknown`.
 */
export type WhoseOutside =
  | "the host's"
  /** What `load`, `fromJson` or a timer's or medium's own property gives. */
  | "the player's or a save's"
  /** A written `list`, `object` or a parameter that takes anything. */
  | "of a type that takes any value"
  /** A place that no store decides, read. */
  | "of a place without a type"
  | "made of other data from outside"
  /** A field of a speaker to which no store in the script may bring a speaker. */
  | "of a speaker's field that holds no speaker";

interface AnyValue extends Held {
  /** Identities of a speaker reference, or null where any speaker may arrive. */
  readonly speakers: Tree<Value> | null;
  readonly marks: Marks;
  /** The parameter it is an unchanged copy of, on every way since its function was called; -1 where of none (TRIAL). */
  readonly from: number;
  /**
   * Where it is a copy on some way only, or of another parameter on each: what each brought, by its `from` (`wayOf`), and
   * together what is no copy; `null` where `from` says it for every way.
   */
  readonly ways: Tree<Value> | null;
  /** The join of its elements, those it lost included; `null` where it had none. */
  readonly element: Value | null;
  /** An object's properties by their names' numbers. */
  readonly parts: Tree<Value> | null;
  /** The properties, each with no value here, that an object it may be does not have on every way there (V30 §15). */
  readonly mayLack: Tree<Value> | null;
  /** Of a yes or no: the saved tests of which it is the answer on some way, by their numbers (`Script.saved`). */
  readonly answers: Tree<Value> | null;
  /** A list's elements by position or a dict's entries by a known text key. */
  readonly cells: Tree<Value> | null;
  /** A list's length where every way gives it the same; `null` where not, and beside another collection. */
  readonly length: number | null;
  /** Which list position this index names when its last store is a known literal, else -1. */
  readonly position: number;
  /** Of data from outside: the places that checked it, by their numbers (`Values.refTo`); `null` where none did. */
  readonly refs: Tree<Value> | null;
  /**
   * The stores that brought it, by their numbers, each with the kinds it brought; a kind that none has is `NOBODY`'s.
   * `null` but in the walk that names lines (`sources.ts`).
   */
  readonly by: Tree<Value> | null;
}

/** On which arm of `Value` a value with these marks stands. */
const armOf = (marks: Marks) => ({
  known: (marks & (UNKNOWN | OUTSIDE)) === 0,
  outside: (marks & OUTSIDE) !== 0,
  unknown: (marks & UNKNOWN) !== 0,
});

/** Whether it may be of one of `kinds`; where it is not known, it may. */
export const mayBe = (value: Value, kinds: Allowed): boolean => !value.known || (value.kinds & kinds) !== 0;

/** Whether it is of `kinds` and of no other; where it is not known, that is not said. */
export const isOnly = (value: Value, kinds: Allowed): boolean =>
  value.known && value.kinds !== 0 && (value.kinds & ~kinds) === 0;

/**
 * The kinds it names, once `unknown` was asked. Beside them data from outside may come (`outside`): that a kind is
 * missing here says nothing then.
 */
// EVIDENCE: invariant: `Values.of` gives every value its `kinds`; the type hides them where they are not all.
export const namedKinds = (value: NamedValue): Allowed => (value as KnownValue).kinds;
/** As `namedKinds`, of `KnownValue.bare`. */
// EVIDENCE: invariant: as `namedKinds`.
export const namedBare = (value: NamedValue): Allowed => (value as KnownValue).bare;

/** The position of a list's last element; -1 where that is not known. */
export const lastIn = ({ length }: Value): number => (length ?? 0) - 1;

/** The value kinds of `kinds`, a number that may be whole and not as `number`. */
export function kindsIn(kinds: Allowed): ValueKind[] {
  return KINDS.filter((kind, at) =>
    kind === "integer" ? (kinds & (WHOLE | FRACTION)) === WHOLE : (kinds & (1 << at)) !== 0,
  );
}

/** A test ruled out collections. An element left over from a wider value cannot arrive on this route. */
export function excludesElements(value: Value): boolean {
  const { marks, element } = value;
  return (
    !mayBe(value, COLLECTIONS) &&
    (marks & SUMMED) === 0 &&
    (element !== null || (marks & CHECKED) !== 0)
  );
}

/** Whether `kinds` holds two kinds or more beside `null`. */
const several = (kinds: Allowed): boolean => {
  const own = (kinds & FRACTION) === 0 ? kinds & ~NULL : kinds & ~(NULL | WHOLE);
  return (own & (own - 1)) !== 0;
};

/** Whether anything arrives by it that a place could take: a kind of its own, or data from outside. */
const holdsSome = (value: NamedValue): boolean => value.outside || value.kinds !== 0;

/** Whether a `null` of the script's own may arrive by it, not only one that data from outside may hold. */
const hasOwnNull = (value: NamedValue): boolean =>
  (namedKinds(value) & NULL) !== 0 && (!value.outside || (value.marks & NULLED) !== 0);

/** Whether a number of the value is certainly whole. */
// NOT KNOWN (value): adds MIXED, which only asks for a check
const alone = (value: NamedValue): boolean => (namedKinds(value) & (WHOLE | FRACTION)) === WHOLE;

/** The fields of a value, but what is worked out from them. */
type Made = Partial<Omit<KnownValue, "id" | "depth" | "known" | "outside" | "unknown">>;
type Known<T> = Map<number, T>;
/** The key in `Value.ways` of a `from`: a map's keys have 32 bits. Of what is no copy it is -1, as its `from`. */
const wayOf = (from: number): number => (from < PARTS_FROM ? from : PARTS_FROM - from - 2);
const fromOf = (way: number): number => (way >= -1 ? way : PARTS_FROM - way - 2);
/** Whether it is a copy of a parameter on some way. */
const copies = ({ from, ways }: Value): boolean => from >= 0 || ways !== null;
/** A change of each level of a value: the marks it takes away and adds, and whether list positions stay. `unknown` stays. */
interface Relabel {
  readonly marks: (value: NamedValue) => Marks;
  readonly bare: (value: NamedValue) => Allowed;
  readonly cells: boolean;
  /** Whether it stays a copy of a parameter. */
  readonly from?: false;
  /** Whether it changes nothing of a value that is no copy of a parameter. */
  readonly copiesOnly?: true;
  /** Whether it still says which properties an object may lack, and which tests a flag answers. */
  readonly says?: false;
  /** The stores that brought it from here on; without this they stay. */
  readonly by?: (value: NamedValue) => Tree<Value> | null;
  readonly known: Known<Value>;
  readonly maps: Known<Tree<Value> | null>;
}

// NOT KNOWN (namedBare): each relabel says itself what becomes of the marks
const relabel = (
  marks: (value: NamedValue) => Marks,
  cells = true,
  bare = namedBare,
): Relabel => ({
  marks,
  bare,
  cells,
  known: new Map(),
  maps: new Map(),
});
const unchanged = (): Relabel => relabel(({ marks }) => marks);
/** Beside kinds in one number: data from outside. */
const OPEN_SHARE = 1 << 30;

export class Values {
  #made = 0;
  readonly #values = new Map<string, Value>();
  /** The number of each property name met. */
  readonly names = new Map<string, number>();
  readonly #joins: Known<Value> = new Map();
  readonly trees: Trees<Value>;
  /** The value of code that gives none: nothing arrives. */
  readonly nothing: NoneWithoutReason;
  /** What a variable holds before its declaration runs. The code goes on without it, where `nothing` says that no way comes. */
  readonly undeclared: Value;
  readonly unknown: UnknownValue;
  /** Data from outside, `null` among what it may be. */
  readonly outside: OutsideWithoutSource;
  /** Of any kind, a speaker too, where nobody followed what a speaker's field holds; the place that takes it checks it. */
  readonly anything: Value;

  /** `charge` is called once for each value and each tree made, and for the steps of what is asked of them. */
  public constructor(public readonly charge: (units?: number) => void) {
    const next = (): number => {
      charge();
      return ++this.#made;
    };
    this.trees = new Trees(next);
    this.nothing = this.of(0);
    this.undeclared = this.of(0, { marks: UNDECLARED });
    // EVIDENCE: invariant: `armOf` puts what has the mark UNKNOWN on that arm.
    this.unknown = this.of(0, { marks: UNKNOWN }) as UnknownValue;
    this.outside = this.of(NULL, { marks: OUTSIDE, bare: 0 });
    this.anything = this.of(NULL | SPEAKER, { marks: OUTSIDE, bare: 0 });
  }

  /** That no value comes, and why. */
  public none(_why: WhyNone): Value {
    // EVIDENCE: invariant: `of` made it; its own type hides that, so that who stores it gives the reason.
    return this.nothing as Value;
  }

  /** Data from outside, and whose. */
  public fromOutside(_whose: WhoseOutside): Value {
    // EVIDENCE: invariant: `of` made it; its own type hides that, so that who stores it says whose it is.
    return this.outside as Value;
  }

  /** The places' parts that data from outside was checked by, by number; two numbers are taken. */
  readonly refs: { readonly place: number; readonly path: readonly string[] }[] = [
    { place: -1, path: [] },
    { place: -1, path: [] },
  ];
  readonly #refOf = new Map<string, number>();
  readonly #below = new Map<string, Tree<Value> | null>();

  /** The number of the part of a place at `path`. */
  public refTo(place: number, path: readonly string[]): number {
    if (path.length > DEEPEST) return LOST;
    const key = `${place} ${path.join(" ")}`;
    let ref = this.#refOf.get(key);
    if (ref === undefined) {
      this.charge(unitsBeyond(key.length));
      this.#refOf.set(key, (ref = this.refs.length));
      this.refs.push({ place, path });
    }
    return ref;
  }

  #childOf(ref: number, step: string): number {
    const { place, path } = this.refs[ref]!;
    return ref <= LOST ? ref : this.refTo(place, [...path, step]);
  }

  /** A part that only data from outside says anything of. */
  public outsideOf({ refs }: Value, step: string): Value {
    return refs === null
      ? this.fromOutside("made of other data from outside")
      : this.with(this.fromOutside("made of other data from outside"), { refs: this.#refsBelow(refs, step) });
  }

  readonly #named: string[] = [];
  /** The property's name that a number stands for. */
  public nameOf(id: number): string {
    if (this.#named.length <= id) for (const [name, at] of this.names) this.#named[at] = name;
    return this.#named[id]!;
  }

  /** The references of a join: of the values from outside alone, or of all their parts too (`whole`). */
  #refsOf(a: Value, b: Value, whole: boolean): Tree<Value> | null {
    if (a.refs === b.refs && whole) return a.refs;
    const open = [a, b].filter(({ marks }) => whole || (marks & OUTSIDE) !== 0);
    if (open.length < 2) return open[0]?.refs ?? null;
    if (a.refs === null && b.refs === null) return null;
    const raw = this.trees.set(null, RAW, this.none("only the key counts"));
    return this.trees.merge(a.refs ?? raw, b.refs ?? raw, this.#sum);
  }

  /** The references of the part at `step` of what `refs` name. */
  #refsBelow(refs: Tree<Value>, step: string): Tree<Value> {
    const key = `${refs.id} ${step}`;
    let below: Tree<Value> | null = this.#below.get(key) ?? null;
    if (below === null) {
      for (const [ref] of this.trees.entries(refs))
        below = this.trees.set(below, this.#childOf(ref, step), this.none("only the key counts"));
      this.#below.set(key, below!);
    }
    return below!;
  }

  #one(ref: number): Tree<Value> {
    return this.trees.set(null, ref, this.none("only the key counts"));
  }

  /** A part of `owner` with the references that it has by standing there. */
  #inherited(owner: Value, part: Value, step: string): Value {
    return owner.refs === null || part.refs !== null || (part.has & OPEN) === 0
      ? part
      : this.with(part, { refs: this.#refsBelow(owner.refs, step) });
  }

  /** A value as a part of one with the references `refs`: it says of its own only what differs from theirs. */
  #laid(refs: Tree<Value> | null, part: Value, step: string): Value {
    if (refs === null || (part.has & OPEN) === 0) return part;
    if (part.refs === null) return this.with(part, { refs: this.#one(RAW) });
    return part.refs === this.#refsBelow(refs, step) ? this.with(part, { refs: null }) : part;
  }

  /** Each part of a value changed, with its step from it. */
  #eachPart(value: Value, change: (part: Value, step: string) => Value): Value {
    return runCompileTask(this.#partsTask(value, change));
  }

  *#partsTask(value: Value, change: (part: Value, step: string) => Value | CompileTask<Value>): CompileTask<Value> {
    function* changed(part: Value, step: string): CompileTask<Value> {
      const made = change(part, step);
      return "id" in made ? made : yield* compileChild(made);
    }
    let { parts, cells } = value;
    for (const [name, part] of this.trees.entries(parts)) {
      const own = yield* changed(part, this.nameOf(name));
      if (own !== part) parts = this.trees.set(parts, name, own);
    }
    for (const [at, cell] of this.trees.entries(cells)) {
      const own = yield* changed(cell, "element");
      if (own !== cell) cells = this.trees.set(cells, at, own);
    }
    const element = value.element === null ? null : yield* changed(value.element, "element");
    return element === value.element && parts === value.parts && cells === value.cells
      ? value
      : this.with(value, { element, parts, cells });
  }

  readonly #openedValues = new Map<number, Value>();

  /** A value whose parts say themselves which places checked them, for one who goes through them all. Its arm stays. */
  public opened(value: NamedValue): NamedValue;
  public opened(value: Value): Value;
  public opened(value: Value): Value {
    if (value.refs === null || (inside(value) & OPEN) === 0) return value;
    let made = this.#openedValues.get(value.id);
    if (made === undefined) {
      made = this.#eachPart(value, (part, step) => this.#inherited(value, part, step));
      if (!value.outside) made = this.with(made, { refs: null });
      this.#openedValues.set(value.id, made);
    }
    return made;
  }

  /** A value that does not say itself which places checked it; its parts still may. */
  public bareOfRefs(value: Value): Value {
    return value.refs === null ? value : this.with(value, { refs: null });
  }

  /** A value whose references say instead what `to` makes of each. */
  public *referring(value: Value, to: (ref: number) => CompileTask<number>): CompileTask<Value> {
    if ((value.has & REFERS) === 0) return value;
    let refs: Tree<Value> | null = null;
    for (const [ref] of this.trees.entries(value.refs)) refs = this.trees.set(refs, yield* to(ref), this.none("only the key counts"));
    const change = (part: Value) => this.referring(part, to);
    const made = yield* this.#partsTask(value, change);
    const ways = value.ways === null ? null : yield* this.trees.eachTask(value.ways, change, new Map());
    return this.with(made, { refs, ways });
  }

  /** The places that checked something of a value. */
  // DEPTH: `DEEPEST`: each call reads a value one level down
  public placesIn(value: Value, into = new Set<PlaceId>()): Set<PlaceId> {
    if ((value.has & REFERS) === 0) return into;
    this.charge();
    for (const [ref] of this.trees.entries(value.refs)) {
      const { place } = this.refs[ref]!;
      if (place >= 0) into.add(place as PlaceId);
    }
    if ((inside(value) & REFERS) === 0) return into;
    if (value.element !== null) this.placesIn(value.element, into);
    for (const [, part] of this.trees.entries(value.parts)) this.placesIn(part, into);
    return into;
  }

  /**
   * A value as the part at `path` of the variable that takes it holds it: that part checked what came from outside
   * (V30 §12). One reference says it of the value and all its parts.
   */
  public checkedHere(value: Value, path: readonly string[]): Value {
    return (value.has & OPEN) === 0
      ? value
      : this.with(this.#settled(value), {
          refs: this.#one(this.refTo(HERE, path)),
          ways: this.#eachWay(value, (own) => this.checkedHere(own, path)),
        });
  }

  readonly #settledRaw = new Map<number, Value>();
  readonly #settledChecked = new Map<number, Value>();

  /**
   * What a place takes of data that nothing checked before it, without the kinds beside that data (`LOOSE`): the place
   * says from now on what it is, and refused each other kind. Drop the old references in the same pass. A part
   * without its own references inherits only whether there is raw data, so copies share the work on their parts.
   */
  // DEPTH: `DEEPEST`: each call reads a value one level down
  #settled(given: Value, inheritedRaw = true): Value {
    if ((given.has & OPEN) === 0) return given;
    const raw = given.refs === null ? inheritedRaw : find(given.refs, RAW) !== null;
    const value = this.bareOfRefs(given);
    const known = raw ? this.#settledRaw : this.#settledChecked;
    let made = known.get(value.id);
    if (made === undefined) {
      made = this.#eachPart(value, (part) => this.#settled(part, raw));
      // The copy's next read is governed by its own stores.
      if ((made.marks & OPEN_ELEMENT) !== 0)
        made = this.with(made, { marks: made.marks & ~OPEN_ELEMENT });
      if (raw && value.outside && (value.marks & LOOSE) !== 0)
        made = this.with(made, { kinds: namedKinds(value) & (NULL | COLLECTIONS | OBJECT) });
      known.set(value.id, made);
    }
    return made;
  }

  /** What a variable holds, as a read of the variable `place` gives it. */
  /** A value of which it says itself that no place checked it. */
  public unchecked(value: Value): Value {
    return value.refs === null && (value.has & OPEN) !== 0
      ? this.with(value, { refs: this.#one(RAW) })
      : value;
  }

  public readFrom(value: Value, place: number): Value {
    return this.#renamed(value, HERE, place);
  }

  /** The opposite of `readFrom`, for a value that goes back into the variable. */
  public heldBy(value: Value, place: number): Value {
    return this.#renamed(value, place, HERE);
  }

  readonly #renamedValues = new Map<string, Value>();
  readonly #renamedRefs = new Map<string, Tree<Value>>();

  // DEPTH: `DEEPEST`: each call reads a value one level down
  #renamed(value: Value, from: number, to: number): Value {
    if ((value.has & REFERS) === 0) return value;
    const refs = value.refs === null ? null : this.#renamedTree(value.refs, from, to);
    const ways = this.#eachWay(value, (own) => this.#renamed(own, from, to));
    if ((inside(value) & REFERS) === 0) return this.with(value, { refs, ways });
    const key = `${value.id} ${from} ${to}`;
    let made = this.#renamedValues.get(key);
    if (made === undefined) {
      made = this.with(
        this.#eachPart(value, (part) => this.#renamed(part, from, to)),
        { refs, ways },
      );
      this.#renamedValues.set(key, made);
    }
    return made;
  }

  #renamedTree(refs: Tree<Value>, from: number, to: number): Tree<Value> {
    const key = `${refs.id} ${from} ${to}`;
    let made = this.#renamedRefs.get(key);
    if (made === undefined) {
      let all: Tree<Value> | null = null;
      for (const [ref] of this.trees.entries(refs)) {
        const { place, path } = this.refs[ref]!;
        all = this.trees.set(all, ref > LOST && place === from ? this.refTo(to, path) : ref, this.none("only the key counts"));
      }
      this.#renamedRefs.set(key, (made = all!));
    }
    return made;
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
    const { ways = null } = made;
    // (beside another collection a list's length says nothing of what comes)
    const length = (kinds & COLLECTIONS) === LIST ? (made.length ?? null) : null;
    let { element = unsaid, parts = null, cells = null } = made;
    let depth = 1 + Math.max(element?.depth ?? 0, parts?.depth ?? 0, cells?.depth ?? 0);
    if (depth > DEEPEST) {
      depth = DEEPEST;
      const cut = (part: Value): Value => this.cut(part, depth - 1);
      const { maps } = this.#cuts[depth - 1]!;
      ({ element, parts, cells } = this.#each({ element, parts, cells }, cut, maps));
    }
    const mayLack = (kinds & OBJECT) === 0 ? null : (made.mayLack ?? null);
    const answers = (kinds & BOOLEAN) === 0 ? null : (made.answers ?? null);
    let { marks = 0, refs = null } = made;
    const bare = (made.bare ?? kinds) & kinds;
    const from = made.from ?? -1;
    if (made.parts === undefined && (kinds & OBJECT) !== 0) marks |= PARTIAL;
    if ((kinds & WHOLE) === 0 || (kinds & FRACTION) !== 0) marks &= ~PROVED;
    if ((kinds & NULL) !== 0) marks &= ~(UNCHECKED | TAKEN);
    if ((marks & OUTSIDE) === 0) marks &= ~(NULLED | DEFAULTED);
    if ((kinds & ~NULL) === 0) marks &= ~DEFAULTED;
    const under =
      (element?.has ?? 0) | (parts?.has ?? 0) | (cells?.has ?? 0) | ((ways?.has ?? 0) & REFERS);
    if ((marks & OUTSIDE) === 0 && (under & OPEN) === 0) refs = null;
    if ((kinds & NULL) === 0) marks &= ~NULLED;
    if ((kinds & FRACTION) === 0) marks &= ~EITHER;
    if ((marks & ONE_OF) !== 0 && !several(kinds)) marks &= ~ONE_OF;
    if ((kinds & FRACTION) === 0 || (kinds & WHOLE) === 0) marks &= ~MIXED;
    const position = kinds === WHOLE ? (made.position ?? -1) : -1;
    const speakers = (kinds & SPEAKER) === 0 ? null : (made.speakers ?? null);
    const by = made.by === undefined || made.by === null ? null : this.#stillOf(made.by, kinds, marks);
    const content = `${kinds}.${marks}.${bare}.${from}.${ways?.id ?? 0}.${element?.id ?? 0}.${parts?.id ?? 0}.${mayLack?.id ?? 0}.${answers?.id ?? 0}.${cells?.id ?? 0}.${length}.${refs?.id ?? 0}.${position}`;
    const identity = speakers === null ? content : `${content}s${speakers.id}`;
    const key = by === null ? identity : `${identity}.${by.id}`;
    const before = this.#values.get(key);
    if (before !== undefined) return before;
    this.charge();
    const has =
      under |
      ((kinds & SPEAKER) === 0 ? 0 : HAS_SPEAKER) |
      ((marks & OUTSIDE) === 0 ? 0 : OPEN) |
      (refs === null ? 0 : REFERS) |
      ((marks & (UNASKED | UNCHECKED)) === 0 ? 0 : ASKS) |
      (from < 0 && ways === null ? 0 : COPIES);
    // EVIDENCE: invariant: `armOf` makes one of the three true, by the marks, as the three arms of `Value` say.
    const value = {
      id: ++this.#made,
      depth,
      has,
      ...armOf(marks),
      kinds,
      marks,
      bare,
      from,
      ways,
      element,
      parts,
      mayLack,
      answers,
      cells,
      length,
      position,
      speakers,
      refs,
      by,
    } as Value;
    this.#values.set(key, value);
    return value;
  }

  /** `value` with some fields replaced. */
  // NOT KNOWN (value): keeps the marks unless the caller gives others
  public with(value: Value, made: Made): Value {
    if (value.unknown) return value;
    const kinds = made.kinds ?? namedKinds(value);
    const marks = made.marks ?? value.marks;
    const mixed = alone(value) && (kinds & FRACTION) !== 0 ? MIXED : 0;
    return this.of(kinds, { ...value, ...made, marks: marks | mixed });
  }

  /** `value` without `null`. */
  public present(value: Value): Value {
    return value.unknown ? value : this.with(value, { kinds: namedKinds(value) & ~NULL });
  }

  /** What `a` or `b` may be. At most `DEEPEST` times a map's 33 calls deep: each joins two values one level down. */
  public join(a: Value, b: Value): Value {
    if (a === b || b === this.nothing) return a;
    if (a === this.nothing) return b;
    if (a.unknown || b.unknown) return this.unknown;
    if (((a.marks ^ b.marks) & UNMET) !== 0) return (a.marks & UNMET) !== 0 ? b : a;
    if (a === this.undeclared || b === this.undeclared) return a === this.undeclared ? b : a;
    const pair = a.id < b.id ? pairOf(a, b) : pairOf(b, a);
    let joined = this.#joins.get(pair);
    if (joined === undefined) {
      this.charge();
      // (parts that say whose they are only by where they stand are joined as they are, where both owners say the same)
      const alike =
        a.refs === b.refs && (a.refs === null || ((inside(a) | inside(b)) & REFERS) === 0);
      const same =
        a.element === b.element &&
        a.parts === b.parts &&
        a.cells === b.cells &&
        a.length === b.length &&
        ((a.marks ^ b.marks) & OUTSIDE) === 0;
      joined =
        alike || same
          ? this.#joined(a, b, alike && a.refs !== null, this.#refsOf(a, b, true))
          : this.#joinedApart(this.opened(a), this.opened(b));
      this.#joins.set(pair, joined);
    }
    return joined;
  }

  /** The join of two values whose parts say their own references, which those of the whole must not hide. */
  #joinedApart(a: NamedValue, b: NamedValue): Value {
    const refs = this.#refsOf(a, b, false);
    const joined = this.#joined(a, b, false, null);
    if (refs === null) return joined;
    return this.with(
      this.#eachPart(joined, (part, step) => this.#laid(refs, part, step)),
      { refs },
    );
  }

  // NOT KNOWN (a, b, value): the marks of both are kept
  #joined(a: NamedValue, b: NamedValue, inherits: boolean, refs: Tree<Value> | null): Value {
    const kinds = namedKinds(a) | namedKinds(b);
    const whole = (value: NamedValue): boolean =>
      (namedKinds(value) & WHOLE) === 0 || (value.marks & PROVED) !== 0;
    // An empty collection or null brings no independent element.
    const openElement = (value: Value): boolean =>
      (value.marks & OPEN_ELEMENT) !== 0 || (value.element === null && !value.outside);
    // A test on one way in says nothing of data left open on another. A real store
    // still decides its place, whose reference travels with that data.
    // A parameter or a part of one is judged in each call. Its joined paths
    // can include another call's argument, even before both arms reach here.
    const tested = (value: NamedValue): boolean =>
      !value.outside &&
      (value.marks & (CHECKED | PASSED)) === CHECKED &&
      (value.bare & ~NULL) === 0 &&
      !copies(value);
    const open =
      (tested(a) && b.outside) || (tested(b) && a.outside);
    const oneOf = (value: NamedValue): boolean =>
      (value.marks & ONE_OF) !== 0 || (namedKinds(value) & ~NULL) === 0;
    const marks =
      ((a.marks | b.marks) & ~(PROVED | CHECKED | OPEN_ELEMENT | DEFAULTED | ONE_OF)) |
      (oneOf(a) && oneOf(b) ? (a.marks | b.marks) & ONE_OF : 0) |
      (untypedOutside(a) || untypedOutside(b) ? 0 : (a.marks | b.marks) & DEFAULTED) |
      (openElement(a) && openElement(b) ? (a.marks | b.marks) & OPEN_ELEMENT : 0) |
      (open && (kinds & ~NULL) !== 0 ? LOOSE : 0) |
      (tested(a) && tested(b) && several(kinds) ? UNSETTLED : 0) |
      ((kinds & FRACTION) !== 0 && (alone(a) || alone(b)) ? MIXED : 0) |
      (hasOwnNull(a) || hasOwnNull(b) ? NULLED : 0) |
      (whole(a) && whole(b) ? PROVED : 0) |
      (a.marks & b.marks & CHECKED);
    const lists = [a, b].filter((value) => (namedKinds(value) & LIST) !== 0);
    const [cells, length] =
      lists.length === 2
        ? a.length !== null && a.length === b.length
          ? [this.trees.merge(a.cells, b.cells, this.#sum), a.length]
          : [null, null]
        : (namedKinds(a) & namedKinds(b) & DICT) !== 0
          ? [this.trees.merge(a.cells, b.cells, this.met), null]
          : [lists[0]?.cells ?? null, lists[0]?.length ?? null];
    return this.of(kinds, {
      marks,
      speakers:
        ((namedKinds(a) & SPEAKER) !== 0 && a.speakers === null) ||
        ((namedKinds(b) & SPEAKER) !== 0 && b.speakers === null)
          ? null
          : this.trees.merge(a.speakers, b.speakers, this.trees.over),
      bare: namedBare(a) | namedBare(b),
      ...this.#copied(a, b),
      element: this.#either(a.element, b.element),
      parts: this.trees.merge(
        inherits ? a.parts : this.#filled(a, b),
        inherits ? b.parts : this.#filled(b, a),
        this.#sums[this.#lacks(a)]![this.#lacks(b)]!,
      ),
      mayLack: this.#lackedByEither(a, b),
      answers: this.trees.merge(a.answers, b.answers, this.trees.over),
      cells,
      length,
      refs,
      by: this.#byEither(a, b),
    });
  }

  /** Whose copy a join is: where its two sides do not say the same, what each parameter brought is kept apart. */
  #copied(a: Value, b: Value): Pick<Value, "from" | "ways"> {
    const { from, ways: theirs } = a;
    if (from === b.from && theirs === b.ways) return { from, ways: theirs };
    const ways = this.trees.merge(this.#waysOf(a), this.#waysOf(b), this.#sum);
    return { from: -1, ways };
  }

  #waysOf(value: Value): Tree<Value> {
    return value.ways ?? this.trees.set(null, wayOf(value.from), this.with(value, { from: -1 }));
  }

  /** What each parameter brought `value`, with its `from`, and -1 for what is no copy; none where `from` says it. */
  public *waysIn({ ways }: Value): Generator<readonly [number, Value]> {
    for (const [way, own] of this.trees.entries(ways)) yield [fromOf(way), own];
  }

  #eachWay({ ways }: Value, change: (own: Value) => Value): Tree<Value> | null {
    return ways === null ? null : this.trees.each(ways, change, new Map());
  }

  #either(a: Value | null, b: Value | null): Value | null {
    return a === null ? b : b === null ? a : this.join(a, b);
  }

  /** A value's properties, with those that only `other` names where data from outside that a place checked has them too. */
  #filled(value: Value, other: Value): Tree<Value> | null {
    let { parts } = value;
    if (value.refs === null || this.#lacks(value) !== 1) return parts;
    for (const [name] of this.trees.entries(other.parts))
      if (find(value.parts, name) === null)
        parts = this.trees.set(parts, name, this.outsideOf(value, this.nameOf(name)));
    return parts;
  }

  /**
   * The properties that an object of a join may lack: those that either already may, and each that one names and the
   * other does not, where that may be an object too.
   */
  #lackedByEither(a: Value, b: Value): Tree<Value> | null {
    const isObject = (value: Value): boolean =>
      value.outside || (value.known && (value.kinds & OBJECT) !== 0);
    const mayLack = this.trees.merge(a.mayLack, b.mayLack, this.trees.over);
    const differing = this.#differing[isObject(b) ? 1 : 0]![isObject(a) ? 1 : 0]!;
    return this.trees.merge(mayLack, this.trees.merge(a.parts, b.parts, differing), this.trees.over);
  }
  /** The names, without their values, that only the left map has (first) and that only the right one has. */
  readonly #differing: readonly (readonly Merge<Value>[])[] = [false, true].map((left) =>
    [false, true].map((right) => ({
      left: left ? (tree) => this.#namesOf(tree) : drop,
      right: right ? (tree) => this.#namesOf(tree) : drop,
      both: drop,
      same: drop,
      known: new Map(),
    })),
  );
  readonly #names: Known<Tree<Value> | null> = new Map();
  #namesOf(parts: Tree<Value> | null): Tree<Value> | null {
    return this.trees.each(parts, () => this.none("only the key counts"), this.#names);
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
        (value) => this.join(value, lacks === 1 ? this.fromOutside("made of other data from outside") : this.unknown),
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
      known: new Map(),
    })),
  );
  /** Two maps' keys, a value of both joined: a key one of them lacks brought nothing there. */
  readonly #sum: Merge<Value> = this.#sums[0]![0]!;
  public get sum(): Merge<Value> {
    return this.#sum;
  }
  /** Where two ways meet: a key that either lacks is not known there. */
  readonly met: Merge<Value> = { ...this.#sum, left: drop, right: drop, known: new Map() };
  /** What tests showed, where the right map's keys are of those that something since may have undone: not known. */
  readonly undone: Merge<Value> = {
    left: keep,
    right: drop,
    both: () => this.unknown,
    same: (tree) => this.trees.each(tree, () => this.unknown, this.#undone),
    known: new Map(),
  };
  readonly #undone: Known<Tree<Value> | null> = new Map();
  /** What tests showed, not known where it still changes. */
  readonly calmed: Merge<Value> = {
    left: drop,
    right: drop,
    both: (a, b) => (a === b ? a : this.unknown),
    same: keep,
    known: new Map(),
  };
  /** Apply the same rule within a group of tests as between the variables that hold the groups. */
  #groups(by: Merge<Value>): Merge<Value> {
    return {
      ...by,
      both: (a, b) => {
        const parts = this.trees.merge(a.parts, b.parts, by);
        return parts === null ? null : this.of(OBJECT, { parts });
      },
      known: new Map(),
    };
  }
  // NOT KNOWN (joined): keeps the marks
  readonly commonTests = this.#groups({
    ...this.met,
    both: (a, b) => {
      // Only a proof of one family decides a copy. Integer and number are one family.
      const joined = this.join(a, b);
      if (joined.unknown || !several(namedKinds(joined))) return joined;
      return this.with(joined, { marks: joined.marks | UNSETTLED });
    },
    known: new Map(),
  });
  readonly steadyTests = this.#groups(this.calmed);
  readonly lostTests: Merge<Value> = {
    ...this.undone,
    both: (group) =>
      this.with(group, { parts: this.trees.each(group.parts, () => this.unknown, this.#undone) }),
    known: new Map(),
  };
  /** The left map with what the right one's stores may have put there; a key it lacks stays not known. */
  readonly laid: Merge<Value> = {
    ...this.#sum,
    right: drop,
    // (what an earlier call had not given a value yet makes no other value less certain)
    both: (a, b) => (b === this.nothing || b === this.undeclared ? a : this.doubted(this.join(a, b))),
    same: (tree) => this.doubtedAll(tree),
    known: new Map(),
  };

  /** What is made of `owner`: where no value passes the test before that, none comes of it either. */
  /** The number of the part at `step` of what `from` names, for a value read from it. */
  public partFrom(from: number, step: string): number {
    const { parameter, path } = this.originOf(from);
    if (path.length >= 4) return -1;
    const key = `${from} ${step}`;
    let at = this.#partsFrom.get(key);
    if (at === undefined) {
      at = PARTS_FROM + this.#origins.length;
      this.#origins.push({ parameter, path: [...path, step] });
      this.#partsFrom.set(key, at);
    }
    return at;
  }
  readonly #partsFrom = new Map<string, number>();
  readonly #origins: { readonly parameter: PlaceId; readonly path: readonly string[] }[] = [];

  /** The parameter, and the part of it, that a value's `from` names. */
  public originOf(from: number): { readonly parameter: PlaceId; readonly path: readonly string[] } {
    return from < PARTS_FROM ? { parameter: from as PlaceId, path: [] } : this.#origins[from - PARTS_FROM]!;
  }

  public madeOf(owner: Value, given: Value): Value {
    return (owner.marks & UNMET) === 0 || given === this.nothing
      ? given
      : this.with(given, { marks: given.marks | UNMET });
  }

  // What stands below a value

  /** A part as its owner's marks leave it. */
  #under(owner: Value, part: Value, step = "element"): Value {
    const own =
      !owner.outside ? part : this.join(part, this.outsideOf(owner, step));
    return this.#dated(owner, own);
  }

  /** A part known only for every moment, where its owner is. */
  #dated({ marks }: Value, part: Value): Value {
    return (marks & SUMMED) === 0 ? part : this.with(part, { marks: part.marks | SUMMED });
  }

  /**
   * An element of a collection, whichever it is. A `null` that the script itself put there makes the element's type
   * optional (V30 §12), so a use still needs its check (ADR 0021 rule 1.9), also in a parameter, of which the call says
   * what it brings.
   */
  public element(owner: Value): Value {
    if (excludesElements(owner)) return this.none("the collection holds none");
    if (owner.unknown) return owner;
    const own = this.#anyElement(owner);
    const made = this.doubtedApart(own);
    return own.unknown || made.unknown || (own.marks & PASSED) === 0 || !hasOwnNull(own)
      ? made
      : this.with(made, { bare: namedBare(made) | NULL });
  }

  #anyElement(owner: Value): Value {
    return this.#under(owner, this.#inherited(owner, owner.element ?? this.none("the collection holds none"), "element"));
  }

  /** The element at a position, its number as wide as the whole list's (V30 §16). */
  // NOT KNOWN (held, element, cell): `#under` joins data from outside at the end
  public cell(owner: Value, position: number): Value {
    const own = this.placed(owner, position) ? find(owner.cells, position) : null;
    const { element } = owner;
    if (own === null || element === null) return this.element(owner);
    const held = this.widened(own, element);
    // (a `null` there is one of the list's type: what stands in for it has that type, V30 §18)
    const cell =
      !held.unknown && !element.unknown && namedKinds(held) === NULL && (namedKinds(element) & ~NULL) !== 0
        ? this.with(this.join(held, this.doubted(element)), { bare: namedBare(held) })
        : held;
    // A known position still reads a number from a mixed numeric collection. Keep the integer check (#4583).
    const read =
      !cell.unknown && (namedKinds(cell) & FRACTION) !== 0 && (element.marks & MIXED) !== 0
        ? this.with(cell, { marks: cell.marks | MIXED })
        : cell;
    return this.#under(owner, this.#inherited(owner, read, "element"));
  }

  /** Dict keys occupy the slots below -1, apart from list positions and the unknown position. */
  public entryPosition(key: string): number {
    return -2 - this.name(key);
  }

  /** Whether the element at a position is known apart. */
  public placed(owner: Value, position: number): boolean {
    if (!owner.known) return false;
    const kinds = owner.kinds & ~NULL;
    if (kinds === DICT) return position < -1 && find(owner.cells, position) !== null;
    return kinds === LIST && position >= 0 && owner.length !== null && position < owner.length;
  }

  /** A property of an object. */
  // NOT KNOWN (owner): asked below, and `#under` joins it
  public part(owner: Value, name: number): Value {
    if (owner.unknown) return owner;
    // (a built-in value computes its property, and a handle's or a speaker's may change by another name, V30 §12, §37)
    if ((namedKinds(owner) & ~(OBJECT | NULL)) !== 0) return this.unknown;
    const own = find(owner.parts, name);
    if (own !== null) return this.#dated(owner, this.#inherited(owner, own, this.nameOf(name)));
    if ((owner.marks & (OUTSIDE | PARTIAL)) === OUTSIDE)
      return this.outsideOf(owner, this.nameOf(name));
    return (owner.marks & PARTIAL) !== 0
      ? this.unknown
      : this.#under(owner, this.none("what it is made of never comes"), this.nameOf(name));
  }

  /** Whether an object has a property: a use of one that it may lack, or lacks, needs a word (V30 §15). */
  public hasPart(owner: Value, name: number): "yes" | "maybe" | "no" | "not known" {
    if (find(owner.parts, name) !== null) return find(owner.mayLack, name) === null ? "yes" : "maybe";
    return !owner.known || (owner.marks & PARTIAL) !== 0 ? "not known" : "no";
  }

  /** An object of which no more is known than that it may have the properties that `value` names. */
  public openObject(value: Value): Value {
    return this.with(value, { mayLack: this.#namesOf(value.parts) });
  }

  // What a change leaves

  /** A value of which a part is about to change: it is no copy any more, while its parts still are what they were. */
  #partly(owner: Value): Value {
    if (!copies(owner)) return owner;
    const { from } = owner;
    if (from < 0) return this.with(owner, { ways: null });
    const part = (own: Value, step: string): Value =>
      own.unknown || own === this.nothing || copies(own)
        ? own
        : this.with(own, { from: this.partFrom(from, step) });
    return this.with(this.#eachPart(owner, part), { from: -1 });
  }

  /** A collection with one more element; at its end where `last`. */
  public added(given: Value, element: Value, last: boolean): Value {
    if (given.unknown) return given;
    const owner = this.#partly(given);
    const length = last ? owner.length : null;
    return this.with(owner, {
      element: this.#withElement(owner, element),
      cells:
        length === null
          ? null
          : this.trees.set(owner.cells, length, this.#laid(owner.refs, element, "element")),
      length: length === null ? null : length + 1,
    });
  }

  /** A collection with the element at a known position replaced. */
  public replaced(given: Value, position: number, element: Value): Value {
    const owner = this.#partly(given);
    return this.with(owner, {
      element: this.#withElement(owner, element),
      cells: this.trees.set(owner.cells, position, this.#laid(owner.refs, element, "element")),
    });
  }

  /** What the elements of `owner` are with one more. */
  #withElement(owner: Value, element: Value): Value {
    const held =
      owner.element === null ? null : this.#inherited(owner, owner.element, "element");
    return this.#laid(owner.refs, this.#either(held, element)!, "element");
  }

  public property(given: Value, name: number, part: Value): Value {
    const owner = this.#partly(given);
    const laid = this.#laid(owner.refs, part, this.nameOf(name));
    return this.with(owner, {
      parts: this.trees.set(owner.parts, name, laid),
      // (what was stored or read there, or passed a test, is there)
      mayLack:
        find(owner.mayLack, name) === null
          ? owner.mayLack
          : this.trees.merge(owner.mayLack, this.trees.of([name], this.none("only the key counts")), this.trees.less),
    });
  }

  /** A collection whose elements may stand elsewhere, or be gone. */
  public unplaced(owner: Value): Value {
    return this.with(this.#partly(owner), { cells: null, length: null });
  }

  /** A collection without its elements, which keeps what they were: that is still its type (V30 §12). */
  public emptied(owner: Value): Value {
    if (owner.unknown) return owner;
    return this.with(owner, {
      from: -1,
      ways: null,
      element: this.#kindOnly(owner.element),
      cells: null,
      length: 0,
    });
  }

  /** What an element was, without what decides no kind: `null` and data from outside. */
  // NOT KNOWN (element): leaves data from outside out on purpose: it decides no kind
  #kindOnly(element: Value | null): Value | null {
    if (element === null || element.unknown) return element;
    const kinds = namedKinds(element) & ~NULL;
    return kinds === 0 ? null : this.with(element, { kinds, marks: element.marks & ~OUTSIDE });
  }

  /**
   * What a copy into a place without a written type takes: the one kind that a written union or a part that a written type
   * leaves open holds, or none where there are several, or where data from outside may stand there too, also in a part of
   * what is copied (V30 §12).
   */
  // NOT KNOWN (own): keeps the marks
  public copied(value: Value): Value {
    const own = (value.has & OPEN) === 0 ? value : this.#relabelled(value, this.#loosened);
    if (own.unknown || (own.marks & UNION) === 0) return own;
    const marks = (own.marks & ~UNION) | (several(namedKinds(own)) ? UNSETTLED : 0);
    return this.with(own, { marks });
  }
  readonly #loosened = relabel((value) =>
    (value.marks & UNION) !== 0 && untypedOutside(value) ? value.marks | LOOSE : value.marks,
  );

  /** Data from outside beside kinds of the script's own that say nothing of it (`LOOSE`). */
  public loose(value: Value): Value {
    return !value.outside || !untypedOutside(value) || (namedKinds(value) & ~NULL) === 0
      ? value
      : this.with(value, { marks: value.marks | LOOSE });
  }

  readonly #defaults = new Map<Value, Value>();

  /** The default of a load whose data is of an unknown type: what is loaded may be another in each part (V30 §25). */
  // NOT KNOWN (value): joined with data from outside either way
  // DEPTH: `DEEPEST`: each call reads a value one level down
  public standIn(given: Value): Value {
    if (given.unknown || given === this.nothing) return given;
    let made = this.#defaults.get(given);
    if (made !== undefined) return made;
    const value = this.opened(given);
    if ((namedKinds(value) & ~NULL & (COLLECTIONS | OBJECT)) === 0)
      made = this.loose(this.orDefault(this.fromOutside("made of other data from outside"), value));
    else {
      let { parts } = value;
      for (const [name, part] of this.trees.entries(parts))
        parts = this.trees.set(parts, name, this.standIn(part));
      const element =
        value.element === null || value.element === this.nothing
          ? value.element
          : this.standIn(value.element);
      made = this.join(
        this.fromOutside("made of other data from outside"),
        this.with(value, { element, parts, cells: null, length: null }),
      );
    }
    this.#defaults.set(given, made);
    return made;
  }

  readonly #stored = relabel(
    ({ marks }) => marks & ~(PROVED | UNASKED | UNCHECKED | CHECKED | TAKEN),
  );
  // NOT KNOWN (value): keeps the marks
  // (only `null`, or data from outside alone, is of no kind that a copy could take)
  readonly #open = relabel((value) => ((namedKinds(value) & ~NULL) === 0 ? value.marks : value.marks | UNION));
  readonly #asked = relabel(({ marks }) => marks & ~(UNASKED | UNCHECKED));
  // NOT KNOWN (value): keeps the marks
  readonly #begun = relabel(
    (value) =>
      holdsSome(value)
        ? (value.marks & ~CHECKED) |
          ((value.marks & CHECKED) !== 0 || (namedKinds(value) & NULL) !== 0 ? UNASKED : UNCHECKED)
        : value.marks & ~CHECKED,
    true,
    // (a block needs a check of its own of what may be `null`, V30 §13)
    (value) => ((value.marks & CHECKED) !== 0 ? 0 : namedBare(value)) | (namedKinds(value) & NULL),
  );
  /** As `#begun`, for a function's body: its caller goes on from what it knew, so a check is only owed (TRIAL). */
  // NOT KNOWN (value): keeps the marks
  readonly #entered = relabel(
    (value) => (holdsSome(value) ? (value.marks & ~CHECKED) | UNASKED : value.marks & ~CHECKED),
    true,
    (value) => ((value.marks & CHECKED) !== 0 ? 0 : namedBare(value)),
  );
  /** As `#begun`, where a check stood around the body when it was set. */
  readonly #begunChecked = relabel(
    (value) =>
      holdsSome(value) ? (value.marks & ~(CHECKED | UNCHECKED)) | UNASKED : value.marks & ~CHECKED,
    true,
    () => 0,
  );
  // (a value of no kind stays none, or it would count as one that the place took)
  readonly #passed = relabel((value) => (holdsSome(value) ? value.marks | PASSED : value.marks));
  readonly #doubted = relabel(
    ({ marks }) => marks,
    true,
    () => 0,
  );
  // NOT KNOWN (value): keeps the marks
  readonly #doubtedApart = relabel(
    ({ marks }) => marks,
    true,
    (value) => namedBare(value) & NULL,
  );
  readonly #handedOver: Relabel = {
    ...relabel(this.#passed.marks, true, () => 0),
    from: false,
  };
  readonly #counted = relabel(({ marks }) => marks & ~UNMET);
  readonly #everyMoment = relabel(
    ({ marks }) => marks & ~(PROVED | UNASKED | UNCHECKED | CHECKED | TAKEN | SUMMED | UNMET),
    false,
    () => 0,
  );

  /** A value as a store hands it on: what a test proved of the place it came from stays behind (V30 §12). */
  public stored(value: Value): Value {
    return this.#relabelled(value, this.#stored);
  }

  /**
   * A value that a body reads of a variable it has not changed or tested: all that the variable may hold, which `whole`
   * says (V30 §13). Whatever is made of it, a loop, a copy or a test of its own, starts from that.
   */
  // NOT KNOWN (took, value): where only `whole` is from outside, it was given back above
  // DEPTH: `DEEPEST`: each call reads a value one level down
  public uninherited(given: Value, whole: Value): Value {
    if (given.unknown || (given.has & ASKS) === 0) return given;
    const marked = (given.marks & (UNASKED | UNCHECKED)) !== 0;
    if (marked && (whole.marks & ~given.marks & (UNKNOWN | OUTSIDE)) !== 0)
      return this.with(whole, { from: given.from, ways: null });
    const pair = pairOf(given, whole);
    let made = this.#uninherited.get(pair);
    if (made !== undefined) return made;
    const [value, took] = [this.opened(given), this.opened(whole)];
    // (where nobody knows what the variable took, no kind is named that a test took away)
    const theirs = took.unknown ? 0 : namedKinds(took);
    const away = marked ? theirs & ~namedKinds(value) : 0;
    const alone = this.#relabelled(value, this.#asked);
    // (what the variable took and nobody says anything of, as a part of an `object`)
    const open = !took.known || (took.marks & PARTIAL) !== 0;
    const elements = took.element ?? (open ? this.unknown : this.none("the collection holds none"));
    let element = value.element === null ? null : this.uninherited(value.element, elements);
    if ((away & COLLECTIONS) !== 0) element = this.#either(element, took.element);
    made = this.with(alone, {
      kinds: namedKinds(value) | away,
      bare: namedBare(value) | ((value.marks & UNCHECKED) === 0 ? 0 : away),
      marks: alone.marks | (marked && (theirs & OBJECT) !== 0 ? took.marks & PARTIAL : 0),
      element,
      parts: this.trees.merge(value.parts, took.parts, this.#parted[marked ? 1 : 0]![open ? 1 : 0]!),
      by: this.#byMore(value, took, away),
      mayLack: marked ? this.#lackedByEither(value, took) : value.mayLack,
      cells: this.#uncelled(value.cells, elements),
    });
    // (what the variable may hold beside it came on no way that is known)
    if (made !== alone) made = this.with(made, { ways: null });
    this.#uninherited.set(pair, made);
    return made;
  }
  readonly #uninherited = new Map<number, Value>();
  /** The parts of a value that a body found: whether it left the value as it was (first), and whether more may stand there. */
  readonly #parted: readonly (readonly Merge<Value>[])[] = [false, true].map((marked) =>
    [false, true].map((open) => {
      const known = new Map<number, Tree<Value> | null>();
      return {
        left: (tree) =>
          open
            ? this.trees.each(tree, (part) => this.uninherited(part, this.unknown), known)
            : this.#relabelledAll(tree, this.#asked),
        right: marked ? keep : drop,
        both: (part, theirs) => this.uninherited(part, theirs),
        same: keep,
        known: new Map(),
      };
    }),
  );
  readonly #celled = new Map<number, Known<Tree<Value> | null>>();
  #uncelled(cells: Tree<Value> | null, element: Value): Tree<Value> | null {
    let known = this.#celled.get(element.id);
    if (known === undefined) this.#celled.set(element.id, (known = new Map()));
    return this.trees.each(cells, (cell) => this.uninherited(cell, element), known);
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

  public entered(values: Tree<Value> | null): Tree<Value> | null {
    return this.#relabelledAll(values, this.#entered);
  }

  public begunChecked(values: Tree<Value> | null): Tree<Value> | null {
    return this.#relabelledAll(values, this.#begunChecked);
  }

  /** A value as a call hands it to a parameter without a written type. */
  public passed(value: Value): Value {
    return this.#relabelled(value, this.#passed);
  }

  /** What a call hands to the parts that a parameter's written type leaves open: no copies of the caller's parameters. */
  public handedOver(value: Value): Value {
    return this.#relabelled(value, this.#handedOver);
  }

  /** A value of which no kind is certain on any way. */
  public doubted(value: Value): Value {
    return this.#relabelled(value, this.#doubted);
  }

  /** A value that a saved test for `type` may have passed, or not: nothing it was then is certain. */
  // NOT KNOWN (type, value): adds EITHER, which only asks for a check
  public unsure(value: Value, type: Value): Value {
    const made = this.doubted(value);
    if (value.unknown || type.unknown) return made;
    const both = WHOLE | FRACTION;
    return (namedKinds(type) & both) === WHOLE && (namedKinds(value) & both) === both
      ? this.with(made, { marks: made.marks | EITHER })
      : made;
  }

  /** A yes or no that is also the answer of the saved tests `answers`. */
  public answering(value: Value, answers: Tree<Value> | null): Value {
    return answers === null
      ? value
      : this.with(value, { answers: this.trees.merge(value.answers, answers, this.trees.over) });
  }

  /** A yes or no as a call hands it on: a function does not inherit the tests around it, nor its caller those in it (V30 §13). */
  public unanswered(value: Value): Value {
    return value.answers === null ? value : this.with(value, { answers: null });
  }

  /**
   * The same, but that a `null` that may come of it stays certain: where none fits, one that may come is an error (V30
   * §18), and so is a fallback or a way out that gives one.
   */
  public doubtedApart(value: Value): Value {
    return this.#relabelled(value, this.#doubtedApart);
  }

  /**
   * A value or its default. A `null` that stands in for data of an unknown type leaves it as open as it was (V30 §18):
   * no store's. Of data that a place may have checked, that place says whether it is.
   */
  // NOT KNOWN (given, made): keeps OUTSIDE, and drops only NULLED
  public orDefault(value: Value, given: Value): Value {
    const made = this.join(value, given);
    if (made.unknown || given.unknown || !value.outside || (value.marks & NULLED) !== 0 || (namedKinds(given) & ~NULL) !== 0)
      return made;
    const isRaw = value.refs === null || find(value.refs, RAW) !== null;
    return this.with(made, { marks: made.marks & ~NULLED, bare: namedBare(made) & (isRaw ? ~NULL : ~0) });
  }

  // NOT KNOWN (namedKinds): only `closed` values come here, which are known
  readonly #plain: Relabel = {
    ...relabel(
      () => 0,
      false,
      namedKinds,
    ),
    says: false,
  };
  readonly #closed = new Map<number, boolean>();

  /** The kinds of a value and its parts alone: two values of one such form are the same to a place that takes them. */
  public plain(value: Value): Value {
    return this.#relabelled(value, this.#plain);
  }

  /** Whether a value says all of itself, down to its last part: it is the script's own and no copy of a parameter. */
  // DEPTH: `DEEPEST`: each call reads a value one level down
  public closed(value: Value): boolean {
    let known = this.#closed.get(value.id);
    if (known === undefined) {
      this.charge();
      known =
        !copies(value) &&
        (value.marks & ~(PROVED | CHECKED | TAKEN | MIXED)) === 0 &&
        (value.element === null || this.closed(value.element)) &&
        [...this.trees.entries(value.parts)].every(([, part]) => this.closed(part)) &&
        [...this.trees.entries(value.cells)].every(([, cell]) => this.closed(cell));
      this.#closed.set(value.id, known);
    }
    return known;
  }

  public doubtedAll(values: Tree<Value> | null): Tree<Value> | null {
    return this.#relabelledAll(values, this.#doubted);
  }

  /** What a function's call leaves: none of it is a copy of a parameter any more, as that call's are gone. */
  public leftAll(values: Tree<Value> | null): Tree<Value> | null {
    return this.#relabelledAll(values, this.#left);
  }
  /** A value that is no copy of a parameter, nor any part of it. */
  public left(value: Value): Value {
    return this.#relabelled(value, this.#left);
  }
  readonly #left: Relabel = { ...relabel(({ marks }) => marks), from: false, copiesOnly: true };

  /** Those of `values` that a test on every way proved non-null outside the block. */
  // NOT KNOWN (value): a test on every way ruled `null` out, also of data from outside
  public checked(values: Tree<Value> | null): Tree<Value> | null {
    return this.trees.each(
      values,
      (value) =>
        !value.unknown && (value.marks & CHECKED) !== 0 && (namedKinds(value) & NULL) === 0
          ? this.none("no value passes the test")
          : null,
      this.#checkedMaps,
    );
  }
  readonly #checkedMaps: Known<Tree<Value> | null> = new Map();

  public asked(values: Tree<Value> | null): Tree<Value> | null {
    return this.#relabelledAll(values, this.#asked);
  }

  // DEPTH: `DEEPEST` times a map's 33: each call changes a value one level down
  #relabelled(value: Value, by: Relabel): Value {
    if (value.unknown || (by.copiesOnly === true && (value.has & COPIES) === 0)) return value;
    let made = by.known.get(value.id);
    if (made === undefined) {
      made = this.with(value, {
        ...(by.from === false
          ? { from: -1, ways: null }
          : { ways: this.#relabelledAll(value.ways, by) }),
        ...(by.says === false ? { mayLack: null, answers: null } : {}),
        ...(by.by === undefined ? {} : { by: by.by(value) }),
        marks: by.marks(value),
        bare: by.bare(value),
        element: value.element === null ? null : this.#relabelled(value.element, by),
        parts: this.#relabelledAll(value.parts, by),
        cells: by.cells ? this.#relabelledAll(value.cells, by) : null,
        length: by.cells ? value.length : null,
      });
      by.known.set(value.id, made);
    }
    return made;
  }

  #relabelledAll(values: Tree<Value> | null, by: Relabel): Tree<Value> | null {
    if (values === null || (by.copiesOnly === true && (values.has & COPIES) === 0)) return values;
    return this.trees.each(values, (value) => this.#relabelled(value, by), by.maps);
  }

  // What a place's type makes of a value

  /** One relation of a value to a type, over each level both have. */
  #relation(
    level: (value: Value, type: Value) => Value,
    right: Merge<Value>["right"],
  ): {
    readonly known: Known<Value>;
    readonly parts: Merge<Value>;
    readonly cells: (cells: Tree<Value> | null, type: Value) => Tree<Value> | null;
  } {
    const cells = new Map<number, Known<Tree<Value> | null>>();
    return {
      known: new Map(),
      parts: { left: keep, right, both: level, same: keep, known: new Map() },
      cells: (tree, type) => {
        let known = cells.get(type.id);
        if (known === undefined) cells.set(type.id, (known = new Map()));
        return this.trees.each(tree, (value) => level(value, type), known);
      },
    };
  }

  readonly #widened = this.#relation((value, type) => this.widened(value, type), drop);

  /**
   * A number of a `number` place is a `number`. Widen only the parts already there: a later store cannot
   * supply an empty collection's first element to a copy made now (V30 §12).
   */
  // NOT KNOWN (value, type): adds a fraction and keeps the marks
  // DEPTH: `DEEPEST` times a map's 33: each call reads a value one level down
  public widened(value: Value, type: Value): Value {
    if (type.unknown) return this.#untyped(value);
    if (value === type || value.unknown || namedKinds(value) === 0 || namedKinds(type) === 0) return value;
    const pair = pairOf(value, type);
    let made = this.#widened.known.get(pair);
    if (made === undefined) {
      const wider = (namedKinds(value) & WHOLE) !== 0 && (value.marks & PROVED) === 0;
      const { element } = type;
      made = this.with(value, {
        kinds: namedKinds(value) | (wider ? namedKinds(type) & FRACTION : 0),
        by: wider ? this.#byMore(value, type, FRACTION & ~namedKinds(value)) : value.by,
        ...(element === null || value.element === null || (namedKinds(value) & COLLECTIONS) === 0
          ? {}
          : {
              element: this.widened(value.element, element),
              cells: this.#widened.cells(value.cells, element),
            }),
        parts: this.trees.merge(value.parts, type.parts, this.#widened.parts),
      });
      this.#widened.known.set(pair, made);
    }
    return made;
  }

  readonly #fitted = this.#relation((value, type) => this.fitted(value, type), keep);
  readonly #wide = this.#relation((value, type) => this.asWide(value, type), drop);

  /**
   * A value with its numbers as wide as those of `type`, which every call brings together: one that is not whole makes a
   * parameter a `number` in each (V30 §11). What nobody knows of the other calls makes none wider.
   */
  // NOT KNOWN (value, type): adds a fraction and keeps the marks
  // DEPTH: `DEEPEST` times a map's 33: each call reads a value one level down
  public asWide(value: Value, type: Value): Value {
    if (type.unknown || value === type || value.unknown || namedKinds(value) === 0) return value;
    const pair = pairOf(value, type);
    let made = this.#wide.known.get(pair);
    if (made === undefined) {
      const isWhole = (namedKinds(value) & WHOLE) !== 0 && (value.marks & PROVED) === 0;
      const { element } = type;
      made = this.with(value, {
        kinds: namedKinds(value) | (isWhole ? namedKinds(type) & FRACTION : 0),
        ...(element === null || value.element === null
          ? {}
          : { element: this.asWide(value.element, element), cells: this.#wide.cells(value.cells, element) }),
        parts: this.trees.merge(value.parts, type.parts, this.#wide.parts),
      });
      this.#wide.known.set(pair, made);
    }
    return made;
  }

  readonly #untypedValues: Known<Value> = new Map();
  readonly #untypedMaps: Known<Tree<Value> | null> = new Map();

  /** A value of a place whose type is not known: a number may be a fraction, unless a test proved it whole. */
  // NOT KNOWN (value): only makes a value less known
  // DEPTH: `DEEPEST` times a map's 33: each call reads a value one level down
  #untyped(value: Value): Value {
    if (value.unknown) return value;
    const { marks, element } = value;
    const kinds = namedKinds(value);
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
  public fitted(given: Value, whole: Value): Value {
    // (what the type itself leaves to data from outside is not what the value's own place checked)
    const apart = given.refs !== null && (whole.has & OPEN) !== 0;
    const value = apart ? this.opened(given) : given;
    const type = apart ? this.opened(this.with(whole, { refs: this.#one(RAW) })) : whole;
    if (value === type || value === this.nothing) return value;
    if (!type.known) return this.#relabelled(value, this.#open);
    const kinds = value.known ? value.kinds & type.kinds : 0;
    if (kinds === 0)
      return value.by === null || !value.outside ? type : this.#credited(type, value.by);
    const pair = pairOf(value, type);
    let made = this.#fitted.known.get(pair);
    if (made === undefined) {
      const { element } = type;
      made = this.with(value, {
        kinds: kinds | ((kinds & WHOLE) === 0 ? 0 : type.kinds & FRACTION),
        marks: (value.marks & ~(UNION | UNSETTLED | OPEN_ELEMENT)) | (type.marks & (UNION | OPEN_ELEMENT)),
        ...(element === null || (kinds & COLLECTIONS) === 0
          ? {}
          : {
              // Empty and null-only collections retain closed element types. Individual cells still know null.
              element:
                value.element === null
                  ? this.hollow(type).element
                  : isOnly(value.element, NULL) && !this.leavesOpen(element)
                    ? element
                    : (element.marks & UNION) !== 0
                      ? this.filled(element, value.element)
                      : this.fitted(value.element, element),
              cells: this.#fitted.cells(value.cells, element),
            }),
        parts: (kinds & OBJECT) === 0 ? null : this.#relabelledAll(value.parts, this.#open),
      });
      this.#fitted.known.set(pair, made);
    }
    return made;
  }

  public leavesOpen(type: Value): boolean {
    return this.hollow(type) !== type;
  }

  readonly #hollows: Known<Value> = new Map();

  /** The written kinds with their open parts empty. A bare collection's dynamic element is represented by OUTSIDE. */
  // DEPTH: `DEEPEST`: each call reads a type one level down
  public hollow(type: Value): Value {
    if (type.outside) return this.none("the collection holds none");
    let made = this.#hollows.get(type.id);
    if (made === undefined) {
      this.charge();
      const element = type.element === null ? null : this.hollow(type.element);
      made = this.with(type, {
        marks: type.marks & ~PARTIAL,
        element: element === this.nothing ? null : element,
      });
      this.#hollows.set(type.id, made);
    }
    return made;
  }

  readonly #filledIn: Known<Value> = new Map();

  /**
   * A value of the written type `type`, which is the contract (V30 §11), with what `given` has in the parts that the type
   * leaves open: a copy is typed as if it was written there (V30 §12).
   */
  // DEPTH: `DEEPEST`: each call fills a type one level down
  public filled(type: Value, given: Value): Value {
    if (type.outside) return this.#relabelled(given, this.#open);
    const hollow = this.hollow(type);
    if (hollow === type || !type.known || !given.known) return type;
    const key = pairOf(type, given);
    let made = this.#filledIn.get(key);
    if (made === undefined) {
      this.charge();
      const value = this.opened(given);
      const kinds = given.kinds & type.kinds;
      const element = (kinds & COLLECTIONS) === 0 ? null : value.element;
      const object = (kinds & OBJECT) !== 0;
      made = this.with(hollow, {
        marks: hollow.marks | (object ? value.marks & PARTIAL : 0),
        element:
          type.element === null || element === null
            ? hollow.element
            : this.filled(type.element, element),
        parts: object ? this.#relabelledAll(value.parts, this.#open) : null,
        mayLack: object ? value.mayLack : null,
      });
      this.#filledIn.set(key, made);
    }
    return made;
  }

  /** The values and the maps that `cut` made, by how many levels are known of each value in them. */
  readonly #cuts = Array.from({ length: DEEPEST }, () => ({
    values: new Map<number, Value>(),
    maps: new Map<number, Tree<Value> | null>(),
  }));

  /** `value`, of which nothing is known more than `levels` levels deep. */
  // DEPTH: `DEEPEST` times a map's 33: each call cuts a value one level down
  public cut(value: Value, levels: number): Value {
    if (value.depth <= levels) return value;
    if (levels === 1) return this.unknown;
    const { values, maps } = this.#cuts[levels]!;
    let made = values.get(value.id);
    if (made === undefined) {
      const cut = (part: Value): Value => this.cut(part, levels - 1);
      made = this.with(value, {
        ...this.#each(value, cut, this.#cuts[levels - 1]!.maps),
        ways: this.trees.each(value.ways, (own) => this.cut(own, levels), maps),
      });
      values.set(value.id, made);
    }
    return made;
  }

  /** What stands in a value, each of it changed; `known` is that change's memory. */
  #each(
    { element, parts, cells }: Pick<Value, "element" | "parts" | "cells">,
    change: (part: Value) => Value,
    known: Known<Tree<Value> | null>,
  ): Pick<Value, "element" | "parts" | "cells"> {
    return {
      element: element === null ? null : change(element),
      parts: this.trees.each(parts, change, known),
      cells: this.trees.each(cells, change, known),
    };
  }

  // The stores that brought it, for the walk that names lines (`sources.ts`)

  /** What a store brought of a value, whatever it holds. */
  #share(kinds: Allowed, marks: Marks): Value {
    return this.of(kinds, { marks: marks & OUTSIDE, element: null, parts: null });
  }

  readonly #stills = new Map<number, Known<Tree<Value> | null>>();

  /** Of what stores brought, that which a value of these kinds may still be. */
  // NOT KNOWN (own): names stores for a message; no verdict reads it
  #stillOf(by: Tree<Value>, kinds: Allowed, marks: Marks): Tree<Value> | null {
    const open = marks & OUTSIDE;
    const key = kinds * 2 + (open === 0 ? 0 : 1);
    let known = this.#stills.get(key);
    if (known === undefined) this.#stills.set(key, (known = new Map()));
    return this.trees.each(
      by,
      (own) => {
        if (own.unknown) return null;
        const left = this.#share(namedKinds(own) & kinds, own.marks & open);
        return left === this.nothing ? null : left;
      },
      known,
    );
  }

  readonly #sharesOf: Fold<Value, Value, number> = {
    none: 0,
    each: (value) => (value.unknown ? 0 : namedKinds(value) | (!value.outside ? 0 : OPEN_SHARE)),
    join: (low, high) => low | high,
    known: new Map(),
  };

  /** The stores that brought a value, `NOBODY` with what none is named for. */
  // NOT KNOWN (value): names stores for a message; no verdict reads it
  public broughtBy(value: Value): Tree<Value> | null {
    const { by } = value;
    if (value.unknown) return by;
    const named = folded<Value, Value, number>(by, null, this.#sharesOf);
    const lacks = namedKinds(value) & ~named;
    const open = value.outside && (named & OPEN_SHARE) === 0 ? OUTSIDE : 0;
    return lacks === 0 && open === 0
      ? by
      : this.trees.merge(by, this.trees.set(null, NOBODY, this.#share(lacks, open)), this.#sum);
  }

  #byEither(a: Value, b: Value): Tree<Value> | null {
    return a.by === b.by ? a.by : this.trees.merge(this.broughtBy(a), this.broughtBy(b), this.#sum);
  }

  /** The stores that brought `value`, with those that brought `kinds` to `other`, which it takes over. */
  #byMore(value: Value, other: Value, kinds: Allowed, marks: Marks = 0): Tree<Value> | null {
    if ((value.by === null && other.by === null) || (kinds === 0 && marks === 0)) return value.by;
    const more = this.broughtBy(other);
    return this.trees.merge(
      this.broughtBy(value),
      more === null ? null : this.#stillOf(more, kinds, marks),
      this.#sum,
    );
  }

  /** The type that a place holds after a store of data from outside: whoever brought that may have brought all of it. */
  #credited(type: Value, by: Tree<Value>): Value {
    const stores = [...this.trees.entries(by)].filter(([, { marks }]) => (marks & OUTSIDE) !== 0);
    if (stores.length !== 1) return type;
    return this.named(type, stores[0]![0]);
  }

  readonly #namedBy = new Map<number, Relabel>();

  /** A value and all its parts as the store `store` brings it. */
  // NOT KNOWN (brought): names stores for a message; no verdict reads it
  public named(value: Value, store: number): Value {
    let by = this.#namedBy.get(store);
    if (by === undefined) {
      const own = (brought: NamedValue): Tree<Value> | null =>
        holdsSome(brought)
          ? this.trees.set(null, store, this.#share(namedKinds(brought), brought.marks))
          : null;
      this.#namedBy.set(store, (by = { ...unchanged(), by: own }));
    }
    return this.#relabelled(value, by);
  }

  readonly #nameless: Relabel = { ...unchanged(), by: () => null };

  /** A value without the stores that brought it: what the walk that names none has. */
  public nameless(value: Value): Value {
    return this.#relabelled(value, this.#nameless);
  }

  // What a test shows of a value

  /** What a value is of which a test for `type` holds; where none it may be passes, the type, for the code that is there. */
  // DEPTH: `DEEPEST` times a map's 33: each call tests a value one level down
  public passing(value: Value, type: Value): Value {
    // (a collection written without an element type says nothing of its elements)
    if (!type.known) return value;
    const whole = (type.kinds & (WHOLE | FRACTION)) === WHOLE ? PROVED : 0;
    const kinds = value.known ? value.kinds & type.kinds : 0;
    if (kinds === 0 || !value.known)
      return this.with(type, {
        from: value.from,
        ways: value.ways,
        marks:
          (type.marks & ~UNION) |
          whole |
          CHECKED |
          (several(type.kinds) ? UNSETTLED : 0) |
          (value.known ? UNMET : 0),
        ...(value.known ? {} : { bare: 0 }),
      });
    const element =
      value.element === null || type.element === null || (kinds & COLLECTIONS) === 0
        ? value.element
        : this.#laid(
            value.refs,
            this.passing(this.#inherited(value, value.element, "element"), type.element),
            "element",
          );
    return this.with(value, {
      kinds,
      marks:
        (value.marks & ~(UNASKED | UNCHECKED)) |
        whole |
        CHECKED |
        ((value.kinds & NULL) !== 0 && (kinds & NULL) === 0 ? TAKEN : 0),
      element,
      ...(element === value.element ? {} : { cells: null, length: null }),
    });
  }

  /** What a value is of which a test for `type` fails: a kind goes only where the type holds all of it. */
  // NOT KNOWN (value): keeps its marks, and nothing is left only where none comes from outside
  public failing(value: Value, type: Value): Value {
    if (value.unknown || !type.known) return value;
    let gone = type.kinds & ~(COLLECTIONS | OBJECT);
    if ((type.marks & SEVERAL) === 0 && this.#covers(type.element, value.element))
      gone |= type.kinds & COLLECTIONS;
    if ((type.kinds & OBJECT) !== 0 && (type.marks & PARTIAL) !== 0) gone |= OBJECT;
    const kinds = namedKinds(value) & ~gone;
    if (kinds === 0 && !value.outside) return this.none("no value passes the test");
    return this.with(value, {
      kinds,
      marks:
        (gone & NULL) === 0
          ? value.marks
          : (value.marks & ~(UNASKED | UNCHECKED)) |
            CHECKED |
            ((namedKinds(value) & NULL) !== 0 ? TAKEN : 0),
    });
  }

  /** Whether every element `held` may be is one of `type`. */
  // DEPTH: `DEEPEST`: each call compares the elements one level down
  #covers(type: Value | null, held: Value | null): boolean {
    if (held === null || (type !== null && type.outside)) return true;
    if (type === null || !type.known || !held.known) return false;
    if ((held.kinds & ~type.kinds) !== 0) return false;
    if ((held.kinds & OBJECT) !== 0 && (type.marks & PARTIAL) === 0) return false;
    if ((held.kinds & COLLECTIONS) === 0) return true;
    return (type.marks & SEVERAL) === 0 && this.#covers(type.element, held.element);
  }
}

/** What the parts of a value have (`Value.has`), without itself. */
export const inside = ({ element, parts, cells }: Value): number =>
  (element?.has ?? 0) | (parts?.has ?? 0) | (cells?.has ?? 0);
