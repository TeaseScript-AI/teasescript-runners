/** One kind of call: a body with the kinds of the values that its calls pass, and what was found of it. */
import type { Fact } from "./facts.js";
import type { Body, Call, NullTest, Show, Side, Statement, Step, Variable } from "./graph.js";
import type { Value } from "./values.js";

export interface Kind {
  readonly id: number;
  readonly body: Body;
  /** The kind whose line shows a block, and whose variables it shares. */
  readonly frame: Kind | null;
  /** What each parameter gets, or null where the calls leave it out. */
  readonly args: readonly (Fact | null)[];
  /** Whether only code that cannot run comes to it, or a look at code that no call takes. */
  readonly isAside: boolean;
  /** The kind that a look at its dead lines shares its variables with, or itself. */
  readonly owner: Kind;
  /** For such a look: whether that kind never takes one side of a test. */
  readonly leavesOut: boolean;
  /** What each step gave. */
  readonly given: Map<Step, Fact>;
  /** The steps and lines that some way comes to, and those that a look at dead lines came to behind the end of a way. */
  readonly came: Set<Step | Statement>;
  readonly dead: Set<Step | Statement>;
  /** Which sides of each test were taken, and what of the tested value took it. */
  readonly sides: Map<NullTest, Map<Side, Value>>;
  /** The steps to which nothing came that they can take, once all else was worked out. */
  readonly lost: Set<Step>;
  /** The kind that each call runs or each line shows. */
  readonly runs: Map<Call | Show, Kind>;
  /** What each parameter began with, for the blocks that share it. */
  readonly entered: Map<Variable, Fact>;
  readonly askersOfEntered: Askers;
  /** What it leaves behind on each way out of it, by the `return` that ends it, or null for its last line. */
  readonly exits: Map<Step | null, Left>;
  left: Left;
  result: Fact;
  readonly askers: Askers;
  /** The first line in the source that runs it, by the way that leads to it from the start of the script. */
  first: Way | null;
}
interface Way {
  readonly step: Call | Show;
  readonly from: Kind;
}
/** What a call left behind. */
export interface Left {
  /** Whether some way comes back. */
  readonly returns: boolean;
  readonly waits: boolean;
  readonly puts: ReadonlyMap<Variable, Put>;
  /** The blocks that it showed. */
  readonly shows: ReadonlySet<Kind>;
}
export interface Put {
  readonly fact: Fact;
  readonly keeps: number;
  /** Whether a block that was there before the call may have changed it since. */
  readonly isOpen: boolean;
}
export const NOTHING_LEFT: Left = {
  returns: false,
  waits: false,
  puts: new Map(),
  shows: new Set(),
};

/** The lines of one kind of call that ask: the one that is walked now, and how one is walked again. */
export interface Asker {
  readonly kind: Kind;
  readonly line: number;
  wake(line: number): void;
}
/** The lines that asked for something, to be walked again once it changes. */
export type Askers = Map<Asker, Set<number>>;
export function ask(askers: Askers, asker: Asker): void {
  const own = askers.get(asker);
  if (own === undefined) askers.set(asker, new Set([asker.line]));
  else own.add(asker.line);
}

/** The calls of two kinds in the order of the source, from the start of the script on (ADR 0021 rule 1.6). */
export function compareCalls(a: Kind, b: Kind): number {
  if (a === b) return 0;
  const [first, second] = [wayTo(a), wayTo(b)];
  for (let i = 0; i < first.length && i < second.length; i += 1)
    if (first[i] !== second[i]) return first[i]! - second[i]!;
  return first.length - second.length || a.id - b.id;
}
function wayTo(kind: Kind): readonly number[] {
  const way: number[] = [];
  for (let at = kind.first; at !== null; at = at.from.first) way.push(at.step.at);
  return way.reverse();
}
/** Notes a line that runs a kind, if it is the first of them. */
export function runBy(kind: Kind, way: Way): void {
  if (kind.first === null) {
    kind.first = way;
    return;
  }
  if (kind.first.step === way.step && kind.first.from === way.from) return;
  const [own, other] = [wayTo(kind), [...wayTo(way.from), way.step.at]];
  for (let i = 0; i < own.length && i < other.length; i += 1)
    if (own[i] !== other[i]) {
      if (other[i]! < own[i]!) kind.first = way;
      return;
    }
  if (other.length < own.length) kind.first = way;
}
