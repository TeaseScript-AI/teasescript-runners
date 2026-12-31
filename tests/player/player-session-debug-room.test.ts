import assert from "node:assert/strict";
import baseTest, { before, type TestContext } from "node:test";
import { effectScope, type EffectScope, type Ref } from "vue";

import {
  activatePlayerRuntimeButton as rawActivatePlayerRuntimeButton,
  type PlayerRuntimeSession,
  type PlayerRuntimeSessionOptions,
} from "../../player/runtime/runtime-adapter.js";
import { compilePlayerProject } from "../../player/runtime/compile-project.js";
import { preparedPlan, type PlanStart } from "../helpers/prepared-plan.js";
import type { PlayerBridge } from "../../player/runtime/player-bridge.js";
import type { BuildIdentity } from "../../player/engine-bridge/protocol.js";
import type { CapturedMediaRepository } from "../../player/media/captured-media.js";
import {
  keptSession,
  memoryKeptRoomStore,
  memoryKeptSessionStore,
  type KeptRoomStore,
  type KeptSessionStore,
} from "../../player/persistence/kept-sessions.js";
import type { ScriptStorageProvider } from "../../player/persistence/script-storage.js";
import type {
  InstructionPlan,
  RuntimeScriptStorageEntrySnapshot,
  SerializableRuntimeValue,
} from "../../src/index.js";
import { FakeMediaRepository } from "../helpers/player/media/fake-media-repository.js";
import { loadPlayerModule } from "../helpers/player-modules.js";
import { loadHostFacade, onHost } from "../helpers/player/host-sessions.js";
import { inProcessBackend } from "../helpers/player/worker-topology.js";
import { servedBuild } from "../helpers/player/build-registry.js";
import type { PackageBuild } from "../../player/engine-bridge/player-ops.js";
import { SAVE_FORMAT } from "../../src/runtime/snapshot/snapshot-format.js";
import { INSTRUCTION_PLAN_VERSION } from "../../src/plan/model.js";
import { wholeDuration } from "../../src/duration.js";
import { skipping } from "../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

// Sessions play their plan's generated build.

// The adapter's functions, also on the sessions the composables' host holds (`helpers/player/host-sessions.ts`).
const activatePlayerRuntimeButton = onHost(rawActivatePlayerRuntimeButton);

// The debug room (DEBUGGER.md "Debug room") through the real Vue session host: Debug on during a normal session goes on
// with a copy in the debug room while the normal session stays as it was; a page opened in the debug room makes it from
// a copy of the script's own saved data and starts with Debug on; Reload session and Reset session start it anew.
interface RoomHost {
  readonly session: Readonly<Ref<PlayerRuntimeSession | null>>;
  readonly activation: Readonly<Ref<"start" | "continue" | null>>;
  readonly outdatedSession: Readonly<Ref<{ readonly message: string } | null>>;
  readonly notices: Readonly<Ref<readonly { readonly key: string }[]>>;
  readonly rooms: {
    readonly current: Readonly<Ref<"normal" | "debug">>;
    readonly debugHasData: Readonly<Ref<boolean>>;
    reloadDebug(): Promise<void>;
    resetDebug(): Promise<void>;
  };
  setDebugMode(enabled: boolean): void;
  readonly bridge: Promise<PlayerBridge>;
  prepareScript(plan: string, create: PlanStart): Promise<void>;
  inputSection<T>(
    work: "inputAnswer",
    body: (
      section: { send<R>(op: string, args: unknown): Promise<R | symbol> },
      observed: PlayerRuntimeSession | null,
    ) => Promise<T>,
  ): Promise<T | null>;
  loadScriptStorage(): Promise<void>;
  scriptStorageOptions(): PlayerRuntimeSessionOptions;
  activate(): Promise<void>;
  update(session: PlayerRuntimeSession): void;
}
let usePlayerSession: (options: {
  bridge?: Promise<PlayerBridge>;
  scriptStorage: ScriptStorageProvider;
  keptSessions: KeptSessionStore;
  debugRooms: KeptRoomStore;
  room?: "normal" | "debug";
  capturedMedia?: { readonly repository: CapturedMediaRepository | null };
}) => RoomHost;
let usePlayerDebug: (
  player: RoomHost,
  initial: { readonly menu: boolean; readonly autoSkip: boolean },
) => { readonly menu: Ref<boolean>; readonly on: Readonly<Ref<boolean>> };

