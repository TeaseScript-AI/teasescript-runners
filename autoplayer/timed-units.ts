// What `compare-plays.ts` times and its jobs play: each package with each seed, as often as there are rounds.

/** One package with one seed, and which of its rounds. */
export type TimedUnit = Readonly<Record<"seed" | "round", number>> & { readonly hash: string };

/** All of them, those of one package together. */
export const unitsOf = (
  hashes: readonly string[],
  seeds: readonly number[],
  rounds: number,
): TimedUnit[] =>
  hashes.flatMap((hash) =>
    seeds.flatMap((seed) =>
      Array.from({ length: rounds }, (_, index) => ({ hash, seed, round: index + 1 })),
    ),
  );
export const nameOf = ({ hash, seed, round }: TimedUnit): string => `${hash}-${seed}-${round}`;
