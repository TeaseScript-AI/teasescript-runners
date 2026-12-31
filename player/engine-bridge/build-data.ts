import {
  type GeneratedBuild,
  GeneratedBuildRefused,
  type GeneratedLibrary,
  loadBuildText,
  type ProgramFunction,
} from "../../src/generated-route.js";

import {
  type KeptBuildIdentity,
  keptBuildIdentityText,
  keptIdentityOf,
} from "../persistence/kept-build-identity.js";

export type PlayerBuild = GeneratedBuild<GeneratedLibrary>;

/**
 * Whether a load rejected with `error` for good: the table is of an engine interface this runtime does not run, or of
 * another table version.
 */
export function isOtherInterface(error: unknown): error is GeneratedBuildRefused {
  return error instanceof GeneratedBuildRefused && error.reason === "engine interface";
}

/**
 * The build of `tableText`, the generated table as JSON, with `program` as its program: the table parsed and its form
 * checked by the build load (`loadBuildText`), of `form` (marks only in the debug form, #3027), and of `code`, which its
 * manifest names. The one way the Worker, Debug and the parent page load a table. Throws what was wrong: a `TypeError`
 * for a malformed table or one of the other form or other code, or the build load's refusal. It imports no module.
 */
export function loadBuildData(
  tableText: string,
  form: "release" | "debug",
  code: KeptBuildIdentity,
  program: ProgramFunction<GeneratedLibrary>,
): PlayerBuild {
  const build = loadBuildText<GeneratedLibrary>(tableText, program);
  if ((build.debug !== null) !== (form === "debug"))
    throw new TypeError(
      form === "debug"
        ? "A generated build loaded as the debug form is a debug build: its table has debug marks."
        : "A generated build this host loads is a release build: its table has no debug marks.",
    );
  if (keptIdentityOf(build) !== keptBuildIdentityText(code))
    throw new TypeError("The generated table is of other code than its manifest names.");
  return Object.freeze(build);
}

/** The program of a build that only reads saves (`readGeneratedSave`), which never calls it. */
export const UNCALLED_PROGRAM: ProgramFunction<GeneratedLibrary> = () => {
  throw new Error("This build reads saves only and runs no program.");
};
