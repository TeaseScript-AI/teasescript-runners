import { compileProject, MAIN_FILE_PATH } from "../../src/index.js";
import type { PlayerCompilation, PlayerProject } from "./runtime-adapter.js";

/*
 * The compiler's part of the Playroom: compiling a script's source. The engine Worker loads this module only on a
 * scenario `prepare` (`engine-bridge/player-ops.ts`), so a Worker that plays package builds never loads the compiler.
 */

/** Compiles a project, or a single source as the `main.tease` of a one-file project, without running it. */
export function compilePlayerProject(script: string | PlayerProject): PlayerCompilation {
  const project =
    typeof script === "string" ? { files: [{ path: MAIN_FILE_PATH, source: script }] } : script;
  const compilation = compileProject(project.files, {
    ...(project.images === undefined ? {} : { images: project.images }),
    ...(project.media === undefined ? {} : { media: project.media }),
    ...(project.unreadableFiles === undefined ? {} : { unreadableFiles: project.unreadableFiles }),
  });
  return Object.freeze({
    plan: compilation.plan,
    diagnostics: Object.freeze(
      compilation.diagnostics.map((diagnostic) =>
        Object.freeze({
          // (this one is for the player and the creator to read)
          path: diagnostic.name,
          line: diagnostic.span.start.line + 1,
          column: diagnostic.span.start.column + 1,
          severity: diagnostic.severity,
          code: diagnostic.code,
          message: diagnostic.message,
        }),
      ),
    ),
  });
}
