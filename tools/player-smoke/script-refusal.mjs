// Whether a script a listed smoke scenario plays (`core-refusals.mjs`) still gets `TSC014`, compiled as the smoke
// compiles it: a test package as the playground server publishes it, a waiting fixture as
// `tools/generated-build/write-package.mjs` builds it, a development scenario as the engine's host builds it.
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { PackageFolder } from "../../dist/playground/package-folder.js";
import { developmentScenarioBuild } from "../../dist/player/engine-bridge/development-scenario-build.js";
import { compilePlayerProject } from "../../dist/player/runtime/compile-project.js";
import { compileSource } from "../../dist/src/compiler.js";

const at = (path) => fileURLToPath(new URL(`../../${path}`, import.meta.url));

/** What compiling the package in `folder` reports, as the playground server publishes it. */
async function packageDiagnostics(folder) {
  const catalog = await new PackageFolder(folder).scan();
  if (catalog.sources.length === 0) throw new Error(`the package ${folder} has no script`);
  return compilePlayerProject({
    files: catalog.sources,
    images: catalog.images,
    unreadableFiles: catalog.unreadable,
  }).diagnostics;
}

const COMPILE = {
  package: (name) => packageDiagnostics(at(`tests/fixtures/packages/${name}`)),
  async waiting(name) {
    const path = at(`tests/helpers/generated-waiting/modules/${name}.tease`);
    return compileSource(await readFile(path, "utf8")).diagnostics;
  },
  async dev(name) {
    const built = await developmentScenarioBuild(name);
    return built.kind === "notCompiled" ? built.diagnostics : [];
  },
};

/** The first `TSC014` message of `script` (`kind name`, as `core-refusals.mjs` names it), or `null` where it has none. */
export async function scriptRefusal(script) {
  const [kind, name] = script.split(" ");
  const diagnostics = await COMPILE[kind](name);
  return diagnostics.find((diagnostic) => diagnostic.code === "TSC014")?.message ?? null;
}

/** Why the package in `folder` does not compile: each error with its code, its place and its message; none if it does. */
export async function packageErrors(folder) {
  const diagnostics = await packageDiagnostics(folder);
  return diagnostics
    .filter(({ severity }) => severity === "error")
    .map(
      ({ code, path, line, column, message }) => `${code} at ${path}:${line}:${column}: ${message}`,
    );
}
