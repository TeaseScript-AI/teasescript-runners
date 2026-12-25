import { compileChild, type CompileTask, runCompileTask } from "../../../compile-continuation.js";
import type { TypePlan, TypePropertyPlan } from "../../../plan/model.js";
import { ANY_VALUE } from "../../../type-plans.js";
import type { ValueKind } from "../../../values/value-kinds.js";
import { type Allowed, FRACTION, kindBits, NULL, WHOLE } from "../narrowing/kind-bits.js";
import { propertyName } from "../projection-steps.js";
import type { InCall } from "./in-call.js";
import { find, type Held, keep, drop, type Merge, pairOf, type Tree, Trees } from "./maps.js";
import {
  BORROWED,
  EACH,
  EITHER,
  inside,
  kindsIn,
  LOOSE,
  NULLED,
  ONE_OF,
  OPEN,
  OUTSIDE,
  PARTIAL,
  PASSED,
  RECKONED,
  REFERS,
  SUMMED,
  UNMET,
  UNSETTLED,
  type Value,
  type Values,
  namedKinds,
  namedBare,
} from "./values.js";
import type { Found } from "./walk.js";

/*
 * What type a place takes, level by level, and how one store changes it. As the walk's values, a level never changes and
 * there is one object per content; what a store makes of a level is remembered. So a place that takes a copy of a large
 * value costs only what is new in it, however many places take one.
 */

export type Taken =
  | { readonly answer: "decided"; readonly kind: ValueKind }
  /** No store that may run brings a kind there. */
  | {
      readonly answer: "nothing";
      /**
       * The kinds of which the first value there has one, as a sum of outside data: until a store that has one kind
       * decides, what comes after it is held to them. 0 where a value came first that says nothing itself.
       */
      readonly among?: Allowed;
    }
  /** What decides came by a parameter, and each call types it for itself (rule 1.5). */
  | {
      readonly answer: "each call";
      /** The one kind that every call brings which decides there; another may leave it to a later store. */
      readonly kind?: ValueKind;
    }
  | { readonly answer: "not known" };

export const NOTHING: Taken = { answer: "nothing" };
export const EACH_CALL: Taken = { answer: "each call" };
export const NOT_KNOWN: Taken = { answer: "not known" };
const DECIDED = new Map<ValueKind, Taken>();
export function decidedAs(kind: ValueKind): Taken {
  let taken = DECIDED.get(kind);
  if (taken === undefined) DECIDED.set(kind, (taken = { answer: "decided", kind }));
  return taken;
}
const MAYBE = new Map<ValueKind, Taken>();
function maybeAs(kind: ValueKind): Taken {
  let taken = MAYBE.get(kind);
  if (taken === undefined) MAYBE.set(kind, (taken = { answer: "each call", kind }));
  return taken;
}
const AMONG = new Map<Allowed, Taken>();
function amongAs(kinds: Allowed): Taken {
  let taken = AMONG.get(kinds);
  if (taken === undefined) AMONG.set(kinds, (taken = { answer: "nothing", among: kinds }));
  return taken;
}
/** An unknown value came first. No later operation says anything of it: that one may never run (V30 §12). */
const CAME = amongAs(0);
/** The kinds of which one stands in a place that nothing decides, as far as that is known; 0 where it is not. */
export const amongOf = (taken: Taken): Allowed => (taken.answer === "nothing" ? (taken.among ?? 0) : 0);
/** The answer alone, for what stands below. */
const plainly = (taken: Taken): Taken =>
  taken.answer === "each call" ? EACH_CALL : taken.answer === "nothing" ? NOTHING : taken;

/** One level of what a place takes. */
export interface Level extends Held {
  readonly taken: Taken;
  /** Whether a store may put `null` there. */
  readonly nullable: boolean;
  /** Whether any part of it may be a `null` that came from outside, whatever kind a store decides there (V30 §12). */
  readonly nullableBelow: boolean;
  /** Whether it takes halves only because a store brings what the walk does not know, which may be one. */
  readonly either: boolean;
  /** What a level below is that no store has said anything of. */
  readonly rest: Taken;
  /** The levels below by their steps' numbers, that of a collection's elements by {@link ELEMENT}. */
  readonly below: Tree<Level> | null;
  /** The closed value (`Values.closed`), in its plain form, that decided what stands here. */
  readonly source: Value | null;
}

/** In `Level.has`: a level of which the stores do not say what stands there. */
const UNSAID = 1 << 0;
/** In `Level.has`: a level that some store decided. */
const DECIDES = 1 << 1;
/** In `Level.has`: a level that no store decided, with a part below it that one did. */
const LEFT_OUT = 1 << 2;
/** In `Level.has`: a level at which some store brought what nobody can say (`Values.unknown`). */
const LOST = 1 << 3;
const ELEMENT = 0x7fffffff;

type Known<T> = Map<number, T>;
type Maps = Known<Tree<Level> | null>;

/** What the references of a value say, in their order: what each place that checked it takes there. */
interface Asked {
  readonly id: number;
  readonly levels: readonly Level[];
  readonly down: Map<string, Asked>;
  readonly brought: Known<Level>;
  /** The levels below a level, by what stands there where no store said anything. */
  readonly broughtBelow: Map<Level, Maps>;
  readonly pulled: Known<Level>;
  readonly pulledBelow: Maps;
  readonly resolved: Known<Value>;
  readonly resolvedParts: Known<Tree<Value> | null>;
}

/** What a reference says; it may ask places that are still worked out. */
export type Ask = (ref: number) => CompileTask<Level>;

/** A part of what stands in a place, with the type that it takes there. */
export interface PartType {
  readonly path: readonly string[];
  readonly type: TypePlan;
}

export class Levels {
  #made = 0;
  readonly #levels = new Map<string, Level>();
  readonly #trees: Trees<Level>;
  /** The level that no store has said anything of. */
  readonly nothing: Level;
  readonly unknown: Level;
  /** What data from outside says that no place has checked. */
  readonly #raw: Asked;