before(async () => {
  await loadHostFacade();
  const module: Record<string, unknown> = await loadPlayerModule(
    "player/vue/src/session/usePlayerSession.ts",
  );
  const debug: Record<string, unknown> = await loadPlayerModule(
    "player/vue/src/debug/usePlayerDebug.ts",
  );
  assert.equal(typeof module.usePlayerSession, "function");
  assert.equal(typeof debug.usePlayerDebug, "function");
  // EVIDENCE: validation: Vite loaded the real source modules and the exports are callable; this is their tested API.
  usePlayerSession = module.usePlayerSession as typeof usePlayerSession;
  // EVIDENCE: validation: as above.
  usePlayerDebug = debug.usePlayerDebug as typeof usePlayerDebug;
});

/** The script's own saved data, in memory. */
function savedData(
  entries: RuntimeScriptStorageEntrySnapshot[],
): ScriptStorageProvider & { entries: RuntimeScriptStorageEntrySnapshot[] } {
  const provider = {
    scope: "test",
    entries,
    load: async () => [...provider.entries],
    write: async (key: string, value: SerializableRuntimeValue) => {
      provider.entries = provider.entries.filter((entry) => entry.key !== key);
      if (value !== null) provider.entries.push({ key, value });
    },
    replace: async (next: readonly RuntimeScriptStorageEntrySnapshot[]) => {
      provider.entries = [...next];
    },
    move: async () => {},
    clear: async () => {
      provider.entries = [];
    },
  };
  return provider;
}

/** Each host's scope, which `close` stops before a reload of the same stores; teardown stops the rest. */
const hostScopes = new WeakMap<RoomHost, EffectScope>();
/** Closes the page of `host`, as a closed or reloaded tab goes. */
const close = (host: RoomHost) => hostScopes.get(host)!.stop();

function mountHost(
  context: TestContext,
  options: {
    readonly own: ScriptStorageProvider;
    readonly kept: KeptSessionStore;
    readonly rooms: KeptRoomStore;
    readonly room?: "normal" | "debug";
    readonly repository?: CapturedMediaRepository;
  },
): RoomHost {
  const scope = effectScope();
  const host = scope.run(() =>
    usePlayerSession({
      bridge: inProcessBackend(),
      scriptStorage: options.own,
      keptSessions: options.kept,
      debugRooms: options.rooms,
      ...(options.room === undefined ? {} : { room: options.room }),
      ...(options.repository === undefined
        ? {}
        : { capturedMedia: { repository: options.repository } }),
    }),
  );
  assert.ok(host);
  context.after(() => scope.stop());
  hostScopes.set(host, scope);
  return host;
}

function stubBrowser(context: TestContext) {
  // Event targets are the only browser surface these scripts use; no media elements are created.
  for (const name of ["document", "window"]) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { configurable: true, value: new EventTarget() });
    context.after(() => {
      if (previous) Object.defineProperty(globalThis, name, previous);
      else Reflect.deleteProperty(globalThis, name);
    });
  }
  // The activating click primes audio elements for the session it starts.
  const previousAudio = Object.getOwnPropertyDescriptor(globalThis, "Audio");
  Object.defineProperty(globalThis, "Audio", {
    configurable: true,
    value: class {
      src = "";
      play = () => Promise.resolve();
      pause() {}
      load() {}
      removeAttribute() {}
    },
  });
  context.after(() => {
    if (previousAudio) Object.defineProperty(globalThis, "Audio", previousAudio);
    else Reflect.deleteProperty(globalThis, "Audio");
  });
  context.mock.timers.enable({ apis: ["setTimeout"] });
}

/** Lets storage work and the writes the host issues in later tasks finish. */
async function settle(context: TestContext) {
  for (let round = 0; round < 10; round++) {
    await new Promise((resolve) => setImmediate(resolve));
    context.mock.timers.tick(0);
  }
}

