import {
  type GeneratedBuild,
  GeneratedBuildRefused,
  type GeneratedLibrary,
  loadBuildText,
  type ProgramFunction,
} from "../../src/generated-route.js";

export type PlayerBuild = GeneratedBuild<GeneratedLibrary>;

/**
 * Whether a load rejected with `error` for good: the table is of another engine interface than this runtime's, or of
 * another table version.
 */
export function isOtherInterface(error: unknown): error is GeneratedBuildRefused {
  return error instanceof GeneratedBuildRefused && error.reason === "engine interface";
}

/**
 * The build of `tableText`, the generated table as JSON, with `program` as its program: the table parsed and its form
 * checked by the build load (`loadBuildText`), of `form` (marks only in the debug form, #3027), and of `plan`, as a
 * build's code names it, or of any plan where that is `null`. Throws what was wrong: a `TypeError` for a malformed
 * table or one of the other form, `OtherPlan`, or the build load's refusal. It imports no module.
 */
export function loadBuildData(
  tableText: string,
  form: "release" | "debug",
  program: ProgramFunction<GeneratedLibrary>,
  plan: string | null = null,
): PlayerBuild {
  const build = loadBuildText<GeneratedLibrary>(tableText, program);
  if ((build.debug !== null) !== (form === "debug"))
    throw new TypeError(
      form === "debug"
        ? "A generated build loaded as the debug form is a debug build: its table has debug marks."
        : "A generated build this host loads is a release build: its table has no debug marks.",
    );
  if (plan !== null && build.code.plan !== plan) throw new OtherPlan();
  return Object.freeze(build);
}

/** The build is of another plan than the one it was loaded for, as after a change of the package's files. */
export class OtherPlan extends Error {
  override readonly name = "OtherPlan";

  constructor() {
    super("The generated build is of another plan.");
  }
}

/** The program of a build that only reads saves (`readGeneratedSave`), which never calls it. */
export const UNCALLED_PROGRAM: ProgramFunction<GeneratedLibrary> = () => {
  throw new Error("This build reads saves only and runs no program.");
};
