import { readGeneratedSave, readSaveOnce } from "../../../src/generated-route.js";
import { CheckpointError } from "../../../src/playback.js";
import {
  loadBuildData,
  type PlayerBuild,
  UNCALLED_PROGRAM,
} from "../../engine-bridge/build-data.js";
import type { PackageBuild } from "../../engine-bridge/player-ops.js";
import { keptIdentityOf } from "../kept-build-identity.js";
import { DebugUnavailable } from "../session-transfer-read.js";
import type { BuildAuthority, SaveAdmission } from "./candidate.js";

/** A form's table, and how its manifest names it. */
type NamedTable = Pick<PackageBuild, "named" | "table">;

/**
 * The parent's build authority from the host's release table, and on demand its debug form's (`null`: none), read with no
 * program, so the package's module never loads here. A save at a debug stop is read by the debug form
 * (`readSaveOnce`'s `atDebugStop`) of the same build. A save is parsed once (`readSaveOnce`): an Import's review admits
 * the keep's read (`OpenedSave.admit`).
 */
export function buildAuthority(
  { named, table }: NamedTable,
  debugTable: () => Promise<NamedTable | null>,
): BuildAuthority & SaveAdmission {
  const release = loadBuildData(table, "release", named.code, UNCALLED_PROGRAM);
  const identity = keptIdentityOf(release);
  let debug: Promise<PlayerBuild | DebugUnavailable> | null = null;
  // Without that form, a save at a debug stop is refused as `malformed` with a `DebugUnavailable` (`restoreRefusal`);
  // a rejected load is asked again, as `debugFormOf` does, and so is a form of other files, which that keeps as
  // unavailable. An admission on either rejects (`admitSave`).
  const debugForm = () => {
    const loading = (debug ??= debugTable().then((found) => {
      if (found === null)
        return new DebugUnavailable("The host has no debug form of this package.");
      const form = loadBuildData(found.table, "debug", found.named.code, UNCALLED_PROGRAM);
      if (form.code.plan !== release.code.plan)
        throw new Error("The package changed since this page loaded it.");
      return keptIdentityOf(form) === identity
        ? form
        : new DebugUnavailable("The host's debug form is of other code.");
    }));
    return loading.catch((error: unknown) => {
      if (debug === loading) debug = null;
      return { unloaded: new DebugUnavailable("The debug form did not load.", { cause: error }) };
    });
  };
  /**
   * The form that reads a save, by whether it was saved at a debug stop; the refusal of a debug form unavailable; or
   * `unloaded`, a load that failed.
   */
  const formOf = async (atDebugStop: boolean) => {
    const form = atDebugStop ? await debugForm() : release;
    if ("unloaded" in form) return form;
    return form instanceof DebugUnavailable ? { refusal: "malformed" as const, error: form } : form;
  };
  const open = (save: string): ReturnType<BuildAuthority["openSave"]> => {
    let read;
    try {
      read = readSaveOnce(save, release.code);
    } catch (error) {
      return refusalOf(error);
    }
    // The state's next event sequence and the files it knows as stored; its check asks only for the form that reads it.
    const { state, atDebugStop } = read;
    // Refused with an error of its own, as the reader's refusals carry theirs, so that an import's review classifies it
    // as the direct Playroom's restore does (`restoreRefusal`: damage).
    if (typeof state !== "object" || state === null)
      return { refusal: "malformed", error: new TypeError("The save's state is not an object.") };
    const next = "nextEventSequence" in state ? state.nextEventSequence : null;
    const files = "storedFiles" in state ? state.storedFiles : null;
    if (
      typeof next !== "number" ||
      !Array.isArray(files) ||
      !files.every((file) => typeof file === "string")
    )
      return {
        refusal: "malformed",
        error: new TypeError("The save's state has no next event sequence or stored files."),
      };
    return {
      nextEventSequence: next,
      storedFiles: files,
      state,
      checksum: read.checksum,
      async check() {
        try {
          const form = await formOf(atDebugStop);
          if ("unloaded" in form) return { refusal: "malformed", error: form.unloaded };
          if ("refusal" in form) return form;
          return null;
        } catch (error) {
          return refusalOf(error);
        }
      },
      async admit() {
        const form = await formOf(atDebugStop);
        // A debug form that did not load decides nothing: the admission rejects, and no offer stands on it (91624 on
        // #6099).
        if ("unloaded" in form) throw form.unloaded;
        try {
          if ("refusal" in form) return form;
          // The decoding a restore runs, so that a save whose state the build cannot decode is refused before an
          // import commits it.
          readGeneratedSave(form, read);
          return {
            ended: "status" in state && (state.status === "halted" || state.status === "failed"),
          };
        } catch (error) {
          return refusalOf(error);
        }
      },
    };
  };
  return {
    identity,
    openSave: (save) => open(save),
    openKeep: (save) => open(save),
    async admitSave(save) {
      const opened = typeof save === "string" ? open(save) : save;
      return "refusal" in opened ? opened : opened.admit();
    },
  };
}

/** The save reader's refusals of a save of other code, or of another engine interface. */
const OTHER_CODE: ReadonlySet<string> = new Set(["TSK005", "TSK006"]);

const refusalOf = (error: unknown) => ({
  refusal:
    error instanceof CheckpointError && OTHER_CODE.has(error.info.code)
      ? ("wrongBuild" as const)
      : ("malformed" as const),
  error,
});
