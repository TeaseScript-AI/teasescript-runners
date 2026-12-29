import type { FlowEdge, PlanControlFlow } from "./control-flow.js";
import type { InstructionPlan } from "./model.js";
import { requiredInstructionTemporaries } from "./temporary-uses.js";

/**
 * The nodes a plan's temporary analyses solve over, one per instruction and then one per `repeat` or `for` loop's
 * re-entry, and their straight runs, each entered only at its first node: the analyses' shared decomposition, whose
 * work is linear in the plan's instructions and edges.
 */
export interface TemporaryRuns {
  instructionOf(node: number): number;
  /** The temporaries a node reads: a `repeat` or `for` loop's re-entry does not read the loop's expression again. */
  readsOf(node: number): ReadonlySet<number>;
  /** Each node's ways on, along the edges that continue in its frame. */
  readonly ways: readonly (readonly Way[])[];
  /** The instructions where a frame starts with no temporary set: each file's start and entry, each function's entry. */
  readonly seeds: readonly number[];
  readonly runOf: Int32Array;
  readonly runStarts: readonly number[];
  readonly runCount: number;
}

/** The nodes and runs of `plan`, whose control flow is `flow`. */
export function temporaryRuns(plan: InstructionPlan, flow: PlanControlFlow): TemporaryRuns {
  const instructions = plan.instructions;
  const count = instructions.length;
  // The nodes: one per instruction, then the re-entry of each repeat or for loop, which its own continues lead to.
  const reentryOf = new Map<number, number>();
  const loopOfReentry: number[] = [];
  instructions.forEach((instruction, index) => {
    if (instruction.kind === "loopStart" && instruction.loopKind !== "while") {
      reentryOf.set(index, count + loopOfReentry.length);
      loopOfReentry.push(index);
    }
  });
  const nodeCount = count + loopOfReentry.length;
  const instructionOf = (node: number): number =>
    node < count ? node : loopOfReentry[node - count]!;
  const readsOf = (node: number): ReadonlySet<number> => {
    const instruction = instructions[instructionOf(node)]!;
    const active = node >= count && instruction.kind === "loopStart" ? instruction.loopId : null;
    return requiredInstructionTemporaries(instruction, active);
  };

  const ways: (readonly Way[])[] = [];
  for (let node = 0; node < nodeCount; node += 1) ways.push(nodeWays(instructionOf(node)));

  // A straight run starts at a seed, at a node not entered from the node before it alone, and at every re-entry.
  const leader = new Uint8Array(nodeCount);
  const seeds: number[] = [];
  for (const file of plan.files) seeds.push(file.startInstruction, file.entryInstruction);
  for (const definition of plan.functions) seeds.push(definition.entryInstruction);
  for (const seed of seeds) if (seed < count) leader[seed] = 1;
  const predecessors = new Uint32Array(nodeCount);
  for (const out of ways)
    for (const way of out) predecessors[way.node] = predecessors[way.node]! + 1;
  for (let node = 0; node < nodeCount; node += 1) {
    const before = node >= 1 && node < count ? ways[node - 1]! : null;
    const fallsIn =
      before !== null && before.length === 1 && before[0]!.node === node && before[0]!.carries;
    if (node >= count || predecessors[node] !== 1 || !fallsIn) leader[node] = 1;
  }
  const runOf = new Int32Array(nodeCount);
  const runStarts: number[] = [];
  for (let node = 0; node < nodeCount; node += 1) {
    if (leader[node] === 1) runStarts.push(node);
    runOf[node] = runStarts.length - 1;
  }
  const runCount = runStarts.length;
  return { instructionOf, readsOf, ways, seeds, runOf, runStarts, runCount };

  /** The ways on from a node, each with whether it carries the node's temporaries or starts with none. */
  function nodeWays(at: number): readonly Way[] {
    const instruction = instructions[at]!;
    const out: Way[] = [];
    for (const { edge, target } of flow.successors(at)) {
      if (target === null) continue;
      const carries = edgeCarries(edge);
      if (carries === null) continue;
      // A continue of a repeat or for loop leads to its re-entry, which does not read the loop's expression.
      const loop = instructions[target];
      const reentry =
        edge.kind === "continue" &&
        instruction.kind === "loopControl" &&
        loop?.kind === "loopStart" &&
        loop.loopId === instruction.loopId
          ? reentryOf.get(target)
          : undefined;
      out.push({ node: reentry ?? target, carries });
    }
    return out;
  }
}

/** A way on from a node: the node it leads to, and whether it carries the temporaries (`false`: it starts with none). */
interface Way {
  readonly node: number;
  readonly carries: boolean;
}