async function prepare(context: TestContext, host: RoomHost, plan: InstructionPlan) {
  await host.loadScriptStorage();
  const held = await preparedPlan(host.bridge, plan);
  await host.prepareScript(held, {
    plan: held,
    issuer: await host.bridge,
    options: () => host.scriptStorageOptions(),
  });
  await settle(context);
}

async function press(context: TestContext, host: RoomHost) {
  const pressed = activatePlayerRuntimeButton(host.session.value!);
  assert.ok(pressed);
  host.update(pressed.session);
  await settle(context);
}

const said = (session: PlayerRuntimeSession | null | undefined) =>
  session?.transcriptEntries.map((entry) => entry.text) ?? [];

const SCRIPT = compilePlayerProject(
  'say "Hello", instant\nshowButton "Next"\nsave debugMode as "on"\nshowButton "Next"\nsave debugMode as "off"\nexit',
).plan!;

test("while Debug on switches to the debug room, Start waits, and then starts with the debug room's saved data", async (context) => {
  stubBrowser(context);
  const plan = compilePlayerProject(
    'let value = load("value", default: "none")\nsay value, instant\nshowButton "Next"\nexit',
  ).plan!;
  const memory = memoryKeptRoomStore();
  await memory.create("test", [{ key: "value", value: "DEBUG" }], []);
  // The debug room's saved data load slowly, as under storage contention.
  let release = () => {};
  const loaded = new Promise<void>((resolve) => (release = resolve));
  const rooms: KeptRoomStore = {
    ...memory,
    values: (scope) => ({
      ...memory.values(scope),
      load: async () => {
        await loaded;
        return memory.values(scope).load();
      },
    }),
  };
  const host = mountHost(context, {
    own: savedData([{ key: "value", value: "NORMAL" }]),
    kept: memoryKeptSessionStore(),
    rooms,
  });
  await prepare(context, host, plan);
  assert.equal(host.activation.value, "start");

  host.setDebugMode(true);
  assert.equal(host.activation.value, null);
  await host.activate();
  await settle(context);
  assert.equal(host.session.value, null);

  release();
  await settle(context);
  assert.equal(host.rooms.current.value, "debug");
  assert.equal(host.activation.value, "start");
  await host.activate();
  await settle(context);
  assert.deepEqual(said(host.session.value), ["DEBUG"]);
});

test("Debug on during a normal session replaces an earlier debug room with a copy of the script's saved data", async (context) => {
  stubBrowser(context);
  const own = savedData([{ key: "best", value: 3 }]);
  const kept = memoryKeptSessionStore();
  const rooms = memoryKeptRoomStore();
  await rooms.create("test", [{ key: "earlier", value: 1 }], []);
  const host = mountHost(context, { own, kept, rooms });
  await prepare(context, host, SCRIPT);
  await host.activate();
  await settle(context);
  host.setDebugMode(true);
  await settle(context);
  assert.deepEqual(said(host.session.value), ["Hello"], "the shown transcript stays");
  assert.deepEqual(
    await rooms.values("test").load(),
    [{ key: "best", value: 3 }],
    "the room holds the script's own saved data",
  );
});

test("a page opened in the debug room makes it from a copy of the script's own saved data and photos, a duration's fraction made whole (#4130)", async (context) => {
  stubBrowser(context);
  const reference = "captured-media:00000000-0000-4000-8000-000000000000:1";
  const repository = new FakeMediaRepository();
  const data = new Blob([new Uint8Array([1, 2, 3])], { type: "image/png" });
  await repository.add({
    namespace: "test",
    reference,
    kind: "image",
    mimeType: "image/png",
    size: data.size,
    width: 1,
    height: 1,
    data,
  });
  // EVIDENCE: test: a value a host's own provider kept from before #4130, which no session makes, as JSON gives it.
  const pause = JSON.parse('{"kind":"duration","milliseconds":0.6}') as SerializableRuntimeValue;
  const own = savedData([
    { key: "photo", value: reference },
    { key: "pause", value: pause },
  ]);
  const rooms = memoryKeptRoomStore();
  const host = mountHost(context, {
    own,
    kept: memoryKeptSessionStore(),
    rooms,
    room: "debug",
    repository,
  });
  await prepare(context, host, SCRIPT);
  assert.equal(host.rooms.current.value, "debug");
  assert.equal(host.activation.value, "start");
  assert.deepEqual(await rooms.values("test").load(), [
    { key: "photo", value: reference },
    { key: "pause", value: wholeDuration(1) },
  ]);
  assert.deepEqual(
    own.entries[1]?.value,
    { kind: "duration", milliseconds: 0.6 },
    "the provider's own value stays as it was",
  );
  assert.deepEqual(await rooms.media.listReferences("test"), [reference]);
  // Something to delete: the copied saved data.
  assert.equal(host.rooms.debugHasData.value, true);
});

