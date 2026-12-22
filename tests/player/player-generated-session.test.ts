import assert from "node:assert/strict";
import test, { before, type TestContext } from "node:test";
import { effectScope, type Ref } from "vue";

import {
  keepsImports,
  keptSession,
  memoryKeptSessionStore,
  sessionImports,
  type KeptSessionStore,
  type SessionImports,
} from "../../player/persistence/kept-sessions.js";
import { INSTRUCTION_PLAN_FORMAT, INSTRUCTION_PLAN_VERSION } from "../../src/plan/model.js";
import { GENERATOR_VERSION } from "../../src/compiler/javascript/model.js";
import { RUNTIME_ABI } from "../../src/runtime/entries/abi.js";
import {
  RUNTIME_SNAPSHOT_FORMAT,
  RUNTIME_SNAPSHOT_VERSION,
  textSha256,
} from "../../src/playback.js";
import { SAVE_FORMAT, SAVE_VERSION } from "../../src/runtime/snapshot/snapshot-format.js";
import {
  ADMITTED_FOR_GENERATED,
  type DebugFormUnavailable,
  type PackageBuild,
} from "../../player/engine-bridge/player-ops.js";
import type { ScriptStorageProvider } from "../../player/persistence/script-storage.js";
import type { SessionTransfer } from "../../player/persistence/session-transfer.js";
import type * as ClientModule from "../../player/engine-bridge/client.js";
import type { PlayerBridge } from "../../player/runtime/player-bridge.js";
import type { PlayerRuntimeSessionOptions } from "../../player/runtime/runtime-adapter.js";
import type { PlayerSession } from "../../player/runtime/runtime-view.js";
import { generateJavaScript } from "../../src/compiler/javascript/generate.js";
import {
  PUBLISHED_SCRIPT_FORMAT,
  PUBLISHED_SCRIPT_VERSION,
} from "../../playground/package-catalog.js";
import {
  serializeValidatedRuntimeJson,
  stateTooLarge,
} from "../../src/runtime/snapshot/checkpoint-json.js";
import { validatedPlanSha256 } from "../../src/runtime/debug/source-sidecar.js";
import { loadPlayerModule } from "../helpers/player-modules.js";
import type { PlanStart } from "../helpers/prepared-plan.js";
import { readForImport, type SessionRead } from "../helpers/player/transfer-read.js";
import { headGenerations } from "../helpers/player/import-storage.js";
import { waitingPlan } from "../helpers/generated-waiting/waiting-side.js";
import { fixedStartSeeds } from "../helpers/player/start-seed.js";
import { rewrittenSave } from "../helpers/runtime/rewritten-save.js";
import {
  inProcessBackend,
  inProcessLoss,
  loadTopology,
  topologyConnections,
  TOPOLOGIES,
  until,
  withinHostTime,
} from "../helpers/player/worker-topology.js";

/*
 * A session of generated code played by the real composable (#2831): kept at the hidden page while it waits, continued
 * by the start page's Continue after a reload through the real activation (`continueRestored`: the run's binding,
 * the click's capture, `continue`), and after a lost connection on a fresh one that prepares the same build again.
 */

interface GeneratedHost {
  readonly session: Readonly<Ref<PlayerSession | null>>;
  readonly stopped: Readonly<Ref<boolean>>;
  readonly hostError: Readonly<Ref<string | null>>;
  readonly activation: Readonly<Ref<"start" | "continue" | null>>;
  readonly outdatedSession: Readonly<
    Ref<{ readonly message: string; readonly summary?: string } | null>
  >;
  readonly debugOffered: boolean;
  readonly rooms: {
    readonly current: Readonly<Ref<"normal" | "debug">>;
    reloadDebug(): Promise<void>;
    resetDebug(): Promise<void>;
  };
  readonly recovery: Readonly<
    Ref<{ readonly offer: "start" | "continue"; readonly where: "session" | "page" } | null>
  >;
  readonly bridge: Promise<PlayerBridge>;
  loadScriptStorage(): Promise<void>;
  prepareGeneratedPackage(
    id: string,
    plan: string,
    build?: string,
  ): Promise<{ readonly result: { readonly kind: string; readonly plan?: string } }>;
  prepareScript(plan: string, create: PlanStart): Promise<void>;
  activate(): Promise<void>;
  scriptStorageOptions(): PlayerRuntimeSessionOptions;
  exportSession(): Promise<{ readonly transfer: SessionTransfer; readonly missing: number }>;
  readTransfer(input: {
    readonly bytes: Uint8Array<ArrayBuffer>;
  }): Promise<{ readonly kind: string }>;
  reviewSessionImport(transfer: SessionRead): Promise<SessionImportReview>;
  importSession(review: SessionImportReview): Promise<void>;
}
/** A checked session import, as the composable gives it to `importSession`. */
interface SessionImportReview {
  readonly currentValues: number;
}
/** A kept save's parsed JSON, which a row edits: its envelope's fields and its `code`'s. */
interface SaveData {
  [field: string]: unknown;
  code: Record<string, unknown>;
}
let usePlayerSession: (options: {
  readonly bridge: Promise<PlayerBridge>;
  readonly nextConnection?: () => Promise<PlayerBridge>;
  readonly scriptStorage?: ScriptStorageProvider;
  readonly keptSessions?: KeptSessionStore;
  readonly sessionImports?: SessionImports;
  readonly room?: "normal" | "debug";
  readonly debug?: boolean;
}) => GeneratedHost;
/** The Playroom's Debug feature over a session host (`usePlayerDebug`), as far as these tests read and write it. */
let usePlayerDebug: (
  player: GeneratedHost,
  initial: { readonly menu: boolean; readonly autoSkip: boolean },
) => { readonly menu: Ref<boolean>; explain(entryId: string): boolean };
/** A hosted script's host, as `prepareHostedScript` takes it and a package address's host is one. */
interface ScriptHost {
  readonly storageScope: string;
  resolveAsset(path: string): string | null;
  load(): Promise<{
    readonly generated?: {
      readonly identity: { readonly title: null; readonly author: null };
      readonly files: readonly [];
      readonly packageId: string;
      readonly plan: string;
    };
  }>;
}
let prepareHostedScript: (
  player: GeneratedHost,
  host: ScriptHost,
) => {
  readonly failure: Readonly<
    Ref<{
      readonly title: string;
      readonly summary: string;
      readonly problems: readonly { readonly message: string }[];
    } | null>
  >;
};
let developmentPackageHost: (id: string) => ScriptHost;
let BridgeLostError: typeof ClientModule.BridgeLostError;

