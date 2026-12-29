import { promisify } from "node:util";
import { gzip } from "node:zlib";
import type { PlayerCompilation } from "../player/runtime/runtime-adapter.js";
import { generateJavaScript } from "../src/compiler/javascript/generate.js";
import { GenerationRefused } from "../src/compiler/javascript/refusal.js";
import { serializeValidatedRuntimeJson } from "../src/canonical-json.js";

const gzipped = promisify(gzip);

/** A development package's generated build as the server gives it: the bundle, gzip-compressed, or why it has none. */
export type GeneratedBuild =
  | { readonly kind: "build"; readonly gzipped: Buffer }
  | { readonly kind: "none"; readonly reason: string };

/**
 * The generated build of a package's compilation (#3155), in the form the Playroom's `prepare` takes for a package
 * address `?package=<id>` (`GeneratedBuildBundle`): the plan's canonical JSON, the
 * generator's table as JSON and its module; with `"debug"`, of its debug form (#3027), with the `sidecar` given. A
 * package that does not compile, or that holds a form the generator does not admit yet, has none.
 */
export async function generatedBuild(
  compilation: PlayerCompilation,
  form: "release" | "debug" = "release",
  sidecar?: (plan: NonNullable<PlayerCompilation["plan"]>) => string,
): Promise<GeneratedBuild> {
  const { plan } = compilation;
  if (plan === null) {
    const error = compilation.diagnostics.find((diagnostic) => diagnostic.severity === "error");
    return {
      kind: "none",
      reason: `No generated build: the package does not compile (${error?.code ?? "no code"}).`,
    };
  }
  let program;
  try {
    program = generateJavaScript(plan, form === "debug" ? { form: "debug" } : {});
  } catch (error) {
    if (!(error instanceof GenerationRefused)) throw error;
    return {
      kind: "none",
      reason: `No generated ${form === "debug" ? "debug form" : "build"}: ${error.message}.`,
    };
  }
  const bundle = {
    plan: serializeValidatedRuntimeJson(plan),
    table: JSON.stringify(program.table),
    module: program.module,
    ...(form === "debug" && sidecar !== undefined ? { sidecar: sidecar(plan) } : {}),
  };
  return { kind: "build", gzipped: await gzipped(JSON.stringify(bundle)) };
}