test("the debug room's start page also says why its session cannot continue when its kept plan names another revision", async (context) => {
  stubBrowser(context);
  const rooms = memoryKeptRoomStore();
  const open = async () => {
    const host = mountHost(context, {
      own: savedData([]),
      kept: memoryKeptSessionStore(),
      rooms,
      room: "debug",
    });
    await prepare(context, host, SCRIPT);
    return host;
  };
  const first = await open();
  await first.activate();
  await settle(context);
  close(first);
  const seeded = await rooms.session("test");
  assert.notEqual(seeded, null, "the first page kept its session");
  const kept = keptSession(seeded!)!;
  // A Playroom update: another plan revision (so another plan), as the kept identity and its save both name it.
  const otherPlan = `sha256:${"0".repeat(64)}`;
  const identity = JSON.parse(kept.planJson);
  const save = JSON.parse(kept.snapshotJson);
  save.code.plan = otherPlan;
  await rooms.discardSession("test");
  await rooms.publish("test", {
    ...kept,
    planJson: JSON.stringify({
      ...identity,
      plan: otherPlan,
      planVersion: INSTRUCTION_PLAN_VERSION - 1,
    }),
    snapshotJson: JSON.stringify(save),
    eventsFrom: 0,
    eventsJson: kept.events.map((event) => JSON.stringify(event)),
  });
  const reopened = await open();
  assert.equal(reopened.activation.value, "start");
  assert.match(
    reopened.outdatedSession.value?.message ?? "",
    /^Unsupported instruction-plan revision\./,
  );
});

test("Reload session keeps the debug room's saved data; Reset session deletes them and its photos", async (context) => {
  stubBrowser(context);
  const plan = compilePlayerProject(
    'let runs = load("runs", default: 0) + 1\nsave runs as "runs"\nsay "Run ${runs}", instant\nshowButton "Next"\nexit',
  ).plan!;
  const rooms = memoryKeptRoomStore();
  const host = mountHost(context, {
    own: savedData([]),
    kept: memoryKeptSessionStore(),
    rooms,
    room: "debug",
  });
  await prepare(context, host, plan);
  // A fresh debug room from no saved data has nothing to delete.
  assert.equal(host.rooms.debugHasData.value, false);
  await host.activate();
  await settle(context);
  assert.deepEqual(said(host.session.value), ["Run 1"]);
  assert.equal(host.rooms.debugHasData.value, true);

  await host.rooms.reloadDebug();
  await settle(context);
  assert.deepEqual(said(host.session.value), ["Run 2"]);
  await host.rooms.resetDebug();
  await settle(context);
  assert.deepEqual(said(host.session.value), ["Run 1"]);
  assert.deepEqual(await rooms.values("test").load(), [{ key: "runs", value: 1 }]);
});

