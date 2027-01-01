/**
 * What a caller has of a call that came back. A choice about something that the caller had becomes a choice of the caller; of
 * one that was made inside it knows only that this call came back this way.
 */
import { type Case, type Cases, truthOf } from "./cases.js";
import { LEFT_OUT, other, type Source, type Taken, type When } from "./choices.js";
import type { Exit } from "./exits.js";
import type { Fact } from "./facts.js";
import type { Call, Variable } from "./graph.js";
import type { Here } from "./here.js";
import type { Kind } from "./kinds.js";
import type { Entry } from "./moments.js";
import { calculated, isOperator } from "./operators.js";
import { afterStop, atStop, beforeStop, cameBack, LONG_AGO } from "./times.js";

export class ComingBack {
  readonly #here: Here;
  readonly #step: Call;
  readonly #target: Kind;
  readonly #left: Exit;
  /** Whether the call may lead to itself again: then what is chosen in it would get another name on each turn. */
  readonly #isRound: boolean;
  readonly #whens = new Map<When, When | null>();

  constructor(here: Here, step: Call, target: Kind, left: Exit) {
    this.#here = here;
    this.#step = step;
    this.#target = target;
    this.#left = left;
    this.#isRound = here.pass.tools.levels.isRound(step.body, step.callee);
  }

