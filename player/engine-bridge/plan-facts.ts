import { listRandomSites, type RandomSite } from "../../src/playback.js";
import type { StorageKeyPlan } from "../../src/plan/model.js";
import type { HeldBuild } from "../runtime/generated-runner.js";
import type { PlayNeeds } from "../runtime/play-needs.js";

/*
 * What the host gives the Playroom of a build it holds, Worker-side: its random sites come from the engine. A leaf of
 * the engine bridge: the ops and their composition (`player-ops.ts`) import it, and it imports no value of them.
 */

/** What the Playroom reads of a build the Worker holds, sent with its plan's token. */
export interface PlanMetadata extends PlayNeeds {
  readonly randomSites: readonly RandomSite[];
  /** The storage keys that have a lasting ID, by which the page knows where each value stands. */
  readonly keys: readonly StorageKeyPlan[];
}

export function planMetadata({ needs, facts }: HeldBuild): PlanMetadata {
  return { ...needs, randomSites: listRandomSites(facts), keys: facts.keys };
}
