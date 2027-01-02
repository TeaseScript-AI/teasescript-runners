/** What can happen in a play that the script does not decide: what the player does, chance, and what comes from outside. */
import type { Value } from "./values.js";

/** An answer as the harness gives it: a text, a press of a button, or null where time passes. */
export type Deed = string | { readonly press: string } | null;

/** Ends a play that the judge cannot follow. */
export class Lost extends Error {}
/** The play goes on behind the last thing that the player did. */
export const TOO_SHORT = "the play of the engine ended before";

export interface Fate {
  /** One of `of` ways, each of which a play may take. */
  choose(of: number): number;
  /**
   * The same for a value from outside, of which the first is the one that the case or the script itself gives. `isOwn`:
   * that one is the script's own default, and not what something outside put there.
   */
  chooseOutside(of: number, isKindKnown: boolean, isOwn: boolean): number;
  /**
   * Another way that no answer brings: the other side of a condition that is no test on a kind, or a call with a mix of
   * kinds that each of its arguments may have. A wrong kind counts there too (rules 5 and 6), and nothing else does.
   */
  chooseForced(of: number): number;
  /** Whether a value from outside that is not the first one was taken. */
  readonly isOutside: boolean;
  readonly isForced: boolean;
  /** What the player did at the next wait, where the play follows one of the engine. */
  readonly deeds: Deeds | null;
}
export interface Deeds {
  next(): Deed;
}

/** Takes the ways that it is given and the first one behind them, and keeps how many there were. */
export class Given implements Fate {
  readonly #given: readonly number[];
  readonly taken: number[] = [];
  readonly sizes: number[] = [];
  /** The places in `taken` of the values from outside, and whether the script says the kind of each. */
  readonly outside: { readonly at: number; readonly isKindKnown: boolean }[] = [];
  /** The places in `taken` of the ways that no answer brings. */
  readonly forced: number[] = [];
  readonly deeds: Deeds | null = null;
  isOutside = false;
  #forcedCount = 0;

  constructor(given: readonly number[]) {
    this.#given = given;
  }
  get isForced(): boolean {
    return this.#forcedCount > 0;
  }
  chooseForced(of: number): number {
    // (two such ways in one play reach what stands behind a flag in a flag)
    if (of <= 1 || this.#forcedCount >= 2) return 0;
    this.forced.push(this.taken.length);
    const own = this.choose(of);
    if (own > 0) this.#forcedCount += 1;
    return own;
  }
  choose(of: number): number {
    if (of <= 1) return 0;
    const own = this.#given[this.taken.length] ?? 0;
    this.taken.push(own);
    this.sizes.push(of);
    return Math.min(own, of - 1);
  }
  chooseOutside(of: number, isKindKnown: boolean, isOwn: boolean): number {
    if (!isOwn) this.isOutside = true;
    if (of <= 1) return 0;
    this.outside.push({ at: this.taken.length, isKindKnown });
    const own = this.choose(of);
    if (own > 0) this.isOutside = true;
    return own;
  }
}

/** Follows a play of the engine: what the player did is given, and chance cannot be seen from there. */
export class Followed implements Fate {
  readonly isOutside = false;
  readonly isForced = false;
  readonly deeds: Deeds;
  taken = 0;

  constructor(all: readonly Deed[]) {
    this.deeds = {
      next: () => {
        const own = all[this.taken];
        if (own === undefined) throw new Lost(TOO_SHORT);
        this.taken += 1;
        return own;
      },
    };
  }
  choose(of: number): number {
    if (of <= 1) return 0;
    throw new Lost("a chance");
  }
  chooseOutside(): number {
    return 0;
  }
  chooseForced(): number {
    return 0;
  }
}

/** The answers that a typed question is tried with: those that the script itself names, and some beside them. */
export interface Typed {
  readonly texts: readonly string[];
  readonly integers: readonly number[];
  readonly numbers: readonly number[];
}
export function typedFrom(texts: readonly string[], numbers: readonly number[]): Typed {
  const whole = numbers.filter(Number.isInteger).flatMap((each) => [each, each - 1, each + 1]);
  const integers = [...new Set([...whole, 0, 99, -1])].slice(0, 9);
  return {
    texts: [...new Set([...texts.filter((text) => text.trim() !== ""), "zz", "7"])].slice(0, 7),
    integers,
    numbers: [...new Set([2.5, ...integers])].slice(0, 9),
  };
}
/** What may stand where nothing says what comes from outside, behind the value that is given there. */
export const UNKNOWN: readonly Value[] = [null, 7, "zz", true, 2.5];
