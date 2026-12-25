import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";

import type { DefinitionIndex } from "../../../src/type-inference/core/definitions.js";
import type { FlowNode, FlowRegion } from "../../../src/type-inference/core/flow-graph/model.js";
import { find, type Tree } from "../../../src/type-inference/core/moments/maps.js";
import type { Script } from "../../../src/type-inference/core/moments/script.js";
import {
  COLLECTIONS,
  LIST,
  OBJECT,
  OUTSIDE,
  PARTIAL,
  UNKNOWN,
  UNMET,
  type Value,
  type Values,
} from "../../../src/type-inference/core/moments/values.js";
import { NULL } from "../../../src/type-inference/core/narrowing/kind-bits.js";
import type { CoreProgram } from "../../../src/type-inference/core/program.js";
import type { PlaceId } from "../../../src/type-inference/graph.js";

/*
 * The finished walk against itself, with no run: does the start of a block, or where an owner goes on, lack a value that a
 * live variable holds (but for what a stop's own node stores), and does the walk find anything else when it runs on? It
 * leans on the built walk's line `class Walk {`, the names in `STATES` and the fields of its states: a rename there fails
 * the load or the first audit.
 */

type Variables = Tree<Value> | null;
interface State {
  readonly variables: Variables;
  readonly blocks: Variables;
}

/** What the finished walk holds. */
interface States {
  readonly values: Values;
  readonly script: Script;
  /** What holds at a node, over every way there; `null` where no way leads. */
  readonly at: (node: FlowNode) => State | null;
  readonly left: ReadonlyMap<FlowRegion, State>;
  readonly ended: ReadonlyMap<FlowRegion, State>;
  /** What a block may begin with; `null` where none begins. */
  readonly begins: { readonly variables: Variables } | null;
  /** What blocks gave the variables, but where the walk gave up on that. */
  readonly late: Variables;
  readonly parameters: ReadonlyMap<FlowRegion, readonly PlaceId[]>;
  readonly took: (place: PlaceId) => Value;
  /** Runs the walk on over every node: how many places its table held, and each place it answers otherwise, or only now. */
  readonly again: () => { readonly held: number; readonly changed: readonly PlaceId[] };
}

const STATES = `
  states() {
    return {
      values: this.#values,
      script: this.#script,
      at: (node) => this.#in[node.id] === undefined ? null : this.#joined(this.#in[node.id].yes, this.#in[node.id].no),
      left: this.#left,
      ended: this.#ended,
      begins: this.#meanwhile === null ? null : { variables: this.#begun() },
      late: this.#lateChanges > PATIENCE ? null : this.#late.variables,
      parameters: this.#parameters,
      took: (place) => this.#took(place),
      again: () => {
        const table = () => {
          const { seen, took } = this.found();
          return [...seen, ...took];
        };
        const before = new Map(table());
        for (const node of this.program.flow.nodes) if (node.mayRun) this.#queue.add(node);
        this.#run();
        const changed = table().filter(([place, value]) => before.get(place) !== value);
        return { held: before.size, changed: changed.map(([place]) => place) };
      },
    };
  }
`;
const WALK = new URL("../../../src/type-inference/core/moments/walk.js", import.meta.url);

/** `text` with `to` in place of `from`, which must stand in it once. */
function put(text: string, from: string, to: string): string {
  if (text.split(from).length !== 2)
    throw new Error(`The audit of the walk no longer finds this line once in it: ${from}`);
  return text.replace(from, () => to);
}

export type StatesOf = (program: CoreProgram, definitions: DefinitionIndex) => States;

/** The walk with its states handed out, and with `without`, a line of the built walk, left out. */
export async function auditedWalk(without?: string): Promise<StatesOf> {
  const audited = `${WALK.href}?audited=${encodeURIComponent(without ?? "")}`;
  const hooks = registerHooks({
    load(url, context, next) {
      if (url !== audited) return next(url, context);
      let source = put(readFileSync(WALK, "utf8"), "class Walk {\n", `class Walk {${STATES}`);
      if (without !== undefined) source = put(source, without, "");
      source +=
        "\nexport const statesOf = (program, definitions) => new Walk(program, definitions).states();\n";
      return { format: "module", source, shortCircuit: true };
    },
  });
  try {
    // EVIDENCE: invariant: the source above exports it, as `STATES` gives it.
    return ((await import(audited)) as { statesOf: StatesOf }).statesOf;
  } finally {
    hooks.deregister();
  }
}

/** What is held against what: each is among what blocks may begin with, but for the last three. */
export const RULES = [
  /** What a call or an entry leaves in a variable of its own. */
  "left",
  /** What a `let`, a loop or a call's parameter replaces. */
  "anew",
  /** What holds at a stop. */
  "stop",
  /** What a block gave. */
  "late",
  /** A variable of the caller holds after a call at least what it held before it. */
  "back",
  /** What a variable holds anywhere is among all it ever took. */
  "ever",
  /** What the walk found of a place is what it finds once more. */
  "again",
] as const;
type Rule = (typeof RULES)[number];

export interface Audit {
  /** What is missing somewhere, each with its rule, its variable and its line. */
  readonly found: readonly string[];
  /** How many values each rule held against something that may lack them. */
  readonly compared: Readonly<Record<Rule, number>>;
}

/**
 * Whether every value of `value` is one of `among`, as a read of either gives it (`Values`). A tree that the script builds
 * of its own result has no last level: a pair that is being compared above holds here too (`met`).
 */
