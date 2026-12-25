import { type PairMemory, Pairs } from "./pairs.js";

/*
 * Maps from whole numbers to values, never changed once made: a binary radix tree on the keys' low bits, one object per
 * content. A changed map shares all but the way to the changed key, equality is identity, and a merge of two maps walks
 * only where they differ.
 */

/** What a map may hold: a value with one object per content. */
export interface Held {
  readonly id: number;
  /** How many levels of values stand in it, itself included. */
  readonly depth: number;
}

export interface Tree<V extends Held> extends Held {
  /** The bit at which its two sides part; {@link LEAF} for a single key. */
  readonly bit: number;
  /** The key of a leaf; of a branch, one whose bits below `bit` every key of it has. */
  readonly key: number;
  readonly value: V | null;
  readonly low: Tree<V> | null;
  readonly high: Tree<V> | null;
}

type Side<V extends Held> = (tree: Tree<V>) => Tree<V> | null;

/** What a merge keeps of the keys only one map has, and how it joins a value both have. */
export interface Merge<V extends Held> {
  readonly left: Side<V>;
  readonly right: Side<V>;
  readonly both: (left: V, right: V, key: number) => V | null;
  /** What a map gives with itself. */
  readonly same: Side<V>;
  readonly known: PairMemory<Tree<V> | null>;
}

/** What is known of maps or of values, by their numbers. */
export interface Memory<T> {
  get(id: number): T | undefined;
  set(id: number, made: T): void;
}

const LEAF = 32;

const below = (bit: number): number => (bit >= LEAF ? -1 : (1 << bit) - 1);
const isHigh = (key: number, bit: number): boolean => ((key >>> bit) & 1) === 1;

export const keep = <T>(tree: T): T => tree;
export const drop = (): null => null;

/** The value of a key, `null` where the map lacks it. */
export function find<V extends Held>(tree: Tree<V> | null, key: number): V | null {
  let at = tree;
  while (at !== null && at.bit < LEAF) at = isHigh(key, at.bit) ? at.high : at.low;
  return at !== null && at.key === key ? at.value : null;
}

/** The maps of one table; `made` gives each new tree its id, and charges for it. */
export class Trees<V extends Held> {
  /** By their value and their key. */
  readonly #leaves = new Pairs<Tree<V>>();
  readonly #branches = new Pairs<Tree<V>>();

  public constructor(private readonly made: () => number) {}

