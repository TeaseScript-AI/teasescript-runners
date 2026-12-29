import type { Binding, Step } from "./graph.js";
import type { Reach } from "./reach.js";
import {
  NONE,
  NULL,
  cut,
  depthOf,
  decide,
  has,
  join,
  knownKind,
  knownKindWithoutWait,
  landed,
  limited,
  pendingStore,
  same,
  waiting,
  waits,
  waitsIn,
  written,
  type Value,
} from "./values.js";

interface Offer {
  readonly step: Step;
  readonly get: () => Value;
  readonly origin?: { readonly order: number };
}

export class Place {
  readonly explicit: boolean;
  readonly offers: Offer[] = [];
  readonly readers = new Set<() => void>();
  readonly stores = new Set<() => void>();
  type: Value = NONE;
  #ever: Value = NONE;
  #elsewhere: Value = NONE;
  first: Step | undefined;
  #forced = false;
  #entering: number | undefined;
  readonly feedback = new Map<Step, () => number>();
  #wrapped: number | undefined;
  #grew = false;
  constructor(
    private readonly graph: Reach,
    readonly id: number,
    readonly binding: Binding,
  ) {
    this.explicit = !!binding.written;
    if (binding.written) this.type = this.#ever = written(binding.written);
  }
  atEntry(): Value {
    return this.#ever.length ? this.#ever : waiting(this.id);
  }

  afterWait(prior: () => Value): Value {
    if (this.explicit) return this.atEntry();
    return join(prior(), this.#ever.length ? this.#elsewhere : waiting(this.id));
  }

  get single(): boolean {
    return this.binding.stores.length === 1;
  }
  add(step: Step, get: () => Value, origin?: Offer["origin"]): void {
    this.offers.push({ step, get, ...(origin && { origin }) });
  }

  initialized(): boolean {
    const first = this.offers[0];
    return (
      !!first && first.step.node === this.binding.declaration && !!knownKind(first.get()).length
    );
  }

  // The initializer ranks ahead of all other offers, including a store in an earlier function.
  candidate(): { step: Step; blocked: boolean; pending: number[] } | undefined {
    let blocked = false;
    const pending: number[] = [];
    for (const { step, get, origin } of this.offers) {
      if (origin && origin.order < 0) continue;
      const value = get();
      if (knownKind(value).length) return { step, blocked, pending };
      for (const id of waits(value)) pending.push(id);
      if (pending.length || !value.length) blocked = true;
    }
    return undefined;
  }

  settle(force: boolean): boolean {
    const before = this.type,
      old = this.#ever,
      outside = this.#elsewhere;
    this.offers.sort(
      (a, b) =>
        Number(b.step.node === this.binding.declaration) -
          Number(a.step.node === this.binding.declaration) ||
        a.step.node.span.start.offset - b.step.node.span.start.offset ||
        (a.origin?.order ?? 0) - (b.origin?.order ?? 0),
    );
    const values = this.offers.map((offer) =>
      offer.origin && offer.origin.order < 0 ? NONE : offer.get(),
    );
    if (!this.explicit) {
      const first = this.candidate();
      if (first && !this.first && (!first.blocked || force)) {
        this.first = first.step;
        this.#forced = first.blocked;
      }
      if (this.first) {
        const winners = values.filter((_, i) => this.offers[i]!.step === this.first);
        const basis = decide(winners);
        // A live earlier store can become known when a call is relinked.
        // Only a closed cycle has already chosen the store that decides it.
        const type = this.#forced ? decide([basis, ...values]) : decide(values);
        if (
          this.#entering === undefined &&
          has(basis, "list") &&
          winners.every((v) => !waitsIn(v).size || waitsIn(v).has(this.id)) &&
          (this.#forced || this.graph.cycles(this.binding))
        )
          this.#entering = depthOf(basis) + 1;
        // A function fed its own result can add another list on each turn. The
        // levels present on entry remain lists, nothing below them is proved.
        if (
          has(basis, "list") &&
          values.some(
            (v, i) =>
              depthOf(v) > (this.feedback.get(this.offers[i]!.step)?.() ?? Infinity) &&
              depthOf(v) > depthOf(basis) &&
              !waitsIn(v).size,
          )
        )
          this.#wrapped = depthOf(basis);
        if (this.#entering !== undefined && depthOf(type) > this.#entering) this.#grew = true;
        // A newly selected call starts without a result. Until it answers
        // a later offer cannot displace an already decided item.
        if (!before.length || !values.some((v) => waits(v).includes(-1)))
          this.type = this.#bounded(type, true);
      }
      // A wait that came back to the same place through a list index
      // cannot add a kind if every other input is null.
      if (
        !this.type.length &&
        values.some((v) => has(v, "null")) &&
        values.some((v) => has(v, "waiting")) &&
        values.every(
          (v) =>
            v.length && !knownKindWithoutWait(v).length && waits(v).every((id) => id === this.id),
        )
      )
        this.type = NULL;
      this.#elsewhere = NONE;
      this.#ever = NONE;
      for (const [i, raw] of values.entries()) {
        const saved = this.store(raw);
        this.#ever = join(this.#ever, saved);
        if (this.offers[i]!.step.body !== this.binding.body)
          this.#elsewhere = join(this.#elsewhere, saved);
      }
    } else if (
      this.binding.declaration.kind === "letStatement" &&
      this.binding.declaration.constant
    )
      this.#ever = landed(values[0] ?? NONE, this.type, true);
    if (!same(before, this.type)) for (const refresh of this.stores) refresh();
    if (!same(old, this.#ever) || !same(outside, this.#elsewhere))
      for (const refresh of this.readers) refresh();
    return !same(before, this.type);
  }

  #bounded(value: Value, deciding = false): Value {
    if (this.#wrapped !== undefined) return cut(value, this.#wrapped);
    if (deciding && this.#grew && this.#entering !== undefined)
      return cut(value, this.#entering, true);
    return this.#entering !== undefined && depthOf(value) > this.#entering
      ? limited(value, this.#entering)
      : value;
  }

  // When the only actual input of a ring of copies is null, another trip
  // through the ring cannot introduce a non-null value.
  closeNull(): boolean {
    if (
      this.explicit ||
      this.type.length ||
      !has(this.#ever, "null") ||
      !has(this.#ever, "waiting") ||
      knownKindWithoutWait(this.#ever).length
    )
      return false;
    this.type = NULL;
    for (const refresh of this.stores) refresh();
    return true;
  }

  // Compare with the offers from the selected calls after the last round. This cannot
  // be a repair: changing a decision now would leave every dependent read stale.
  verify(): void {
    if (this.explicit || !this.first) return;
    const offers = this.offers.filter((o) => !o.origin || o.origin.order >= 0);
    const values = offers.map((o) => o.get());
    // In a circle the first known store settled this place before the others
    // could decide. Its result may since have reached an earlier store.
    if (this.#forced) {
      const winners = offers.filter((o) => o.step === this.first);
      values.unshift(decide(winners.map((o) => o.get())));
    }
    const final = this.#bounded(decide(values), true);
    if (!same(final, this.type))
      throw new Error(
        "A settled type changed for " +
          this.binding.name +
          " on line " +
          (this.binding.declaration.span.start.line + 1),
      );
  }

  store(value: Value): Value {
    if (this.type.length) {
      const target = this.explicit || !has(value, "null") ? this.type : join(this.type, NULL);
      return this.#bounded(landed(value, target, this.explicit, this.id));
    }
    return this.single ? value : pendingStore(value, this.id);
  }
}
