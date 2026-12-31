import { loadBuildSource } from "../../../player/engine-bridge/build-source.js";
import type { PackageBuild, PrepareResult } from "../../../player/engine-bridge/player-ops.js";
import type { StartOptions } from "../../../player/engine-bridge/ops/session.js";
import type { GeneratedPlayerRunner, HeldBuild } from "../../../player/runtime/generated-runner.js";
import type { PlayerBridge } from "../../../player/runtime/player-bridge.js";
import {
  createGeneratedPlayerSession,
  restoreGeneratedPlayerSession,
  type PlayerProject,
  type PlayerRuntimeRestorePoint,
  type PlayerRuntimeSession,
  type TraceDelivery,
} from "../../../player/runtime/runtime-adapter.js";
import type { PlayerSessionStart } from "../../../player/vue/src/session/sessionStart.js";
import { compileProject } from "../../../src/compiler.js";
import { generateJavaScript } from "../../../src/compiler/javascript/generate.js";
import type { InstructionPlan } from "../../../src/index.js";
import { fileEnding } from "../../../player/publication/file-names.js";
import {
  MANIFEST_FORMAT,
  MANIFEST_VERSION,
  type PlayableManifest,
} from "../../../player/publication/manifest.js";
import { buildOf, publishedFile } from "../../../player/publication/publish-build.js";
import { playNeeds } from "../../../player/runtime/plan-metadata.js";
import { buildId } from "./build-id.js";
import { knownPlan } from "./known-plans.js";
import { MAIN_FILE_PATH } from "../../../src/project-paths.js";
import type { FreshRuntimeOptions } from "../../../src/playback.js";
import { type RandomControlOptions, type RuntimeDebugContext } from "../../../src/playback.js";

/*
 * A script's generated build as the development server serves a package's (`playground/published-script.ts`), for a
 * test's engine host: the host is given its builds where it is constructed (a Node Worker's `packageBuilds`, the
 * in-process backend's `packageBuild` loader), and `prepare` names a build by its id, never carrying its module
 * (#2831).
 */

/** A release build, or a debug build, whose sessions also pause at an author's draw and stop at statements (#3027). */
type BuildForm = "release" | "debug";

/** `script`'s generated build in `form`: what the Playroom needs to know of it, the generator's table as JSON, its module. */
export function generatedBuildOf(
  script: string | PlayerProject,
  form: BuildForm = "release",
): PackageBuild {
  const project =
    typeof script === "string" ? { files: [{ path: MAIN_FILE_PATH, source: script }] } : script;
  const { plan, diagnostics } = compileProject(project.files, {
    ...(project.images === undefined ? {} : { images: project.images }),
    ...(project.unreadableFiles === undefined ? {} : { unreadableFiles: project.unreadableFiles }),
  });
  if (plan === null) {
    const error = diagnostics.find((diagnostic) => diagnostic.severity === "error");
    throw new Error(
      error === undefined
        ? "The script did not compile."
        : `${error.path}:${error.span.start.line + 1}:${error.span.start.column + 1}: ${error.message}`,
    );
  }
  return buildOfPlan(plan, form);
}

/** `plan`'s generated build in `form`; `plan` is a compilation of the test's realm, the only plan the generator takes. */
export function buildOfPlan(plan: InstructionPlan, form: BuildForm = "release"): PackageBuild {
  // A form the generator does not admit throws its `GenerationRefused`, naming the form.
  return packageOf(plan, generateJavaScript(plan, form === "debug" ? { form } : {}), form);
}

/** The package's build `program` is, one generator run of `plan` in `form`; its source file is empty. */
export function packageOf(
  plan: InstructionPlan,
  program: ReturnType<typeof generateJavaScript>,
  form: BuildForm = "release",
): PackageBuild {
  knownPlan(plan);
  return buildOf("tease", form, program, {
    needs: playNeeds(plan),
    source: publishedFile("tease", "source.json", "{}"),
  });
}

export { buildId };

/** `build` with `text` as its `file`, which its manifest then names; a debug build comes with its source file. */
export function withFile(
  build: PackageBuild,
  file: "table" | "module" | "source",
  text: string,
): PackageBuild {
  const named = {
    ...build.named,
    [file]: publishedFile("tease", fileEnding(build.named[file].name)!, text),
  };
  if (file !== "source") return { ...build, named, [file]: text };
  const debug = fileEnding(named.table.name) === "debug.table.json";
  return { ...build, named, ...(debug ? { sidecar: text } : {}) };
}

