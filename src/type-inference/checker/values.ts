/**
 * What a value may be. A value is a set of arms, one for each kind it may be of, and the same set is the same object. A
 * type is a value too: what a value in a place may be. Every operation works arm by arm and gives no less for a set that
 * says more, so that what is known of a script only grows while it is worked out.
 *
 * Only this file, `fitting.ts` and `showing.ts` open a value.
 */

/**
 * A number is `whole` or a `fraction`, and a place for numbers takes both. `outside` is what came from outside the script
 * without a written type; `unknown` is what the checker does not know.
 */
type ArmKind =
  | "null"
  | "boolean"
  | "string"
  | "whole"
  | "fraction"
  | "list"
  | "dict"
  | "object"
  | "outside"
  | "unknown";

/** One row for each kind; a kind without a row does not compile. */
const KINDS: Record<
  ArmKind,
  {
    readonly index: number;
    /** Any kind may be in it. */
    readonly open?: true;
    /** Two that meet are one of which some parts may be missing (V30 §15), where two lists stay one list or another. */
    readonly merges?: true;
    /** What stands in it stands a level deeper. */
    readonly isLevel?: true;
  }
> = {
  null: { index: 0 },
  boolean: { index: 1 },
  string: { index: 2 },
  whole: { index: 3 },
  fraction: { index: 4 },
  list: { index: 5, isLevel: true },
  dict: { index: 6, isLevel: true },
  object: { index: 7, merges: true },
  outside: { index: 8, open: true },
  unknown: { index: 9, open: true },
};

/** A step from a value to a part of it: the items of a list, the values of a dict, or one property of an object. */
export type PartName = string;
export const ITEM: PartName = "[]";
const ENTRY: PartName = "[key]";
export const property = (name: string): PartName => `.${name}`;

export interface Part {
  readonly value: Value;
  /** Whether it is always there; of which kind it is, is a fact of its own (V30 §15). */
  readonly surely: boolean;
}
export interface Arm {
  readonly id: number;
  readonly kind: ArmKind;
  /** A list or dict that may have nothing in it, whatever its items are. */
  readonly mayBeEmpty: boolean;
  readonly parts: ReadonlyMap<PartName, Part>;
}
export interface Value {
  readonly id: number;
  readonly arms: readonly Arm[];
  /** How many lists or dicts stand inside each other, at most {@link DEEPEST}. */
  readonly depth: number;
}

/** A node of the tables that give the same arms, and the same sets of arms, the same object. */
interface Known<T> {
  readonly next: Map<number, Known<T>>;
  found?: T;
}
const NO_PARTS: ReadonlyMap<PartName, Part> = new Map();
/** How many lists deep a value is known. What stands below is a value that the compiler cannot know. */
const DEEPEST = 255;

export class Values {
  readonly #arms: Known<Arm> = { next: new Map() };
  readonly #values: Known<Value> = { next: new Map() };
  readonly #steps = new Map<PartName, number>();
  #armCount = 0;
  #valueCount = 0;
  /** What two values join to, by their ids. The same two meet at every line that asks for both. */
  readonly #joined = new Map<number, Value>();

