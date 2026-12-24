import type { FlowNode } from "../flow-graph/model.js";
import type { AnalysisFlow } from "../region/input.js";

/**
 * The nodes to visit, in sweeps over one order: by rank, then as they run, a node after those that lead to it but for a
 * loop's way back. A node whose turn has passed waits: for the next sweep where it was not visited yet, and otherwise
 * until no sweep is left (`again`). What many functions change one after the other is then one change to the code before
 * them.
 */
export class WorkQueue {
  readonly #turnOf: Uint32Array;
  readonly #byTurn: FlowNode[] = [];
  /** This sweep's turns, as a heap, and the next one's. */
  #now: number[] = [];
  #next: number[] = [];
  /** The turns that have passed of the nodes to visit again. */
  #later: number[] = [];
  readonly #waits: Uint8Array;
  readonly #visited: Uint8Array;
  #at: FlowNode | null = null;

  public constructor(flow: AnalysisFlow, rankOf: (node: FlowNode) => number) {
    this.#turnOf = new Uint32Array(flow.nodes.length);
    this.#waits = new Uint8Array(flow.nodes.length);
    this.#visited = new Uint8Array(flow.nodes.length);
    const byRank = new Map<number, FlowNode[]>();
    for (const node of asTheyRun(flow)) {
      const rank = rankOf(node);
      const ranked = byRank.get(rank);
      if (ranked === undefined) byRank.set(rank, [node]);
      else ranked.push(node);
    }
    for (const rank of [...byRank.keys()].sort((a, b) => a - b))
      for (const node of byRank.get(rank)!) {
        this.#turnOf[node.id] = this.#byTurn.length;
        this.#byTurn.push(node);
      }
  }

  /** The node being visited, `null` before the first. */
  public get at(): FlowNode | null {
    return this.#at;
  }

  public get waiting(): boolean {
    return this.#now.length > 0 || this.#next.length > 0 || this.#later.length > 0;
  }

  public has(node: FlowNode): boolean {
    return this.#waits[node.id] !== 0;
  }

  public add(node: FlowNode): void {
    if (this.#waits[node.id] !== 0) return;
    this.#waits[node.id] = 1;
    const turn = this.#turnOf[node.id]!;
    if (this.#at === null || turn <= this.#turnOf[this.#at.id]!)
      (this.#visited[node.id] === 0 ? this.#next : this.#later).push(turn);
    else push(this.#now, turn);
  }

  /** Lets the nodes to visit again have their turn, once `next` has none; whether there are any. */
  public again(): boolean {
    this.#next = this.#later;
    this.#later = [];
    return this.#next.length > 0;
  }

  /** The next node to visit, `undefined` once none waits but those of `again`. */
  public next(): FlowNode | undefined {
    if (this.#now.length === 0) {
      // (a sorted array is a heap)
      this.#now = this.#next.sort((a, b) => a - b);
      this.#next = [];
    }
    const turn = pop(this.#now);
    if (turn === undefined) return undefined;
    this.#at = this.#byTurn[turn]!;
    this.#waits[this.#at.id] = 0;
    this.#visited[this.#at.id] = 1;
    return this.#at;
  }
}

/** Every node a way leads to, after those that lead to it but for a loop's way back; then the rest as the source has them. */
function asTheyRun(flow: AnalysisFlow): readonly FlowNode[] {
  const ended: FlowNode[] = [];
  const met = new Set<FlowNode>([flow.program.entry]);
  const open = [{ node: flow.program.entry, next: 0 }];
  for (let top = open.at(-1); top !== undefined; top = open.at(-1)) {
    const to = flow.successors(top.node)[top.next++];
    if (to === undefined) {
      ended.push(top.node);
      open.pop();
    } else if (!met.has(to) && !flow.isDeadEdge(top.node, to)) {
      met.add(to);
      open.push({ node: to, next: 0 });
    }
  }
  const rest = flow.nodes.filter((node) => !met.has(node));
  return [...ended.reverse(), ...rest.sort(innerFirst)];
}

/** An expression after its parts, whether or not an edge joins them. */
function innerFirst(a: FlowNode, b: FlowNode): number {
  const [left, right] = [a.span, b.span];
  if (a.file !== b.file || left === null || right === null) return a.file - b.file || a.id - b.id;
  return (
    left.end.offset - right.end.offset || right.start.offset - left.start.offset || a.id - b.id
  );
}

function push(heap: number[], value: number): void {
  let at = heap.length;
  heap.push(value);
  while (at > 0) {
    const above = (at - 1) >> 1;
    if (heap[above]! <= value) break;
    heap[at] = heap[above]!;
    at = above;
  }
  heap[at] = value;
}

function pop(heap: number[]): number | undefined {
  const [least] = heap;
  const last = heap.pop();
  if (last === undefined || heap.length === 0) return least;
  let at = 0;
  for (;;) {
    let under = 2 * at + 1;
    if (under >= heap.length) break;
    if (under + 1 < heap.length && heap[under + 1]! < heap[under]!) under += 1;
    if (heap[under]! >= last) break;
    heap[at] = heap[under]!;
    at = under;
  }
  heap[at] = last;
  return least;
}
