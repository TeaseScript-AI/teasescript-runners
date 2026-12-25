import { find, type Held, type Tree, type Trees } from "./maps.js";
import { type PairMemory, Pairs } from "./pairs.js";

/*
 * What the stores that grow ever put in (`Values.put`), what stood at each place that a read noted (`Places`), and a memory
 * for what is worked out from that. All records are one map that is never changed, only replaced, so nothing has to say that
 * one grew: beside what it remembers, a memory keeps the records that were read for it, as they stood, and who finds it
 * compares them with the same ones as they stand now.
 */

/** Stores by their numbers: a map of which only the keys count. */
export type Stores = Tree<Held>;

/** What the walk does for who reads the records. */
export interface Askers {
  /** The node being visited reads the records of these stores, and is asked again when one grows; false where too often. */
  reads(stores: Stores): boolean;
  /** A record grew that was read with the others of these stores. */
  grew(stores: Stores): void;
  /** The node being visited met what counts only once nothing changes any more (`Values.countAll`). */
  heldBack(): void;
}

/** The values as the records join them. */
interface Joins<V extends Held> {
  readonly nothing: V;
  readonly unknown: V;
  readonly trees: Trees<V>;
  join(a: V, b: V): V;
}

/** What was asked while something was worked out. */
interface Asked {
  /** The records as they stood when that began. */
  readonly records: Tree<Held> | null;
  stores: Stores | null;
  /** Whether what does not count yet was met. */
  heldBack: boolean;
  /** Whether the node had asked too often, so that it got no record: what is made for it is for no other. */
  refused: boolean;
}

interface Remembered<T> {
  made: T;
  stores: Stores | null;
  /** Their records, as they were read. */
  read: Tree<Held> | null;
  heldBack: boolean;
}

export class Records<V extends Held> {
  /**
   * By the first of the stores that a part was there by, and by all of them: what stood in a part that two stores fill is
   * not what either puts in elsewhere.
   */
  #records: Tree<Held> | null = null;
  /** The stores of a part, by the number of their map. */
  readonly #together = new Map<number, Stores>();
  /** The stores whose records were read together, by each of them. */
  readonly #readWith = new Map<number, Set<Stores>>();
  readonly #indexed = new Set<Stores>();
  /** What is being worked out, the innermost last. */
  readonly #open: Asked[] = [];

  public constructor(
    private readonly charge: () => void,
    private readonly askers: Askers,
    private readonly sets: Trees<Held>,
    private readonly values: Joins<V>,
    ended?: Records<V>,
  ) {
    if (ended === undefined) return;
    this.#records = ended.#records;
    this.#together = ended.#together;
  }

  /** Adds what stood in a part that is there `by` these stores. */
  public add(by: Stores, value: V): void {
    const { trees, nothing } = this.values;
    const [first] = this.sets.entries(by);
    const [store] = first!;
    const record = this.#of(store);
    const known = find(record, by.id) ?? nothing;
    const sum = this.values.join(known, value);
    if (sum === known) return;
    this.#together.set(by.id, by);
    this.#records = this.sets.set(this.#records, store, trees.set(record, by.id, sum));
    for (const stores of this.#readWith.get(store) ?? []) this.askers.grew(stores);
  }

  #of(store: number): Tree<V> | null {
    // EVIDENCE: invariant: `add`, the one place that changes the map, puts only such a tree in it.
    return find(this.#records, store) as Tree<V> | null;
  }

  /** All that stood in a part that is there by some of these stores; what is not known, for a node that asked too often. */
  public give(by: Stores): V {
    if (!this.#reads(by, false)) {
      const asked = this.#open.at(-1);
      if (asked !== undefined) asked.refused = true;
      return this.values.unknown;
    }
    return this.standing(by);
  }

  /** The same for whoever is not asked again when one grows. */
  public standing(by: Stores): V {
    let given = this.values.nothing;
    for (const [store] of this.sets.entries(by))
      for (const [id, value] of this.values.trees.entries(this.#of(store)))
        if (this.sets.merge(this.#together.get(id)!, by, this.sets.less) === null)
          given = this.values.join(given, value);
    return given;
  }

  /** The node being visited met what does not count yet. */
  public heldBack(): void {
    this.#reads(null, true);
  }

  /** Has the node being visited asked again for what it reads here, as for what is being worked out. */
  #reads(stores: Stores | null, heldBack: boolean): boolean {
    if (stores !== null) {
      if (!this.askers.reads(stores)) return false;
      if (!this.#indexed.has(stores)) {
        this.#indexed.add(stores);
        for (const [store] of this.sets.entries(stores)) {
          const all = this.#readWith.get(store);
          if (all === undefined) this.#readWith.set(store, new Set([stores]));
          else all.add(stores);
        }
      }
    }
    if (heldBack) this.askers.heldBack();
    const asked = this.#open.at(-1);
    if (asked !== undefined) this.#also(asked, stores, heldBack);
    return true;
  }

  #also(asked: Asked, stores: Stores | null, heldBack: boolean): void {
    asked.stores = this.sets.merge(asked.stores, stores, this.sets.over);
    asked.heldBack ||= heldBack;
  }

  /**
   * A memory of what is worked out for a pair. Whoever `get` gives nothing works it out next and hands it to `set`, with
   * whatever else it has to ask in between.
   */
  public memory<T>(): PairMemory<T> {
    const known = new Pairs<Remembered<T>>();
    return {
      get: (left, right) => {
        const last = known.get(left, right);
        if (last !== undefined && this.#stands(last)) return last.made;
        const records = this.#records;
        this.#open.push({ records, stores: null, heldBack: false, refused: false });
        return undefined;
      },
      set: (left, right, made) => {
        const { records, stores, heldBack, refused } = this.#open.pop()!;
        const whole = this.#open.at(-1);
        if (whole !== undefined) {
          this.#also(whole, stores, heldBack);
          whole.refused ||= refused;
        }
        if (stores !== null) this.charge();
        if (refused) return;
        const now = { made, stores, read: this.#among(records, stores), heldBack };
        const last = known.get(left, right);
        if (last === undefined) known.set(left, right, now);
        else Object.assign(last, now);
      },
    };
  }

  /** The records of these stores alone. */
  #among(records: Tree<Held> | null, stores: Stores | null): Tree<Held> | null {
    return stores === null ? null : this.sets.merge(records, stores, this.sets.within);
  }

  /** Whether the records that were read stand as they did; the node being visited is asked again for them too. */
  #stands({ stores, read, heldBack }: Remembered<unknown>): boolean {
    if (stores === null && !heldBack) return true;
    return this.#among(this.#records, stores) === read && this.#reads(stores, heldBack);
  }
}
