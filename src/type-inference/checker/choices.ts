/**
 * The choices of a script: each is one question about one value, asked at one moment, that sends the script one of two
 * ways. Who asks the same of the same value again gets the same answer, and that is all that links two variables.
 */
import type { Call, Step, Variable } from "./graph.js";
import { lastStepOf, type Time } from "./times.js";

export type Known = string | number | boolean;

/** Which value it is. The same source is the same object, and stands for the same value within one round of a loop. */
export interface Source {
  readonly id: number;
  readonly is: Is;
  /** The last step on which it hangs: a round of a loop makes those anew that hang on one inside it. */
  readonly last: number;
  /** How many operations deep it is made of other values. */
  readonly depth: number;
}
type Is =
  /** What a variable came to hold at a moment. */
  | { readonly kind: "held"; readonly variable: Variable; readonly by: Time }
  | { readonly kind: "written"; readonly value: Known | null }
  /** What the same of the same values gives again. */
  | { readonly kind: "made"; readonly how: string; readonly of: readonly Source[] }
  /** What a step gave that may give something else each time, or which way a call went at a choice inside. */
  | { readonly kind: "given"; readonly step: Step; readonly inside: number | null };

/** What is asked of a value: whether it is `null`, or whether it is `true`. */
type Asks = "null" | "true";
export interface Choice {
  readonly asks: Asks;
  readonly of: Source;
}
/** A choice with the side that was taken: twice its number, and one more where the answer was no. */
export type Taken = number;
export const other = (taken: Taken): Taken => taken ^ 1;

/** What was chosen on a way, in the order of the numbers. The same list is the same object. */
export interface When {
  readonly id: number;
  readonly all: readonly Taken[];
  readonly lost: Lost;
}
/**
 * What is not known any more of a way: choices that have no name here or are too many, or, where a limit made several ways
 * one, which of them it was. Such a way may be one that no play takes: what hangs on it alone is a warning, never an error.
 */
export type Lost = 0 | 1 | 2;
export const [NOTHING_LOST, LEFT_OUT, MADE_ONE] = [0, 1, 2] as const;

/** How many choices a way to a value keeps, and how many ways to its values a variable (`compiler.checker-choices`). */
export const limits = { choices: 16, ways: 8 };

const IS_NULL = "is null";
const IS_NOT_NULL = "is not null";
/** What is worked out in more operations than these is not recognized where it is worked out again. */
const MOST_OPERATIONS = 8;

/** Hears what a way forgets. */
export interface ChoicesListener {
  /** A way had chosen more than is kept of it: what stays known of it, and what does not. */
  forgot(kept: readonly Taken[], dropped: readonly Taken[]): void;
}

export class Choices {
  readonly #sources = new Map<string, Source>();
  readonly #variables: ReadonlyMap<Variable, number>;
  readonly #listener: ChoicesListener | null;
  readonly #steps = new Map<Step, number>();
  readonly #all: Choice[] = [];
  readonly #numbers: Record<Asks, Map<Source, number>> = { null: new Map(), true: new Map() };
  readonly #whens = new Map<string, When>();
  /** What two lists give together, by their ids. */
  readonly #both = new Map<number, When | null>();
  readonly nothing: When = this.when([]);

  /** `variables` are all of the script, in the order of the text. */
  constructor(variables: readonly Variable[], listener: ChoicesListener | null) {
    this.#variables = new Map(variables.map((variable, i) => [variable, i]));
    this.#listener = listener;
  }

