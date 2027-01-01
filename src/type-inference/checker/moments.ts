/**
 * What stands at a moment, on the ways that lead to it: in each variable, which blocks may be there to run, and what an
 * earlier line chose. A way writes down only what it changes, over what stood where it began.
 */
import type { Cases } from "./cases.js";
import type { Source, When } from "./choices.js";
import type { Fact } from "./facts.js";
import type { Variable } from "./graph.js";
import type { Kind } from "./kinds.js";
import type { Time } from "./times.js";
import type { Value } from "./values.js";

/** What stands in a variable. */
export interface Entry {
  readonly cases: Cases;
  /** Which value it is: a test of it holds as long as that is the same. */
  readonly source: Source;
  /** Since when. What may run at a later stop may have changed it. */
  readonly at: Time;
  /** What the call gave for a parameter with a written type: it decides which side of a test runs (196338 on #9389). */
  readonly passed: Value | null;
}

/** What the blocks that a line showed may put into a variable: at the stop that came last, and at the next one. */
export interface Posted {
  readonly now: Fact;
  readonly next: Fact;
  /** When the first of the second was shown. */
  readonly since: Time;
}
export const isSamePosted = (a: Posted, b: Posted): boolean =>
  a === b || (a.now === b.now && a.next === b.next && a.since === b.since);
/** In a function a block that shows others may lead to any other one that changes the file: only the file follows which. */
export const ANYWHERE = "anywhere";
export type PostedTo = Variable | typeof ANYWHERE;

/**
 * Since when a block may run at a stop: the first that any line showed it, one in a call too, and the first that a line of this
 * body did, or a block that such a line showed. What a call showed shares only the variables of the file with this body.
 */
export interface Shown {
  readonly byAny: Time;
  readonly byItself: Time;
}
const NOT_SHOWN: Shown = { byAny: Infinity, byItself: Infinity };
/** The first of two, which is `a` itself where the other adds nothing. */
export const firstShown = (a: Shown, b: Shown): Shown =>
  a.byAny <= b.byAny && a.byItself <= b.byItself
    ? a
    : { byAny: Math.min(a.byAny, b.byAny), byItself: Math.min(a.byItself, b.byItself) };
/** The same, seen from a moment on that has other times for what was before it. */
export const shownFrom = ({ byAny, byItself }: Shown, at: (time: Time) => Time): Shown => ({
  byAny: at(byAny),
  byItself: byItself === Infinity ? Infinity : at(byItself),
});

/** Which side a way took of a choice, or null where ways met that took both. */
export type Finding = 0 | 1 | null;
/** What a line can ask of the lines before it. `undefined` is what none of them says. */
export interface Below {
  readonly entry: (variable: Variable) => Entry | undefined;
  readonly shown: (block: Kind) => Shown;
  readonly posted: (to: PostedTo) => Posted | undefined;
  readonly finding: (choice: number) => Finding | undefined;
}
export const NOTHING_BELOW: Below = {
  entry: () => undefined,
  shown: () => NOT_SHOWN,
  posted: () => undefined,
  finding: () => undefined,
};
/** What one way changed. */
export class Layer implements Below {
  readonly entries = new Map<Variable, Entry>();
  readonly blocksShown = new Map<Kind, Shown>();
  readonly posts = new Map<PostedTo, Posted>();
  readonly findings = new Map<number, Finding>();
  readonly #below: Below;
  /** The blocks shown here for which no stop asked yet whether they find a variable not made (`blocks.ts`). */
  readonly #unasked = new Set<Kind>();
  /** Whether a stop on this way asked for those of the layers below. */
  #hasAsked = false;