/**
 * Whether an edge carries the temporaries on, or `false` where its target starts with none (a `goto` or a file
 * transfer, which start the activation afresh: `transfers.ts`); `null` where nothing in this frame continues along it
 * (a call into a function, whose region has its own start, a computed destination, which starts a file, or the end of
 * a function, file or session).
 */
function edgeCarries(edge: FlowEdge): boolean | null {
  switch (edge.kind) {
    case "next":
    case "true":
    case "false":
    case "jump":
    case "iterate":
    case "exhausted":
    case "continue":
    case "break":
    case "resume":
    case "supplied":
    case "omitted":
      return true;
    case "goto":
    case "transfer":
      return false;
    case "call":
    case "computed":
    case "return":
    case "end":
    case "exit":
      return null;
  }
  edge satisfies never;
  return null;
}

/**
 * A set of IDs as a binary trie over `[0, width)`: `null` holds none, `true` the one ID of its width-1 range,
 * and a pair the two halves. Sets share every unchanged subtree, so storing or clearing an ID makes one path of
 * O(log width) nodes, and no state is copied per instruction. A set is wrapped so that the solver's `null` stays
 * "not reached".
 */
type Trie = null | true | readonly [Trie, Trie];

export interface StoredSet {
  readonly root: Trie;
}

export const EMPTY: StoredSet = { root: null };

export class StoredTemporaries {
  /** The trie nodes made, for the growth test's work count. */
  public made = 0;
  /** The trie nodes `has` descended through, for the growth test's work count. */
  public read = 0;
  readonly #width: number;

  /** A set of the IDs below `count`. */
  public constructor(count: number) {
    let width = 1;
    while (width < count) width *= 2;
    this.#width = width;
  }

  public has(set: StoredSet, id: number): boolean {
    let node = set.root;
    let low = 0;
    let high = this.#width;
    while (node !== null && node !== true) {
      const middle = low + Math.floor((high - low) / 2);
      this.read += 1;
      if (id < middle) {
        node = node[0];
        high = middle;
      } else {
        node = node[1];
        low = middle;
      }
    }
    return node === true;
  }

  /** `set` with `id` stored or cleared; `set` itself when that changes nothing. */
  public with(set: StoredSet, id: number, stored: boolean): StoredSet {
    const root = this.#put(set.root, id, stored, 0, this.#width);
    return root === set.root ? set : { root };
  }

  /**
   * Every ID below `count`, the set storing each with `with` gives, in one pass: a range wholly below `count` is the one
   * full subtree of its width, made once and shared, so it makes O(log width) nodes.
   */
  public below(count: number): StoredSet {
    let level = 0;
    for (let width = 1; width < this.#width; width *= 2) level += 1;
    return { root: this.#below(count, 0, this.#width, level, [true]) };
  }

  /**
   * The temporaries stored in both; `left` itself exactly when every one it holds is in `right`, so a solver comparing
   * by identity sees the state change exactly when it does.
   */
  public intersect(left: StoredSet, right: StoredSet): StoredSet {
    const root = this.#intersect(left.root, right.root);
    return root === left.root ? left : root === right.root ? right : { root };
  }

  // Each recursion descends one level of the trie per call, so as deep as log2 of the width.
  #below(count: number, low: number, high: number, level: number, full: Trie[]): Trie {
    if (count <= low) return null;
    if (high <= count) {
      for (let made = full.length; made <= level; made += 1) {
        this.made += 1;
        full.push([full[made - 1]!, full[made - 1]!]);
      }
      return full[level]!;
    }
    const middle = low + (high - low) / 2;
    this.made += 1;
    return [
      this.#below(count, low, middle, level - 1, full),
      this.#below(count, middle, high, level - 1, full),
    ];
  }

  #put(node: Trie, id: number, stored: boolean, low: number, high: number): Trie {
    if (high - low === 1) return stored ? true : null;
    const middle = low + Math.floor((high - low) / 2);
    const pair = node === null || node === true ? null : node;
    const left = pair?.[0] ?? null;
    const right = pair?.[1] ?? null;
    const newLeft = id < middle ? this.#put(left, id, stored, low, middle) : left;
    const newRight = id < middle ? right : this.#put(right, id, stored, middle, high);
    if (newLeft === left && newRight === right) return node;
    if (newLeft === null && newRight === null) return null;
    this.made += 1;
    return [newLeft, newRight];
  }

  #intersect(left: Trie, right: Trie): Trie {
    if (left === right || left === null) return left;
    if (right === null) return null;
    if (left === true || right === true) return left === true && right === true ? true : null;
    const low = this.#intersect(left[0], right[0]);
    const high = this.#intersect(left[1], right[1]);
    if (low === left[0] && high === left[1]) return left;
    if (low === right[0] && high === right[1]) return right;
    if (low === null && high === null) return null;
    this.made += 1;
    return [low, high];
  }
}
