/**
 * Goes through one body with what stands in each variable. Without links it only finds out which variables the body
 * leaves changed; with them each read gets the version that it finds.
 */
import { Allowed } from "../allowed.js";
import { changedBy, isPause, putsItem } from "../changes.js";
import type {
  Body,
  Either,
  Fork,
  Logic,
  Loop,
  Part,
  Read,
  Sides,
  Step,
  StepOf,
  Test,
  Way,
} from "../graph.js";
import { breaksIn } from "../ways.js";
import type { Facts, Key } from "./facts.js";
import { commonOf, Guard } from "./guards.js";
import { Held, latest, type Value, type Waits } from "./held.js";
import type { Links } from "./links.js";
import { type Rounds, roundsOf } from "./rounds.js";
import {
  behindTest,
  type Gone,
  goneBy,
  type Items,
  NO_TESTS,
  testIn,
  type Tests,
  whereMet,
  without,
} from "./tests.js";
import { NONE, SOME, type Version } from "./versions.js";

/** What a read finds of a variable that can be left empty. */
export interface Found {
  readonly all: Version;
  readonly bare: Version;
}
/** How things stand at the end of a way, as what changed since it parted from the others. */
interface End {
  readonly values: ReadonlyMap<Key, Left>;
  readonly isAlive: boolean;
  readonly waits: Waits;
  readonly waitsOfAll: Waits;
  readonly guard: Guard;
}
type Left = Pick<Value, "put" | "kept" | "tested">;
interface Round {
  readonly mark: number;
  readonly breaks: End[];
  readonly continues: End[];
}
/** What holds on one side of a condition. */
interface Side {
  readonly tests: Tests;
  readonly guard: Guard;
}
type Said = readonly [yes: Side, no: Side];
const metIn = (sides: readonly Side[]): Side => ({
  tests: whereMet(sides.map(({ tests }) => tests)),
  guard: commonOf(sides.map(({ guard }) => guard)),
});

const isOnce = (by: Step | null): boolean =>
  by?.kind === "literal" ? by.value === 1 : by?.kind === "list" && by.cells.length === 1;

export class Walk {
  readonly found = new Map<Read, Found>();
  /** What stands at a read of any followed variable. */
  readonly stands = new Map<Read, Version>();
  readonly tested = new Map<Read | Part, Allowed>();
  readonly shown = new Set<Body>();
  readonly start = Guard.start();
  /** What the last line hangs on: a `return` above it does not come there. */
  readonly end: Guard;
  readonly #held = new Held();
  #tests = NO_TESTS;
  #guard = this.start;
  readonly #said = new Map<Step, Said>();
  /** Where the body ends before its last line. */
  readonly #returns: End[] = [];
  /** Where a `break` or a `continue` leaves the round that is gone through. */
  #round: Round | null = null;
  readonly #touched = new Set<Key>();
  readonly #passed = new Set<Key>();
  /** The values of which the blocks know already, and those of which they know what they made of it. */
  readonly #told = new Set<Value>();
  readonly #late = new Map<Value, Version>();

