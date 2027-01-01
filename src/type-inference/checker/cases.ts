/**
 * The values that may stand somewhere, each with the choices by which it came. Two variables belong together where their
 * values came by the same choice; nothing else links them. Where a limit is met something is forgotten, and that never adds
 * knowledge: a value that is no longer known may be any of its kinds, and a way of which choices were left out is marked.
 */
import {
  type Choices,
  type Known,
  limits,
  MADE_ONE,
  NOTHING_LOST,
  type Source,
  type When,
} from "./choices.js";
import { addTo } from "./circles.js";
import type { Fact, Facts } from "./facts.js";

/** Who put a value there: a line of this body or of what it called, nobody since the body began, or a button's block. */
type From = "put" | "kept" | "others";
/** One value that may stand somewhere. */
export interface Case {
  /** Its kinds, and what a copy of it may hold. */
  readonly fact: Fact;
  /** The value itself, where it is known. */
  readonly is: Known | undefined;
  /** What was chosen on the way by which it came. */
  readonly when: When;
  readonly from: From;
  /** As much of it as the lines of this body put there: a list also carries what it held before (V30 §12). */
  readonly put: Fact;
}
/** All that may stand there, one of them on each way. None is what nothing has come to yet. */
export interface Cases {
  readonly all: readonly Case[];
  /** What they are together. */
  readonly fact: Fact;
  readonly degree: Degree;
}
/**
 * How far they are folded: each way apart, without the values that are known, one way for each value, or one value in all.
 * What goes round starts from the degree that it had, so it only goes up.
 */
type Degree = 0 | 1 | 2 | 3;
const [APART, UNKNOWN_VALUES, ONE_A_VALUE, ONE_IN_ALL] = [0, 1, 2, 3] as const;
/** What a step gave: all that it may be, and which value it is. */
export interface Given extends Cases {
  readonly source: Source;
}

export class Sums {
  readonly #facts: Facts;
  readonly #choices: Choices;
  readonly none: Cases;

