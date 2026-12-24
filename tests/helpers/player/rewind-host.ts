/*
 * The shared host of the tests that rewind once had (`player-rewind-activations`, `player-saved-data-revision`): the
 * composable on its in-process engine, with its storage, and the reads and holds they share. It mounts no rewind: the
 * engine's host refuses Debug's rewind ops.
 */

import "./animation-frames.js";
import assert from "node:assert/strict";
import { before, type TestContext } from "node:test";
import { effectScope, nextTick, type Ref } from "vue";
import {
  selectPlayerRuntimeChoice as rawSelectPlayerRuntimeChoice,
  type PlayerRuntimeSession,
  type PlayerRuntimeSessionOptions,
} from "../../../player/runtime/runtime-adapter.js";
import {
  playerRuntimeForeground,
  type PlayerSession,
} from "../../../player/runtime/runtime-view.js";
import type { ScriptStorageProvider } from "../../../player/persistence/script-storage.js";
import type { KeptRoomStore, KeptSessionStore } from "../../../player/persistence/kept-sessions.js";
import type { RuntimeSnapshot, SerializableRuntimeValue } from "../../../src/index.js";
import { loadPlayerModule } from "../player-modules.js";
import type { HeldValues } from "./kept-beside.js";
import { loadHostFacade, onHost } from "./host-sessions.js";
import type { PlayerBridge } from "../../../player/runtime/player-bridge.js";
import type * as ClientModule from "../../../player/engine-bridge/client.js";
import { sourceStart, type PlanStart } from "../prepared-plan.js";
import { inProcessLoss, inProcessBackend } from "./worker-topology.js";
import { servedBuild } from "./build-registry.js";

// The adapter's functions, also on the sessions the composables' host holds (`helpers/player/host-sessions.ts`).
const selectPlayerRuntimeChoice = onHost(rawSelectPlayerRuntimeChoice);

// Debug's rewind through the Playroom's real session host (DEBUGGER.md "Rewind"): Back shows an earlier state for
// inspection without running it or touching saved data; new input adopts it as the session, with its saved data.

/** What reviewing an import gives, which the import then takes; these tests do not read it. */
interface ImportReview {
  readonly scripts: readonly object[];
}
export interface RewindHost {
  readonly session: Readonly<Ref<PlayerRuntimeSession | null>>;
  readonly generation: Readonly<Ref<number>>;
  readonly notices: Readonly<Ref<readonly { readonly key: string }[]>>;
  /** The lock step's dialog while it shows, and the player's answer to it. */
  readonly lock: {
    readonly dialog: Readonly<Ref<{ readonly dialog: { readonly kind: string } } | null>>;
    submit(input: { readonly password: string | null; readonly timeLockMs: number | null }): void;
  };
  readonly rewind: {
    readonly inspecting: Readonly<Ref<boolean>>;
    readonly canRewind: Readonly<Ref<boolean>>;
  };
  loadScriptStorage(): Promise<void>;
  scriptStorageOptions(): PlayerRuntimeSessionOptions;
  prepare(create: PlanStart): void;
  prepareScript(plan: string, create: PlanStart): Promise<void>;
  activate(): void;
  prepareRestore(given: PlayerSession): void;
  reportHostError(error: unknown): void;
  readonly hostError: Readonly<Ref<string | null>>;
  toStartPage(): Promise<void>;
  update(session: PlayerRuntimeSession): void;
  prepareInput(): true | Promise<boolean>;
  reviewSavedDataImport(bundle: {
    readonly scripts: readonly {
      readonly scope: string;
      readonly name: string | null;
      readonly photos: readonly string[];
      readonly entries: readonly {
        readonly key: string;
        readonly value: SerializableRuntimeValue;
      }[];
    }[];
    readonly images: readonly never[];
  }): Promise<ImportReview>;
  importSavedData(review: ImportReview, chosen: ReadonlySet<string>): Promise<void>;
  clearScriptStorage(): Promise<string>;
  readonly bridge: Promise<PlayerBridge>;
  reportHostError(error: unknown): void;
  editSavedData(edit: {
    key: string;
    value: SerializableRuntimeValue;
    expected: SerializableRuntimeValue | undefined;
  }): Promise<{ readonly kind: string }>;
  observe(): Promise<PlayerRuntimeSession | null>;
  /** Moves once a change to the shown route's saved values landed, and at each fresh read (`useSavedValues.ts`). */
  readonly savedDataRevision: Readonly<Ref<number>>;
  readSavedData(): Promise<
    readonly { readonly key: string; readonly value: SerializableRuntimeValue }[]
  >;
  demandCallView(): { release(): void };
  debugExportCandidate(
    details: () => Record<string, never>,
    wanted: AbortSignal,
  ): Promise<{
    readonly session: {
      readonly snapshot: RuntimeSnapshot;
      readonly events: readonly { readonly sequence: number }[];
      readonly transcriptEntries: readonly { readonly text: string }[];
    } | null;
    readonly recording: {
      readonly operations: readonly { readonly kind: string; readonly thrown: string | null }[];
      readonly complete: boolean;
    } | null;
    readonly rewoundWhileDebugging: { restoredSceneTimeMs: number; rewindCount: number } | null;
    readonly editedWhileDebugging: { firstEditSceneTimeMs: number; editCount: number } | null;
    readonly hostError: string | null;
    release(): void;
  }>;
}
export let usePlayerSession: (options: {
  bridge: Promise<PlayerBridge>;
  scriptStorage: ScriptStorageProvider;
  keptSessions?: KeptSessionStore;
  debugRooms?: KeptRoomStore;
}) => RewindHost;
// Import directly from ./host-error-reports.js to avoid registering this module's setup hook.
export { reportsInto } from "./host-error-reports.js";

