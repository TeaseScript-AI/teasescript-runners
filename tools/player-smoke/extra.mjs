// The Playroom browser smoke's extra scenarios and packages from outside its checkout, as the header of
// `tools/player-browser-smoke.mjs` defines them.
import { readdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { types } from "node:util";

// A name as the smoke's own are, which `PLAYER_SMOKE_ONLY` can select: it splits its list at commas and trims each.
const SCENARIO_NAME = /^[A-Za-z][A-Za-z0-9]*$/u;

/**
 * The extra scenarios of `env.PLAYER_SMOKE_EXTRA`, as `[name, run]` in their module's order, and the package folders
 * of `env.PLAYER_SMOKE_EXTRA_PACKAGES` (`null` without it); `null` without either variable. Paths resolve against the
 * working directory. Throws, naming the variable and the path, for each refusal the header lists before Chromium.
 */
export async function readExtra(env, fixturePackages) {
  const module = env.PLAYER_SMOKE_EXTRA || undefined;
  const packages = env.PLAYER_SMOKE_EXTRA_PACKAGES || undefined;
  if (module === undefined) {
    if (packages !== undefined)
      throw new Error(
        `PLAYER_SMOKE_EXTRA_PACKAGES=${resolve(packages)} needs PLAYER_SMOKE_EXTRA: the smoke's own scenarios play no extra package`,
      );
    return null;
  }
  const path = resolve(module);
  return {
    module: path,
    scenarios: await readScenarios(path),
    packages:
      packages === undefined ? null : await readPackages(resolve(packages), fixturePackages),
  };
}

/**
 * The first segment of a request path `/dev-package/<segment>/…`, decoded as the playground server decodes the path;
 * `null` for any other path.
 */
export function requestedPackage(url) {
  let path;
  try {
    path = decodeURIComponent((url ?? "").split("?", 1)[0]);
  } catch {
    return null;
  }
  return /^\/dev-package\/([^/]+)\//u.exec(path)?.[1] ?? null;
}

async function readScenarios(path) {
  let exports;
  try {
    exports = await import(pathToFileURL(path).href);
  } catch (error) {
    throw new Error(`PLAYER_SMOKE_EXTRA: cannot import ${path}: ${reason(error)}`, {
      cause: error,
    });
  }
  const { scenarios } = exports;
  if (typeof scenarios !== "object" || scenarios === null || Array.isArray(scenarios))
    throw new Error(`PLAYER_SMOKE_EXTRA: ${path} exports no object \`scenarios\``);
  let entries;
  try {
    entries = Object.entries(scenarios);
  } catch (error) {
    throw new Error(`PLAYER_SMOKE_EXTRA: cannot read the scenarios of ${path}: ${reason(error)}`, {
      cause: error,
    });
  }
  if (entries.length === 0) throw new Error(`PLAYER_SMOKE_EXTRA: ${path} names no scenario`);
  for (const [name, run] of entries) {
    if (!SCENARIO_NAME.test(name))
      throw new Error(
        `PLAYER_SMOKE_EXTRA: ${path}: the scenario name ${JSON.stringify(name)} is not a letter followed by letters and digits`,
      );
    // The runner awaits what a scenario returns, so a generator's body would never run; Node's own classification,
    // not a property the module holds, decides.
    if (!types.isAsyncFunction(run) || types.isGeneratorFunction(run))
      throw new Error(`PLAYER_SMOKE_EXTRA: ${path}: the scenario ${name} is not an async function`);
  }
  return entries;
}

async function readPackages(root, fixturePackages) {
  let entries;
  try {
    entries = await readdir(root, { withFileTypes: true });
  } catch (error) {
    throw new Error(`PLAYER_SMOKE_EXTRA_PACKAGES: cannot read ${root}: ${reason(error)}`, {
      cause: error,
    });
  }
  const names = new Set();
  // A hidden entry is no package to the playground's root (`isPackageId`); a link, or a folder whose name has a
  // backslash, is one it would not serve.
  for (const entry of entries) {
    if (entry.name.startsWith(".")) continue;
    if (entry.isSymbolicLink() || (entry.isDirectory() && entry.name.includes("\\")))
      throw new Error(
        `PLAYER_SMOKE_EXTRA_PACKAGES: ${join(root, entry.name)} is a link or a name with a backslash, which the playground does not serve`,
      );
    if (entry.isDirectory()) names.add(entry.name);
  }
  if (names.size === 0)
    throw new Error(`PLAYER_SMOKE_EXTRA_PACKAGES: ${root} holds no package folder`);
  const own = await readdir(fixturePackages, { withFileTypes: true });
  const shared = own.filter((entry) => entry.isDirectory() && names.has(entry.name));
  if (shared.length > 0)
    throw new Error(
      `PLAYER_SMOKE_EXTRA_PACKAGES: ${shared.map((entry) => entry.name).join(", ")} in ${root} also named in the smoke's own packages, ${fixturePackages}`,
    );
  return { root, names };
}

function reason(error) {
  return error instanceof Error ? error.message : String(error);
}