/** What a server's `manifest.json` says of `build`, with `media` beside it. */
export function manifestFor(
  { named }: PackageBuild,
  media: readonly string[] = [],
): PlayableManifest {
  return Object.assign(
    { format: MANIFEST_FORMAT, version: MANIFEST_VERSION },
    {
      identity: { title: null, author: null },
      build: named,
      scripts: [],
      images: [],
      media: media.map((path) => ({ path })),
    },
  );
}

/** `builds` by their ids, as a Node Worker is given them (`nodeWorkerPort`, `topologyBridge`). */
export function buildsOf(
  ...builds: readonly PackageBuild[]
): Readonly<Record<string, PackageBuild>> {
  return Object.fromEntries(builds.map((build) => [buildId(build), build]));
}

/** The in-process backend's `packageBuild` loader of `builds`: an id it was not given rejects, as a Worker's does. */
export function buildLoader(
  ...builds: readonly PackageBuild[]
): (id: string) => Promise<PackageBuild> {
  const byId = buildsOf(...builds);
  return (id) =>
    Object.hasOwn(byId, id)
      ? Promise.resolve(byId[id]!)
      : Promise.reject(new Error(`The server has no generated build of package '${id}'.`));
}

/** `build` prepared by its id in the host of `bridge`, which was given it; resolves with the plan token. */
export async function preparedBuild(
  bridge: PlayerBridge | Promise<PlayerBridge>,
  build: PackageBuild,
): Promise<string> {
  const id = buildId(build);
  const reply = await (await bridge).client.request("prepare", { source: { kind: "package", id } });
  // EVIDENCE: validation: `prepare` replies from the same build with its result.
  const result = reply.result as PrepareResult;
  if (result.kind !== "prepared") throw new Error(`prepare gave ${result.kind}`);
  return result.plan;
}

/** A Start of `build`, prepared in the host of `bridge`, with `options`, for the composable's `prepare`. */
export async function buildStart(
  bridge: PlayerBridge | Promise<PlayerBridge>,
  build: PackageBuild,
  options: () => Omit<StartOptions, "debugMode"> = () => ({}),
): Promise<PlayerSessionStart> {
  const plan = await preparedBuild(bridge, build);
  return { plan, issuer: await bridge, options };
}

/**
 * A development server's builds for a test file's hosts: `of` gives a script's build, making it the first time; the
 * in-process backend's `loader` serves every build made so far, as a server does when its page asks, and a Worker is
 * given `builds()`, those made before it is constructed (`scripts` are made at once).
 */
export function servedBuilds(
  ...scripts: readonly (string | PlayerProject)[]
): Served<string | PlayerProject> {
  const served = servedBy(generatedBuildOf);
  for (const script of scripts) served.of(script);
  return served;
}

/** As `servedBuilds`, of plans a test's realm compiled (`buildOfPlan`). */
export const servedPlans = (): Served<InstructionPlan> => servedBy(buildOfPlan);

interface Served<K> {
  of(key: K): PackageBuild;
  builds(): Readonly<Record<string, PackageBuild>>;
  readonly loader: (id: string) => Promise<PackageBuild>;
}

function servedBy<K>(make: (key: K) => PackageBuild): Served<K> {
  const byKey = new Map<K, PackageBuild>();
  const byId = new Map<string, PackageBuild>();
  return {
    of: (key) => {
      let build = byKey.get(key);
      if (build === undefined) {
        build = make(key);
        byKey.set(key, build);
        byId.set(buildId(build), build);
      }
      return build;
    },
    builds: () => Object.fromEntries(byId),
    loader: (id) => {
      const build = byId.get(id);
      return build === undefined
        ? Promise.reject(new Error(`The server has no generated build of package '${id}'.`))
        : Promise.resolve(build);
    },
  };
}

/**
 * `build` in the test's own realm as a Worker's host holds it once prepared: its table checked before its module is
 * imported (`loadBuildSource`).
 */
