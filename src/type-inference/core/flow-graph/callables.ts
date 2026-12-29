import type { FlowGraphBuilder } from "../flow-graph.js";
import { edgeKey } from "./keys.js";
import type { Callable, Entrance, FlowNode } from "./model.js";

export function entrancesOf(builder: FlowGraphBuilder): readonly Entrance[] {
  const entrance = (node: FlowNode, parts: Pick<Entrance, "kind" | "into" | "jump">): Entrance => ({
    ...parts,
    node,
    from: builder.callableOf[node.region] ?? null,
    inBlock: builder.regions[node.region]!.kind === "handler",
  });
  return [
    ...builder.sites.map(({ callIn, callees }) =>
      entrance(callIn, { kind: "call", into: callees, jump: null }),
    ),
    ...builder.jumps.map((jump) =>
      entrance(jump.node, { kind: jump.kind, into: jump.files, jump }),
    ),
  ];
}

/**
 * The callables in a cycle of calls and file transfers, which may run in several activations at once: the strongly
 * connected components of the graph from each callable to those it may run in (Tarjan, iteratively). A file that a
 * `goto` starts runs in place of the file it leaves, inside whatever called that one.
 */
export function recursion(
  entrances: readonly Entrance[],
  callables: readonly Callable[],
): ReadonlySet<Callable> {
  const recursive = new Set<Callable>();
  const callers = new Map<Callable, Callable[]>();
  for (const { kind, from, into } of entrances)
    if (kind !== "label" && from !== null) for (const callee of into) append(callers, callee, from);
  const index = new Map<Callable, number>();
  const low = new Map<Callable, number>();
  const onStack = new Set<Callable>();
  const stack: Callable[] = [];
  let counter = 0;
  const enter = (
    callable: Callable,
    frames: { callable: Callable; next: number; edges: readonly Callable[] }[],
  ): void => {
    index.set(callable, counter);
    low.set(callable, counter);
    counter += 1;
    stack.push(callable);
    onStack.add(callable);
    frames.push({ callable, next: 0, edges: callers.get(callable) ?? [] });
  };
  for (const root of callables) {
    if (index.has(root)) continue;
    const frames: { callable: Callable; next: number; edges: readonly Callable[] }[] = [];
    enter(root, frames);
    while (frames.length > 0) {
      const frame = frames.at(-1)!;
      if (frame.next < frame.edges.length) {
        const other = frame.edges[frame.next]!;
        frame.next += 1;
        if (other === frame.callable) recursive.add(other);
        if (!index.has(other)) enter(other, frames);
        else if (onStack.has(other))
          low.set(frame.callable, Math.min(low.get(frame.callable)!, index.get(other)!));
        continue;
      }
      frames.pop();
      const parent = frames.at(-1);
      if (parent !== undefined)
        low.set(parent.callable, Math.min(low.get(parent.callable)!, low.get(frame.callable)!));
      if (low.get(frame.callable) === index.get(frame.callable)) {
        const members: Callable[] = [];
        let member: Callable;
        do {
          member = stack.pop()!;
          onStack.delete(member);
          members.push(member);
        } while (member !== frame.callable);
        if (members.length > 1) for (const m of members) recursive.add(m);
      }
    }
  }
  return recursive;
}

/**
 * The callables a block may run whole: those it calls, and all that they call and start, by a worklist over the call and
 * transfer edges, each once. A `goto` out of a block, to a label or a file, goes on at its target nodes: what they
 * lead to is marked node by node, not as its callable, and the callables called there are block code whole.
 */
export function blockReach(
  builder: FlowGraphBuilder,
  entrances: readonly Entrance[],
): { readonly blockCalled: ReadonlySet<Callable>; readonly blockReached: ReadonlySet<FlowNode> } {
  const blockCalled = new Set<Callable>();
  const blockReached = new Set<FlowNode>();
  const onward = new Map<Callable, Callable[]>();
  const queue: Callable[] = [];
  const mark = (callable: Callable): void => {
    if (blockCalled.has(callable)) return;
    blockCalled.add(callable);
    queue.push(callable);
  };
  const calledAt = new Map<FlowNode, readonly Callable[]>();
  for (const { kind, node, into } of entrances) if (kind === "call") calledAt.set(node, into);
  const reach = (from: readonly FlowNode[]): void => {
    const work = [...from];
    while (work.length > 0) {
      const node = work.pop()!;
      if (blockReached.has(node)) continue;
      blockReached.add(node);
      for (const callee of calledAt.get(node) ?? []) mark(callee);
      for (const next of builder.built(node).successors)
        if (!builder.deadEdges.has(edgeKey(node, next))) work.push(next);
    }
  };
  for (const { from, inBlock, into, jump } of entrances)
    if (inBlock && jump !== null) reach(jump.targets);
    else if (inBlock) for (const callee of into) mark(callee);
    else if (from !== null) for (const callee of into) append(onward, from, callee);
  while (queue.length > 0) for (const callee of onward.get(queue.pop()!) ?? []) mark(callee);
  return { blockCalled, blockReached };
}

function append<K, V>(map: Map<K, V[]>, key: K, value: V): void {
  const list = map.get(key);
  if (list === undefined) map.set(key, [value]);
  else list.push(value);
}
