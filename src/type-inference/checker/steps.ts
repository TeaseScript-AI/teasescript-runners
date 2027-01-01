/** What each kind of step but a call does with the values that it takes: what it gives, and what it puts where. */
import type { Case, Cases } from "./cases.js";
import { MADE_ONE, type Source } from "./choices.js";
import type { Deciding } from "./deciding.js";
import type { Fact } from "./facts.js";
import { formOf } from "./forms.js";
import type { Call, Each, Literal, Part, Read, Return, Step, Text, Variable } from "./graph.js";
import type { Here } from "./here.js";
import { ENDED, SHUT } from "./moments.js";
import type { Placing } from "./placing.js";
import { afterStop, atStop } from "./times.js";
import { isNoValue, ITEM, sizeOf } from "./values.js";

export class Steps {
  readonly #here: Here;
  readonly #deciding: Deciding;
  readonly #placing: Placing;
  /** Goes out of the body. */
  readonly #leave: (step: Return) => void;

  constructor(here: Here, deciding: Deciding, placing: Placing, leave: (step: Return) => void) {
    this.#here = here;
    this.#deciding = deciding;
    this.#placing = placing;
    this.#leave = leave;
  }

  /** Comes to a step with what it takes. Tells whether the way goes on to do it: not where something of that never comes. */
  comesTo(step: Step): boolean {
    const here = this.#here;
    here.charge(1);
    here.passes(step);
    for (const each of formOf(step).takes(step)) {
      if (here.facts.arrives(here.given(each).fact)) continue;
      here.waits();
      if (here.goesOn) here.givesNothing(each);
    }
    return here.goesOn;
  }
  take(step: Exclude<Step, Call>): void {
    const here = this.#here;
    if (!this.comesTo(step)) return;
    if (this.#stopsAll(step)) {
      if (!here.stops()) return;
      this.#behind(step);
    } else this.#do(step);
    if (!here.goesOn) return;
    const form = formOf(step);
    if (form.letsOthersRun(step)) {
      here.now.stop = atStop(step);
      here.blocks.mayRunAtStop();
    }
    if (form.endsWay) here.now.runs = ENDED;
  }
  /** Whether nothing that comes is what the line asks: then no play goes on from here. */
  #stopsAll(step: Step): boolean {
    const { facts, values, pass } = this.#here;
    return formOf(step)
      .uses(step)
      .some(({ of, needs }) => {
        const { fact } = this.#here.given(of);
        if (values.real(fact.now) === values.none) return false;
        const { is } = pass.asking.held(fact, needs);
        return is === "never" || (needs === "values to show" && facts.isEmpty(fact));
      });
  }
  /** What a step gives behind the stop that it is. */
  #behind(step: Step): void {
    const here = this.#here;
    const { sums, facts, values } = here;
    if (step.kind === "text") here.give(step, sums.one(facts.plain(values.string)));
    else if (step.kind === "condition") here.givesNothing(step.value);
    else if (step.kind === "each") this.#takesItem(step, sums.one(facts.failed));
    else if (step.kind === "part" || step.kind === "ask") here.givesNothing(step);
  }

  #do(step: Exclude<Step, Call>): void {
    const here = this.#here;
    const { facts, values, sums, choices } = here;
    switch (step.kind) {
      case "literal":
        this.#literal(step);
        break;
      case "text":
        this.#text(step);
        break;
      case "read":
        this.#read(step);
        break;
      case "host":
        here.give(step, sums.one(facts.plain(values.outside)));
        break;
      case "ask": {
        const either = sums.one(facts.plain(values.boolean));
        here.give(step, this.#deciding.split(either, choices.given(step)));
        break;
      }
      case "compare":
        this.#pair(step, this.#deciding.compare(step));
        break;
      case "sum":
        this.#pair(step, this.#deciding.sum(step));
        break;
      case "nullTest":
        this.#deciding.nullTest(step);
        break;
      case "part":
        this.#part(step);
        break;
      case "list": {
        const items = this.#placing.items(step);
        if (items === null) break;
        const list = values.list(items.now, sizeOf(step.cells.length));
        here.give(step, sums.one(facts.of(list, values.list(items.may))));
        break;
      }
      case "store":
        this.#placing.store(step, here.given(step.value));
        break;
      case "each":
        this.#each(step);
        break;
      case "show": {
        const block = here.pass.shown(step, here);
        here.notes.runsKind(step, block);
        here.blocks.shows(block, afterStop(step), "itself");
        break;
      }
      case "return":
        this.#leave(step);
        break;
      case "say":
      case "wait":
      case "condition":
      case "count":
      case "exit":
        break;
      default:
        step satisfies never;
    }
  }

  #literal(step: Literal): void {
    const { facts, sums, choices } = this.#here;
    const { value, isDecimal } = step;
    const cases = sums.one(facts.ofLiteral(value, isDecimal), value ?? undefined);
    this.#here.give(step, cases, choices.written(value));
  }
  /** Two values that an operator takes together. Where no two of them go together the script stops. */
  #pair(step: Extract<Step, { kind: "compare" | "sum" }>, cases: Cases): void {
    const source = this.#deciding.madeOf(step, step.operator, step.left, step.right);
    if (cases.all.length > 0) this.#here.give(step, cases, source);
    else if (this.#here.stops()) this.#here.givesNothing(step);
  }
  /** Of a list a text shows another item each time. */
  #text(step: Text): void {
    const here = this.#here;
    const { values } = here;
    const mayDraw = step.shown.some((each) => {
      const { now } = here.given(each).fact;
      return values.lists(now) !== values.none || values.openIn(now) !== null;
    });
    const words = step.parts.map((part) => (typeof part === "string" ? part : null));
    const source = mayDraw
      ? here.choices.given(step)
      : this.#deciding.madeOf(step, JSON.stringify(words), ...step.shown);
    here.give(step, this.#deciding.text(step), source);
  }
  #read(step: Read): void {
    const { variable } = step;
    const here = this.#here;
    const { facts, values } = here;
    if (!this.#placing.finds(step, variable)) return;
    const { cases, source } = here.stands.known(variable);
    const read = here.sums.each(this.#seenFrom(variable, cases), ({ fact }) => {
      // (what a list held before counts for a copy of a list only)
      const isWhole = variable.written !== null || values.lists(fact.now) !== values.none;
      const may = isWhole ? fact.may : values.only(fact.may, ({ kind }) => kind !== "list");
      const own = isWhole ? fact : facts.of(fact.now, may);
      return { fact: own, from: "put", put: own };
    });
    here.give(step, this.#deciding.split(this.#withKindOf(step, read), source), source);
  }
  /**
   * In a circle of places a read gives the settled kind of its place along, also where only `null` stands there now: what takes
   * its value from there round the circle is of one kind with it (205290 on #9472, ADR 0021 rule 1.3).
   */
  #withKindOf(step: Read, read: Cases): Cases {
    const { variable } = step;
    const { pass, kind, facts, values, sums } = this.#here;
    const { circleOf } = pass.tools.levels;
    const circle = variable.written === null ? circleOf(variable) : null;
    if (circle === null || circleOf(step) !== circle) return read;
    const kinds = pass.types.kindsOfVariable(variable, kind);
    return sums.each(read, ({ fact }) => {
      if (facts.hasOther(fact)) return {};
      const own = facts.of(fact.now, values.join(fact.may, kinds));
      return { fact: own, put: own };
    });
  }
  /** A default finds in a variable from outside anything that is ever put there, in a list that surely has items any of those. */
  #seenFrom(variable: Variable, cases: Cases): Cases {
    const { isInDefault, kind, pass, sums, facts, values } = this.#here;
    const isUntouched =
      variable.owner !== kind.body && cases.all.every(({ from }) => from === "kept");
    if (!isInDefault || !isUntouched) return cases;
    const ever = pass.everIn(variable, kind);
    if (!facts.arrives(ever.fact)) return cases;
    const { now, may } = ever.fact;
    const isFilled = facts.arrives(cases.fact) && facts.hasItems(cases.fact);
    return isFilled ? sums.one(facts.of(values.withItems(now), may)) : ever;
  }
  /**
   * An item may not be there, but for the first one of a list with items. A test counts that as `null` (ADR 0021 rule 4.6;
   * owner decision 47). Anywhere else the Tease stops at the read, and behind an empty list the type of the item goes on.
   */
  #part(step: Part): void {
    const here = this.#here;
    const { facts, sums, choices } = here;
    const of = here.given(step.of);
    const { all: indexes } = here.given(step.index);
    // (a calculated index is read anew each time: V30 §13)
    const source = isPlainIndex(step.index)
      ? this.#deciding.madeOf(step, "[]", step.of, step.index)
      : choices.given(step);
    const isFirst = indexes.every(({ is }) => is === 0);
    const isKnown = indexes.every(({ is }) => is !== undefined);
    const cases = sums.each(of, ({ fact, when }): Partial<Case> => {
      const item = facts.part(fact, ITEM);
      if (fact.now.arms.every(isNoValue)) return { fact: item, is: undefined, put: item };
      const isThere = isFirst && facts.hasItems(fact);
      // (of a list whose items a solve holds back nobody says that one is not there)
      const isBack = !facts.arrives(item) && facts.hasItems(fact);
      const mayMiss = step.isTested && !isThere && !isBack;
      const own = mayMiss ? facts.join(item, facts.null) : item;
      // (where nobody knows which item it is, no test of it surely goes either way)
      const isUnsure = mayMiss && !isKnown && facts.arrives(item);
      const way = isUnsure ? choices.losing(when, MADE_ONE) : when;
      return { fact: own, is: undefined, put: own, when: way };
    });
    if (cases.all.length > 0 || !facts.holdsNoItem(of.fact)) {
      here.give(step, this.#deciding.split(this.#tested(cases, source), source), source);
      return;
    }
    if (here.stops()) here.give(step, this.#asIfThere(of.fact), source);
  }
  #asIfThere(list: Fact): Cases {
    const { facts, sums } = this.#here;
    const item = facts.plain(facts.part(list, ITEM).may);
    return sums.one(facts.arrives(item) ? item : facts.failed);
  }
  /** What an earlier test of the same item found. */
  #tested(cases: Cases, source: Source): Cases {
    const { facts, sums, choices } = this.#here;
    const isNull = this.#here.took(choices.isNull(source));
    if (isNull === null) return cases;
    if (isNull) return sums.one(facts.null);
    return sums.each(cases, ({ fact }): Partial<Case> => {
      const own = facts.withoutNull(fact);
      return { fact: own, put: own };
    });
  }
  /** Over a list that has nothing in it no round goes: what would be done with its items is code that cannot run. */
  #each(step: Each): void {
    const here = this.#here;
    const { facts, sums } = here;
    const of = here.given(step.of);
    const items = sums.each(of, ({ fact }) => {
      const own = facts.part(fact, ITEM);
      return { fact: own, is: undefined, put: own };
    });
    const isNothing = items.all.length === 0;
    // (of a list whose items a solve holds back nobody says that it has none)
    if (isNothing && facts.holdsNoItem(of.fact)) here.close(SHUT);
    else if (isNothing) here.waits();
    if (!here.goesOn) return;
    this.#takesItem(step, isNothing ? this.#asIfThere(of.fact) : items);
  }
  #takesItem(step: Each, item: Cases): void {
    this.#here.give(step, item);
    this.#placing.store(step, this.#here.given(step));
  }
}

/** A place that each read takes again: written out, sums of literals too, or in a variable. */
const isPlainIndex = (index: Step): boolean => index.kind === "read" || isWrittenOut(index);
function isWrittenOut(step: Step): boolean {
  const parts = [step];
  for (const part of parts)
    if (part.kind === "sum") parts.push(part.left, part.right);
    else if (part.kind !== "literal") return false;
  return true;
}
