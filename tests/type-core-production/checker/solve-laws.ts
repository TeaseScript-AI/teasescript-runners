/**
 * Listens to the work and holds it to two laws. The comparison "which of two goes first" (`order.ts`) is an order for every two things
 * that a solve finds: two that are not the same are never alike, turned round they give the other answer, and three in a row stay in
 * a row. Whether it is the right one that does not see. And the type that a place gets at the end is one with which the last solve ran
 * (ADR 0033): else a value was dropped on the way that the plan lets in.
 */
import type { Taken, When } from "../../../src/type-inference/checker/choices.js";
import type { Choosing } from "../../../src/type-inference/checker/choosing.js";
import type { Kind } from "../../../src/type-inference/checker/kinds.js";
import type { Offers } from "../../../src/type-inference/checker/offers.js";
import { Order } from "../../../src/type-inference/checker/order.js";
import type { Found } from "../../../src/type-inference/checker/pass.js";
import type { Tools } from "../../../src/type-inference/checker/tools.js";
import type { Listener } from "../../../src/type-inference/checker/tracing.js";
import type { Place } from "../../../src/type-inference/checker/types.js";
import type { Arm, Value, Values } from "../../../src/type-inference/checker/values.js";

/** So many things of one sort are held against each other in one solve. */
const MOST = 24;

export class SolveLaws implements Listener {
  /** What did not hold. */
  readonly broken = new Set<string>();
  #tools: Tools | null = null;
  #choosing: Choosing | null = null;
  #kinds = new Set<Kind>();
  #ways = new Set<When>();

  begins(tools: Tools): void {
    this.#tools = tools;
  }
  passed({ record }: Found): void {
    for (const [kind, { results }] of record) {
      this.#kinds.add(kind);
      for (const all of results.values()) for (const { apart } of all) this.#ways.add(apart);
    }
  }
  forgot(kept: readonly Taken[], dropped: readonly Taken[]): void {
    const { choices } = this.#tools!;
    for (const taken of [...kept, ...dropped]) this.#ways.add(choices.when([taken]));
  }
  offered(offers: Offers, choosing: Choosing, order: Order): void {
    const tools = this.#tools!;
    this.#choosing = choosing;
    this.#holds("kinds of call", [...this.#kinds], order.kinds);
    // (where nothing is known of what makes them, only what they are tells them apart)
    this.#holds(
      "kinds of call that nothing makes",
      [...this.#kinds],
      new Order(tools, [], new Map()).kinds,
    );
    for (const all of offers.values()) this.#holds("stores", all, order.stores);
    const stores = [...offers].map(([place, [by]]) => ({
      place,
      by: by!,
      isFirst: false,
      wasPlayed: false,
    }));
    this.#holds("places", stores, order.places);
    this.#holds("ways", [...this.#ways], (a, b) => tools.choices.compareWays(a, b));
    this.#kinds = new Set();
    this.#ways = new Set();
  }
  #holds<T>(what: string, found: readonly T[], compare: (a: T, b: T) => number): void {
    const inOrder = found.slice(0, MOST).sort(compare);
    for (const [i, one] of inOrder.entries())
      for (const later of inOrder.slice(i + 1))
        if (!(compare(one, later) < 0 && compare(later, one) > 0))
          this.broken.add(`which of two ${what} goes first is not told`);
  }
  passes(): void {}
  chose(): void {}
  fixed(types: ReadonlyMap<Place, Value>): void {
    for (const [place, type] of types)
      if (!isLetIn(this.#tools!.values, type, this.#choosing!.settledOf(place)))
        this.broken.add("a place takes more at the end than the last solve let in");
  }
}
/** Whether a place lets a type in, where this is settled: anything at a level where no kind is, and a `null` at each. */
function isLetIn(values: Values, type: Value, settled: Value): boolean {
  const rows = settled.arms;
  const familyOf = ({ kind }: Arm): string => (kind === "fraction" ? "whole" : kind);
  return (
    values.known(settled).arms.length === 0 ||
    values
      .withoutNull(type)
      .arms.every((arm) =>
        rows.some(
          (row) =>
            familyOf(row) === familyOf(arm) &&
            [...arm.parts].every(([step, { value }]) =>
              isLetIn(values, value, row.parts.get(step)?.value ?? values.none),
            ),
        ),
      )
  );
}