  /** Nothing: no value arrives. */
  readonly none = this.of([]);
  readonly null = this.#plain("null");
  readonly boolean = this.#plain("boolean");
  readonly string = this.#plain("string");
  readonly whole = this.#plain("whole");
  readonly fraction = this.#plain("fraction");
  readonly number = this.join(this.whole, this.fraction);
  /** What comes from outside may also be `null`. */
  readonly outside = this.join(this.#plain("outside"), this.null);
  readonly unknown = this.join(this.#plain("unknown"), this.null);

  list(item: Value, mayBeEmpty = false): Value {
    return this.of([
      this.arm("list", new Map([[ITEM, { value: item, surely: true }]]), mayBeEmpty),
    ]);
  }
  dict(entry: Value, mayBeEmpty = false): Value {
    return this.of([
      this.arm("dict", new Map([[ENTRY, { value: entry, surely: true }]]), mayBeEmpty),
    ]);
  }
  object(parts: ReadonlyMap<PartName, Part>): Value {
    return this.of([this.arm("object", parts)]);
  }

  /** What may be either. */
  join(a: Value, b: Value): Value {
    if (a === b || b.arms.length === 0) return a;
    if (a.arms.length === 0) return b;
    const both = a.id * 2 ** 26 + b.id;
    const known = this.#joined.get(both);
    if (known !== undefined) return known;
    const arms: Arm[] = [];
    for (const arm of a.arms) this.#add(arms, arm);
    for (const arm of b.arms) this.#add(arms, arm);
    const sum = this.of(arms);
    this.#joined.set(both, sum);
    return sum;
  }
  sum(all: Iterable<Value>): Value {
    let sum = this.none;
    for (const value of all) sum = this.join(sum, value);
    return sum;
  }
  /** Whether `all` says everything that `part` says. */
  covers(all: Value, part: Value): boolean {
    return (
      all === part || part.arms.every((arm) => all.arms.some((other) => this.#isWithin(arm, other)))
    );
  }
  /** An arm that another covers goes into that one: a list whose items grow stays one list. */
  #add(arms: Arm[], arm: Arm): void {
    let added = arm;
    if (KINDS[arm.kind].merges) {
      const at = arms.findIndex(({ kind }) => kind === arm.kind);
      if (at >= 0) added = this.#merged(arms.splice(at, 1)[0]!, arm);
    }
    if (arms.some((other) => this.#isWithin(added, other))) return;
    for (let i = arms.length - 1; i >= 0; i -= 1)
      if (this.#isWithin(arms[i]!, added)) arms.splice(i, 1);
    arms.push(added);
  }
  #merged(a: Arm, b: Arm): Arm {
    const parts = new Map<PartName, Part>();
    for (const [step, own] of a.parts) {
      const other = b.parts.get(step);
      const value = other === undefined ? own.value : this.join(own.value, other.value);
      parts.set(step, { value, surely: own.surely && other?.surely === true });
    }
    for (const [step, { value }] of b.parts)
      if (!parts.has(step)) parts.set(step, { value, surely: false });
    return this.arm(a.kind, parts);
  }
  #isWithin(a: Arm, b: Arm): boolean {
    if (a === b) return true;
    if (a.kind !== b.kind || (a.mayBeEmpty && !b.mayBeEmpty)) return false;
    for (const [step, { value, surely }] of a.parts) {
      const other = b.parts.get(step);
      if (other === undefined || (other.surely && !surely)) return false;
      // (nothing is known of an item that nobody knows, so a list of those stands for any whose items are known)
      const isAny = other.value.arms.some(isUnknown) && !value.arms.some(isUnknown);
      if (!isAny && !this.covers(other.value, value)) return false;
    }
    for (const [step, { surely }] of b.parts) if (surely && !a.parts.has(step)) return false;
    return true;
  }

  /** What stands at a step. A property that may be missing adds no `null`: whether it is there, {@link isThere} says. */
  part(value: Value, step: PartName): Value {
    let sum = this.none;
    for (const arm of value.arms) {
      const own = arm.parts.get(step);
      if (own !== undefined) sum = this.join(sum, own.value);
      else if (isOpen(arm)) sum = this.join(sum, this.join(this.of([arm]), this.null));
    }
    return sum;
  }
  /** Whether a property is there, in all that this value may be. */
  isThere(value: Value, step: PartName): "surely" | "maybe" | "not" {
    const found = value.arms.map(
      (arm) => arm.parts.get(step)?.surely ?? (isOpen(arm) ? false : null),
    );
    if (found.every((surely) => surely === null)) return "not";
    return found.every((surely) => surely === true) ? "surely" : "maybe";
  }

  onlyNull(value: Value): Value {
    return this.only(value, isNull);
  }
  withoutNull(value: Value): Value {
    return this.only(value, (arm) => !isNull(arm));
  }
  /** What it may be of which the kind is known, but for `null`. */
  known(value: Value): Value {
    return this.only(value, (arm) => !isNull(arm) && !isOpen(arm));
  }
  lists(value: Value): Value {
    return this.only(value, ({ kind }) => kind === "list");
  }
  only(value: Value, isKept: (arm: Arm) => boolean): Value {
    return value.arms.every(isKept) ? value : this.of(value.arms.filter(isKept));
  }
  has(value: Value, kind: ArmKind): boolean {
    return value.arms.some((arm) => arm.kind === kind);
  }
  /** Whether something in it is not known: what came from outside, or what the checker cannot say. */
  openIn(value: Value): "outside" | "unknown" | null {
    return this.has(value, "outside") ? "outside" : this.has(value, "unknown") ? "unknown" : null;
  }
  /** Whether it is of one kind at most that has no parts, but for a `null`. */
  isPlain(value: Value): boolean {
    const { arms } = this.withoutNull(value);
    return arms.length <= 1 && arms.every((arm) => arm.parts.size === 0 && !isOpen(arm));
  }
  /** One whole list or another (V30 §13): each says of which kind its items are, and they do not say the same. */
  isOneOrAnother(value: Value): boolean {
    const rows = this.lists(value).arms.map((arm) => this.known(arm.parts.get(ITEM)!.value));
    return rows.length > 1 && !rows.includes(this.none);
  }
  /** The same with other values in its parts. */
  withParts(value: Value, make: (part: Value, step: PartName) => Value): Value {
    if (value.depth === 0 && value.arms.every(({ parts }) => parts.size === 0)) return value;
    const arms: Arm[] = [];
    for (const arm of value.arms) this.#add(arms, this.#filled(arm, make));
    return this.of(arms);
  }
  #filled(arm: Arm, make: (part: Value, step: PartName) => Value): Arm {
    if (arm.parts.size === 0) return arm;
    const parts = new Map<PartName, Part>();
    for (const [step, { value, surely }] of arm.parts)
      parts.set(step, { value: make(value, step), surely });
    return this.arm(arm.kind, parts, arm.mayBeEmpty);
  }
  /**
   * The lists of `value` with, beside their own items, those of the lists in `other`: one list that carries what named
   * its items before (V30 §12). Where either is one whole list or another, they stay apart.
   */
  // DEPTH: a value is at most DEEPEST lists deep.
  carrying(value: Value, other: Value): Value {
    const [own, more] = [this.lists(value), this.lists(other)];
    if (own.arms.length !== 1 || more.arms.length !== 1) return this.join(value, more);
    const items = this.withoutNull(this.part(more, ITEM));
    return this.withParts(value, (part, step) =>
      step === ITEM ? this.join(this.carrying(part, items), items) : part,
    );
  }
  /** Known so many lists or dicts deep, and below that not known (ADR 0021 rule 1.1). An object is no level. */
  // DEPTH: a value is at most DEEPEST lists deep.
  cut(value: Value, levels: number): Value {
    if (value.depth <= levels) return value;
    let sum = this.none;
    for (const arm of value.arms) {
      const left = levels - levelsOf(arm);
      const own =
        left < 0 ? this.unknown : this.of([this.#filled(arm, (part) => this.cut(part, left))]);
      sum = this.join(sum, own);
    }
    return sum;
  }

  #plain(kind: ArmKind): Value {
    return this.of([this.arm(kind, NO_PARTS)]);
  }
  arm(kind: ArmKind, parts: ReadonlyMap<PartName, Part>, mayBeEmpty = false): Arm {
    let at = nextOf(this.#arms, KINDS[kind].index * 2 + (mayBeEmpty ? 1 : 0));
    // (the order in which an object's properties were met does not count)
    const known = [...parts].map(
      ([step, { value, surely }]) =>
        [this.#stepId(step), step, { value: this.cut(value, DEEPEST - 1), surely }] as const,
    );
    for (const [id, , { value, surely }] of known.sort(([a], [b]) => a - b))
      at = nextOf(nextOf(at, id * 2 + (surely ? 1 : 0)), value.id);
    return (at.found ??= {
      id: (this.#armCount += 1),
      kind,
      mayBeEmpty,
      parts: new Map(known.map(([, step, part]) => [step, part])),
    });
  }
  #stepId(step: PartName): number {
    let id = this.#steps.get(step);
    if (id === undefined) this.#steps.set(step, (id = this.#steps.size));
    return id;
  }
  of(arms: readonly Arm[]): Value {
    const sorted = arms.length > 1 ? [...arms].sort((a, b) => a.id - b.id) : arms;
    let at = this.#values;
    for (const arm of sorted) at = nextOf(at, arm.id);
    return (at.found ??= {
      id: (this.#valueCount += 1),
      arms: sorted,
      depth: sorted.reduce(
        (deepest, arm) =>
          [...arm.parts.values()].reduce(
            (all, { value }) => Math.max(all, value.depth + levelsOf(arm)),
            deepest,
          ),
        0,
      ),
    });
  }
}

export const isNull = ({ kind }: Arm): boolean => kind === "null";
export const isOpen = ({ kind }: Arm): boolean => KINDS[kind].open === true;
const isUnknown = ({ kind }: Arm): boolean => kind === "unknown";
/** The order of the kinds, wherever something has to stand in one order. */
export const orderOf = ({ kind }: Arm): number => KINDS[kind].index;
const levelsOf = ({ kind }: Arm): number => (KINDS[kind].isLevel === true ? 1 : 0);
function nextOf<T>(at: Known<T>, key: number): Known<T> {
  let next = at.next.get(key);
  if (next === undefined) at.next.set(key, (next = { next: new Map() }));
  return next;
}