before(async () => {
  const module = await loadPlayerModule("player/vue/src/session/usePlayerSession.ts");
  assert.equal(typeof module.usePlayerSession, "function");
  // EVIDENCE: validation: Vite loaded the real source module and the export is callable; this is its host API.
  usePlayerSession = module.usePlayerSession as typeof usePlayerSession;
  const debug = await loadPlayerModule("player/vue/src/debug/usePlayerDebug.ts");
  assert.equal(typeof debug.usePlayerDebug, "function");
  // EVIDENCE: validation: as above; the Playroom's Debug feature, whose menu the tests turn on.
  usePlayerDebug = debug.usePlayerDebug as typeof usePlayerDebug;
  const hosts = await loadPlayerModule("player/vue/src/packageHost.ts");
  assert.equal(typeof hosts.developmentPackageHost, "function");
  // EVIDENCE: validation: as above; a package address's host, whose scope the tests read.
  developmentPackageHost = hosts.developmentPackageHost as typeof developmentPackageHost;
  const hosted = await loadPlayerModule("player/vue/src/hostedScript.ts");
  assert.equal(typeof hosted.prepareHostedScript, "function");
  // EVIDENCE: validation: as above; the route's preparation of a hosted script, as the page runs it.
  prepareHostedScript = hosted.prepareHostedScript as typeof prepareHostedScript;
  const client = await loadPlayerModule("player/engine-bridge/client.ts");
  // EVIDENCE: validation: the bundle's client module, whose loss class the composable's bridge reports.
  BridgeLostError = client.BridgeLostError as typeof BridgeLostError;
  await loadTopology();
});

/** The package address's scope of `wait-say`, played by generated code, as its package host gives it. */
const generatedScope = () => developmentPackageHost("wait-say").storageScope;

/**
 * The fixture's generated build by its package's id, as the development server serves it to the engine's host; its
 * table naming `generator` when given, as a package regenerated by another generator.
 */
declare global {
  /** How many sessions the fixture's module made its code for (its `program` called), as `packageBuilds` counts. */
  var waitSayPrograms: number | undefined;
}

/** The fixture's generated `module`, counting each call of its program in `waitSayPrograms`. */
function countedModuleText(module: string): string {
  const head = "export default function program(rt) {";
  assert.equal(module.split(head).length, 2, "the fixture's module has one program");
  return module.replace(
    head,
    `${head}\n  globalThis.waitSayPrograms = (globalThis.waitSayPrograms ?? 0) + 1;`,
  );
}

/** The fixture's build from one generator run, its module counted; with `generator`, its table names that version. */
function packageBuilds(generator?: number): Readonly<Record<string, PackageBuild>> {
  const plan = waitingPlan("wait-say");
  const { table, module } = generateJavaScript(plan);
  return {
    "wait-say": {
      plan: serializeValidatedRuntimeJson(plan),
      table: JSON.stringify(generator === undefined ? table : { ...table, generator }),
      module: countedModuleText(module),
    },
  };
}

/**
 * An in-process engine host that loads the fixture's generated build, as a browser's loads it from its server; with
 * `wrapPort`, the in-process backend's option of that name.
 */
async function generatedBackend(
  wrapPort?: NonNullable<Parameters<typeof inProcessBackend>[0]>["wrapPort"],
  generator?: number,
): Promise<PlayerBridge> {
  const builds = packageBuilds(generator);
  return inProcessBackend({
    ...(wrapPort === undefined ? {} : { wrapPort }),
    packageBuild: async (id) => {
      const build = builds[id];
      if (build === undefined)
        throw new Error(`The server has no generated build of package '${id}'.`);
      return build;
    },
  });
}

/** The browser surface the composable uses: a page that can be hidden, and audio elements that never load. */
function browser(context: TestContext) {
  const document = Object.assign(new EventTarget(), { visibilityState: "visible" });
  const surface = {
    document,
    window: new EventTarget(),
    Audio: class extends EventTarget {
      src = "";
      play = async () => {};
      pause() {}
      load() {}
      removeAttribute() {}
    },
  };
  for (const [name, value] of Object.entries(surface)) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { configurable: true, value });
    context.after(() => {
      if (previous) Object.defineProperty(globalThis, name, previous);
      else Reflect.deleteProperty(globalThis, name);
    });
  }
  return {
    /** Hides the page, as the browser reports it: the keep at the hidden page follows. */
    hide() {
      document.visibilityState = "hidden";
      document.dispatchEvent(new Event("visibilitychange"));
    },
    /** Shows the page again, as a reloaded one is. */
    show() {
      document.visibilityState = "visible";
    },
  };
}