  public set(tree: Tree<V> | null, key: number, value: V): Tree<V> {
    return this.merge(tree, this.#leaf(key, value), this.over)!;
  }

  /** A map of many keys with one value, made at once: a `set` for each would make the way to each again. */
  public of(keys: Iterable<number>, value: V): Tree<V> | null {
    return this.#parted([...new Set(keys)], value, 0);
  }

  // DEPTH: 33: each level parts the keys at a higher bit, and one key ends it
  #parted(keys: readonly number[], value: V, bit: number): Tree<V> | null {
    if (keys.length < 2) return keys.length === 0 ? null : this.#leaf(keys[0]!, value);
    const side = (high: boolean): readonly number[] =>
      keys.filter((key) => isHigh(key, bit) === high);
    return this.#beside(
      bit,
      this.#parted(side(false), value, bit + 1),
      this.#parted(side(true), value, bit + 1),
    );
  }

  /** Every key with its value, in no order that a result may show. */
  public *entries(tree: Tree<V> | null): Generator<readonly [number, V]> {
    const pending = tree === null ? [] : [tree];
    for (let at = pending.pop(); at !== undefined; at = pending.pop())
      if (at.bit === LEAF) yield [at.key, at.value!];
      else pending.push(at.high!, at.low!);
  }

  /** The map with each value changed, `null` to leave its key out; `known` is that change's memory. */
  // DEPTH: 33: a tree parts at a higher bit on each level, and a leaf ends it
  public each(
    tree: Tree<V> | null,
    change: (value: V) => V | null,
    known: Memory<Tree<V> | null>,
  ): Tree<V> | null {
    if (tree === null) return null;
    let made = known.get(tree.id);
    if (made !== undefined) return made;
    if (tree.bit === LEAF) {
      const value = change(tree.value!);
      made = value === null ? null : value === tree.value ? tree : this.#leaf(tree.key, value);
    } else
      made = this.#beside(
        tree.bit,
        this.each(tree.low, change, known),
        this.each(tree.high, change, known),
      );
    known.set(tree.id, made);
    return made;
  }

  /** Of two maps, at most 33 calls deep: each level parts the keys at a higher bit, and two leaves end it. */
  public merge(left: Tree<V> | null, right: Tree<V> | null, by: Merge<V>): Tree<V> | null {
    if (left === null) return right === null ? null : by.right(right);
    if (right === null) return by.left(left);
    if (left === right) return by.same(left);
    const known = by.known.get(left.id, right.id);
    if (known !== undefined) return known;
    const made = this.#merged(left, right, by);
    by.known.set(left.id, right.id, made);
    return made;
  }

  #merged(left: Tree<V>, right: Tree<V>, by: Merge<V>): Tree<V> | null {
    const bit = Math.min(left.bit, right.bit);
    if (((left.key ^ right.key) & below(bit)) !== 0)
      return this.#apart(by.left(left), by.right(right));
    if (bit === LEAF) {
      const value = by.both(left.value!, right.value!, left.key);
      if (value === left.value) return left;
      if (value === right.value) return right;
      return value === null ? null : this.#leaf(left.key, value);
    }
    const side = (tree: Tree<V>, high: boolean): Tree<V> | null =>
      tree.bit === bit
        ? high
          ? tree.high
          : tree.low
        : isHigh(tree.key, bit) === high
          ? tree
          : null;
    const low = this.merge(side(left, false), side(right, false), by);
    const high = this.merge(side(left, true), side(right, true), by);
    // (what `#beside` would find: most merges leave one of the two as it was)
    if (left.bit === bit && low === left.low && high === left.high) return left;
    if (right.bit === bit && low === right.low && high === right.high) return right;
    return this.#beside(bit, low, high);
  }

  /** Two maps with no key in common, which part below both. */
  #apart(left: Tree<V> | null, right: Tree<V> | null): Tree<V> | null {
    if (left === null || right === null) return left ?? right;
    const parts = left.key ^ right.key;
    const bit = 31 - Math.clz32(parts & -parts);
    return isHigh(left.key, bit) ? this.#beside(bit, right, left) : this.#beside(bit, left, right);
  }

  #leaf(key: number, value: V): Tree<V> {
    let leaf = this.#leaves.get(value.id, key);
    if (leaf === undefined) {
      leaf = { id: this.made(), depth: value.depth, bit: LEAF, key, value, low: null, high: null };
      this.#leaves.set(value.id, key, leaf);
    }
    return leaf;
  }

  #beside(bit: number, low: Tree<V> | null, high: Tree<V> | null): Tree<V> | null {
    if (low === null || high === null) return low ?? high;
    let branch = this.#branches.get(low.id, high.id);
    if (branch === undefined) {
      const depth = Math.max(low.depth, high.depth);
      branch = { id: this.made(), depth, bit, key: low.key, value: null, low, high };
      this.#branches.set(low.id, high.id, branch);
    }
    return branch;
  }

  /** The left map with the right one's values in place of its own, and its other keys beside them. */
  readonly over: Merge<V> = {
    left: keep,
    right: keep,
    both: (_, right) => right,
    same: keep,
    known: new Pairs(),
  };
  /** The left map without the right one's keys. */
  readonly less: Merge<V> = { left: keep, right: drop, both: drop, same: drop, known: new Pairs() };
  /** The left map's keys that the right one has too. */
  readonly within: Merge<V> = {
    left: drop,
    right: drop,
    both: keep,
    same: keep,
    known: new Pairs(),
  };
  /** The keys that hold the same value in both. */
  readonly agreed: Merge<V> = {
    left: drop,
    right: drop,
    both: (left, right) => (left === right ? left : null),
    same: keep,
    known: new Pairs(),
  };
}
