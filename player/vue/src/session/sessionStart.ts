import type { StartOptions } from "../../../engine-bridge/ops/session.js";
import type { PlayerBridge } from "../../../runtime/player-bridge.js";
import type { ReleaseName } from "../../../../playground/package-catalog.js";
import type { StorageKeyPlan } from "../../../../src/plan/model.js";

/*
 * A Start's own type, apart from the composable: it imports no component, so the test loaders, which the TypeScript
 * program builds without the Playroom's components, take the production type (`tests/helpers/prepared-plan.ts`).
 */

/**
 * A Start's choice of the script that is latest at its press (#6334), begun at the press: preparing it gives that
 * script's Start with who gives the text of its files, or `null` where the prepared one is the latest or the click
 * lost ownership. The activation calls `adoptChoice` to take the chosen release.
 */
export type StartChoice = (owns: () => boolean) => Promise<PreparedRelease | null>;

/** Asks a script's host for the source text of its file at `path`; `null` where it has none or gave no answer. */
export type ScriptSource = (path: string) => Promise<string | null>;

export interface PreparedRelease {
  readonly start: PlayerSessionStart;
  readonly source: ScriptSource;
  /** Adopts the host's release, title and recovery source together. */
  readonly remember: () => void;
}

/**
 * Creates a new session at Start: a held plan with the options its Start reads then, which starts over the bridge
 * (`start`).
 */
export interface PlayerSessionStart {
  /** The host's token for the plan. */
  readonly plan: string;
  /** The host that gave `plan` (its `prepare`): another host numbers its plans from `p1` too. */
  readonly issuer: PlayerBridge;
  /** The Start's data options, read at activation; Playroom Debug supplies `debugMode` (`setDebugMode`). */
  readonly options: () => Omit<StartOptions, "debugMode">;
  /**
   * Whether the plan contains a photo-capture or camera-view instruction (`PlanMetadata.camera`); absent, it is
   * unknown. The activation's gate reads it (`activate`).
   */
  readonly camera?: boolean;
  /** The plan's storage keys that have a lasting ID (`PlanMetadata.keys`); absent, they are unknown. */
  readonly keys?: readonly StorageKeyPlan[];
  /** Begins a Start's choice of the script latest at its click or button (#6334); absent, a Start plays this plan. */
  readonly fresh?: () => StartChoice;
  /** Prepared without adoption. Only the publication's 404 means gone. */
  readonly openRelease?: (
    name: ReleaseName,
  ) => Promise<PreparedRelease | "gone" | "refused" | "unanswered">;
}