// The composable's own in-process backend and the client's loss class, from the modules it loads.
let createInProcessBackend: (
  build: {
    readonly commit: null;
    readonly dirty: null;
    readonly mode: null;
    readonly appVersion: null;
  },
  options: { readonly packageBuild: typeof servedBuild },
) => PlayerBridge;
let BridgeLostError: typeof ClientModule.BridgeLostError;
// The diagnostic runs a bridge of that backend holds (`heldRuns`).
export let heldRuns: (bridge: PlayerBridge) => number[];
before(async () => {
  await loadHostFacade();
  const session: Record<string, unknown> = await loadPlayerModule(
    "player/vue/src/session/usePlayerSession.ts",
  );
  const facade: Record<string, unknown> = await loadPlayerModule(
    "tests/helpers/bridge/in-process.ts",
  );
  const client: Record<string, unknown> = await loadPlayerModule("player/engine-bridge/client.ts");
  assert.equal(typeof facade.createInProcessBackend, "function");
  // EVIDENCE: validation: Vite loaded the real source modules; these are the composable's own backend and loss class.
  createInProcessBackend = facade.createInProcessBackend as typeof createInProcessBackend;
  assert.equal(typeof facade.heldRuns, "function");
  // EVIDENCE: validation: as above, its callable facade.
  heldRuns = facade.heldRuns as typeof heldRuns;
  // EVIDENCE: validation: as above.
  BridgeLostError = client.BridgeLostError as typeof BridgeLostError;
  assert.equal(typeof session.usePlayerSession, "function");
  // EVIDENCE: validation: Vite loaded the real source modules and the exports are callable; this is their tested API.
  usePlayerSession = session.usePlayerSession as typeof usePlayerSession;
});

/**
 * An in-process bridge whose connection `lose()` loses as a real loss does: the client rejects everything pending and
 * posts nothing more, and its loss listeners run in the same tick.
 */
function lossyBridge(): { readonly bridge: PlayerBridge; lose(): void } {
  const bridge = createInProcessBackend(
    { commit: null, dirty: null, mode: null, appVersion: null },
    { packageBuild: servedBuild },
  );
  return { bridge, lose: inProcessLoss(bridge, BridgeLostError) };
}

/**
 * Saved data in memory, recording each provider call. It does not keep the Playroom's issue order
 * (`captured-media-persistence.ts`): a `load` during a held `replace` reads the earlier values.
 */
