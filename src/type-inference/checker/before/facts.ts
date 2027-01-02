/** What the walk through each body has to know of the other ones: what they read, store into and leave changed. */
import { changedBy, variablesIn, waitingIn } from "../changes.js";
import type { Body, Script, Step, Variable } from "../graph.js";
import { askedOf } from "./asked.js";

/**
 * What is followed of an asked variable. `all`: what may stand in it. `bare`: the line that may have left it without an
 * item, as long as nothing surely went in since; any whole value counts as such a line.
 */
export interface Key {
  readonly variable: Variable;
  readonly of: "all" | "bare";
}
/**
 * The keys that a body may leave changed, each with whether what stood there before may be left too. Null as long as no
 * way to its end is found.
 */
export type Leaves = ReadonlyMap<Key, boolean> | null;

const storedBy = (step: Step): Variable | null =>
  step.kind === "store" || step.kind === "each" ? step.variable : null;

export class Facts {
  readonly keys: ReadonlyMap<Variable, readonly [all: Key, bare: Key]>;
  /** The variables that a body stores into, itself or in what it calls. */
  readonly stores: ReadonlyMap<Body, ReadonlySet<Variable>>;
  /** The asked variables that it reads, itself or in what it calls or shows. */
  readonly reads: ReadonlyMap<Body, ReadonlySet<Variable>>;
  readonly waiting: ReadonlySet<Body>;
  readonly storedByBlocks: ReadonlySet<Variable>;
  readonly readByBlocks: ReadonlySet<Key>;
  readonly leaves: Map<Body, Leaves>;

  constructor(script: Script) {
    const { bodies } = script;
    this.keys = new Map(
      [...askedOf(script)].map((variable) => [
        variable,
        [
          { variable, of: "all" },
          { variable, of: "bare" },
        ],
      ]),
    );
    this.stores = variablesIn(script, storedBy, false);
    const readBy = (step: Step): Variable | null =>
      step.kind === "read" && this.keys.has(step.variable) ? step.variable : null;
    this.reads = variablesIn(script, readBy, true);
    this.waiting = waitingIn(script);
    const blocks = bodies.filter(({ kind }) => kind === "block");
    this.storedByBlocks = new Set(blocks.flatMap((each) => [...this.stores.get(each)!]));
    this.readByBlocks = new Set(blocks.flatMap((each) => this.keysReadIn(each)));
    this.leaves = new Map(bodies.map((body) => [body, null]));
  }
  keysReadIn(body: Body): readonly Key[] {
    return [...this.reads.get(body)!].flatMap((variable) => this.keys.get(variable)!);
  }
  /** The keys that a step changes itself. (what it calls is not in it) */
  changedBy(step: Step): readonly Key[] {
    const changed = changedBy(step);
    return (changed !== null && this.keys.get(changed.variable)) || [];
  }
}
