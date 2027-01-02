/** What the rounds of a loop may do, for the moment at which the walk comes to its head. */
import { isPause } from "../changes.js";
import type { Loop, Sides, Step, Variable, Way } from "../graph.js";
import { eachStep } from "../ways.js";
import type { Facts, Key } from "./facts.js";

export interface Rounds {
  readonly changes: ReadonlySet<Key>;
  /** The variables into which a line stores, or a block that may run there. */
  readonly stores: ReadonlySet<Variable>;
  /** Whether the script can wait in a round and come back to the head. */
  readonly waits: boolean;
}
export function roundsOf(loop: Loop, facts: Facts): Rounds {
  const changes = new Set<Key>();
  const stores = new Set<Variable>();
  const take = (step: Step): void => {
    for (const key of facts.changedBy(step)) changes.add(key);
    if (step.kind === "store" || step.kind === "each") stores.add(step.variable);
    if (isPause(step)) for (const each of facts.storedByBlocks) stores.add(each);
    if (step.kind !== "call") return;
    for (const key of facts.leaves.get(step.callee)?.keys() ?? []) changes.add(key);
    for (const each of facts.stores.get(step.callee)!) stores.add(each);
    if (facts.waiting.has(step.callee)) for (const each of facts.storedByBlocks) stores.add(each);
  };
  eachStep(loop.head, take);
  eachStep(loop.body, take);
  return { changes, stores, waits: new Waits(facts).comesBack(loop) };
}

/** Whether the script has waited when it comes to the end of a way; null where it never comes there. */
type Waited = boolean | null;
const anyOf = (ends: readonly Waited[]): Waited => {
  const coming = ends.filter((each) => each !== null);
  return coming.length === 0 ? null : coming.includes(true);
};
class Waits {
  /** Where the lines of the loop that is looked at leave its round. */
  #left: Waited[] = [];
  constructor(private readonly facts: Facts) {}

  comesBack(loop: Loop): boolean {
    return this.#rounds(loop, false).includes(true);
  }
  /** How the script comes to the end of the head, and of each round. */
  #rounds({ head, body }: Loop, waited: boolean): readonly Waited[] {
    const outer = this.#left;
    this.#left = [];
    const first = this.#along(head, waited);
    const end = first === null ? null : this.#along(body, first);
    const all = [first, end, ...this.#left];
    this.#left = outer;
    return all;
  }
  // DEPTH: ways in ways, which `compiler.checker-nesting` bounds.
  #along(way: Way, start: boolean): Waited {
    let waited: Waited = start;
    for (const turn of way) {
      if (waited === null) return null;
      switch (turn.kind) {
        case "step":
          waited = this.#step(turn.step, waited);
          break;
        case "fork": {
          const ends: Waited[] = [];
          for (const branch of turn.branches) {
            if (waited !== null) waited = this.#along(branch.head, waited);
            if (waited !== null && branch.runs !== "never")
              ends.push(this.#along(branch.way, waited));
            if (branch.runs === "always") waited = null;
          }
          if (waited !== null) ends.push(this.#along(turn.last, waited));
          waited = anyOf(ends);
          break;
        }
        case "loop":
          waited = anyOf([waited, ...this.#rounds(turn, waited)]);
          break;
        case "either":
          waited = anyOf([waited, this.#along(turn.way, waited)]);
          break;
        case "logic":
          waited = this.#sides(turn.step.sides, waited);
          break;
        case "break":
        case "continue":
          this.#left.push(waited);
          return null;
        case "line":
          break;
      }
    }
    return waited;
  }
  #step(step: Step, waited: boolean): Waited {
    if (step.kind === "return" || step.kind === "exit") return null;
    if (step.kind !== "call") return waited || isPause(step);
    if (this.facts.leaves.get(step.callee) === null) return null;
    return waited || this.facts.waiting.has(step.callee);
  }
  #sides(sides: Sides, start: boolean): Waited {
    if (sides.kind === "plain") return this.#along(sides.way, start);
    if (sides.kind === "not") return this.#sides(sides.of, start);
    const [first, ...others] = sides.parts;
    let waited = this.#sides(first!, start);
    for (const each of others)
      if (waited !== null) waited = anyOf([waited, this.#sides(each, waited)]);
    return waited;
  }
}
