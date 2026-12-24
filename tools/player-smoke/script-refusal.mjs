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

const COMPILE = {
  async package(name) {
    const catalog = await new PackageFolder(at(`tests/fixtures/packages/${name}`)).scan();
    if (catalog.sources.length === 0) throw new Error(`the test package ${name} has no script`);
    return compilePlayerProject({
      files: catalog.sources,
      images: catalog.images,
      unreadableFiles: catalog.unreadable,
    }).diagnostics;
  },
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
