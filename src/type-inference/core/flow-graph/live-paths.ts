import type { WorkLedger } from "../budget.js";
import { each, steps } from "../charged-iteration.js";
import type { Dominators } from "./dominators.js";
import type { FlowGraph, FlowNode } from "./model.js";

/** What the corridor reads of a program (`CoreProgram`): the edges into a node, and which of them the checker follows. */
interface Ways {
  readonly flow: Pick<FlowGraph, "predecessors">;
  readonly dom: Dominators;
  liveWay(before: FlowNode, node: FlowNode): boolean;
}

/**
 * The code a live way from a fact's establishment at `from` passes before it reaches `to` (`liveCorridor`): the nodes
 * on such a way, `from` and `to` left out, and whether a way from `to` comes back to it before passing `from` again.
 */
export interface Corridor {
  readonly passes: (node: FlowNode) => boolean;
  readonly again: boolean;
}

/**
 * A walk's marks, kept across walks: a node is marked in the current walk when its mark is the walk's number; a
 * corridor answers only until the next walk.
 */
export interface CorridorScratch {
  readonly marks: Map<FlowNode, number>;
  walk: number;
}

/** Marks for a graph's nodes, made once and shared by its walks: each holds a node's mark once it is marked. */
export function corridorScratch(work: WorkLedger): CorridorScratch {
  work.charge("eventSteps");
  return { marks: new Map(), walk: 0 };
}

/**
 * The corridor from `from`, a live node dominating the live `to` (V30 §13, ADR 0021 rule 5.5): one walk back from `to`
 * over live edges (the builder's transfers: round ends, `continue`, `break`, `goto`, `exit`), stopping at `from`, whose
 * visit `to` reads makes the fact. Such a way stays in `from`'s dominator subtree until it passes `from`, so a node
 * outside it leaves the corridor unknown (`null`). Each node once, by an explicit stack; each node and edge charged.
 */
export function liveCorridor(
  program: Ways,
  work: WorkLedger,
  scratch: CorridorScratch,
  from: FlowNode,
  to: FlowNode,
): Corridor | null {
  work.charge("eventSteps");
  scratch.walk += 1;
  const walk = scratch.walk;
  const marks = scratch.marks;
  const passes = (node: FlowNode): boolean => {
    work.charge("eventSteps");
    return node !== from && node !== to && marks.get(node) === walk;
  };
  if (from === to) return { passes, again: false };
  const { flow, dom } = program;
  const low = dom.dfsIn(from);
  const high = dom.dfsOut(from);
  const stack: FlowNode[] = [];
  let again = false;
  let unknown = false;
  const take = (before: FlowNode, at: FlowNode): void => {
    work.charge("eventSteps");
    if (!program.liveWay(before, at)) return;
    if (before === from) return;
    if (before === to) {
      again = true;
      return;
    }
    if (marks.get(before) === walk) return;
    const position = dom.dfsIn(before);
    if (position <= low || position > high) {
      unknown = true;
      return;
    }
    marks.set(before, walk);
    stack.push(before);
  };
  for (const before of each(work, "eventSteps", flow.predecessors(to))) take(before, to);
  for (const _ of steps(work, "eventSteps", () => stack.length > 0 && !unknown)) {
    const at = stack.pop()!;
    for (const before of each(work, "eventSteps", flow.predecessors(at))) take(before, at);
  }
  if (unknown) return null;
  return { passes, again };
}
