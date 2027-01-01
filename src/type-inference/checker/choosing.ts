/**
 * The one place where a choice is made that lasts beyond a solve: which kind a call makes, which calls share a start, which places
 * are open and what is settled of a place. Others say what is to be chosen. This writes it down and carries it out, and nobody
 * else can. A new kind of choice does not compile until it is carried out here and the tests have words for it.
 */
import type { Call, Variable } from "./graph.js";
import { type Kind, ownerOf } from "./kinds.js";
import type { Offer } from "./offers.js";
import type { PlaceStore } from "./order.js";
import type { Place } from "./types.js";
import { isNull, ITEM, type Value, type Values } from "./values.js";

/** A call in one kind of the body where it stands; what cannot run makes other calls there than what may. */
export interface Site {
  readonly from: Kind;
  readonly step: Call;
  readonly isAside: boolean;
}
/** From which level of its lists on a place takes nothing in a solve, and what it takes above that. */
export interface Open {
  readonly place: Place;
  readonly level: number;
  readonly above: Value;
  /** The store that came there first before it was opened, and all that came. */
  readonly first: Offer;
  readonly all: readonly Offer[];
}
export type Choice =
  | {
      readonly kind: "a call makes a kind";
      readonly site: Site;
      readonly makes: Kind;
      /** Whether that is a kind of its own, for good: it would have come back to one that it left. */
      readonly isOwn: boolean;
    }
  | { readonly kind: "calls share a start"; readonly of: Kind; readonly starts: number }
  | (Open & { readonly kind: "a place is opened" })
  | {
      readonly kind: "a store settles a place";
      readonly place: Place;
      readonly level: number;
      readonly above: Value;
      readonly kinds: Value;
      readonly by: Offer;
      /** The other places that a store could have settled instead, and with which. */
      readonly before: readonly PlaceStore[];
    }
  | {
      readonly kind: "a place gets the items on which its stores agree";
      readonly place: Place;
      readonly type: Value;
    }
  | {
      readonly kind: "a place is given up";
      readonly place: Place;
      readonly level: number;
      readonly above: Value;
      /** Two stores that do not agree there. */
      readonly first: Offer;
      readonly second: Offer;
      readonly why:
        "no store comes" | "a limit made up the first store" | "the deciding store does not come";
    }
  | { readonly kind: "a call never comes back"; readonly of: Kind; readonly among: Set<Kind> }
  | {
      readonly kind: "a block finds this in a parameter";
      readonly of: Kind;
      readonly variable: Variable;
      readonly value: Value;
    };
type Of<K extends Choice["kind"]> = Extract<Choice, { kind: K }>;
type Settled = Of<"a store settles a place">;
export type GivenUp = Of<"a place is given up">;

interface Made {
  readonly kind: Kind;
  readonly isOwn: boolean;
  /** The kinds that this call made before. */
  readonly left: ReadonlySet<Kind>;
}

/** Hears each choice. */
export interface ChoosingListener {
  /** Choices of one step, before they are carried out. */
  chose(step: readonly Choice[]): void;
  /** The types that all stores together gave their places at the end. */
  fixed(types: ReadonlyMap<Place, Value>): void;
}

