import type { InstructionPlan } from "../../src/plan/model.js";
import type { GeneratedLibrary, ProgramFunction } from "../../src/generated-route.js";
import { type HeldBuild, heldBuild } from "../runtime/generated-runner.js";
import { isRecord } from "./argument-checks.js";
import { loadBuildData } from "./build-data.js";

/*
 * A development package's generated build as the engine's host loads it (`PlayerOpsContext.packageBuild`): its table
 * and its module's text, beside the plan they were generated from. Both are outside data. The table is read and checked by the build load before the
 * module's text is imported, and the build's identity is the table's, never derived from the module's text.
 */

/**
 * The build of `plan` from `tableText`, the generated table as JSON, and `moduleText`, its module: the table checked
 * first (`loadBuildData`), then the module imported in this realm from its text, whose default export is the program.
 * Rejects with what was wrong: a `TypeError` for a table or module of the wrong shape or a table not of `form`, or the
 * build load's refusal.
 */
export async function loadBuildSource(
  plan: InstructionPlan,
  tableText: string,
  moduleText: string,
  form: "release" | "debug" = "release",
): Promise<HeldBuild> {
  let program: ProgramFunction<GeneratedLibrary> | null = null;
  // The load reads nothing of the module but this function, which it never calls: the module is imported after it.
  const build = loadBuildData(plan, tableText, form, (rt, d) => {
    if (program === null) throw new Error("The generated module was not imported.");
    return program(rt, d);
  });
  const module: unknown = await import(
    /* @vite-ignore */ `data:text/javascript;charset=utf-8,${encodeURIComponent(moduleText)}`
  );
  if (!isRecord(module) || typeof module.default !== "function")
    throw new TypeError("A generated module's default export is its program, a function.");
  // EVIDENCE: validation: the default export is checked a function above; the build load checked its table.
  program = module.default as ProgramFunction<GeneratedLibrary>;
  return heldBuild(build);
}
