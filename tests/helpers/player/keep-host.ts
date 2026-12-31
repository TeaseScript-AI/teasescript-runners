/*
 * The keep tests' shared host (`player-session-keep`, `-producers`, `-ownership`): the composable over an in-process
 * engine and a browser's saved data, and the plan writes it records and fails.
 */

import "./animation-frames.js";
import assert from "node:assert/strict";
import { after, before, type TestContext } from "node:test";
import { effectScope, type Ref } from "vue";
import {
  memoryKeptSessionStore,
  keepsImports,
  sessionImports,
  type KeptImportStore,
  type KeptRoomStore,
  type KeptSessionStore,
  type KeptSessionUpdate,
  type SessionImports,
} from "../../../player/persistence/kept-sessions.js";
import { headGenerations } from "./import-storage.js";
import type { PlayerRuntimeSessionOptions } from "../../../player/runtime/runtime-adapter.js";
import type { PlayerSession } from "../../../player/runtime/runtime-view.js";
import { compilePlayerProject } from "../../../player/runtime/compile-project.js";
import { preparedPlan, type PlanStart } from "../prepared-plan.js";
import type { Intent } from "./player-input.js";
import type { CapturedMediaLocks } from "../../../player/media/captured-media-persistence.js";
import type { SavedDataHost } from "../../../player/persistence/saved-data.js";
import type { StorageBundle } from "../../../player/persistence/storage-transfer.js";
import type { PlayerBridge } from "../../../player/runtime/player-bridge.js";
import type { ScriptStorageProvider } from "../../../player/persistence/script-storage.js";
import type { InstructionPlan } from "../../../src/index.js";
import { FakeMediaRepository } from "./media/fake-media-repository.js";
import type { SessionRead } from "./transfer-read.js";
import type { SessionTransfer } from "../../../player/persistence/session-transfer.js";
import { loadPlayerModule } from "../player-modules.js";
import { loadHostFacade } from "./host-sessions.js";
import { inProcessBackend, withinHostTime } from "./worker-topology.js";

// What Start leaves out of its own frame (#1707): the zone the browser names is captured early. Start and Continue
// still record the zone and clock as they are at the click, and the stored bytes and saves stay as they were.

export interface KeepHost {
  readonly session: Readonly<Ref<PlayerSession | null>>;
  readonly activation: Readonly<Ref<"start" | "continue" | null>>;
  /** Why a kept session cannot continue, shown with Start (`useKeptSession`), else `null`. */
  readonly outdatedSession: Readonly<
    Ref<{ readonly code?: string; readonly path?: string; readonly message: string } | null>
  >;
  loadScriptStorage(): Promise<void>;
  scriptStorageOptions(): PlayerRuntimeSessionOptions;
  prepareScript(plan: string, create: PlanStart): Promise<void>;
  activate(): Promise<void>;
  toStartPage(): Promise<void>;
  update(session: PlayerSession): void;
  temporalCapture(): PlayerRuntimeSessionOptions;
  readonly bridge: Promise<PlayerBridge>;
  exportSession(): Promise<{ readonly transfer: SessionTransfer }>;
  setDebugMode(enabled: boolean): void;
  readonly rooms: {
    readonly current: Readonly<Ref<"normal" | "debug">>;
    readonly debugSessionExists: Readonly<Ref<boolean>>;
    readonly debugHasData: Readonly<Ref<boolean>>;
  };
  readTransfer(input: {
    readonly bytes: Uint8Array<ArrayBuffer>;
  }): Promise<{ readonly kind: string }>;
  reviewSessionImport(transfer: SessionRead): Promise<ImportReview>;
  discardSessionReview(transfer: SessionRead): void;
  importSession(review: ImportReview): Promise<void>;
  readonly savedDataRevision: Readonly<Ref<number>>;
  readonly notices: Readonly<Ref<readonly { readonly key: string }[]>>;
  readonly canImportSavedData: Readonly<Ref<boolean>>;
  readonly images: {
    store(
      file: File,
      filters: { types: readonly string[] | null; mime: readonly string[] | null },
    ): Promise<{ readonly reference: string } | { readonly message: string }>;
  };
  readonly imageCapture: { choose(reference: string): boolean; answer(input: "button"): Intent };
  readonly inputSection: unknown;
  readSavedData(): Promise<readonly { readonly key: string }[]>;
  reviewSavedDataImport(bundle: StorageBundle): Promise<SavedDataReview>;
  importSavedData(review: SavedDataReview, chosen: ReadonlySet<string>): Promise<void>;
}
/** A saved-data import's review, as this file passes it to the import. */
interface SavedDataReview {
  readonly scripts: readonly { readonly scope: string }[];
}
/** An import's review, as this file passes it to the import. */
interface ImportReview {
  readonly snapshotJson: string;
}
let usePlayerSession: (options: {
  bridge?: Promise<PlayerBridge>;
  scriptStorage: ScriptStorageProvider;
  capturedMedia?: { repository: FakeMediaRepository };
  keptSessions: KeptSessionStore;
  sessionImports?: SessionImports;
  debugRooms?: KeptRoomStore;
  room?: "debug";
  savedData?: SavedDataHost;
  decodeImage: (data: Blob) => Promise<{ width: number; height: number }>;
}) => KeepHost;
export let browserSavedData: (
  storage: Storage,
  repository: FakeMediaRepository,
  keptSessions: KeptSessionStore | undefined,
  locks: CapturedMediaLocks,
) => SavedDataHost;

