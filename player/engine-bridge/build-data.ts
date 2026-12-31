import type { InstructionPlan } from "../../src/plan/model.js";
import {
  type GeneratedBuild,
  GeneratedBuildRefused,
  type GeneratedLibrary,
  loadBuildText,
  type ProgramFunction,
} from "../../src/generated-route.js";

/** A loaded build beside its plan, which the player reads for what the build's own facts leave out. */
export interface PlayerBuild extends GeneratedBuild<GeneratedLibrary> {
  readonly plan: InstructionPlan;
}

/**
 * Whether a load rejected with `error` for good: the table is of another engine interface than this runtime's, or of
 * another table version.
 */
export function isOtherInterface(error: unknown): error is GeneratedBuildRefused {
  return error instanceof GeneratedBuildRefused && error.reason === "engine interface";
}

/**
 * The build of `plan` from `tableText`, the generated table as JSON, with `program` as its program: the table parsed
 * and its form checked by the build load (`loadBuildText`), and of `form` (marks only in the debug form, #3027). Throws
 * what was wrong: a `TypeError` for a malformed table or one of the other form, or the build load's refusal. It imports
 * no module.
 */
export function loadBuildData(
  plan: InstructionPlan,
  tableText: string,
  form: "release" | "debug",
  program: ProgramFunction<GeneratedLibrary>,
): PlayerBuild {
  const build = loadBuildText<GeneratedLibrary>(plan, tableText, program);
  if ((build.debug !== null) !== (form === "debug"))
    throw new TypeError(
      form === "debug"
        ? "A generated build loaded as the debug form is a debug build: its table has debug marks."
        : "A generated build this host loads is a release build: its table has no debug marks.",
    );
  return Object.freeze({ ...build, plan });
}

/** The program of a build that only reads saves (`readGeneratedSave`), which never calls it. */
export const UNCALLED_PROGRAM: ProgramFunction<GeneratedLibrary> = () => {
  throw new Error("This build reads saves only and runs no program.");
};
