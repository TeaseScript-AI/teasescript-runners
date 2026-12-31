import type { InstructionPlan } from "../../src/plan/model.js";
import type { GeneratedLibrary, ProgramFunction } from "../../src/generated-route.js";
import { type HeldBuild, heldBuild } from "../runtime/generated-runner.js";
import { isRecord } from "./argument-checks.js";
import { loadBuildData } from "./build-data.js";

/*
 * A development package's generated build as the engine's host loads it (`PlayerOpsContext.packageBuild`): its table
 * and its module's text, beside the plan they were generated from. Both are outside data. The table is read and checked
 * by the build load before the module's text is imported, and the build's identity is the table's, never derived from
 * the module's text.
 */

/**
 * The programs imported here, by their module's text: a Worker that loads a build again, as each rewind does, compiles it
 * once and holds one module of it, which a realm never lets go.
 */
const imported = new Map<string, ProgramFunction<GeneratedLibrary>>();

/** The program that the module of text `moduleText` exports, imported in this realm. */
async function importProgram(moduleText: string): Promise<ProgramFunction<GeneratedLibrary>> {
  const known = imported.get(moduleText);
  if (known !== undefined) return known;
  let blob = "";
  try {
    // A browser imports some megabytes two to three times faster from a `blob:` address (#9184); Node imports from none.
    const module: unknown = await import(
      /* @vite-ignore */ "process" in globalThis
        ? `data:text/javascript;charset=utf-8,${encodeURIComponent(moduleText)}`
        : (blob = URL.createObjectURL(new Blob([moduleText], { type: "text/javascript" })))
    );
    if (!isRecord(module) || typeof module.default !== "function")
      throw new TypeError("A generated module's default export is its program, a function.");
    // EVIDENCE: validation: the default export is checked a function above; the build load checked its table.
    const program = module.default as ProgramFunction<GeneratedLibrary>;
    imported.set(moduleText, program);
    return program;
  } finally {
    URL.revokeObjectURL(blob);
  }
}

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
  program = await importProgram(moduleText);
  return heldBuild(build);
}
