// The Playroom's production build, as `pnpm run build:player` makes it: the engine Worker's bundle is an ES module, and the
// compiler is a chunk of its own outside what the Worker loads at startup (its entry and the host the entry imports at
// once, with their static imports), which only a source preparation loads by `import()`.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { build } from "vite";

const root = fileURLToPath(new URL("../..", import.meta.url));

/**
 * Checks that the compiler is a chunk of the Worker's bundle outside its startup: the static closure of the entry
 * (`engine.worker.ts`) and of the startup host (`engine-host.ts`), which the entry loads at once by `import()`.
 */
function assertCompilerOutsideStartup(chunks) {
  const byName = new Map(chunks.map((chunk) => [chunk.fileName, chunk]));
  const startup = new Set();
  const visit = (name) => {
    if (startup.has(name)) return;
    startup.add(name);
    for (const next of byName.get(name)?.imports ?? []) visit(next);
  };
  const roots = chunks.filter(
    (chunk) =>
      chunk.facadeModuleId?.endsWith("/engine.worker.ts") ||
      chunk.moduleIds.some((id) => id.endsWith("/engine-host.ts")),
  );
  assert.equal(roots.length, 2, "the entry's chunk and the startup host's");
  for (const chunk of roots) visit(chunk.fileName);
  const compiler = chunks.find((chunk) =>
    chunk.moduleIds.some((id) => id.endsWith("/src/index.ts")),
  );
  assert.ok(compiler, "the compiler is a chunk of the Worker's bundle");
  assert.equal(startup.has(compiler.fileName), false, [...startup].join(", "));
}

test("the Playroom's build bundles the engine Worker as an ES module whose static imports leave the compiler out", async (context) => {
  const outDir = mkdtempSync(join(tmpdir(), "worker-bundle-"));
  context.after(() => rmSync(outDir, { recursive: true, force: true }));
  /** Each Worker bundle the build writes: its format and chunks. */
  const bundles = [];
  await build({
    configFile: join(root, "player/vue/vite.config.ts"),
    logLevel: "warn",
    build: { outDir, sourcemap: false },
    worker: {
      plugins: () => [
        {
          name: "worker-bundle-shape",
          generateBundle(options, bundle) {
            bundles.push({
              format: options.format,
              chunks: Object.values(bundle).filter((output) => output.type === "chunk"),
            });
          },
        },
      ],
    },
  });
  const engine = bundles.filter(({ chunks }) =>
    chunks.some((chunk) => chunk.isEntry && chunk.facadeModuleId?.endsWith("/engine.worker.ts")),
  );
  assert.equal(engine.length, 1, "one engine Worker bundle");
  const [{ format, chunks }] = engine;
  assert.equal(format, "es");
  assertCompilerOutsideStartup(chunks);
});

test("a compiler the startup host imports statically fails the check (negative control)", () => {
  const chunk = (fileName, moduleId, imports, dynamicImports, isEntry = false) => ({
    fileName,
    facadeModuleId: isEntry ? moduleId : null,
    isEntry,
    moduleIds: [moduleId],
    imports,
    dynamicImports,
  });
  const bridge = "/player/engine-bridge";
  const entry = chunk(
    "engine.worker.js",
    `${bridge}/engine.worker.ts`,
    [],
    ["engine-host.js"],
    true,
  );
  const compiler = chunk("compiler.js", "/src/index.ts", [], []);
  // The host loads the compiler only by `import()`: the check passes.
  const lazyHost = chunk("engine-host.js", `${bridge}/engine-host.ts`, [], ["compiler.js"]);
  assertCompilerOutsideStartup([entry, lazyHost, compiler]);
  // The host imports it statically, so the Worker loads it at startup: the check fails.
  const eagerHost = chunk("engine-host.js", `${bridge}/engine-host.ts`, ["compiler.js"], []);
  assert.throws(
    () => assertCompilerOutsideStartup([entry, eagerHost, compiler]),
    assert.AssertionError,
  );
});
