import type { Binding, Step } from "./reach.js";
import {
  type Value,
  brought,
  join,
  part,
  into,
  has,
  fits,
  trace,
  NONE,
  UNKNOWN,
  OUTSIDE,
  NUMBER,
  NULL,
  waiting,
  waits,
  waitsIn,
  same,
  copied,
  cut,
  uncertain,
} from "./values.js";

export interface Offer {
  readonly step: Step;
  readonly value: Value;
  readonly order: number;
}
export interface Choice {
  readonly value: Value;
  readonly by?: Step;
  readonly needs: readonly number[];
}

function concrete(v: Value) {
  return v.filter(
    (x) =>
      x.kind !== "waiting" && x.kind !== "outside" && x.kind !== "unknown" && x.kind !== "null",
  );
}

function domain(v: Value) {
  let result = NONE;
  for (const x of v) result = join(result, x.domain ?? [x]);
  return result;
}

interface Level {
  readonly kind: Value;
  readonly source: Step;
}

export class Place {
  value: Value;
  by: Step | undefined;
  readonly #levels: Level[] = [];
  readonly #open = new Set<number>();
  readonly #competing: boolean;
  readonly lifetime: number;
  constructor(
    readonly id: number,
    lifetime: number,
    readonly binding: Binding | undefined,
    readonly written: Value | undefined,
    readonly limit: number | undefined,
    stores: readonly Step[],
  ) {
    this.value = written ?? waiting(id);
    this.lifetime = lifetime;
    // A null store can make a place optional but cannot settle its kind.
    // A sole source can pass its value straight on, even through many bodies.
    this.#competing =
      stores.filter((s) => s.inputs[0]?.node.kind !== "nullLiteral" || s.stage === "parameter")
        .length > 1;
  }

  order(step: Step) {
    return step.node === this.binding?.site ? -1 : step.node.span.start.offset;
  }

  /** Recheck the finished stores without consulting any intermediate choice.
   * Never use this answer to change a kind already sent to a reader. */
  verify(offers: readonly Offer[]) {
    const fresh = new Place(this.id, this.lifetime, this.binding, this.written, this.limit, []);
    if (waitsIn(this.value).size || !same(this.value, fresh.decide(offers, true).value))
      throw new Error("Unsettled " + (this.binding?.name ?? "result") + " at " + this.id);
  }