  constructor(facts: Facts, choices: Choices) {
    this.#facts = facts;
    this.#choices = choices;
    this.none = { all: [], fact: facts.none, degree: APART };
  }
  /** One value, whatever was chosen before. */
  one(fact: Fact, is?: Known, from: From = "put"): Cases {
    if (!this.#facts.arrives(fact)) return this.none;
    const put = from === "put" ? fact : this.#facts.none;
    return { all: [{ fact, is, when: this.#choices.nothing, from, put }], fact, degree: APART };
  }
  /** Each value changed by itself, or left out where nothing is given for it. */
  each(cases: Cases, change: (one: Case) => Partial<Case> | null): Cases {
    let isSame = true;
    const all: Case[] = [];
    for (const one of cases.all) {
      const own = change(one);
      if (own === null) {
        isSame = false;
        continue;
      }
      const next = { ...one, ...own };
      isSame &&= isSameCase(one, next);
      all.push(next);
    }
    return isSame ? cases : this.of(all);
  }
  /** Adds up what came by several ways, folded as far as needed and at least so far. Each degree is worked out from all that came. */
  of(all: Iterable<Case>, least: Degree = APART): Cases {
    const came = eachOnce([...all].filter(({ fact }) => this.#facts.arrives(fact)));
    if (came.length === 0) return least === APART ? this.none : { ...this.none, degree: least };
    const fact = this.#facts.sum(came.map((one) => one.fact));
    let known: readonly Case[] = came;
    for (const degree of [APART, UNKNOWN_VALUES, ONE_A_VALUE] as const) {
      if (degree === UNKNOWN_VALUES)
        known = eachOnce(came.map((one) => ({ ...one, is: truthOf(one.is) })));
      if (degree < least) continue;
      const own = this.#met(degree === ONE_A_VALUE ? this.#folded(known) : known);
      if (own.length <= limits.ways) return { all: own, fact, degree };
    }
    return { all: this.#oneEach(came), fact, degree: ONE_IN_ALL };
  }
  /** Both together, folded as far as the one that is folded most. */
  both(a: Cases, b: Cases): Cases {
    if (a === b || (b.all.length === 0 && b.degree <= a.degree)) return a;
    return this.of([...a.all, ...b.all], a.degree > b.degree ? a.degree : b.degree);
  }
  /** Whether `all` says everything that `part` says, as far as both know how a value came. */
  holds(all: Cases, part: Cases): boolean {
    return (
      all === part ||
      part.all.every((one) =>
        all.all.some(
          (each) =>
            each.from === one.from &&
            this.#coversValue(each, one) &&
            each.when.all.every((taken) => one.when.all.includes(taken)),
        ),
      )
    );
  }
  /** Whether `now` adds nothing to `was`: folded no further, and nothing in it that `was` does not say, or is less sure of. */
  isQuiet(was: Cases, now: Cases): boolean {
    if (was === now) return true;
    return (
      was.degree === now.degree &&
      now.all.every((one) => was.all.some((each) => this.#covers(each, one)))
    );
  }
  /**
   * The ways without those of which another says as much, and with those as one that came by the same choices, of which a limit
   * forgot some. That is done with all at once and not way by way, until nothing moves: so the order in which they came says
   * nothing. Nothing that is said goes lost when more is added, and what is added a third time changes nothing: so a
   * walk has an end.
   */
  #met(all: readonly Case[]): readonly Case[] {
    let own = all;
    for (;;) {
      const left = own.filter(
        (one) => !own.some((each) => each !== one && this.#covers(each, one)),
      );
      own = this.#asOnes(left);
      if (own.length === left.length) return left;
    }
  }
  /** Whether one says all that the other does, on every way to it: a value that nobody knows is also each that is known. */
  #covers(all: Case, one: Case): boolean {
    if (all.from !== one.from || !this.#coversValue(all, one)) return false;
    if (this.#choices.isWithin(all.when, one.when)) return true;
    // (several values that a limit made one take in each of them again)
    const isOfMore = all.when.lost === MADE_ONE && !this.#coversValue(one, all);
    return isOfMore && this.#choices.isSame(all.when, one.when);
  }
  #coversValue(all: Case, one: Case): boolean {
    return (
      (all.is === undefined || all.is === one.is) &&
      this.#facts.covers(all.fact, one.fact) &&
      this.#facts.covers(all.put, one.put)
    );
  }
  /** Of values that come by the same choices, of which a limit forgot some, nobody knows which came: they are one. */
  #asOnes(cases: readonly Case[]): readonly Case[] {
    const [facts, choices] = [this.#facts, this.#choices];
    const own: Case[] = [];
    for (const b of cases) {
      const at = own.findIndex(
        (a) =>
          a.from === b.from &&
          a.when.lost > NOTHING_LOST &&
          b.when.lost > NOTHING_LOST &&
          choices.isSame(a.when, b.when),
      );
      if (at < 0) {
        own.push(b);
        continue;
      }
      const a = own[at]!;
      own[at] = {
        fact: facts.join(a.fact, b.fact),
        put: facts.join(a.put, b.put),
        from: a.from,
        is: a.is === b.is ? a.is : undefined,
        when: choices.losing(a.when, MADE_ONE),
      };
    }
    return own;
  }
  /** One way for each value, by what all ways to it chose. */
  #folded(cases: readonly Case[]): readonly Case[] {
    const choices = this.#choices;
    const groups = new Map<string, Case[]>();
    for (const one of cases) {
      const { fact, is, from, put } = one;
      addTo(groups, `${fact.id}/${String(is)}/${from}/${put.id}`, one);
    }
    return [...groups.values()].map((group) => {
      const [first] = group;
      if (group.length === 1) return first!;
      const { all } = group.map(({ when }) => when).reduce((a, b) => choices.common(a, b));
      return { ...first!, when: choices.when(all, MADE_ONE) };
    });
  }
  /** All values as one, of which nobody knows any more whether a play brings each. */
  #oneEach(cases: readonly Case[]): readonly Case[] {
    const facts = this.#facts;
    return (["put", "kept", "others"] as const).flatMap((from): readonly Case[] => {
      const own = cases.filter((one) => one.from === from);
      if (own.length < 2) return own;
      const fact = facts.sum(own.map((one) => one.fact));
      const put = facts.sum(own.map((one) => one.put));
      return [{ fact, is: undefined, when: this.#choices.when([], MADE_ONE), from, put }];
    });
  }

  /** Whether some play surely brings one of these values. Where only one can come it does, whatever a limit took. */
  isSure({ all }: Cases, { when }: Case): boolean {
    return when.lost === NOTHING_LOST || (all.length === 1 && when.lost < MADE_ONE);
  }
  /** The values of which each is surely one that a play brings. */
  sure(cases: Cases): Fact {
    const all = cases.all.filter((one) => this.isSure(cases, one));
    return this.#facts.sum(all.map(({ fact }) => fact));
  }
}

/** Of a known value only that it is `true` or `false`: of numbers and texts there may come more without an end. */
export const truthOf = (is: Known | undefined): boolean | undefined =>
  typeof is === "boolean" ? is : undefined;
const isSameCase = (a: Case, b: Case): boolean =>
  a.fact === b.fact && a.is === b.is && a.when === b.when && a.from === b.from && a.put === b.put;
/** A way that comes again is no other way. */
const eachOnce = (all: readonly Case[]): readonly Case[] =>
  all.filter((one, i) => all.findIndex((each) => isSameCase(each, one)) === i);
export function isSameCases(a: Cases, b: Cases): boolean {
  if (a === b) return true;
  if (a.fact !== b.fact || a.degree !== b.degree || a.all.length !== b.all.length) return false;
  return a.all.every(
    (one, i) => isSameCase(one, b.all[i]!) || b.all.some((x) => isSameCase(one, x)),
  );
}
