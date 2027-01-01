/**
 * Circles in anything whose members lead to each other (lines, places, bodies), and lists by a key.
 * It knows nothing of what they stand for.
 */

/** Adds to the list that stands under a key. */
export function addTo<K, T>(to: Map<K, T[]>, key: K, value: T): void {
  const own = to.get(key);
  if (own === undefined) to.set(key, [value]);
  else own.push(value);
}

/** The nodes that can reach themselves, each with the number of its circle: those with one number can reach each other. */
export function circlesOf<T>(
  roots: readonly T[],
  next: (node: T) => readonly T[],
): ReadonlyMap<T, number> {
  const circles = new Map<T, number>();
  for (const [number, { members, isCircle }] of partsOf(roots, next).entries())
    if (isCircle) for (const member of members) circles.set(member, number);
  return circles;
}

/** Those that can reach each other, and each other node alone. */
interface Together<T> {
  readonly members: readonly T[];
  readonly isCircle: boolean;
}
/**
 * All that the roots lead to, in parts of which each stands after those that it leads to. Tarjan's algorithm with a stack of
 * its own, since a chain may be as long as the script.
 */
export function partsOf<T>(
  roots: readonly T[],
  next: (node: T) => readonly T[],
): readonly Together<T>[] {
  const parts: Together<T>[] = [];
  const found = new Map<T, { readonly index: number; low: number; isOpen: boolean }>();
  const open: T[] = [];
  for (const root of roots) {
    if (found.has(root)) continue;
    const way: { readonly node: T; readonly next: readonly T[]; at: number }[] = [];
    const enter = (node: T): void => {
      found.set(node, { index: found.size, low: found.size, isOpen: true });
      open.push(node);
      way.push({ node, next: next(node), at: 0 });
    };
    enter(root);
    while (way.length > 0) {
      const last = way.at(-1)!;
      const own = found.get(last.node)!;
      if (last.at < last.next.length) {
        const to = last.next[last.at]!;
        last.at += 1;
        const other = found.get(to);
        if (other === undefined) enter(to);
        else if (other.isOpen) own.low = Math.min(own.low, other.index);
        continue;
      }
      way.pop();
      const above = way.at(-1);
      if (above !== undefined) {
        const outer = found.get(above.node)!;
        outer.low = Math.min(outer.low, own.low);
      }
      if (own.low !== own.index) continue;
      const members = open.splice(open.lastIndexOf(last.node));
      for (const member of members) found.get(member)!.isOpen = false;
      parts.push({ members, isCircle: members.length > 1 || last.next.includes(last.node) });
    }
  }
  return parts;
}
