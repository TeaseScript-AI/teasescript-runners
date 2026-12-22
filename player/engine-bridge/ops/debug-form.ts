import { loadInstructionPlan, validatedPlanSha256 } from "../../../src/playback.js";
import { RUNTIME_ABI } from "../../../src/session-formats.js";
import type { HeldBuild } from "../../runtime/generated-runner.js";
import { namedRuntimeAbi } from "../build-data.js";
import { loadWorkerPart } from "../worker-part.js";
import { ArtifactReference } from "../artifact-reference.js";
import type { DebugForm, DebugFormUnavailable, PlayerOpsContext } from "../player-ops.js";
import { DrawCodeSource } from "./source-views.js";

/**
 * The debug form of the plan held under `token`, loaded the first time it is asked for: the server's debug bundle of
 * the plan's own package, its plan the held one and its build of the held build's code (generator and engine
 * interface), else unavailable with why. A load that rejects is not kept: the next ask loads again.
 * Each ask's outcome goes to the connection's load notes (`DebugLoads`), and the form's cell follows its load.
 */
export function debugFormOf(context: PlayerOpsContext, token: string): Promise<DebugForm> {
  const held = context.plans.get(token);
  if (held === undefined) return Promise.reject(new Error(`No plan '${token}' is held.`));
  const cell = held.debugForm;
  if (cell.current === null) cell.cell = { kind: "loading" };
  const loading = (cell.current ??= (async (): Promise<DebugForm> => {
    if (held.packageId === null)
      return { kind: "unavailable", reason: "A development scenario has no debug form." };
    const packageId = held.packageId;
    const source = await context.packageBuild(packageId, "debug");
    if (!("plan" in source)) return { kind: "unavailable", reason: source.reason };
    const loaded = loadInstructionPlan(source.plan);
    if (
      loaded.kind !== "valid" ||
      validatedPlanSha256(loaded.plan) !== validatedPlanSha256(held.plan)
    )
      return { kind: "unavailable", reason: "The package changed since this page loaded it." };
    const other = {
      kind: "unavailable",
      reason: "The server's debug form is of other code.",
    } as const;
    // The build load refuses a table of another engine interface; the held build's is this runtime's. A malformed one
    // is left to the load, whose rejection is not kept.
    const abi = namedRuntimeAbi(source.table);
    if (abi !== null && abi !== RUNTIME_ABI) return other;
    // As `prepare` does: the Worker imports the build loader only when it loads a build.
    const { loadBuildSource } = await loadWorkerPart(
      "build-source",
      () => import("../build-source.js"),
      "loadBuildSource",
    );
    const build = await loadBuildSource(held.plan, source.table, source.module, "debug");
    if (build.identity !== held.build.identity) return other;
    const drawCode =
      source.sidecar === undefined ? null : new DrawCodeSource(source.sidecar, held.plan);
    const artifact = new ArtifactReference(
      { kind: "package", id: packageId },
      "debug",
      source.plan,
      source.table,
      source.module,
      source.sidecar ?? null,
    );
    return { kind: "available", build, drawCode, artifact };
  })());
  loading.then(
    (form) => {
      context.loads.noted(form);
      if (cell.current !== loading) return;
      if (form.kind !== "available") {
        cell.cell = form;
        return;
      }
      cell.cell = { kind: "available", artifact: form.artifact };
      cell.loaded = form.build;
      cell.drawCode = form.drawCode;
    },
    (rejected: unknown) => {
      context.loads.noted({ rejected });
      if (cell.current !== loading) return;
      cell.current = null;
      cell.cell = { kind: "empty" };
    },
  );
  return loading;
}

/**
 * The build that reads a save `text` of the plan held under `token`: its debug form for a save only that form reads
 * (`readSave`), else the held build, whose `restore` of `text` reads on from that read. Envelope, identity and checksum
 * are checked first. Where the plan has no debug form that gives its unavailability, and where its load rejects,
 * unavailable with the rejection's message as why (#4669).
 */
export async function restoringBuild(
  context: PlayerOpsContext,
  token: string,
  text: string,
): Promise<HeldBuild | DebugFormUnavailable> {
  const held = context.plans.get(token);
  if (held === undefined) throw new Error(`No plan '${token}' is held.`);
  const read = held.build.readSave(text);
  // Both forms share the code `read` was checked against; only a restore of `text` itself reads on from it.
  const reading = (build: HeldBuild): HeldBuild => ({
    ...build,
    restore: (save, options) => build.restore(save === text ? read : save, options),
  });
  if (!read.atDebugStop) return reading(held.build);
  const form = await debugFormOf(context, token).catch((error: unknown): DebugFormUnavailable => ({
    kind: "unavailable",
    reason: error instanceof Error ? error.message : String(error),
  }));
  return form.kind === "available" ? reading(form.build) : form;
}
