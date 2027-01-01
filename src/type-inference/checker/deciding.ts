/** What decides which way the script goes: a value that is true or false, by whichever ways it came to be that. */
import type { Case, Cases, Given } from "./cases.js";
import { other, type Source, type Taken } from "./choices.js";
import type { Compare, NullTest, Side, Statement, Step, Sum, Test, Text } from "./graph.js";
import type { Here } from "./here.js";
import { COMES, DEAD, SHUT } from "./moments.js";
import { calculated, resultOf } from "./operators.js";
import { passedFor } from "./returns.js";
import { supposed } from "./times.js";
import { isNoValue, saysKind } from "./values.js";

export class Deciding {
  readonly #here: Here;

  constructor(here: Here) {
    this.#here = here;
  }

  /** Where nobody knows whether a value is true or false, it is either, by a choice of its own. */
  split(cases: Cases, source: Source): Cases {
    const { values, choices, sums } = this.#here;
    const isOpen = ({ fact, is }: Case): boolean => is === undefined && fact.now === values.boolean;
    if (!cases.all.some(isOpen)) return cases;
    const isTrue = choices.isTrue(source);
    const all: Case[] = [];
    for (const one of cases.all) {
      if (!isOpen(one)) all.push(one);
      else
        for (const is of [true, false]) {
          const taken = choices.when([is ? isTrue : other(isTrue)]);
          const when = choices.both(one.when, taken);
          if (when !== null) all.push({ ...one, is, when });
        }
    }
    return sums.of(all);
  }
  /** What two values are together, for each way that brings both and on which they go together. */
  #pairs(left: Cases, right: Cases, make: (a: Case, b: Case) => Omit<Case, "when"> | null): Cases {
    const { choices, sums, facts } = this.#here;
    const all: Case[] = [];
    for (const a of left.all)
      for (const b of right.all) {
        const when = choices.both(a.when, b.when);
        if (when === null) continue;
        const isNothing = [a, b].some(({ fact }) => fact.now.arms.every(isNoValue));
        const own = isNothing
          ? { fact: facts.failed, is: undefined, from: "put" as const, put: facts.failed }
          : make(a, b);
        if (own !== null) all.push({ ...own, when });
      }
    return sums.of(all);
  }
  /** A text that shows known texts is known too, as their sum would be. */
  text({ parts, shown }: Text): Cases {
    const here = this.#here;
    const { facts, values, sums } = here;
    const fact = facts.plain(values.string);
    const given = shown.map((each) => here.given(each).all);
    if (!given.every((all) => all.every(({ is }) => typeof is === "string"))) return sums.one(fact);
    return parts.reduce<Cases>(
      (before, part) =>
        this.#pairs(
          before,
          typeof part === "string" ? sums.one(fact, part) : here.given(part),
          (a, b) => ({ fact, is: calculated("+", a.is, b.is), from: "put", put: fact }),
        ),
      sums.one(fact, ""),
    );
  }
  /** Which is before the other is known where both values are; else it is a choice. None is left where no two go together. */
  compare(step: Compare): Cases {
    const { facts, values } = this.#here;
    const fact = facts.plain(values.boolean);
    const cases = this.#pairs(this.#here.given(step.left), this.#here.given(step.right), (a, b) => {
      if (resultOf(values, "+", a.fact.now, b.fact.now) === values.none) return null;
      const known = calculated(step.operator, a.is, b.is);
      const is = typeof known === "boolean" ? known : undefined;
      return { fact, is, from: "put", put: fact };
    });
    return this.split(cases, this.madeOf(step, step.operator, step.left, step.right));
  }
  sum({ operator, left, right }: Sum): Cases {
    const { facts, values } = this.#here;
    return this.#pairs(this.#here.given(left), this.#here.given(right), (a, b) => {
      const is = calculated(operator, a.is, b.is);
      const now =
        is === undefined || typeof is === "boolean"
          ? resultOf(values, operator, a.fact.now, b.fact.now)
          : facts.ofLiteral(is, false).now;
      if (now === values.none) return null;
      const may = resultOf(values, operator, a.fact.may, b.fact.may);
      const fact = facts.of(now, values.join(may, now));
      return { fact, is, from: "put", put: fact };
    });
  }
  /** The same of the same values gives the same again. */
  madeOf(step: Step, how: string, ...of: readonly Step[]): Source {
    const { choices } = this.#here;
    const sources = of.map((each) => this.#here.given(each).source);
    return choices.made(how, sources) ?? choices.given(step);
  }
  nullTest(step: NullTest): void {
    const { facts, values, choices, sums } = this.#here;
    const { all, source: of } = this.#here.given(step.of);
    const asksNull = step.operator === "==";
    const source = choices.tested(of, asksNull) ?? choices.given(step);
    const isNull = choices.isNull(of);
    const fact = facts.plain(values.boolean);
    const cases = all.flatMap((one): Case[] => {
      const real = values.real(one.fact.now);
      const failed: Case[] = one.fact.now.arms.some(isNoValue)
        ? [{ ...one, fact: facts.failed, is: undefined, from: "put", put: facts.failed }]
        : [];
      const some = values.withoutNull(real) !== values.none;
      const none = values.onlyNull(real) !== values.none;
      const way = (is: boolean, taken: number): Case[] => {
        const when = none && some ? choices.both(one.when, choices.when([taken])) : one.when;
        return when === null ? [] : [{ fact, is, when, from: "put", put: fact }];
      };
      return [
        ...failed,
        ...(none ? way(asksNull, isNull) : []),
        ...(some ? way(!asksNull, other(isNull)) : []),
      ];
    });
    this.#here.give(step, sums.of(cases), source);
  }

  /** Goes on one side of a condition, if any way takes it, and knows from there what was chosen on all that do. */
  goOn(node: Statement, condition: Step, test: Test | null, side: Side): void {
    const here = this.#here;
    const { choices, values } = here;
    const given = here.given(condition);
    const isLive = here.now.runs === COMES;
    const isFirst = side === "first";
    const isTrue = choices.isTrue(given.source);
    const own = isFirst ? isTrue : other(isTrue);
    const isByKind = test !== null && !this.#takes(test, side);
    const mayBe = ({ is, fact }: Case): boolean =>
      is === undefined
        ? values.has(fact.now, "boolean") || !fact.now.arms.every(saysKind)
        : is === isFirst;
    const ways = given.all.filter((one) => mayBe(one) && here.isPossible(one.when));
    const sides = here.notes.sidesOf(node);
    if (isByKind || ways.length === 0) {
      if (isLive && !isByKind) sides.shut.add(side);
      here.close(isByKind ? DEAD : SHUT);
      if (!here.looksAtDead) return;
      if (isByKind) this.#leavesOut(test, side);
      if (test !== null) this.#suppose(test, side);
      else this.#supposeTaken(own);
      return;
    }
    if (isLive) sides.gone.add(side);
    this.#chose(given, ways, own);
    if (test?.tested.kind === "read")
      here.stands.narrowsPassed(test.tested.variable, test.nullOn === side);
  }
  #chose(given: Given, ways: readonly Case[], own: number): void {
    const here = this.#here;
    const { choices, sums, now } = here;
    const common = ways.map(({ when }) => when).reduce((a, b) => choices.common(a, b));
    const isNothing = ways.some(({ fact }) => fact.now.arms.some(isNoValue));
    // (behind a stop nobody knows which side it is)
    const when = isNothing ? common : choices.with(common, own);
    for (const taken of when.all) here.finds(taken);
    now.chosen = choices.both(now.chosen, when) ?? now.chosen;
    if (!ways.some((way) => sums.isSure(given, way))) now.isSure = false;
  }
  /** Whether what is tested ever takes a side, by its kind. */
  #takes({ tested, nullOn }: Test, side: Side): boolean {
    const here = this.#here;
    const { facts } = here;
    const passed = tested.kind === "read" ? here.stands.known(tested.variable).passed : null;
    const fact = passed === null ? here.given(tested).fact : facts.plain(passed);
    // (it goes by what stands there, and not by what a line before this one gave for the same words)
    if (fact.now.arms.length === 0 || fact.now.arms.some(isNoValue)) return true;
    return nullOn === side ? facts.hasNull(fact) : facts.hasOther(fact);
  }
  /** A side that the kind of an argument closes: no call comes there, whatever it passes (`returns.ts`). */
  #leavesOut({ tested, nullOn }: Test, side: Side): void {
    const here = this.#here;
    const { choices, stands, now } = here;
    const { source } = tested.kind === "read" ? stands.known(tested.variable) : here.given(tested);
    if (passedFor(here, source) === here.values.none) return;
    const isNull = choices.isNull(source);
    now.leftOut = choices.with(now.leftOut, nullOn === side ? isNull : other(isNull));
  }
  /** On a side that nothing takes, a look at dead code goes on as if the condition said so. */
  #supposeTaken(own: Taken): void {
    const { choices, now } = this.#here;
    this.#here.finds(own);
    const before = choices.without(now.chosen, (taken) => taken === other(own));
    now.chosen = choices.with(before, own);
  }
  /** On a side that nothing takes, a look at dead code has the variable hold what would take it. */
  #suppose({ tested, by, nullOn }: Test, side: Side): void {
    const here = this.#here;
    const { facts, values, sums, choices, pass } = here;
    if (tested.kind === "part") {
      const isNull = choices.isNull(here.given(tested).source);
      here.finds(nullOn === side ? isNull : other(isNull));
      return;
    }
    const { variable } = tested;
    const type = values.withoutNull(pass.types.ofVariable(variable, here.kind));
    const fact =
      nullOn === side ? facts.null : facts.plain(type === values.none ? values.unknown : type);
    here.stands.hold(variable, sums.one(fact), choices.held(variable, supposed(by)));
  }
}
