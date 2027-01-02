/**
 * Goes through one body with what stands in each variable. Without links it only finds out which variables the body
 * leaves changed; with them each read gets the version that it finds.
 */
import type { Allowed } from "../allowed.js";
import { changedBy, isPause, putsItem } from "../changes.js";
import type {
  Body,
  Either,
  Fork,
  Logic,
  Loop,
  Read,
  Sides,
  Step,
  StepOf,
  Test,
  Variable,
  Way,
} from "../graph.js";
import { breaksIn } from "../ways.js";
import type { Facts, Key } from "./facts.js";
import { Held, latest, type Value, type Waits } from "./held.js";
import type { Links } from "./links.js";
import { type Rounds, roundsOf } from "./rounds.js";
import { behindTest, NO_TESTS, type Tests, whereMet, without } from "./tests.js";
import { NONE, type Version } from "./versions.js";

/** What a read finds. */
export interface Found {
  readonly all: Version;
  readonly bare: Version;
}
/** How things stand at the end of a way, as what changed since it parted from the others. */
interface End {
  readonly values: ReadonlyMap<Key, Pick<Value, "put" | "kept">>;
  readonly isAlive: boolean;
  readonly waits: Waits;
  readonly waitsOfAll: Waits;
}
/** What the tests say where a condition is true, and where it is false. */
type Said = readonly [yes: Tests, no: Tests];

export class Walk {
  readonly found = new Map<Read, Found>();
  readonly tested = new Map<Read, Allowed>();
  readonly shown = new Set<Body>();
  readonly #held = new Held();
  #tests = NO_TESTS;
  readonly #said = new Map<Step, Said>();
  /** Where the body ends before its last line. */
  readonly #returns: End[] = [];
  /** Where a `break` or a `continue` leaves the round that is gone through. */
  #round: { readonly mark: number; readonly left: End[] } | null = null;
  readonly #touched = new Set<Key>();
  readonly #passed = new Set<Key>();
  /** The values of which the blocks know already, and those of which they know what they made of it. */
  readonly #told = new Set<Value>();
  readonly #late = new Map<Value, Version>();

