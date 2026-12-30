/**
 * What may give what, by the text alone: which variables, results and list literals take their kinds from which others.
 * Two questions hang on it: how deep a list is known that goes into itself, and which place is settled first where places
 * take their types from each other.
 */
import { addTo, circlesOf, partsOf } from "./circles.js";
import {
  type Body,
  type Call,
  type List,
  operandsOf,
  type Script,
  type Step,
  type Variable,
} from "./graph.js";
import { isOpenIn, type Showing } from "./showing.js";
import type { Value } from "./values.js";

/** What has a type of its own, that its first value decides: a variable, the result of a body, the items of a literal. */
export type PlaceNode = Variable | Body | List;
type Node = Step | Variable | Body;

const isBody = (node: Node): node is Body => "way" in node;
const isVariable = (node: Node): node is Variable => node.kind === "variable";

/** The nodes whose value, or a part of it, a node gives: all that is ever stored into a variable, and what is returned. */
function giversOf(node: Node): readonly Node[] {
  if (isBody(node))
    return node.steps.flatMap((step) =>
      step.kind === "return" && step.value !== null ? [step.value] : [],
    );
  if (isVariable(node)) return storedInto(node);
  if (node.kind === "read") return [node.variable];
  if (node.kind === "call") return [node.callee];
  // (nothing but these gives a list, or anything else that hangs on what it takes)
  return node.kind === "list" || node.kind === "part" || node.kind === "each" || node.kind === "sum"
    ? operandsOf(node)
    : [];
}
function storedInto({ owner, parameter, stores }: Variable): readonly Step[] {
  const given: Step[] = stores.map((store) => (store.kind === "each" ? store : store.value));
  if (parameter === null) return given;
  if (parameter.fallback !== null) given.push(parameter.fallback.value);
  const { index } = parameter;
  return [
    ...given,
    ...owner.runBy.flatMap((run) => (run.kind === "call" ? run.args.slice(index, index + 1) : [])),
  ];
}

/** How many levels of a list are known, for each that goes deeper on every turn, and Infinity for any other. */
export interface Levels {
  readonly ofVariable: (variable: Variable) => number;
  /** So many of them are known whatever else enters: one deeper than the least deep list that does. */
  readonly leastOfVariable: (variable: Variable) => number;
  /** For a call that may lead to itself again. Any other runs once for each time that it is written, however deep. */
  readonly ofArgument: (call: Call, index: number) => number;
  readonly ofResult: (body: Body) => number;
}
/**
 * ADR 0021 rule 1.1: a list that a script puts into a list that it came out of stands a level deeper on each turn. It is
 * known as deep as what enters the circle, and as deep again as one literal on the way goes.
 */
export function levelsIn({ bodies, variables }: Script, showing: Showing): Levels {
  /** The type that is written for what a node gives, or null. */
  function writtenFor(node: Node): Value | null {
    const plan = isBody(node)
      ? node.writtenResult
      : isVariable(node)
        ? node.written
        : "variable" in node
          ? node.variable.written
          : null;
    return plan === null ? null : showing.ofPlan(plan);
  }
  function listGiversOf(node: Node): readonly Node[] {
    const written = writtenFor(node);
    // (nothing goes deeper there than is written)
    if ((written !== null && !isOpenIn(written)) || node.kind === "sum") return [];
    return giversOf(node);
  }
  const deepest = new Map<Node, number>();
  const known = new Map<Node, number>();
  const least = new Map<Node, number>();
  const steps = bodies.flatMap((body) => body.steps);
  // (what a node leads to stands before it, but for the others of its circle)
  for (const { members } of partsOf<Node>([...variables, ...bodies, ...steps], listGiversOf)) {
    const began = new Map<Node, number>();
    const own = new Set(members);
    let enters = 0;
    let entersLeast = Infinity;
    let literal = 0;
    let literals = 0;
    for (const node of members) {
      const written = writtenFor(node)?.depth ?? 0;
      let levels = Math.max(written, node.kind === "list" ? 1 : 0);
      enters = Math.max(enters, written);
      for (const giver of listGiversOf(node)) {
        if (own.has(giver)) continue;
        const depth = deepest.get(giver)!;
        enters = Math.max(enters, depth);
        if (depth > 0) entersLeast = Math.min(entersLeast, depth);
        levels = Math.max(levels, depth + turnOf(node));
      }
      began.set(node, levels);
      if (node.kind !== "list") continue;
      literals += 1;
      literal = Math.max(literal, writtenLevels(node));
    }
    const settled = settledDepths(began, listGiversOf, enters + literals);
    for (const node of members) {
      deepest.set(node, settled?.get(node) ?? enters + literal);
      if (settled !== null) continue;
      known.set(node, enters + literal);
      least.set(node, Math.min(enters, entersLeast) + literal);
    }
  }
  const levelsOf = (node: Node): number => known.get(node) ?? Infinity;
  const rounds = circlesOf(bodies, (body) =>
    body.steps.flatMap((step) =>
      step.kind === "call" ? [step.callee] : step.kind === "show" ? [step.block] : [],
    ),
  );
  const mayRunAgain = (from: Body, to: Body): boolean =>
    rounds.has(from) && rounds.get(from) === rounds.get(to);
  return {
    ofVariable: levelsOf,
    leastOfVariable: (variable) => least.get(variable) ?? Infinity,
    ofArgument: (call, index) =>
      mayRunAgain(call.body, call.callee) ? levelsOf(call.args[index]!) : Infinity,
    ofResult: (body) => (rounds.has(body) ? levelsOf(body) : Infinity),
  };
}
/** How much deeper than what gives it a node is, by the text: a literal puts it in a list, and an item comes out. */
function turnOf(node: Node): -1 | 0 | 1 {
  if (node.kind === "list") return 1;
  return node.kind === "part" || node.kind === "each" ? -1 : 0;
}
/**
 * How deep a list is at each node of a circle, from how deep it is there at first; null where some way round leads deeper
 * than it began. Then a list comes to be deeper than `most`: what enters, and each literal of the circle once.
 */