  // Sources.
  held(variable: Variable, by: Time): Source {
    const key = `v${this.#variables.get(variable)}@${by}`;
    return this.#source(key, { kind: "held", variable, by }, lastStepOf(by));
  }
  written(value: Known | null): Source {
    return this.#source(`=${JSON.stringify(value)}`, { kind: "written", value }, -1);
  }
  /** What the same of the same values gives again, or null where it is made of too many. */
  made(how: string, of: readonly Source[]): Source | null {
    const last = of.reduce((latest, each) => Math.max(latest, each.last), -1);
    const depth = of.reduce((deepest, each) => Math.max(deepest, each.depth), 0) + 1;
    if (depth > MOST_OPERATIONS) return null;
    const key = `${how}(${of.map(({ id }) => id).join()})`;
    return this.#source(key, { kind: "made", how, of }, last, depth);
  }
  given(step: Step): Source {
    return this.#source(this.#keyOf(step), { kind: "given", step, inside: null }, step.number);
  }
  /** The way that a call went at a choice inside the body that it ran, of which nothing out here can tell more. */
  inside(step: Call, choice: number): Source {
    const key = `${this.#keyOf(step)}/${choice}`;
    return this.#source(key, { kind: "given", step, inside: choice }, step.number);
  }
  #keyOf(step: Step): string {
    let number = this.#steps.get(step);
    if (number === undefined) this.#steps.set(step, (number = this.#steps.size));
    return `#${number}`;
  }
  /** That a value is `null`, or that it is not, as a value of its own. */
  tested(of: Source, isNull: boolean): Source | null {
    return this.made(isNull ? IS_NULL : IS_NOT_NULL, [of]);
  }
  #source(key: string, is: Is, last: number, depth = 0): Source {
    let source = this.#sources.get(key);
    if (source === undefined)
      this.#sources.set(key, (source = { id: this.#sources.size, is, last, depth }));
    return source;
  }

  // Choices.
  /** That a value is `null`. */
  isNull(of: Source): Taken {
    return this.#number("null", of);
  }
  /** That a value is `true`. Of a test for `null` that is what the test says. */
  isTrue(of: Source): Taken {
    if (of.is.kind === "made") {
      if (of.is.how === IS_NULL) return this.isNull(of.is.of[0]!);
      if (of.is.how === IS_NOT_NULL) return other(this.isNull(of.is.of[0]!));
    }
    return this.#number("true", of);
  }
  #number(asks: Asks, of: Source): Taken {
    const numbers = this.#numbers[asks];
    let number = numbers.get(of);
    if (number === undefined) {
      numbers.set(of, (number = this.#all.length));
      this.#all.push({ asks, of });
    }
    return number * 2;
  }
  of(taken: Taken): Choice {
    return this.#all[taken >> 1]!;
  }

  // Lists of choices.
  when(all: readonly Taken[], lost: Lost = NOTHING_LOST): When {
    const key = `${lost}:${all.join()}`;
    let when = this.#whens.get(key);
    if (when === undefined) this.#whens.set(key, (when = { id: this.#whens.size, all, lost }));
    return when;
  }
  /** What was chosen on a way and on the one before it, or null where they contradict each other. */
  both(a: When, b: When): When | null {
    if (a === b) return a;
    if (b.all.length === 0) return this.losing(a, b.lost);
    if (a.all.length === 0) return this.losing(b, a.lost);
    const key = Math.min(a.id, b.id) * 2 ** 26 + Math.max(a.id, b.id);
    let both = this.#both.get(key);
    if (both === undefined) this.#both.set(key, (both = this.#bothAnew(a, b)));
    return both;
  }
  #bothAnew(a: When, b: When): When | null {
    const all = new Set(a.all);
    for (const taken of b.all) {
      if (all.has(other(taken))) return null;
      all.add(taken);
    }
    return this.#kept([...all], a.lost > b.lost ? a.lost : b.lost);
  }
  /** Those that hang on the latest steps, as many as are kept. */
  #kept(all: Taken[], lost: Lost): When {
    const isOver = all.length > limits.choices;
    if (isOver) {
      const dropped = all.sort((x, y) => this.#byAge(x, y)).splice(limits.choices);
      this.#listener?.forgot(all, dropped);
    }
    all.sort((x, y) => x - y);
    return this.when(all, isOver && lost < LEFT_OUT ? LEFT_OUT : lost);
  }

  // Which of two goes first.
  /** The latest first; of those that hang on one step the one that the text names first, whatever was asked first. */
  #byAge(x: Taken, y: Taken): number {
    return this.of(y).of.last - this.of(x).of.last || this.#compare(x, y);
  }
  /** Two lists of choices by their words, choice by choice. */
  compareWays(a: When, b: When): number {
    if (a === b) return 0;
    const [first, second] = [a, b].map(({ all }) => [...all].sort((x, y) => this.#compare(x, y)));
    for (const [i, taken] of first!.entries()) {
      const more = second![i];
      const order = more === undefined ? 1 : this.#compare(taken, more);
      if (order !== 0) return order;
    }
    return first!.length - second!.length || a.lost - b.lost;
  }
  /** Two choices by their words: what is asked, of which value, and which side was taken. */
  #compare(x: Taken, y: Taken): number {
    if (x === y) return 0;
    const [a, b] = [this.of(x), this.of(y)];
    return compare(a.asks, b.asks) || this.#compareSources(a.of, b.of) || (x & 1) - (y & 1);
  }
  /**
   * Two values by what they are kept by (`#source`), so two that are not the same differ in a word: in one of their own, or in one of
   * what they are made of, or of what a call chose inside.
   */
  #compareSources(first: Source, second: Source): number {
    const next: (readonly [Source, Source])[] = [[first, second]];
    for (let pair = next.pop(); pair !== undefined; pair = next.pop()) {
      const [one, another] = pair;
      if (one === another) continue;
      const [a, b] = [one.is, another.is];
      let order = compare(a.kind, b.kind);
      if (a.kind === "written" && b.kind === "written")
        order = compare(JSON.stringify(a.value), JSON.stringify(b.value));
      else if (a.kind === "held" && b.kind === "held")
        order =
          compare(this.#variables.get(a.variable)!, this.#variables.get(b.variable)!) ||
          compare(a.by, b.by);
      else if (a.kind === "made" && b.kind === "made") {
        order = compare(a.how, b.how) || compare(a.of.length, b.of.length);
        if (order === 0) next.push(...a.of.map((own, i) => [own, b.of[i]!] as const).reverse());
      } else if (a.kind === "given" && b.kind === "given") {
        order = compare(a.step.at, b.step.at) || compare(a.step.number, b.step.number);
        const [x, y] = [a.inside, b.inside].map((inside) =>
          inside === null ? null : this.#all[inside]!,
        );
        order ||= compare(x?.asks ?? "", y?.asks ?? "");
        if (order === 0 && x && y) next.push([x.of, y.of]);
      }
      if (order !== 0) return order;
    }
    return 0;
  }

  /** What two ways both chose. */
  common(a: When, b: When): When {
    if (a === b) return a;
    return this.when(
      a.all.filter((taken) => b.all.includes(taken)),
      a.lost < b.lost ? a.lost : b.lost,
    );
  }
  without(when: When, isLeftOut: (taken: Taken) => boolean): When {
    const all = when.all.filter((taken) => !isLeftOut(taken));
    return all.length === when.all.length ? when : this.when(all, when.lost);
  }
  /** What a way chose since another moment on it. */
  since(when: When, before: When): When {
    return this.without(when, (taken) => before.all.includes(taken));
  }
  with(when: When, taken: Taken): When {
    return when.all.includes(taken) ? when : this.#kept([...when.all, taken], when.lost);
  }
  /** The same way, of which at least so much is lost. */
  losing(when: When, lost: Lost): When {
    return when.lost >= lost ? when : this.when(when.all, lost);
  }
  /**
   * Whether a way needs nothing that the other one does not need too, and is as sure of it. One that a limit made takes in any
   * that needs more: else what was made one would part again.
   */
  isWithin(a: When, b: When): boolean {
    const isAsSure =
      a.lost === NOTHING_LOST ||
      (b.lost > NOTHING_LOST && a.lost >= b.lost) ||
      (a.lost === MADE_ONE && a.all.length < b.all.length);
    return isAsSure && a.all.every((taken) => b.all.includes(taken));
  }
  /** Whether they chose the same, whatever is lost. */
  isSame(a: When, b: When): boolean {
    return a.all.length === b.all.length && a.all.every((taken, i) => taken === b.all[i]);
  }
}

export const compare = <T extends number | string>(a: T, b: T): number =>
  a === b ? 0 : a < b ? -1 : 1;
