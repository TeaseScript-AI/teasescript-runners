/**
 * Debug's rewind's seek (#3040 row 6; design round 5, comment 64190, and ruling 83880): from one read of the recording,
 * the exact witness asked for, replayed from the nearest save of the activation's lineage that proves it, in a host of
 * its own. Recovery's newest reachable point (`recovery.ts`) answers another question and is no fallback here.
 */
import type { BuildIdentity } from "../engine-bridge/protocol.js";
import {
  type RecordingSnapshot,
  Unavailable,
} from "../persistence/debug-recording/recording-facts.js";
import { type Activation, RecordingRead } from "../persistence/debug-recording/recording-reader.js";
import { type ArtifactSource, type ReplayPass, startReplay } from "./replay-host.js";

/**
 * A seek's answer: the pass standing at the witness asked for; or `gone`, where no save of the read proves that witness
 * (a missing or refused row, or no save before it); or `failed`, where a proved span's replay was refused; with why.
 */
export type Sought =
  | {
      readonly kind: "found";
      readonly pass: ReplayPass;
      readonly target: Parameters<ReplayPass["advance"]>[0];
    }
  | { readonly kind: "gone" | "failed"; readonly reason: string };

/** One read of a recording, for every seek of one hold (`seek`). */
export class SeekRead {
  readonly #read: RecordingRead;
  readonly #activation: Activation;
  readonly #artifacts: ArtifactSource;

  /** Reads `snapshot` for build `build`, activation `activation`; throws `Unavailable` where it cannot be read at all. */
  constructor(
    snapshot: RecordingSnapshot,
    activation: Activation,
    build: BuildIdentity,
    artifacts: ArtifactSource,
  ) {
    this.#read = new RecordingRead(snapshot, build);
    this.#activation = activation;
    // The same bytes for every seek: each load read once, as the loader gave it.
    const loads = new Map<string, ReturnType<ArtifactSource>>();
    this.#artifacts = (...load) => {
      const key = JSON.stringify(load);
      let found = loads.get(key);
      if (found === undefined) loads.set(key, (found = artifacts(...load)));
      return found;
    };
  }

  /** Seeks the witness on row `witness`: from each save of the lineage, the nearest first, until one reaches it. */
  async seek(witness: number): Promise<Sought> {
    const { witnesses, saves } = this.#read.targets(this.#activation);
    const asked = witnesses.find(({ ordinal }) => ordinal === witness);
    if (asked === undefined)
      return { kind: "gone", reason: `row ${witness} is no settled witness of the activation` };
    let refused: Unavailable | null = null;
    for (const save of saves) {
      if (save.serial > asked.serial) continue;
      const [cut] = this.#read.cuts(save.ordinal, [witness]);
      if (cut?.target === undefined) continue;
      try {
        const pass = await startReplay(this.#read.prove(save.ordinal, witness), this.#artifacts);
        await pass.advance(cut.target);
        pass.candidate(cut.target);
        return { kind: "found", pass, target: cut.target };
      } catch (error) {
        if (!(error instanceof Unavailable)) throw error;
        refused = error;
      }
    }
    return refused === null
      ? { kind: "gone", reason: `no save before row ${witness} proves it` }
      : { kind: "failed", reason: `${refused.binding}: ${refused.message}` };
  }
}
