/** What every part of the work uses, and nothing that is found changes but the count of the work. */
import { Sums } from "./cases.js";
import { Choices, type ChoicesListener } from "./choices.js";
import { Facts } from "./facts.js";
import { type Levels, levelsIn } from "./givers.js";
import type { Script } from "./graph.js";
import type { Kind } from "./kinds.js";
import { Needs } from "./needs.js";
import { Showing } from "./showing.js";
import { Values } from "./values.js";

/** So many things that a walk only looks at cost as much as one step (`compiler.checker-work-allowance`). */
const LOOKS_A_STEP = 64;

export class Tools {
  readonly #charge: (kind: Kind, work: number) => void;
  #looked = 0;
  /** The kind of which something was counted last. */
  #last: Kind | null = null;
  readonly script: Script;
  readonly values = new Values((many) => this.looks(many));
  readonly facts = new Facts(this.values);
  readonly choices: Choices;
  readonly sums: Sums;
  readonly showing = new Showing(this.values);
  readonly levels: Levels;
  readonly needs: Needs;

  constructor(script: Script, charge: Tools["charge"], listener: ChoicesListener | null) {
    this.script = script;
    this.#charge = charge;
    this.choices = new Choices(script.variables, listener);
    this.sums = new Sums(this.facts, this.choices);
    this.levels = levelsIn(script, this.showing);
    this.needs = new Needs(script);
  }
  /** Counts work, in the unit of the work limit: a step that is gone through, or what a call or a way hands on. */
  charge(kind: Kind, work: number): void {
    this.#last = kind;
    this.#charge(kind, work);
  }
  /**
   * Counts what a walk only looks at: a kind in a value, a store of a place, a call held against another one. No step bounds such a
   * walk, so where nothing counts it a compile could go on without an end.
   */
  looks(many: number, kind: Kind | null = this.#last): void {
    this.#looked += many;
    if (this.#looked < LOOKS_A_STEP || kind === null) return;
    const work = Math.floor(this.#looked / LOOKS_A_STEP);
    this.#looked %= LOOKS_A_STEP;
    this.charge(kind, work);
  }
}
