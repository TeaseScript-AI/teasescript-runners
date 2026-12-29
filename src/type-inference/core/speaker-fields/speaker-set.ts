import { keptParts, type WorkLedger } from "../budget.js";
import { Retained } from "../retained/retained.js";

/**
 * The declared speakers a value may be, by name (V30 §37). Equal sets of one analysis are one object, so a fixpoint
 * compares them by `id`.
 */
export interface SpeakerSet {
  readonly id: number;
  /** Sorted. */
  readonly names: readonly string[];
}

/** The speaker sets of one analysis: each made once, and each union of two worked out once. */
export class SpeakerSets {
  readonly #byNames = Retained.map<string, SpeakerSet>("SpeakerSets.#byNames");
  readonly #unions = Retained.map<string, SpeakerSet>("SpeakerSets.#unions");

  public of(names: Iterable<string>): SpeakerSet {
    const sorted = [...new Set(names)].sort();
    const key = sorted.join("|");
    let set = this.#byNames.get(key);
    if (set === undefined)
      this.#byNames.set(key, (set = { id: this.#byNames.size, names: sorted }));
    return set;
  }

  public union(a: SpeakerSet, b: SpeakerSet, work: WorkLedger): SpeakerSet {
    if (a === b) return a;
    const key = keptParts(work, Math.min(a.id, b.id), Math.max(a.id, b.id));
    let set = this.#unions.get(key);
    if (set === undefined) {
      work.charge("mergeItems", a.names.length + b.names.length);
      this.#unions.set(key, (set = this.of([...a.names, ...b.names])));
    }
    return set;
  }
}