function within(values: Values, value: Value, among: Value, met = new Set<string>()): boolean {
  if (value === among || value === values.nothing) return true;
  const pair = `${value.id}.${among.id}`;
  if (met.has(pair)) return true;
  met.add(pair);
  if (((among.marks & UNKNOWN) | (value.marks & UNMET)) !== 0) return true;
  if ((among.marks & UNMET) !== 0) return false;
  // (data from outside decides no kind, as little as what is not known)
  const open = (among.marks & OUTSIDE) !== 0;
  if (!open && ((value.marks & (OUTSIDE | UNKNOWN)) !== 0 || (value.kinds & ~among.kinds) !== 0))
    return false;
  if ((value.kinds & COLLECTIONS) !== 0)
    if (!within(values, values.element(value), values.element(among), met)) return false;
  // (a property that neither names is not known of an open object, and of another it is not there)
  const closed = !open && (among.marks & PARTIAL) === 0 && (among.kinds & ~(OBJECT | NULL)) === 0;
  if (closed && (value.marks & PARTIAL) !== 0) return false;
  for (const parts of [value.parts, among.parts])
    for (const [name] of values.trees.entries(parts))
      if (!within(values, values.part(value, name), values.part(among, name), met)) return false;
  // (a list whose places are known apart)
  if ((value.kinds & LIST) === 0 || !values.placed(among, 0)) return true;
  if (value.length !== among.length) return false;
  for (const [at] of values.trees.entries(among.cells))
    if (!within(values, values.cell(value, at), values.cell(among, at), met)) return false;
  return true;
}

/** Sets what the walk of `program` ended with against itself. */
export function audit(program: CoreProgram, definitions: DefinitionIndex, states: States): Audit {
  const { values, script, begins, took } = states;
  const { flow } = program;
  const { trees } = values;
  const found: string[] = [];
  const compared = { left: 0, anew: 0, stop: 0, late: 0, back: 0, ever: 0, again: 0 };
  const hold = (
    rule: Rule,
    place: PlaceId,
    node: FlowNode | null,
    value: Value,
    among: Value | null,
  ) => {
    if (among === null || value === values.nothing) return;
    if (((among.marks & UNKNOWN) | (value.marks & UNMET)) !== 0) return;
    // (among data from outside only a property that a test showed can lack a value)
    if ((among.marks & OUTSIDE) === 0) compared[rule] += 1;
    if (within(values, value, among)) return;
    const { kind } = program.place(place);
    const name = "name" in kind ? kind.name : kind.kind;
    found.push(
      `${rule}: ${name} at ${node === null ? "a block" : `${node.file}:${node.span?.start.line ?? node.kind}`}`,
    );
  };
  /** Holds what a variable has in a state, all it ever took where that is not known, against what blocks begin with. */
  const forBlocks = (rule: Rule, place: PlaceId, node: FlowNode | null, variables: Variables) => {
    if (begins !== null && find(script.kept, place) !== null)
      hold(rule, place, node, find(variables, place) ?? took(place), find(begins.variables, place));
  };
  const named = [...trees.entries(script.blockNames)].map(([place]) => place);
  const kept = [...trees.entries(script.kept)].map(([place]) => place);

  for (const region of flow.regions)
    for (const state of [states.left.get(region), states.ended.get(region)])
      for (const place of state === undefined ? [] : kept) {
        const owner = definitions.declaringCallable(place);
        // (a function left by a `goto` to a label is seen where its file ends)
        const jumped =
          region.kind === "file" && owner?.kind === "function" && owner.file === region.file;
        if (owner === region || (jumped && find(state!.variables, place) !== null))
          forBlocks("left", place, region.exit, state!.variables);
      }
  if (begins !== null)
    for (const [place, value] of trees.entries(states.late))
      if (find(script.blockNames, place) !== null)
        hold("late", place, null, value, find(begins.variables, place));

  for (const node of flow.nodes) {
    const state = states.at(node);
    if (state === null) continue;
    const { variables } = state;
    for (const [place, value] of trees.entries(variables))
      if (script.defined.has(place)) hold("ever", place, node, value, took(place));
    for (const { root, steps } of script.changesAt(node))
      if (steps.length === 0 && script.makes(node, root)) forBlocks("anew", root, node, variables);
    if (begins !== null && state.blocks !== null && script.stops(node) !== null)
      for (const place of named) {
        const value = find(variables, place) ?? took(place);
        hold("stop", place, node, value, find(begins.variables, place));
      }
    const site = script.enteringAt(node)?.site;
    if (site === undefined) continue;
    for (const callee of site.callees)
      for (const parameter of states.parameters.get(callee) ?? [])
        forBlocks("anew", parameter, node, variables);
    const after = states.at(site.callOut);
    if (after === null) continue;
    for (const [place, value] of trees.entries(after.variables)) {
      const owner = definitions.declaringCallable(place);
      const ofFile = owner?.kind === "file" && owner.file === node.file;
      if (owner === null || (owner !== flow.callableOf(node.region) && !ofFile)) continue;
      // (a function of the file may store in its variable)
      const stored = site.callees.some(
        (callee) =>
          callee.kind === "function" && find(script.reachOf(callee).writes, place) !== null,
      );
      if (!ofFile || !stored)
        hold("back", place, node, find(variables, place) ?? took(place), value);
    }
  }
  // (last, as it runs the walk on)
  const { held, changed } = states.again();
  compared.again = held;
  for (const place of changed) found.push(`again: ${program.place(place).label}`);
  return { found, compared };
}
