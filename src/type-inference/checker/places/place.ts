/** What the pass for the kinds keeps: each place, each reading of a body, and each line of a reading. */
import type { Body, Call, Show, Step, Variable } from "../graph.js";
import type { Kinds } from "../kinds.js";
import { Arrivals, type Around } from "./arrivals.js";

/** One step in one reading: what comes out of it there. */
export interface Line {
  readonly reading: Reading;
  readonly step: Step;
  /** Empty as long as nothing is known of it. */
  kinds: Kinds;
  /**
   * That no kind of what the function was given comes here, so that the step gives nothing in this kind of call: its
   * kind hangs on a parameter of which the tests before it leave no side.
   */
  isAbsent: boolean;
  /** That a store may still settle a place whose kind it has. */
  isOpen: boolean;
}
/** What one line puts into a place. */
export interface Site {
  readonly line: Line;
  readonly kinds: Kinds;
}

/** A variable, or what a function gives back, in one reading. It has one type, from its first line on (ADR 0044, rule 1). */
export class Place {
  kinds: Kinds;
  /** What is in it whatever its stores bring: `null`, for a result where the text reaches the end of the function. */
  base: Kinds;
  isSettled: boolean;
  isWritten: boolean;
  /** The store that settled it; null where a written type or a call did. */
  by: Line | null = null;
  /** What a call brings to a parameter: its first value. */
  given: Kinds | null = null;
  /**
   * A copy of which the text does not show what was in its source: the place may hold another kind than that source, or
   * none (rule 10). `copied` is what the copy may have brought.
   */
  doubt: { readonly by: Line; copied: Kinds } | null = null;
  /** That the store which settled it does not count in the end, so that nobody knows its kind. */
  isLost = false;
  readonly sites = new Map<Line, Site>();
  /** That every store into it is read and none says a kind, so that nobody waits for one. */
  isQuiet = false;
  /** The lines that read it. */
  readonly readers = new Set<Line>();
  /** What has come to it so far, and where that can stand. */
  readonly arrivals: Arrivals;

  constructor(
    /** Null for a result. */
    readonly variable: Variable | null,
    readonly home: Reading,
    written: Kinds | null,
  ) {
    this.kinds = written ?? home.around.table.none;
    this.base = home.around.table.none;
    // (what stands in a variable of a function is of one reading of it, which reads every line that stores there)
    this.arrivals = new Arrivals(
      home.outer === null ? home.around : { ...home.around, isBegun: () => true },
    );
    this.isWritten = this.isSettled = written !== null;
  }
}

/**
 * One reading of a body: a function with certain kinds of arguments, a block where it is shown, or the file. Every fact
 * about a line belongs to one of them (#7927, 208744).
 */
export class Reading {
  readonly lines: readonly Line[];
  readonly result: Place;
  /** The reading that each call in it makes, and the one of each block that it shows. */
  readonly calls = new Map<Call, Reading>();
  readonly shows = new Map<Show, Reading>();
  /** The calls that make this one. */
  readonly callers = new Set<Line>();
  readonly #places = new Map<Variable, Place>();

  constructor(
    readonly body: Body,
    /** Whose variables it shares; null for the main file. */
    readonly outer: Reading | null,
    readonly around: Around,
    readonly number: number,
    /** What its arguments may be: null where a call leaves one out, and `absent` where none comes. */
    readonly given: readonly Given[],
  ) {
    this.lines = body.steps.map((step) => ({
      reading: this,
      step,
      kinds: around.table.none,
      isAbsent: false,
      isOpen: false,
    }));
    this.result = new Place(null, this, body.writtenResult?.kinds ?? null);
  }
  /** The line of a step of this body. */
  at(step: Step): Line {
    return this.lines[step.number]!;
  }
  // DEPTH: blocks that lines of other blocks show, which `compiler.checker-nesting` bounds.
  placeOf(variable: Variable): Place {
    if (this.body !== variable.owner && this.outer !== null) return this.outer.placeOf(variable);
    let own = this.#places.get(variable);
    if (own === undefined) {
      own = new Place(variable, this, variable.written?.kinds ?? null);
      this.#places.set(variable, own);
    }
    return own;
  }
  get places(): readonly Place[] {
    return [this.result, ...this.#places.values()];
  }
  /** Whether a call leaves this parameter to its default. */
  leavesOut(index: number): boolean {
    return this.given[index] === null;
  }
}
export type Given = Kinds | "absent" | null;
