// Loaded before a program (`node --import=<this file>?built=<a folder's file: URL, ending in />`), it lets no module of
// that folder load, as where nothing is built there: `node-test.mjs` gives it the checkout's `dist/`. CI runs the tests
// that launcher starts before its build (`check:pretest`), but a queue job's checkout is built, so a tool module that
// imported `dist/` passed there and failed at load in CI alone (#7706).
// Not seen: a file of the folder that is read, not loaded as a module, and what a program the test starts loads: some
// tools load a built preload only where it exists (`test-output-filter.mjs`), which CI never meets.
// Stricter than CI in one case: a test's own process that loads a built module only where it exists fails here too.
import { registerHooks } from "node:module";

const built = new URL(import.meta.url).searchParams.get("built");

registerHooks({
  resolve(specifier, context, next) {
    const found = next(specifier, context);
    if (!found.url.startsWith(built)) return found;
    throw Object.assign(
      new Error(
        `${specifier}, which ${context.parentURL} imports, is in dist/, and CI runs this test before it builds: ` +
          "load it only where a build is sure to exist, or move what the test needs out of dist/",
      ),
      { code: "ERR_MODULE_NOT_FOUND", url: found.url },
    );
  },
});
