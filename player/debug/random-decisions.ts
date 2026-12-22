import {
  randomDrawAlternatives,
  type RandomDecision,
  type RandomDrawView,
  type RandomOutcome,
} from "../../src/playback.js";
import { outcomeKey, randomOutcomeLabel } from "./random-outcomes.js";

/*
 * Debug's random decisions (DEBUGGER.md "Random draws"), in the engine's host: what each site does next, and what each
 * site took while Debug decided its draws or the picker resolved them. The Playroom sends the settings; the history is
 * the host's own, made from the draws the host saw.
 */

/**
 * How many outcomes of a site the history keeps for the picker's Earlier outcomes, and a save of Debug's recording
 * counts; diagnostic tuning, not a limit.
 */
const KEPT_OUTCOMES = 1000;

/** What a site does when it draws next, other than ask: go on naturally, or take its least-taken outcome. */
export type RandomNext = "random" | "untried";

/** What a site took: its latest outcomes, oldest first, numbered from `first`; and how often it took each, by key. */
export interface RandomTried {
  readonly history: readonly string[];
  readonly first: number;
  readonly counts: readonly (readonly [string, number])[];
}

interface SiteHistory {
  readonly counts: Map<string, number>;
  readonly labels: string[];
  // The key of each kept label's outcome.
  readonly keys: string[];
  dropped: number;
}

/**
 * A `RandomHistory` as plain data, for a save of Debug's recording (`snapshot`): each site's counts, but of a site that
 * took more distinct outcomes than it keeps, only the counts of the kept ones (`complete: false`).
 */
export interface RandomHistorySnapshot {
  readonly revision: number;
  readonly sites: readonly {
    readonly site: string;
    readonly counts: readonly (readonly [string, number])[];
    readonly complete: boolean;
    readonly labels: readonly string[];
    readonly dropped: number;
  }[];
}

/** Each site's outcomes, as the picker shows them, with a revision that every change raises. */
export class RandomHistory {
  readonly #sites = new Map<string, SiteHistory>();
  #revision = 0;
  /** Of a history restored from a snapshot (`restored`), the sites it holds only some counts of, until a reset. */
  readonly #partial = new Set<string>();
  #restored = false;
  #unproved = false;

