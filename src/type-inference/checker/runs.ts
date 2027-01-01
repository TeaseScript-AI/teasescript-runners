/**
 * The finished runs of a round. A call that brings the same finds the same, so a finished run is used again wherever all that it
 * asked of its start is the same: what it did not ask does not count.
 */
import type { Kind } from "./kinds.js";
import type { Run } from "./record.js";
import type { Start } from "./starts.js";

/** The finished runs of one round, by the kind of call. */
export class Runs {
  readonly #all = new Map<Kind, Run[]>();
  /** The most ways in which one kind began. */
  most = 0;

  /** The one that began with the same, for a call that stands here. */
  find(kind: Kind, start: Start, looks: (many: number) => void): Run | null {
    const own = this.#all.get(kind)?.find((run) => {
      looks(run.start.entries.size + run.start.posts.size);
      return run.start.isSameAs(start);
    });
    return own ?? null;
  }
  add(run: Run): void {
    const own = this.#all.get(run.kind);
    if (own === undefined) this.#all.set(run.kind, [run]);
    else own.push(run);
    this.most = Math.max(this.most, own?.length ?? 1);
  }
}

/** So many starts of one kind are worked out apart; of a kind that has more all calls share one (`solving.ts`). */
export const MOST_STARTS = 32;
/** One run with all that it uses goes on until some kind began in it in more ways than this. */
export const MOST_APART = 4 * MOST_STARTS;
/** In how many ways each kind began in these runs and in all that they used. */
export function startsIn(first: Iterable<Run>): ReadonlyMap<Kind, number> {
  const starts = new Map<Kind, number>();
  const runs = new Set(first);
  for (const run of runs) {
    if (!run.isInside) starts.set(run.kind, (starts.get(run.kind) ?? 0) + 1);
    for (const used of run.notes.used) runs.add(used);
  }
  return starts;
}