  /** A known store decides exactly one level. A dependency on the following
   * item cannot delay a list. A circle is broken from outside, one level at
   * a time, so that another place can take the newly available answer. */
  decide(offers: readonly Offer[], force = false): Choice {
    if (this.written) return { value: this.written, needs: [] };
    const sorted = [...offers].sort(
      (a, b) => this.order(a.step) - this.order(b.step) || a.order - b.order,
    );
    const needs: number[] = [];
    let by: Step | undefined;
    // DEPTH: compiler.core-value-depth. Descend only while there is another list.
    const level = (items: Value[], depth: number): Value => {
      if (depth === this.limit) return UNKNOWN;
      let chosen = this.#levels[depth];
      let known = chosen?.kind ?? NONE;
      let optional = false,
        half = false,
        outside = false,
        unknown = false;
      for (const [i, raw] of items.entries()) {
        const v = domain(raw);
        optional ||= has(v, "null");
        half ||= has(v, "number");
        outside ||= has(v, "outside");
        unknown ||= has(v, "unknown");
        if (chosen) continue;
        const pending = waits(v);
        needs.push(...pending);
        if (pending.length || has(v, "outside")) continue;
        const usable = concrete(v);
        if (!usable.length) continue;
        const source = sorted[i]!.step;
        by = source;
        if (needs.length && !force) break;
        known = brought(usable.map((x) => (x.kind === "list" ? { ...x, item: NONE } : x)));
        chosen = { kind: known, source };
        this.#levels[depth] = chosen;
      }
      if (chosen) by = chosen.source;
      if (!chosen) {
        if (force) this.#open.add(depth);
        if (needs.length && !this.#open.has(depth)) known = waiting(this.id, depth);
        else known = outside ? OUTSIDE : unknown ? UNKNOWN : NONE;
      }
      if (half && has(known, "integer")) known = join(known, NUMBER);
      if (has(known, "list")) {
        const child = level(
          items.map((v) => part(v.filter((x) => x.kind === "list" || x.kind === "waiting"))),
          depth + 1,
        );
        known = known.map((x) => (x.kind === "list" ? { ...x, item: child } : x));
      }
      if (!this.binding && (outside || unknown)) known = join(known, outside ? OUTSIDE : UNKNOWN);
      return optional ? join(known, NULL) : known;
    };
    const value = level(
      sorted.map((o) => o.value),
      0,
    );
    return { value, needs, ...(by ? { by } : {}) };
  }

  entry(type: Value, lifetime: Value): Value {
    const site = this.binding!.site;
    let v = this.written ?? lifetime;
    if (site.kind === "letStatement" && site.constant) v = lifetime;
    if (this.written && !(site.kind === "letStatement" && site.constant))
      v = v.map((x) => (x.kind === "list" && !x.item.length ? { ...x, item: UNKNOWN } : x));
    if (!this.written && this.#competing && v.length && has(type, "waiting")) v = join(v, type);
    return trace(v, { captured: this.id, unchanged: true });
  }

  held(value: Value, type: Value, prior?: Value): Value {
    let result = NONE;
    for (const x of copied(value)) {
      let current: Value = [x];
      if (this.written) {
        current = into(current, type);
        if (!current.length) current = concrete(type);
      } else if (
        this.#competing &&
        has(type, "waiting") &&
        x.kind !== "null" &&
        (!uncertain(current) || x.kind === "waiting")
      ) {
        current = waiting(this.id);
      } else if (
        x.kind === "waiting" &&
        concrete(type).length &&
        !has(type, "list") &&
        !uncertain(type)
      ) {
        // A successful store into a settled scalar can give only that kind,
        // even while its source is still waiting for this same place.
        current = type;
      } else if (type.length && !uncertain(current)) {
        current = widen(current, type);
      }
      if (!this.written && (x.kind === "null" || x.kind === "list"))
        current = refill(current, prior ?? NONE);
      if (this.binding && concrete(type).length > 1) current = trace(current, { domain: type });
      result = join(result, current);
    }
    return this.limit === undefined ? result : cut(result, this.limit);
  }
}

// A later store cannot type an earlier empty list. Keep the type that
// had reached this place before a clear, even through a run of nulls.
// DEPTH: compiler.core-value-depth. Follow only rows of the incoming list.
function refill(value: Value, prior: Value, outer = true): Value {
  let items = NONE;
  for (const old of prior) {
    if (old.kind === "list") items = join(items, old.item);
    if (old.kind === "null" && old.remembered) items = join(items, old.remembered);
  }
  return value.map((x) => {
    // Only the place itself needs to remember a clear. Inside a list
    // the other items already carry that information alongside null.
    if (x.kind === "null") {
      const { remembered: _old, ...empty } = x;
      return outer ? { ...empty, remembered: items } : empty;
    }
    if (x.kind !== "list" || !items.length) return x;
    const kept = x.empty || has(x.item, "null") ? items : NONE;
    return { ...x, item: join(kept, refill(x.item, items, false)) };
  });
}

// DEPTH: compiler.core-value-depth. Read only the corresponding numeric level.
function widen(value: Value, type: Value): Value {
  if (!type.length || uncertain(type)) return value;
  let result = NONE;
  for (const x of value) {
    if (x.kind === "integer" && has(type, "number"))
      result = join(result, [{ ...x, kind: "number" }]);
    else if (x.kind === "list" && has(type, "list"))
      result = join(result, [{ ...x, item: widen(x.item, part(type)) }]);
    else result = join(result, fits([x], type) ? [x] : concrete(type));
  }
  return result;
}
