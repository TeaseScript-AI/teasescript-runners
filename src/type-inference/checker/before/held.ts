/**
 * What stands in each variable at one moment of a walk, and how to come back to an earlier moment. A wait changes
 * nothing here: a value that is older than the last wait may have been changed by a block since.
 */
import { Allowed } from "../allowed.js";
import type { Key } from "./facts.js";
import { NONE, type Version } from "./versions.js";

export interface Value {
  /** What this body put there. */
  readonly put: Version;
  /** What may be left of what stood there at the start of the body, or null. */
  readonly kept: Allowed | null;
  readonly time: number;
  /** The value of which the tests since then leave this one. */
  readonly tested: Tested | null;
}
export interface Tested {
  readonly from: Value;
  readonly leaves: Allowed;
}
/** The last moment at which a block may have run, and the one before it; 0 for none. */
export interface Waits {
  readonly last: number;
  readonly earlier: number;
}
const NEVER: Waits = { last: 0, earlier: 0 };
export const latest = (all: readonly Waits[]): Waits => ({
  last: Math.max(...all.map(({ last }) => last)),
  earlier: Math.max(...all.map(({ earlier }) => earlier)),
});

export class Held {
  /** Whether the script can be here at all. */
  isAlive = true;
  /** On a way that goes on from here. */
  waits = NEVER;
  /** On any way so far, also one that ended: what the blocks find hangs on these. */
  waitsOfAll = NEVER;
  #clock = 0;
  readonly #now = new Map<Key, Value>();
  readonly #starts = new Map<Key, Value>();
  readonly #log: [Key, Value | undefined][] = [];

  of(key: Key): Value {
    const own = this.#now.get(key) ?? this.#starts.get(key);
    if (own !== undefined) return own;
    const start: Value = { put: NONE, kept: Allowed.all, time: 0, tested: null };
    this.#starts.set(key, start);
    return start;
  }
  /** What this body changed. */
  get changed(): ReadonlyMap<Key, Value> {
    return this.#now;
  }
  tick(): number {
    this.#clock += 1;
    return this.#clock;
  }
  set(key: Key, put: Version, kept: Allowed | null, tested: Tested | null = null): Value {
    const own = { put, kept, time: this.tick(), tested };
    this.restore(key, own);
    return own;
  }
  restore(key: Key, own: Value): void {
    this.#log.push([key, this.#now.get(key)]);
    this.#now.set(key, own);
  }
  get mark(): number {
    return this.#log.length;
  }
  changedSince(mark: number): ReadonlySet<Key> {
    return new Set(this.#log.slice(mark).map(([key]) => key));
  }
  backTo(mark: number): void {
    for (const [key, had] of this.#log.splice(mark).reverse())
      if (had === undefined) this.#now.delete(key);
      else this.#now.set(key, had);
  }
}