/**
 * A page of the composable on `bridge`, with the build prepared and its Start or Continue on the start page, in scope
 * `place.scope` (the generated route's by default). `place.room` and `place.debug` are the host's options of those names.
 */
async function page(
  context: TestContext,
  kept: KeptSessionStore,
  bridge: Promise<PlayerBridge>,
  nextConnection?: () => Promise<PlayerBridge>,
  place: { readonly scope?: string; readonly room?: "debug"; readonly debug?: boolean } = {},
) {
  const scope = effectScope();
  const player = scope.run(() =>
    usePlayerSession({
      bridge,
      ...(nextConnection === undefined ? {} : { nextConnection }),
      ...(place.room === undefined ? {} : { room: place.room }),
      ...(place.debug === undefined ? {} : { debug: place.debug }),
      scriptStorage: {
        scope: place.scope ?? generatedScope(),
        load: async () => [],
        write: async () => {},
        replace: async () => {},
        clear: async () => {},
      },
      keptSessions: kept,
      // Session imports over the kept sessions, whose values' head is kept in memory.
      ...(keepsImports(kept) ? { sessionImports: sessionImports(kept, headGenerations()) } : {}),
    }),
  )!;
  context.after(() => scope.stop());
  await player.loadScriptStorage();
  const prepared = await player.prepareGeneratedPackage(
    "wait-say",
    validatedPlanSha256(waitingPlan("wait-say")),
  );
  const plan = prepared.result.plan;
  assert.ok(plan !== undefined, "the script was prepared");
  const start: PlanStart = {
    plan,
    issuer: await player.bridge,
    options: () => ({ ...player.scriptStorageOptions(), wallClockMs: 0 }),
  };
  await player.prepareScript(plan, start);
  return { player, scope };
}

/** The kind of source a `prepare` request's arguments name. */
function sourceKind(args: unknown): string | null {
  return typeof args === "object" &&
    args !== null &&
    "source" in args &&
    typeof args.source === "object" &&
    args.source !== null &&
    "kind" in args.source &&
    typeof args.source.kind === "string"
    ? args.source.kind
    : null;
}

/** Waits until the session waits for its `wait` with "before" shown. */
async function waitsAfterBefore(player: GeneratedHost) {
  await until(
    () => player.session.value?.state.foregroundAction?.kind === "delay",
    "the wait",
    "step",
  );
  assert.deepEqual(
    player.session.value!.transcriptEntries.map((entry) => entry.text),
    ["before"],
  );
}

