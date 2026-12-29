// Which places hold what nobody described: data from outside came there, and no type says what it holds. The language
// lets anything go in there (ADR 0021, rule 1.7), so two kinds in such a place are no mistake of the compiler's.
// Once the plan gives the compiler's own answer, hold the two against each other here (ADR 0033, #7927).
import type { Filling, Origins, Path } from "./origins.js";

const PLACE = { open: true, typed: () => false, endless: true };
/** A part that is another one each time is not known to come from outside, so the report is not sure whose it is. */
const BROUGHT = { ...PLACE, endless: false };

/**
 * The autoplayer's own answer, from where a value comes. It stays beside the compiler's: a place that only the compiler
 * calls unknown has lost its checks, and nothing but another witness finds that.
 */
export class Unknown {
  readonly #origins: Origins;
  readonly #places = new Map<string, boolean>();

  constructor(origins: Origins) {
    this.#origins = origins;
  }

  /**
   * Whether some line brings to `path` of `slot`, or to a value around it, what nobody described. Which places these
   * are where such a value meets one of the script's own is still the owner's to decide (#7927): this is the one place
   * that says so.
   */
  isPlace(slot: string, path: Path): boolean {
    const key = `${slot} ${JSON.stringify(path)}`;
    let answer = this.#places.get(key);
    if (answer === undefined) {
      answer = this.#origins.comes(PLACE, slot, path);
      this.#places.set(key, answer);
    }
    return answer;
  }

  /** Whether `filling` brings that `below` its place. */
  isBrought(filling: Filling, below: Path): boolean {
    return this.#origins.follow(BROUGHT, filling, below);
  }
}