// Every page captures the zone `TZ` names into one module cache, so the file starts from a known zone, which no test
// below treats as one not seen before.
const inheritedZone = process.env["TZ"];
process.env["TZ"] = "UTC";
after(() => {
  if (inheritedZone === undefined) delete process.env["TZ"];
  else process.env["TZ"] = inheritedZone;
});

before(async () => {
  await loadHostFacade();
  const module: Record<string, unknown> = await loadPlayerModule(
    "player/vue/src/session/usePlayerSession.ts",
  );
  assert.equal(typeof module.usePlayerSession, "function");
  // EVIDENCE: validation: Vite loaded the real source module and the export is callable; this is its tested host API.
  usePlayerSession = module.usePlayerSession as typeof usePlayerSession;
  const savedData: Record<string, unknown> = await loadPlayerModule(
    "player/persistence/saved-data.ts",
  );
  assert.equal(typeof savedData.browserSavedData, "function");
  // EVIDENCE: validation: Vite loaded the real source module and the export is callable; this is its tested host API.
  browserSavedData = savedData.browserSavedData as typeof browserSavedData;
});

/** The browser surface the Playroom host touches without a camera; `hide()` hides the page, which keeps the session. */
export function stubBrowser(context: TestContext) {
  const document = Object.assign(new EventTarget(), { visibilityState: "visible" });
  const values = {
    document,
    window: new EventTarget(),
    navigator: {},
    Audio: class extends EventTarget {
      src = "";
      play = async () => {};
      pause() {}
      load() {}
      removeAttribute() {}
    },
  };
  for (const [name, value] of Object.entries(values)) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { configurable: true, value });
    context.after(() => {
      if (previous) Object.defineProperty(globalThis, name, previous);
      else Reflect.deleteProperty(globalThis, name);
    });
  }
  return {
    hide() {
      document.visibilityState = "hidden";
      document.dispatchEvent(new Event("visibilitychange"));
      document.visibilityState = "visible";
    },
  };
}

export const SCOPE = "development-package:keep";

/** One browser's kept sessions, recording every publication of a session, of which the first `failing` are refused. */
export function browser() {
  const provider: ScriptStorageProvider = {
    scope: SCOPE,
    load: async () => [],
    write: async () => {},
    replace: async () => {},
    move: async () => {},
    clear: async () => {},
  };
  const inner = memoryKeptSessionStore();
  const published: KeptSessionUpdate[] = [];
  const state = { failing: 0 };
  const kept: KeptSessionStore & KeptImportStore = {
    ...inner,
    async publish(scope, update, base) {
      published.push(update);
      if (state.failing > 0) {
        state.failing -= 1;
        throw new DOMException("The storage is full.", "QuotaExceededError");
      }
      return inner.publish(scope, update, base);
    },
  };
  // The values' generations for session imports, which a page makes over its kept sessions; the values, as the
  // provider's, are not kept.
  return {
    provider,
    repository: new FakeMediaRepository(),
    kept,
    published,
    state,
    generations: headGenerations(),
  };
}

/**
 * The writer of `faults`: it fails the next generated save while `faults.nextSnapshot` is set, as one too long to save
 * does (`TSK004`).
 */
export function failingKeptStates(context: TestContext) {
  const stringify = JSON.stringify;
  JSON.stringify = new Proxy(stringify, {
    apply(target, _self, args) {
      const value: unknown = args[0];
      if (
        faults.nextSnapshot &&
        typeof value === "object" &&
        value !== null &&
        "format" in value &&
        value.format === "teasescript-save"
      ) {
        faults.nextSnapshot = false;
        throw new RangeError("Invalid string length");
      }
      return target(args[0], args[1], args[2]);
    },
  });
  context.after(() => (JSON.stringify = stringify));
}

