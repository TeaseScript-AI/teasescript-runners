import type { PlaceId } from "../graph.js";
import type { Projection } from "./program.js";
import type { StepOp } from "./projection-steps.js";

/**
 * A projection's prefix (#3979), by its id in `ProjectionPrefixes`: its root, its parent's id (`-1` at a root), the
 * step its read's key takes there and its depth. Interned by parent and step discriminator, so `xs.first`, `xs.last`,
 * `xs.random()` and `xs[0]` are four prefixes on one key path, and `seed.first` and `seed.last` are two before either
 * is typed. A flat record, so the instrument's walk visits one record per prefix.
 */
export interface Prefix {
  readonly root: PlaceId;
  readonly parent: number;
  readonly key: string;
  readonly depth: number;
}

/**
 * The prefixes of a program's projections, plain data `CoreProgram` holds and interns once at its indexing
 * (`internPrefixes`), so the indexed program holds them as they are: each record by its id, each projection's and chain
 * root's prefix id by its place. Read-only once interned.
 */
export interface ProjectionPrefixes {
  readonly records: readonly Prefix[];
  readonly byPlace: ReadonlyMap<PlaceId, number>;
}

/**
 * Interns the prefix of each projection's place and of each chain's root: a projection's by its resolved step from its
 * owner's prefix, its owner read through its binding (`occurrenceOf`). Each chain is walked once, without recursion; a
 * child is found by its parent's id, then its step's operation and stored name (what tells it from its siblings), in
 * maps of this call alone, with no text made for it.
 */
export function internPrefixes(
  prefixes: { readonly records: Prefix[]; readonly byPlace: Map<PlaceId, number> },
  projOf: ReadonlyMap<PlaceId, Projection>,
  occurrenceOf: ReadonlyMap<PlaceId, PlaceId>,
): void {
  const { records, byPlace } = prefixes;
  const children = new Map<number, Map<StepOp, Map<string, number>>>();
  const pending: PlaceId[] = [];
  for (const place of projOf.keys()) {
    let at = place;
    let below: number | undefined;
    for (;;) {
      below = byPlace.get(at);
      if (below !== undefined) break;
      const projection = projOf.get(at);
      if (projection === undefined) {
        below = records.push({ root: at, parent: -1, key: "", depth: 0 }) - 1;
        byPlace.set(at, below);
        break;
      }
      pending.push(at);
      at = occurrenceOf.get(projection.owner) ?? projection.owner;
    }
    while (pending.length > 0) {
      const next = pending.pop()!;
      const step = projOf.get(next)!.step;
      let byOp = children.get(below);
      if (byOp === undefined) children.set(below, (byOp = new Map()));
      let byName = byOp.get(step.op);
      if (byName === undefined) byOp.set(step.op, (byName = new Map()));
      let child = byName.get(step.stored);
      if (child === undefined) {
        const above: Prefix = records[below]!;
        child =
          records.push({ root: above.root, parent: below, key: step.key, depth: above.depth + 1 }) -
          1;
        byName.set(step.stored, child);
      }
      below = child;
      byPlace.set(next, below);
    }
  }
}

/** A prefix's key path from its root, made fresh. */
export function prefixPath(prefixes: ProjectionPrefixes, id: number): string[] {
  let record = prefixes.records[id]!;
  const steps: string[] = new Array<string>(record.depth);
  while (record.parent >= 0) {
    steps[record.depth - 1] = record.key;
    record = prefixes.records[record.parent]!;
  }
  return steps;
}