  /** Brings what it left into what stands here, and gives what it returned. */
  follow(): Cases {
    const here = this.#here;
    const { now, choices } = here;
    const left = this.#left;
    const result = left.result.all.flatMap((one): Case[] => {
      const when = this.#when(one.when);
      return when === null ? [] : [{ ...one, is: this.#is(one), when, from: "put", put: one.fact }];
    });
    const surely = this.#when(left.when);
    // (each asks what stood there before the call)
    const entries = [...left.puts].map(
      ([variable, cases]) => [variable, this.#entry(variable, cases)] as const,
    );
    here.charge(entries.length + left.shows.size);
    if (left.waits) {
      now.stop = atStop(this.#step);
      here.blocks.mayRunAtStop();
    }
    for (const [variable, entry] of entries) {
      const at = left.open.has(variable) ? beforeStop(this.#step) : now.stop;
      now.top.entries.set(variable, { ...entry, at });
    }
    for (const [block, hasMet] of left.shows)
      here.blocks.shows(block, hasMet ? beforeStop(this.#step) : afterStop(this.#step), "a call");
    if (surely !== null) {
      for (const taken of surely.all) here.finds(taken);
      now.chosen = choices.both(now.chosen, surely) ?? now.chosen;
    }
    return here.sums.of(result, left.result.degree);
  }
  /** What stands in a variable that the call put something into, or of which it learned whether it is `null`. */
  #entry(variable: Variable, left: Cases): Omit<Entry, "at"> {
    const { facts, choices, sums, stands } = this.#here;
    const before = stands.known(variable);
    const stood = before.cases.all;
    const isListed = variable.written === null;
    const all: Case[] = [];
    for (const each of left.all) {
      const one = { ...each, is: this.#is(each) };
      const when = this.#when(one.when);
      if (when === null) continue;
      const isKept = one.from === "kept";
      const isPlain =
        !isListed || stood.every(({ fact }) => facts.carrying(one.fact, fact) === one.fact);
      if (!isKept && isPlain) {
        all.push({ ...one, put: one.fact, when });
        continue;
      }
      for (const under of stood) {
        const both = choices.both(under.when, when);
        if (both === null) continue;
        const over = (fact: Fact): Fact =>
          isKept ? facts.asNull(fact, one.fact) : facts.carrying(one.fact, fact);
        const [fact, put] = [over(under.fact), over(under.put)];
        all.push({ ...(isKept ? under : one), fact, put, when: both });
      }
    }
    const isKept = left.all.length > 0 && left.all.every(({ from }) => from === "kept");
    return {
      cases: sums.of(all, left.degree),
      source: isKept ? before.source : choices.held(variable, cameBack(this.#step)),
      passed: isKept ? before.passed : null,
    };
  }

  // Choices, in the words of the caller.
  /** A call that may lead to itself again could give another number or text on each turn. */
  #is({ is }: Case): Case["is"] {
    return this.#isRound ? truthOf(is) : is;
  }
  /** What was chosen on a way through the call, or null where this caller knows that it did not go that way. */
  #when(when: When): When | null {
    let own = this.#whens.get(when);
    if (own === undefined) this.#whens.set(when, (own = this.#carried(when)));
    return own;
  }
  #carried({ all, lost }: When): When | null {
    const { choices } = this.#here;
    let sum: When | null = choices.when([], lost);
    for (const taken of all) {
      const own = this.#taken(taken);
      if (own === false) return null;
      if (own === null) sum = choices.losing(sum, LEFT_OUT);
      else if (own !== true) sum = choices.both(sum, choices.when([own]));
      if (sum === null) return null;
    }
    return sum;
  }
  /** The same choice here, whether it went that way where that is known, or null where it has no name here. */
  #taken(taken: Taken): Taken | boolean | null {
    const here = this.#here;
    const { choices } = here;
    const { asks, of } = choices.of(taken);
    const isFirst = (taken & 1) === 0;
    const source = this.#source(of);
    if (source === null) {
      if (this.#isRound) return null;
      return choices.isTrue(choices.inside(this.#step, taken >> 1)) + (taken & 1);
    }
    const known = asks === "null" ? this.#isNull(of, source) : isTrue(source);
    if (known !== null) return known === isFirst;
    const own = asks === "null" ? choices.isNull(source) : choices.isTrue(source);
    const same = isFirst ? own : other(own);
    return here.took(same) ?? same;
  }
  #isNull(inside: Source, { is }: Source): boolean | null {
    if (is.kind === "written") return is.value === null;
    const fact = this.#factOf(inside);
    if (fact === null || !this.#here.facts.arrives(fact)) return null;
    const { facts } = this.#here;
    if (!facts.hasNull(fact)) return false;
    return facts.hasOther(fact) ? null : true;
  }
  /** Which value of the caller it is that the call asked about, or null for one that came to be inside. */
  // DEPTH: a value is made in at most `MOST_OPERATIONS` operations.
  #source({ is }: Source): Source | null {
    const { choices, stands } = this.#here;
    if (is.kind === "written") return choices.written(is.value);
    if (is.kind === "held") {
      if (is.by !== LONG_AGO) return null;
      const { variable } = is;
      if (variable.owner !== this.#target.body) return stands.known(variable).source;
      const arg = this.#step.args[variable.parameter?.index ?? -1];
      return arg === undefined ? null : this.#here.given(arg).source;
    }
    if (is.kind !== "made" || this.#isRound) return null;
    const of = is.of.map((each) => this.#source(each));
    return of.includes(null)
      ? null
      : choices.made(
          is.how,
          of.filter((each) => each !== null),
        );
  }
  #factOf({ is }: Source): Fact | null {
    if (is.kind !== "held") return null;
    if (is.variable.owner !== this.#target.body)
      return this.#here.stands.known(is.variable).cases.fact;
    const arg = this.#step.args[is.variable.parameter?.index ?? -1];
    return arg === undefined ? null : this.#here.given(arg).fact;
  }
}
/** What is said of values that are written out is known. */
function isTrue({ is }: Source): boolean | null {
  if (is.kind === "written") return is.value === true;
  if (is.kind !== "made") return null;
  const [a, b, ...others] = is.of.map((each) =>
    each.is.kind === "written" ? each.is.value : undefined,
  );
  if (a === undefined || b === undefined || others.length > 0 || !isOperator(is.how)) return null;
  const known = calculated(is.how, a, b);
  return typeof known === "boolean" ? known : null;
}
