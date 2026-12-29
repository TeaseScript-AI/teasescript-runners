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
  listOf,
  waiting,
  waits,
  passing,
  depthOf,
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

// Decide one level at a time. A wait at the item cannot put the enclosing list in doubt.
// DEPTH: compiler.core-value-depth. Descend one list at a time.
function choose(offers: readonly Offer[], point: number, force: boolean, level: number): Choice {
  let answer = NONE;
  let by: Step | undefined;
  let optional = false,
    half = false,
    outside = false,
    unknown = false;
  const needs: number[] = [];
  for (const offer of offers) {
    const v = domain(offer.value);
    optional ||= has(v, "null");
    half ||= has(v, "number");
    outside ||= has(v, "outside");
    unknown ||= has(v, "unknown");
    if (by) continue;
    const pending = waits(v);
    needs.push(...pending);
    const usable = concrete(v);
    if (!usable.length || pending.length) continue;
    by = offer.step;
    answer = brought(usable);
  }
  if (!by) {
    if (needs.length && !force)
      return { value: join(optional ? NULL : NONE, waiting(point, level)), needs };
    answer = outside ? OUTSIDE : unknown ? UNKNOWN : NONE;
  }
  if (half && has(answer, "integer")) answer = join(answer, NUMBER);
  if (has(answer, "list") && answer.filter((x) => x.kind === "list").length === 1) {
    const children = offers.map((o) => ({
      ...o,
      value: part(o.value.filter((x) => x.kind === "list")),
    }));
    const item = choose(children, point, force, level + 1);
    needs.push(...item.needs);
    answer = join(
      answer.filter((x) => x.kind !== "list"),
      listOf(item.value, true),
    );
    if (item.by) by = item.by;
  }
  if (optional) answer = join(answer, NULL);
  return { value: answer, needs, ...(by ? { by } : {}) };
}

export class Place {
  value: Value;
  by: Step | undefined;
  entryDepth: number | undefined;
  constructor(
    readonly id: number,
    readonly binding: Binding | undefined,
    readonly written: Value | undefined,
  ) {
    this.value = written ?? waiting(id);
  }

  decide(offers: readonly Offer[], force = false): Choice {
    if (this.written) return { value: this.written, needs: [] };
    offers = [...offers].sort((a, b) => this.#order(a) - this.#order(b) || a.order - b.order);
    const chosen = choose(
      offers.map((o) => ({ ...o, value: passing(o.value, this.id) })),
      this.id,
      force,
      0,
    );
    const first = offers[0]?.value;
    if (first && has(first, "list") && this.binding?.site === offers[0]?.step.node)
      this.entryDepth = depthOf(first) + 1;
    if (!this.binding && offers.some((x) => has(x.value, "outside") || has(x.value, "unknown")))
      return {
        ...chosen,
        value: join(chosen.value, offers.some((x) => has(x.value, "outside")) ? OUTSIDE : UNKNOWN),
      };
    return chosen;
  }

  #order(offer: Offer) {
    return offer.step.node === this.binding?.site ? -1 : offer.step.node.span.start.offset;
  }

  /** A body's entry does not inherit the caller's test. An empty list that
   * no earlier store can have filled is still empty here (rule 1.3). */
  entry(type: Value, prior?: Value): Value {
    const site = this.binding!.site;
    if (site.kind === "letStatement" && site.constant && prior) return prior;
    if (!this.written && prior)
      return prior.reduce<Value>(
        (all, x) =>
          join(
            all,
            x.kind === "list" && !x.item.length
              ? [x]
              : passing(trace(type, { captured: this.id }), this.id, this.entryDepth),
          ),
        NONE,
      );
    return passing(trace(type, { captured: this.id }), this.id, this.entryDepth);
  }

  /** Preserve a narrowed member. An inferred type widens numeric reads even
   * before the store of the half, but does not restore a later item's kind. */
  held(
    value: Value,
    type: Value,
    prior?: Value,
    competing = this.binding?.stores.length !== 1,
  ): Value {
    if (prior && !prior.length) return NONE;
    let result = NONE;
    for (const x of value) {
      let current: Value = [x];
      if (competing && has(type, "waiting") && x.kind !== "list" && x.kind !== "null") {
        current = waiting(this.id);
      } else if (this.written) {
        current = into(current, type);
        if (!current.length) current = type;
      } else if (!uncertain(type) && type.length && !uncertain(current)) {
        if (!fits(current, type)) current = type;
        else current = widen(current, type);
      }
      if (prior && !this.written && x.kind === "list" && x.empty && !x.item.length)
        current = [{ ...x, item: part(prior.filter((y) => y.kind === "list")) }];
      if (x.kind === "waiting" && !uncertain(type)) current = type;
      if (this.binding && concrete(type).length > 1) current = trace(current, { domain: type });
      result = join(result, current);
    }
    return this.binding?.stores.length === 1 ? result : passing(result, this.id, this.entryDepth);
  }
}

// DEPTH: compiler.core-value-depth. Read only the corresponding numeric level.
function widen(value: Value, type: Value): Value {
  return value.map((x) => {
    if (x.kind === "integer" && has(type, "number")) return { ...x, kind: "number" };
    if (x.kind === "list") return { ...x, item: widen(x.item, part(type)) };
    return x;
  });
}
