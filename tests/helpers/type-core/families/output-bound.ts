// pins for tests/type-core/work/type-core-work-b.test.ts: main's work per family, as bounds | line /^\s*\[\d+, \d+, \d+\],$/u
import { sharedReads } from "./builders.js";

/** A family whose summaries' demands are its answers' own pairs, with `main`'s work measured once. */
export interface OutputBoundFamily {
  readonly name: string;
  readonly measures: string;
  readonly source: (k: number) => string;
  /** The answers' distinct holder-layer/path pairs, counted from the program's own holders (`main`'s enumeration). */
  readonly pairs: (k: number) => number;
  /**
   * Of those, the pairs one source answers alone, asked by reference with no summary's demand: a holder
   * layer with one own source under the path's first step and no listing layer below it, counted from the program's
   * holders (each arm's `unique<i>`, `mixed` its `h.local<i>` too; `pairs` the first arm's `unique0`).
   */
  readonly references: (k: number) => number;
  /**
   * Whether the pairs grow with the program's answers
   * (docs/specifications/type-inference-accepted-record/solver-and-work.md#r4-245: the exception for its totals), or
   * the family is a control.
   */
  readonly outputBound: boolean;
  /**
   * `main`'s total, `checks` and `invSteps` at k = 16 and 32 in the four modes (source order, sharing on and off, then
   * reversed), measured on `main` 7d6c4d3d4, the totals less the narrowing index these programs without a test no longer
   * make since #1251, the checks with the key each integer use of a value without a written type asks once since #4262
   * (`writtenNumber`): a regression oracle of this family's comparison, not a bound elsewhere.
   */
  readonly main: Readonly<Record<16 | 32, readonly (readonly [number, number, number])[]>>;
}

export const OUTPUT_BOUND_FAMILIES: readonly OutputBoundFamily[] = [
  {
    name: "shared-reads",
    measures:
      "Codex r5's F1: k joined copies over a seed of k fields, every copy holding `h`, read at each `h.p<i>`",
    source: (k) => sharedReads(k, "shared"),
    pairs: (k) => k * k + 2 * k,
    references: (k) => k,
    outputBound: true,
    main: {
      16: [
        [51209, 4829, 6799],
        [45317, 4829, 7113],
        [51240, 4829, 6815],
        [45333, 4829, 7129],
      ],
      32: [
        [121911, 10693, 19143],
        [103920, 10693, 20281],
        [121943, 10693, 19175],
        [103952, 10693, 20313],
      ],
    },
  },
  {
    name: "shared-reads-reversed",
    measures: "Codex r5's F1 with the copies joined in reverse",
    source: (k) => sharedReads(k, "shared", true),
    pairs: (k) => k * k + 2 * k,
    references: (k) => k,
    outputBound: true,
    main: {
      16: [
        [51228, 4829, 6796],
        [45337, 4829, 7110],
        [51259, 4829, 6812],
        [45353, 4829, 7126],
      ],
      32: [
        [121962, 10693, 19140],
        [103972, 10693, 20278],
        [121994, 10693, 19172],
        [104004, 10693, 20310],
      ],
    },
  },
  {
    name: "shared-reads-mixed",
    measures: "Codex r5's F1 with each copy storing below `h` too",
    source: (k) => sharedReads(k, "mixed"),
    pairs: (k) => k * k + 3 * k,
    references: (k) => 2 * k,
    outputBound: true,
    main: {
      16: [
        [61786, 5867, 9406],
        [55048, 5867, 9776],
        [61883, 5867, 9486],
        [55128, 5867, 9856],
      ],
      32: [
        [145717, 12771, 26926],
        [126035, 12771, 28176],
        [145877, 12771, 27086],
        [126195, 12771, 28336],
      ],
    },
  },
  {
    name: "shared-reads-pairs",
    measures: "Codex r5's control: k places each joining two copies, read at one property of each",
    source: (k) => sharedReads(k, "pairs"),
    pairs: () => 5,
    references: () => 1,
    outputBound: false,
    main: {
      16: [
        [43857, 4591, 4148],
        [40384, 4591, 4238],
        [43859, 4591, 4150],
        [40386, 4591, 4240],
      ],
      32: [
        [88063, 10119, 8164],
        [81169, 10119, 8342],
        [88065, 10119, 8166],
        [81171, 10119, 8344],
      ],
    },
  },
];
