/**
 * What a loop goes round by. Where a round begins stands what stood before the loop, or what a round left. A round reads only the
 * one before it, and from the third on each adds to what stood there (ADR 0033, "One solve only adds").
 */
import { type Case, type Cases, truthOf } from "./cases.js";
import type { Turn, Variable } from "./graph.js";
import type { Here } from "./here.js";
import type { Kind } from "./kinds.js";
import {
  type Entry,
  firstShown,
  Layer,
  type Moment,
  type Posted,
  type PostedTo,
  type Shown,
  shownFrom,
} from "./moments.js";
import { afterRound, goesRound, LONG_AGO, type Time } from "./times.js";

type Round = Extract<Turn, { kind: "loop" }>;
/** So many numbers or texts are followed round a loop: one from before it, and one that a round stores. */
const MOST_KNOWN = 2;
/** From this round on each adds to the ones before it. */
export const ADDS_FROM = 2;

/** What stands otherwise where a round begins than before the loop, and whether other code may run in a round. */
interface Head {
  readonly top: Layer;
  readonly waits: boolean;
}

export class Loop {
  readonly #here: Here;
  readonly #turn: Round;
  readonly #before: Moment;
  #head: Head;
  #round = 0;

  constructor(here: Here, turn: Round, before: Moment) {
    this.#here = here;
    this.#turn = turn;
    this.#before = before;
    this.#head = { top: new Layer(before.top), waits: false };
  }
  /** Where a round begins. Its last stop is one of the round before it, as soon as a round has one. */
  begin(): Moment {
    return { ...this.#before, top: new Layer(this.#head.top), stop: this.#stopOf(this.#head) };
  }
  #stopOf({ waits }: Head): Time {
    const { first, nested } = this.#turn;
    return waits ? goesRound(first, nested) : this.#before.stop;
  }

  /** Hands on what stands at the end of a round. Tells whether the next one begins with something else. */
  goesRound(last: Moment): boolean {
    const was = this.#head;
    const isAdding = this.#round >= ADDS_FROM;
    this.#round += 1;
    const from: Head = isAdding ? was : { top: new Layer(this.#before.top), waits: false };
    // (a round that ends, or goes on only as a look at code that cannot run, hands nothing on to what may)
    const next = last.runs < this.#before.runs ? from : this.#with(from, last, was);
    if (isAdding && !this.#stands(next, was, "holds"))
      throw new Error("A round of a loop says less than the one before it.");
    if (this.#stands(was, next, "is quiet")) return false;
    this.#head = next;
    return true;
  }
  #with(from: Head, last: Moment, was: Head): Head {
    const here = this.#here;
    const { first, nested } = this.#turn;
    const waits = from.waits || last.stop > this.#before.stop;
    const head: Head = { top: new Layer(this.#before.top), waits };
    head.top.add(from.top);
    const changed = here.since(this.#before.top, last.top);
    // (each variable that some round changed is looked at again: it keeps what was written down of it)
    const variables = new Set([...changed.entries.keys(), ...was.top.entries.keys()]);
    here.charge(variables.size);
    for (const variable of variables) {
      const own = from.top.entry(variable) ?? this.#stoodBefore(variable);
      const more = here.in(last, () => here.stands.known(variable));
      head.top.entries.set(variable, this.#entry(variable, own, more, this.#stopOf(head)));
    }
    const later = afterRound(first, nested);
    for (const [block, shown] of changed.blocksShown)
      head.top.shows(
        block,
        shownFrom(shown, (at) => (at <= last.stop ? LONG_AGO : later)),
      );
    const stop = this.#stopOf(head);
    for (const [to, posted] of changed.posts) {
      const own = here.blocks.since(posted, last.stop);
      const more = { ...own, since: here.facts.arrives(own.next) ? later : LONG_AGO };
      head.top.posts.set(to, this.#posted(head.top.posted(to), more, stop));
    }
    return head;
  }
  /** What stood in a variable before the loop. */
  #stoodBefore(variable: Variable): Entry {
    return this.#here.in(this.#before, () => this.#here.stands.known(variable));
  }
  #posted(own: Posted | undefined, more: Posted, stop: Time): Posted {
    const { blocks } = this.#here;
    return own === undefined
      ? more
      : blocks.either(blocks.since(own, stop), blocks.since(more, stop));
  }
  #entry(variable: Variable, own: Entry, more: Entry, at: Time): Entry {
    const { choices, stands } = this.#here;
    const { first, nested } = this.#turn;
    const isOne = own.source === more.source;
    return {
      ...stands.either(own, more, []),
      cases: this.#cases(own.cases, more.cases),
      source: isOne ? own.source : choices.held(variable, goesRound(first, nested)),
      at,
    };
  }
  /** What a round chose is chosen anew in the next one. Of a variable no more than a few numbers or texts are followed. */
  #cases(own: Cases, more: Cases): Cases {
    const { choices, sums } = this.#here;
    const { first } = this.#turn;
    const isAnew = (taken: number): boolean => choices.of(taken).of.last >= first;
    const next = more.all.map((one): Case => ({ ...one, when: choices.without(one.when, isAnew) }));
    const known = new Set(
      [...own.all, ...next].flatMap(({ is }) => (truthOf(is) === is ? [] : [is])),
    );
    const degree = own.degree > more.degree ? own.degree : more.degree;
    return sums.of([...own.all, ...next], known.size > MOST_KNOWN && degree === 0 ? 1 : degree);
  }

  /** Whether `all` says everything that `part` says; or, asked for `quiet`, whether `part` adds nothing to it. */
  #stands(all: Head, part: Head, to: "holds" | "is quiet"): boolean {
    const { sums, facts, values } = this.#here;
    if (part.waits && !all.waits) return false;
    const isRight = (a: Cases, b: Cases): boolean =>
      to === "holds" ? sums.holds(a, b) : sums.isQuiet(a, b);
    const isEntryRight = ([variable, own]: readonly [Variable, Entry]): boolean => {
      const other = all.top.entries.get(variable) ?? this.#stoodBefore(variable);
      const isPassed =
        other.passed === null || own.passed === null || values.covers(other.passed, own.passed);
      const isSource =
        own.source === other.source ||
        (to === "holds" && other.source.last >= own.source.last) ||
        this.#isOfRound(other);
      return isRight(other.cases, own.cases) && isPassed && isSource;
    };
    const isPostRight = ([posted, own]: readonly [PostedTo, Posted]): boolean => {
      const other = all.top.posted(posted);
      return (
        other !== undefined &&
        facts.covers(other.now, own.now) &&
        facts.covers(facts.join(other.now, other.next), own.next)
      );
    };
    const isShownRight = ([block, shown]: readonly [Kind, Shown]): boolean => {
      const own = all.top.shown(block);
      return firstShown(own, shown) === own;
    };
    return (
      [...part.top.entries].every(isEntryRight) &&
      [...part.top.posts].every(isPostRight) &&
      [...part.top.blocksShown].every(isShownRight)
    );
  }
  #isOfRound({ source: { is } }: Entry): boolean {
    const { first, nested } = this.#turn;
    return is.kind === "held" && is.by === goesRound(first, nested);
  }
}
