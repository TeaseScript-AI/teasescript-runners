import { compileChild, type CompileTask, runCompileTask } from "../../../compile-continuation.js";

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
  /** What stands somewhere in it, itself included, as bits. */
  readonly has: number;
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

type Result<T extends Held> = T | null | CompileTask<T | null>;

/** A map has at most 33 levels, but a leaf can start another map at the next level of a script's type. */
function* resultOf<T extends Held>(result: Result<T>): CompileTask<T | null> {
  return result === null || "id" in result ? result : yield* compileChild(result);
}

type Side<V extends Held> = (tree: Tree<V>) => Result<Tree<V>>;

/** What a merge keeps of the keys only one map has, and how it joins a value both have. */
export interface Merge<V extends Held> {
  readonly left: Side<V>;
  readonly right: Side<V>;
  readonly both: (left: V, right: V) => Result<V>;
  /** What a map gives with itself. */
  readonly same: Side<V>;
  readonly known: Map<number, Tree<V> | null>;
}

/** What `Trees.laid` makes of a key of the other map, from the value that this one has there. */
export interface Lay<V extends Held, R extends Held> {
  readonly each: (own: V | null, other: R, key: number) => Result<V>;
  /** The memory for a part of the other map; `null` where what is made of it is not to be kept. */
  readonly known: (right: Tree<R>) => Map<number, Tree<V> | null> | null;
}

const LEAF = 32;
/** Two ids below this make one exact number. */
const PAIR = 2 ** 26;

/** One number for two ids, in order. */
export function pairOf(left: Held, right: Held): number {
  if (left.id >= PAIR || right.id >= PAIR)
    throw new RangeError("The moment table has too many values.");
  return left.id * PAIR + right.id;
}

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

/** What is said of every key of a map, with what another map has there. */
export interface Fold<L extends Held, R extends Held, T> {
  readonly none: T;
  readonly each: (own: L, other: R | null, key: number) => T;
  readonly join: (low: T, high: T) => T;
  readonly known: Map<number, T>;
}

/** The fold of `left`'s keys in the order of `Trees.entries`; the keys that only `right` has are passed over. */
// DEPTH: 33: each level parts the keys at a higher bit, and a leaf ends it
export function folded<L extends Held, R extends Held, T>(
  left: Tree<L> | null,
  right: Tree<R> | null,
  by: Fold<L, R, T>,
): T {
  if (left === null) return by.none;
  const pair = right === null ? left.id : pairOf(left, right);
  let made = by.known.get(pair);
  if (made !== undefined) return made;
  const bit = Math.min(left.bit, right?.bit ?? LEAF);
  if (right !== null && ((left.key ^ right.key) & below(bit)) !== 0) made = folded(left, null, by);
  else if (bit === LEAF) made = by.each(left.value!, right?.value ?? null, left.key);
  else
    made = by.join(
      folded(sideOf(left, bit, false), right && sideOf(right, bit, false), by),
      folded(sideOf(left, bit, true), right && sideOf(right, bit, true), by),
    );
  by.known.set(pair, made);
  return made;
}

/** The part of a map whose keys have the bit at which this or another map parts, or do not. */
const sideOf = <V extends Held>(tree: Tree<V>, bit: number, high: boolean): Tree<V> | null =>
  tree.bit === bit
    ? high
      ? tree.high
      : tree.low
    : isHigh(tree.key, bit) === high
      ? tree
      : null;