  public constructor(
    private readonly values: Values,
    private readonly found: Found,
    private readonly calls: InCall,
    public readonly charge: () => void,
  ) {
    this.#trees = new Trees(() => {
      charge();
      return ++this.#made;
    });
    this.nothing = this.of(NOTHING);
    this.unknown = this.of(NOT_KNOWN);
    this.#raw = this.#askedOf([this.nothing]);
  }

  /** A level of which only this is said. */
  public of(taken: Taken): Level {
    return this.#level({ taken, nullable: false, nullableBelow: false, either: false, rest: taken, below: null, source: null });
  }

  /** What stands below a level where no store said anything. */
  #under({ rest, nullableBelow }: Level): Level {
    const own = this.of(rest);
    return nullableBelow ? this.#with(own, { nullable: true, nullableBelow }) : own;
  }

  /** An exact object, including its fields below the walk's value depth. */
  public record(fields: readonly [string, Level][]): Level {
    let below: Tree<Level> | null = null;
    for (const [step, field] of fields) below = this.#trees.set(below, this.#keyOf(step), field);
    return this.#with(this.nothing, { taken: decidedAs("object"), below });
  }

  public *copied(own: Level, record: Level): CompileTask<Level> {
    if (own === this.nothing || own === record) return record;
    return yield* this.#adoptedBy(own, record);
  }

  #level(made: Omit<Level, keyof Held>): Level {
    const { taken, nullable, nullableBelow, below, source } = made;
    // (below a single value there is nothing, and below a collection nothing but its elements)
    const kind = kindOf(taken);
    const isSaid = kind !== null && (!HOLDS.test(kind) || (kind !== "object" && find(below, ELEMENT) !== null));
    const rest = isSaid ? NOTHING : made.rest;
    const either = made.either && kindOf(taken) === "number";
    const key = `${wordOf(taken)} ${nullable} ${nullableBelow} ${either} ${wordOf(rest)} ${below?.id ?? 0} ${source?.id ?? 0}`;
    let level = this.#levels.get(key);
    if (level === undefined) {
      this.charge();
      const isOpen = taken.answer === "nothing";
      const decides = !isOpen || ((below?.has ?? 0) & DECIDES) !== 0;
      const has =
        ((below?.has ?? 0) & ~DECIDES) |
        (isUnsaid(taken) || isUnsaid(rest) ? UNSAID : 0) |
        (taken.answer === "not known" || rest.answer === "not known" ? LOST : 0) |
        (decides ? DECIDES : 0) |
        (decides && isOpen ? LEFT_OUT : 0);
      const depth = 1 + (below?.depth ?? 0);
      level = { id: ++this.#made, depth, has, taken, nullable, nullableBelow, either, rest, below, source };
      this.#levels.set(key, level);
    }
    return level;
  }

  #with(level: Level, made: Partial<Omit<Level, keyof Held>>): Level {
    return this.#level({ ...level, ...made });
  }

  #keyOf(step: string): number {
    return step === "element" ? ELEMENT : this.values.name(step);
  }

  // What stands at a step

  /** The level at a step below one. */
  public down(level: Level, step: string): Level {
    const { taken, below } = level;
    if (taken.answer === "nothing") return find(below, this.#keyOf(step)) ?? this.#under(level);
    if (taken.answer !== "decided")
      return this.of(plainly(taken));
    if (step === EACH && taken.kind === "dict") return this.of(decidedAs("string"));
    if (step === EACH && taken.kind === "range") return this.of(decidedAs("integer"));
    return find(below, this.#keyOf(step === EACH ? "element" : step)) ?? this.#under(level);
  }

  /**
   * The level with what `change` makes of the one at a path below it. A store into a part of data from outside decides
   * that part, though nothing decides what stands around it (V30 §12).
   */
  public *changed(level: Level, path: readonly string[], change: (level: Level) => CompileTask<Level>): CompileTask<Level> {
    const parents: { level: Level; key: number }[] = [];
    let at = level;
    for (const step of path) {
      if (isUnsaid(at.taken)) break;
      const key = this.#keyOf(step);
      parents.push({ level: at, key });
      at = find(at.below, key) ?? this.#under(at);
    }
    if (parents.length === path.length) at = yield* compileChild(change(at));
    for (let i = parents.length - 1; i >= 0; i -= 1) {
      const { level: parent, key } = parents[i]!;
      at = this.#with(parent, { below: this.#trees.set(parent.below, key, at) });
    }
    return at;
  }

  /** Whether all calls together do not say what a place takes, at some level of it. */
  public isOpen(level: Level): boolean {
    return (level.has & UNSAID) !== 0;
  }

  /** Whether some store brought to it, or to a part of it, what nobody can say: a check of the type says less then. */
  public isLost(level: Level): boolean {
    return (level.has & LOST) !== 0;
  }

  /** The steps to all levels just below. */
  public stepsBelow({ below }: Level): readonly string[] {
    return [...this.#trees.entries(below)].map(([key]) => this.#stepOf(key));
  }

  /** Whether a store decided what is taken somewhere below a level that nothing decided itself. */
  public hasParts({ taken, has }: Level): boolean {
    return taken.answer === "nothing" && (has & DECIDES) !== 0;
  }

  /**
   * The steps to the levels just below that a store said something of, or of what stands below them. What a store of one
   * element says holds for every element (ADR 0021 rule 1.1), also where nothing decided what holds them.
   */
  public stepsSaid({ below }: Level): readonly string[] {
    if (((below?.has ?? 0) & DECIDES) === 0) return [];
    return [...this.#trees.entries(below)].flatMap(([key, { has }]) =>
      (has & DECIDES) === 0 ? [] : [this.#stepOf(key)],
    );
  }

  readonly #skeletons: Known<Level> = new Map();
  readonly #skeletonsBelow: Maps = new Map();

  /** A level without `null` and fractions, which also come along references once every place is worked out. */
  public skeleton(level: Level): Level {
    return runCompileTask(this.#skeleton(level));
  }

  *#skeleton(level: Level): CompileTask<Level> {
    let made = this.#skeletons.get(level.id);
    if (made === undefined) {
      made = this.#with(level, {
        taken: kindOf(level.taken) === "integer" ? decidedAs("number") : level.taken,
        nullable: false,
        nullableBelow: false,
        either: false,
        below: yield* this.#trees.eachTask(level.below, (own) => this.#skeleton(own), this.#skeletonsBelow),
        source: null,
      });
      this.#skeletons.set(level.id, made);
    }
    return made;
  }

  /** A whole number's place that takes a half too; with `either`, where only what the walk does not know may be one. */
  public widened(level: Level, either = false): Level {
    const kind = kindOf(level.taken);
    if (kind === "integer") return this.#with(level, { taken: decidedAs("number"), either });
    return kind === "number" && level.either && !either ? this.#with(level, { either }) : level;
  }

  // What the references of a value say

  readonly #askeds = new Map<string, Asked>();

  #askedOf(levels: readonly Level[]): Asked {
    const own = [...new Set(levels)];
    const key = own.map(({ id }) => id).join(" ");
    let asked = this.#askeds.get(key);
    if (asked === undefined) {
      asked = {
        id: this.#askeds.size,
        levels: own,
        down: new Map(),
        brought: new Map(),
        broughtBelow: new Map(),
        pulled: new Map(),
        pulledBelow: new Map(),
        resolved: new Map(),
        resolvedParts: new Map(),
      };
      this.#askeds.set(key, asked);
    }
    return asked;
  }

  /** What they say of the part at a step: a part with none of its own has its owner's (`Value.refs`). */
  #askedDown(asked: Asked, step: string): Asked {
    let own = asked.down.get(step);
    if (own === undefined) {
      own = this.#askedOf(asked.levels.map((level) => this.down(level, step)));
      asked.down.set(step, own);
    }
    return own;
  }

  *#askedBy(value: Value, theirs: Asked, ask: Ask): CompileTask<Asked> {
    if ((value.has & OPEN) === 0) return this.#raw;
    if (value.refs === null) return theirs;
    const levels: Level[] = [];
    for (const [ref] of this.values.trees.entries(value.refs)) levels.push(yield* compileChild(ask(ref)));
    return this.#askedOf(levels);
  }

  /** The step whose number a part of a value, or a level below one, has. */
  #stepOf(key: number): string {
    return key === ELEMENT ? "element" : this.values.nameOf(key);
  }

  // What a store makes of a level

  /** The level after a store of `value` there. */
  public brought(level: Level, value: Value, ask: Ask): CompileTask<Level> {
    return this.#bring(level, value, this.#raw, ask);
  }

  *#bring(level: Level, whole: Value, theirs: Asked, ask: Ask): CompileTask<Level> {
    if ((whole.known && whole.kinds === 0 && whole.marks === 0) || (whole.marks & BORROWED) !== 0) return level;
    const { values } = this;
    // (two values of one plain form are the same to a place that takes them)
    const value = values.closed(whole) ? values.plain(whole) : values.bareOfRefs(whole);
    const asked = yield* this.#askedBy(whole, theirs, ask);
    // (a part that names places itself may ask one that has changed since)
    if ((inside(value) & REFERS) !== 0) return yield* this.#broughtNew(level, value, asked, ask);
    const pair = pairOf(level, value);
    let made = asked.brought.get(pair);
    if (made === undefined) {
      made = yield* this.#broughtNew(level, value, asked, ask);
      asked.brought.set(pair, made);
    }
    return made;
  }

  // NOT KNOWN (value): asked below, at each use of `kinds`
  *#broughtNew(before: Level, value: Value, asked: Asked, ask: Ask): CompileTask<Level> {
    this.charge();
    const { marks } = value;
    const kinds = value.unknown ? 0 : namedKinds(value);
    const { values } = this;
    // (a `null` from outside is no value of another type: a place without a written type takes it, V30 §12)
    const mayLack = value.outside
      ? asked.levels.some((each) => each.nullableBelow || !isDecided(each))
      : (marks & PARTIAL) !== 0;
    const level = mayLack ? yield* this.#withNullsBelow(before) : before;
    const nullable = level.nullable || this.#mayBeNull(value, asked);
    const first = level.taken.answer === "nothing";
    const isValue = (kinds & ~NULL) !== 0 || value.outside;
    // (while nothing decides, only the first value says which kinds may stand there)
    const next = (taken: Taken): Taken => {
      if (taken.answer !== "nothing") return taken;
      if (level.taken !== NOTHING) return level.taken;
      return taken === NOTHING && isValue ? CAME : taken;
    };
    if (first && level.rest.answer === "nothing" && level.below === null && values.closed(value)) {
      const taken = next(decided(value, []));
      if (taken.answer !== "decided") return this.#with(level, { taken, rest: plainly(taken), nullable });
      const own = this.#with(level, { taken, nullable, source: value });
      return yield* this.#broughtBelow(own, value, asked, ask);
    }
    const refs = value.outside && needsMore(level) ? asked.levels : [];
    const silent = this.#sameInEachCall(value) ? null : silentOf(value);
    const taken = first
      ? next(silent ?? decided(value, refs))
      : silent !== null || kindOfEach(level.taken) !== null
        ? after(level.taken, silent ?? decided(value, asked.levels))
        : level.taken;
    const rest = first && taken.answer !== "decided" ? plainly(taken) : level.rest;
    let own = this.#with(level, { taken, rest, nullable });
    // (nor does the half that stands beside data of an unknown type: rule 1.7, V30 §25)
    const loose =
      (marks & LOOSE) !== 0 &&
      value.outside &&
      asked.levels.some((each) => each.taken.answer !== "decided");
    // An open operation's possible results bound the check. Only a known numeric result widens the place (rule 1.7).
    const half = (kinds & FRACTION) !== 0 && (marks & (EITHER | ONE_OF)) === 0 && !loose;
    const takes = (): boolean =>
      own.taken.answer === "decided" && kindsIn(kinds).includes(own.taken.kind);
    if (silent !== null) {
      if (value.unknown) own = this.maybeAny(own);
      // (a half that the script itself makes there makes the place a `number`: rule 1.2)
      else if (half) own = this.widened(own);
      own = this.#leftOpen(own, plainly(silent));
      // (it decides nothing, but its `null`s and fractions stand there all the same)
      return takes() ? yield* this.#broughtBelow(own, this.#silenced(value), asked, ask) : own;
    }
    // (what a test showed of a part of data from outside decides that part; what only stands beside such data does not)
    if (taken.answer === "nothing" && (marks & LOOSE) === 0 && (value.parts !== null || value.element !== null))
      return yield* this.#broughtBelow(own, value, asked, ask);
    if (taken.answer !== "decided") return own;
    const { kind } = taken;
    if (half) own = this.widened(own);
    if (refs.some((each) => isUnsaid(each.taken))) own = this.#leftOpen(own, NOT_KNOWN);
    for (const each of refs) if (sameKind(each.taken, kind)) own = this.#adopted(own, each);
    // (a store of another kind is an error, and the compiler ignores its value: rule 1.1)
    if (!takes()) return own;
    return yield* this.#broughtBelow(own, value, asked, ask);
  }

  /** Whether a value may be `null`, by what the places that checked it take. */
  // NOT KNOWN (value): the places are asked of one from outside; one that is not known leaves its place so
  #mayBeNull(value: Value, asked: Asked): boolean {
    if (value.unknown || (namedKinds(value) & NULL) === 0) return false;
    return (
      !value.outside ||
      (value.marks & NULLED) !== 0 ||
      (namedBare(value) & NULL) !== 0 ||
      asked.levels.some((each) => each.nullable || !isDecided(each))
    );
  }

  *#broughtBelow(level: Level, value: Value, asked: Asked, ask: Ask): CompileTask<Level> {
    let { below } = level;
    const under = this.#under(level);
    const each = (own: Level | null, part: Value, key: number) =>
      this.#bring(own ?? under, part, this.#partAsked(asked, part, key), ask);
    if (value.element !== null) {
      const before = find(below, ELEMENT);
      const next = yield* compileChild(each(before, value.element, ELEMENT));
      // Copies inherit the collection's decision. A nested literal can still name both sources after losing positions.
      // A joined value alone is not evidence that two distinct cells supplied it.
      const siblings = value.cells !== null || asked !== this.#raw || value.element.refs?.value === null;
      const common = value.length !== 1 && siblings
        ? yield* this.commonFields(next, value.element, ask, before, this.#partAsked(asked, value.element, ELEMENT))
        : next;
      below = this.#trees.set(below, ELEMENT, common);
    }
    below = yield* this.#trees.laidTask(below, value.parts, {
      each,
      known: (parts) => {
        if ((parts.has & REFERS) !== 0) return null;
        const { broughtBelow } = (parts.has & OPEN) === 0 ? this.#raw : asked;
        let known = broughtBelow.get(under);
        if (known === undefined) broughtBelow.set(under, (known = new Map()));
        return known;
      },
    });
    return this.#with(level, { below });
  }

  /** A test of one record says nothing of an open field on a sibling. A stored kind still binds both (V30 §§12–13). */
  public *commonFields(
    level: Level,
    element: Value,
    ask: Ask,
    before: Level | null = null,
    theirs: Asked = this.#raw,
  ): CompileTask<Level> {
    if (element.parts === null || (element.parts.has & OPEN) === 0 || level.below === null) return level;
    let made = level;
    const pending: { element: Value; before: Level | null; theirs: Asked; path: string[] }[] = [
      { element, before, theirs, path: [] },
    ];
    for (let at = pending.pop(); at !== undefined; at = pending.pop()) {
      const parents = yield* this.#askedBy(at.element, at.theirs, ask);
      for (const [key, field] of this.values.trees.entries(at.element.parts)) {
        this.charge();
        if ((field.has & OPEN) === 0) continue;
        const previous = find(at.before?.below ?? null, key);
        const inherited = this.#partAsked(parents, field, key);
        const path = [...at.path, this.#stepOf(key)];
        if (
          field.outside &&
          (field.marks & PASSED) === 0 &&
          (namedBare(field) & ~NULL) === 0 &&
          (namedKinds(field) & ~NULL) !== 0 &&
          (previous === null || previous.taken.answer === "nothing") &&
          (yield* this.#askedBy(field, inherited, ask)).levels.some(({ taken }) => taken.answer === "nothing")
        ) {
          const keep = previous ?? this.nothing;
          made = yield* this.changed(made, path, function* () { return keep; });
        } else if (field.parts !== null) pending.push({ element: field, before: previous, theirs: inherited, path });
      }
    }
    return made;
  }

  /** What the references of a value's part say, where it has none of its own. */
  #partAsked(asked: Asked, part: Value, key: number): Asked {
    return (part.has & OPEN) === 0 || asked === this.#raw
      ? this.#raw
      : this.#askedDown(asked, this.#stepOf(key));
  }

  /** Whether every call brings the parameter that `value` copies one and the same kind, so that each decides alike. */
  // NOT KNOWN (value): only whether it brings anything; the rest is asked of `all`
  #sameInEachCall(value: Value): boolean {
    if (this.values.closed(value)) return true;
    const { from, marks } = value;
    // (a value that is no copy of one was joined over the calls)
    let all: Value | null | undefined = value;
    if (from >= 0) {
      const { parameter, path } = this.values.originOf(from);
      all = this.found.took.get(parameter);
      for (const step of path) all = all == null ? null : this.calls.part(all, step);
    }
    if (!all?.known || value.unknown || (marks & (SUMMED | BORROWED | UNMET)) !== 0) return false;
    return (
      (all.kinds & NULL) === 0 &&
      (all.marks & (UNSETTLED | UNMET)) === 0 &&
      kindsIn(all.kinds).length === 1 &&
      namedKinds(value) !== 0
    );
  }

  readonly #silencedParts = new Map<number, { parts: Known<Tree<Value> | null> }>();

  /** A value that does not tell, with parts that tell no more themselves. */
  #silenced(value: Value): Value {
    const marks = value.marks & (PASSED | SUMMED | BORROWED | UNMET);
    if (marks === 0) return value;
    const change = (part: Value): Value => this.values.with(part, { marks: part.marks | marks });
    let known = this.#silencedParts.get(marks);
    if (known === undefined) this.#silencedParts.set(marks, (known = { parts: new Map() }));
    return this.values.with(value, {
      element: value.element === null ? null : change(value.element),
      parts: this.values.trees.each(value.parts, change, known.parts),
    });
  }

  readonly #left = new Map<Taken, { levels: Known<Level>; below: Maps }>();

  /** What no store has decided yet below a level, one now may have. */
  #leftOpen(level: Level, taken: Taken): Level {
    return runCompileTask(this.#leftOpenTask(level, taken));
  }

  *#leftOpenTask(level: Level, taken: Taken): CompileTask<Level> {
    if (taken.answer === "nothing") return level;
    let known = this.#left.get(taken);
    if (known === undefined)
      this.#left.set(taken, (known = { levels: new Map(), below: new Map() }));
    let made = known.levels.get(level.id);
    if (made === undefined) {
      const change = (own: Level) =>
        this.#leftOpenTask(own.taken.answer === "nothing" ? this.#with(own, { taken }) : own, taken);
      made = this.#with(level, {
        rest: level.rest.answer === "nothing" ? taken : level.rest,
        below: yield* this.#trees.eachTask(level.below, change, known.below),
      });
      known.levels.set(level.id, made);
    }
    return made;
  }

  readonly #open: Known<Level> = new Map();
  readonly #openBelow: Maps = new Map();

  /** A level as it is once something stands there of which parts may come from outside. */
  *#withNullsBelow(level: Level): CompileTask<Level> {
    if (level.nullableBelow) return level;
    let made = this.#open.get(level.id);
    if (made === undefined) {
      made = this.#with(level, {
        nullableBelow: true,
        below: yield* this.#trees.eachTask(level.below, (own) => this.#partOfOutside(own), this.#openBelow),
      });
      this.#open.set(level.id, made);
    }
    return made;
  }

  *#partOfOutside(level: Level): CompileTask<Level> {
    return this.optional(yield* this.#withNullsBelow(level));
  }

  readonly #any: Known<Level> = new Map();
  readonly #anyBelow: Maps = new Map();

  /** A fallback can be null without widening the value it replaces (ADR 0021 rule 7). */
  public optional(level: Level): Level {
    return this.#with(level, { nullable: true });
  }

  /** A store the walk does not know may itself bring a fraction or null (ADR 0021 rule 1.2). */
  public maybeAny(level: Level): Level {
    return runCompileTask(this.#maybeAny(level));
  }

  *#maybeAny(level: Level): CompileTask<Level> {
    let made = this.#any.get(level.id);
    if (made === undefined) {
      made = this.#with(this.widened(level, true), {
        nullable: true,
        below: yield* this.#trees.eachTask(level.below, (own) => this.#maybeAny(own), this.#anyBelow),
      });
      this.#any.set(level.id, made);
    }
    return made;
  }

  readonly #adoptions: Known<Level> = new Map();
  readonly #adopting = new Map<Level, Merge<Level>>();

  /** What stands below a place that a value was checked by decides here too, where nothing has yet. */
  #adopted(level: Level, other: Level): Level {
    return runCompileTask(this.#adoptedTask(level, other));
  }

  *#adoptedTask(level: Level, other: Level): CompileTask<Level> {
    const pair = pairOf(level, other);
    let made = this.#adoptions.get(pair);
    if (made === undefined) {
      this.charge();
      const under = this.#under(level);
      let by = this.#adopting.get(under);
      if (by === undefined) {
        const known: Maps = new Map();
        by = {
          left: keep,
          right: (tree) => this.#trees.eachTask(tree, (own) => this.#adoptedBy(under, own), known),
          both: (own, theirs) => this.#adoptedBy(own, theirs),
          same: keep,
          known: new Map(),
        };
        this.#adopting.set(under, by);
      }
      const below = yield* this.#trees.mergeTask(level.below, other.below, by);
      made = this.#leftOpen(this.#with(level, { below }), other.rest);
      this.#adoptions.set(pair, made);
    }
    return made;
  }

  #adoptedBy(own: Level, theirs: Level): CompileTask<Level> {
    const nullable = own.nullable || theirs.nullable;
    let { taken, rest, either } = own;
    if (taken.answer === "nothing" && theirs.taken.answer !== "nothing") {
      taken = plainly(theirs.taken);
      ({ either } = theirs);
      if (taken.answer !== "decided") rest = taken;
    } else if (kindOf(taken) === "integer" && kindOf(theirs.taken) === "number") ({ taken, either } = theirs);
    return this.#adoptedTask(this.#with(own, { taken, rest, nullable, either }), theirs);
  }

  // What comes along the references: `null` and fractions, which only ever come

  readonly #pulls: Known<Level> = new Map();
  readonly #pulling: Merge<Level> = {
    left: keep,
    right: drop,
    both: (own, theirs) => this.#pull(own, theirs),
    same: keep,
    known: new Map(),
  };

  /** Takes over `null` and fractions, level by level where both have one. */
  public pull(level: Level, theirs: Level): Level {
    return runCompileTask(this.#pull(level, theirs));
  }

  *#pull(level: Level, theirs: Level): CompileTask<Level> {
    if (level === theirs) return level;
    const pair = pairOf(level, theirs);
    let made = this.#pulls.get(pair);
    if (made === undefined) {
      this.charge();
      made = this.#with(kindOf(theirs.taken) === "number" ? this.widened(level, theirs.either) : level, {
        nullable: level.nullable || theirs.nullable,
        below: yield* this.#trees.mergeTask(level.below, theirs.below, this.#pulling),
      });
      this.#pulls.set(pair, made);
    }
    return made;
  }

  /** A level with what the references of a value that was brought there (`#reached`) say of it. */
  public pulled(level: Level, value: Value, ask: Ask): CompileTask<Level> {
    return this.#pulledBy(level, value, this.#raw, ask);
  }

  *#pulledBy(level: Level, whole: Value, theirs: Asked, ask: Ask): CompileTask<Level> {
    if ((whole.has & OPEN) === 0) return level;
    const asked = yield* this.#askedBy(whole, theirs, ask);
    const value = this.values.bareOfRefs(whole);
    const named = (inside(value) & REFERS) !== 0;
    if (asked === this.#raw && !named) return level;
    const pair = pairOf(level, value);
    let made = named ? undefined : asked.pulled.get(pair);
    if (made === undefined) {
      this.charge();
      made = level;
      if (value.outside)
        for (const each of asked.levels) made = this.pull(made, each);
      let { below } = made;
      const each = (own: Level | null, part: Value, key: number) =>
        own === null ? null : this.#pulledBy(own, part, this.#partAsked(asked, part, key), ask);
      const element = value.element === null ? null : each(find(below, ELEMENT), value.element, ELEMENT);
      if (element !== null) below = this.#trees.set(below, ELEMENT, yield* compileChild(element));
      below = yield* this.#trees.laidTask(below, value.parts, {
        each,
        known: (parts) => ((parts.has & REFERS) !== 0 ? null : asked.pulledBelow),
      });
      made = this.#with(made, { below });
      if (!named) asked.pulled.set(pair, made);
    }
    return made;
  }

  readonly #reachedValues: Known<Value> = new Map();
  readonly #reachedParts: Known<Tree<Value> | null> = new Map();

  /** What of a value a store brought to the levels below the one that it made: a place takes none of another kind. */
  // NOT KNOWN (value): goes further down only where the kind of the level is named
  // DEPTH: `DEEPEST` times a map's 33: each call reads a value one level down
  public reached(value: Value, level: Level): Value {
    const { values } = this;
    if ((value.has & OPEN) === 0 || (value.marks & BORROWED) !== 0) return values.none("a sum of no parts");
    if ((inside(value) & OPEN) === 0) return value;
    const pair = pairOf(value, level);
    let made = this.#reachedValues.get(pair);
    if (made === undefined) {
      this.charge();
      const { taken } = level;
      if (taken.answer !== "decided" || value.unknown || !kindsIn(namedKinds(value)).includes(taken.kind))
        made = values.with(value, { element: null, parts: null, cells: null, length: null });
      else {
        const element = find(level.below, ELEMENT);
        made = values.with(value, {
          element: value.element === null || element === null ? null : this.reached(value.element, element),
          parts: values.trees.laid(value.parts, level.below, {
            each: (part, own) => (part === null ? null : this.reached(part, own)),
            known: () => this.#reachedParts,
          }),
          cells: null,
          length: null,
        });
      }
      this.#reachedValues.set(pair, made);
    }
    return made;
  }

  // What a store waits for

  readonly #wanting: Known<boolean> = new Map();

  /** Asks every reference in a store's value that may still say something of the level it comes to. */
  // DEPTH: `DEEPEST`: each call reads a value one level down
  public asks(level: Level, value: Value, theirs: Tree<Value> | null, ask: (ref: number) => void): void {
    if ((value.has & OPEN) === 0) return;
    const refs = value.refs ?? theirs;
    const all = (): void => {
      for (const [ref] of this.values.trees.entries(refs)) ask(ref);
    };
    if ((inside(value) & REFERS) === 0) {
      if (refs !== null && this.#wants(level, this.values.bareOfRefs(value))) all();
      return;
    }
    this.charge();
    if (value.outside && needsMore(level)) all();
    // (the places that a part asks by its owner's references are those the owner asks)
    if (value.element !== null) this.asks(this.down(level, "element"), value.element, refs, ask);
    for (const [name, part] of this.values.trees.entries(value.parts))
      this.asks(this.down(level, this.values.nameOf(name)), part, refs, ask);
  }

  /** Whether data from outside in a value may still decide something of the level it comes to, or of one below. */
  // DEPTH: `DEEPEST`: each call reads a value one level down
  #wants(level: Level, value: Value): boolean {
    if ((value.has & OPEN) === 0) return false;
    if (level.taken.answer !== "decided")
      return level.taken.answer === "nothing" && (value.outside || level.rest.answer === "nothing");
    if (value.outside && needsMore(level)) return true;
    if ((inside(value) & OPEN) === 0) return false;
    const pair = pairOf(level, value);
    let known = this.#wanting.get(pair);
    if (known === undefined) {
      this.charge();
      known =
        (value.element !== null && this.#wants(this.down(level, "element"), value.element)) ||
        [...this.values.trees.entries(value.parts)].some(([name, part]) =>
          this.#wants(this.down(level, this.values.nameOf(name)), part),
        );
      this.#wanting.set(pair, known);
    }
    return known;
  }

  // What a level says of a value

  readonly #valuesOf: Known<Value> = new Map();
  readonly #partsOf: Known<Tree<Value> | null> = new Map();

  /** What may stand in a place, by what it takes alone. */
  public valueOf(level: Level): Value {
    return runCompileTask(this.#valueOf(level));
  }

  *#valueOf(level: Level): CompileTask<Value> {
    const { values } = this;
    const { taken, nullable, below, rest } = level;
    if (taken.answer === "nothing") return values.fromOutside("of a place without a type");
    if (taken.answer !== "decided") return values.unknown;
    let made = this.#valuesOf.get(level.id);
    if (made === undefined) {
      this.charge();
      // (data that a place checked as an object may lack what it names: the check reads the properties that are there)
      const isObject = taken.kind === "object";
      const element = find(below, ELEMENT);
      const under = rest.answer === "nothing" ? values.fromOutside("of a place without a type") : values.unknown;
      made = values.of(kindBits(taken.kind) | (nullable ? NULL : 0), {
        bare: 0,
        marks: (isObject ? PARTIAL : 0) | (level.either ? EITHER : 0),
        element: /^(list|set|dict)$/.test(taken.kind)
          ? element === null
            ? under
            : yield* compileChild(this.#valueOf(element))
          : null,
        parts: isObject
          ? yield* values.trees.laidTask(null, below, {
              each: (_, own, key) => (key === ELEMENT ? null : this.#valueOf(own)),
              known: () => this.#partsOf,
            })
          : null,
      });
      if (isObject) made = values.openObject(made);
      this.#valuesOf.set(level.id, made);
    }
    return made;
  }

  /** A value with each reference replaced by what its place takes; still from outside where one does not say. */
  public resolved(value: Value, ask: Ask): CompileTask<Value> {
    return this.#resolved(value, this.#raw, ask);
  }

  /*
   * What comes of a part without references of its own still has none, and so has its owner's: where a place says nothing
   * of it, it is as open by that place as by none.
   */
  *#resolved(whole: Value, theirs: Asked, ask: Ask): CompileTask<Value> {
    if ((whole.has & OPEN) === 0) return whole;
    const { values } = this;
    const asked = yield* this.#askedBy(whole, theirs, ask);
    const value = values.bareOfRefs(whole);
    const named = (inside(value) & REFERS) !== 0;
    let made = named ? undefined : asked.resolved.get(value.id);
    if (made === undefined) {
      this.charge();
      const each = (part: Value, key: number) =>
        this.#resolved(part, this.#partAsked(asked, part, key), ask);
      const element = value.element === null ? null : yield* compileChild(each(value.element, ELEMENT));
      const parts = yield* values.trees.laidTask(null, value.parts, {
        each: (_, part, key) => each(part, key),
        known: (tree) => ((tree.has & REFERS) !== 0 ? null : asked.resolvedParts),
      });
      const own = { element, parts, cells: null, length: null };
      if (!value.outside)
        made = element === value.element && parts === value.parts ? value : values.with(value, own);
      else if (asked.levels.some(({ taken }) => taken.answer !== "decided"))
        made = values.with(value, own);
      else {
        const mayBeNull = this.#mayBeNull(value, asked);
        const known = values.with(value, {
          ...own,
          kinds: mayBeNull ? namedKinds(value) | NULL : namedKinds(value) & ~NULL,
          marks: value.marks & ~(OUTSIDE | NULLED),
        });
        made = asked.levels.reduce((sum, level) => {
          const its = this.valueOf(level);
          return values.join(sum, mayBeNull ? its : values.present(its));
        }, known);
      }
      if (!named) asked.resolved.set(value.id, made);
    }
    return whole.refs === null ? made : values.with(made, { refs: whole.refs });
  }

  readonly #fittedValues: Known<Value> = new Map();
  readonly #fittedParts: Known<Tree<Value> | null> = new Map();

  /** A value read from a place, without what that place's stores refused or checked away. */
  // DEPTH: `DEEPEST` times a map's 33: each call reads a value one level down
  public fitted(whole: Value, level: Level): Value {
    const { values } = this;
    const { taken, source, below } = level;
    if (taken.answer !== "decided" || whole === values.nothing) return whole;
    if (source !== null && values.closed(whole) && values.plain(whole) === source) return whole;
    if (whole.unknown || (whole.marks & SUMMED) !== 0) return this.valueOf(level);
    if (whole.outside || (whole.marks & UNMET) !== 0) return whole;
    const value = values.bareOfRefs(whole);
    const pair = pairOf(value, level);
    let made = this.#fittedValues.get(pair);
    if (made === undefined) {
      this.charge();
      const room = kindBits(taken.kind) | NULL;
      // (a half that a whole number's place may be brought is checked there, so none stands in it)
      const kinds = whole.kinds & (taken.kind === "number" ? room | WHOLE | FRACTION : room);
      const element = find(below, ELEMENT);
      made =
        kinds === 0
          ? values.none("no value passes the test")
          : values.with(value, {
              kinds,
              // (a copy takes its source's type, whichever call brought it there: V30 §12)
              marks: value.marks & ~PASSED,
              parts: values.trees.laid(value.parts, below, {
                each: (part, own) => (part === null ? null : this.#fittedPart(part, own)),
                known: () => this.#fittedParts,
              }),
              ...(element === null || value.element === null
                ? {}
                : { element: this.#fittedPart(value.element, element), cells: null, length: null }),
            });
      this.#fittedValues.set(pair, made);
    }
    return whole.refs === null ? made : values.with(made, { refs: whole.refs });
  }

  #fittedPart(part: Value, level: Level): Value {
    const made = this.fitted(part, level);
    // (what the place alone says of it is not what checked its owner)
    return made === part || part.refs !== null || (!part.unknown && (part.marks & SUMMED) === 0)
      ? made
      : this.values.unchecked(made);
  }

  // The check of it

  readonly #plans: Known<{ readonly plan: TypePlan | null }> = new Map();
  readonly #readers: Known<{ readonly plan: TypePlan | null }> = new Map();

  /** The check of what a place without a written type takes; a part that nothing decides is left open (`partsOf`). */
  public planOf(level: Level, reader = false): TypePlan | null {
    return runCompileTask(this.#plan(level, reader));
  }

  *#plan(level: Level, reader: boolean): CompileTask<TypePlan | null> {
    const { taken, below, nullable } = level;
    const among = amongOf(taken);
    if (taken.answer !== "decided" && among === 0) return null;
    const plans = reader ? this.#readers : this.#plans;
    let made = plans.get(level.id);
    if (made === undefined) {
      this.charge();
      if (taken.answer === "decided")
        made = { plan: yield* this.#planOf(taken.kind, below, nullable, reader) };
      else {
        const members: TypePlan[] = [];
        for (const kind of oneOf(nullable ? among | NULL : among))
          members.push(yield* this.#planOf(kind, null, false, reader));
        made = { plan: { kind: "union", members } };
      }
      plans.set(level.id, made);
    }
    return made.plan;
  }

  *#planOf(
    kind: ValueKind,
    below: Tree<Level> | null,
    nullable: boolean,
    reader: boolean,
  ): CompileTask<TypePlan> {
    // (outside data brings a `null` only where a store of the script may put one: rule 1.2)
    const made = (type: TypePlan): TypePlan => (nullable ? orNull(type) : type);
    if (kind === "list" || kind === "set" || kind === "dict") {
      const element = find(below, ELEMENT);
      return made({
        kind,
        element: element === null ? null : yield* compileChild(this.#plan(element, reader)),
      });
    }
    if (kind !== "object") return made({ kind });
    const properties: TypePropertyPlan[] = [];
    for (const [key, level] of this.#trees.entries(below)) {
      const type = yield* compileChild(this.#plan(level, reader));
      // A check ignores open fields. A reader must keep them to repair a missing field.
      if (type !== null || reader)
        properties.push({ name: propertyName(this.#stepOf(key)), type: type ?? ANY_VALUE });
    }
    return made({ kind, properties });
  }

  readonly #partTypes: Known<readonly PartType[]> = new Map();

  /** What `planOf` leaves out: each part that a store decided below a level that none did. */
  public partsOf(level: Level): readonly PartType[] {
    return runCompileTask(this.#partsTask(level));
  }

  *#partsTask(level: Level): CompileTask<readonly PartType[]> {
    const { taken, has } = level;
    if ((has & LEFT_OUT) === 0 || isUnsaid(taken)) return NO_PARTS;
    let made = this.#partTypes.get(level.id);
    if (made === undefined) {
      const parts: PartType[] = [];
      for (const step of this.stepsSaid(level)) {
        const own = this.down(level, step);
        const type = taken.answer === "nothing" ? this.planOf(own) : null;
        const below = yield* compileChild(this.#partsTask(own));
        if (type !== null) parts.push({ path: [step], type });
        for (const one of below) parts.push({ ...one, path: [step, ...one.path] });
        this.charge();
      }
      this.#partTypes.set(level.id, (made = parts));
    }
    return made;
  }
}

const NO_PARTS: readonly PartType[] = [];

export const orNull = (type: TypePlan): TypePlan =>
  type.kind === "null" || (type.kind === "union" && type.members.some(({ kind }) => kind === "null"))
    ? type
    : { kind: "union", members: [type, { kind: "null" }] };

/** The kinds of a type by their names: a number may be whole. */
export const oneOf = (kinds: Allowed): readonly ValueKind[] =>
  kindsIn((kinds & FRACTION) === 0 ? kinds : kinds & ~WHOLE);
const wordOf = (taken: Taken): string =>
  taken.answer === "decided"
    ? taken.kind
    : `(${taken.answer} ${(taken.answer === "nothing" ? taken.among : kindOfEach(taken)) ?? ""})`;
export const kindOf = (taken: Taken): ValueKind | null =>
  taken.answer === "decided" ? taken.kind : null;
/** The one kind that a place takes in each call that decides it (`Taken`). */
export const kindOfEach = (taken: Taken): ValueKind | null =>
  (taken.answer === "each call" ? taken.kind : null) ?? null;
const isUnsaid = ({ answer }: Taken): boolean => answer === "not known" || answer === "each call";
const isDecided = ({ taken }: Level): boolean => taken.answer === "decided";
const isNumber = (kind: ValueKind | null): boolean => kind === "integer" || kind === "number";
const sameKind = (taken: Taken, kind: ValueKind): boolean =>
  kindOf(taken) === kind || (isNumber(kind) && isNumber(kindOf(taken)));

/** Whether a reference may still decide something of a level: its kind, or what stands below it. */
const needsMore = ({ taken }: Level): boolean =>
  taken.answer === "nothing" ||
  (taken.answer === "decided" && /^(list|set|dict|object)$/.test(taken.kind));

/** What the answer is where a value says of itself that it does not tell. */
function silentOf(value: Value): Taken | null {
  const { marks } = value;
  if ((marks & PASSED) !== 0) {
    if (!value.known || (marks & (SUMMED | UNSETTLED | UNMET | EITHER)) !== 0) return EACH_CALL;
    const own = kindsIn(value.kinds & ~NULL);
    return own.length === 1 && !HOLDS.test(own[0]!) ? maybeAs(own[0]!) : EACH_CALL;
  }
  return !value.unknown && (marks & (SUMMED | BORROWED | UNMET)) === 0 ? null : NOT_KNOWN;
}
const HOLDS = /^(list|set|dict|object|range)$/;

/**
 * What a place takes after one more store, where the calls until then brought one kind or nothing: a store of that kind
 * decides it in every call, and one that decides nothing leaves it.
 */
function after(taken: Taken, next: Taken): Taken {
  const own = kindOfEach(taken);
  if (own === null || next.answer === "nothing") return taken;
  const theirs = kindOf(next) ?? kindOfEach(next);
  if (theirs !== own && !(isNumber(own) && isNumber(theirs))) return EACH_CALL;
  const kind = own === "number" ? own : theirs!;
  return next.answer === "decided" ? decidedAs(kind) : maybeAs(kind);
}

/** What the first value that a level takes decides there: `null` and data from outside nothing (rule 1.7). */
// NOT KNOWN (value): data from outside decides nothing, so only the script's own kinds count (rule 1.7)
function decided(value: Value, refs: readonly Level[]): Taken {
  if (value.unknown) return NOT_KNOWN;
  const own = kindsIn(namedKinds(value) & ~NULL);
  // (outside data that no place has checked decides nothing beside a kind of the script's own: rule 1.7)
  const all = refs.map(({ taken }) => taken);
  const answers = own.length === 0 ? all : all.filter(({ answer }) => answer !== "nothing");
  if (own.length === 0 && answers.every(({ answer }) => answer === "nothing")) return NOTHING;
  if (own.length === 0 && answers.every(({ answer }) => answer === "each call")) return EACH_CALL;
  // (a copy of a written union's value leaves it to a later store: rule 1.3)
  if ((value.marks & UNSETTLED) !== 0) return NOTHING;
  // (nor does what stands beside data that is held to nothing)
  if ((value.marks & LOOSE) !== 0 && all.some(({ answer }) => answer === "nothing")) return NOTHING;
  if (answers.some(({ answer }) => answer !== "decided")) return NOT_KNOWN;
  const kinds = new Set<ValueKind>([...own, ...answers.map((each) => kindOf(each)!)]);
  if (kinds.has("number")) kinds.delete("integer");
  const [kind] = kinds;
  if (kinds.size === 1) return decidedAs(kind!);
  if (answers.length > 0 || (value.marks & ONE_OF) === 0) return NOT_KNOWN;
  // (what an operation makes of outside data leaves it to a later store, and is of one of its kinds until then: V30 §12;
  // where such data itself may stand there instead, nobody knows)
  if (value.outside || (value.marks & RECKONED) !== 0) return NOTHING;
  return amongAs((value.kinds & ~NULL) | (kinds.has("number") ? WHOLE : 0));
}
