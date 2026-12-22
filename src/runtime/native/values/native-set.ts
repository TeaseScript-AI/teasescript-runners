import { MemberIndex } from "../../values/serializable-values.js";
import type { NativeValue, NativeView } from "./native-value.js";
import { nativeValueKey } from "./value-key.js";

/**
 * Unique members by `==`, in insertion order. Its storage is private: only these methods change it, and they keep the
 * index (`MemberIndex`), once built, exact for the members. A member is never changed in place.
 */
export class NativeSet {
  public readonly kind = "set";
  readonly #items: NativeValue[] = [];
  /** The index of `#items`, built at the first operation that needs it; `null` until then and after a clear. */
  #membership: MemberIndex<NativeView> | null = null;

  /** A set of the given items, keeping the first of equal (`==`) items. The items are taken as they are, not copied. */
  public static of(items: readonly NativeValue[]): NativeSet {
    const set = new NativeSet();
    for (const item of items) set.add(item);
    return set;
  }

  public get size(): number {
    return this.#items.length;
  }

  /** Iterates the members in insertion order without exposing the array that holds them. */
  public [Symbol.iterator](): IterableIterator<NativeValue> {
    return this.#items.values();
  }

  /** Whether the set has a member equal (`==`) to `value`. */
  public has(value: NativeView): boolean {
    return this.#index().find(value) !== undefined;
  }

  /**
   * Adds `value` as it is, not a copy, unless the set has an equal (`==`) member; returns whether it did. The caller
   * gives a value that nothing else holds, as `NativeValue`'s ownership rule asks.
   */
  public add(value: NativeValue): boolean {
    if (!this.#index().add(value)) return false;
    this.#items.push(value);
    return true;
  }

  /** Removes the member equal (`==`) to `value`; later members move up. Returns whether there was one. */
  public remove(value: NativeView): boolean {
    const member = this.#index().remove(value);
    if (member === undefined) return false;
    // `indexOf` compares by `===`, under which `-0` is `0`, as a member and `value` are equal.
    // EVIDENCE: invariant: the index holds the members `add` and `#index` gave it, each a `NativeValue`.
    const position = this.#items.indexOf(member as NativeValue);
    // An indexed member is always among the items; a primitive `indexOf` cannot find (`NaN`) is no valid value.
    if (position === -1) throw new Error("A set's index holds a member its items do not.");
    this.#items.splice(position, 1);
    return true;
  }

  /**
   * Appends a member to a set whose index is not built yet, such as one a conversion or a copy is filling. It checks
   * only that no index exists: the caller knows the member differs (`==`) from those before it, as the members of a
   * valid set do. A set whose index exists takes members only through `add`.
   */
  public appendUnindexed(member: NativeValue): void {
    if (this.#membership !== null)
      throw new Error("A set with an index takes members through add.");
    this.#items.push(member);
  }

  public clear(): void {
    this.#items.length = 0;
    this.#membership = null;
  }

  #index(): MemberIndex<NativeView> {
    if (this.#membership !== null) return this.#membership;
    const built = new MemberIndex<NativeView>((value) => nativeValueKey(value), true, true);
    for (const item of this.#items) built.add(item);
    this.#membership = built;
    return built;
  }
}