  constructor(
    private readonly body: Body,
    private readonly facts: Facts,
    private readonly links: Links | null,
    private readonly items: Items,
  ) {
    for (const { variable } of body.parameters)
      for (const key of facts.keysOf(variable))
        this.#held.set(key, links?.givenTo(variable) ?? NONE, null);
    for (const { index, fallback } of body.parameters) if (fallback) this.#default(index, fallback);
    this.#go(body.way);
    this.end = this.#guard;
    this.#meet(0, [...this.#returns, this.#since(0)]);
  }
  /** The value of a parameter is worked out for the calls that leave it out. */
  #default(index: number, { way }: { readonly way: Way }): void {
    const calls = this.body.runBy.flatMap((by) => (by.kind === "call" ? [by] : []));
    const isGiven = calls.length === 0 || calls.some(({ args }) => args[index] !== undefined);
    if (isGiven && calls.length > 0 && calls.every(({ args }) => args[index] !== undefined)) return;
    const { mark } = this.#held;
    const start = this.#since(mark);
    this.#go(way);
    if (isGiven) this.#meet(mark, [start, this.#since(mark)]);
  }
  /** The keys that it leaves changed, or null where no way comes to its end. */
  get leaves(): ReadonlyMap<Key, Allowed | null> | null {
    if (!this.#held.isAlive) return null;
    const own = [...this.#held.changed].filter(
      ([key]) => key.variable.owner !== this.body && this.#touched.has(key),
    );
    return new Map(own.map(([key, { kept }]) => [key, kept]));
  }
  /** Hands on what it leaves behind, and what its untouched variables held while the script waited in it. */
  handOn(links: Links, isBlock: boolean): void {
    const leaves = this.facts.leaves.get(this.body);
    if (this.#held.isAlive)
      for (const [key, { put }] of this.#held.changed)
        if (put !== NONE && leaves?.has(key)) links.exits.at(this.body, key).from.push(put);
    const { waitsOfAll } = this.#held;
    if (!isBlock)
      for (const key of this.facts.keysReadIn(this.body))
        if (!this.#touched.has(key)) this.#tell(key, this.#held.of(key), waitsOfAll);
    links.ends({
      body: this.body,
      touched: this.#touched,
      passed: this.#passed,
      waited: waitsOfAll.last > 0,
      waitedTwice: waitsOfAll.earlier > 0,
    });
  }

  // What stands where.
  #both(a: Version, b: Version): Version {
    return this.links?.both(a, b) ?? (a === NONE ? b : a);
  }
  #cut(version: Version, leaves: Allowed): Version {
    return this.links?.cut(version, leaves) ?? version;
  }
  /** What this body put there, with what the blocks may have made of it since. */
  #putBy(key: Key, own: Value, { last } = this.#held.waits): Version {
    if (this.links === null || last <= own.time || !this.links.isChangedByBlocks(key))
      return own.put;
    let late = this.#late.get(own);
    if (late === undefined)
      this.#late.set(own, (late = this.#both(own.put, this.links.blocksPut(key))));
    return late;
  }
  #found(key: Key): Version {
    return this.#whole(key, this.#held.of(key), this.#putBy(key, this.#held.of(key)));
  }
  /** With what is left of what stood there at the start. */
  #whole(key: Key, { kept }: Value, put: Version): Version {
    if (kept === null || this.links === null) return put;
    return this.#both(put, this.#cut(this.links.entryOf(this.body, key), kept));
  }
  #set(key: Key, put: Version, kept: Allowed | null): void {
    this.#tell(key, this.#held.of(key), this.#held.waitsOfAll);
    if (this.#held.isAlive) this.#touched.add(key);
    this.#held.set(key, put, kept);
  }
  /** What a test leaves of a value. It is no change: who asks what this body changes does not hear of it. */
  #narrow(key: Key, leaves: Allowed): void {
    const own = this.#held.of(key);
    this.#tell(key, own, this.#held.waitsOfAll);
    const put = this.#putBy(key, own);
    const { from, leaves: before } = own.tested ?? { from: own, leaves: Allowed.all };
    const tested = put === own.put ? { from, leaves: before.and(leaves) } : null;
    this.#held.set(key, this.#cut(put, leaves), own.kept?.and(leaves) ?? null, tested);
  }
  /** What stood in a variable while the script waited goes to the blocks. */
  #tell(key: Key, own: Value, { last, earlier }: Waits): void {
    const { body, links } = this;
    if (links === null || last <= own.time || !this.facts.readByBlocks.has(key)) return;
    if (!this.#told.has(own)) {
      this.#told.add(own);
      links.brings(body, key, this.#whole(key, own, own.put));
      if (own.kept !== null) this.#passed.add(key);
    }
    if (earlier > own.time && links.isChangedByBlocks(key))
      links.brings(body, key, links.blocksPut(key));
  }
  #since(mark: number): End {
    const { isAlive, waits, waitsOfAll } = this.#held;
    const values = new Map<Key, Left>();
    for (const key of this.#held.changedSince(mark)) {
      const own = this.#held.of(key);
      this.#tell(key, own, waitsOfAll);
      values.set(key, this.#left(key, own, waits));
    }
    return { values, isAlive, waits, waitsOfAll, guard: this.#guard };
  }
  #left(key: Key, own: Value, waits: Waits): Left {
    const put = this.#putBy(key, own, waits);
    const tested = own.tested ?? { from: own, leaves: Allowed.all };
    return { put, kept: own.kept, tested: put === own.put ? tested : null };
  }
  /** Where ways meet: back to where they parted, and then what each of them left. */
  #meet(mark: number, ends: readonly End[]): void {
    const held = this.#held;
    held.backTo(mark);
    if (ends.length === 0) {
      held.isAlive = false;
      this.#guard = this.#guard.closed();
      return;
    }
    const alive = ends.filter(({ isAlive }) => isAlive);
    const going = alive.length > 0 ? alive : ends;
    this.#guard = commonOf(going.map(({ guard }) => guard));
    if (alive.length === 0) this.#guard = this.#guard.closed();
    const made: [Key, Left][] = [];
    for (const key of new Set(ends.flatMap(({ values }) => [...values.keys()]))) {
      const own = held.of(key);
      for (const { values, waitsOfAll } of ends)
        if (!values.has(key)) this.#tell(key, own, waitsOfAll);
      const each = going.map(({ values, waits }) => values.get(key) ?? this.#left(key, own, waits));
      const met = this.#meetIn(own, each);
      if (met !== null) made.push([key, met]);
    }
    held.isAlive = alive.length > 0;
    held.waitsOfAll = latest(ends.map(({ waitsOfAll }) => waitsOfAll));
    held.waits = latest(going.map(({ waits }) => waits));
    for (const [key, { put, kept, tested }] of made) held.set(key, put, kept, tested);
  }
  /** What is left of one variable where ways meet; null where that is what stood there before they parted. */
  #meetIn(own: Value, each: readonly Left[]): Left | null {
    const [first] = each;
    const from = first?.tested?.from;
    if (from !== undefined && each.every(({ tested }) => tested?.from === from)) {
      const leaves = each.map(({ tested }) => tested!.leaves).reduce((all, one) => all.or(one));
      const before = own.tested ?? { from: own, leaves: Allowed.all };
      if (before.from === from && before.leaves.isSame(leaves)) return null;
      if (each.length === 1) return first!;
      const kept = from.kept?.and(leaves) ?? null;
      return { put: this.#cut(from.put, leaves), kept, tested: { from, leaves } };
    }
    const kept = each.reduce<Allowed | null>(
      (all, one) => (all === null || one.kept === null ? (all ?? one.kept) : all.or(one.kept)),
      null,
    );
    return { put: each.reduce((all, one) => this.#both(all, one.put), NONE), kept, tested: null };
  }
  #wait(): void {
    const held = this.#held;
    this.#forget(this.facts.goneByBlocks);
    if (!held.isAlive) return;
    const last = held.tick();
    held.waitsOfAll = { last, earlier: Math.max(held.waitsOfAll.earlier, held.waits.last) };
    held.waits = { last, earlier: held.waits.last };
  }
  #forget(gone: Gone): void {
    this.#tests = without(this.#tests, gone);
  }
  /** Goes on where a condition came out so: what its tests say of each variable holds from here. */
  #enter({ tests, guard }: Side): void {
    for (const [of, says] of tests) {
      if ("variables" in of || this.#tests.get(of) === says) continue;
      const [all] = this.facts.keys.get(of) ?? [];
      if (all !== undefined) this.#narrow(all, says);
    }
    this.#tests = tests;
    this.#guard = guard;
  }
  #leaves(): void {
    this.#held.isAlive = false;
    this.#guard = this.#guard.closed();
  }

  // The ways.
  // DEPTH: ways in ways, which `compiler.checker-nesting` bounds.
  #go(way: Way): void {
    for (const turn of way) {
      // (a copy on a line that never runs takes what the text leaves there: so these lines are read too)
      if (!this.#held.isAlive && this.links === null) return;
      switch (turn.kind) {
        case "step":
          if (this.links !== null) this.#guard.steps.push(turn.step);
          this.#step(turn.step);
          break;
        case "fork":
          this.#fork(turn);
          break;
        case "loop":
          this.#loop(turn);
          break;
        case "logic":
          this.#logic(turn.step);
          break;
        case "either":
          this.#either(turn);
          break;
        case "break":
          this.#round?.breaks.push(this.#since(this.#round.mark));
          this.#leaves();
          break;
        case "continue":
          this.#round?.continues.push(this.#since(this.#round.mark));
          this.#leaves();
          break;
        case "line":
          break;
      }
    }
  }
  #sidesOf(condition: Step, test: Test | null): Said {
    return this.#said.get(condition) ?? this.#testedBy(testIn(condition, test));
  }
  #testedBy(test: Test | null): Said {
    const side = (is: boolean): Side => ({
      tests: behindTest(this.#tests, test, is, this.items),
      guard:
        test === null
          ? this.#guard
          : this.#guard.behind(test.tested, is ? test.onTrue : test.onFalse),
    });
    return [side(true), side(false)];
  }
  #fork({ branches, last }: Fork): void {
    const held = this.#held;
    const { mark } = held;
    const ends: End[] = [];
    const tests: Tests[] = [];
    const end = (): void => {
      ends.push(this.#since(mark));
      if (held.isAlive) tests.push(this.#tests);
    };
    for (const { head, condition, test, runs, way } of branches) {
      this.#go(head);
      const [yes, no] = this.#sidesOf(condition, test);
      const [here, { waits, waitsOfAll, isAlive }, before] = [held.mark, held, this.#tests];
      held.isAlive = isAlive && runs !== "never";
      this.#enter(runs === "never" ? { ...yes, guard: yes.guard.closed() } : yes);
      this.#go(way);
      end();
      held.backTo(here);
      Object.assign(held, { waits, waitsOfAll, isAlive: isAlive && runs !== "always" });
      this.#tests = before;
      this.#enter(runs === "always" ? { ...no, guard: no.guard.closed() } : no);
    }
    this.#go(last);
    end();
    this.#meet(mark, ends);
    this.#tests = whereMet(tests);
  }
  #either({
    way,
    test,
  }: {
    readonly step: Either;
    readonly test: Test | null;
    readonly way: Way;
  }): void {
    const { mark } = this.#held;
    const had = this.#tests;
    const [none, some] = this.#testedBy(test);
    const begin = this.#guard;
    this.#enter(some);
    const start = { ...this.#since(mark), guard: begin };
    this.#held.backTo(mark);
    this.#tests = had;
    this.#enter(none);
    this.#go(way);
    const tests = whereMet([some.tests, this.#tests]);
    this.#meet(mark, [start, this.#since(mark)]);
    this.#tests = tests;
  }
  #logic(step: Logic): void {
    const said = this.#sides(step.sides);
    this.#said.set(step, said);
    const { tests, guard } = metIn(said);
    this.#tests = tests;
    this.#guard = guard;
  }
  #sides(sides: Sides): Said {
    if (sides.kind === "not") {
      const [yes, no] = this.#sides(sides.of);
      return [no, yes];
    }
    if (sides.kind === "plain") {
      this.#go(sides.way);
      return this.#testedBy(testIn(sides.value, sides.test));
    }
    const isAnd = sides.kind === "and";
    const [first, ...others] = sides.parts;
    let [yes, no] = this.#sides(first!);
    for (const each of others) {
      const { mark } = this.#held;
      const start = this.#since(mark);
      const before = this.#tests;
      this.#enter(isAnd ? yes : no);
      const [a, b] = this.#sides(each);
      this.#meet(mark, [start, this.#since(mark)]);
      [yes, no] = isAnd ? [a, metIn([no, b])] : [metIn([yes, a]), b];
      this.#tests = whereMet([before, a.tests, b.tests]);
    }
    return [yes, no];
  }
  #loop(loop: Loop): void {
    const { by, condition, test, head, body, runs } = loop;
    if (isOnce(by)) {
      const { mark } = this.#held;
      const { breaks, continues } = this.#inRound(mark, body);
      this.#meet(mark, [...breaks, ...continues, this.#since(mark)]);
      return;
    }
    const rounds = roundsOf(loop, this.facts);
    this.#forget(rounds.gone);
    const before = this.#tests;
    const heads = this.#headsOf(rounds);
    for (const own of heads.values())
      own.value = this.#held.set(own.key, own.version, own.value.kept);
    const { mark } = this.#held;
    const start = this.#since(mark);
    this.#go(head);
    const afterHead = this.#since(mark);
    const here = this.#held.mark;
    const inHead = this.#tests;
    const said = condition === null ? null : this.#sidesOf(condition, test);
    if (said !== null) this.#enter(said[1]);
    const out = { end: this.#since(mark), tests: this.#tests };
    this.#held.backTo(here);
    this.#tests = inHead;
    this.#guard = afterHead.guard;
    if (said !== null) this.#enter(said[0]);
    if (runs === "never") this.#leaves();
    const { breaks, continues } = this.#inRound(mark, body);
    const turns = [...continues, this.#since(mark)];
    for (const { values, waitsOfAll } of [start, afterHead, ...breaks, ...turns])
      for (const { key, value } of heads.values())
        if (!values.has(key)) this.#tell(key, value, waitsOfAll);
    for (const { values, isAlive } of turns)
      for (const { key, version } of heads.values()) {
        const put = isAlive ? values.get(key)?.put : undefined;
        if (put !== undefined && put !== NONE) version.from.push(put);
      }
    const ends = runs === "surely" ? turns : runs === "endlessly" ? [] : [out.end];
    this.#meet(mark, [...ends, ...breaks]);
    this.#tests = said !== null && !breaksIn(body) ? out.tests : before;
  }
  /** Goes through a round, and gives how things stand where a line leaves it. */
  #inRound(mark: number, body: Way): Round {
    const outer = this.#round;
    const own: Round = { mark, breaks: [], continues: [] };
    this.#round = own;
    this.#go(body);
    this.#round = outer;
    return own;
  }
  /** What stands at the head of a loop: what stood there before it, and what each round leaves. */
  #headsOf({
    changes,
    waits,
  }: Rounds): ReadonlyMap<Key, { readonly key: Key; readonly version: Version; value: Value }> {
    const held = this.#held;
    const heads = new Map<Key, { key: Key; version: Version; value: Value }>();
    for (const key of changes) {
      const value = held.of(key);
      this.#tell(key, value, held.waitsOfAll);
      this.#touched.add(key);
      const version = this.links?.make(null, [this.#putBy(key, value)]) ?? NONE;
      heads.set(key, { key, version, value });
    }
    if (waits) {
      const last = held.tick();
      held.waits = held.waitsOfAll = { last, earlier: last };
    }
    return heads;
  }

  #step(step: Step): void {
    switch (step.kind) {
      case "read":
        this.#read(step);
        return;
      case "show":
        if (this.#held.isAlive) this.shown.add(step.block);
        this.#enters(step.block);
        this.#wait();
        return;
      case "call":
        this.#call(step);
        return;
      case "return":
        this.#returns.push(this.#since(0));
        this.#leaves();
        return;
      case "exit":
        this.#leaves();
        return;
      case "store":
      case "each":
        this.#change(step);
        return;
      case "part": {
        const item = this.links === null ? null : this.items.of(step);
        const says = item === null ? undefined : this.#tests.get(item);
        if (says !== undefined) this.tested.set(step, says);
        return;
      }
      default:
        if (isPause(step)) this.#wait();
        else this.#change(step);
    }
  }
  #read(step: Read): void {
    if (this.links === null) return;
    const says = this.#tests.get(step.variable);
    if (says !== undefined) this.tested.set(step, says);
    const keys = this.facts.keys.get(step.variable);
    if (keys === undefined) return;
    const [all, bare] = keys;
    const stands = this.#found(all);
    this.stands.set(step, stands);
    if (bare !== null) this.found.set(step, { all: stands, bare: this.#found(bare) });
  }
  #change(step: Step): void {
    this.#forget(goneBy(step));
    const changed = changedBy(step);
    const keys = changed === null ? undefined : this.facts.keys.get(changed.variable);
    if (changed === null || keys === undefined) return;
    const [all, bare] = keys;
    const leaf = this.links?.leafOf(step) ?? SOME;
    const isWhole = changed.how === "whole" || changed.how === "empties";
    const had = this.#held.of(all);
    if (isWhole) this.#set(all, leaf, null);
    else this.#set(all, this.#both(this.#putBy(all, had), leaf), had.kept);
    if (bare === null) return;
    if (isWhole || changed.how === "takes") this.#set(bare, leaf, null);
    else if (step.kind === "put" && putsItem(step)) this.#set(bare, NONE, null);
  }
  /** What stands in the variables that a body reads goes in with it. */
  #enters(to: Body): void {
    if (this.links === null || !this.#held.isAlive) return;
    for (const key of this.facts.keysReadIn(to)) {
      const own = this.#found(key);
      if (own !== NONE) this.links.entries.at(to, key).from.push(own);
    }
  }
  #call({ callee }: StepOf<"call">): void {
    this.#forget(this.facts.gone.get(callee)!);
    this.#enters(callee);
    const leaves = this.facts.leaves.get(callee);
    if (!leaves) {
      this.#leaves();
      return;
    }
    for (const [key, kept] of leaves) {
      const had = this.#held.of(key);
      const own = this.links?.exits.at(callee, key) ?? SOME;
      const before = kept === null ? NONE : this.#cut(this.#putBy(key, had), kept);
      this.#set(key, this.#both(own, before), kept === null ? null : (had.kept?.and(kept) ?? null));
    }
    if (this.facts.waiting.has(callee)) this.#wait();
  }
}
