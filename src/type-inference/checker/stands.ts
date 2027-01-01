/** What stands in each variable: what a line put there, what a block may have put there since, and where two ways meet. */
import type { Case, Cases } from "./cases.js";
import type { Source, When } from "./choices.js";
import type { Fact } from "./facts.js";
import type { Variable } from "./graph.js";
import type { Here } from "./here.js";
import type { Entry, Moment } from "./moments.js";
import { LONG_AGO, type Time } from "./times.js";
import type { Value } from "./values.js";

type Ways = readonly [Moment, Moment];

export class Stands {
  readonly #here: Here;
  readonly #began = new Map<Variable, Entry>();
  /** The kinds that each parameter begins with: of the argument, or of the default that takes its place. */
  readonly #passed = new Map<Variable, Value>();

  constructor(here: Here) {
    this.#here = here;
  }

  hold(variable: Variable, cases: Cases, source: Source, passed: Value | null = null): void {
    const { top, stop } = this.#here.now;
    top.entries.set(variable, { cases, source, at: stop, passed });
  }
  /** What a parameter begins with. With a written type it holds what is written, and `passed` is what came (V30 §11). */
  begins(variable: Variable, cases: Cases, passed: Value | null): void {
    this.hold(variable, cases, this.#here.choices.held(variable, LONG_AGO), passed);
    this.#passed.set(variable, passed ?? cases.fact.now);
  }
  passedInto(variable: Variable): Value {
    return this.#passed.get(variable) ?? this.#here.values.none;
  }
  /** What stands there now, as far as other code may have run since it was put there. */
  at(variable: Variable): Entry {
    const here = this.#here;
    const { top, stop } = here.now;
    const own = top.entry(variable) ?? this.#beganWith(variable);
    if (own.at >= stop) return own;
    const fact = here.blocks.mayPut(variable, "here");
    if (!here.facts.arrives(fact)) return own;
    const { nothing } = here.choices;
    const put = here.facts.none;
    const others: Case = { fact, is: undefined, when: nothing, from: "others", put };
    const now: Entry = {
      cases: here.sums.of([...own.cases.all, others]),
      // (a block puts another value there, also one of the same kinds)
      source: here.choices.held(variable, stop),
      at: stop,
      passed: null,
    };
    top.entries.set(variable, now);
    return now;
  }
  /** What stood there before the body began: in a variable of its own nothing, until its `let` runs (V30 §29). */
  #beganWith(variable: Variable): Entry {
    let own = this.#began.get(variable);
    if (own === undefined) {
      const { kind, start, choices, sums, facts, values } = this.#here;
      const cases =
        variable.owner === kind.body
          ? sums.one(facts.plain(values.unmade), undefined, "kept")
          : start.entry(variable);
      own = { cases, source: choices.held(variable, LONG_AGO), at: LONG_AGO, passed: null };
      this.#began.set(variable, own);
    }
    return own;
  }
  /** The same, without what the choices of this way leave out. */
  known(variable: Variable): Entry {
    const here = this.#here;
    const { facts, sums } = here;
    const own = this.at(variable);
    let { cases } = own;
    if (cases.all.length > 0) {
      const left = cases.all.filter(({ when }) => here.isPossible(when));
      // (a look at a side that nothing takes finds what stands there)
      const isKept = left.length === 0 && here.looksAtDead;
      if (!isKept && left.length < cases.all.length) cases = sums.of(left);
    }
    if (facts.hasNull(cases.fact) && facts.hasOther(cases.fact)) {
      const isNull = here.took(here.choices.isNull(own.source));
      if (isNull !== null) cases = this.#only(cases, isNull);
    }
    return cases === own.cases ? own : { ...own, cases };
  }
  /** What is left of it on one side of a test for `null`. */
  #only(cases: Cases, isNull: boolean): Cases {
    const { facts, sums } = this.#here;
    const left = (fact: Fact): Fact => (isNull ? facts.onlyNull(fact) : facts.withoutNull(fact));
    return sums.each(cases, ({ fact, put }) => ({ fact: left(fact), put: left(put) }));
  }
  /** Leaves out the values of which the script stopped at this line. */
  keeps(variable: Variable, isKept: (fact: Fact) => boolean): void {
    const here = this.#here;
    const own = this.at(variable);
    const cases = here.sums.each(own.cases, ({ fact }) => (isKept(fact) ? {} : null));
    if (cases !== own.cases) here.now.top.entries.set(variable, { ...own, cases });
  }
  /** What is left on one side of a test of what a call gave for a parameter with a written type. */
  narrowsPassed(variable: Variable, isNull: boolean): void {
    const { now, values } = this.#here;
    const own = this.at(variable);
    if (own.passed === null) return;
    const passed = isNull ? values.onlyNull(own.passed) : values.withoutNull(own.passed);
    now.top.entries.set(variable, { ...own, passed });
  }

  // Where ways meet.
  /** `last` is the last step before what follows them, and `by` when what they left differently came to stand there. */
  meet(ways: Ways, last: number, by: Time): void {
    const { now, choices, blocks } = this.#here;
    const [first, second] = ways;
    this.#here.looks(first.top.size + second.top.size);
    this.#meetEntries(ways, by);
    blocks.meet(ways, last);
    this.#meetFindings(ways);
    now.stop = Math.max(first.stop, second.stop);
    now.runs = Math.max(first.runs, second.runs);
    now.chosen = choices.common(first.chosen, second.chosen);
    now.leftOut = choices.common(first.leftOut, second.leftOut);
    now.isSure = first.isSure || second.isSure;
    now.reachesEnd = first.reachesEnd || second.reachesEnd;
    now.isTaken = first.isTaken || second.isTaken;
  }
  #meetEntries(ways: Ways, by: Time): void {
    const here = this.#here;
    const { now } = here;
    const [first, second] = ways;
    const all = new Set([...first.top.entries.keys(), ...second.top.entries.keys()]);
    here.charge(all.size);
    for (const variable of all) now.top.entries.set(variable, this.#ofBoth(ways, variable, by));
  }
  #ofBoth([first, second]: Ways, variable: Variable, by: Time): Entry {
    const here = this.#here;
    const { now, choices } = here;
    const [a, b] = [first, second].map((way) => here.in(way, () => this.known(variable)));
    const isOne = a!.source === b!.source;
    const after = ({ cases }: Entry, way: Moment): readonly Case[] =>
      isOne ? cases.all : this.#with(cases, choices.since(way.chosen, now.chosen));
    const cases = [...after(a!, first), ...after(b!, second)];
    const source = isOne ? a!.source : choices.held(variable, by);
    return { ...this.either(a!, b!, cases), source, at: Math.max(first.stop, second.stop) };
  }
  #with({ all }: Cases, when: When): readonly Case[] {
    return all.flatMap((one) => {
      const both = this.#here.choices.both(one.when, when);
      return both === null ? [] : [{ ...one, when: both }];
    });
  }
  /** What stands there by one of two ways. */
  either(a: Entry, b: Entry, cases: readonly Case[]): Pick<Entry, "cases" | "passed"> {
    const { values, sums } = this.#here;
    const isKnown = a.passed !== null || b.passed !== null;
    const passed = isKnown
      ? values.join(a.passed ?? a.cases.fact.now, b.passed ?? b.cases.fact.now)
      : null;
    return { cases: sums.of(cases), passed };
  }
  /** Behind both, a choice is known that both took the same way. */
  #meetFindings([first, second]: Ways): void {
    const { top } = this.#here.now;
    for (const choice of new Set([...first.top.findings.keys(), ...second.top.findings.keys()])) {
      const [a, b] = [first, second].map((way) => way.top.finding(choice) ?? null);
      const both = a === b ? a! : null;
      if (both !== null || (top.finding(choice) ?? null) !== null) top.findings.set(choice, both);
    }
  }
}
