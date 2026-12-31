import { readSaveOnce, refuseOtherInterface } from "../../../src/generated-route.js";
import { CheckpointError } from "../../../src/playback.js";
import { type KeptBuildIdentity, keptBuildIdentityText } from "../kept-build-identity.js";
import type { BuildAuthority } from "./candidate.js";

/**
 * The parent's build authority from the code the host's manifest names, and no table: a save is opened by its envelope,
 * identity and checksum. Whether its state can be used shows as a room restores it, or at an import's review, which
 * loads the table (`parent-transfers.ts`). Throws for the code of an engine interface this runtime does not run.
 */
export function buildAuthority(code: KeptBuildIdentity): BuildAuthority {
  refuseOtherInterface(code);
  const openSave: BuildAuthority["openSave"] = (save) => {
    let read;
    try {
      read = readSaveOnce(save, code);
    } catch (error) {
      // Only the reader's own refusal withdraws Continue; another error decides nothing.
      if (!(error instanceof CheckpointError)) throw error;
      return { refusal: OTHER_CODE.has(error.info.code) ? "wrongBuild" : "malformed", error };
    }
    // Refused with an error of its own, as the reader's refusals carry theirs, so that an import's review classifies it
    // as the direct Playroom's restore does (`restoreRefusal`: damage).
    const damaged = (why: string) => ({ refusal: "malformed", error: new TypeError(why) }) as const;
    const { state } = read;
    if (typeof state !== "object" || state === null)
      return damaged("The save's state is not an object.");
    const next = "nextEventSequence" in state ? state.nextEventSequence : null;
    const files = "storedFiles" in state ? state.storedFiles : null;
    if (
      typeof next !== "number" ||
      !Array.isArray(files) ||
      !files.every((file) => typeof file === "string")
    )
      return damaged("The save's state has no next event sequence or stored files.");
    return {
      ...read,
      nextEventSequence: next,
      storedFiles: files,
      ended: "status" in state && (state.status === "halted" || state.status === "failed"),
    };
  };
  return { identity: keptBuildIdentityText(code), openSave, refusedAt: new Map() };
}

/** The save reader's refusals of a save of other code, or of an engine interface this runtime does not run. */
const OTHER_CODE: ReadonlySet<string> = new Set(["TSK005", "TSK006"]);
