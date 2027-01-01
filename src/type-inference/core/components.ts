/**
 * The strongly connected components of a graph over `nodes` and the nodes they reach (`next`: a node's successors),
 * Tarjan's on an explicit stack, a component after every one it reaches; `step` hears of each node and edge.
 */
export function keyComponents<T>(
  nodes: readonly T[],
  next: (node: T) => readonly T[],
  step: () => void,
): T[][] {
  const order = new Map<T, number>();
  const low = new Map<T, number>();
  const onStack = new Set<T>();
  const stack: T[] = [];
  const out: T[][] = [];
  for (const root of nodes) {
    if (order.has(root)) continue;
    const frames: { readonly node: T; edge: number }[] = [{ node: root, edge: 0 }];
    order.set(root, order.size);
    low.set(root, order.get(root)!);
    stack.push(root);
    onStack.add(root);
    while (frames.length > 0) {
      const frame = frames[frames.length - 1]!;
      step();
      const successors = next(frame.node);
      if (frame.edge < successors.length) {
        const to = successors[frame.edge++]!;
        if (!order.has(to)) {
          order.set(to, order.size);
          low.set(to, order.get(to)!);
          stack.push(to);
          onStack.add(to);
          frames.push({ node: to, edge: 0 });
        } else if (onStack.has(to))
          low.set(frame.node, Math.min(low.get(frame.node)!, order.get(to)!));
        continue;
      }
      frames.pop();
      const above = frames[frames.length - 1];
      if (above !== undefined)
        low.set(above.node, Math.min(low.get(above.node)!, low.get(frame.node)!));
      if (low.get(frame.node) !== order.get(frame.node)) continue;
      const component: T[] = [];
      for (;;) {
        const top = stack.pop()!;
        onStack.delete(top);
        component.push(top);
        if (top === frame.node) break;
      }
      out.push(component);
    }
  }
  return out;
}
