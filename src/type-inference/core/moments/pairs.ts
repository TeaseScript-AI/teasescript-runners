import { BudgetExhausted } from "../budget.js";

/** The numbers of one slot: a pair, the place of its value (0 in an empty slot), and one that says nothing. */
const SLOT = 4;
/** The most pairs in one table, whose slots then take 2 GiB. */
const MOST = 2 ** 26;

/** What is known of pairs of whole numbers, in order. */
export interface PairMemory<T> {
  get(left: number, right: number): T | undefined;
  /** Adds a pair that `get` gives nothing for. */
  set(left: number, right: number, value: T): void;
}

/**
 * What is known of pairs of whole numbers, in order. The walk asks it some millions of times: a `Map` would take one key
 * for both, a number so large that each question makes an object of it.
 */
export class Pairs<T> implements PairMemory<T> {
  /** A power of two of slots, at most half of them taken, so that a search ends soon. */
  #slots = new Int32Array(SLOT * 16);
  readonly #values: (T | undefined)[] = [undefined];

  public get(left: number, right: number): T | undefined {
    return this.#values[this.#slots[slotOf(this.#slots, left, right) + 2]!];
  }

  /**
   * Adds a pair that `get` gives nothing for: a known one would take up another place. A pair that its slot cannot hold,
   * or that a full table has no room for, stops the analysis as its work limit does.
   */
  public set(left: number, right: number, value: T): void {
    if ((left | 0) !== left || (right | 0) !== right || this.#values.length > MOST)
      throw new BudgetExhausted("work");
    if (this.#values.length * SLOT * 2 > this.#slots.length) this.#slots = doubled(this.#slots);
    put(this.#slots, left, right, this.#values.push(value) - 1);
  }
}

/** Where the slot of a pair begins, or the empty one that it would get. */
function slotOf(slots: Int32Array, left: number, right: number): number {
  const last = slots.length - 1;
  const mixed = Math.imul(left, 0x9e3779b1) ^ Math.imul(right, 0x85ebca6b);
  let at = ((mixed ^ (mixed >>> 15)) * SLOT) & last;
  while (slots[at + 2] !== 0 && (slots[at] !== left || slots[at + 1] !== right))
    at = (at + SLOT) & last;
  return at;
}

function put(slots: Int32Array, left: number, right: number, place: number): void {
  const at = slotOf(slots, left, right);
  slots[at] = left;
  slots[at + 1] = right;
  slots[at + 2] = place;
}

function doubled(slots: Int32Array): Int32Array<ArrayBuffer> {
  const made = new Int32Array(2 * slots.length);
  for (let at = 0; at < slots.length; at += SLOT)
    if (slots[at + 2] !== 0) put(made, slots[at]!, slots[at + 1]!, slots[at + 2]!);
  return made;
}