export class Choosing {
  readonly #values: Values;
  readonly #listener: ChoosingListener | null;
  readonly #done: Choice[] = [];
  readonly #made = {
    live: new Map<Kind, Map<Call, Made>>(),
    aside: new Map<Kind, Map<Call, Made>>(),
  };
  /** For each kind those that its calls make instead of it since. */
  readonly #went = new Map<Kind, Set<Kind>>();
  readonly #sharing = new Set<Kind>();
  /** What the blocks of a function that nothing calls find in its parameters, where no store comes without that. */
  readonly found = new Map<Kind, Map<Variable, Value>>();
  readonly #settled = new Map<Place, Value>();
  /**
   * The types that all stores of code that may run gave together, once they are fixed. What code that cannot run chooses since
   * comes beside them, never in their place (ADR 0033, "Code that cannot run", rule 3).
   */
  readonly #fixed = new Map<Place, Value>();
  readonly #open = new Map<Place, Open>();

  constructor(values: Values, listener: ChoosingListener | null) {
    this.#values = values;
    this.#listener = listener;
  }

  /**
   * Does one step: choices of one kind, that hang on nothing of each other. A store that settles a place, or one that is given
   * up, ends the evidence: then no place is open any more. Tells whether there was anything to do.
   */
  does(step: readonly Choice[]): boolean {
    this.#listener?.chose(step);
    if (
      step.some(({ kind }) => kind === "a store settles a place" || kind === "a place is given up")
    )
      this.#open.clear();
    for (const choice of step) this.#carriesOut(choice);
    return step.length > 0;
  }
  #carriesOut(choice: Choice): void {
    if (choice.kind !== "a call never comes back") this.#done.push(choice);
    switch (choice.kind) {
      case "a call makes a kind":
        this.#makes(choice);
        break;
      case "calls share a start":
        this.#sharing.add(choice.of);
        break;
      case "a place is opened":
        this.#open.set(choice.place, choice);
        break;
      case "a store settles a place": {
        const { place, level, above, kinds } = choice;
        this.#gets(place, level, above, kinds);
        break;
      }
      case "a place gets the items on which its stores agree":
        this.#settled.set(choice.place, choice.type);
        break;
      case "a place is given up":
        this.#gets(choice.place, choice.level, choice.above, this.#values.unknown);
        break;
      case "a call never comes back":
        choice.among.add(choice.of);
        break;
      case "a block finds this in a parameter": {
        const own = this.found.get(choice.of) ?? new Map<Variable, Value>();
        this.found.set(choice.of, own.set(choice.variable, choice.value));
        break;
      }
      default:
        choice satisfies never;
    }
  }

  // Which kind a call makes.
  #makes({ site, makes, isOwn }: Of<"a call makes a kind">): void {
    const { from, step, isAside } = site;
    const all = this.#made[isAside ? "aside" : "live"];
    const calls = all.get(from) ?? new Map<Call, Made>();
    all.set(from, calls);
    const was = calls.get(step);
    if (was === undefined) {
      calls.set(step, { kind: makes, isOwn, left: new Set() });
      return;
    }
    const left = new Set([...was.left, was.kind]);
    if (left.has(makes)) throw new Error("A call comes back to a kind that it left.");
    calls.set(step, { kind: makes, isOwn, left });
    const went = this.#went.get(was.kind) ?? new Set();
    this.#went.set(was.kind, went.add(makes));
  }
  madeAt({ from, step, isAside }: Site): Made | null {
    return this.#made[isAside ? "aside" : "live"].get(from)?.get(step) ?? null;
  }
  /** A kind and all that its calls came to make instead. */
  heirsOf(kind: Kind): ReadonlySet<Kind> {
    const heirs = new Set([kind]);
    for (const heir of heirs) for (const next of this.#went.get(heir) ?? []) heirs.add(next);
    return heirs;
  }
  sharesStart(kind: Kind): boolean {
    return this.#sharing.has(kind);
  }
  foundIn(variable: Variable, kind: Kind): Value | null {
    return this.found.get(ownerOf(variable, kind, kind))?.get(variable) ?? null;
  }

  // What is settled of a place.
  /** Nothing at a level that is not decided, and not known at one that was given up. */
  settledOf(place: Place): Value {
    return this.#settled.get(place) ?? this.#values.none;
  }
  openOf(place: Place): Open | null {
    return this.#open.get(place) ?? null;
  }
  get open(): ReadonlyMap<Place, Open> {
    return this.#open;
  }
  /** A level gets its kinds, for good, and those above it theirs. It goes one way only: open, a kind, not known. */
  #gets(place: Place, level: number, above: Value, kinds: Value): void {
    const settled = this.#withAt(above, level, kinds);
    const was = this.#at(this.settledOf(place), level);
    if (kinds !== this.#values.unknown && was.arms.some((arm) => !isNull(arm)))
      throw new Error("A place is settled twice at one level.");
    if (this.#at(settled, level).arms.length === 0)
      throw new Error("A place is settled at a level that it does not have.");
    this.#settled.set(
      place,
      this.#values.join(this.#fixed.get(place) ?? this.#values.none, settled),
    );
  }
  // DEPTH: a value is at most DEEPEST lists deep.
  #withAt(settled: Value, level: number, kinds: Value): Value {
    if (level === 0) return kinds;
    return this.#values.withParts(settled, (part, step) =>
      step === ITEM ? this.#withAt(part, level - 1, kinds) : part,
    );
  }
  #at(value: Value, level: number): Value {
    let own = value;
    for (let at = 0; at < level; at += 1) own = this.#values.part(own, ITEM);
    return own;
  }
  /** At the end of the solves the types that all stores together give their places are fixed. */
  fixes(types: ReadonlyMap<Place, Value>): void {
    this.#listener?.fixed(types);
    for (const [place, type] of types) {
      this.#settled.set(place, type);
      this.#fixed.set(place, type);
    }
  }

  // What was chosen.
  get done(): readonly Choice[] {
    return this.#done;
  }
  /** The stores that settled a level which was not given up since. */
  get deciding(): readonly Settled[] {
    const all = new Set<Settled>();
    for (const choice of this.#done)
      if (choice.kind === "a store settles a place") all.add(choice);
      else if (choice.kind === "a place is given up")
        for (const own of all)
          if (own.place === choice.place && own.level >= choice.level) all.delete(own);
    return [...all];
  }
  get givenUp(): readonly GivenUp[] {
    return this.#done.filter((choice): choice is GivenUp => choice.kind === "a place is given up");
  }
}
