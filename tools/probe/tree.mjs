// The built modules `probe.mjs` compiles and plays with, from this checkout's build or --tree's (its header). A module
// or export the probe reads that the build lacks ends the probe with exit 2, named, so that an older tree played with
// a newer probe never runs on with an `undefined` in its place.
import { existsSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

/**
 * The module at `path` under `folder` (a build's `dist/src` or `dist/tests/helpers`), whose exports read as its own,
 * except that reading one it lacks ends the probe.
 */
export async function builtModule(folder, path) {
  const file = join(folder, path);
  if (!existsSync(file)) lacking(`The build at ${folder} has no ${path}, which this probe reads.`);
  return namedExports(await import(pathToFileURL(file).href), folder, path);
}

/**
 * `exports`, read from the build at `folder` (`what`, the module or modules they come from), except that reading a name
 * it lacks ends the probe.
 */
export function namedExports(exports, folder, what) {
  // (`then` is read by the `await` that takes a module, and a module namespace has none)
  return new Proxy(exports, {
    get: (target, name) =>
      typeof name === "symbol" || name === "then" || name in target
        ? target[name]
        : lacking(
            `The build at ${folder} has no export ${name} in ${what}, which this probe reads.`,
          ),
  });
}

function lacking(message) {
  console.error(message);
  process.exit(2);
}
