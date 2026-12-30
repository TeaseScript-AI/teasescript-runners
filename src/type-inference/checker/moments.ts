/**
 * What stands at a moment, on the ways that lead to it: in each variable, which blocks may be there to run, and what an
 * earlier line found out. A way writes down only what it changes, over what stood where it began.
 */
import type { Fact } from "./facts.js";
import type { Step, Variable } from "./graph.js";
import type { Kind } from "./kinds.js";
import type { Value } from "./values.js";

/** What stands in a variable. */
export interface Entry {
  readonly fact: Fact;
  /** As much of it as this body put there, or a block that it showed. */
  readonly put: Fact;
  /** Whether what stood there when the body began may stand there still: where it was `null`, and where not. */
  readonly keeps: number;
  /** Since when. What may run at a later stop may have changed it. */
  readonly at: Time;
  /** Whether a block may have changed it since this body put it there. */
  readonly isOpen: boolean;
  /** What the call gave for a parameter with a written type: it decides which side of a test runs (196338 on #9389). */
  readonly passed: Value | null;
}
export const [KEEPS_NULL, KEEPS_OTHER, KEEPS_ALL] = [1, 2, 3];
export const isSameEntry = (a: Entry, b: Entry): boolean =>
  a.fact === b.fact &&
  a.put === b.put &&
  a.keeps === b.keeps &&
  a.isOpen === b.isOpen &&
  a.passed === b.passed;

/**
 * What an earlier line found out, which holds as long as no line and no block stores into one of the variables: of a part
 * of a list whether it is `null`, and of a condition what a variable was left with on either side of it.
 */
export type Finding = { readonly at: Time; readonly variables: readonly Variable[] } & (
  | { readonly kind: "part"; readonly isNull: boolean }
  | { readonly kind: "choice"; readonly first: Fact; readonly second: Fact }
  /** That a condition was asked, and nothing changed since that it hangs on. */
  | { readonly kind: "asked" }
);
export const isSameFinding = (
  a: Finding | null | undefined,
  b: Finding | null | undefined,
): boolean =>
  a === b ||
  (a?.kind === "part" && b?.kind === "part" && a.isNull === b.isNull) ||
  (a?.kind === "asked" && b?.kind === "asked") ||
  (a?.kind === "choice" && b?.kind === "choice" && a.first === b.first && a.second === b.second);

/**
 * Moments by their place in the text, which is the order in which one way comes to them. A round of a loop begins at a
 * moment of its own, before the first step of the loop.
 */
export type Time = number;
const SLOTS = 1024;
type Numbered = Pick<Step, "number">;
const slot = (step: number, nth: number): Time => (step + 1) * SLOTS + nth;
/** Around a step: before other code can run there, when it runs, and after it. */
export const beforeStop = ({ number }: Numbered): Time => slot(number, 1021);
export const atStop = ({ number }: Numbered): Time => slot(number, 1022);
export const afterStop = ({ number }: Numbered): Time => slot(number, 1023);
/** Where a loop goes round: a stop of the round before it, and what that round did after it. */
export const goesRound = (first: number, nested: number): Time => slot(first, nested * 2);
export const afterRound = (first: number, nested: number): Time => slot(first, nested * 2 + 1);
/** Before every stop, for what was there at one already. */
export const LONG_AGO: Time = 0;

/** What a line can ask of the lines before it. `undefined` is what none of them says. */
export interface Below {
  readonly entry: (variable: Variable) => Entry | undefined;
  readonly shown: (block: Kind) => Time | undefined;
  readonly finding: (key: string) => Finding | null | undefined;
  readonly variables: () => Iterable<Variable>;
  readonly blocks: () => Iterable<Kind>;
}
export const NOTHING_BELOW: Below = {
  entry: () => undefined,
  shown: () => undefined,
  finding: () => undefined,
  variables: () => [],
  blocks: () => [],
};
/** What one way changed. A finding that no longer holds is null. */
export class Layer implements Below {
  readonly entries = new Map<Variable, Entry>();
  readonly blocksShown = new Map<Kind, Time>();
  readonly findings = new Map<string, Finding | null>();
  readonly #below: Below;

  constructor(below: Below) {
    this.#below = below;
  }
  entry(variable: Variable): Entry | undefined {
    return this.entries.get(variable) ?? this.#below.entry(variable);
  }
  shown(block: Kind): Time | undefined {
    return this.blocksShown.get(block) ?? this.#below.shown(block);
  }
  finding(key: string): Finding | null | undefined {
    const own = this.findings.get(key);
    return own === undefined ? this.#below.finding(key) : own;
  }
  *variables(): Iterable<Variable> {
    yield* this.entries.keys();
    yield* this.#below.variables();
  }
  *blocks(): Iterable<Kind> {
    yield* this.blocksShown.keys();
    yield* this.#below.blocks();
  }
}

export interface Moment {
  readonly top: Layer;
  /** The last moment at which other code could run, or 0. */
  readonly stop: Time;
  readonly runs: Runs;
}
/**
 * Whether the script comes to a moment. Where two ways meet, the one with the higher number goes on, and both where they
 * have the same.
 */
export type Runs = number;
/** Behind a `return` or an `exit`, or on a side that nothing takes: no way goes on from it. */
export const ENDED: Runs = 0;
/** It cannot run, and is read as it would run. */
export const LOOKED_AT: Runs = 1;
/** Behind a loop without an end or a call that never comes back: such code counts as code that may run (rule 1.11). */
export const BEHIND: Runs = 2;
export const COMES: Runs = 3;
