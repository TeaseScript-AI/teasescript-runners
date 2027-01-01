/** Where a way through a body is: the line, what stands there and which ways lead to it, and what the steps gave so far. */
import { Blocks } from "./blocks.js";
import type { Cases, Given } from "./cases.js";
import type { Source, Taken, When } from "./choices.js";
import type { Exit } from "./exits.js";
import type { Statement, Step } from "./graph.js";
import type { Kind } from "./kinds.js";
import {
  type Below,
  COMES,
  DEAD,
  ENDED,
  type Finding,
  HELD,
  Layer,
  type Moment,
  NOTHING_BELOW,
  SHUT,
} from "./moments.js";
import type { Pass } from "./pass.js";
import { Notes, type Run } from "./record.js";
import { MOST_APART, MOST_STARTS, startsIn } from "./runs.js";
import { Stands } from "./stands.js";
import { Asked, type Start } from "./starts.js";
import { LONG_AGO } from "./times.js";
import { Tools } from "./tools.js";
import type { Circle } from "./turning.js";

type Now = { -readonly [K in keyof Moment]: Moment[K] };

export class Here {
  readonly pass: Pass;
  readonly kind: Kind;
  readonly start: Asked;
  /** The circle of calls that this run is a part of. */
  readonly circle: Circle | null;
  readonly facts: Tools["facts"];
  readonly values: Tools["values"];
  readonly choices: Tools["choices"];
  readonly sums: Tools["sums"];
  readonly stands: Stands;
  readonly blocks: Blocks;
  /** Whether it goes on behind the end of a way, to look at code that cannot run. */
  readonly looksAtDead: boolean;
  /** Whether it works out a default, which does not see what stands around the function (ADR 0021 rule 1.5). */
  isInDefault = false;
  now: Now;
  /** What is found on the way: a loop begins it anew with each round. */
  found: { readonly notes: Notes; readonly exits: Exit[] } = { notes: new Notes(), exits: [] };
  /** Takes what is found on a way that does not count. */
  readonly #unread = new Notes();
  readonly #given = new Map<Step, Given>();
  /** All finished runs that it used, in every round of its loops, and how many began in them if none were used twice. */
  readonly #used = new Set<Run>();
  begun = 1;
  #countsAt = MOST_APART;

  constructor(pass: Pass, kind: Kind, start: Start, circle: Circle | null) {
    const { facts, values, choices, sums } = pass.tools;
    this.pass = pass;
    this.kind = kind;
    this.start = new Asked(start);
    this.circle = circle;
    this.facts = facts;
    this.values = values;
    this.choices = choices;
    this.sums = sums;
    this.looksAtDead = pass.goes === "through dead code";
    this.now = {
      top: new Layer(NOTHING_BELOW),
      stop: LONG_AGO,
      runs: COMES,
      chosen: choices.nothing,
      leftOut: choices.nothing,
      isSure: start.isSure,
      reachesEnd: true,
      isTaken: true,
    };
    this.stands = new Stands(this);
    this.blocks = new Blocks(this);
  }
  /** Works out something as it is at another moment. */
  in<T>(moment: Moment, answer: () => T): T {
    const outer = this.now;
    this.now = moment;
    const given = answer();
    this.now = outer;
    return given;
  }
  get notes(): Notes {
    return this.now.runs === HELD ? this.#unread : this.found.notes;
  }
  /** Whether what it does here is seen by code that cannot run only. */
  get isAside(): boolean {
    return this.kind.isAside || this.now.runs !== COMES;
  }

  // What the steps gave.
  given(step: Step): Given {
    return this.#given.get(step)!;
  }
  give(step: Step, cases: Cases, source: Source = this.choices.given(step)): void {
    this.#given.set(step, { ...cases, source });
    const { facts, sums, now, notes } = this;
    const sure = now.isSure ? sums.sure(cases).may : this.values.none;
    const was = notes.given.get(step);
    notes.given.set(
      step,
      was === undefined
        ? { fact: cases.fact, sure }
        : { fact: facts.join(was.fact, cases.fact), sure: this.values.join(was.sure, sure) },
    );
  }
  /** Behind a stop a step gives what never came: it asks nothing of what follows, so that one mistake gives one message. */
  givesNothing(step: Step): void {
    this.give(step, this.sums.one(this.facts.failed));
  }

  // Which ways are open.
  get goesOn(): boolean {
    return this.now.runs !== ENDED;
  }
  /** Notes that a way comes to a step or a line. */
  passes(where: Step | Statement): void {
    const { came, dead, shut, taken } = this.notes;
    const { runs, isSure, isTaken } = this.now;
    if (isTaken) taken.add(where);
    if (runs === DEAD) dead.add(where);
    else if (runs === SHUT) shut.add(where);
    else came.set(where, isSure || came.get(where) === true);
  }
  /** Nothing takes this side: by the text or the kinds, or by the values that are followed. */
  close(why: typeof DEAD | typeof SHUT): void {
    this.now.runs = this.looksAtDead ? Math.min(this.now.runs, why) : ENDED;
    this.now.isTaken = false;
  }
  /**
   * The way asks for something that is not there: a call that has not come back yet, or a value that an open place holds back. It
   * ends. A look at code that cannot run goes on without counting anything, so that the lines behind find something given.
   */
  waits(): void {
    this.now.runs = this.looksAtDead ? Math.min(this.now.runs, HELD) : ENDED;
  }
  /**
   * No play goes on from here: the script stops, whatever came, or a call never comes back. What stands behind that is looked
   * at once all that a play brings is known. Tells whether this is that look.
   */
  stops(): boolean {
    if (this.pass.goes === "as it plays") {
      this.now.runs = ENDED;
      this.pass.stopped();
    }
    return this.goesOn;
  }
  /** The same behind a loop without an end, past which the end of the body is not reached either (V30 §17). */
  neverEnds(): void {
    if (this.stops()) this.now.reachesEnd = false;
  }
  /**
   * Takes in a finished run. Tells whether the way goes on: not where all that it used began some kind in so many ways that they
   * could not be worked out apart. That hangs on this run alone, whatever else is worked out first.
   */
  uses(run: Run): boolean {
    this.notes.used.add(run);
    this.#used.add(run);
    this.begun += run.begun;
    // (to count goes through all that it used, so only where the whole round has that many)
    if (this.begun <= this.#countsAt || !this.pass.mayBeTooMany) return true;
    this.#countsAt = 2 * this.begun;
    const starts = [...startsIn(this.#used)];
    if (starts.every(([, many]) => many <= MOST_APART)) return true;
    this.pass.cuts(new Map(starts.filter(([, many]) => many > MOST_STARTS)));
    return false;
  }

  // What was chosen on the way.
  /** Whether this way took that side of a choice, or null where nobody knows. */
  took(taken: Taken): boolean | null {
    const found = this.now.top.finding(taken >> 1) ?? null;
    return found === null ? null : found === (taken & 1);
  }
  isPossible({ all }: When): boolean {
    return all.every((taken) => this.took(taken) !== false);
  }
  finds(taken: Taken): void {
    const side: Finding = (taken & 1) === 0 ? 0 : 1;
    this.now.top.findings.set(taken >> 1, side);
  }

  charge(work: number): void {
    this.pass.tools.charge(this.kind, work);
  }
  looks(many: number): void {
    this.pass.tools.looks(many, this.kind);
  }
  /** What a way changed since another layer of it, as one. */
  since(below: Below, top: Layer = this.now.top): Layer {
    const changed = top.since(below);
    this.looks(changed.size);
    return changed;
  }
}
