// The map play draws of the script while it goes: which input at which place led to which place, and which code ran on
// the way. It answers how to walk from where play stands to a piece of code that ran before.

interface Way {
  readonly from: number;
  readonly key: string;
  readonly to: Set<number>;
}

const ROADS = 8;

export class PlayMap {
  /** By the place they start at and their key. */
  readonly #ways = new Map<number, Map<string, Way>>();
  /** The ways that end at a place. */
  readonly #into = new Map<number, Set<Way>>();
  /** A few ways that ran each instruction. */
  readonly #ran = new Map<number, Way[]>();
  readonly #known = new Map<number, { readonly size: number; readonly far: Map<number, number> }>();
  #size = 0;

  /** Notes that `key` at place `from` led to place `to` and ran the instructions in `trail`, which are those below `count`. */
  note(from: number, key: string, to: number, trail: readonly number[], count: number): void {
    let ways = this.#ways.get(from);
    if (ways === undefined) this.#ways.set(from, (ways = new Map()));
    let way = ways.get(key);
    if (way === undefined) {
      way = { from, key, to: new Set() };
      ways.set(key, way);
    }
    if (!way.to.has(to)) {
      way.to.add(to);
      this.#size += 1;
      const into = this.#into.get(to);
      if (into === undefined) this.#into.set(to, new Set([way]));
      else into.add(way);
    }
    for (const id of trail) {
      if (id >= count) continue;
      const ran = this.#ran.get(id);
      if (ran === undefined) this.#ran.set(id, [way]);
      else if (ran.length < ROADS && !ran.includes(way)) ran.push(way);
    }
  }

  /** How many inputs away from each place `goal` is, by the shortest way known. */
  #distances(goal: number): Map<number, number> {
    const known = this.#known.get(goal);
    // The map hardly changes once play has been everywhere, so an answer holds until it has grown by a fiftieth.
    if (known !== undefined && this.#size <= known.size * 1.02) return known.far;
    const far = new Map<number, number>();
    let edge: number[] = [];
    for (const { from } of this.#ran.get(goal) ?? [])
      if (!far.has(from)) {
        far.set(from, 1);
        edge.push(from);
      }
    for (let distance = 2; edge.length > 0; distance += 1) {
      const next: number[] = [];
      for (const place of edge)
        for (const { from } of this.#into.get(place) ?? [])
          if (!far.has(from)) {
            far.set(from, distance);
            next.push(from);
          }
      edge = next;
    }
    this.#known.set(goal, { size: this.#size, far });
    return far;
  }

  /** How many inputs `goal` is away when each of `keys` is done at `from`, or `Infinity` where no way is known. */
  distances(from: number, keys: readonly string[], goal: number): number[] {
    const ways = this.#ways.get(from);
    if (ways === undefined) return keys.map(() => Infinity);
    const ran = this.#ran.get(goal) ?? [];
    return keys.map((key) => {
      const way = ways.get(key);
      if (way === undefined) return Infinity;
      if (ran.includes(way)) return 1;
      const far = this.#distances(goal);
      let least = Infinity;
      for (const to of way.to) least = Math.min(least, 1 + (far.get(to) ?? Infinity));
      return least;
    });
  }
}
