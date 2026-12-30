/**
 * The lines of a body or a loop, with what each of them put somewhere. They are kept from one walk to the next, and a line
 * is walked again only where something that it asked for has changed.
 */
import type { Fact } from "./facts.js";
import type { Step, Variable, Way } from "./graph.js";
import type { Asker, Kind } from "./kinds.js";
import {
  type Below,
  type Entry,
  type Finding,
  isSameEntry,
  isSameFinding,
  type Moment,
  NOTHING_BELOW,
  type Time,
} from "./moments.js";

/** What the lines of a region put under a key. The line that asks finds what the last one before it put there. */
class Track<K, V> {
  readonly #region: Region;
  readonly #isSame: (a: V | undefined, b: V | undefined) => boolean;
  readonly #askBelow: (key: K) => V | undefined;
  readonly #all = new Map<K, { readonly lines: number[]; readonly put: V[] }>();
  /** Which lines asked, and what none of the lines had put there when one did. */
  readonly #askers = new Map<K, Set<number>>();
  readonly #below = new Map<K, V | undefined>();
  /** The lines that asked for every key there is. */
  readonly #askersOfAll = new Set<number>();
  /** Where the last line that puts something there put something else. */
  readonly moved = new Set<K>();

  constructor(
    region: Region,
    isSame: (a: V | undefined, b: V | undefined) => boolean,
    askBelow: (key: K) => V | undefined,
  ) {
    this.#region = region;
    this.#isSame = isSame;
    this.#askBelow = askBelow;
  }
  readonly get = (key: K): V | undefined => {
    const { line } = this.#region;
    const askers = this.#askers.get(key);
    if (askers === undefined) this.#askers.set(key, new Set([line]));
    else askers.add(line);
    const own = this.before(key, line);
    if (own !== undefined) return own;
    const found = this.#askBelow(key);
    this.#below.set(key, found);
    return found;
  };
  /** What the lines before this one put there. */
  before(key: K, line: number): V | undefined {
    const own = this.#all.get(key);
    return own?.put[firstFrom(own.lines, line) - 1];
  }
  by(key: K, line: number): V | undefined {
    const own = this.#all.get(key);
    const i = own === undefined ? 0 : firstFrom(own.lines, line);
    return own?.lines[i] === line ? own.put[i] : undefined;
  }
  /** `undefined` where the line puts nothing there any more. */
  put(key: K, line: number, value: V | undefined): void {
    if (this.#isSame(this.by(key, line), value)) return;
    let own = this.#all.get(key);
    if (own === undefined) this.#all.set(key, (own = { lines: [], put: [] }));
    const i = firstFrom(own.lines, line);
    const isThere = own.lines[i] === line ? 1 : 0;
    if (own.lines.length === 0) this.#more(line);
    if (value === undefined) {
      own.lines.splice(i, isThere);
      own.put.splice(i, isThere);
    } else {
      own.lines.splice(i, isThere, line);
      own.put.splice(i, isThere, value);
    }
    this.turned(key, line);
  }
  /** Something else is found there after a line, as far as the next one that puts something there. */
  turned(key: K, line: number): void {
    const own = this.#all.get(key);
    const next = own?.lines[firstFrom(own.lines, line + 1)] ?? Infinity;
    for (const asker of this.#askers.get(key) ?? [])
      if (asker > line && asker <= next) this.#region.again(asker);
    if (next === Infinity) this.moved.add(key);
  }
  /** What is found below now where a line asked for it, if that is something else than it was. */
  turnedBelow(): readonly (readonly [K, V | undefined])[] {
    this.#more(HEAD);
    const turned: [K, V | undefined][] = [];
    for (const [key, was] of this.#below) {
      const now = this.#askBelow(key);
      if (this.#isSame(was, now)) continue;
      this.#below.set(key, now);
      turned.push([key, now]);
    }
    return turned;
  }
  *keysBefore(line: number): Iterable<K> {
    this.#askersOfAll.add(line);
    for (const [key, { lines }] of this.#all) if (lines.length > 0 && lines[0]! < line) yield key;
  }
  /** There may be keys that a line did not see when it asked for all of them. */
  #more(from: number): void {
    for (const asker of this.#askersOfAll) if (asker > from) this.#region.again(asker);
  }
}
/** The first of these numbers, which go up, that is not under `least`. */
function firstFrom(numbers: readonly number[], least: number): number {
  let [low, high] = [0, numbers.length];
  while (low < high) {
    const middle = (low + high) >> 1;
    if (numbers[middle]! < least) low = middle + 1;
    else high = middle;
  }
  return low;
}

export class Region implements Below, Asker {
  readonly kind: Kind;
  /** The line of the region around it on which it stands. */
  readonly #up: { readonly region: Region; readonly line: number } | null;
  readonly count: number;
  #below: Below = NOTHING_BELOW;
  /** The line that is walked, or was the last to be. */
  line = 0;
  /** How each line ended, as far as one was reached. */
  readonly ends: Moment[] = [];
  readonly entries = new Track<Variable, Entry>(
    this,
    (a, b) => a === b || (a !== undefined && b !== undefined && isSameEntry(a, b)),
    (key) => this.#below.entry(key),
  );
  readonly blocksShown = new Track<Kind, Time>(
    this,
    (a, b) => a === b,
    (key) => this.#below.shown(key),
  );
  readonly findings = new Track<string, Finding | null>(this, isSameFinding, (key) =>
    this.#below.finding(key),
  );
  /** The lines to walk again, and how many. */
  readonly #again: boolean[] = [];
  #left = 0;

  constructor(
    kind: Kind,
    up: { readonly region: Region; readonly line: number } | null,
    count: number,
  ) {
    this.kind = kind;
    this.#up = up;
    this.count = count;
  }

  // What a line can ask.
  readonly entry = this.entries.get;
  readonly shown = this.blocksShown.get;
  readonly finding = this.findings.get;
  *variables(): Iterable<Variable> {
    yield* this.entries.keysBefore(this.line);
    yield* this.#below.variables();
  }
  *blocks(): Iterable<Kind> {
    yield* this.blocksShown.keysBefore(this.line);
    yield* this.#below.blocks();
  }

  over(below: Below): void {
    this.#below = below;
  }
  /** A line has to be walked again. What asks behind the last one asks anew each time. */
  again(line: number): void {
    if (this.#again[line] === true || line >= this.count) return;
    this.#again[line] = true;
    this.#left += 1;
  }
  /** The same for the lines around it that it stands on. */
  // DEPTH: compiler.checker-statement-nesting.
  wake(line: number): void {
    this.again(line);
    this.#up?.region.wake(this.#up.line);
  }
  allAgain(): void {
    for (let line = 0; line < this.ends.length; line += 1) this.again(line);
  }
  /** Whether nothing is left to walk of the lines that were reached. */
  get isDone(): boolean {
    return this.#left === 0;
  }
  /**
   * The next line to walk, or Infinity: forward from the last one, and only then what that turned before it. So many lines
   * that each turn an earlier one cost one round more, and not one each.
   */
  next(goesOn: (end: Moment) => boolean): number {
    const { length } = this.ends;
    const isMore = length < this.count && (length === 0 || goesOn(this.ends[length - 1]!));
    const line =
      this.#firstAgain(this.line, length) ?? (isMore ? length : this.#firstAgain(0, length));
    if (line === null) return Infinity;
    if (line === length) return line;
    this.#again[line] = false;
    this.#left -= 1;
    return line;
  }
  #firstAgain(from: number, to: number): number | null {
    if (this.#left === 0) return null;
    for (let line = from; line < to; line += 1) if (this.#again[line] === true) return line;
    return null;
  }
  end(line: number, now: Moment): void {
    const was = this.ends[line];
    this.ends[line] = now;
    if (
      was !== undefined &&
      line + 1 < this.ends.length &&
      (was.stop !== now.stop || was.runs !== now.runs)
    )
      this.again(line + 1);
    for (const key of new Set([...(was?.top.findings.keys() ?? []), ...now.top.findings.keys()]))
      this.findings.put(key, line, now.top.findings.get(key));
    for (const key of new Set([
      ...(was?.top.blocksShown.keys() ?? []),
      ...now.top.blocksShown.keys(),
    ]))
      this.blocksShown.put(key, line, now.top.blocksShown.get(key));
    for (const key of new Set([...(was?.top.entries.keys() ?? []), ...now.top.entries.keys()]))
      this.entries.put(key, line, now.top.entries.get(key));
  }
}

/** Before the lines of a loop's body: its condition, and the side of its test that goes round. */
export const [CONDITION, SIDE] = [0, 1];
/** What stands where a round begins is put there by no line. */
export const HEAD = -1;
export class Loop extends Region {
  /** Its lines, the condition first. */
  readonly lines: readonly Way[];
  /** What it took from steps before it, and on which lines. */
  readonly #took = new Map<Step, { fact: Fact; readonly lines: Set<number> }>();
  readonly first: number;
  readonly nested: number;
  /** The variables in which something else stands where a round begins than before the loop. */
  readonly heads = new Set<Variable>();
  /** Whether other code may run in a round, so that a round begins behind such a moment. */
  waits = false;
  began: Moment | null = null;

  constructor(
    kind: Kind,
    up: { readonly region: Region; readonly line: number },
    lines: readonly Way[],
    { first, nested }: { readonly first: number; readonly nested: number },
  ) {
    super(kind, up, lines.length);
    this.lines = lines;
    this.first = first;
    this.nested = nested;
  }
  takes(step: Step, fact: Fact): void {
    const own = this.#took.get(step);
    if (own === undefined) this.#took.set(step, { fact, lines: new Set([this.line]) });
    else own.lines.add(this.line);
  }
  /** Marks the lines that took something else from a step before the loop. */
  turnedSteps(now: (step: Step) => Fact): void {
    for (const [step, took] of this.#took) {
      const fact = now(step);
      if (fact === took.fact) continue;
      took.fact = fact;
      for (const line of took.lines) this.again(line);
    }
  }
}