export async function heldBuildOf(
  build: PackageBuild,
  form: BuildForm = "release",
): Promise<HeldBuild> {
  return loadBuildSource(build, form);
}

/** A fresh session of `build` in the test's own realm, as a Worker's host makes one: its first run published. */
export async function generatedSessionOf(
  build: PackageBuild,
  options: FreshRuntimeOptions = {},
): Promise<PlayerRuntimeSession> {
  return createGeneratedPlayerSession((await heldBuildOf(build)).fresh(options));
}

/**
 * A fresh session of `script`'s build in `form`, as `generatedSessionOf` makes one, with the held build that restores
 * its saves.
 */
export async function generatedStart(
  script: string | PlayerProject,
  options: FreshRuntimeOptions = {},
  form: BuildForm = "release",
): Promise<{ readonly held: HeldBuild; readonly session: PlayerRuntimeSession }> {
  const held = await heldBuildOf(generatedBuildOf(script, form), form);
  return { held, session: createGeneratedPlayerSession(held.fresh(options)) };
}

/** `point`, a restore point of a session of `held`, restored as Continue restores a kept session: nothing runs. */
export function restoredFrom(
  held: HeldBuild,
  point: PlayerRuntimeRestorePoint,
): PlayerRuntimeSession {
  return restoreGeneratedPlayerSession(held.restore(point.checkpointJson), point.events);
}

/**
 * A fresh runner of `script`'s release build after its first run, with its held build and that run's events: for a
 * test that gives a session's runner the host's requests itself, also where an adapter call runs on (a settlement
 * stop) or cannot send them (a malformed payload).
 */
export async function generatedRunner(
  script: string | PlayerProject,
  options: FreshRuntimeOptions = {},
) {
  const held = await heldBuildOf(generatedBuildOf(script));
  const runner = held.fresh(options);
  return { held, runner, events: runner.run().events };
}

export function saveOf(runner: GeneratedPlayerRunner): string {
  return runner.exportSave();
}

/**
 * A host's delivery of Debug's value trace: on a traced build, every command `runner` runs from now on that takes a
 * trace records into `trace`.
 */
function traceInto(runner: GeneratedPlayerRunner, trace: RuntimeDebugContext): void {
  const delivery: TraceDelivery = { run: (command) => command(trace) };
  runner.deliverTrace(delivery);
}

/**
 * A fresh session of `script`'s debug build whose commands record into `trace` from Start, as Debug traces one; with
 * its held build. `trace` is a new recorder, as the host gives a Start: one a restore armed would label it a restore.
 */
export async function tracedStart(
  script: string | PlayerProject,
  trace: RuntimeDebugContext,
  options: FreshRuntimeOptions = {},
) {
  const held = await heldBuildOf(generatedBuildOf(script, "debug"), "debug");
  const runner = held.fresh(options);
  traceInto(runner, trace);
  return { held, session: createGeneratedPlayerSession(runner) };
}

/** `point` restored from `held` as Continue restores it while Debug traces: `trace` begins anew, with no history. */
export function tracedRestore(
  held: HeldBuild,
  point: PlayerRuntimeRestorePoint,
  trace: RuntimeDebugContext,
): PlayerRuntimeSession {
  trace.reset("restore");
  const runner = held.restore(point.checkpointJson);
  traceInto(runner, trace);
  return restoreGeneratedPlayerSession(runner, point.events);
}

/**
 * `session` with Debug's value trace turned on now: its commands from the next one on record into `trace`. Only a debug
 * build's session records; a release build's runner takes the delivery and records nothing.
 */
export function tracingFromNow(
  session: PlayerRuntimeSession,
  trace: RuntimeDebugContext,
): PlayerRuntimeSession {
  traceInto(session.engine.runtimeAt(session), trace);
  return session;
}

/**
 * A fresh session of `script`'s debug build whose draws Debug's random `control` decides from its first statement, as a
 * Start with random control makes one; with its held build.
 */
export async function controlledStart(
  script: string | PlayerProject,
  control: RandomControlOptions,
  options: FreshRuntimeOptions = {},
) {
  const held = await heldBuildOf(generatedBuildOf(script, "debug"), "debug");
  const runner = held.fresh(options);
  runner.setRandomControl(control);
  return { held, session: createGeneratedPlayerSession(runner) };
}