  constructor(below: Below) {
    this.#below = below;
  }
  get size(): number {
    return this.entries.size + this.blocksShown.size + this.posts.size + this.findings.size;
  }
  /** Writes down what another way changed. */
  add(way: Layer): void {
    copy(way.entries, this.entries);
    copy(way.blocksShown, this.blocksShown);
    copy(way.posts, this.posts);
    copy(way.findings, this.findings);
    this.leavesUnasked([way]);
  }
  entry(variable: Variable): Entry | undefined {
    return this.entries.get(variable) ?? this.#below.entry(variable);
  }
  shown(block: Kind): Shown {
    return this.blocksShown.get(block) ?? this.#below.shown(block);
  }
  posted(to: PostedTo): Posted | undefined {
    return this.posts.get(to) ?? this.#below.posted(to);
  }
  /** Writes down since when a block was shown, if that is news. */
  shows(block: Kind, shown: Shown): void {
    const was = this.shown(block);
    const both = firstShown(was, shown);
    if (both === was) return;
    this.blocksShown.set(block, both);
    this.#unasked.add(block);
  }
  /** The blocks for which a stop asks here. From now on they count as asked. */
  asks(): ReadonlySet<Kind> {
    const all = new Set(this.#unasked);
    for (let at = this.#notAsked; at instanceof Layer; at = at.#notAsked)
      for (const block of at.#unasked) all.add(block);
    this.#unasked.clear();
    this.#hasAsked = true;
    return all;
  }
  get #notAsked(): Below {
    return this.#hasAsked ? NOTHING_BELOW : this.#below;
  }
  /** Behind ways that begin here: those that stood here count as asked once every way asked for them. */
  leavesUnasked(ways: readonly Layer[]): void {
    if (ways.every((way) => way.#hasAsked)) {
      this.#unasked.clear();
      this.#hasAsked = true;
    }
    for (const way of ways) for (const block of way.#unasked) this.#unasked.add(block);
  }
  finding(choice: number): Finding | undefined {
    const own = this.findings.get(choice);
    return own === undefined ? this.#below.finding(choice) : own;
  }
  /** What was changed since another layer, as one: this one and those under it, down to that one. */
  since(below: Below): Layer {
    const all: Layer[] = [this];
    for (let at = this.#below; at !== below && at instanceof Layer; at = at.#below) all.push(at);
    const changed = new Layer(below);
    for (const each of all.reverse()) changed.add(each);
    return changed;
  }
}
function copy<K, V>(from: ReadonlyMap<K, V>, to: Map<K, V>): void {
  for (const [key, value] of from) to.set(key, value);
}

export interface Moment {
  readonly top: Layer;
  /** The last moment at which other code could run, or 0. */
  readonly stop: Time;
  readonly runs: Runs;
  /** What was chosen on every way to it since the body began. */
  readonly chosen: When;
  /** The choices about arguments that their kind closes: of which side this is, where a look goes on past that. */
  readonly leftOut: When;
  /** Whether a play surely comes here, as far as the choices say: a limit may have forgotten that no way does. */
  readonly isSure: boolean;
  /**
   * Whether the last line is reached from here, at which a body gives `null`: past a line where the script stops it is, and past a
   * call that never comes back (ADR 0021 rule 1.11), but not past a loop without an end.
   */
  readonly reachesEnd: boolean;
  /**
   * Whether a way comes here on sides that something takes, as if a function that nothing calls were called and what stands
   * behind an `exit` ran. Only a look at code that cannot run goes on where none does.
   */
  readonly isTaken: boolean;
}
/** Whether the script comes to a moment. Where two ways meet, the one with the higher number goes on, and both where they have the same. */
export type Runs = number;
/** Behind a `return`, an `exit` or a stop, or on a side that nothing takes: no way goes on from it. */
export const ENDED: Runs = 0;
/**
 * It asks for something that is not there, a value that a solve holds back or a call that has not come back yet. Only a look at
 * code that cannot run goes on, so that the lines behind find something, and nothing that is done here counts.
 */
export const HELD: Runs = 1;
/** It cannot run, by the text or by the kinds of the values, and is read as it would run. */
export const DEAD: Runs = 2;
/** No way comes to it by the values that are followed, which is not said to the creator (196921 on #9411). */
export const SHUT: Runs = 3;
export const COMES: Runs = 4;
