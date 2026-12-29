import {
  loadInstructionPlan,
  isSha256Hex,
  validatedPlanSha256,
  type InstructionPlan,
  type PlanValidationError,
} from "../../src/playback.js";
import { RUNTIME_ABI } from "../../src/session-formats.js";
import type { PlayerScriptDiagnostic } from "../runtime/runtime-adapter.js";
import type { GeneratedRecording } from "../debug/generated-recording.js";
import type { HeldBuild } from "../runtime/generated-runner.js";
import { GeneratedSessionRefused } from "../runtime/generated-session-refused.js";
import type { ScriptIdentity } from "../runtime/script-identity.js";
import { planMetadata, type PlanMetadata } from "./plan-facts.js";
import { absentOr, exactly, isRecord } from "./argument-checks.js";
import { type DeliveryOwner, deliveryOwner, OwnedCell, OwnedMap } from "./delivery.js";
import { type DrawCodeSource, sourceViewOps } from "./ops/source-views.js";
import { historyOps } from "./ops/history.js";
import { inputOps } from "./ops/input.js";
import { mediaOps } from "./ops/media.js";
import { persistenceOps } from "./ops/persistence.js";
import { randomOps } from "./ops/random.js";
import { recordingOps } from "./ops/recording.js";
import { transferOps, type TransferTicket } from "./ops/transfer.js";
import { resourceOps } from "./ops/resources.js";
import { sessionOps } from "./ops/session.js";
import { traceOps } from "./ops/trace.js";
import { statementStepOps } from "./ops/statement-steps.js";
import { ExportObservation } from "./recording/export-observation.js";
import type { BridgeOp, BridgeOps, HostSessions, LoadNotes } from "./worker-host.js";
import { loadWorkerPart } from "./worker-part.js";
import { ArtifactReference } from "./artifact-reference.js";
import { namedRuntimeAbi } from "./build-data.js";
import type { DebugLoadNote } from "./protocol.js";

// These live in their leaves (`plan-facts.ts`, `connection-state.ts`); new imports, especially from `ops/`, take
// them from there, so that no op imports a value from this composition.
export type { PlanMetadata } from "./plan-facts.js";
export { type RandomIntent, type RandomNext, type TracingIntent } from "./connection-state.js";
import { freshRandomState, type RandomState } from "./connection-state.js";
import { ConnectionTrace } from "./trace-ownership.js";

/**
 * What `prepare` gives: a plan the Worker now holds with its build, under a token for this plan instance; a scenario
 * that does not compile, with its diagnostics; a build whose plan is invalid, with the complete diagnostic array; or
 * one whose plan text is no JSON at all; or a build of another engine interface than this runtime's (#6334).
 */
export type PrepareResult =
  | {
      readonly kind: "prepared";
      readonly plan: string;
      readonly diagnostics: readonly PlayerScriptDiagnostic[];
      readonly identity: ScriptIdentity | null;
      readonly metadata: PlanMetadata;
    }
  | {
      readonly kind: "notCompiled";
      readonly diagnostics: readonly PlayerScriptDiagnostic[];
      readonly identity: ScriptIdentity;
    }
  | { readonly kind: "invalid"; readonly errors: readonly PlanValidationError[] }
  | { readonly kind: "unreadable"; readonly message: string }
  | { readonly kind: "incompatible"; readonly message: string };

/**
 * A script to prepare: a development package's generated build, which the host loads itself
 * (`PlayerOpsContext.packageBuild`), never from a message (#2831); or a development scenario, which the host generates
 * from its own copy of the source (`development-scenario-build.ts`).
 */
export type PrepareSource =
  | { readonly kind: "scenario"; readonly name: DevelopmentScenario }
  | {
      readonly kind: "package";
      readonly id: string;
      /** The hash of the plan whose title and files the page loaded, which the build's plan must have (#3155). */
      readonly plan?: string;
      /** The kept identity of the build a hosted frame's parent bound (`keptIdentityOf`), which the build's must be. */
      readonly build?: string;
    };

/**
 * The development preview's scenarios, which `prepare {kind:"scenario"}` builds. The names live here, apart from their
 * sources, so that the argument check reads them without loading the sources, the compiler or the generator.
 */
const DEVELOPMENT_SCENARIOS = ["opening", "camera", "viewfinder", "buttons"] as const;
export type DevelopmentScenario = (typeof DEVELOPMENT_SCENARIOS)[number];

