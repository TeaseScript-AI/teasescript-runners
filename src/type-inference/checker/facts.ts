/**
 * What is known of a value at a place and a moment: what it may be now, and what a copy of it may hold. Every message goes
 * by the first, and every type that the script's own values decide by the second: a union that the creator wrote goes
 * along with a copy (195417 on #7927), and an empty list with the kind of the items that it had (V30 §12).
 */
import type { PartName, Value, Values } from "./values.js";

export interface Fact {
  readonly id: number;
  readonly now: Value;
  /** The kinds of `now` are among them. Of a list it does not say whether it may be empty. */
  readonly may: Value;
}

export class Facts {
  readonly values: Values;
  readonly #all = new Map<number, Fact>();
  readonly #types = new Map<Value, Value>();
  readonly none: Fact;
  readonly null: Fact;

  constructor(values: Values) {
    this.values = values;
    this.none = this.plain(values.none);
    this.null = this.plain(values.null);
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
  part({ now, may }: Fact, step: PartName): Fact {
    return this.of(this.values.part(now, step), this.values.part(may, step));
  }
  onlyNull({ now }: Fact): Fact {
    return this.plain(this.values.onlyNull(now));
  }
  withoutNull({ now, may }: Fact): Fact {
    return this.of(this.values.withoutNull(now), this.values.withoutNull(may));
  }
  /** Known so many lists deep. */
  cut({ now, may }: Fact, levels: number): Fact {
    return this.of(this.values.cut(now, levels), this.values.cut(may, levels));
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
