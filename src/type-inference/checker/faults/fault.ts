/** Something that can go wrong at a line, before anybody has asked whether it comes. */
import type { Body, Step } from "../graph.js";
import type { Kinds } from "../kinds.js";

/**
 * `sure`: the text settles it, whether the line runs or not (ADR 0044, rules 1, 5 and 7). `asked`: whether such a value
 * comes there is for the following. `unknown`: nobody can tell, as of a value from outside. `playsOn`: the play goes on
 * with it (rule 9).
 */
export type Weight = "sure" | "asked" | "unknown" | "playsOn";
/** The heavier first: what one kind of call makes of a line is not taken away by what another one makes of it. */
const WEIGHTS: readonly Weight[] = ["sure", "asked", "unknown", "playsOn"];

export interface Fault {
  /** The line that is told. */
  readonly step: Step;
  /** Tells apart what may go wrong in two ways at one step. */
  readonly name: string;
  /** The value that it is about; null where it is about the line itself. */
  readonly of: Step | null;
  /** The sides of that value which go wrong. */
  readonly wrong: Kinds;
  readonly weight: Weight;
  readonly text: string;
  /** Whether it stands in what nothing starts yet: then it is a warning (rule 5). */
  readonly isUncalled: boolean;
}
/** A function that says it gives a value and can end without one. */
export interface Broken {
  readonly body: Body;
  readonly isUncalled: boolean;
}

/** The faults of a script: one for each line and value, whatever kinds of call come there. */
export class Found {
  readonly #all = new Map<Step, Map<string, Fault>>();

  add(fault: Fault): void {
    let own = this.#all.get(fault.step);
    if (own === undefined) this.#all.set(fault.step, (own = new Map()));
    const key = `${fault.name} ${fault.of?.number ?? ""}`;
    const had = own.get(key);
    own.set(key, had === undefined ? fault : joined(had, fault));
  }
  get all(): readonly Fault[] {
    return [...this.#all.values()].flatMap((own) => [...own.values()]);
  }
}
function joined(had: Fault, more: Fault): Fault {
  const [first, second] =
    WEIGHTS.indexOf(more.weight) < WEIGHTS.indexOf(had.weight) ? [more, had] : [had, more];
  const wrong = first.weight === second.weight ? first.wrong.or(second.wrong) : first.wrong;
  return { ...first, wrong, isUncalled: had.isUncalled && more.isUncalled };
}