/** Whether `name` names one of the development preview's scenarios. */
export const isDevelopmentScenario = (name: string): name is DevelopmentScenario =>
  DEVELOPMENT_SCENARIOS.some((scenario) => scenario === name);

/**
 * A development package's generated build as its host loads it: its plan text, its generated table as JSON and its
 * module's text (`build-source.ts`), which a session of generated code runs. It carries the whole plan because the
 * Playroom still reads plan facts.
 */
export interface PackageBuild {
  readonly plan: string;
  readonly table: string;
  readonly module: string;
  /** With its debug form, the source debug sidecar made with its plan, which Debug's draw code reads; or none. */
  readonly sidecar?: string;
}

/** Why a package has no debug form (`PlayerOpsContext.packageBuild`'s `"debug"`), in words a person reads. */
export interface DebugFormUnavailable {
  readonly kind: "unavailable";
  readonly reason: string;
}

export type DebugForm =
  | {
      readonly kind: "available";
      readonly build: HeldBuild;
      readonly drawCode: DrawCodeSource | null;
      readonly artifact: ArtifactReference;
    }
  | DebugFormUnavailable;

/**
 * Where a held plan's debug form load stands, as a save's context names it (#3040 design round 10): never loaded, or its
 * load rejected (`empty`, the next ask loads again); loading; or its load gave the form or why there is none.
 */
export type DebugFormCell =
  | { readonly kind: "empty" }
  | { readonly kind: "loading" }
  | DebugFormUnavailable
  | { readonly kind: "available"; readonly artifact: ArtifactReference };

/**
 * The debug form loads the recorded op dispatched last made (`startBridgeHost`'s `loads`), each with its effective
 * outcome for the op that asked: one per ask, its own load or the one in flight it joined. An op not recorded notes
 * none, so that a host that records nothing holds no form.
 */
class DebugLoads implements LoadNotes {
  #notes: (DebugForm | { readonly rejected: unknown })[] = [];
  #recording = false;

