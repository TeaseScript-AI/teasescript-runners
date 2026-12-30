/**
 * Which type a place takes that has no written one (ADR 0021 rules 1.1 to 1.6). The first store in the source that shows
 * a kind decides it once, for the place and again for the items of each list in it; later ones only widen it. One that
 * comes first and shows nothing yet holds the place up: a read gives only a `null`, until nothing else moves any more.
 */
import type { Fact, Facts } from "./facts.js";
import { fits } from "./fitting.js";
import type { Levels, PlaceNode, Waiting } from "./givers.js";
import type { Step } from "./graph.js";
import { type Askers, compareCalls, type Kind } from "./kinds.js";
import { isNull, isOpen, type Value, type Values } from "./values.js";

/** One store of the source, with what it offers in each kind of call. */
interface Store {
  /** Its place in the order: the start value of a declaration and an argument come first, the end of a function last. */
  readonly at: number;
  /** Whether the place's own body makes it: then no other call can come before what it offers. */
  readonly isOwn: boolean;
  /** Whether what it offers is written out, so that it cannot come to show more. */
  readonly isWritten: boolean;
  readonly offers: Map<Kind, Value>;
}
export interface Place {
  readonly node: PlaceNode;
  /** The stores in their order, and by their step: null for an argument, and for the end of a function. */
  readonly stores: readonly Store[];
  readonly byStep: ReadonlyMap<Step | null, Store>;
  type: Value;
  readonly askers: Askers;
}
/** By what a place may be settled: by a store that surely comes first, by any that shows a kind, or also by none. */
type By = "a sure one" | "a known one" | "any";
interface Row extends Pick<Store, "at" | "isOwn" | "isWritten"> {
  readonly value: Value;
  /** Whether a way came to it. */
  readonly isMade: boolean;
}

export class Places {
  readonly #values: Values;
  readonly #levels: Levels;
  readonly #waiting: () => Waiting;
  readonly #wake: (askers: Askers) => void;
  readonly #all = new Map<Kind, Map<PlaceNode, Place>>();
  /** Those of which something is not decided at some level. */
  readonly #open = new Set<Place>();
  /** Set once the code that may run is worked out: what cannot run gives a place of that code nothing. */
  isClosed = false;

  constructor(
    facts: Facts,
    levels: Levels,
    waiting: () => Waiting,
    wake: (askers: Askers) => void,
  ) {
    this.#values = facts.values;
    this.#levels = levels;
    this.#waiting = waiting;
    this.#wake = wake;
  }

