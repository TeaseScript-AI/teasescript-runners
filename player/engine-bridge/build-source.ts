import type { GeneratedLibrary, ProgramFunction } from "../../src/generated-route.js";
import { type HeldBuild, heldBuild } from "../runtime/generated-runner.js";
import { isRecord } from "./argument-checks.js";
import { loadBuildData } from "./build-data.js";
import type { PackageBuild } from "./player-ops.js";

/*
 * A development package's generated build as the engine's host loads it (`PlayerOpsContext.packageBuild`), all of it
 * outside data. Its table's form, and whether it is of the plan asked for, are checked before its module's text is
 * imported. Its identity is the table's, never derived from the module's text; who holds it to another's checks that after.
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
 * The build that `source` is: its table checked first (`loadBuildData`, with `form` and `plan`), then its needs, which an
 * older build has not, then its module imported in this realm, whose default export is the program. Rejects with what
 * was wrong: what `loadBuildData` throws, or a `TypeError` for needs or a module of the wrong shape.
 */
export async function loadBuildSource(
  { needs, table, module }: Omit<PackageBuild, "sidecar">,
  form: "release" | "debug" = "release",
  plan: string | null = null,
): Promise<HeldBuild> {
  let program: ProgramFunction<GeneratedLibrary> | null = null;
  // The load reads nothing of the module but this function, which it never calls: the module is imported after it.
  const build = loadBuildData(
    table,
    form,
    (rt, d) => {
      if (program === null) throw new Error("The generated module was not imported.");
      return program(rt, d);
    },
    plan,
  );
  if (needs === null) throw new TypeError("The server's generated build is malformed.");
  program = await importProgram(module);
  return heldBuild(build, needs);
}