  /**
   * The history `snapshot` describes, for Debug's replay (#3040 design round 10): each site's counts, labels and dropped
   * outcomes as the snapshot holds them, with its revision. A site the snapshot holds in part stays so until a reset, and
   * a read of its counts marks the history `unproved`. It makes no snapshot: the keys of its labels are not kept.
   */
  static restored(snapshot: RandomHistorySnapshot): RandomHistory {
    const history = new RandomHistory();
    history.#restored = true;
    history.#revision = snapshot.revision;
    for (const { site, counts, complete, labels, dropped } of snapshot.sites) {
      history.#sites.set(site, {
        counts: new Map(counts),
        labels: [...labels],
        keys: labels.map(() => ""),
        dropped,
      });
      if (!complete) history.#partial.add(site);
    }
    return history;
  }

  /** Whether a read of counts this restored history holds only in part was made (`restored`); it stays so. */
  get unproved(): boolean {
    return this.#unproved;
  }

  /** Whether this restored history holds a site only in part, with no reset since (`restored`). */
  get partial(): boolean {
    return this.#partial.size > 0;
  }

  get revision(): number {
    return this.#revision;
  }

  /** The history as plain data, as it stands; its work does not grow with outcomes beyond those a site keeps. */
  snapshot(): RandomHistorySnapshot {
    if (this.#restored) throw new Error("A restored random history makes no snapshot.");
    return {
      revision: this.#revision,
      sites: [...this.#sites].map(([site, { counts, labels, keys, dropped }]) => {
        const complete = counts.size <= KEPT_OUTCOMES;
        return {
          site,
          counts: complete
            ? [...counts]
            : [...new Set(keys)].map((key) => [key, counts.get(key)!] as const),
          complete,
          labels: [...labels],
          dropped,
        };
      }),
    };
  }

  /**
   * Records that the draw's site took `outcome`. The returned rollback restores the history exactly as it was, with its
   * revision and without a site this record made; it is for a record nothing changed after, as a refused resolution.
   */
  record(draw: RandomDrawView, outcome: RandomOutcome): () => void {
    // Whole or nothing: what can throw is computed before anything changes.
    const key = outcomeKey(outcome);
    const label = randomOutcomeLabel(draw, outcome);
    const revision = this.#revision;
    let site = this.#sites.get(draw.site);
    const made = site === undefined;
    if (site === undefined)
      this.#sites.set(draw.site, (site = { counts: new Map(), labels: [], keys: [], dropped: 0 }));
    const taken = site;
    taken.counts.set(key, (taken.counts.get(key) ?? 0) + 1);
    taken.labels.push(label);
    taken.keys.push(key);
    const dropped =
      taken.labels.length > KEPT_OUTCOMES
        ? ([taken.labels.shift()!, taken.keys.shift()!] as const)
        : undefined;
    if (dropped !== undefined) taken.dropped += 1;
    this.#revision += 1;
    return () => {
      this.#revision = revision;
      if (made) return void this.#sites.delete(draw.site);
      const count = taken.counts.get(key)! - 1;
      if (count === 0) taken.counts.delete(key);
      else taken.counts.set(key, count);
      taken.labels.pop();
      taken.keys.pop();
      if (dropped !== undefined) {
        taken.labels.unshift(dropped[0]);
        taken.keys.unshift(dropped[1]);
        taken.dropped -= 1;
      }
    };
  }

  clear(): void {
    this.#sites.clear();
    this.#partial.clear();
    this.#revision += 1;
  }

  tried(site: string): RandomTried {
    if (this.#partial.has(site)) this.#unproved = true;
    const taken = this.#sites.get(site);
    return {
      history: taken === undefined ? [] : [...taken.labels],
      first: (taken?.dropped ?? 0) + 1,
      counts: taken === undefined ? [] : [...taken.counts],
    };
  }

  /**
   * The outcome the site took least often: of every outcome when the draw has few, the natural one first on a tie;
   * otherwise of its representative alternatives, as a natural continuous value hardly ever repeats.
   */
  leastTried(draw: RandomDrawView): RandomOutcome | null {
    if (this.#partial.has(draw.site)) this.#unproved = true;
    const { support } = draw;
    const limit =
      support.kind === "candidates" || support.kind === "weighted"
        ? support.candidates.length
        : undefined;
    const { alternatives, complete } = randomDrawAlternatives(draw, limit);
    const natural = draw.natural.kind === "failure" ? null : draw.natural;
    const pool = complete && natural !== null ? [natural, ...alternatives] : alternatives;
    const counts = this.#sites.get(draw.site)?.counts;
    let least: RandomOutcome | null = null;
    let leastCount = Infinity;
    for (const outcome of pool) {
      const times = counts?.get(outcomeKey(outcome)) ?? 0;
      if (times < leastCount) [least, leastCount] = [outcome, times];
    }
    return least;
  }
}

/**
 * Decides a draw as its site's setting says: ask (pause), go on naturally, or take its least-tried outcome; a draw it
 * decides is recorded.
 */
export function decideDraw(
  settings: ReadonlyMap<string, RandomNext>,
  history: RandomHistory,
  draw: RandomDrawView,
): RandomDecision {
  const next = settings.get(draw.site);
  if (next === undefined) return { kind: "suspend" };
  const natural = draw.natural.kind === "failure" ? null : draw.natural;
  const outcome = next === "untried" ? history.leastTried(draw) : natural;
  if (outcome === null || outcome === natural) {
    if (natural !== null) history.record(draw, natural);
    return { kind: "natural" };
  }
  history.record(draw, outcome);
  return { kind: "choose", outcome };
}
