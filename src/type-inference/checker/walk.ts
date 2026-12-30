/**
 * Goes through the lines of one kind of call as the script runs, with what stands in every variable, which blocks may be
 * there, and what earlier lines found out. Where ways part it follows each that this kind of call can take, and that is the
 * one answer to which code runs (ADR 0021 rule 1.11).
 */
import type { Calls } from "./calls.js";
import { held, isChosen, isWrittenFor, resultTaken } from "./destinations.js";
import type { Fact, Facts } from "./facts.js";
import { fits, into } from "./fitting.js";
import {
  type Body,
  type Call,
  type Each,
  factsOf,
  letsOthersRun,
  type List,
  type Part,
  type Side,
  type Statement,
  type Step,
  type Store,
  type Test,
  type Turn,
  type Variable,
  type Way,
} from "./graph.js";
import { type Choice, nameOfVariable, pathOf } from "./alike.js";
import { ask, type Askers, type Kind, type Left, type Put } from "./kinds.js";
import {
  afterRound,
  afterStop,
  atStop,
  beforeStop,
  BEHIND,
  COMES,
  ENDED,
  type Entry,
  type Finding,
  goesRound,
  isSameEntry,
  isSameFinding,
  KEEPS_ALL,
  KEEPS_NULL,
  KEEPS_OTHER,
  Layer,
  LONG_AGO,
  LOOKED_AT,
  type Moment,
  NOTHING_BELOW,
  type Time,
} from "./moments.js";
import { resultOf, meantOf } from "./operators.js";
import { CONDITION, HEAD, Loop, Region, SIDE } from "./regions.js";
import { ITEM, type Value, type Values } from "./values.js";

type Fork = Extract<Turn, { kind: "fork" }>;
type Round = Extract<Turn, { kind: "loop" }>;
type Now = { -readonly [K in keyof Moment]: Moment[K] };
interface LeftBy {
  readonly variable: Variable;
  readonly first: Fact;
  readonly second: Fact;
}

export class Walk {
  readonly #calls: Calls;
  readonly #kind: Kind;
  readonly #facts: Facts;
  readonly #values: Values;
  readonly #lines: readonly Way[];
  /** What stands before the first line, the lines, and the end. */
  readonly #whole: Region;
  /** Whether it goes on behind the end of a way, to look at code that cannot run. */
  readonly #looksAtDead: boolean;
  readonly #loops = new Map<Round, Loop>();
  /** The regions around the line, the innermost last. */
  readonly #around: Region[] = [];
  /** The findings that hang on a variable. */
  readonly #keysOf = new Map<Variable, Set<string>>();
  /** The variables in which a condition left something else on either side, and the lines that asked for them. */
  readonly #choices = new Map<string, { readonly in: Set<Variable>; readonly askers: Askers }>();
  #now: Now = start();

  constructor(calls: Calls, kind: Kind) {
    this.#calls = calls;
    this.#kind = kind;
    this.#facts = calls.facts;
    this.#values = calls.values;
    this.#lines = linesOf(kind.body.way);
    this.#whole = new Region(kind, null, this.#lines.length + 2);
    this.#looksAtDead = kind.isAside;
  }