  of(node: PlaceNode, owner: Kind): Place {
    let own = this.#all.get(owner);
    if (own === undefined) this.#all.set(owner, (own = new Map()));
    let place = own.get(node);
    if (place === undefined) {
      const byStep = storesOf(node, owner);
      const stores = [...byStep.values()].sort((a, b) => a.at - b.at);
      place = { node, stores, byStep, type: this.#values.none, askers: new Map() };
      own.set(node, place);
    }
    return place;
  }
  /** What a store offers in one kind of call. What it offered before stays: a later round of a loop only adds to it. */
  offer(place: Place, step: Step | null, kind: Kind, { may }: Fact): void {
    const { offers } = place.byStep.get(step)!;
    const isTaken = (one: Store): boolean => [...one.offers.keys()].some(({ isAside }) => !isAside);
    if (this.isClosed && kind.isAside && place.stores.some(isTaken)) return;
    const was = offers.get(kind);
    const value = this.#values.join(was ?? this.#values.none, may);
    if (was === value) return;
    offers.set(kind, value);
    const isDecided = this.#isWhole(place.type) && this.#levelsOf(place.node) === Infinity;
    if (isDecided) this.#turn(place, this.#wide(place.type, value, place));
    else this.#settle(place, "a sure one");
  }

  /** The type of a place, or null where nothing was ever offered to it. */
  typeOf(node: PlaceNode, owner: Kind): Value | null {
    return this.#all.get(owner)?.get(node)?.type ?? null;
  }
  /** A type with what a value widens in it (V30 §12): a `null` makes it optional, a fraction a number. */
  // DEPTH: a value is at most DEEPEST lists deep.
  widened(type: Value, value: Value): Value {
    const values = this.#values;
    let wide = values.join(type, values.onlyNull(value));
    if (values.has(value, "fraction") && values.has(type, "whole"))
      wide = values.join(wide, values.fraction);
    const lists = values.lists(value);
    if (lists === values.none || values.isOneOrAnother(wide)) return wide;
    return values.withParts(wide, (part, step) => this.widened(part, values.part(lists, step)));
  }

  /**
   * Settles the places that wait for no other one, and tells whether there were any. Only what `made` kinds offer
   * counts: one that no call makes any more had arguments of which less was known.
   */
  settle(made: ReadonlySet<Kind>): boolean {
    for (const by of ["a known one", "any"] as const) {
      const ready = new Map<Place, number>();
      for (const place of this.#open) {
        const { type, at } = this.#found(place, by, made);
        if (type !== place.type) ready.set(place, at);
      }
      if (ready.size === 0) continue;
      const waiting = this.#waiting();
      const numberOf = ({ node }: Place): number => waiting.numberOf(node);
      const first = waiting.first(new Set([...ready.keys()].map(numberOf)));
      // (of those that take their types from each other, the one whose known store stands first in the source)
      const chosen = new Map<number, Place>();
      for (const [place, at] of ready) {
        const other = chosen.get(numberOf(place));
        if (first.has(numberOf(place)) && (other === undefined || at < ready.get(other)!))
          chosen.set(numberOf(place), place);
      }
      for (const place of ready.keys())
        if (chosen.get(numberOf(place))?.node === place.node) this.#settle(place, by, made);
      return true;
    }
    return false;
  }
  /** Settles the variables in a circle into which nothing ever comes: nobody knows what they hold (190464 on #7927). */
  settleEmpty(): boolean {
    const { none, unknown } = this.#values;
    const isEmpty = ({ node, type, stores }: Place): boolean =>
      type === none &&
      node.kind === "variable" &&
      this.#waiting().isInCircle(node) &&
      stores.some(({ offers }) => offers.size > 0) &&
      stores.every(({ offers }) => [...offers.values()].every((value) => value === none));
    const empty = [...this.#open].filter(isEmpty);
    for (const place of empty) this.#turn(place, unknown);
    return empty.length > 0;
  }

  #settle(place: Place, by: By, made: ReadonlySet<Kind> | null = null): void {
    this.#open.add(place);
    this.#turn(place, this.#found(place, by, made).type);
  }
  #turn(place: Place, type: Value): void {
    if (this.#isWhole(type)) this.#open.delete(place);
    if (type === place.type) return;
    place.type = type;
    this.#wake(place.askers);
  }
  /** The type that a place comes to have, and where the store stands that newly decides something of it. */
  #found(
    place: Place,
    by: By,
    made: ReadonlySet<Kind> | null,
  ): { readonly type: Value; readonly at: number } {
    const values = this.#values;
    const rows = rowsOf(place, values.none, made);
    let decidedAt = Infinity;
    // DEPTH: a value is at most DEEPEST lists deep.
    const decided = (level: readonly Row[], was: Value, isInside: boolean): Value => {
      let kinds = values.known(was);
      if (kinds === values.none) {
        if (values.openIn(was) !== null) return was;
        const row = first(level, isInside);
        if (row === "waits") return was;
        if (row === "unknown") return by === "a known one" ? was : values.unknown;
        if (row === null) return was;
        decidedAt = Math.min(decidedAt, row.at);
        kinds = values.known(row.value);
      }
      if (values.isOneOrAnother(kinds)) return values.join(was, kinds);
      const inside = values.withParts(kinds, (_, step) =>
        decided(
          level.map((row) => ({ ...row, value: values.part(row.value, step) })),
          values.part(was, step),
          true,
        ),
      );
      return values.join(values.onlyNull(was), inside);
    };
    const isKnown = (value: Value): boolean =>
      values.known(value) !== values.none && values.openIn(value) === null;
    /** The first store that shows a kind, or what stands in its way. */
    const first = (level: readonly Row[], isInside: boolean): Row | "waits" | "unknown" | null => {
      let isUnknown = false;
      for (const row of level) {
        const isSure = row.isMade && row.isOwn;
        if (by === "a sure one" && !isSure) return "waits";
        if (isKnown(row.value)) return row;
        isUnknown ||= values.openIn(row.value) !== null;
        // (a list that may still be empty at the copy, or hold what another store put into it, leaves it open)
        if (isInside && isUnknown && values.known(row.value) !== values.none) return "unknown";
        // (a parameter keeps an argument of which nothing is known: no store in the body gives that a kind)
        if (isUnknown && row.at === ARGUMENT) return "unknown";
        if (by === "a sure one" && !row.isWritten && !isUnknown) return "waits";
      }
      return isUnknown ? "unknown" : null;
    };
    let type = decided(rows, place.type, false);
    for (const { value } of rows) type = this.#wide(type, value, place);
    const { node } = place;
    const levels = this.#levelsOf(node);
    if (levels !== Infinity) {
      const least = node.kind === "variable" ? this.#levels.leastOfVariable(node) : levels;
      const offered = rows.map(({ value }) => value);
      type = this.#agreed(type, offered, levels, least);
    }
    return { type, at: decidedAt };
  }
  /**
   * A list that goes a level deeper on each turn is known so many levels deep: on the next turn another list stands
   * there. Past the least that is known of it, also only as far as its stores agree (ADR 0021 rule 1.1).
   */
  // DEPTH: a value is at most DEEPEST lists deep.
  #agreed(type: Value, offered: readonly Value[], levels: number, least: number): Value {
    const values = this.#values;
    return values.withParts(type, (part, step) => {
      const own = offered.map((value) => values.part(value, step));
      const isOther = least <= 1 && own.some((value) => fits(value, part) === "never");
      if (levels === 1 || isOther) return values.unknown;
      return this.#agreed(part, own, levels - 1, least - 1);
    });
  }
  #levelsOf(node: PlaceNode): number {
    if (node.kind === "list") return Infinity;
    return node.kind === "variable" ? this.#levels.ofVariable(node) : this.#levels.ofResult(node);
  }
  /** The items of a literal also take a union that one of them brings (191649 on #7927). */
  #wide(type: Value, value: Value, { node }: Place): Value {
    const wide = this.widened(type, value);
    return node.kind === "list" && this.#bringsUnion(value, type)
      ? this.#values.join(wide, this.#values.known(value))
      : wide;
  }
  #bringsUnion(value: Value, type: Value): boolean {
    const values = this.#values;
    const kinds = values.known(value);
    const isUnion = kinds.arms.length > 1 && values.openIn(value) === null;
    const known = values.known(type);
    // (a number beside a whole one makes the union one of numbers)
    return isUnion && known !== values.none && values.covers(this.widened(kinds, known), known);
  }
  /** Whether a type says a kind at every level, or that nobody knows it: then nothing in it is left to decide. */
  // DEPTH: a value is at most DEEPEST lists deep.
  #isWhole(type: Value): boolean {
    return (
      !type.arms.every(isNull) &&
      type.arms.every(
        (arm) => isOpen(arm) || [...arm.parts.values()].every(({ value }) => this.#isWhole(value)),
      )
    );
  }
}