  constructor(
    private readonly body: Body,
    private readonly facts: Facts,
    private readonly links: Links | null,
  ) {
    for (const { index, fallback } of body.parameters) if (fallback) this.#default(index, fallback);
    this.#go(body.way);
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
  get leaves(): ReadonlyMap<Key, boolean> | null {
    if (!this.#held.isAlive) return null;
    const own = [...this.#held.changed].filter(([{ variable }]) => variable.owner !== this.body);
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
    return this.links?.both(a, b) ?? NONE;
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
    const own = this.#held.of(key);
    const put = this.#putBy(key, own);
    return own.kept && this.links !== null
      ? this.#both(put, this.links.entryOf(this.body, key))
      : put;
  }
  #set(key: Key, put: Version, kept: boolean): void {
    this.#tell(key, this.#held.of(key), this.#held.waitsOfAll);
    this.#touched.add(key);
    this.#held.set(key, put, kept);
  }
  /** What stood in a variable while the script waited goes to the blocks. */
  #tell(key: Key, own: Value, { last, earlier }: Waits): void {
    const { body, links } = this;
    if (links === null || last <= own.time || !this.facts.readByBlocks.has(key)) return;
    if (!this.#told.has(own)) {
      this.#told.add(own);
      const entry = own.kept ? links.entryOf(body, key) : NONE;
      links.brings(body, key, this.#both(own.put, entry));
      if (own.kept) this.#passed.add(key);
    }
    if (earlier > own.time && links.isChangedByBlocks(key))
      links.brings(body, key, links.blocksPut(key));
  }
  #since(mark: number): End {
    const { isAlive, waits, waitsOfAll } = this.#held;
    const values = new Map<Key, Pick<Value, "put" | "kept">>();
    for (const key of this.#held.changedSince(mark)) {
      const own = this.#held.of(key);
      this.#tell(key, own, waitsOfAll);
      values.set(key, { put: this.#putBy(key, own), kept: own.kept });
    }
    return { values, isAlive, waits, waitsOfAll };
  }
  /** Where ways meet: back to where they parted, and then what each of them left. */
  #meet(mark: number, ends: readonly End[]): void {
    const held = this.#held;
    held.backTo(mark);
    const going = ends.filter(({ isAlive }) => isAlive);
    const made: [Key, Version, boolean][] = [];
    for (const key of new Set(ends.flatMap(({ values }) => [...values.keys()]))) {
      const own = held.of(key);
      for (const { values, waitsOfAll } of ends)
        if (!values.has(key)) this.#tell(key, own, waitsOfAll);
      if (going.length === 0) continue;
      const each = going.map(
        ({ values, waits }) =>
          values.get(key) ?? { put: this.#putBy(key, own, waits), kept: own.kept },
      );
      const put = each.reduce((all, one) => this.#both(all, one.put), NONE);
      made.push([key, put, each.some(({ kept }) => kept)]);
    }
    held.isAlive = going.length > 0;
    held.waitsOfAll = latest(ends.map(({ waitsOfAll }) => waitsOfAll));
    if (held.isAlive) held.waits = latest(going.map(({ waits }) => waits));
    for (const [key, put, kept] of made) held.set(key, put, kept);
  }
  #wait(): void {
    const held = this.#held;
    const last = held.tick();
    held.waitsOfAll = { last, earlier: Math.max(held.waitsOfAll.earlier, held.waits.last) };
    held.waits = { last, earlier: held.waits.last };
    this.#forget(this.facts.storedByBlocks);
  }
  #forget(variables: ReadonlySet<Variable>): void {
    this.#tests = without(this.#tests, variables);
  }

  // The ways.
  // DEPTH: ways in ways, which `compiler.checker-nesting` bounds.
  #go(way: Way): void {
    for (const turn of way) {
      if (!this.#held.isAlive) return;
      switch (turn.kind) {
        case "step":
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
        case "continue":
          if (this.#round !== null) this.#round.left.push(this.#since(this.#round.mark));
          this.#held.isAlive = false;
          break;
        case "line":
          break;
      }
    }
  }
  #sidesOf(condition: Step, test: Test | null): Said {
    return (
      this.#said.get(condition) ?? [
        behindTest(this.#tests, test, true),
        behindTest(this.#tests, test, false),
      ]
    );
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
      if (!held.isAlive) break;
      const [yes, no] = this.#sidesOf(condition, test);
      const [here, { waits, waitsOfAll }] = [held.mark, held];
      if (runs !== "never") {
        this.#tests = yes;
        this.#go(way);
        end();
        held.backTo(here);
        Object.assign(held, { waits, waitsOfAll });
      }
      held.isAlive = runs !== "always";
      this.#tests = no;
    }
    this.#go(last);
    end();
    this.#meet(mark, ends);
    this.#tests = whereMet(tests);
  }
  #either({ way }: { readonly step: Either; readonly way: Way }): void {
    const { mark } = this.#held;
    const had = this.#tests;
    const start = this.#since(mark);
    this.#go(way);
    this.#tests = whereMet([had, this.#tests]);
    this.#meet(mark, [start, this.#since(mark)]);
  }
  #logic(step: Logic): void {
    const said = this.#sides(step.sides);
    this.#said.set(step, said);
    this.#tests = whereMet(said);
  }
  #sides(sides: Sides): Said {
    if (sides.kind === "not") {
      const [yes, no] = this.#sides(sides.of);
      return [no, yes];
    }
    if (sides.kind === "plain") {
      this.#go(sides.way);
      return [
        behindTest(this.#tests, sides.test, true),
        behindTest(this.#tests, sides.test, false),
      ];
    }
    const isAnd = sides.kind === "and";
    const [first, ...others] = sides.parts;
    let [yes, no] = this.#sides(first!);
    for (const each of others) {
      const { mark } = this.#held;
      const start = this.#since(mark);
      this.#tests = isAnd ? yes : no;
      const [a, b] = this.#held.isAlive ? this.#sides(each) : [this.#tests, this.#tests];
      this.#meet(mark, [start, this.#since(mark)]);
      [yes, no] = isAnd ? [a, whereMet([no, b])] : [whereMet([yes, a]), b];
    }
    return [yes, no];
  }
  #loop(loop: Loop): void {
    const { by, condition, test, head, body, runs } = loop;
    if (by?.kind === "literal" && by.value === 1) {
      const { mark } = this.#held;
      const left = this.#inRound(mark, body);
      this.#meet(mark, [...left, this.#since(mark)]);
      return;
    }
    const rounds = roundsOf(loop, this.facts);
    this.#forget(rounds.stores);
    const before = this.#tests;
    const heads = this.#headsOf(rounds);
    const stand = (): void => {
      for (const own of heads.values())
        own.value = this.#held.set(own.key, own.version, own.value.kept);
    };
    stand();
    const { mark } = this.#held;
    const start = this.#since(mark);
    this.#go(head);
    const afterHead = this.#since(mark);
    if (condition !== null) [this.#tests] = this.#sidesOf(condition, test);
    const ends = [...this.#inRound(mark, body), this.#since(mark)];
    const all = [start, ...(runs === "surely" ? [] : [afterHead]), ...ends];
    for (const { values, isAlive, waitsOfAll } of all)
      for (const { key, version, value } of heads.values()) {
        const end = values.get(key);
        if (end === undefined) this.#tell(key, value, waitsOfAll);
        else if (isAlive && end.put !== NONE) version.from.push(end.put);
      }
    this.#tests = before;
    if (runs === "surely") this.#meet(mark, ends);
    else {
      // (what stands at the head has all that the rounds leave)
      const beside = all.map((end) => ({
        ...end,
        values: new Map([...end.values].filter(([key]) => !heads.has(key))),
      }));
      this.#meet(mark, beside);
      stand();
    }
    if (condition !== null && !breaksIn(body)) [, this.#tests] = this.#sidesOf(condition, test);
  }
  /** Goes through a round, and gives how things stand where a line leaves it. */
  #inRound(mark: number, body: Way): readonly End[] {
    const outer = this.#round;
    const own = { mark, left: [] };
    this.#round = own;
    this.#go(body);
    this.#round = outer;
    return own.left;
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

  // The steps.
  #step(step: Step): void {
    switch (step.kind) {
      case "read":
        this.#read(step);
        return;
      case "show":
        this.shown.add(step.block);
        this.#enters(step.block);
        this.#wait();
        return;
      case "call":
        this.#call(step);
        return;
      case "return":
        this.#returns.push(this.#since(0));
        this.#held.isAlive = false;
        return;
      case "exit":
        this.#held.isAlive = false;
        return;
      case "store":
      case "each":
        this.#forget(new Set([step.variable]));
        this.#change(step);
        return;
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
    this.found.set(step, { all: this.#found(all), bare: this.#found(bare) });
  }
  #change(step: Step): void {
    const changed = changedBy(step);
    const keys = changed === null ? undefined : this.facts.keys.get(changed.variable);
    if (changed === null || keys === undefined) return;
    const [all, bare] = keys;
    const leaf = this.links?.leafOf(step) ?? NONE;
    const isWhole = changed.how === "whole" || changed.how === "empties";
    const had = this.#held.of(all);
    if (isWhole) this.#set(all, leaf, false);
    else this.#set(all, this.#both(this.#putBy(all, had), leaf), had.kept);
    if (isWhole || changed.how === "takes") this.#set(bare, leaf, false);
    else if (step.kind === "put" && putsItem(step)) this.#set(bare, NONE, false);
  }
  /** What stands in the variables that a body reads goes in with it. */
  #enters(to: Body): void {
    if (this.links === null) return;
    for (const key of this.facts.keysReadIn(to)) {
      const own = this.#found(key);
      if (own !== NONE) this.links.entries.at(to, key).from.push(own);
    }
  }
  #call({ callee }: StepOf<"call">): void {
    this.#forget(this.facts.stores.get(callee)!);
    this.#enters(callee);
    const leaves = this.facts.leaves.get(callee);
    if (!leaves) {
      this.#held.isAlive = false;
      return;
    }
    for (const [key, kept] of leaves) {
      const had = this.#held.of(key);
      const own = this.links?.exits.at(callee, key) ?? NONE;
      this.#set(key, kept ? this.#both(own, this.#putBy(key, had)) : own, kept && had.kept);
    }
    if (this.facts.waiting.has(callee)) this.#wait();
  }
}
