// Why the type checker refused a project (`TSC014`), for `probe.mjs --play`: its held gate's reason, as `--route` reads
// it, and what the analysis answers past that refusal.
import { join } from "node:path";

import { refusalPlaces } from "../refusal-count.mjs";
import { builtModule } from "./tree.mjs";

/** `(files, options) => lines`, over the built tree at `tree`. */
export async function refusalReader(tree) {
  const dist = join(tree, "dist", "src");
  const { compileProjectWithBackend } = await builtModule(dist, "compiler.js");
  const { CandidateOutsideSlice, CORE_BACKEND, coreOutcome } = await builtModule(
    dist,
    "type-inference/core/backend.js",
  );
  const { hostFunctions, outsideSyntax } = await builtModule(
    dist,
    "type-inference/core/slice-syntax.js",
  );
  const placed = await refusalPlaces(tree);

  const gateOf = (files, options) => {
    let gate;
    const analyze = (request) => {
      try {
        return CORE_BACKEND.analyze(request);
      } catch (error) {
        if (error instanceof CandidateOutsideSlice) {
          const { globals = [], builtins = [] } = request.options;
          const screen = outsideSyntax(request.files, new Set(globals), hostFunctions(builtins));
          gate = screen === null ? placed(request, error, "answers").because : "the syntax screen";
        }
        throw error;
      }
    };
    try {
      compileProjectWithBackend(files, options, { name: CORE_BACKEND.name, analyze });
    } catch (error) {
      if (gate === undefined) throw error;
    }
    return gate ?? "none: it did not refuse this time";
  };
  const past = (files, options) => {
    const { diagnostics = [], plan } = compileProjectWithBackend(files, options, {
      name: CORE_BACKEND.name,
      analyze: (request) => coreOutcome(request, "past"),
    });
    if (diagnostics.length === 0) return [plan ? "compiles clean (not played)" : "no plan"];
    return diagnostics
      .slice(0, 5)
      .map(({ severity, code, message }) => `${severity} ${code}: ${message}`);
  };
  const said = (read) => {
    try {
      return read();
    } catch (error) {
      return `not read: ${error?.name}: ${error?.message}`;
    }
  };
  return (files, options) => [
    `gate: ${said(() => gateOf(files, options))}`,
    ...[said(() => past(files, options))].flat().map((line) => `past the refusal: ${line}`),
  ];
}
