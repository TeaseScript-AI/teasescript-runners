import "../helpers/player/animation-frames.js";
import assert from "node:assert/strict";
import test, { before, type TestContext } from "node:test";
import { effectScope, type Ref } from "vue";

import {
  memoryKeptRoomStore,
  memoryKeptSessionStore,
  type KeptRoomStore,
  type KeptSessionStore,
} from "../../player/persistence/kept-sessions.js";
import { isRecord } from "../../player/engine-bridge/argument-checks.js";
import type { DebugView, DebugViewRequest } from "../../player/debug/debug-view.js";
import type { ScriptStorageProvider } from "../../player/persistence/script-storage.js";
import type { PlayerBridge } from "../../player/runtime/player-bridge.js";
import type { PlayerRuntimeSessionOptions } from "../../player/runtime/runtime-adapter.js";
import type { PlayerSession } from "../../player/runtime/runtime-view.js";
import { loadPlayerModule } from "../helpers/player-modules.js";
import type { PlanStart } from "../helpers/prepared-plan.js";
import { generatedBuildOf, preparedBuild } from "../helpers/player/generated-builds.js";
import { memoryStorage } from "../helpers/player/storage-host.js";
import {
  admittedForGenerated,
  inProcessBackend,
  loadTopology,
  until,
} from "../helpers/player/worker-topology.js";

/*
 * The Debug room on a page that offers Debug, over a session of generated code (#3027, docs/DEBUGGER.md "Playroom
 * Debug"): what the real composables post to the engine's host, and the live Variables read with the trace off.
 */

interface RoomHost {
  readonly session: Readonly<Ref<PlayerSession | null>>;
  readonly hostError: Readonly<Ref<string | null>>;
  readonly activation: Readonly<Ref<"start" | "continue" | null>>;
  readonly rooms: { readonly current: Readonly<Ref<"normal" | "debug">> };
  loadScriptStorage(): Promise<void>;
  prepareScript(plan: string, create: PlanStart): Promise<void>;
  scriptStorageOptions(): PlayerRuntimeSessionOptions;
  activate(): Promise<void>;
  editSavedData(edit: {
    readonly key: string;
    readonly expected: unknown;
    readonly value: unknown;
  }): Promise<{ readonly kind: string; readonly live?: boolean }>;
  demandCallView(): { release(): void };
  debugView(
    request: DebugViewRequest,
    issuer?: PlayerSession["lineage"] | null,
  ): Promise<DebugView | null>;
  reportHostError(error: unknown): void;
}
interface RoomDebug {
  readonly menu: Ref<boolean>;
  readonly active: Ref<boolean>;
  readonly time: Readonly<Ref<{ skip(): Promise<void> } | null>>;
}
let usePlayerSession: (options: {
  readonly bridge: Promise<PlayerBridge>;
  readonly scriptStorage?: ScriptStorageProvider;
  readonly keptSessions?: KeptSessionStore;
  readonly debugRooms?: KeptRoomStore;
  readonly room?: "normal" | "debug";
}) => RoomHost;
let usePlayerDebug: (
  player: RoomHost,
  initial: { readonly menu: boolean; readonly autoSkip: boolean },
) => RoomDebug;

before(async () => {
  const module = await loadPlayerModule("player/vue/src/session/usePlayerSession.ts");
  assert.equal(typeof module.usePlayerSession, "function");
  // EVIDENCE: validation: Vite loaded the real source module and the export is callable; this is its host API.
  usePlayerSession = module.usePlayerSession as typeof usePlayerSession;
  const debug = await loadPlayerModule("player/vue/src/debug/usePlayerDebug.ts");
  assert.equal(typeof debug.usePlayerDebug, "function");
  // EVIDENCE: validation: as above; the Playroom's Debug feature, whose switches the tests turn.
  usePlayerDebug = debug.usePlayerDebug as typeof usePlayerDebug;
  await loadTopology();
});