/** Waits until the store keeps the waiting session of the generated route's scope, with the hidden page's keep. */
async function keptWaiting(kept: KeptSessionStore) {
  for (const within = withinHostTime(); ;) {
    const stored = await kept.session(generatedScope());
    if (stored !== null && stored.events.length > 0) return stored;
    assert.ok(within(), "the session was not kept");
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

test("a waiting session of generated code kept at the hidden page offers Continue after a reload and reaches the wait when activated; Start says why it cannot only for its plan's, save's, generator's or engine interface's other revision, or for a keep of the removed interpreter", async (context) => {
  const surface = browser(context);
  const kept = memoryKeptSessionStore();
  const first = await page(context, kept, generatedBackend());
  await first.player.activate();
  await waitsAfterBefore(first.player);
  surface.hide();
  const stored = keptSession(await keptWaiting(kept))!;
  first.scope.stop();
  surface.show();
  // The reload: a fresh page and connection over the same store offers Continue, which continues the kept session.
  const second = await page(context, kept, generatedBackend());
  assert.equal(second.player.activation.value, "continue");
  await second.player.activate();
  await waitsAfterBefore(second.player);
  const shown = second.player.session.value!;
  assert.equal(shown.state.status, "waiting");
  assert.equal(second.player.hostError.value, null);
  second.scope.stop();

  /** Stores the kept session with its build identity and save changed as `change` does, its identity's JSON as `written`. */
  const store = async (
    change: (identity: Record<string, unknown>, save: SaveData) => void,
    written = (json: string) => json,
  ) => {
    const [identity, save] = [JSON.parse(stored.planJson), JSON.parse(stored.snapshotJson)];
    change(identity, save);
    await kept.discard(generatedScope());
    await kept.publish(generatedScope(), {
      ...stored,
      planJson: written(JSON.stringify(identity)),
      snapshotJson: JSON.stringify(save),
      eventsFrom: 0,
      eventsJson: stored.events.map((event) => JSON.stringify(event)),
    });
  };
  /** What a reload offers, and why Start shows, once `change` changed the kept session, by the build `bridge` loads. */
  const reload = async (
    change: (identity: Record<string, unknown>, save: SaveData) => void,
    bridge = generatedBackend,
    written?: (json: string) => string,
  ) => {
    await store(change, written);
    const { player, scope } = await page(context, kept, bridge());
    const offered = [player.activation.value, player.outdatedSession.value] as const;
    scope.stop();
    return offered;
  };
  const revisions = (saved: number, supported: number) =>
    new RegExp(`\\. Saved revision: ${saved}\\. Supported revision: ${supported}\\.$`);

  // A keep written before its identity named its plan's revision, of the same build, continues to its wait; its next
  // save writes the identity as the host writes it now.
  await store((identity) => delete identity["planVersion"]);
  globalThis.waitSayPrograms = 0;
  const third = await page(context, kept, generatedBackend());
  assert.equal(third.player.activation.value, "continue");
  // The restore made the session's code once.
  assert.equal(globalThis.waitSayPrograms, 1);
  await third.player.activate();
  await waitsAfterBefore(third.player);
  assert.equal(third.player.session.value!.state.status, "waiting");
  surface.hide();
  for (
    const within = withinHostTime();
    (await kept.session(generatedScope()))?.planJson !== stored.planJson;
  ) {
    assert.ok(within(), "the identity was not written again");
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  third.scope.stop();
  surface.show();
  const [newer, newerProblem] = await reload((_, save) => (save["version"] = SAVE_VERSION + 1));
  assert.equal(newer, "start");
  assert.match(String(newerProblem?.message), revisions(SAVE_VERSION + 1, SAVE_VERSION));
  // A keep of the removed interpreter, an instruction plan and a snapshot (ADR 0027 decision 5): the notice without
  // Technical details.
  const interpreterKeep = (identity: Record<string, unknown>, save: SaveData) => {
    for (const key of Object.keys(identity)) delete identity[key];
    for (const key of Object.keys(save)) delete save[key];
    Object.assign(identity, {
      format: INSTRUCTION_PLAN_FORMAT,
      version: INSTRUCTION_PLAN_VERSION - 1,
    });
    Object.assign(save, { format: RUNTIME_SNAPSHOT_FORMAT, version: RUNTIME_SNAPSHOT_VERSION - 1 });
  };
  assert.deepEqual(await reload(interpreterKeep), ["start", { message: "" }]);
  // A Playroom update: another plan revision (so another plan) or engine interface, as the kept identity and its save
  // both name them, or the package's build regenerated by another generator.
  const otherPlan = `sha256:${"0".repeat(64)}`;
  assert.deepEqual(
    await reload((identity, save) => {
      Object.assign(identity, { plan: otherPlan, planVersion: INSTRUCTION_PLAN_VERSION - 1 });
      save.code["plan"] = otherPlan;
    }),
    [
      "start",
      {
        message: `Unsupported instruction-plan revision. Saved revision: ${INSTRUCTION_PLAN_VERSION - 1}. Supported revision: ${INSTRUCTION_PLAN_VERSION}.`,
      },
    ],
  );
  assert.deepEqual(
    await reload(
      () => {},
      () => generatedBackend(undefined, GENERATOR_VERSION + 1),
    ),
    [
      "start",
      {
        code: "TSK006",
        path: "$.code.generator",
        message: `The save belongs to other code. Saved revision: ${GENERATOR_VERSION}. Supported revision: ${GENERATOR_VERSION + 1}.`,
      },
    ],
  );
  assert.deepEqual(
    await reload(
      (identity, save) => (identity["runtimeAbi"] = save.code["runtimeAbi"] = RUNTIME_ABI + 1),
    ),
    [
      "start",
      {
        code: "TSK005",
        path: "$.code.runtimeAbi",
        message: `The save needs engine interface ${RUNTIME_ABI + 1}; this runtime has ${RUNTIME_ABI}. Saved revision: ${RUNTIME_ABI + 1}. Supported revision: ${RUNTIME_ABI}.`,
      },
    ],
  );
  // A pair that contradicts itself names no update, whatever its save's reader refuses: an identity whose plan,
  // generator or engine interface its save does not name, or which names the held plan at another revision.
  for (const change of [
    (identity: Record<string, unknown>) =>
      Object.assign(identity, { plan: otherPlan, planVersion: INSTRUCTION_PLAN_VERSION - 1 }),
    (identity: Record<string, unknown>, save: SaveData) => {
      Object.assign(identity, {
        plan: otherPlan,
        planVersion: INSTRUCTION_PLAN_VERSION - 1,
        generator: GENERATOR_VERSION - 1,
      });
      save.code["plan"] = otherPlan;
    },
    (identity: Record<string, unknown>, save: SaveData) => {
      identity["generator"] = GENERATOR_VERSION - 2;
      save.code["generator"] = GENERATOR_VERSION - 1;
    },
    (_: unknown, save: SaveData) => (save.code["generator"] = GENERATOR_VERSION - 1),
    (identity: Record<string, unknown>, save: SaveData) => {
      identity["runtimeAbi"] = RUNTIME_ABI + 2;
      save.code["runtimeAbi"] = RUNTIME_ABI + 1;
    },
    (_: unknown, save: SaveData) => (save.code["runtimeAbi"] = RUNTIME_ABI + 1),
    (identity: Record<string, unknown>, save: SaveData) => {
      identity["runtimeAbi"] = save.code["runtimeAbi"] = RUNTIME_ABI + 1;
      save.code["plan"] = otherPlan;
    },
    (identity: Record<string, unknown>, save: SaveData) => {
      identity["planVersion"] = INSTRUCTION_PLAN_VERSION - 1;
      identity["generator"] = save.code["generator"] = GENERATOR_VERSION - 1;
    },
  ])
    assert.deepEqual(await reload(change), ["start", null], String(change));
  // A keep written before, of another plan, whose save restores: Start alone.
  assert.deepEqual(
    await reload((identity) => {
      delete identity["planVersion"];
      identity["plan"] = otherPlan;
    }),
    ["start", null],
  );
  // An identity of the build's plan whose generator its own save does not name has the save read, and no session made.
  globalThis.waitSayPrograms = 0;
  assert.deepEqual(await reload((identity) => (identity["generator"] = GENERATOR_VERSION - 1)), [
    "start",
    null,
  ]);
  assert.equal(globalThis.waitSayPrograms, 0);
  // None names another revision: a damaged save; a save relabelled with the snapshot's format and an earlier revision; a
  // save with no well-formed revision or code, whatever engine interface it names; an identity of the build's plan whose
  // revision, generator or engine interface its save does not name; and a build identity relabelled as a plan's or a
  // save's, which is none.
  for (const change of [
    (_: unknown, save: SaveData) => (save["state"] = null),
    (_: unknown, save: SaveData) =>
      Object.assign(save, {
        format: RUNTIME_SNAPSHOT_FORMAT,
        version: RUNTIME_SNAPSHOT_VERSION - 1,
      }),
    (_: unknown, save: SaveData) => {
      save["version"] = 1.5;
      save.code["runtimeAbi"] = RUNTIME_ABI + 1;
    },
    (_: unknown, save: SaveData) =>
      Object.assign(save.code, { runtimeAbi: RUNTIME_ABI + 1, extra: 1 }),
    (_: unknown, save: SaveData) => (save.code["runtimeAbi"] = null),
    (identity: Record<string, unknown>) => (identity["planVersion"] = INSTRUCTION_PLAN_VERSION - 1),
    (identity: Record<string, unknown>) => (identity["runtimeAbi"] = RUNTIME_ABI + 1),
    (identity: Record<string, unknown>) =>
      Object.assign(identity, {
        format: INSTRUCTION_PLAN_FORMAT,
        version: INSTRUCTION_PLAN_VERSION - 1,
      }),
    (identity: Record<string, unknown>) =>
      Object.assign(identity, { format: "teasescript-save", version: SAVE_VERSION + 1 }),
  ])
    assert.deepEqual(await reload(change), ["start", null], String(change));
  // Nor does an identity whose JSON repeats a key, which a parse reads as its last: one written before, its generator
  // another first; one of another plan, another revision last.
  const repeated = (key: string, value: number) => (json: string) =>
    json.replace(`"${key}":`, `"${key}":${value},"${key}":`);
  assert.deepEqual(
    await reload(
      (identity) => delete identity["planVersion"],
      generatedBackend,
      repeated("generator", GENERATOR_VERSION - 1),
    ),
    ["start", null],
  );
  assert.deepEqual(
    await reload(
      (identity) =>
        Object.assign(identity, { plan: otherPlan, planVersion: INSTRUCTION_PLAN_VERSION - 1 }),
      generatedBackend,
      repeated("planVersion", INSTRUCTION_PLAN_VERSION),
    ),
    ["start", null],
  );
});

test("a waiting session of generated code exported as a session transfer is imported on another page and connection, where activating Continue reaches the wait; a save the engine refuses to write fails the export with the capture's own error", async (context) => {
  browser(context);
  const first = await page(context, memoryKeptSessionStore(), generatedBackend());
  await first.player.activate();
  await waitsAfterBefore(first.player);
  // V8's signal of a text too long, given to the save's writer, which refuses the save as too large; the export rejects
  // with that refusal (#3308).
  const stringify = JSON.stringify;
  const tooLong = context.mock.method(
    JSON,
    "stringify",
    (...args: Parameters<typeof JSON.stringify>) => {
      const [value] = args;
      if (
        typeof value === "object" &&
        value !== null &&
        "format" in value &&
        value.format === SAVE_FORMAT
      )
        throw new RangeError("Invalid string length");
      return stringify(...args);
    },
  ).mock;
  await assert.rejects(first.player.exportSession(), (error: unknown) => {
    assert.ok(error instanceof Error && "info" in error);
    const { code, path } = { code: null, path: null, ...Object(error.info) };
    assert.deepEqual(
      [error.name, error.message, code, path],
      ["CheckpointError", stateTooLarge().message, "TSK004", "$"],
    );
    return true;
  });
  tooLong.restore();
  const { transfer, missing } = await first.player.exportSession();
  assert.equal(missing, 0);
  first.scope.stop();
  // Another device: a fresh page, connection and store, whose start page offers Start.
  const kept = memoryKeptSessionStore();
  const second = await page(context, kept, generatedBackend());
  assert.equal(second.player.activation.value, "start");
  const read = await readForImport(second.player, transfer);
  await second.player.importSession(await second.player.reviewSessionImport(read));
  assert.equal(second.player.activation.value, "continue");
  assert.ok((await kept.session(generatedScope())) !== null, "the import is kept");
  await second.player.activate();
  await waitsAfterBefore(second.player);
  assert.equal(second.player.hostError.value, null);
});

test("a package address prepares only the generated build of the plan the server published: the current page's offers Start; an absent or stale build, one other than the build a hosted frame's parent bound, or one whose module throws an error whose name or message is not a string, is refused before Start, files that do not compile show their card, and a publication of no one plan asks for none; none falls back to the interpreter (#3155, #1695, #4984, #5456)", async (context) => {
  browser(context);
  const b = serializeValidatedRuntimeJson(waitingPlan("wait-say"));
  const a = serializeValidatedRuntimeJson(waitingPlan("wait"));
  const waitSay = validatedPlanSha256(waitingPlan("wait-say"));
  const wait = validatedPlanSha256(waitingPlan("wait"));
  const sidecar = (planSha256: string) => JSON.stringify({ planSha256 });
  const lone = a.replace('"main.tease"', '"main.tease\uD800"');
  assert.notEqual(lone, a);
  // The published script each page loads, while the server builds plan B (`wait-say`) for `current`, `bound`, `stale`
  // and `mixed`: `stale` published plan A, its files changed since; `mixed` holds A's plan with B's sidecar;
  // `surrogate`'s plan text holds a lone surrogate, which hashes as U+FFFD would; `absent` has no build; `named`'s and
  // `messaged`'s module throws; `broken`'s files do not compile; the others' sidecars name no plan of the right form.
  const published = new Map<string, unknown>([
    ["current", { kind: "prepared", plan: b, sidecar: sidecar(waitSay) }],
    ["bound", { kind: "prepared", plan: b, sidecar: sidecar(waitSay) }],
    ["named", { kind: "prepared", plan: b, sidecar: sidecar(waitSay) }],
    ["messaged", { kind: "prepared", plan: b, sidecar: sidecar(waitSay) }],
    ["absent", { kind: "prepared", plan: b, sidecar: sidecar(waitSay) }],
    ["stale", { kind: "prepared", plan: a, sidecar: sidecar(wait) }],
    ["mixed", { kind: "prepared", plan: a, sidecar: sidecar(waitSay) }],
    ["surrogate", { kind: "prepared", plan: lone, sidecar: sidecar(textSha256(lone)) }],
    ["broken", { kind: "notCompiled", diagnostics: [] }],
    ["unnamed", { kind: "prepared", plan: a, sidecar: "{}" }],
    ["unparsed", { kind: "prepared", plan: a, sidecar: "{" }],
    ["unhashed", { kind: "prepared", plan: a, sidecar: '{"planSha256":"wrong"}' }],
  ]);
  const caches: (string | null)[] = [];
  const previous = Object.getOwnPropertyDescriptor(globalThis, "fetch");
  Object.defineProperty(globalThis, "fetch", {
    configurable: true,
    writable: true,
    value: async (input: string | URL, init?: { readonly cache?: string }) => {
      caches.push(init?.cache ?? null);
      const id = /\/dev-package\/([^/]+)\/published\.json$/u.exec(String(input))?.[1] ?? "";
      const catalog = { images: [], media: [], sources: [], unreadable: [] };
      const identity = { title: null, author: null };
      const result = published.get(id);
      const body = {
        format: PUBLISHED_SCRIPT_FORMAT,
        version: PUBLISHED_SCRIPT_VERSION,
        catalog,
        identity,
        result,
      };
      return new Response(JSON.stringify(body));
    },
  });
  context.after(() => {
    if (previous) Object.defineProperty(globalThis, "fetch", previous);
    else Reflect.deleteProperty(globalThis, "fetch");
  });
  // Each page on its own engine's host, of one set of builds; its preparations are counted, and it waits for its notice
  // or its Start.
  const builds = packageBuilds();
  const open = async (id: string, bound?: string) => {
    // `named`'s and `messaged`'s module throws an error whose name, or message, is not a string (#4984).
    const thrown = { named: "{ name: 5 }", messaged: "{ message: 17 }" }[id];
    const bridge = inProcessBackend({
      packageBuild: async (asked) => {
        const build = ["current", "bound", "stale", "mixed", "named", "messaged"].includes(asked)
          ? builds["wait-say"]
          : undefined;
        if (build === undefined)
          throw new Error(`The server has no generated build of package '${asked}'.`);
        if (thrown === undefined) return build;
        const statement = `throw Object.assign(new Error("Missing module configuration"), ${thrown});`;
        return { ...build, module: `${build.module}\n${statement}\n` };
      },
    });
    const scope = effectScope();
    const player = scope.run(() =>
      usePlayerSession({
        bridge,
        scriptStorage: {
          scope: `development-package:${id}`,
          load: async () => [],
          write: async () => {},
          replace: async () => {},
          clear: async () => {},
        },
        keptSessions: memoryKeptSessionStore(),
      }),
    )!;
    const asked: string[] = [];
    const counted: GeneratedHost = {
      ...player,
      prepareGeneratedPackage: (package_, plan, build) => {
        asked.push(plan);
        return player.prepareGeneratedPackage(package_, plan, build);
      },
    };
    try {
      const host = developmentPackageHost(id);
      // A hosted frame's page carries the identity of the build its parent bound, as `main.ts` gives it.
      const load = async () => {
        const loaded = await host.load();
        return "generated" in loaded
          ? { generated: { ...loaded.generated, build: bound } }
          : loaded;
      };
      const { failure } = prepareHostedScript(
        counted,
        bound === undefined ? host : { ...host, load },
      );
      await until(
        () => failure.value !== null || player.activation.value !== null,
        "the notice or Start",
        "step",
      );
      return {
        failure: failure.value!,
        asked,
        session: player.session.value,
        activation: player.activation.value,
      };
    } finally {
      scope.stop();
    }
  };
  // The page's hash, taken of the published plan's text, is the one the engine's host takes of the build's plan.
  const current = await open("current");
  assert.deepEqual(current.asked, [waitSay]);
  assert.deepEqual(
    { failure: current.failure, activation: current.activation },
    { failure: null, activation: "start" },
  );
  const absent = await open("absent");
  assert.deepEqual(absent.asked, [waitSay]);
  assert.deepEqual(absent.failure, {
    title: "This Tease can't be opened",
    summary: "Something went wrong while loading this Tease. Please reload the page to try again.",
    problems: [{ message: "The server has no generated build of package 'absent'." }],
  });
  assert.equal(absent.session, null);
  for (const [id, message] of [
    ["named", "Missing module configuration"],
    ["messaged", "17"],
  ] as const)
    assert.deepEqual((await open(id)).failure, {
      title: "This Tease can't be opened",
      summary:
        "Something went wrong while loading this Tease. Please reload the page to try again.",
      problems: [{ message }],
    });
  const stale = await open("stale");
  assert.deepEqual(stale.asked, [wait]);
  assert.notEqual(wait, waitSay);
  assert.deepEqual(stale.failure, {
    title: "This Tease can't be opened",
    summary: "Something went wrong while loading this Tease. Please reload the page to try again.",
    problems: [
      {
        message:
          "The server's generated build of package 'stale' is of other files than this page loaded.",
      },
    ],
  });
  assert.equal(stale.session, null);
  // A build of the published plan whose identity is not the one the parent bound: another generator, say.
  const unbound = await open("bound", "another build");
  assert.deepEqual(unbound.failure.problems, [
    {
      message:
        "The server's generated build of package 'bound' is not the one the parent page bound.",
    },
  ]);
  assert.equal(unbound.session, null);
  // Files that do not compile show their diagnostics, as from their files, and ask for no build.
  const broken = await open("broken");
  assert.deepEqual(broken.asked, []);
  assert.equal(broken.failure.title, "This Tease can't start");
  // A publication of no one plan asks for no build: `mixed`'s would play B under A's files.
  for (const id of ["mixed", "surrogate", "unnamed", "unparsed", "unhashed"]) {
    const refused = await open(id);
    assert.deepEqual(refused.asked, [], id);
    assert.equal(refused.failure.title, "This Tease can't be opened", id);
    assert.deepEqual(
      refused.failure.problems,
      [{ message: "The server's published Tease is malformed." }],
      id,
    );
  }
  assert.deepEqual(
    caches,
    Array.from(published.keys(), () => "no-store"),
  );
});

for (const topology of TOPOLOGIES)
  test(`a lost connection's restart prepares the build again on a fresh connection and continues the kept session, ${topology}`, async (context) => {
    const surface = browser(context);
    const kept = memoryKeptSessionStore();
    const connections = await topologyConnections(context, topology, {
      packageBuilds: packageBuilds(),
    });
    const { player } = await page(context, kept, Promise.resolve(connections.first.bridge), () =>
      connections.next(),
    );
    await player.activate();
    await waitsAfterBefore(player);
    surface.hide();
    await keptWaiting(kept);
    await connections.first.lose();
    // The Playroom restarts it by itself (#5955).
    await until(() => connections.calls() === 1 && !player.stopped.value, "the restart", "step");
    await waitsAfterBefore(player);
    assert.equal(connections.calls(), 1);
    const fresh = connections.current();
    assert.notEqual(fresh, connections.first);
    const prepares = fresh.posts.filter((post) => post.op === "prepare");
    assert.deepEqual(
      prepares.map((post) => sourceKind(post.args)),
      ["package"],
    );
    assert.ok(fresh.posts.some((post) => post.op === "restoreKept"));
    assert.ok(fresh.posts.some((post) => post.op === "beginRecording"));
    assert.ok(fresh.posts.some((post) => post.op === "continue"));
    assert.equal(player.hostError.value, null);
  });

test("a session kept at a Debug statement stop of a Tease with no debug form now offers Start with why, at a load and after a lost connection; the keep stays", async (context) => {
  browser(context);
  const plan = waitingPlan("wait-say");
  const { table, module } = generateJavaScript(plan, { form: "debug" });
  const debug: PackageBuild = {
    plan: serializeValidatedRuntimeJson(plan),
    table: JSON.stringify(table),
    module,
  };
  const unavailable: DebugFormUnavailable = {
    kind: "unavailable",
    reason: "The prebuilt version of this Tease has no stepping support.",
  };
  const explained = {
    message: unavailable.reason,
    summary:
      "Debug isn't available for this Tease right now, so this session can't continue yet. Try again later, or choose {start} to start over (this replaces the kept session).",
  };
  const { "wait-say": release } = packageBuilds();
  const backend = (form: PackageBuild | DebugFormUnavailable) =>
    inProcessBackend({ packageBuild: async (_id, which) => (which === "debug" ? form : release!) });
  // A session exported at its first stop, by a host that has the debug form, as a tester hands the file in.
  const donor = await backend(debug);
  context.after(() => donor.client.terminate());
  const prepared = await donor.client.request("prepare", {
    source: { kind: "package", id: "wait-say" },
  });
  assert.ok(prepared.result.kind === "prepared");
  const stopped = await donor.start(
    prepared.result.plan,
    { debugMode: true, wallClockMs: 0 },
    false,
    undefined,
    undefined,
    { step: true },
  );
  assert.notEqual(stopped.facts.steps?.stop ?? null, null);
  const { checkpointJson } = await donor.read(stopped, "captureCheckpoint");
  const kept = memoryKeptSessionStore();
  const importing = await page(context, kept, backend(debug));
  await importing.player.importSession(
    await importing.player.reviewSessionImport(
      await readForImport(importing.player, {
        scope: generatedScope(),
        release: null,
        name: null,
        session: { checkpointJson, events: [] },
        entries: [],
        media: [],
      }),
    ),
  );
  assert.equal(importing.player.activation.value, "continue");
  importing.scope.stop();

  // A load whose Tease has no debug form now.
  const loaded = await page(context, kept, backend(unavailable));
  assert.deepEqual(
    [loaded.player.activation.value, loaded.player.outdatedSession.value],
    ["start", explained],
  );
  loaded.scope.stop();
  assert.notEqual(await kept.session(generatedScope()), null, "the keep stays");

  // Continue offered, then a lost connection, whose fresh one has no debug form.
  const first = await backend(debug);
  const lose = inProcessLoss(first, BridgeLostError);
  const { player } = await page(context, kept, Promise.resolve(first), () => backend(unavailable));
  assert.equal(player.activation.value, "continue");
  lose();
  await player.activate();
  await until(() => player.activation.value !== null, "the start page", "host");
  assert.deepEqual([player.activation.value, player.outdatedSession.value], ["start", explained]);
  assert.notEqual(await kept.session(generatedScope()), null, "the keep stays");
});

test("a page that offers no Debug opens the normal room whatever its address asks, keeps the Debug menu off when it is turned on, and from Start to its keep at a wait sends a session of generated code no operation the engine's host refuses it", async (context) => {
  const surface = browser(context);
  const kept = memoryKeptSessionStore();
  const sent: string[] = [];
  const bridge = generatedBackend((port) => ({
    ...port,
    post: (message) => {
      if (typeof message === "object" && message !== null && "op" in message)
        sent.push(String(message.op));
      port.post(message);
    },
  }));
  const { player, scope } = await page(context, kept, bridge, undefined, {
    room: "debug",
    debug: false,
  });
  assert.equal(player.debugOffered, false);
  assert.equal(player.rooms.current.value, "normal");
  const debug = scope.run(() => usePlayerDebug(player, { menu: true, autoSkip: false }))!;
  assert.equal(debug.menu.value, false);
  await player.activate();
  await waitsAfterBefore(player);
  debug.menu.value = true;
  assert.equal(debug.menu.value, false);
  surface.hide();
  await keptWaiting(kept);
  assert.equal(player.hostError.value, null);
  // The recorder saw the page's requests, so the check below is not of an empty list.
  assert.ok(sent.length > 0);
  assert.deepEqual(
    [...new Set(sent)].filter((op) => !ADMITTED_FOR_GENERATED.has(op)),
    [],
  );
});

test("a session of generated code kept with Debug's flag on continues on a page that offers no Debug, which sets the flag off before the session goes on", async (context) => {
  const surface = browser(context);
  const kept = memoryKeptSessionStore();
  const first = await page(context, kept, generatedBackend());
  await first.player.activate();
  await waitsAfterBefore(first.player);
  surface.hide();
  const stored = keptSession(await keptWaiting(kept))!;
  first.scope.stop();
  surface.show();
  // Play keeps the flag on only on a page without script storage, which this harness does not build: Debug on moves a
  // session of a page with storage to the debug room. The save is written again with the flag on (ruling 91977).
  await kept.discard(generatedScope());
  await kept.publish(generatedScope(), {
    ...stored,
    snapshotJson: rewrittenSave(stored.snapshotJson, (state) => {
      assert.equal(state.debugMode, false);
      state.debugMode = true;
    }),
    eventsFrom: 0,
    eventsJson: stored.events.map((event) => JSON.stringify(event)),
  });
  const sent: { readonly op: string; readonly args: unknown }[] = [];
  const bridge = generatedBackend((port) => ({
    ...port,
    post: (message) => {
      if (typeof message === "object" && message !== null && "op" in message && "args" in message)
        sent.push({ op: String(message.op), args: message.args });
      port.post(message);
    },
  }));
  const second = await page(context, kept, bridge, undefined, { debug: false });
  assert.equal(second.player.activation.value, "continue");
  await second.player.activate();
  await waitsAfterBefore(second.player);
  const ops = sent.map(({ op }) => op);
  const set = ops.indexOf("setDebugMode");
  assert.ok(set !== -1 && ops.indexOf("continue") > set, ops.join(", "));
  assert.deepEqual(sent[set]!.args, { on: false });
  assert.equal(second.player.session.value!.state.debugMode, false);
  assert.equal(second.player.hostError.value, null);
});

test("each Start draws its session's seed from the browser over the generator's whole range, never 0, in the debug room's Reload and Reset too", async (context) => {
  browser(context);
  // Each word maps to its own seed: the range's ends 1 and 0xffffffff, a third one, and the highest word, which the
  // modulus wraps, to 1 again, on a page of its own.
  const draws = fixedStartSeeds(context, [0, 0xffff_fffe, 0x1234_5677, 0xffff_ffff]);
  const first = await page(context, memoryKeptSessionStore(), generatedBackend(), undefined, {
    room: "debug",
  });
  const second = await page(context, memoryKeptSessionStore(), generatedBackend(), undefined, {
    room: "debug",
  });
  const starts = [
    { player: first.player, begin: () => first.player.activate(), seed: 1 },
    { player: first.player, begin: () => first.player.rooms.reloadDebug(), seed: 0xffff_ffff },
    { player: first.player, begin: () => first.player.rooms.resetDebug(), seed: 0x1234_5678 },
    { player: second.player, begin: () => second.player.activate(), seed: 1 },
  ];
  for (const [index, { player, begin, seed }] of starts.entries()) {
    assert.equal(player.rooms.current.value, "debug");
    await begin();
    await waitsAfterBefore(player);
    assert.equal(draws(), index + 1, `one draw at Start ${index + 1}`);
    const keep = await (
      await player.bridge
    ).read(player.session.value!, "captureKeep", { plan: null });
    assert.ok(keep.kind === "captured");
    // The script draws nothing: the generator stands at the seed of the word this Start drew.
    // EVIDENCE: validation: a captured keep is a save, whose state holds the generator (`src/runtime/chain/save.ts`).
    const { state } = JSON.parse(keep.snapshotJson) as { state: { rng: { state: number } } };
    assert.equal(state.rng.state, seed, `the seed of Start ${index + 1}`);
  }
});