  /** An ask settled with `form`, or rejected with its error. */
  noted(form: DebugForm | { readonly rejected: unknown }): void {
    if (this.#recording) this.#notes.push(form);
  }

  /** How many asks of the recorded op settled: the index of the ask settling next. */
  get pending(): number {
    return this.#notes.length;
  }

  dispatched(recorded: boolean): void {
    this.#recording = recorded;
    if (this.#notes.length > 0) this.#notes = [];
  }

  take(): readonly DebugLoadNote[] {
    const notes = this.#notes;
    this.#notes = [];
    return notes.map((form): DebugLoadNote => {
      if ("rejected" in form) {
        const { rejected } = form;
        return rejected instanceof Error
          ? { kind: "rejected", class: String(rejected.name), message: String(rejected.message) }
          : { kind: "rejected", class: "Error", message: String(rejected) };
      }
      if (form.kind === "unavailable") return { kind: "unavailable", reason: form.reason };
      return { kind: "available", reference: form.artifact.digest, sidecar: form.artifact.sidecar };
    });
  }
}

/**
 * What `prepare`'s check admits: a package's id, with the hash of its plan and a bound build's identity or none, or a
 * development scenario's name.
 */
interface PrepareArguments {
  readonly source: PrepareSource;
}

function isPrepareArguments(args: unknown): args is PrepareArguments {
  if (!isRecord(args) || !exactly(args, ["source"]) || !isRecord(args.source)) return false;
  const source = args.source;
  if (source.kind === "package")
    return (
      exactly(source, ["kind", "id"], ["plan", "build"]) &&
      typeof source.id === "string" &&
      absentOr(source, "plan", isSha256Hex) &&
      absentOr(source, "build", (build) => typeof build === "string")
    );
  return (
    source.kind === "scenario" &&
    exactly(source, ["kind", "name"]) &&
    DEVELOPMENT_SCENARIOS.some((name) => name === source.name)
  );
}

/** A plan the connection holds under a token, and the generated build that runs it. */
export interface HeldPlan {
  readonly plan: InstructionPlan;
  readonly build: HeldBuild;
  /** The package whose build it is, which its debug form is loaded for; `null` for a development scenario's. */
  readonly packageId: string | null;
  /** The load that gave its build, as Debug's recording names it; `null` for a build held without one. */
  readonly artifact: ArtifactReference | null;
  /**
   * Its debug form, loaded the first time it is asked for, then kept with the plan: `current` its load, `loaded` the
   * build once that load gave one, and `drawCode` the source debug sidecar served with it, for Debug's draw code;
   * `cell` where its load stands.
   */
  readonly debugForm: {
    current: Promise<DebugForm> | null;
    loaded: HeldBuild | null;
    drawCode: DrawCodeSource | null;
    cell: DebugFormCell;
  };
}

/** What the Playroom's ops share on one connection: its plans under their tokens, and what each op keeps of them. */
export interface PlayerOpsContext {
  /**
   * The connection's deliveries (`delivery.ts`): its host runs every op in one, and every allocation of these registries
   * registers its undo with the open one first. Its host must be started with it (`startBridgeHost`).
   */
  readonly delivery: DeliveryOwner;
  /**
   * Loads the generated build of the development package `id` for `prepare`: in a browser, from the development server's
   * endpoint for that package on the page's own origin (`engine-host.ts`), so that only the development address plays
   * generated code; in a test, what the test gave its host. A host given none loads none. With `"debug"`, its debug
   * form (#3027), or why it has none.
   */
  readonly packageBuild: (
    id: string,
    form?: "debug",
  ) => Promise<PackageBuild | DebugFormUnavailable>;
  readonly plans: OwnedMap<string, HeldPlan>;
  /**
   * Keeps `plan`, the build that runs it, the package it is of (`null` for none) and the load that gave the build
   * under a new token, which it returns, owned by the open delivery.
   */
  hold(
    plan: InstructionPlan,
    build: HeldBuild,
    packageId: string | null,
    artifact: ArtifactReference | null,
  ): string;
  /** The debug form loads its ops made, which its host's replies carry for Debug's recording. */
  readonly loads: DebugLoads;
  /**
   * Under Debug's replay, the steps the next `stepCatchUp` takes and where it returns, from its recorded receipt (#3040
   * comment 72080); `null` otherwise, when a step goes on for its time budget.
   */
  catchUpQuota: {
    readonly steps: number;
    readonly boundary: "yield" | "terminal" | "throw";
  } | null;
  /** The sessions read for an import, by ticket, until released (`ops/transfer.ts`). */
  readonly transfers: OwnedMap<string, TransferTicket>;
  /** Counts the tickets this connection gave out. */
  transferCount: number;
  /** The connection's runs and stops, with each run's incident (`recording/export-observation.ts`). */
  readonly exportObservation: ExportObservation;
  /** Debug's random control on this connection (`alignRandom`); every session its owner holds runs with it. */
  readonly random: RandomState;
  /** Debug's value trace on this connection and the held session it records (`trace-ownership.ts`). */
  readonly trace: ConnectionTrace;
  /**
   * The recording the connection reads (#3040): the one the last Start or `beginRecording` began, following its held
   * session; a Start whose first command threw keeps its attempt's, once its own error reply crossed. A delivery that
   * fails to post leaves none.
   */
  readonly recorded: OwnedCell<RecordedSelection>;
  /** The recordings captured under tickets, until released (`ops/recording.ts`). */
  readonly recordings: OwnedMap<string, GeneratedRecording>;
}

/** The recording the connection reads, and what it belongs to. */
export interface RecordedSelection {
  readonly planToken: string;
  /** The held session it follows; `null` for a Start whose first command threw, which made none. */
  readonly session: object | null;
  recording(): GeneratedRecording | null;
}

export function playerOpsContext(
  options: {
    /** Where `prepare` loads a development package's generated build (`PlayerOpsContext.packageBuild`); none by default. */
    readonly packageBuild?: PlayerOpsContext["packageBuild"];
    /** The connection's random state, fresh by default; Debug's replay installs a save's (`installedRandom`). */
    readonly random?: RandomState;
  } = {},
): PlayerOpsContext {
  const delivery = deliveryOwner();
  const plans = new OwnedMap<string, HeldPlan>(delivery);
  let nextPlan = 1;
  return {
    delivery,
    packageBuild:
      options.packageBuild ??
      (() =>
        Promise.reject(
          new GeneratedSessionRefused("This engine host loads no generated build of a package."),
        )),
    plans,
    hold: (plan, build, packageId, artifact) => {
      const token = `p${nextPlan++}`;
      plans.set(
        token,
        Object.freeze({
          plan,
          build,
          packageId,
          artifact,
          debugForm: {
            current: null,
            loaded: null,
            drawCode: null,
            cell: { kind: "empty" } satisfies DebugFormCell,
          },
        }),
      );
      return token;
    },
    loads: new DebugLoads(),
    catchUpQuota: null,
    transfers: new OwnedMap(delivery),
    transferCount: 0,
    exportObservation: new ExportObservation(),
    random: options.random ?? freshRandomState(),
    trace: new ConnectionTrace(delivery),
    recorded: new OwnedCell(delivery),
    recordings: new OwnedMap(delivery),
  };
}

/**
 * The Playroom's ops. The plans live here, under their tokens; nothing returns one. A development scenario is compiled
 * in the Worker: the compiler loads only then, so a Worker that loads package builds never loads it. The ops are grouped
 * in modules under `ops/`.
 */
export function playerBridgeOps(context: PlayerOpsContext = playerOpsContext()) {
  const { plans, hold } = context;
  const prepared = (
    plan: InstructionPlan,
    build: HeldBuild,
    packageId: string | null,
    artifact: ArtifactReference,
  ): PrepareResult => ({
    kind: "prepared",
    plan: hold(plan, build, packageId, artifact),
    diagnostics: [],
    identity: null,
    metadata: planMetadata(plan),
  });
  /**
   * The result of package `id`'s generated build, which the host loads itself (`packageBuild`): its plan loaded, its
   * table checked, then its module imported, before the plan is held.
   */
  const loadPackage = async (
    id: string,
    expected: string | undefined,
    bound: string | undefined,
  ): Promise<PrepareResult> => {
    const source = await context.packageBuild(id);
    if (!("plan" in source)) throw new Error(source.reason);
    const loaded = loadInstructionPlan(source.plan);
    if (loaded.kind === "invalid") return { kind: "invalid", errors: loaded.validation.errors };
    if (loaded.kind !== "valid") return { kind: "unreadable", message: loaded.message };
    // A build of another plan than the page's (its files changed since, or a bundle written for others) would play
    // other files than the page shows.
    if (expected !== undefined && validatedPlanSha256(loaded.plan) !== expected)
      throw new Error(
        `The server's generated build of package '${id}' is of other files than this page loaded.`,
      );
    // A build of another engine interface, as an older release's after a Playroom update (#6334), is refused for good:
    // its page may open another release instead.
    const abi = namedRuntimeAbi(source.table);
    if (abi !== null && abi !== RUNTIME_ABI)
      return {
        kind: "incompatible",
        message: `The generated table needs engine interface ${abi}; this runtime has ${RUNTIME_ABI}.`,
      };
    const { loadBuildSource } = await loadWorkerPart(
      "build-source",
      () => import("./build-source.js"),
      "loadBuildSource",
    );
    const build = await loadBuildSource(loaded.plan, source.table, source.module);
    // A hosted frame plays the build its parent bound, its generator and engine interface too, or opens no Tease: the
    // parent refuses every keep of another.
    if (bound !== undefined && build.identity !== bound)
      throw new Error(
        `The server's generated build of package '${id}' is not the one the parent page bound.`,
      );
    const artifact = new ArtifactReference(
      { kind: "package", id },
      "release",
      source.plan,
      source.table,
      source.module,
      null,
    );
    return prepared(loaded.plan, build, id, artifact);
  };
  /**
   * The result of the development scenario `name`: its source compiled, its module generated and loaded through the
   * build load (`development-scenario-build.ts`, which only this loads), then the plan held with its build. A
   * generator refusal rejects.
   */
  const loadScenario = async (name: DevelopmentScenario): Promise<PrepareResult> => {
    const { developmentScenarioBuild } = await loadWorkerPart(
      "development-scenario-build",
      () => import("./development-scenario-build.js"),
      "developmentScenarioBuild",
    );
    const built = await developmentScenarioBuild(name);
    if (built.kind === "notCompiled") return built;
    return prepared(built.plan, built.build, null, built.artifact);
  };
  return withEveryAdmittedOp({
    prepare: {
      session: "none",
      checkArguments: isPrepareArguments,
      run: (args) => {
        const { source } = args;
        if (source.kind === "package")
          return loadPackage(source.id, source.plan, source.build).then((result) => ({ result }));
        return loadScenario(source.name).then((result) => ({ result }));
      },
    } satisfies BridgeOp<PrepareArguments, PrepareResult, "none">,
    // What the Playroom reads of a plan the host holds, by its token, as `prepare` gave it; `null` for a token it does not
    // hold. For sessions that reach the Playroom in any way: started, continued, restored or transferred.
    planMetadata: {
      session: "none",
      checkArguments: (args): args is { readonly plan: string } =>
        isRecord(args) && exactly(args, ["plan"]) && typeof args.plan === "string",
      run: (args) => {
        const held = plans.get(args.plan);
        return { result: held === undefined ? null : planMetadata(held.plan) };
      },
    } satisfies BridgeOp<{ readonly plan: string }, PlanMetadata | null, "none">,
    // Lets go of what the connection holds (`releaseConnection`); the connection stays open for more work.
    teardown: {
      session: "none",
      checkArguments: (args): args is null => args === null,
      run: (_args, sessions) => {
        releaseConnection(context, sessions);
        return { result: null };
      },
    } satisfies BridgeOp<null, null, "none">,
    ...sessionOps(context),
    ...sourceViewOps(context),
    ...inputOps(),
    ...mediaOps(context),
    ...resourceOps(context),
    ...persistenceOps(context),
    ...transferOps(context),
    ...recordingOps(context),
    ...historyOps(),
    ...traceOps(context),
    ...randomOps(context),
    ...statementStepOps(context),
  } satisfies BridgeOps);
}

/**
 * The ops a session of generated code admits. Every other op refuses each request by name (`refusedOp`) before any
 * effect.
 */
export const ADMITTED_FOR_GENERATED: ReadonlySet<string> = new Set([
  "prepare",
  "planMetadata",
  "teardown",
  "start",
  "continue",
  "viewCalls",
  "beginRecording",
  "observeTime",
  "observeInput",
  "stepTime",
  "skipPacing",
  "submitComposer",
  "selectChoice",
  "activateButton",
  "closePopup",
  "closeExport",
  "importText",
  "cancelImport",
  "draftImport",
  "stepFormField",
  "draftForm",
  "dismissFormField",
  "clearFormField",
  "submitForm",
  "cancelForm",
  "answerImage",
  "skipImage",
  "answerCapture",
  "answerFileStore",
  "answerLock",
  "completeStorageWrite",
  "applyStorageEdit",
  "reportMediaLoad",
  "pressPermanentButton",
  "beginCatchUp",
  "stepCatchUp",
  "adoptCatchUp",
  "dropCatchUp",
  "drawCode",
  "codeLines",
  "sourceLine",
  "planText",
  "captureKeep",
  "captureCheckpoint",
  "restoreKept",
  "readTransfer",
  "reviewTransfer",
  "transferCommit",
  "releaseTransfer",
  "retireRun",
  "commitIncident",
  "readRecording",
  "captureRecording",
  "releaseRecording",
  "debugView",
  "setDebugMode",
  "debugTracing",
  "restartTrace",
  "loadDebugForm",
  "debugStep",
  "debugStepToEvent",
  "debugRun",
  "randomControl",
  "adoptRandom",
  "releaseRandom",
  "resolveDraw",
  "randomTried",
]);

/** `ops`, once each name of `ADMITTED_FOR_GENERATED` is one of them. */
function withEveryAdmittedOp<O extends BridgeOps>(ops: O): O {
  for (const name of ADMITTED_FOR_GENERATED)
    if (ops[name] === undefined)
      throw new Error(`No op '${name}' to admit for a session of generated code.`);
  return ops;
}

/**
 * Lets go of the connection's sessions and of everything held for its plans: the plans and the sessions read for an
 * import.
 * This is no reset of the whole context. The `teardown` op runs it on a connection
 * that stays open; `closeConnection` runs it as the connection ends.
 */
function releaseConnection(context: PlayerOpsContext, sessions: HostSessions): void {
  context.plans.clear();
  context.transfers.clear();
  context.recorded.clear();
  context.recordings.clear();
  sessions.clear();
}

/**
 * Ends the connection for good, as its transport ends: its deliveries are closed first, so work still running can
 * allocate nothing more, then what it holds is let go of (`releaseConnection`). Called directly by the backend whose
 * host outlives its client, never through that client. It never throws: an undo that fails is reported by the owner
 * (`delivery.ts`), and the release runs in any case.
 */
export function closeConnection(context: PlayerOpsContext, sessions: HostSessions): void {
  context.delivery.close();
  releaseConnection(context, sessions);
}
