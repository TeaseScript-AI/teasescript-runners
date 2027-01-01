/** Which blocks of a button may run once the script waits, and what they may put into a variable then (V30 §28). */
import { putBy } from "./exits.js";
import type { Fact } from "./facts.js";
import type { Variable } from "./graph.js";
import type { Here } from "./here.js";
import type { Kind } from "./kinds.js";
import {
  ANYWHERE,
  HELD,
  isSamePosted,
  type Moment,
  type Posted,
  type PostedTo,
  shownFrom,
} from "./moments.js";
import { afterStop, isOfLine, LONG_AGO, type Time } from "./times.js";

export class Blocks {
  readonly #here: Here;
  /** What was shown nowhere puts nothing. */
  readonly #nothing: Posted;

  constructor(here: Here) {
    this.#here = here;
    const { none } = here.facts;
    this.#nothing = { now: none, next: none, since: LONG_AGO };
  }

  /**
   * What blocks may have put there at the last stop, of those that a line showed before it, or at a stop inside a call that is
   * made now: then also of those that were shown since.
   */
  mayPut(variable: Variable, where: "here" | "in a call"): Fact {
    const here = this.#here;
    const { kind, start, pass, facts } = here;
    // (one that comes due while another runs starts when that one ends: ADR 0016, "Where other code runs")
    if (kind.body.kind === "block") return facts.none;
    const own = this.#shownBefore(variable, where);
    if (variable.owner === kind.body) return own;
    // (in a function a block that shows others may lead to any other one)
    if (!start.knowsShown || facts.arrives(this.#shownBefore(ANYWHERE, where)))
      return pass.putByAnyBlock(variable, here);
    return facts.join(own, start.posted(variable));
  }
  #shownBefore(to: PostedTo, where: "here" | "in a call"): Fact {
    const { now, facts } = this.#here;
    const { now: before, next } = this.since(now.top.posted(to), now.stop);
    return where === "here" ? before : facts.join(before, next);
  }
  /** What was shown before a stop may run at it. */
  since(posted: Posted = this.#nothing, stop: Time): Posted {
    if (posted.since > stop) return posted;
    const { facts } = this.#here;
    return { ...this.#nothing, now: facts.join(posted.now, posted.next) };
  }
  /** What either of two ways showed. */
  either(a: Posted, b: Posted): Posted {
    const { facts } = this.#here;
    const [now, next] = [facts.join(a.now, b.now), facts.join(a.next, b.next)];
    if (!facts.arrives(a.next)) return { now, next, since: b.since };
    return { now, next, since: facts.arrives(b.next) ? Math.min(a.since, b.since) : a.since };
  }

  /**
   * From a moment on a block may run at every stop, and so may each that it shows. The first time counts. It changes a variable
   * of the file, and one of this body where a line of the body shows it, or a block that such a line showed: each call has
   * variables of its own, so what a call showed changes others, also where a function calls itself.
   */
  shows(first: Kind, at: Time, by: "itself" | "a call"): void {
    const here = this.#here;
    const { kind, facts, now } = here;
    const { top } = now;
    const isFile = kind.body.kind === "file";
    // (what an earlier round left is what this line itself put there, or a later one)
    const isNews = (since: Time): boolean => since > at || !isOfLine(since);
    const all = new Set([first]);
    for (const block of all) {
      const { byAny, byItself } = top.shown(block);
      const isNew = isNews(byAny);
      const isNewOwn = by === "itself" && isNews(byItself);
      if (!isNew && !isNewOwn) continue;
      top.shows(block, { byAny: at, byItself: by === "itself" ? at : Infinity });
      const left = here.pass.leftByUnit(block);
      // (while a block runs no other one does)
      if (left === null || kind.body.kind === "block") continue;
      const { puts, shows, showsItself } = left;
      const follows = isFile ? [...shows.keys()] : isNewOwn ? [...showsItself] : [];
      here.charge(puts.size + follows.length);
      for (const [variable, cases] of puts) {
        const { owner } = variable;
        const isSeen = owner.kind === "file" ? isNew : owner === kind.body && isNewOwn;
        if (isSeen) this.#posts(variable, putBy(facts, cases), at);
      }
      for (const shownThere of follows) all.add(shownThere);
      if (!isFile && isNew && shows.size > 0) this.#posts(ANYWHERE, facts.null, at);
    }
  }
  #posts(to: PostedTo, fact: Fact, at: Time): void {
    const { now, facts } = this.#here;
    if (!facts.arrives(fact)) return;
    const was = now.top.posted(to);
    const more: Posted =
      at <= now.stop
        ? { ...this.#nothing, now: fact }
        : { ...this.#nothing, next: fact, since: at };
    const both = this.either(this.since(was, now.stop), more);
    if (!isSamePosted(was ?? this.#nothing, both)) now.top.posts.set(to, both);
  }
  /**
   * At a stop each block that was shown before it may run. It finds a variable not made yet whose `let` stands behind the stop
   * (V30 §29). What is made stays made, so a stop passes over the blocks for which every way to it asked at an earlier stop.
   */
  mayRunAtStop(): void {
    const here = this.#here;
    const { pass, values, isAside } = here;
    const { top, runs } = here.now;
    const { needs } = pass.tools;
    // (on a way that waits nothing counts)
    if (!needs.hasLate || runs === HELD) return;
    const asking = new Map<Variable, Kind[]>();
    for (const block of top.asks()) {
      // (what a line that cannot run finds unmade says nothing of a block that may run)
      if (isAside && !block.isAside) continue;
      const late = needs.lateOf(block.body);
      here.looks(1 + late.length);
      const isOwn = top.shown(block).byItself < Infinity;
      for (const variable of late) {
        if (!(isOwn || variable.owner.kind === "file") || !this.#isInSight(variable)) continue;
        const own = asking.get(variable);
        if (own === undefined) asking.set(variable, [block]);
        else own.push(block);
      }
    }
    for (const [variable, own] of asking)
      if (values.has(here.stands.known(variable).cases.fact.now, "unmade"))
        for (const block of own) here.notes.findsEarly(block, variable);
  }
  /** Whether this body knows if a variable is made: one of its own or of a body around it, and in a function one of the file. */
  #isInSight({ owner }: Variable): boolean {
    const { kind } = this.#here;
    for (let at: Kind | null = kind; at !== null; at = at.frame) if (at.body === owner) return true;
    return owner.kind === "file" && kind.body.kind === "function";
  }

  /** Where two ways meet, a block may run that either showed. `last` is the last step before what follows them. */
  meet(ways: readonly [Moment, Moment], last: number): void {
    const { now, facts } = this.#here;
    const [first, second] = ways;
    const met = afterStop({ number: last });
    for (const to of new Set([...first.top.posts.keys(), ...second.top.posts.keys()])) {
      const [a, b] = [first, second].map(({ top, stop }) => this.since(top.posted(to), stop));
      const both = this.either(a!, b!);
      // (what no stop of its own way met was met by none of the other way's)
      now.top.posts.set(to, { ...both, since: facts.arrives(both.next) ? met : LONG_AGO });
    }
    now.top.leavesUnasked([first.top, second.top]);
    for (const { top, stop } of ways)
      for (const [block, shown] of top.blocksShown)
        now.top.shows(
          block,
          shownFrom(shown, (at) => (at <= stop ? at : met)),
        );
  }
}