// Waits at its first wait with one variable; the saved `fail` decides whether the second part fails in `crash`.
const BUILD = generatedBuildOf(`let live = 7
say "First wait", instant
wait 60 s
if (load("fail", default: false)) {
    crash()
}
say "Second wait", instant
wait 60 s
exit

function crash {
    let local = 9
    let zero = dynamic(0)
    let result = local / zero
}

function dynamic(value) {
    return value
}`);

/** The Variables tab's request without a trace: the live variables only. */
const LIVE: DebugViewRequest = {
  messages: null,
  selected: null,
  variables: { filter: "", pages: {} },
  image: false,
  trees: {},
};

/** The browser surface the composables use: a page that can be hidden, and audio that never loads. */
function browser(context: TestContext) {
  const document = Object.assign(new EventTarget(), { visibilityState: "visible" });
  const surface = {
    document,
    window: new EventTarget(),
    Audio: class extends EventTarget {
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
    /** Hides the page, which keeps its session; then shows it again. */
    hideAndShow() {
      document.visibilityState = "hidden";
      document.dispatchEvent(new Event("visibilitychange"));
      document.visibilityState = "visible";
    },
  };
}

/** A script's own storage and its debug room's and kept sessions' stores, in memory, saving `fail` as `false`. */
function stores() {
  return {
    scriptStorage: memoryStorage({ fail: false }).provider,
    keptSessions: memoryKeptSessionStore(),
    debugRooms: memoryKeptRoomStore(),
  };
}
/** `memoryStorage`'s scope, the debug room's. */
const SCOPE = "test";

/** One message the page posted to its engine host: its op and the session it names. */
interface Posted {
  readonly op: string;
  readonly session: unknown;
}

/**
 * A page of the composables on its own in-process host, which serves `BUILD`, with the script prepared and its Start or
 * Continue on the start page; every message the page posts is in `posted`. The host's reply to the first request of op
 * `hold` waits until `held.deliver()`, and the page is returned before its preparation, in `prepared`, settles.
 */
async function page(
  context: TestContext,
  repositories: ReturnType<typeof stores> | null,
  room: "normal" | "debug" = "normal",
  menu = false,
  hold: string | null = null,
) {
  const posted: Posted[] = [];
  let heldId: unknown = undefined;
  let heldSession: unknown = null;
  let deliver: (() => void) | null = null;
  const held = {
    /** The session the held reply names, once it arrived. */
    session: () => heldSession,
    arrived: () => deliver !== null,
    deliver: () => deliver?.(),
  };
  const bridge = await inProcessBackend({
    packageBuild: async () => BUILD,
    wrapPort: (port) => ({
      ...port,
      post: (message) => {
        if (typeof message === "object" && message !== null && "op" in message) {
          const args = "args" in message ? message.args : null;
          // A `halt` names its session beside its arguments, a read inside them.
          const named = "session" in message ? message.session : undefined;
          const session =
            named ??
            (typeof args === "object" && args !== null && "session" in args ? args.session : null);
          posted.push({ op: String(message.op), session });
          if (message.op === hold && heldId === undefined && "id" in message) heldId = message.id;
        }
        port.post(message);
      },
      listen: (listener) =>
        port.listen((data) => {
          if (
            heldId !== undefined &&
            isRecord(data) &&
            data.kind === "reply" &&
            data.id === heldId
          ) {
            heldSession = data.session;
            deliver = () => listener(data);
            return;
          }
          listener(data);
        }),
    }),
  });
  context.after(() => bridge.client.terminate());
  const scope = effectScope();
  context.after(() => scope.stop());
  const player = scope.run(() =>
    usePlayerSession({ bridge: Promise.resolve(bridge), ...repositories, room }),
  )!;
  const debug = scope.run(() => usePlayerDebug(player, { menu, autoSkip: false }))!;
  const plan = await preparedBuild(bridge, BUILD);
  await player.loadScriptStorage();
  const prepared = player.prepareScript(plan, {
    plan,
    issuer: bridge,
    options: () => ({ ...player.scriptStorageOptions(), wallClockMs: 0 }),
  });
  if (hold === null) await prepared;
  return { player, debug, posted, scope, held, prepared };
}

/** The live variables a view shows, as name and value, in its groups' order. */
const live = (view: DebugView | null) =>
  view?.variables?.flatMap((group) => group.variables.map((row) => [row.name, row.value])) ?? null;

/** The posted ops outside what the engine's host admits for a session of generated code. */
const refused = (posted: readonly Posted[]) =>
  [...new Set(posted.map(({ op }) => op))].filter((op) => !admittedForGenerated(op));

/**
 * Waits on the host for `check`, and fails at once, naming it, on a posted op the host does not admit: its refusal stops
 * the session, on which the wait would only time out.
 */
const admittedUntil = (posted: readonly Posted[], check: () => boolean, label: string) =>
  until(
    () => {
      assert.deepEqual(refused(posted), [], `posted before: ${label}`);
      return check();
    },
    label,
    "host",
  );

test("Debug on over a session of generated code, from Start through the debug room, a storage edit, a Continue on a fresh page and Skip event to a script error, posts only what the engine's host admits for it, and Variables shows its live values with the trace off", async (context) => {
  const surface = browser(context);
  const repositories = stores();
  const first = await page(context, repositories);
  await first.player.activate();
  await admittedUntil(
    first.posted,
    () => first.player.session.value?.state.status === "waiting",
    "Start waits",
  );
  // Debug on in the normal room goes on in the debug room, as a copy.
  first.debug.menu.value = true;
  await admittedUntil(
    first.posted,
    () =>
      first.player.rooms.current.value === "debug" &&
      first.player.session.value?.state.debugMode === true,
    "Debug on in the debug room",
  );
  assert.deepEqual(live(await first.player.debugView(LIVE)), [["live", "7"]]);
  first.debug.active.value = false;
  await admittedUntil(
    first.posted,
    () => first.player.session.value?.state.debugMode === false,
    "Debug off",
  );
  first.debug.active.value = true;
  await admittedUntil(
    first.posted,
    () => first.player.session.value?.state.debugMode === true,
    "Debug on",
  );
  assert.deepEqual(
    await first.player.editSavedData({ key: "fail", expected: false, value: true }),
    { kind: "saved", live: true },
  );
  surface.hideAndShow();
  let kept = false;
  await admittedUntil(
    first.posted,
    () => {
      void repositories.debugRooms.read(SCOPE).then((room) => (kept = room?.session === true));
      return kept;
    },
    "the debug room keeps its session",
  );

  // A fresh page of the debug room's address continues its session, with Debug on from the start.
  const second = await page(context, repositories, "debug");
  assert.equal(second.debug.menu.value, true);
  assert.equal(second.player.activation.value, "continue");
  await second.player.activate();
  await admittedUntil(
    second.posted,
    () => second.player.session.value?.state.status === "waiting",
    "Continue waits",
  );
  assert.equal(second.player.session.value!.state.debugMode, true);
  await second.debug.time.value!.skip();
  await admittedUntil(
    second.posted,
    () => second.player.session.value?.state.status === "failed",
    "the script fails",
  );
  assert.equal(second.player.session.value!.state.failure?.code, "TSR036");
  const asked = second.posted.length;
  const calls = second.player.demandCallView();
  await admittedUntil(
    second.posted,
    () => second.posted.slice(asked).some(({ op }) => op === "viewCalls"),
    "the call view is asked",
  );
  calls.release();
  assert.deepEqual(live(await second.player.debugView(LIVE)), [
    ["live", "7"],
    ["local", "9"],
    ["zero", "0"],
  ]);

  const posted = [...first.posted, ...second.posted];
  assert.deepEqual(refused(posted), []);
  const ops = new Set(posted.map(({ op }) => op));
  for (const op of [
    "setDebugMode",
    "applyStorageEdit",
    "restoreKept",
    "continue",
    "stepTime",
    "viewCalls",
    "debugView",
  ])
    assert.ok(ops.has(op), `${op} was posted`);
  assert.equal(first.player.hostError.value, null);
  assert.equal(second.player.hostError.value, null);
});

test("the Debug menu turned on while a kept session's restore is answered releases the restored session, which the engine's host admits for every session, and stops nothing", async (context) => {
  const surface = browser(context);
  const repositories = stores();
  const first = await page(context, repositories);
  await first.player.activate();
  await admittedUntil(
    first.posted,
    () => first.player.session.value?.state.status === "waiting",
    "Start waits",
  );
  surface.hideAndShow();
  let kept = false;
  await admittedUntil(
    first.posted,
    () => {
      void repositories.keptSessions.session(SCOPE).then((stored) => (kept = stored !== null));
      return kept;
    },
    "the normal room keeps its session",
  );

  // A fresh page's preparation restores it; the menu turns on, and play goes to the debug room, before the restore's
  // reply arrives.
  const second = await page(context, repositories, "normal", false, "restoreKept");
  await admittedUntil(second.posted, second.held.arrived, "the restore is answered");
  second.debug.menu.value = true;
  await admittedUntil(
    second.posted,
    () => second.player.rooms.current.value === "debug",
    "the debug room",
  );
  second.held.deliver();
  await second.prepared;
  assert.equal(second.player.activation.value, "start");
  // Released by the stale preparation as it ends, not later by the bridge's finalizer of a dropped store.
  assert.deepEqual(refused(second.posted), []);
  assert.deepEqual(
    second.posted.filter(({ op }) => op === "release"),
    [{ op: "release", session: second.held.session() }],
  );
  assert.equal(second.player.hostError.value, null);
});

test("Debug on over a session of generated code without saved data: Skip event to its end, where Variables still shows its live values with the trace off", async (context) => {
  browser(context);
  const { player, debug, posted } = await page(context, null, "normal", true);
  await player.activate();
  await admittedUntil(posted, () => player.session.value?.state.debugMode === true, "Debug on");
  await admittedUntil(
    posted,
    () => player.session.value?.state.status === "waiting",
    "the first wait",
  );
  await debug.time.value!.skip();
  await admittedUntil(
    posted,
    () =>
      player.session.value?.transcriptEntries.some(({ text }) => text === "Second wait") ?? false,
    "the second wait",
  );
  await debug.time.value!.skip();
  await admittedUntil(posted, () => player.session.value?.state.status === "halted", "the end");
  assert.deepEqual(live(await player.debugView(LIVE)), [["live", "7"]]);
  assert.deepEqual(refused(posted), []);
  assert.equal(player.hostError.value, null);
});

// With Debug off the same stop is `player-stop-ownership.test.ts`'s while a session begins, and
// `player-session-stop.test.ts`'s on a settled session, its refused failure capture included.
test("a Playroom exception on a session of generated code with Debug on stops it as it does with Debug off: the halt, then the failure recording's capture, both of that session", async (context) => {
  browser(context);
  const { player, posted } = await page(context, null, "normal", true);
  await player.activate();
  await until(() => player.session.value?.state.status === "waiting", "Start waits", "host");
  assert.equal(player.session.value!.state.debugMode, true);
  const stopped = player.session.value!.id;
  const from = posted.length;
  player.reportHostError(new TypeError("the Playroom's own"));
  await until(
    () => posted.slice(from).some(({ op }) => op === "captureRecording"),
    "the failure recording's capture",
    "host",
  );
  assert.deepEqual(
    posted.slice(from).filter(({ op }) => op === "halt" || op === "captureRecording"),
    [
      { op: "halt", session: stopped },
      { op: "captureRecording", session: stopped },
    ],
  );
  // Apart from the capture above, the stop posts nothing the host does not admit.
  assert.deepEqual(
    refused(posted.slice(from)).filter((op) => op !== "captureRecording"),
    [],
  );
  assert.equal(player.hostError.value, "TypeError");
});