/** The maps of one table; `made` gives each new tree its id, and charges for it. */
export class Trees<V extends Held> {
  readonly #leaves = new Map<number, Map<number, Tree<V>>>();
  readonly #branches = new Map<number, Tree<V>>();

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
    known: Map<number, Tree<V> | null>,
  ): Tree<V> | null {
    return runCompileTask(this.eachTask(tree, change, known));
  }

  public *eachTask(
    tree: Tree<V> | null,
    change: (value: V) => Result<V>,
    known: Map<number, Tree<V> | null>,
  ): CompileTask<Tree<V> | null> {
    if (tree === null) return null;
    let made = known.get(tree.id);
    if (made !== undefined) return made;
    if (tree.bit === LEAF) {
      const value = yield* resultOf(change(tree.value!));
      made = value === null ? null : value === tree.value ? tree : this.#leaf(tree.key, value);
    } else
      made = this.#beside(
        tree.bit,
        yield* this.eachTask(tree.low, change, known),
        yield* this.eachTask(tree.high, change, known),
      );
    known.set(tree.id, made);
    return made;
  }

  /** Of two maps, at most 33 calls deep: each level parts the keys at a higher bit, and two leaves end it. */
  public merge(left: Tree<V> | null, right: Tree<V> | null, by: Merge<V>): Tree<V> | null {
    return runCompileTask(this.mergeTask(left, right, by));
  }

  public *mergeTask(left: Tree<V> | null, right: Tree<V> | null, by: Merge<V>): CompileTask<Tree<V> | null> {
    if (left === null) return right === null ? null : yield* resultOf(by.right(right));
    if (right === null) return yield* resultOf(by.left(left));
    if (left === right) return yield* resultOf(by.same(left));
    const pair = pairOf(left, right);
    const known = by.known.get(pair);
    if (known !== undefined) return known;
    const made = yield* this.#merged(left, right, by);
    by.known.set(pair, made);
    return made;
  }

  *#merged(left: Tree<V>, right: Tree<V>, by: Merge<V>): CompileTask<Tree<V> | null> {
    const bit = Math.min(left.bit, right.bit);
    if (((left.key ^ right.key) & below(bit)) !== 0)
      return this.#apart(yield* resultOf(by.left(left)), yield* resultOf(by.right(right)));
    if (bit === LEAF) {
      const value = yield* resultOf(by.both(left.value!, right.value!));
      return value === null ? null : this.#leaf(left.key, value);
    }
    return this.#beside(
      bit,
      yield* this.mergeTask(sideOf(left, bit, false), sideOf(right, bit, false), by),
      yield* this.mergeTask(sideOf(left, bit, true), sideOf(right, bit, true), by),
    );
  }

  /** A map with what `by` makes of each key that a map of other values has, beside its own value; its other keys stay. */
  // DEPTH: 33: each level parts the keys at a higher bit, and two leaves end it
  public laid<R extends Held>(
    left: Tree<V> | null,
    right: Tree<R> | null,
    by: Lay<V, R>,
  ): Tree<V> | null {
    return runCompileTask(this.laidTask(left, right, by));
  }

  public *laidTask<R extends Held>(
    left: Tree<V> | null,
    right: Tree<R> | null,
    by: Lay<V, R>,
  ): CompileTask<Tree<V> | null> {
    if (right === null) return left;
    const known = by.known(right);
    const pair = left === null ? right.id : pairOf(left, right);
    let made = known?.get(pair);
    if (made !== undefined) return made;
    const bit = Math.min(left?.bit ?? LEAF, right.bit);
    if (left !== null && ((left.key ^ right.key) & below(bit)) !== 0)
      made = this.#apart(left, yield* this.laidTask(null, right, by));
    else if (bit === LEAF) {
      const value = yield* resultOf(by.each(left?.value ?? null, right.value!, right.key));
      made = value === null ? null : this.#leaf(right.key, value);
    } else
      made = this.#beside(
        bit,
        yield* this.laidTask(left && sideOf(left, bit, false), sideOf(right, bit, false), by),
        yield* this.laidTask(left && sideOf(left, bit, true), sideOf(right, bit, true), by),
      );
    known?.set(pair, made);
    return made;
  }

  /** Two maps with no key in common, which part below both. */
  #apart(left: Tree<V> | null, right: Tree<V> | null): Tree<V> | null {
    if (left === null || right === null) return left ?? right;
    const parts = left.key ^ right.key;
    const bit = 31 - Math.clz32(parts & -parts);
    return isHigh(left.key, bit) ? this.#beside(bit, right, left) : this.#beside(bit, left, right);
  }

  #leaf(key: number, value: V): Tree<V> {
    let byKey = this.#leaves.get(value.id);
    if (byKey === undefined) this.#leaves.set(value.id, (byKey = new Map()));
    let leaf = byKey.get(key);
    if (leaf === undefined) {
      const { depth, has } = value;
      leaf = { id: this.made(), depth, has, bit: LEAF, key, value, low: null, high: null };
      byKey.set(key, leaf);
    }
    return leaf;
  }

  #beside(bit: number, low: Tree<V> | null, high: Tree<V> | null): Tree<V> | null {
    if (low === null || high === null) return low ?? high;
    const pair = pairOf(low, high);
    let branch = this.#branches.get(pair);
    if (branch === undefined) {
      const depth = Math.max(low.depth, high.depth);
      const has = low.has | high.has;
      branch = { id: this.made(), depth, has, bit, key: low.key, value: null, low, high };
      this.#branches.set(pair, branch);
    }
    return branch;
  }

  /** The left map with the right one's values in place of its own, and its other keys beside them. */
  readonly over: Merge<V> = {
    left: keep,
    right: keep,
    both: (_, right) => right,
    same: keep,
    known: new Map(),
  };
  /** The left map without the right one's keys. */
  readonly less: Merge<V> = { left: keep, right: drop, both: drop, same: drop, known: new Map() };
  /** The left map's keys that the right one has too. */
  readonly within: Merge<V> = { left: drop, right: drop, both: keep, same: keep, known: new Map() };
  /** The keys that hold the same value in both. */
  readonly agreed: Merge<V> = {
    left: drop,
    right: drop,
    both: (left, right) => (left === right ? left : null),
    same: keep,
    known: new Map(),
  };
}
