/** What goes into the places that take a value, whether it fits there, and what goes on from them. */
import { type Case, type Cases, type Given, truthOf } from "./cases.js";
import { other } from "./choices.js";
import type { Fact } from "./facts.js";
import { into } from "./fitting.js";
import type { Call, Each, List, Parameter, Return, Step, Store, Variable } from "./graph.js";
import { held } from "./held.js";
import type { Here } from "./here.js";
import type { Kind } from "./kinds.js";
import { apartIn } from "./returns.js";
import type { Arg } from "./starts.js";
import { takerOfDefault, takersOf } from "./takers.js";
import type { Takes } from "./types.js";
import type { Value } from "./values.js";

export class Placing {
  readonly #here: Here;

  constructor(here: Here) {
    this.#here = here;
  }

  /**
   * Of what does not fit nothing goes on. Where nothing fits the script stops, and behind that a value of the type goes on, so
   * that one mistake gives one message (ADR 0021 rule 1.1). Null where no way goes on. `from` is what gives the value.
   */
  #put(from: Step | null, isWritten: boolean, takes: Takes, given: Given): Cases | null {
    const here = this.#here;
    const { values, facts, sums, pass } = here;
    const { type, meant, open } = takes;
    if (type === values.unknown && open === null) return given;
    /** In a place with a written type a copy may hold any kind of a union, with the items that it names. */
    const goneIn = (goesOn: Value, may: Value): Pick<Case, "fact" | "put"> => {
      const fact = isWritten
        ? facts.of(goesOn, values.join(facts.typeOf(goesOn), pass.types.named(type, goesOn)))
        : facts.of(goesOn, into(values, may, type));
      return { fact, put: fact };
    };
    let cases: Cases;
    if (isWritten && from?.kind === "list") {
      const { value } = held(facts, from, given.fact, type, true, (step) => here.given(step).fact);
      cases = sums.one(goneIn(value, value).fact);
    } else cases = sums.each(given, ({ fact }) => goneIn(into(values, fact.now, type), fact.may));
    if (cases.all.length === 0) {
      if (!here.stops()) return null;
      const own = facts.hasItems(given.fact) ? values.withItems(meant) : meant;
      return sums.one(goneIn(own, own).fact);
    }
    if (from !== null && from.kind !== "list") this.#leavesOut(from, type, given);
    // (the value of the kind that is not decided yet is held back, and the way goes on: ADR 0033, "Which store decides")
    return open === null
      ? cases
      : sums.each(cases, ({ fact: { now, may } }) => {
          const fact = facts.of(values.withoutKinds(now, open), values.withoutKinds(may, open));
          return { fact, put: fact };
        });
  }
  /**
   * Behind a store that only some values pass, the variable that they were read from holds one of those, and the way has the
   * choices by which they came.
   */
  #leavesOut(from: Step, type: Value, given: Given): void {
    const here = this.#here;
    const { values, choices, facts, now } = here;
    const passes = (fact: Fact): boolean => into(values, fact.now, type) !== values.none;
    const kept = given.all.filter(({ fact }) => passes(fact));
    if (kept.length === given.all.length) return;
    const common = kept.map(({ when }) => when).reduce((a, b) => choices.common(a, b));
    for (const taken of common.all) here.finds(taken);
    now.chosen = choices.both(now.chosen, common) ?? now.chosen;
    const isNull = choices.isNull(given.source);
    if (kept.every(({ fact }) => !facts.hasOther(fact))) here.finds(isNull);
    if (kept.every(({ fact }) => !facts.hasNull(fact)) && facts.hasNull(given.fact))
      here.finds(other(isNull));
    if (from.kind === "read") here.stands.keeps(from.variable, passes);
  }
  #cut(given: Given, levels: number): Given {
    if (levels === Infinity) return given;
    const { facts, sums } = this.#here;
    const cases = sums.each(given, ({ fact, put }) => ({
      fact: facts.cut(fact, levels),
      put: facts.cut(put, levels),
    }));
    return { ...cases, source: given.source };
  }
  /**
   * A line that reads or stores into a variable whose `let` has not run stops the script (V30 §29). Tells whether a way goes
   * on; where one finds it made, it is made from there on.
   */
  finds(step: Step, variable: Variable): boolean {
    const here = this.#here;
    const { values, stands, notes, sums, facts } = here;
    const { cases, source } = stands.known(variable);
    if (!values.has(cases.fact.now, "unmade")) return true;
    const isMade = (fact: Fact): boolean =>
      !values.has(fact.now, "unmade") || fact.now.arms.length > 1;
    const some = cases.all.some(({ fact }) => isMade(fact));
    notes.unmade.set(step, some || notes.unmade.get(step) === true);
    if (some) {
      const made = (fact: Fact): Fact =>
        facts.of(
          values.only(fact.now, ({ kind }) => kind !== "unmade"),
          values.only(fact.may, ({ kind }) => kind !== "unmade"),
        );
      const left = sums.each(cases, ({ fact, put }) => ({ fact: made(fact), put: made(put) }));
      stands.hold(variable, left, source);
      return true;
    }
    if (!here.stops()) return false;
    stands.hold(variable, sums.one(facts.failed), source);
    return true;
  }

  /** A line that stores, or the next item that goes into the variable of a `for`. */
  store(step: Store | Each, given: Given): void {
    const here = this.#here;
    const { kind, pass, stands } = here;
    const { variable } = step;
    const isFirst = step.kind === "each" || step.isDeclaration;
    if (!isFirst && !this.finds(step, variable)) return;
    const levels = pass.tools.levels.ofVariable(variable);
    const from = step.kind === "store" ? step.value : step;
    const isWritten = variable.written !== null;
    const known = isWritten ? given : this.#cut(given, levels);
    const put = this.#put(from, isWritten, pass.types.intoVariable(variable, kind), known);
    if (put === null) return;
    const goes = this.#cut({ ...put, source: given.source }, levels);
    const cases =
      isFirst || isWritten ? goes : this.#over(stands.known(variable).cases, goes, levels);
    stands.hold(variable, cases, given.source);
    if (pass.choosing.foundIn(variable, kind) === null) pass.puts(variable, goes, here);
  }
  /** An empty list carries what the variable had on its own way (V30 §12): each value over each that stood there. */
  #over(before: Cases, goes: Cases, levels: number): Cases {
    const { facts, sums, choices } = this.#here;
    const carried = (own: Fact, under: Fact): Fact => facts.cut(facts.carrying(own, under), levels);
    const isPlain = goes.all.every(({ fact }) =>
      before.all.every((under) => carried(fact, under.fact) === fact),
    );
    if (isPlain) return goes;
    return sums.of(
      goes.all.flatMap((one) =>
        before.all.flatMap((under): Case[] => {
          const when = choices.both(one.when, under.when);
          if (when === null) return [];
          const fact = carried(one.fact, under.fact);
          return [{ ...one, fact, put: carried(one.put, under.put), when }];
        }),
      ),
    );
  }

  /** What the items of a literal are together, once they have one type (ADR 0021 rule 1.3), or null where no way goes on. */
  items(list: List): Fact | null {
    const { facts, values, kind, pass } = this.#here;
    const cells = list.cells.map((cell) => this.#here.given(cell));
    const all = facts.sum(cells.map(({ fact }) => fact));
    if (takersOf(list).length < 2 || values.isPlain(all.may)) return all;
    const taking = pass.types.intoList(list, kind);
    const puts = cells.map((cell, i) => this.#put(list.cells[i]!, false, taking, cell));
    return puts.includes(null) ? null : facts.sum(puts.map((put) => put!.fact));
  }
  /** What the arguments of a call bring into the parameters of the kind that it runs, or null where no way goes on. */
  arguments(step: Call, target: Kind): readonly (Arg | null)[] | null {
    const here = this.#here;
    const { pass, sums, facts, choices, values, now } = here;
    const { levels } = pass.tools;
    const puts = step.callee.parameters.map(({ index, variable }): Given | null | "ends" => {
      const from = step.args[index];
      if (from === undefined) return null;
      const given = here.given(from);
      const isWritten = variable.written !== null;
      const known = isWritten ? given : this.#cut(given, levels.ofArgument(step, from));
      // (a parameter without a type that no line stores into takes whatever comes: V30 §11)
      if (!isWritten && variable.stores.length === 0) return known;
      const put = this.#put(from, isWritten, pass.types.intoVariable(variable, target), known);
      return put === null ? "ends" : { ...put, source: given.source };
    });
    if (puts.includes("ends")) return null;
    return puts.map((put, index): Arg | null => {
      if (put === null || put === "ends") return null;
      const given = here.given(step.args[index]!);
      const { written } = step.callee.parameters[index]!.variable;
      const came = { fact: given.fact, sure: now.isSure ? sums.sure(given).may : values.none };
      const possible = put.all.filter(({ when }) => here.isPossible(when));
      // (in its body it holds what is written, whatever this call passes: V30 §11)
      const type = written === null ? null : pass.types.ofWrittenType(written);
      const cases = sums.of(
        possible.map(({ fact, is, when }) => ({
          fact: type ?? fact,
          is: truthOf(is),
          when: choices.when([], when.lost),
          from: "kept" as const,
          put: facts.none,
        })),
        put.degree,
      );
      const passed = type === null ? null : values.sum(possible.map(({ fact }) => fact.now));
      return { cases, passed, came };
    });
  }

  /** What a parameter holds when the body begins. */
  begin({ variable }: Parameter, { cases, passed, came }: Arg): void {
    const here = this.#here;
    const { pass, kind, sums, facts } = here;
    here.stands.begins(variable, cases, passed);
    if (came !== null) here.notes.began.set(variable, came);
    // (a block finds what the lines of the function store there, and the value of which nobody knows the kind only where none
    // does: ADR 0033, "Code that cannot run", rule 5)
    const found = pass.choosing.foundIn(variable, kind);
    if (found !== null) pass.puts(variable, sums.one(facts.plain(found), undefined, "kept"), here);
    else if (came !== null || variable.stores.length === 0) pass.puts(variable, cases, here);
  }
  /** Holds a default against the type that is written beside it, or that the stores of the body gave the parameter. */
  default(parameter: Parameter, given: Given): Arg | null {
    const { pass, kind, sums, values, now } = this.#here;
    const { variable } = parameter;
    const { written } = variable;
    const came = { fact: given.fact, sure: now.isSure ? sums.sure(given).may : values.none };
    const taking = pass.types.intoVariable(variable, kind);
    const put =
      takerOfDefault(parameter) === null
        ? given
        : this.#put(parameter.fallback!.value, written !== null, taking, given);
    if (put === null) return null;
    const type = written === null ? null : pass.types.ofWrittenType(written);
    const cases = type === null ? put : sums.each(put, () => ({ fact: type, put: type }));
    return { cases, passed: type === null ? null : put.fact.now, came };
  }

  /** What a function gives at a `return`, or at its last line, or null where no way goes on. */
  result(step: Return | null, given: Given): Cases | null {
    const here = this.#here;
    const { pass, kind, now, notes, sums, values } = here;
    const { body } = kind;
    const levels = pass.tools.levels.ofResult(body);
    const isWritten = body.writtenResult !== null;
    const known = isWritten ? given : this.#cut(given, levels);
    const apart = apartIn(here, now.chosen, now.leftOut);
    const sure = now.isSure ? sums.sure(given).may : values.none;
    notes.gives(step, { fact: known.fact, sure, apart });
    const taking = pass.types.intoResult(kind, apart, known.fact.now);
    const put = this.#put(step?.value ?? null, isWritten, taking, known);
    return put === null ? null : this.#cut({ ...put, source: given.source }, levels);
  }
}
