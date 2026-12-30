/**
 * The kinds of call of a script, each worked out once. It has them walked until nothing changes any more, tells each what
 * the others left behind, and then has the code looked at that cannot run.
 *
 * What is found only grows: a value, a side that is taken, a call that is made. So nothing can hold itself up in a circle,
 * and the order of the work changes nothing.
 */
import { Alike } from "./alike.js";
import { type Fact, Facts } from "./facts.js";
import { type Levels, levelsIn, Waiting } from "./givers.js";
import type { Body, Call, Parameter, Script, Show, Step, Variable } from "./graph.js";
import {
  ask,
  type Asker,
  type Askers,
  type Kind,
  type Left,
  NOTHING_LEFT,
  type Put,
  runBy,
} from "./kinds.js";
import { KEEPS_ALL } from "./moments.js";
import { Places } from "./places.js";
import { isOpenIn, Showing } from "./showing.js";
import { ITEM, type Value, Values } from "./values.js";

/** So many bodies are walked inside each other; one that lies deeper waits, and wakes who asked for it. */
const MOST_INSIDE = 100;

/** Why nothing comes of a step: an item that is not there or a call that does not come back, or a value that fits nowhere. */
type Stuck = "absent" | "lost";
/** What goes through the lines of one kind of call, as often as something that they asked for has changed. */
interface Walker {
  readonly run: () => void;
}

