/*
 * The session storage tests' shared host (`player-session-storage`, `player-storage-startup`, `player-storage-debug-edits`):
 * the real composable on a session host whose storage a test holds, and the stores and reads the families share.
 */

import "./animation-frames.js";
import assert from "node:assert/strict";
import { before, type TestContext } from "node:test";
import { effectScope, type Ref } from "vue";
import {
  type PlayerEvent,
  type PlayerRuntimeSessionOptions,
} from "../../../player/runtime/runtime-adapter.js";
import type { ScriptStorageProvider } from "../../../player/persistence/script-storage.js";
import type { KeptSessionStore } from "../../../player/persistence/kept-sessions.js";
import type {
  RuntimeScriptStorageEntrySnapshot,
  SerializableRuntimeValue,
} from "../../../src/index.js";
import type { TemporalContext } from "../../../src/temporal.js";
import { loadPlayerModule } from "../player-modules.js";
import { loadHostFacade } from "./host-sessions.js";
import { type HeldValues, keptBeside } from "./kept-beside.js";
import { sourceStart, type PlanStart } from "../prepared-plan.js";
import type { PlayerSession } from "../../../player/runtime/runtime-view.js";
import type { PlayerBridge } from "../../../player/runtime/player-bridge.js";
import { inProcessBackend } from "./worker-topology.js";

// Load the real Vue composable through the existing build tool: its browser-source imports use Vite resolution.
interface StorageHost {
  readonly bridge: Promise<PlayerBridge>;
  readonly session: Readonly<Ref<PlayerSession | null>>;
  readonly canClearScriptStorage: Readonly<Ref<boolean>>;
  readonly savedDataUnread: Readonly<Ref<boolean>>;
  readonly activation: Readonly<Ref<"start" | "continue" | null>>;
  readonly notices: Readonly<Ref<readonly { readonly key: string; readonly level: string }[]>>;
  clearScriptStorage(): Promise<string>;
  observe(): Promise<PlayerSession | null>;
  publishNotice(notice: {
    readonly key: string;
    readonly level: "info" | "warning" | "error";
    readonly message: string;
    readonly dismissible?: boolean;
  }): void;
  dismissNotice(key: string): void;
  withdrawNotice(key: string): void;
  loadScriptStorage(): Promise<void>;
  scriptStorageOptions(): PlayerRuntimeSessionOptions;
  prepare(create: PlanStart): void;
  prepareScript(plan: string, create: PlanStart): Promise<void>;
  toStartPage(): Promise<void>;
  prepareRestore(restored: PlayerSession): void;
  activate(): Promise<void>;
  update(session: PlayerSession): void;
  temporalCapture(): { temporalContext: TemporalContext; wallClockMs: number };
  editSavedData(edit: {
    key: string;
    value: SerializableRuntimeValue;
    expected: SerializableRuntimeValue | undefined;
  }): Promise<
    { kind: "saved" } | { kind: "busy" } | { kind: "changed" } | { kind: "failed"; message: string }
  >;
  readSavedData(how?: { asNow?: boolean }): Promise<readonly RuntimeScriptStorageEntrySnapshot[]>;
  savedScripts(): Promise<
    readonly {
      readonly script: { readonly entries: readonly RuntimeScriptStorageEntrySnapshot[] };
    }[]
  >;
  reportHostError(error: unknown): void;
  readonly debugEdits: Readonly<Ref<{ firstEditSceneTimeMs: number; editCount: number } | null>>;
}
let usePlayerSession: (options: {
  readonly bridge: Promise<PlayerBridge>;
  scriptStorage: ScriptStorageProvider;
  keptSessions: KeptSessionStore;
  temporalContext?: () => TemporalContext;
}) => StorageHost;

before(async () => {
  await loadHostFacade();
  const module: Record<string, unknown> = await loadPlayerModule(
    "player/vue/src/session/usePlayerSession.ts",
  );
  assert.equal(typeof module.usePlayerSession, "function");
  // EVIDENCE: validation: Vite loaded the real source module and the export is callable; this is its tested host API.
  usePlayerSession = module.usePlayerSession as typeof usePlayerSession;
});

/** The microtasks in which a storage write's acknowledgement reaches the host and its publication applies. */
export async function acknowledged() {
  for (let turn = 0; turn < 10; turn += 1) await Promise.resolve();
}

export function deferred() {
  let resolve!: () => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<void>((accept, fail) => {
    resolve = accept;
    reject = fail;
  });
  return { promise, resolve, reject };
}

export function createHost(
  context: TestContext,
  provider: HeldValues,
  temporalContext?: () => TemporalContext,
  keptSessions = keptBeside(provider),
) {
  // Event targets are the only browser surface these storage-only scripts use, besides the audio elements a Start
  // primes while it reads the stored values.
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
  context.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  const scope = effectScope();
  const host = scope.run(() =>
    usePlayerSession({
      bridge: inProcessBackend(),
      scriptStorage: provider,
      keptSessions,
      ...(temporalContext === undefined ? {} : { temporalContext }),
    }),
  );
  assert.ok(host);
  context.after(() => scope.stop());
  return { host, scope };
}

/** Lets the host's requests, their replies and the keeps they lead to run. */
export async function settled() {
  for (let turn = 0; turn < 20; turn += 1) await new Promise((resolve) => setImmediate(resolve));
}

export async function start(host: StorageHost, source: string) {
  const create = await sourceStart(host.bridge, source, () => host.scriptStorageOptions());
  await host.prepareScript(create.plan, create);
  assert.equal(host.activation.value, "start");
  await host.activate();
  assert.ok(host.session.value);
  return host.session.value;
}

/**
 * Script storage in memory, as the browser provider keeps it; `writing` may hold or fail a write, and `replacing` a
 * replacement of every value, as a keep's is (`keptBeside`).
 */
export function memoryStorage(
  initial: Record<string, SerializableRuntimeValue>,
  writing: (key: string, value: SerializableRuntimeValue) => Promise<void> = async () => {},
  loading: () => Promise<void> = async () => {},
  replacing: () => Promise<void> = async () => {},
) {
  const entries = new Map(Object.entries(initial));
  const writes: [string, SerializableRuntimeValue][] = [];
  const provider: HeldValues = {
    scope: "test",
    load: async () => {
      await loading();
      return [...entries].map(([key, value]) => ({ key, value }));
    },
    write: async (key, value) => {
      writes.push([key, value]);
      await writing(key, value);
      if (value === null) entries.delete(key);
      else entries.set(key, value);
    },
    replace: async (next) => {
      await replacing();
      entries.clear();
      for (const { key, value } of next) entries.set(key, value);
    },
    clear: async () => entries.clear(),
  };
  return { provider, entries, writes };
}

export function said(session: PlayerSession | null): string[] {
  return (session?.events ?? []).flatMap((event: PlayerEvent) =>
    event.kind === "say" ? [event.text] : [],
  );
}
