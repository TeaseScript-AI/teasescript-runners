import { Heap } from "./least-heap.js";

/**
 * A save the recording still holds whole, as thinning weighs it (#3040 comment 94112): its descriptor's row, its
 * session (`sessionKey`), the units its payload would free, its session's work position, the work of the session's
 * requests through this save summed in order over all its saves, thinned ones included (in ms), and the work of the
 * request whose reply it follows (`closing`), which no seek to a point before it replays.
 */
export interface HeldSave {
  readonly descriptor: number;
  readonly session: string;
  readonly units: number;
  readonly position: number;
  readonly closing: number;
}

/** A Worker session of one connection, as thinning names it. */
export function sessionKey(connection: string, session: string): string {
  return JSON.stringify([connection, session]);
}

interface Node<T extends HeldSave> {
  readonly save: T;
  readonly index: number;
  previous: Node<T> | null;
  next: Node<T> | null;
  held: boolean;
  version: number;
}

/**
 * Which saves' payloads go (#3040 comment 94112): `wanted` where the others reach it, else `needed` where they reach
 * that, else none. Each session's first save stays; per round, of the older half of the others held, the one whose
 * going leaves the least work goes. That work is estimated by the positions of the session's saves around it, less the
 * closing request of the one after it; a session's last save costs most.
 */
export function thinned<T extends HeldSave>(
  held: readonly T[],
  wanted: number,
  needed: number,
): { readonly drop: readonly T[]; readonly freed: number; readonly held: readonly T[] } {
  const nodes: Node<T>[] = [];
  const last = new Map<string, Node<T>>();
  for (const [index, save] of held.entries()) {
    const previous = last.get(save.session) ?? null;
    const node: Node<T> = { save, index, previous, next: null, held: true, version: 0 };
    if (previous !== null) previous.next = node;
    last.set(save.session, node);
    nodes.push(node);
  }
  const reachable = nodes.reduce(
    (sum, node) => sum + (node.previous === null ? 0 : node.save.units),
    0,
  );
  const excess = reachable >= wanted ? wanted : reachable >= needed ? needed : 0;
  const drop: T[] = [];
  let freed = 0;
  while (freed < excess) {
    const droppable = nodes.filter((node) => node.held && node.previous !== null);
    if (droppable.length === 0) break;
    const round = new Set(droppable.slice(0, Math.ceil(droppable.length / 2)));
    const cost = (node: Node<T>) =>
      node.next === null
        ? Infinity
        : node.next.save.position - node.previous!.save.position - node.next.save.closing;
    const queue = new Heap<{
      readonly cost: number;
      readonly node: Node<T>;
      readonly version: number;
    }>(
      (left, right) =>
        left.cost < right.cost || (left.cost === right.cost && left.node.index < right.node.index),
    );
    const offer = (node: Node<T> | null) => {
      if (node === null || !round.has(node) || !node.held) return;
      node.version += 1;
      queue.push({ cost: cost(node), node, version: node.version });
    };
    for (const node of round) offer(node);
    for (let top = queue.top; freed < excess && top !== undefined; top = queue.top) {
      queue.pop();
      const { node, version } = top;
      if (!node.held || version !== node.version) continue;
      node.held = false;
      const { previous, next } = node;
      previous!.next = next;
      if (next !== null) next.previous = previous;
      drop.push(node.save);
      freed += node.save.units;
      offer(previous);
      offer(next);
    }
  }
  return { drop, freed, held: nodes.filter((node) => node.held).map((node) => node.save) };
}
