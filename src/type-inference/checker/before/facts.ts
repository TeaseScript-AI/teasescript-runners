/** What the walk through each body has to know of the other ones: what they read, store into and leave changed. */
import { changedBy, variablesIn, waitingIn } from "../changes.js";
import type { Body, Script, Step, Variable } from "../graph.js";
import type { Allowed } from "../allowed.js";
import { askedOf } from "./asked.js";
import { earlyOf, followedOf } from "./followed.js";
import type { Gone } from "./tests.js";

/**
 * What is followed of a variable. `all`: what may stand in it. `bare`, of one that can be left empty: the line that may
 * have left it without an item, as long as nothing surely went in since; any whole value counts as such a line.
 */
export interface Key {
  readonly variable: Variable;
  readonly of: "all" | "bare";
}
/**
 * The keys that a body may leave changed, each with what may be left of what stood there before, or null. Null as long
 * as no way to its end is found.
 */
export type Leaves = ReadonlyMap<Key, Allowed | null> | null;

const storedBy = (step: Step): Variable | null =>
  step.kind === "store" || step.kind === "each" ? step.variable : null;

export class Facts {
  readonly keys: ReadonlyMap<Variable, readonly [all: Key, bare: Key | null]>;
  /** The variables that a line can use before their own line has run. */
  readonly early: ReadonlySet<Variable>;
  /** What is gone of the tests behind a call of each body, and behind a wait. */
  readonly gone: ReadonlyMap<Body, Gone>;
  readonly goneByBlocks: Gone;
  /** The followed variables that it reads, itself or in what it calls or shows. */
  readonly reads: ReadonlyMap<Body, ReadonlySet<Variable>>;
  readonly waiting: ReadonlySet<Body>;
  readonly readByBlocks: ReadonlySet<Key>;
  readonly leaves: Map<Body, Leaves>;

  constructor(script: Script) {
    const { bodies } = script;
    const asked = askedOf(script);
    this.early = earlyOf(script);
    this.keys = new Map(
      [...followedOf(script, asked), ...this.early].map((variable) => [
        variable,
        [{ variable, of: "all" }, asked.has(variable) ? { variable, of: "bare" } : null],
      ]),
    );
    const stores = variablesIn(script, storedBy, false);
    const changes = variablesIn(script, (step) => changedBy(step)?.variable ?? null, false);
    this.gone = new Map(
      bodies.map((body) => [body, { stored: stores.get(body)!, changed: changes.get(body)! }]),
    );
    const readBy = (step: Step): Variable | null =>
      step.kind === "read" && this.keys.has(step.variable) ? step.variable : null;
    this.reads = variablesIn(script, readBy, true);
    this.waiting = waitingIn(script);
    const blocks = bodies.filter(({ kind }) => kind === "block");
    this.goneByBlocks = {
      stored: new Set(blocks.flatMap((each) => [...stores.get(each)!])),
      changed: new Set(blocks.flatMap((each) => [...changes.get(each)!])),
    };
    this.readByBlocks = new Set(blocks.flatMap((each) => this.keysReadIn(each)));
    this.leaves = new Map(bodies.map((body) => [body, null]));
  }
  keysReadIn(body: Body): readonly Key[] {
    return [...this.reads.get(body)!].flatMap((variable) => this.keysOf(variable));
  }
  keysOf(variable: Variable): readonly Key[] {
    const [all, bare] = this.keys.get(variable) ?? [];
    return [all, bare].filter((key) => key !== undefined && key !== null);
  }
  /** The keys that a step changes itself. (what it calls is not in it) */
  changedBy(step: Step): readonly Key[] {
    const changed = changedBy(step);
    return changed === null ? [] : this.keysOf(changed.variable);
  }
}
