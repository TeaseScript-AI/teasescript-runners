import assert from "node:assert/strict";

import type { PackageBuild } from "../../player/engine-bridge/player-ops.js";
import type { PublishedBuild } from "../../player/publication/manifest.js";
import type { StartOptions } from "../../player/engine-bridge/ops/session.js";
import type { PlayerSessionStart } from "../../player/vue/src/session/sessionStart.js";
import type { PlayerBridge } from "../../player/runtime/player-bridge.js";
import type { PlayerProject } from "../../player/runtime/runtime-adapter.js";
import type { InstructionPlan } from "../../src/index.js";
import { serveBuild } from "./player/build-registry.js";
import { buildOfPlan, generatedBuildOf } from "./player/generated-builds.js";

/** Each plan's and script's generated build, made once: one prepared again names the build it named. */
const planBuilds = new WeakMap<InstructionPlan, PackageBuild>();
const scriptBuilds = new Map<string | PlayerProject, PackageBuild>();
function made<K>(
  cache: { get(key: K): PackageBuild | undefined; set(key: K, build: PackageBuild): void },
  key: K,
  make: (key: K) => PackageBuild,
) {
  let build = cache.get(key);
  if (build === undefined) cache.set(key, (build = make(key)));
  return build;
}

/** The `prepare` of `build`, served by the test process, by its id, as a page that read its manifest asks for it. */
function packageOf(build: PackageBuild) {
  const id = serveBuild(build);
  return { kind: "package", id, named: build.named } as const;
}

/** What a `prepare` of `script` sends: its generated build's package, which the test process serves from now on. */
export function scriptSource(script: string | PlayerProject): ReturnType<typeof packageOf> {
  return packageOf(made(scriptBuilds, script, generatedBuildOf));
}

/** Serves `scripts`' generated builds now, for the Workers a test constructs next. */
export function serveScripts(...scripts: readonly (string | PlayerProject)[]): void {
  for (const script of scripts) scriptSource(script);
}

/** `script` prepared by the composable `player`, as a hosted page has it prepared: its generated build's package. */
export function preparedByPage<P>(
  player: { prepareGeneratedPackage(id: string, named: PublishedBuild): P },
  script: string | PlayerProject,
): P {
  const source = scriptSource(script);
  return player.prepareGeneratedPackage(source.id, source.named);
}

/**
 * `plan`'s generated build (of a plan the test's realm compiled), prepared in the host of `bridge` as a host's
 * `prepare` does; resolves with its token.
 */
export async function preparedPlan(
  bridge: Promise<PlayerBridge>,
  plan: InstructionPlan,
): Promise<string> {
  const reply = await (
    await bridge
  ).client.request("prepare", { source: packageOf(made(planBuilds, plan, buildOfPlan)) });
  const result = reply.result;
  assert.ok(
    typeof result === "object" &&
      result !== null &&
      "kind" in result &&
      result.kind === "prepared" &&
      "plan" in result &&
      typeof result.plan === "string",
    "the host prepared the plan",
  );
  return result.plan;
}

/**
 * `script`'s generated build, prepared in the host of `bridge` as a hosted script's is; resolves with its plan token. A
 * script that does not compile rejects with its first error (`generatedBuildOf`).
 */
export async function preparedSource(
  bridge: PlayerBridge | Promise<PlayerBridge>,
  script: string | PlayerProject,
): Promise<string> {
  const reply = await (await bridge).client.request("prepare", { source: scriptSource(script) });
  const result = reply.result;
  if (result.kind !== "prepared") assert.fail(`the host prepared the script, not: ${result.kind}`);
  return result.plan;
}

/**
 * A Start as the Playroom takes it: the production `PlayerSessionStart`, a held plan's token and its Start options. Every
 * test loader's `prepare` takes this type, so a Start the Playroom would refuse does not compile in a test either.
 */
export type PlanStart = PlayerSessionStart;

/** A Start of `script`, prepared in the host of `bridge` (`preparedSource`), with `options` read at the activation. */
export async function sourceStart(
  bridge: PlayerBridge | Promise<PlayerBridge>,
  script: string | PlayerProject,
  options: () => Omit<StartOptions, "debugMode"> = () => ({}),
): Promise<PlanStart> {
  return { plan: await preparedSource(bridge, script), issuer: await bridge, options };
}
