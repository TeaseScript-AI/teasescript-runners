import type { Answers } from "../answers.js";
import type { FlowNode } from "../flow-graph.js";

/**
 * The nodes a way over the flow graph's live edges reaches from the entry of every region but startup and from every
 * label, which a `goto` can reach whatever comes before it; a call counts as returning, also of a callee that never
 * does (ADR 0022 §4.3): its call-in reaches its call-out. `cut` leaves out an edge besides the dead ones, and `step` is
 * told each edge the walk reads.
 */
export function reachedNodes(
  answers: Answers,
  cut: (from: FlowNode, to: FlowNode) => boolean = () => false,
  step: () => void = () => {},
): Set<FlowNode> {
  const { graph } = answers;
  const returns = new Map<FlowNode, FlowNode>();
  for (const site of graph.sites) {
    step();
    returns.set(site.callIn, site.callOut);
  }
  const reached = new Set<FlowNode>();
  const pending: FlowNode[] = [];
  for (const region of graph.regions) {
    step();
    if (region.kind !== "startup") pending.push(region.entry);
  }
  for (const node of graph.nodes) {
    step();
    if (node.statement?.kind === "labelStatement") pending.push(node);
  }
  for (const root of pending) reached.add(root);
  for (let node = pending.pop(); node !== undefined; node = pending.pop()) {
    const returned = returns.get(node);
    for (const next of returned === undefined
      ? graph.successors(node)
      : [...graph.successors(node), returned]) {
      step();
      if (
        !reached.has(next) &&
        (next === returned || (!graph.isDeadEdge(node, next) && !cut(node, next)))
      ) {
        reached.add(next);
        pending.push(next);
      }
    }
  }
  return reached;
}