test("a debug session that cannot be kept leaves no earlier one for a reload, and the debug room keeps its saved data and photos", async (context) => {
  stubBrowser(context);
  const plan = compilePlayerProject(
    'say "Short", instant\nshowButton "Count"\nlet xs = (1..=5000).toList()\nsay "Long", instant\nshowButton "Shrink"\nxs = [1]\nsay "Short again", instant\nshowButton "Done"\nexit',
  ).plan!;
  const reference = "captured-media:00000000-0000-4000-8000-000000000000:1";
  const data = new Blob([new Uint8Array([1, 2, 3])], { type: "image/png" });
  const memory = memoryKeptRoomStore();
  await memory.create(
    "test",
    [{ key: "photo", value: reference }],
    [
      {
        namespace: "test",
        reference,
        kind: "image",
        mimeType: "image/png",
        size: data.size,
        width: 1,
        height: 1,
        data,
      },
    ],
  );
  let full = false;
  const rooms: KeptRoomStore = {
    ...memory,
    publish: async (scope, update) => {
      if (full) throw new DOMException("The quota is exceeded.", "QuotaExceededError");
      return memory.publish(scope, update);
    },
  };
  const host = mountHost(context, {
    own: savedData([]),
    kept: memoryKeptSessionStore(),
    rooms,
    room: "debug",
  });
  const unchanged = async () => {
    assert.deepEqual(await rooms.values("test").load(), [{ key: "photo", value: reference }]);
    assert.deepEqual(await rooms.media.listReferences("test"), [reference]);
  };
  const notKept = () => host.notices.value.some((notice) => notice.key === "session-not-kept");
  await prepare(context, host, plan);
  await host.activate();
  await settle(context);
  assert.notEqual(await rooms.session("test"), null);

  // V8 cannot write a state as JSON longer than a text can be; a list of 5,000 stands for such a list.
  const ownKeys = Reflect.ownKeys;
  context.mock.method(Reflect, "ownKeys", (target: Parameters<typeof Reflect.ownKeys>[0]) => {
    if (Array.isArray(target) && target.length > 1_000)
      throw new RangeError("Too many properties to enumerate");
    return ownKeys(target);
  });
  const stringify = JSON.stringify;
  context.mock.method(JSON, "stringify", (...args: Parameters<typeof JSON.stringify>) => {
    const json = stringify(...args);
    if (
      typeof args[0] === "object" &&
      args[0] !== null &&
      "format" in args[0] &&
      args[0].format === SAVE_FORMAT &&
      json.length > 20_000
    )
      throw new RangeError("Invalid string length");
    return json;
  });
  await press(context, host);
  assert.equal(said(host.session.value).at(-1), "Long");
  // The point kept before would go on from before the list as if it were now, so it goes, and a notice says so.
  assert.equal(await rooms.session("test"), null);
  assert.ok(notKept());
  await unchanged();
  await press(context, host);
  assert.equal(said(host.session.value).at(-1), "Short again");
  assert.notEqual(await rooms.session("test"), null);
  assert.ok(!notKept());
  context.mock.restoreAll();

  // A new session that cannot be kept leaves none for a reload either, not the one Reload deleted.
  full = true;
  await host.rooms.reloadDebug();
  await settle(context);
  assert.deepEqual(said(host.session.value), ["Short"]);
  assert.equal(await rooms.session("test"), null);
  await unchanged();
});

test("Debug off in the debug room only stops the script reading Debug as on", async (context) => {
  stubBrowser(context);
  const own = savedData([]);
  const rooms = memoryKeptRoomStore();
  const host = mountHost(context, { own, kept: memoryKeptSessionStore(), rooms });
  await prepare(context, host, SCRIPT);
  await host.activate();
  await settle(context);
  host.setDebugMode(true);
  await settle(context);
  await press(context, host);
  host.setDebugMode(false);
  await settle(context);
  assert.equal(host.rooms.current.value, "debug");
  assert.equal(host.session.value?.state.debugMode, false);
  await press(context, host);
  assert.deepEqual(await rooms.values("test").load(), [
    { key: "on", value: true },
    { key: "off", value: false },
  ]);
  assert.deepEqual(own.entries, []);
});