/** Where an argument stands in the order of the stores, and the start value of a declaration. */
const ARGUMENT = -1;
const START = 0;
/** Every store that the text has for a place. */
function storesOf(node: PlaceNode, owner: Kind): ReadonlyMap<Step | null, Store> {
  const stores = new Map<Step | null, Store>();
  const add = (step: Step | null, at: number, isOwn: boolean, isWritten: boolean): void => {
    stores.set(step, { at, isOwn, isWritten, offers: new Map() });
  };
  if (node.kind === "variable") {
    if (node.parameter !== null) add(null, ARGUMENT, true, true);
    for (const step of node.stores) {
      const isStart = step.kind === "store" && step.isDeclaration;
      const isWritten = step.kind === "store" && isWrittenOut(step.value);
      add(step, isStart ? START : step.at + 1, step.body === owner.body, isWritten);
    }
  } else if (node.kind === "list")
    for (const [i, cell] of node.cells.entries()) add(cell, i, true, isWrittenOut(cell));
  else {
    for (const step of node.steps)
      if (step.kind === "return")
        add(step, step.at, true, step.value === null || isWrittenOut(step.value));
    add(null, Infinity, true, true);
  }
  return stores;
}
// DEPTH: compiler.checker-statement-nesting.
const isWrittenOut = (step: Step): boolean =>
  step.kind === "literal" || (step.kind === "list" && step.cells.every(isWrittenOut));

/** What each store offers, in their order; one that takes its values through a parameter, in that of the calls (rule 1.6). */
function rowsOf({ stores }: Place, none: Value, made: ReadonlySet<Kind> | null): readonly Row[] {
  return stores.flatMap(({ offers, ...store }): Row[] => {
    const own = [...offers].filter(([kind]) => made === null || made.has(kind));
    if (own.length === 0) return [{ ...store, value: none, isMade: false }];
    if (own.length > 1) own.sort(([a], [b]) => compareCalls(a, b));
    return own.map(([, value]) => ({ ...store, value, isMade: true }));
  });
}