export class Calls {
  readonly script: Script;
  readonly values = new Values();
  readonly facts = new Facts(this.values);
  readonly showing = new Showing(this.values);
  readonly alike = new Alike();
  readonly levels: Levels;
  readonly places: Places;
  /** Every kind of call, in the order in which they were met. */
  readonly all: Kind[] = [];
  /** The kinds that no line of another one makes: the files, and what is looked at aside. */
  readonly #roots: Kind[] = [];
  readonly #charge: (kind: Kind, work: number) => void;
  readonly #newWalker: (kind: Kind) => Walker;
  readonly #walkers = new Map<Kind, Walker>();
  readonly #named = new Map<Body, Map<string, Kind>>();
  /** The blocks that store into a variable, and the lines that asked for them. */
  readonly #storers = new Map<Variable, { readonly kinds: Set<Kind>; readonly askers: Askers }>();
  readonly #dirty = new Set<Kind>();
  readonly #walking = new Set<Kind>();
  /** The steps that came to nothing so far, with the lines that wait for them. */
  readonly #stuck: Record<Stuck, Map<Kind, Map<Step, Askers>>> = {
    absent: new Map(),
    lost: new Map(),
  };
  readonly #released = new Map<Kind, Set<Step>>();

  constructor(
    script: Script,
    charge: (kind: Kind, work: number) => void,
    newWalker: (calls: Calls, kind: Kind) => Walker,
  ) {
    this.script = script;
    this.#charge = charge;
    this.#newWalker = (kind) => newWalker(this, kind);
    this.levels = levelsIn(script, this.showing);
    let waiting: Waiting | null = null;
    this.places = new Places(
      this.facts,
      this.levels,
      () => (waiting ??= new Waiting(script)),
      (askers) => this.#wake(askers),
    );
  }

  /** A body that begins by itself, with these arguments. */
  begin(body: Body, args: Kind["args"], isAside: boolean): Kind {
    const kind = this.#kindOf(body, null, args, isAside);
    this.#roots.push(kind);
    return kind;
  }
  /** A kind whose lines are gone through once more, also those that no way comes to. */
  lookAtDead(kind: Kind): Kind {
    const { body, frame, args } = kind;
    const look = this.#make(body, frame, args, true, kind);
    this.#roots.push(look);
    return look;
  }
  /** Works out all that began, with what it calls and shows. */
  settle(): void {
    do
      for (let next = this.next(this.#dirty); next !== undefined; next = this.next(this.#dirty))
        this.#walk(next);
    while (
      this.places.settle(reachedFrom(this.#roots)) ||
      this.#release("absent") ||
      this.#release("lost") ||
      this.places.settleEmpty()
    );
  }
  /**
   * Which of the kinds goes first: the youngest, since it is mostly called by the older ones, which then find it done. Any
   * other choice gives the same answers for more work.
   */
  next(waiting: ReadonlySet<Kind>): Kind | undefined {
    let next: Kind | undefined;
    for (const kind of waiting) if (next === undefined || kind.id > next.id) next = kind;
    return next;
  }
  #walk(kind: Kind): void {
    this.#walking.add(kind);
    this.#walkers.get(kind)!.run();
    this.#walking.delete(kind);
    this.#dirty.delete(kind);
    const left = this.#leftOf(kind);
    if (left === null) return;
    kind.left = left;
    if (kind.body.kind === "block")
      for (const variable of left.puts.keys()) {
        const { kinds, askers } = this.#storersOf(variable);
        if (kinds.has(kind)) continue;
        kinds.add(kind);
        this.#wake(askers);
      }
    this.#wake(kind.askers);
  }
  /** What all ways out of a kind leave behind together, or null where that is what they did. */
  #leftOf({ exits, left }: Kind): Left | null {
    const puts = new Map<Variable, Put>();
    const shows = new Set<Kind>();
    const all = [...exits.values()];
    for (const variable of new Set(all.flatMap((exit) => [...exit.puts.keys()]))) {
      const each = all.map((exit) => exit.puts.get(variable) ?? this.#untouched);
      puts.set(variable, {
        fact: this.facts.sum(each.map(({ fact }) => fact)),
        keeps: each.reduce((sum, { keeps }) => sum | keeps, 0),
        isOpen: each.some(({ isOpen }) => isOpen),
      });
    }
    for (const exit of all) for (const block of exit.shows) shows.add(block);
    const waits = all.some((exit) => exit.waits);
    const isSame =
      all.length > 0 === left.returns &&
      waits === left.waits &&
      shows.size === left.shows.size &&
      puts.size === left.puts.size &&
      [...puts].every(([variable, put]) => {
        const was = left.puts.get(variable);
        return was?.fact === put.fact && was.keeps === put.keeps && was.isOpen === put.isOpen;
      });
    return isSame ? null : { returns: all.length > 0, waits, puts, shows };
  }
  readonly #untouched: Put = { fact: this.facts.none, keeps: KEEPS_ALL, isOpen: false };

  /** Has the lines walked again that asked for something which has changed. */
  #wake(askers: Askers): void {
    for (const [asker, lines] of askers) {
      for (const line of lines) asker.wake(line);
      this.#dirty.add(asker.kind);
    }
    askers.clear();
  }
  turned(askers: Askers): void {
    this.#wake(askers);
  }

  // What stands in for what never comes.
  /**
   * Whether a step that came to nothing is passed over. That is so once nothing else moves: later lines then go on as if
   * something had come, so that one mistake gives one message (ADR 0021 rule 1.1).
   */
  passesOver(why: Stuck, step: Step, kind: Kind, asker: Asker): boolean {
    if (this.#released.get(kind)?.has(step) === true) return true;
    const all = this.#stuck[why];
    let own = all.get(kind);
    if (own === undefined) all.set(kind, (own = new Map()));
    let askers = own.get(step);
    if (askers === undefined) own.set(step, (askers = new Map()));
    ask(askers, asker);
    return false;
  }
  /** Something came after all. */
  comes(step: Step, kind: Kind): void {
    this.#stuck.lost.get(kind)?.delete(step);
  }
  #release(why: Stuck): boolean {
    const stuck = [...this.#stuck[why]].filter(([, steps]) => steps.size > 0);
    this.#stuck[why].clear();
    for (const [kind, steps] of stuck) {
      const own = this.#released.get(kind) ?? new Set();
      this.#released.set(kind, own);
      for (const [step, askers] of steps) {
        own.add(step);
        if (why === "lost") kind.lost.add(step);
        this.#wake(askers);
      }
    }
    return stuck.length > 0;
  }

  // The kinds.
  call(step: Call, args: readonly Fact[], from: Kind): Kind {
    const { levels, facts } = this;
    const given = step.callee.parameters.map(({ index }) => {
      const arg = args[index];
      if (arg === undefined) return null;
      return facts.cut(arg, levels.ofArgument(step, index));
    });
    return this.#enter(this.#kindOf(step.callee, null, given, from.isAside), step, from);
  }
  show(step: Show, from: Kind): Kind {
    return this.#enter(this.#kindOf(step.block, from, [], from.isAside), step, from);
  }
  #enter(kind: Kind, step: Call | Show, from: Kind): Kind {
    // (what begins by itself comes before any line that runs it too)
    if (!this.#roots.includes(kind)) runBy(kind, { step, from });
    if (this.#dirty.has(kind) && !this.#walking.has(kind) && this.#walking.size < MOST_INSIDE)
      this.#walk(kind);
    return kind;
  }
  /** The kind of a call with these arguments. One that code which may run makes is there for any other too. */
  #kindOf(body: Body, frame: Kind | null, args: Kind["args"], isAside: boolean): Kind {
    let own = this.#named.get(body);
    if (own === undefined) this.#named.set(body, (own = new Map()));
    const name = `${frame?.id ?? ""}/${args.map((arg) => arg?.id ?? "").join()}`;
    let kind = own.get(name);
    if (kind === undefined) own.set(name, (kind = this.#make(body, frame, args, isAside, null)));
    return kind;
  }
  #make(
    body: Body,
    frame: Kind | null,
    args: Kind["args"],
    isAside: boolean,
    owner: Kind | null,
  ): Kind {
    const made: Omit<Kind, "owner"> = {
      id: this.all.length,
      body,
      frame,
      args,
      isAside,
      leavesOut: owner !== null && leavesOutSide(owner),
      given: new Map(),
      came: new Set(),
      dead: new Set(),
      sides: new Map(),
      lost: new Set(),
      runs: new Map(),
      entered: owner?.entered ?? new Map(),
      askersOfEntered: new Map(),
      exits: new Map(),
      left: NOTHING_LEFT,
      result: this.facts.none,
      askers: new Map(),
      first: null,
    };
    // EVIDENCE: invariant: the owner is set below, before anyone sees the kind.
    const kind = made as { -readonly [K in keyof Kind]: Kind[K] };
    kind.owner = owner ?? kind;
    this.all.push(kind);
    this.#walkers.set(kind, this.#newWalker(kind));
    this.#dirty.add(kind);
    this.charge(kind, body.steps.length);
    return kind;
  }
  charge(kind: Kind, work: number): void {
    this.#charge(kind, work);
  }
  /** The kind whose own the variable is: one of those around this one, or the script. */
  ownerOf(variable: Variable, kind: Kind): Kind {
    for (let at: Kind | null = kind; at !== null; at = at.frame)
      if (at.body === variable.owner) return at.owner;
    return this.all[0]!;
  }

  // What the bodies tell each other of the variables that they share.
  #storersOf(variable: Variable): { readonly kinds: Set<Kind>; readonly askers: Askers } {
    let own = this.#storers.get(variable);
    if (own === undefined)
      this.#storers.set(variable, (own = { kinds: new Set(), askers: new Map() }));
    return own;
  }
  /** The blocks that store into this variable. What a look aside shows is there for such a look only. */
  storersOf(variable: Variable, owner: Kind, asker: Asker): readonly Kind[] {
    const { kinds, askers } = this.#storersOf(variable);
    ask(askers, asker);
    return [...kinds].filter(
      (kind) => this.ownerOf(variable, kind) === owner && (!kind.isAside || asker.kind.isAside),
    );
  }
  /** The type that is written for a variable, or the one that its stores gave it so far. */
  typeOf(variable: Variable, kind: Kind, asker: Asker | null): Value {
    if (variable.written !== null) return this.showing.ofPlan(variable.written);
    const place = this.places.of(variable, this.ownerOf(variable, kind));
    if (asker !== null) ask(place.askers, asker);
    return place.type;
  }
  /**
   * The type of what a function gives. What it gives on a side that a call never takes needs to agree with nothing, since
   * that call does not get both.
   */
  resultTypeOf(kind: Kind, asker: Asker | null): Value {
    const { writtenResult } = kind.body;
    if (writtenResult !== null) return this.showing.ofPlan(writtenResult);
    if (kind.leavesOut) return this.values.unknown;
    const place = this.places.of(kind.body, kind.owner);
    if (asker !== null) ask(place.askers, asker);
    return place.type;
  }
  /**
   * What a body finds in a variable from outside it: anything that is ever put there (V30 §13). A list that starts empty
   * may still be that, so that a copy of it may take another kind (195417 on #7927, point 3).
   */
  outside(variable: Variable, kind: Kind, asker: Asker): Fact {
    const { facts, values } = this;
    const owner = this.ownerOf(variable, kind);
    if (variable.parameter !== null && variable.stores.length === 0 && variable.written === null) {
      ask(owner.askersOfEntered, asker);
      return owner.entered.get(variable) ?? facts.none;
    }
    const type = this.typeOf(variable, kind, asker);
    if (variable.written !== null) return facts.of(type, this.named(type, type));
    const [start] = variable.stores;
    const isEmptyFirst =
      start?.kind === "store" && start.value.kind === "list" && start.value.cells.length === 0;
    if (!isEmptyFirst) return facts.plain(type);
    const may = values.withParts(type, (part, step) =>
      step === ITEM && part !== values.none ? values.join(part, values.unknown) : part,
    );
    return facts.of(type, may);
  }
  /** What a copy may hold of a value in a place with this written type: any kind of a union, with the items it names. */
  named(type: Value, now: Value): Value {
    const { values } = this;
    const kinds = values.known(type);
    const isUnion =
      new Set(kinds.arms.map(({ kind }) => (kind === "fraction" ? "whole" : kind))).size > 1;
    const own = values.only(
      kinds,
      ({ kind }) =>
        isUnion ||
        values.has(now, kind) ||
        (kind === "fraction" && values.has(now, "whole")) ||
        (kind === "whole" && values.has(now, "fraction")),
    );
    return values.join(values.onlyNull(now), this.#withoutOpen(own));
  }
  // DEPTH: a value is at most DEEPEST lists deep.
  #withoutOpen(type: Value): Value {
    const { values } = this;
    if (!isOpenIn(type)) return type;
    return values.withParts(type, (part) =>
      values.openIn(part) === null ? this.#withoutOpen(part) : values.none,
    );
  }
  /** What a parameter of which no call says anything gets: what is written for it, or what nobody knows. */
  unsaid({ variable }: Parameter): Fact {
    const { facts, values } = this;
    if (variable.written === null) return facts.plain(values.unknown);
    const type = this.showing.ofPlan(variable.written);
    return facts.of(type, this.named(type, type));
  }
}
/** These kinds, and all that they call and show in the end. */
export function reachedFrom(kinds: Iterable<Kind>): ReadonlySet<Kind> {
  const reached = new Set(kinds);
  for (const kind of reached) for (const run of kind.runs.values()) reached.add(run);
  return reached;
}
/** Whether a kind of call comes to a test of which it never takes one side. */
export const leavesOutSide = ({ sides }: Kind): boolean =>
  [...sides.values()].some((taken) => taken.size === 1);