function settledDepths(
  depths: Map<Node, number>,
  next: (node: Node) => readonly Node[],
  most: number,
): ReadonlyMap<Node, number> | null {
  const takers = new Map<Node, Node[]>();
  for (const node of depths.keys())
    for (const giver of next(node)) if (depths.has(giver)) addTo(takers, giver, node);
  // (the last one first: that goes round a circle at once, where one after the other would go round it for each literal)
  const todo = [...depths.keys()];
  for (let node = todo.pop(); node !== undefined; node = todo.pop())
    for (const taker of takers.get(node) ?? []) {
      const depth = depths.get(node)! + turnOf(taker);
      if (depth <= depths.get(taker)!) continue;
      if (depth > most) return null;
      depths.set(taker, depth);
      todo.push(taker);
    }
  return depths;
}
/** How many literals stand in each other, down to this one. */
function writtenLevels(list: List): number {
  let levels = 1;
  for (let own = list; own.goesInto?.kind === "list"; own = own.goesInto) levels += 1;
  return levels;
}

/** That a body runs at all, which its calls decide and the lines that show it. */
interface Run {
  readonly kind: "run";
  readonly body: Body;
}
/** Which places wait for which: those that take their types from each other have one number, and one that they take from a lower one. */
export class Waiting {
  readonly #numbers = new Map<PlaceNode | Run, number>();
  readonly #circles = new Set<number>();
  /** The numbers that each number leads to. */
  readonly #below: number[][] = [];
  readonly #runs = new Map<Body, Run>();

  constructor({ bodies, variables }: Script) {
    for (const body of bodies) this.#runs.set(body, { kind: "run", body });
    const next = new Map<PlaceNode | Run, readonly (PlaceNode | Run)[]>();
    const nextOf = (node: PlaceNode | Run): readonly (PlaceNode | Run)[] => {
      let own = next.get(node);
      if (own === undefined) next.set(node, (own = this.#behind(node)));
      return own;
    };
    const lists = bodies.flatMap(({ steps }) => steps.filter((step) => step.kind === "list"));
    const parts = partsOf<PlaceNode | Run>([...variables, ...bodies, ...lists], nextOf);
    for (const [number, { members, isCircle }] of parts.entries()) {
      for (const member of members) this.#numbers.set(member, number);
      if (isCircle) this.#circles.add(number);
      const below = new Set(members.flatMap(nextOf).map((node) => this.#numbers.get(node)!));
      below.delete(number);
      this.#below.push([...below]);
    }
  }
  numberOf(node: PlaceNode): number {
    return this.#numbers.get(node)!;
  }
  isInCircle(node: PlaceNode): boolean {
    return this.#circles.has(this.numberOf(node));
  }
  /** Those of the numbers that lead to none of the others. */
  first(numbers: ReadonlySet<number>): ReadonlySet<number> {
    const leadsToOne: boolean[] = [];
    for (const below of this.#below)
      leadsToOne.push(below.some((number) => numbers.has(number) || leadsToOne[number]!));
    return new Set([...numbers].filter((number) => !leadsToOne[number]!));
  }
  /** The places that a place takes a kind from, or that decide whether what gives it one is reached. */
  #behind(node: PlaceNode | Run): readonly (PlaceNode | Run)[] {
    const found = new Set<PlaceNode | Run>();
    const next = new Set<Node>();
    const addWay = (step: Step): void => {
      for (let test = step.under; test !== null; test = test.tested.under) next.add(test.tested);
      found.add(this.#runs.get(step.body)!);
      // (a call runs once each of its arguments has come)
      if (step.kind === "call") for (const arg of step.args) next.add(arg);
    };
    if (node.kind === "run") node.body.runBy.forEach(addWay);
    else {
      if (isVariable(node)) node.stores.forEach(addWay);
      if (isBody(node)) node.steps.filter(({ kind }) => kind === "return").forEach(addWay);
      for (const giver of giversOf(node)) next.add(giver);
    }
    for (const each of next) {
      if (isVariable(each) || isBody(each) || each.kind === "list") found.add(each);
      else {
        if (each.kind === "call") addWay(each);
        for (const giver of giversOf(each)) next.add(giver);
      }
    }
    return [...found];
  }
}