/** The fault `failingKeptStates`'s writer injects, set by the tests; the writer clears it once it fires. */
export const faults: { nextSnapshot: boolean } = { nextSnapshot: false };
/** Each page's host token of a test plan: preparing a plan again on a page reuses it, as the plan is the same. */
const tokens = new WeakMap<KeepHost, Map<InstructionPlan, string>>();

/**
 * The token under which `host`'s bridge holds `plan`, prepared there the first time (`preparedPlan`) as its generated
 * build.
 */
export async function held(host: KeepHost, plan: InstructionPlan): Promise<string> {
  const known = tokens.get(host) ?? new Map<InstructionPlan, string>();
  tokens.set(host, known);
  const token = known.get(plan) ?? (await preparedPlan(host.bridge, plan));
  known.set(plan, token);
  return token;
}

/** `plan`'s Start on `host`, as a host prepares it: the held plan, with the page's storage and the click's capture. */
export async function prepareOn(host: KeepHost, plan: InstructionPlan) {
  const token = await held(host, plan);
  await host.prepareScript(token, {
    plan: token,
    issuer: await host.bridge,
    options: () => ({ ...host.scriptStorageOptions(), ...host.temporalCapture() }),
  });
}

/** A page of the Playroom in `at` that prepares `plan`'s Start, or Continue for the session `at` keeps. */
export async function page(
  context: TestContext,
  at: ReturnType<typeof browser>,
  plan: InstructionPlan,
  delayMs?: number,
) {
  const opened = await mount(context, at, delayMs);
  await prepareOn(opened.host, plan);
  return opened;
}

/**
 * A page of the Playroom in `at` with its saved values loaded, before it prepares a plan; its engine's host loads a
 * package's generated build with `packageBuild`, the in-process backend's option of that name.
 */
export async function mount(
  context: TestContext,
  at: ReturnType<typeof browser> & {
    readonly rooms?: KeptRoomStore;
    readonly savedData?: SavedDataHost;
  },
  delayMs?: number,
  room?: "debug",
  packageBuild?: NonNullable<Parameters<typeof inProcessBackend>[0]>["packageBuild"],
) {
  const scope = effectScope();
  const host = scope.run(() =>
    usePlayerSession({
      bridge: inProcessBackend({
        ...(delayMs === undefined ? {} : { delayMs }),
        ...(packageBuild === undefined ? {} : { packageBuild }),
      }),
      scriptStorage: at.provider,
      // A browser whose saved values keep no captured media gives the page no media store.
      ...("route" in at.state && at.state.route === "plain"
        ? {}
        : { capturedMedia: { repository: at.repository } }),
      keptSessions: at.kept,
      ...(keepsImports(at.kept) && { sessionImports: sessionImports(at.kept, at.generations) }),
      ...(at.rooms === undefined ? {} : { debugRooms: at.rooms }),
      ...(at.savedData === undefined ? {} : { savedData: at.savedData }),
      ...(room === undefined ? {} : { room }),
      decodeImage: async () => ({ width: 2, height: 2 }),
    }),
  );
  assert.ok(host);
  context.after(() => scope.stop());
  await host.loadScriptStorage();
  return { host, scope };
}

/** Lets the tasks queued so far run, such as what an activation prepares. */
export const tasks = () => new Promise((resolve) => setTimeout(resolve, 5));

/** Waits until `condition` holds, which it does in every test that passes; else fails with `message`. */
export async function until(condition: () => boolean, message: string) {
  const within = withinHostTime();
  while (!condition()) {
    assert.ok(within(), message);
    await tasks();
  }
}

export const ASKS = compilePlayerProject(
  'let a = askText(hint: "One")\nsay "Got ${a}.", instant\nexit',
).plan!;
export const ENDS = compilePlayerProject('say "Hi.", instant\nexit').plan!;

/** Prepares `plan`'s Start again on `host`'s page, as a host does for another script or the same one. */
export async function prepareAgain(host: KeepHost, plan: InstructionPlan) {
  await prepareOn(host, plan);
}

/** A second script, which asks as `ASKS` does. */
export const ASKS_OTHER = compilePlayerProject(
  'let b = askText(hint: "Other")\nsay "Got ${b}.", instant\nexit',
).plan!;