export function memoryStorage() {
  const entries = new Map<string, SerializableRuntimeValue>();
  const calls: string[] = [];
  let replaceHeld: Promise<void> | null = null;
  const provider: HeldValues = {
    scope: "test",
    load: async () => [...entries].map(([key, value]) => ({ key, value })),
    write: async (key, value) => {
      calls.push(`write ${key}`);
      if (value === null) entries.delete(key);
      else entries.set(key, value);
    },
    replace: async (replacement) => {
      calls.push("replace");
      await replaceHeld;
      entries.clear();
      for (const entry of replacement) entries.set(entry.key, entry.value);
    },
    clear: async () => entries.clear(),
  };
  return {
    provider,
    calls,
    saved: () => Object.fromEntries(entries),
    /** Holds every replacement, as a keep's is, until `release` is called. */
    holdReplacements() {
      let release!: () => void;
      replaceHeld = new Promise((resolve) => (release = resolve));
      return () => release();
    },
  };
}

export function createHost(
  context: TestContext,
  provider: ScriptStorageProvider,
  options: {
    readonly keptSessions?: KeptSessionStore;
    readonly debugRooms?: KeptRoomStore;
    /** A bridge of its own whose connection the test can lose (`lose`), as `player-bridge-loss.test.ts` does it. */
    readonly lossy?: boolean;
  } = {},
) {
  // Event targets are the only browser surface these scripts use, besides the audio elements a Start primes while it
  // reads the stored values.
  const values = {
    document: new EventTarget(),
    window: new EventTarget(),
    Audio: class {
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
  context.mock.timers.enable({ apis: ["setTimeout"] });
  const lossy = options.lossy === true ? lossyBridge() : null;
  const scope = effectScope();
  const host = scope.run(() =>
    usePlayerSession({
      bridge: lossy === null ? inProcessBackend() : Promise.resolve(lossy.bridge),
      scriptStorage: provider,
      ...(options.keptSessions && { keptSessions: options.keptSessions }),
      ...(options.debugRooms && { debugRooms: options.debugRooms }),
    }),
  );
  assert.ok(host);
  context.after(() => scope.stop());
  return { host, scope, lose: lossy?.lose };
}

// Lets the host's own tasks run, such as the keep after a publication.
export async function settle(context: TestContext) {
  for (let round = 0; round < 4; round += 1) {
    for (let turn = 0; turn < 5; turn += 1) await nextTick();
    context.mock.timers.tick(0);
  }
  for (let turn = 0; turn < 5; turn += 1) await nextTick();
}

export const script = [
  'save 1 as "k"',
  'let first = askChoice "One", "Two"',
  'save first as "pick"',
  'say "first ${first}", instant',
  'let second = askChoice "Red", "Blue"',
  'save second as "color"',
  'say "second ${second}", instant',
  'let third = askChoice "A", "B"',
  "exit",
].join("\n");

export async function start(context: TestContext, host: RewindHost) {
  await host.loadScriptStorage();
  host.prepare(await sourceStart(host.bridge, script, () => ({ ...host.scriptStorageOptions() })));
  host.activate();
  await untilShown(context, host);
}

/** Settles until the prepared session shows: a Start of a held plan shows once its reply is applied, a few turns after the click. */
export async function untilShown(context: TestContext, host: RewindHost) {
  const before = host.session.value;
  for (let round = 0; round < 20 && host.session.value === before; round += 1)
    await settle(context);
  assert.notEqual(host.session.value, before, "the activation shows its session");
}

// Chooses as the Playroom's interaction does: the session is readied for input first, and only then is input evaluated.
export async function choose(context: TestContext, host: RewindHost, label: string) {
  if (await host.prepareInput()) {
    const session = host.session.value!;
    const foreground = playerRuntimeForeground(session);
    assert.ok(foreground?.kind === "choose", label);
    const option = foreground.options.find((candidate) => candidate.label === label)!;
    host.update(selectPlayerRuntimeChoice(session, option.id)!.session);
  }
  await settle(context);
}

/** Chooses the shown interaction's option `index` as the Playroom does, without waiting for its adoption. */
export function chooseAt(host: RewindHost, index: number): Promise<void> {
  return (async () => {
    if (await host.prepareInput()) {
      const session = host.session.value!;
      const foreground = playerRuntimeForeground(session);
      assert.ok(foreground?.kind === "choose");
      host.update(selectPlayerRuntimeChoice(session, foreground.options[index]!.id)!.session);
    }
  })();
}
