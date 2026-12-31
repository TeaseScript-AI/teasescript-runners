import { isDeepStrictEqual } from "node:util";

import type { PackageBuild } from "../../../player/engine-bridge/player-ops.js";
import { GeneratedSessionRefused } from "../../../player/runtime/generated-session-refused.js";
import { buildId } from "./build-id.js";

/*
 * The generated builds a test process serves its engine hosts by id, its plan's hash: in-process hosts through
 * `servedBuild`, a Worker those served when it is constructed. On a `globalThis` symbol the bundled helper copies share;
 * no file outside `tests/` imports this module or names its key literally. A build is kept as a frozen copy: another
 * under a served id throws; an id not served is refused as by a host given no loader.
 */

/** The registry's symbol's key. */
export const REGISTRY_KEY = "teasescript.tests.servedBuilds";
const REGISTRY = Symbol.for(REGISTRY_KEY);

function registry(): Map<string, PackageBuild> {
  // EVIDENCE: invariant: only this module sets the symbol's property, to a map of builds by id.
  const holder = globalThis as { [REGISTRY]?: Map<string, PackageBuild> };
  return (holder[REGISTRY] ??= new Map());
}

/**
 * Serves a frozen copy of `build` under its id, its plan's hash, which it returns; a different build under that id
 * throws.
 */
export function serveBuild(build: PackageBuild): string {
  const id = buildId(build);
  const { named, table, module } = build;
  const own = structuredClone({ named, table, module });
  const served = registry().get(id);
  if (served === undefined) registry().set(id, Object.freeze(own));
  else if (!isDeepStrictEqual(served, own))
    throw new Error(`A different generated build of package '${id}' is served already.`);
  return id;
}

/** The served build of package `id`, an in-process host's loader; an id not served rejects as a host given none does. */
export function servedBuild(id: string): Promise<PackageBuild> {
  const build = registry().get(id);
  return build === undefined
    ? Promise.reject(
        new GeneratedSessionRefused("This engine host loads no generated build of a package."),
      )
    : Promise.resolve(build);
}

/** The builds served so far, by id, as a Worker constructed now is given them. */
export function servedSoFar(): Readonly<Record<string, PackageBuild>> {
  return Object.fromEntries(registry());
}