test("Debug turned on while an ended normal session is being kept keeps it in the normal room and leaves the debug room's session", async (context) => {
  for (const name of ["document", "window"]) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, name);
    const value = Object.assign(new EventTarget(), { visibilityState: "visible" });
    Object.defineProperty(globalThis, name, { configurable: true, value });
    context.after(() => {
      if (previous) Object.defineProperty(globalThis, name, previous);
      else Reflect.deleteProperty(globalThis, name);
    });
  }
  const previousAudio = Object.getOwnPropertyDescriptor(globalThis, "Audio");
  Object.defineProperty(globalThis, "Audio", {
    configurable: true,
    value: class {
      src = "";
      play = () => Promise.resolve();
      pause() {}
      load() {}
      removeAttribute() {}
    },
  });
  context.after(() => {
    if (previousAudio) Object.defineProperty(globalThis, "Audio", previousAudio);
    else Reflect.deleteProperty(globalThis, "Audio");
  });
  const facade: Record<string, unknown> = await loadPlayerModule(
    "tests/helpers/bridge/in-process.ts",
  );
  // EVIDENCE: validation: the bundle facade's backend factory, which the composable's sessions run on.
  const backend = facade.createInProcessBackend as (
    build: BuildIdentity,
    options: {
      readonly delayMs?: number;
      readonly packageBuild?: (id: string) => Promise<PackageBuild>;
    },
  ) => PlayerBridge;
  const build = { commit: null, dirty: null, mode: null, appVersion: null };
  const rooms = memoryKeptRoomStore();
  const kept = memoryKeptSessionStore();
  const plan = compilePlayerProject('showButton "Go"\nexit').plan!;
  const tasks = () => new Promise((resolve) => setTimeout(resolve, 5));
  async function until(condition: () => Promise<boolean> | boolean, message: string) {
    for (let turn = 0; !(await condition()); turn++) {
      assert.ok(turn < 200, message);
      await tasks();
    }
  }
  /** A page in `room` whose replies arrive after `delayMs`, with the plan's Start prepared by its token. */
  async function page(room: "normal" | "debug", delayMs: number) {
    const bridge = backend(build, { delayMs, packageBuild: servedBuild });
    const scope = effectScope();
    const host = scope.run(() =>
      usePlayerSession({
        bridge: Promise.resolve(bridge),
        scriptStorage: savedData([]),
        keptSessions: kept,
        debugRooms: rooms,
        room,
      }),
    )!;
    context.after(() => scope.stop());
    await host.loadScriptStorage();
    const token = await preparedPlan(host.bridge, plan);
    await host.prepareScript(token, {
      plan: token,
      issuer: await host.bridge,
      options: () => host.scriptStorageOptions(),
    });
    return { bridge, host, scope };
  }
  // The debug room keeps a session waiting at its button.
  const debug = await page("debug", 0);
  await debug.host.activate();
  await until(async () => (await rooms.session("test")) !== null, "the debug session was not kept");
  const debugBefore = await rooms.session("test");
  debug.scope.stop();
  // The normal session ends; Debug turns on while its end is being captured.
  const normal = await page("normal", 50);
  await normal.host.activate();
  await until(async () => (await kept.session("test")) !== null, "the normal session was not kept");
  let captured!: () => void;
  const capturing = new Promise<void>((resolve) => (captured = resolve));
  const request = normal.bridge.client.request.bind(normal.bridge.client);
  context.mock.method(normal.bridge.client, "request", (...args: Parameters<typeof request>) => {
    const sent = request(...args);
    if (args[0] === "captureKeep") captured();
    return sent;
  });
  await normal.host.inputSection("inputAnswer", async (input, observed) => {
    const shown = observed?.state.foregroundAction ?? null;
    assert.ok(shown !== null && "actionId" in shown);
    await input.send("activateButton", { actionId: shown.actionId, input: null });
  });
  assert.equal(normal.host.session.value?.state.status, "halted");
  await capturing;
  normal.host.setDebugMode(true);
  await until(
    () => normal.host.rooms.current.value === "debug",
    "the page did not open the debug room",
  );
  for (let turn = 0; turn < 40; turn++) await tasks();
  assert.deepEqual(await rooms.session("test"), debugBefore, "the debug room's session stays");
  const normalAfter = await kept.session("test");
  assert.ok(normalAfter !== null);
  assert.equal(
    keptSession(normalAfter)?.events.at(-1)?.kind,
    "exit",
    "the normal room keeps the end",
  );
});
