/**
 * What is known of a value at a place and a moment: what it may be now, and what a copy of it may hold. Every message goes
 * by the first, and every type that the script's own values decide by the second: a union that the creator wrote goes
 * along with a copy (195417 on #7927), and an empty list with the kind of the items that it had (V30 §12).
 */
import { HAS_ITEMS, ITEM, MAY_BE_EMPTY, type PartName, type Value, type Values } from "./values.js";

export interface Fact {
  readonly id: number;
  readonly now: Value;
  /** The kinds of `now` are among them. Of a list it does not say whether it may be empty. */
  readonly may: Value;
}

/** What came on all ways, and as much of its kinds as a play surely brings. */
export interface Came {
  readonly fact: Fact;
  readonly sure: Value;
}

export class Facts {
  readonly values: Values;
  readonly #all = new Map<number, Fact>();
  readonly #types = new Map<Value, Value>();
  readonly #named = new Map<Fact, Value>();
  readonly none: Fact;
  readonly null: Fact;
  /** What never came, behind a line where the script stops. */
  readonly failed: Fact;

  constructor(values: Values) {
    this.values = values;
    this.none = this.plain(values.none);
    this.null = this.plain(values.null);
    this.failed = this.plain(values.failed);
  }
  of(now: Value, may: Value): Fact {
    const type = this.typeOf(may);
    const key = now.id * 2 ** 26 + type.id;
    let fact = this.#all.get(key);
    if (fact === undefined) this.#all.set(key, (fact = { id: this.#all.size + 1, now, may: type }));
    return fact;
  }
  /** A value of which a copy may hold just what it is. */
  plain(value: Value): Fact {
    return this.of(value, value);
  }
  /** A number is whole or not by its value, and its place takes fractions where it is written as `4.0`. */
  ofLiteral(value: string | number | boolean | null, isDecimal: boolean): Fact {
    const { values } = this;
    if (value === null) return this.null;
    if (typeof value === "string") return this.plain(values.string);
    if (typeof value === "boolean") return this.plain(values.boolean);
    const isWhole = Number.isInteger(value);
    const now = isWhole ? values.whole : values.fraction;
    return this.of(now, isWhole && !isDecimal ? now : values.number);
  }
  /** A value as a type: whether a list of it may be empty is nothing that a type says. */
  // DEPTH: a value is at most DEEPEST lists deep.
  typeOf(value: Value): Value {
    let type = this.#types.get(value);
    if (type === undefined) {
      const { values } = this;
      type = values.none;
      for (const arm of value.arms) {
        const parts = new Map(
          [...arm.parts].map(([step, part]) => [
            step,
            { value: this.typeOf(part.value), surely: part.surely },
          ]),
        );
        type = values.join(type, values.of([values.arm(arm.kind, parts)]));
      }
      this.#types.set(value, type);
    }
    return type;
  }
  join(a: Fact, b: Fact): Fact {
    if (a === b) return a;
    return this.of(this.values.join(a.now, b.now), this.values.join(a.may, b.may));
  }
  sum(all: Iterable<Fact>): Fact {
    let sum = this.none;
    for (const fact of all) sum = this.join(sum, fact);
    return sum;
  }
  /** Whether `all` says everything that `part` says. */
  covers(all: Fact, part: Fact): boolean {
    if (all === part) return true;
    return this.values.covers(all.now, part.now) && this.values.covers(all.may, part.may);
  }
  part({ now, may }: Fact, step: PartName): Fact {
    return this.of(this.values.part(now, step), this.values.part(may, step));
  }
  /** Only as far as it is `null`. Where it is nothing else nothing is learned. */
  onlyNull(fact: Fact): Fact {
    return this.hasOther(fact) ? this.plain(this.values.onlyNull(fact.now)) : fact;
  }
  withoutNull({ now, may }: Fact): Fact {
    return this.of(this.values.withoutNull(now), this.values.withoutNull(may));
  }
  /** What is left of it as far as `which` may be `null`, and may be something else. */
  asNull(fact: Fact, which: Fact): Fact {
    if (!this.hasOther(which)) return this.onlyNull(fact);
    return this.hasNull(which) ? fact : this.withoutNull(fact);
  }
  hasNull({ now }: Fact): boolean {
    return this.values.onlyNull(now) !== this.values.none;
  }
  hasOther({ now }: Fact): boolean {
    return this.values.withoutNull(now) !== this.values.none;
  }
  /** Whether it is a list that is surely empty. */
  isEmpty(fact: Fact): boolean {
    return this.holdsNoItem(fact) && this.values.lists(fact.now) === fact.now;
  }
  /** Whether it is surely empty as far as it is a list. */
  holdsNoItem({ now }: Fact): boolean {
    const { arms } = this.values.lists(now);
    return (
      arms.length > 0 &&
      arms.every(
        ({ size, parts }) => size === MAY_BE_EMPTY && parts.get(ITEM)!.value === this.values.none,
      )
    );
  }
  /** Whether it is a list that surely has an item. */
  hasItems({ now }: Fact): boolean {
    return now.arms.every(({ kind, size }) => kind === "list" && size === HAS_ITEMS);
  }
  /** Known so many lists deep. */
  cut({ now, may }: Fact, levels: number): Fact {
    return this.of(this.values.cut(now, levels), this.values.cut(may, levels));
  }
  /** The value with, for the items of an empty list, those that it is a list of (V30 §12). */
  // DEPTH: a value is at most DEEPEST lists deep.
  named(fact: Fact): Value {
    const { now, may } = fact;
    if (!now.hasEmpty) return now;
    let named = this.#named.get(fact);
    if (named === undefined) {
      const { values } = this;
      named = values.withParts(now, (part, step) => {
        const own = values.part(may, step);
        if (part !== values.none) return this.named(this.of(part, own));
        // (of a list of which nobody knows the items it is not said that they do not fit)
        return values.openIn(own) === null ? own : part;
      });
      this.#named.set(fact, named);
    }
    return named;
  }
  /** A list carries the kind of the items that it had on some way to here, also when it is empty now (V30 §12). */
  carrying({ now, may }: Fact, before: Fact): Fact {
    return this.of(now, this.values.carrying(may, before.may));
  }
  /** Whether a value comes at all. */
  arrives({ now }: Fact): boolean {
    return now !== this.values.none;
  }
}