  run(): void {
    const { body } = this.#kind;
    this.#walkLines(this.#whole, start(), (line) => {
      if (line === 0) this.#begin(body);
      else if (line <= this.#lines.length) this.#follow(this.#lines[line - 1]!);
      else if (!hasEnded(this.#whole)) this.#atEnd(body);
    });
  }
  #atEnd({ node }: Body): void {
    const { came, dead } = this.#kind;
    const { runs } = this.#now;
    if (node?.kind === "functionDeclaration" && runs !== BEHIND)
      (runs === COMES ? came : dead).add(node);
    if (runs === COMES) this.#leave(null, this.#facts.null);
  }
  get #region(): Region {
    return this.#around.at(-1)!;
  }
  readonly #goesOn = ({ runs }: Moment): boolean => runs >= BEHIND || this.#looksAtDead;
  #walkLines(region: Region, before: Moment, walkLine: (line: number) => void): void {
    this.#around.push(region);
    for (let line = region.next(this.#goesOn); line < Infinity; line = region.next(this.#goesOn)) {
      region.line = line;
      this.#now = { ...(line === 0 ? before : region.ends[line - 1]!), top: new Layer(region) };
      if (this.#now.runs === ENDED) this.#now.runs = LOOKED_AT;
      walkLine(line);
      region.end(line, this.#now);
    }
    region.line = region.count;
    this.#around.pop();
  }

  /** What stands in the parameters when the body begins. */
  #begin({ parameters }: Body): void {
    const { args, entered, askersOfEntered } = this.#kind;
    for (const parameter of parameters) {
      const { index, variable, fallback } = parameter;
      let fact = args[index] ?? null;
      if (fallback !== null && fact === null) {
        this.#follow(fallback.way);
        fact = this.#given(fallback.value);
      } else if (fallback !== null && this.#looksAtDead) {
        // (a default that a call does not use is code that this call does not run)
        const aside = { ...this.#now, top: new Layer(this.#now.top), runs: LOOKED_AT };
        this.#in(aside, () => this.#follow(fallback.way));
      }
      fact ??= this.#calls.unsaid(parameter);
      let taken = fact;
      // (where nobody gives a value, the first store of the body says what it holds)
      const isGiven = args[index] === null || this.#kind.first !== null || !this.#kind.isAside;
      if (variable.written !== null) {
        const type = this.#calls.showing.ofPlan(variable.written);
        // (in its body it holds what is written, whatever this call passes: V30 §11)
        taken = this.#facts.of(type, this.#calls.named(type, type));
        const passed = into(this.#values, fact.now, type);
        this.#hold(variable, taken, passed === this.#values.none ? null : passed);
      } else {
        if (variable.stores.length > 0) {
          const place = this.#calls.places.of(variable, this.#kind.owner);
          if (isGiven) this.#calls.places.offer(place, null, this.#kind, fact);
          const type = this.#calls.typeOf(variable, this.#kind, this.#region);
          taken = this.#fitted(null, fact, type, false);
        }
        this.#hold(variable, taken);
      }
      if (entered.get(variable) === taken) continue;
      entered.set(variable, taken);
      this.#calls.turned(askersOfEntered);
    }
  }

  // The lines.
  /** Behind the end of a way a look begins anew, and nothing of it goes on to where ways meet. */
  #follow(way: Way): void {
    let isPast = false;
    for (const turn of way) {
      if (!this.#goesOn(this.#now)) return;
      if (this.#now.runs === ENDED) {
        isPast = true;
        this.#now.runs = LOOKED_AT;
      }
      if (turn.kind === "step") this.#take(turn.step);
      else if (turn.kind === "fork") this.#part(turn);
      else if (turn.kind === "loop") this.#repeat(turn);
      else this.#passed.add(turn.node);
    }
    if (isPast) this.#now.runs = ENDED;
  }
  get #passed(): Set<Step | Statement> {
    return this.#now.runs >= BEHIND ? this.#kind.came : this.#kind.dead;
  }
  /** What a step gave; a loop has to hear of it when a step before it gives something else. */
  #given(step: Step): Fact {
    const fact = this.#kind.given.get(step) ?? this.#facts.none;
    for (let i = this.#around.length - 1; i > 0; i -= 1) {
      // EVIDENCE: invariant: the first region is the body's own, and `#repeat` puts only loops behind it.
      const loop = this.#around[i] as Loop;
      if (step.number >= loop.first) break;
      loop.takes(step, fact);
    }
    return fact;
  }
  #give(step: Step, fact: Fact): void {
    const { given } = this.#kind;
    const was = given.get(step);
    given.set(step, was === undefined ? fact : this.#facts.join(was, fact));
  }
  #take(step: Step): void {
    const kind = this.#kind;
    const facts = this.#facts;
    const values = this.#values;
    this.#calls.charge(kind, 1);
    this.#passed.add(step);
    switch (step.kind) {
      case "literal":
        this.#give(step, facts.ofLiteral(step.value, step.isDecimal));
        break;
      case "text":
        this.#give(step, facts.plain(values.string));
        break;
      case "compare":
      case "nullTest":
        this.#give(step, facts.plain(values.boolean));
        break;
      case "ask":
        this.#give(step, facts.plain(values.boolean));
        break;
      case "host":
        this.#give(step, facts.plain(values.outside));
        break;
      case "read":
        this.#give(step, this.#read(step.variable));
        break;
      case "part":
        this.#give(step, this.#narrowed(step, facts.part(this.#given(step.of), ITEM)));
        break;
      case "sum":
        this.#give(step, this.#sum(step));
        break;
      case "list":
        this.#give(step, this.#list(step));
        break;
      case "store":
        this.#store(step, this.#given(step.value), step.value);
        break;
      case "each":
        this.#each(step);
        break;
      case "call":
        this.#call(step);
        break;
      case "show": {
        const block = this.#calls.show(step, kind);
        kind.runs.set(step, block);
        this.#shown(block, afterStop(step));
        break;
      }
      case "return":
        this.#leave(step, step.value === null ? facts.null : this.#given(step.value));
        break;
      case "exit":
        break;
      case "say":
      case "wait":
      case "condition":
      case "count":
        break;
      default:
        step satisfies never;
    }
    if (letsOthersRun(step)) this.#now.stop = atStop(step);
    if (factsOf(step).endsWay === true) this.#now.runs = ENDED;
  }
  #sum(step: Extract<Step, { kind: "sum" }>): Fact {
    const [a, b] = [this.#given(step.left), this.#given(step.right)];
    const facts = this.#facts;
    if (!facts.arrives(a) || !facts.arrives(b)) return facts.none;
    const now = resultOf(this.#values, step.operator, a.now, b.now);
    if (now !== this.#values.none) {
      this.#calls.comes(step, this.#kind);
      return facts.of(now, resultOf(this.#values, step.operator, a.may, b.may));
    }
    const meant = meantOf(this.#values, step.operator, a.now, b.now);
    return facts.of(this.#passesOver("lost", step) ? meant : now, meant);
  }
  #list(list: List): Fact {
    const facts = this.#facts;
    const values = this.#values;
    let cells = list.cells.map((cell) => this.#given(cell));
    const type = isWrittenFor(list) ? null : this.itemsOf(list, cells);
    if (type !== null)
      cells = cells.map((cell, i) => this.#fitted(list.cells[i]!, cell, type, false));
    const items = facts.sum(cells);
    return facts.of(values.list(items.now, cells.length === 0), values.list(items.may));
  }
  /** The type that the cells of a literal give each other, or null where they are of one kind without it. */
  itemsOf(list: List, cells: readonly Fact[]): Value | null {
    const all = this.#facts.sum(cells);
    if (cells.length < 2 || this.#values.isPlain(all.may)) return null;
    const place = this.#calls.places.of(list, this.#kind.owner);
    for (const [i, cell] of cells.entries())
      this.#calls.places.offer(place, list.cells[i]!, this.#kind, cell);
    ask(place.askers, this.#region);
    return place.type;
  }

  /**
   * What goes on from a place that takes a value. What does not fit at all leaves the kinds of the type to a copy, and once
   * nothing else can come also a value of it, so that one mistake gives one message.
   */
  #fitted(from: Step | null, fact: Fact, type: Value, isWritten: boolean): Fact {
    const values = this.#values;
    const givenBy = (step: Step): Fact => this.#given(step);
    const now = held(values, from, fact.now, type, isWritten, givenBy).value;
    if (from !== null && now === values.none && fits(fact.now, type) === "never") {
      const meant = values.withoutNull(type);
      const may = isWritten ? this.#calls.named(type, meant) : meant;
      return this.#facts.of(this.#passesOver("lost", from) ? meant : now, may);
    }
    if (from !== null && now !== values.none) this.#calls.comes(from, this.#kind);
    const may = isWritten
      ? values.join(this.#facts.typeOf(now), this.#calls.named(type, now))
      : into(values, fact.may, type);
    return this.#facts.of(now, may);
  }
  #passesOver(why: "absent" | "lost", step: Step): boolean {
    return this.#calls.passesOver(why, step, this.#kind, this.#region);
  }
  /** Over a list that has nothing in it no round goes: what would be done with its items is code that cannot run. */
  #each(step: Each): void {
    const all = this.#given(step.of);
    const item = this.#facts.part(all, ITEM);
    const lists = this.#values.lists(all.now).arms;
    const isEmpty =
      item.now === this.#values.none &&
      lists.length > 0 &&
      lists.every(({ mayBeEmpty }) => mayBeEmpty);
    if (isEmpty) this.#skip();
    this.#store(step, isEmpty ? this.#facts.plain(item.may) : item, null);
  }
  #store(step: Store | Each, fact: Fact, from: Step | null): void {
    const { variable } = step;
    const facts = this.#facts;
    const levels = this.#calls.levels.ofVariable(variable);
    if (variable.written !== null) {
      const type = this.#calls.showing.ofPlan(variable.written);
      this.#hold(variable, facts.cut(this.#fitted(from ?? step, fact, type, true), levels));
    } else {
      const place = this.#calls.places.of(variable, this.#calls.ownerOf(variable, this.#kind));
      const known = this.#facts.cut(fact, levels);
      this.#calls.places.offer(place, step, this.#kind, known);
      const type = this.#wide(this.#calls.typeOf(variable, this.#kind, this.#region), known);
      const taken = this.#fitted(from ?? step, known, type, false);
      if (step.kind === "each" || step.isDeclaration) this.#hold(variable, taken);
      else {
        // (what it had when this body began, the call adds that made it)
        const before = this.#stands(variable);
        this.#hold(variable, facts.cut(facts.carrying(taken, before.fact), levels));
        const own = this.#now.top.entries.get(variable)!;
        const put = facts.cut(facts.carrying(taken, before.put), levels);
        this.#now.top.entries.set(variable, { ...own, put });
      }
    }
    this.#forget(variable);
  }
  /** Code that cannot run widens nothing, and a `null` or a fraction that it stores is no fault for that. */
  #wide(type: Value, { now }: Fact): Value {
    return this.#kind.isAside ? this.#calls.places.widened(type, now) : type;
  }
  #call(step: Call): void {
    const args = step.args.map((arg) => this.#given(arg));
    // (nothing is called as long as an argument gives nothing)
    if (!args.every((arg) => this.#facts.arrives(arg))) return;
    const target = this.#calls.call(step, args, this.#kind);
    this.#kind.runs.set(step, target);
    ask(target.askers, this.#region);
    const { left } = target;
    if (!left.returns) {
      // (what stands behind a call that never comes back counts as code that may run, once it is sure that it does not)
      const isSure = this.#passesOver("absent", step);
      this.#now.runs = isSure ? Math.min(this.#now.runs, BEHIND) : ENDED;
      return;
    }
    this.#give(step, target.result);
    if (left.waits) this.#now.stop = atStop(step);
    this.#calls.charge(this.#kind, left.puts.size + left.shows.size);
    for (const [variable, put] of left.puts) {
      const under = this.#stands(variable);
      const isListed = variable.written === null;
      this.#now.top.entries.set(variable, {
        fact: this.#after(put, under.fact, isListed),
        put: this.#after(put, under.put, isListed),
        keeps: put.keeps & under.keeps,
        at: put.isOpen ? beforeStop(step) : this.#now.stop,
        isOpen: under.isOpen && put.keeps !== 0,
        passed: null,
      });
      this.#forget(variable);
    }
    for (const block of left.shows) this.#shown(block, afterStop(step));
  }
  /** What a call leaves in a variable where this stood before it. */
  #after({ fact, keeps }: Put, before: Fact, isListed: boolean): Fact {
    const put = isListed ? this.#facts.carrying(fact, before) : fact;
    return this.#facts.join(put, this.#kept(before, keeps));
  }
  #kept(fact: Fact, keeps: number): Fact {
    if (keeps === KEEPS_ALL) return fact;
    if (keeps === KEEPS_NULL) return this.#onlyNull(fact);
    return keeps === KEEPS_OTHER ? this.#facts.withoutNull(fact) : this.#facts.none;
  }
  /** Only as far as it is `null`, with the lists that stood there before: a later one carries the kind of their items. */
  #onlyNull({ now, may }: Fact): Fact {
    const values = this.#values;
    return this.#facts.of(
      values.onlyNull(now),
      values.join(values.onlyNull(now), values.lists(may)),
    );
  }
  /** The first time that a block is shown counts: from then on it may run at every stop. */
  #shown(block: Kind, at: Time): void {
    const { top } = this.#now;
    if (top.shown(block) === undefined) top.blocksShown.set(block, at);
  }

  // What stands in a variable.
  #hold(variable: Variable, fact: Fact, passed: Value | null = null): void {
    const { top, stop } = this.#now;
    top.entries.set(variable, { fact, put: fact, keeps: 0, at: stop, isOpen: false, passed });
  }
  /** What stands there now, as far as other code may have run since it was put there. */
  #stands(variable: Variable): Entry {
    const { top, stop } = this.#now;
    let own = top.entry(variable);
    if (own === undefined) {
      const isOwn = variable.owner === this.#kind.body;
      const fact = isOwn
        ? this.#facts.none
        : this.#calls.outside(variable, this.#kind, this.#region);
      const { none } = this.#facts;
      own = { fact, put: none, keeps: KEEPS_ALL, at: LONG_AGO, isOpen: false, passed: null };
      top.entries.set(variable, own);
    }
    if (own.at >= stop || variable.isConstant) return own;
    const { shown, any } = this.#putByBlocks(variable);
    const isOpen = own.isOpen || this.#kind.body.kind !== "file";
    const facts = this.#facts;
    const now: Entry = {
      ...own,
      fact: facts.join(own.fact, any),
      put: facts.join(own.put, shown),
      isOpen,
      passed: any === facts.none ? own.passed : null,
    };
    if (isSameEntry(own, now)) return own;
    const made = { ...now, at: stop };
    top.entries.set(variable, made);
    return made;
  }
  /**
   * What blocks may have put there at a stop: those that a line showed before it, and in a body that something else runs
   * any others too, since a body does not know what was shown before it began.
   */
  #putByBlocks(variable: Variable): { readonly shown: Fact; readonly any: Fact } {
    const facts = this.#facts;
    let [shown, any] = [facts.none, facts.none];
    for (const block of this.#mayHaveRun(variable)) {
      ask(block.kind.askers, this.#region);
      const put = block.kind.left.puts.get(variable);
      if (put === undefined) continue;
      any = facts.join(any, put.fact);
      if (block.isShown) shown = facts.join(shown, put.fact);
    }
    return { shown, any };
  }
  #mayHaveRun(variable: Variable): readonly { readonly kind: Kind; readonly isShown: boolean }[] {
    const { top, stop } = this.#now;
    const owner = this.#calls.ownerOf(variable, this.#kind);
    const all = this.#calls.storersOf(variable, owner, this.#region);
    this.#calls.charge(this.#kind, all.length);
    return all.flatMap((kind) => {
      const isShown = (top.shown(kind) ?? Infinity) <= stop;
      return isShown || this.#kind.body.kind !== "file" ? [{ kind, isShown }] : [];
    });
  }
  #read(variable: Variable): Fact {
    const { fact } = this.#stands(variable);
    const values = this.#values;
    if (variable.written !== null || values.lists(fact.now) !== values.none) return fact;
    // (what a list held before counts for a copy of a list only)
    return this.#facts.of(
      fact.now,
      values.only(fact.may, ({ kind }) => kind !== "list"),
    );
  }

  // What lines find out.
  #findingAt(key: string): Finding | null {
    const found = this.#now.top.finding(key) ?? null;
    if (found === null || found.at >= this.#now.stop) return found;
    return found.variables.every((variable) => this.#mayHaveRun(variable).length === 0)
      ? found
      : null;
  }
  #find(key: string, finding: Finding): void {
    this.#now.top.findings.set(key, finding);
    for (const variable of finding.variables) {
      const own = this.#keysOf.get(variable);
      if (own === undefined) this.#keysOf.set(variable, new Set([key]));
      else own.add(key);
    }
  }
  /** Another value stands in a variable, so what was found out with the one before it holds no more. */
  #forget(variable: Variable): void {
    const { top } = this.#now;
    for (const key of this.#keysOf.get(variable) ?? [])
      if ((top.finding(key) ?? null) !== null) top.findings.set(key, null);
  }
  #narrowed(part: Part, fact: Fact): Fact {
    const path = pathOf(part);
    const found = path === null ? null : this.#findingAt(path.key);
    if (found?.kind !== "part") return fact;
    return found.isNull ? this.#facts.null : this.#facts.withoutNull(fact);
  }
  /** Goes on one side of a test, if what is tested ever takes it. */
  #enterSide({ tested, by, nullOn }: Test, side: Side): void {
    const values = this.#values;
    const isNull = nullOn === side;
    const left = (value: Value): Value =>
      isNull ? values.onlyNull(value) : values.withoutNull(value);
    let decides: Value;
    if (tested.kind === "read") {
      const { variable } = tested;
      const own = this.#stands(variable);
      decides = left(own.passed ?? own.fact.now);
      const isDead = this.#looksAtDead && left(own.fact.now) === values.none;
      const narrowed = (fact: Fact): Fact =>
        isNull ? this.#onlyNull(fact) : this.#facts.withoutNull(fact);
      this.#now.top.entries.set(variable, {
        fact: isDead ? this.#meantBy(variable, isNull) : narrowed(own.fact),
        put: narrowed(own.put),
        keeps: own.keeps & (isNull ? KEEPS_NULL : KEEPS_OTHER),
        at: own.at,
        isOpen: own.isOpen,
        passed: own.passed === null ? null : left(own.passed),
      });
    } else {
      let { now } = this.#given(tested);
      // (an item that is not there counts as null in a test: ADR 0021 rule 4.6)
      if (now === values.none && this.#passesOver("absent", by)) now = values.null;
      decides = left(now);
      const path = pathOf(tested);
      const { stop } = this.#now;
      if (path !== null)
        this.#find(path.key, { kind: "part", isNull, at: stop, variables: path.variables });
    }
    if (decides === values.none) {
      this.#skip();
      return;
    }
    if (this.#now.runs < BEHIND) return;
    const sides = this.#kind.sides.get(by) ?? new Map<Side, Value>();
    this.#kind.sides.set(by, sides);
    sides.set(side, values.join(sides.get(side) ?? values.none, decides));
  }
  /** Nothing takes this side. */
  #skip(): void {
    this.#now.runs = this.#now.runs >= BEHIND ? LOOKED_AT : ENDED;
  }
  /** What a variable would hold on a side of a test that nothing takes. */
  #meantBy(variable: Variable, isNull: boolean): Fact {
    if (isNull) return this.#facts.null;
    const type = this.#values.withoutNull(this.#calls.typeOf(variable, this.#kind, this.#region));
    return this.#facts.plain(type === this.#values.none ? this.#values.unknown : type);
  }

  // Ways that part.
  #in<T>(moment: Moment, answer: () => T): T {
    const outer = this.#now;
    this.#now = moment;
    const given = answer();
    this.#now = outer;
    return given;
  }
  #part(turn: Fork): void {
    const before = this.#now;
    const choice = this.#choiceOf(turn);
    if (choice !== null)
      this.#find(choice.key, { kind: "asked", at: before.stop, variables: choice.variables });
    const [first, second] = [this.#arm(turn, "first"), this.#arm(turn, "second")];
    this.#now = before;
    const left = choice === null ? [] : this.#leftBy(choice, first, second);
    this.#join(turn, first, second);
    if (choice !== null && this.#findingAt(choice.key) !== null) this.#remember(choice, left);
  }
  #arm(turn: Fork, side: Side): Moment {
    const outer = this.#now;
    this.#now = { ...outer, top: new Layer(outer.top) };
    if (turn.runs !== "both" && turn.runs !== side) this.#skip();
    if (this.#goesOn(this.#now)) {
      if (turn.test !== null) this.#enterSide(turn.test, side);
      this.#choose(turn, side);
      this.#follow(turn[side]);
    }
    const end = this.#now;
    this.#now = outer;
    return end;
  }
  #goOnFrom({ top, stop, runs }: Moment): void {
    const now = this.#now;
    for (const [variable, entry] of top.entries) now.top.entries.set(variable, entry);
    for (const [block, at] of top.blocksShown) now.top.blocksShown.set(block, at);
    for (const [key, finding] of top.findings) now.top.findings.set(key, finding);
    [now.stop, now.runs] = [stop, runs];
  }
  /** Where two ways meet. */
  #join(turn: Fork, first: Moment, second: Moment): void {
    if (first.runs !== second.runs) this.#goOnFrom(first.runs > second.runs ? first : second);
    else if (!this.#goesOn(first)) this.#now.runs = first.runs;
    else this.#meet(first, second, afterStop({ number: turn.last }));
  }
  #meet(first: Moment, second: Moment, after: Time): void {
    const now = this.#now;
    const ways = [first, second] as const;
    const stop = Math.max(first.stop, second.stop);
    const { body } = this.#kind;
    const met: [Variable, Entry][] = [];
    for (const variable of new Set([...first.top.entries.keys(), ...second.top.entries.keys()])) {
      // (a variable that one way declares is not in sight behind it)
      const isLocal = ({ top }: Moment): boolean =>
        variable.owner === body && top.entry(variable) === undefined;
      if (ways.some(isLocal)) continue;
      const [a, b] = ways.map((way) => this.#in(way, () => this.#stands(variable)));
      const both = this.#both(a!, b!, stop);
      const before = now.top.entry(variable);
      if (before === undefined || !isSameEntry(before, { ...both, at: before.at }))
        met.push([variable, both]);
    }
    this.#calls.charge(this.#kind, met.length);
    const found: [string, Finding | null][] = [];
    for (const key of new Set([...first.top.findings.keys(), ...second.top.findings.keys()])) {
      const [a, b] = ways.map((way) => this.#in(way, () => this.#findingAt(key)));
      found.push([key, isSameFinding(a, b) && a !== null ? { ...a!, at: stop } : null]);
    }
    for (const [variable, entry] of met) now.top.entries.set(variable, entry);
    for (const [key, finding] of found)
      if (finding !== null || (now.top.finding(key) ?? null) !== null)
        now.top.findings.set(key, finding);
    for (const way of ways)
      for (const [block, at] of way.top.blocksShown) {
        // (a block that no stop of its own way met was met by none of the other way's)
        const own = at <= way.stop ? at : after;
        now.top.blocksShown.set(block, Math.min(own, now.top.blocksShown.get(block) ?? own));
      }
    [now.stop, now.runs] = [stop, first.runs];
  }
  #both(a: Entry, b: Entry, at: Time): Entry {
    const { values } = this.#facts;
    return {
      fact: this.#facts.join(a.fact, b.fact),
      put: this.#facts.join(a.put, b.put),
      keeps: a.keeps | b.keeps,
      at,
      isOpen: a.isOpen || b.isOpen,
      passed:
        a.passed === null || b.passed === null
          ? a.passed === b.passed
            ? null
            : values.join(a.passed ?? a.fact.now, b.passed ?? b.fact.now)
          : values.join(a.passed, b.passed),
    };
  }

  // The same condition asked twice (V30 §13; 196349 on #7927).
  /** A text that may show a list draws an element each time, so it makes no choice twice. */
  #choiceOf(turn: Fork): Choice | null {
    const choice = this.#calls.alike.choiceOf(turn);
    const mayDraw = ({ now }: Fact): boolean =>
      this.#values.lists(now) !== this.#values.none || this.#values.openIn(now) !== null;
    return choice?.shown.some((shown) => mayDraw(this.#given(shown))) === true ? null : choice;
  }
  /** The variables that the two sides of a condition leave something else in. Is asked before the ways meet. */
  #leftBy({ variables, isTurned }: Choice, first: Moment, second: Moment): readonly LeftBy[] {
    if (first.runs !== COMES || second.runs !== COMES) return [];
    const [one, other] = isTurned ? [second.top, first.top] : [first.top, second.top];
    return [...new Set([...one.entries.keys(), ...other.entries.keys()])].flatMap((variable) => {
      const [a, b] = [one.entry(variable)?.fact, other.entry(variable)?.fact];
      const isOther = a !== undefined && b !== undefined && a !== b;
      return isOther && !variables.includes(variable) ? [{ variable, first: a, second: b }] : [];
    });
  }
  /** Notes it for where the same condition is asked again. */
  #remember({ key, variables }: Choice, left: readonly LeftBy[]): void {
    const { stop } = this.#now;
    for (const { variable, first, second } of left) {
      this.#find(`${key}|${nameOfVariable(variable)}`, {
        kind: "choice",
        first,
        second,
        at: stop,
        variables: [...variables, variable],
      });
      const own = this.#choicesAt(key);
      if (own.in.has(variable)) continue;
      own.in.add(variable);
      this.#calls.turned(own.askers);
    }
  }
  #choicesAt(key: string): { readonly in: Set<Variable>; readonly askers: Askers } {
    const own = this.#choices.get(key) ?? { in: new Set(), askers: new Map() };
    this.#choices.set(key, own);
    return own;
  }
  /** On a side of a condition that was asked before, a variable holds what that side left in it. */
  #choose(turn: Fork, side: Side): void {
    const choice = this.#choiceOf(turn);
    if (choice === null) return;
    const isFirst = (side === "first") !== choice.isTurned;
    const own = this.#choicesAt(choice.key);
    ask(own.askers, this.#region);
    for (const variable of own.in) {
      const found = this.#findingAt(`${choice.key}|${nameOfVariable(variable)}`);
      if (found?.kind !== "choice") continue;
      const entry = this.#stands(variable);
      // (a test between them left less of it, which holds too)
      if (entry.fact !== this.#facts.join(found.first, found.second)) continue;
      const fact = isFirst ? found.first : found.second;
      const put = entry.put === entry.fact ? fact : entry.put;
      this.#now.top.entries.set(variable, { ...entry, fact, put });
    }
  }

  // Loops.
  #repeat(turn: Round): void {
    const before = this.#now;
    let loop = this.#loops.get(turn);
    if (loop === undefined) {
      const region = this.#region;
      const isLeftOut = turn.runs === "never" && !this.#looksAtDead;
      const lines = isLeftOut ? [turn.head] : [turn.head, [], ...linesOf(turn.body)];
      loop = new Loop(this.#kind, { region, line: region.line }, lines, turn);
      this.#loops.set(turn, loop);
    }
    const own = loop;
    const roundAt = goesRound(turn.first, turn.nested);
    own.over(before.top);
    this.#comeTo(own, before);
    do
      this.#walkLines(own, own.waits ? { ...before, stop: roundAt } : before, (line) => {
        if (line === SIDE && turn.runs === "never") this.#skip();
        if (line === SIDE && turn.test !== null && this.#goesOn(this.#now))
          this.#enterSide(turn.test, "first");
        if (line !== SIDE) this.#follow(own.lines[line]!);
      });
    while (turn.runs !== "never" && this.#goesRound(own, turn, before));
    this.#now = before;
    if (turn.runs === "surely" || turn.runs === "endlessly") this.#leaveBehind(own, turn);
    else this.#leaveByCondition(own, turn);
  }
  /** A loop that is come to once more, by another walk or a round of the loop around it. */
  #comeTo(loop: Loop, before: Moment): void {
    const was = loop.began;
    loop.began = { ...before };
    if (was === null) return;
    if (was.runs !== before.runs || (was.stop !== before.stop && !loop.waits)) loop.allAgain();
    loop.turnedSteps((step) => this.#given(step));
    for (const [variable] of loop.entries.turnedBelow())
      if (loop.entries.by(variable, HEAD) === undefined) loop.entries.turned(variable, HEAD);
    for (const variable of loop.heads) this.#atHead(loop, variable, this.#stands(variable));
    for (const [block, at] of loop.blocksShown.turnedBelow()) {
      const head = loop.blocksShown.by(block, HEAD);
      if (head === undefined) loop.blocksShown.turned(block, HEAD);
      else if (at !== undefined && at < head) loop.blocksShown.put(block, HEAD, at);
    }
    for (const [key] of loop.findings.turnedBelow())
      if (loop.findings.by(key, HEAD) === undefined) loop.findings.turned(key, HEAD);
  }
  #atHead(loop: Loop, variable: Variable, more: Entry): void {
    const head = loop.entries.by(variable, HEAD);
    const stop = loop.waits ? goesRound(loop.first, loop.nested) : loop.began!.stop;
    const both = this.#both(head ?? this.#stands(variable), more, stop);
    loop.heads.add(variable);
    loop.entries.put(variable, HEAD, both);
  }
  /** Brings what stands at the end of a round to where the next one begins, and tells whether a line finds something else. */
  #goesRound(loop: Loop, { first, nested }: Round, before: Moment): boolean {
    const last = loop.ends.at(-1)!;
    const isThrough = loop.ends.length === loop.count && !hasEnded(loop);
    if (!isThrough || last.runs === BEHIND || !this.#goesOn(last)) return false;
    this.#now = before;
    if (last.stop > before.stop && !loop.waits) {
      loop.waits = true;
      loop.allAgain();
    }
    for (const block of loop.blocksShown.moved) {
      const at = loop.blocksShown.before(block, loop.count);
      if (at === undefined) continue;
      const own = at <= last.stop ? LONG_AGO : afterRound(first, nested);
      if (own < (loop.blocksShown.by(block, HEAD) ?? Infinity))
        loop.blocksShown.put(block, HEAD, own);
    }
    loop.blocksShown.moved.clear();
    const end: Now = { ...last, top: new Layer(loop) };
    const moved = [...loop.entries.moved];
    loop.entries.moved.clear();
    for (const variable of moved) {
      // (a variable that a round declares begins anew in the next one)
      if (variable.owner === this.#kind.body && before.top.entry(variable) === undefined) continue;
      this.#atHead(
        loop,
        variable,
        this.#in(end, () => this.#stands(variable)),
      );
    }
    loop.entries.moved.clear();
    for (const key of loop.findings.moved) {
      const outside = before.top.finding(key) ?? null;
      const found = this.#in(end, () => this.#findingAt(key));
      if (outside !== null && !isSameFinding(outside, found)) loop.findings.put(key, HEAD, null);
    }
    loop.findings.moved.clear();
    return !loop.isDone;
  }
  /** Behind a loop that runs once at least: what stands at the end of a round. */
  #leaveBehind(loop: Loop, { runs }: Round): void {
    const { top } = this.#now;
    const last = loop.ends.at(-1)!;
    const isThrough = loop.ends.length === loop.count && !hasEnded(loop);
    if (isThrough) {
      for (const variable of loop.entries.keysBefore(loop.count))
        top.entries.set(variable, loop.entries.before(variable, loop.count)!);
      for (const block of loop.blocksShown.keysBefore(loop.count))
        top.blocksShown.set(block, loop.blocksShown.before(block, loop.count)!);
      for (const key of loop.findings.keysBefore(loop.count))
        top.findings.set(key, loop.findings.before(key, loop.count)!);
    }
    this.#now.stop = last.stop;
    if (!isThrough) this.#now.runs = ENDED;
    else this.#now.runs = runs === "endlessly" ? Math.min(last.runs, BEHIND) : last.runs;
  }
  /** Behind a loop that its condition ends: what stands once that was asked for the last time. */
  #leaveByCondition(loop: Loop, { test }: Round): void {
    const condition = loop.ends[CONDITION]!;
    const now = this.#now;
    const top = new Layer(now.top);
    for (const variable of loop.entries.keysBefore(SIDE))
      top.entries.set(variable, loop.entries.before(variable, SIDE)!);
    for (const block of loop.blocksShown.keysBefore(SIDE))
      top.blocksShown.set(block, loop.blocksShown.before(block, SIDE)!);
    for (const key of loop.findings.keysBefore(SIDE))
      top.findings.set(key, loop.findings.before(key, SIDE)!);
    this.#now = { ...condition, top };
    if (test !== null && this.#goesOn(this.#now)) this.#enterSide(test, "second");
    const end = this.#now;
    this.#now = now;
    this.#goOnFrom(end);
  }

  // Ways out.
  /** `step` is the `return`, or null at the last line. */
  #leave(step: Extract<Step, { kind: "return" }> | null, fact: Fact): void {
    const kind = this.#kind;
    const { body } = kind;
    if (body.kind === "file") return;
    const { places, levels } = this.#calls;
    const known = this.#facts.cut(fact, levels.ofResult(body));
    const isOneOfMany = step !== null && isChosen(step, (tested) => this.#given(tested));
    if (body.writtenResult === null && body.kind === "function" && !isOneOfMany)
      places.offer(places.of(body, kind.owner), step, kind, known);
    if (body.kind === "function") {
      const isWritten = body.writtenResult !== null;
      const settled = this.#calls.resultTypeOf(kind, this.#region);
      const taker = isOneOfMany
        ? this.#values.unknown
        : resultTaken(this.#values, known.now, settled);
      const type = isWritten ? settled : this.#wide(taker, known);
      const taken = this.#fitted(step?.value ?? null, isWritten ? fact : known, type, isWritten);
      const result = this.#facts.join(kind.result, this.#facts.cut(taken, levels.ofResult(body)));
      if (result !== kind.result) {
        kind.result = result;
        this.#calls.turned(kind.askers);
      }
    }
    if (this.#now.runs === COMES) kind.exits.set(step, this.#left());
  }
  #left(): Left {
    const { top, stop } = this.#now;
    const { body } = this.#kind;
    const shows = new Set(top.blocks());
    const variables = new Set(top.variables());
    for (const block of shows) {
      if (top.shown(block)! > stop) continue;
      ask(block.askers, this.#region);
      for (const variable of block.left.puts.keys()) variables.add(variable);
    }
    this.#calls.charge(this.#kind, variables.size + shows.size);
    const puts = new Map<Variable, Put>();
    for (const variable of variables) {
      if (variable.owner === body) continue;
      const { put, keeps, isOpen } = this.#stands(variable);
      if (put === this.#facts.none && keeps === KEEPS_ALL) continue;
      puts.set(variable, { fact: put, keeps, isOpen });
    }
    return { returns: true, waits: stop > LONG_AGO, puts, shows };
  }
}

const start = (): Now => ({ top: new Layer(NOTHING_BELOW), stop: LONG_AGO, runs: COMES });
/** Whether a line of a region is behind which nothing goes on. */
const hasEnded = ({ ends }: Region): boolean => ends.some(({ runs }) => runs === ENDED);
/** The lines of a way: what one line works out, another one does not use. */
function linesOf(way: Way): readonly Way[] {
  const lines: Turn[][] = [];
  for (const turn of way)
    if (turn.kind === "line" || lines.length === 0) lines.push([turn]);
    else lines.at(-1)!.push(turn);
  return lines;
}
