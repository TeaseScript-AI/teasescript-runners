import assert from "node:assert/strict";
import baseTest, { before, type TestContext } from "node:test";
import { effectScope, watch, type Ref } from "vue";

import { compilePlayerProject } from "../../player/runtime/compile-project.js";
import type * as InProcess from "../helpers/bridge/in-process.js";
import { servedBuild } from "../helpers/player/build-registry.js";
import type * as RuntimeAdapter from "../../player/runtime/runtime-adapter.js";
import { startBridgeHost, type HostSession } from "../../player/engine-bridge/worker-host.js";
import { BRIDGE_VERSION } from "../../player/engine-bridge/protocol.js";
import type { PlayerBridge } from "../../player/runtime/player-bridge.js";
import type { ScriptStorageProvider } from "../../player/persistence/script-storage.js";
import type { PlayerRuntimeSessionOptions } from "../../player/runtime/runtime-adapter.js";
import type * as RuntimeView from "../../player/runtime/runtime-view.js";
import type { PlayerSession } from "../../player/runtime/runtime-view.js";
import { DEFAULT_TEMPORAL_CONTEXT, type TemporalContext } from "../../src/temporal.js";
import { clockTicket } from "../helpers/clock-ticket.js";
import { loadPlayerModule } from "../helpers/player-modules.js";
import {
  preparedPlan,
  preparedSource,
  scriptSource,
  sourceStart,
  type PlanStart,
} from "../helpers/prepared-plan.js";
import { isRecord } from "../../player/engine-bridge/argument-checks.js";
import { decodeMessage } from "../../player/engine-bridge/transport.js";
import { deliveryOwner } from "../../player/engine-bridge/delivery.js";
import { PageRecorder } from "../../player/persistence/debug-recording/page-recorder.js";
import { hostIntroducedBuild, loadHostFacade } from "../helpers/player/host-sessions.js";
import { reportsInto } from "../helpers/player/rewind-host.js";
import { keptState } from "../helpers/player/state-values.js";
import { holdClocks } from "../helpers/player/page-clocks.js";
import { skipping } from "../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

/** Ends the capture `reportsInto` began, at the check of what it captured, so that a later host error prints again. */
function endCapture() {
  // EVIDENCE: fixture: `reportsInto` replaced `console.error` by a mock of the test's context, a proxy whose `mock` a read finds but `in` does not.
  const capture: unknown = (console.error as { readonly mock?: unknown }).mock;
  assert.ok(
    typeof capture === "object" &&
      capture !== null &&
      "restore" in capture &&
      typeof capture.restore === "function",
    "the capture reportsInto began",
  );
  capture.restore();
}

/*
 * At a Playroom error stop, what is shown is what the host ran, which its store and the host hold, and nothing shows
 * after the stop line. An activation a later one replaced, whether queued in the host or with a reply in transit,
 * does not touch the replacement's run.
 */

interface StopHost {
  readonly session: Readonly<Ref<PlayerSession | null>>;
  readonly hostError: Readonly<Ref<string | null>>;
  readonly stopped: Readonly<Ref<boolean>>;
  readonly bridge: Promise<PlayerBridge>;
  prepare(create: PlanStart): void;
  prepareRestore(restored: PlayerSession): void;
  activate(): Promise<void>;
  temporalCapture(): PlayerRuntimeSessionOptions;
  setDebugMode(enabled: boolean): void;
  reportHostError(error: unknown): void;
  observe(): Promise<{ readonly id: string } | null>;
  update(next: PlayerSession): void;
  publishJump(next: PlayerSession): void;
}
let usePlayerSession: (options: {
  readonly bridge: Promise<PlayerBridge>;
  readonly resolveAsset?: (path: string) => string | null;
  readonly temporalContext?: () => TemporalContext;
  readonly scriptStorage?: ScriptStorageProvider;
  readonly capabilities?: { readonly camera: boolean };
  readonly recorder?: PageRecorder;
}) => StopHost;
let facade: typeof InProcess;
let adapter: typeof RuntimeAdapter;
let view: typeof RuntimeView;

before(async () => {
  await loadHostFacade();
  const module = await loadPlayerModule("player/vue/src/session/usePlayerSession.ts");
  assert.equal(typeof module.usePlayerSession, "function");
  // EVIDENCE: validation: Vite loaded the real source module and the export is callable; this is its host API.
  usePlayerSession = module.usePlayerSession as typeof usePlayerSession;
  // EVIDENCE: validation: the bundle the composable runs in, whose facade reaches its sessions.
  facade = (await loadPlayerModule("tests/helpers/bridge/in-process.ts")) as typeof facade;
  // EVIDENCE: validation: the bundle's adapter, whose sessions the facade's host holds.
  adapter = (await loadPlayerModule("player/runtime/runtime-adapter.ts")) as typeof adapter;
  // EVIDENCE: validation: the bundle's session view module, from the same module graph.
  view = (await loadPlayerModule("player/runtime/runtime-view.ts")) as typeof view;
});

const BUILD = { commit: null, dirty: null, mode: null, appVersion: null };

/** A recorder in memory that also hands each session the Playroom witnesses to `seen`. */
class WitnessedRecorder extends PageRecorder {
  readonly #seen: (session: PlayerSession) => void;
  constructor(seen: (session: PlayerSession) => void) {
    super(null, "scope", BUILD);
    this.#seen = seen;
  }
  override witness(session: PlayerSession): void {
    super.witness(session);
    this.#seen(session);
  }
}
const ONE_PLAYER = /One live Playroom per engine bridge/u;
const turn = () => new Promise((resolve) => setImmediate(resolve));

/**
 * A host that replies after `delayMs`, in a browser surface with event targets and silent audio, with the ops the page
 * posts to it in order, and the Starts it ran, each named as its options marked it (`markStart`) just before its post.
 */
function host(context: TestContext, delayMs = 50) {
  const surface = {
    document: Object.assign(new EventTarget(), { visibilityState: "visible" }),
    window: new EventTarget(),
    Audio: class {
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
  const posted: string[] = [];
  const onPost: ((op: string) => void)[] = [];
  const started: string[] = [];
  const marked = new Map<unknown, string>();
  let mark: string | null = null;
  const bridge = facade.createInProcessBackend(BUILD, {
    delayMs,
    packageBuild: servedBuild,
    wrapPort: (port) => ({
      ...port,
      post: (message) => {
        const data = decodeMessage(structuredClone(message));
        if (isRecord(data) && data.kind === "request" && typeof data.op === "string") {
          posted.push(data.op);
          for (const each of onPost) each(data.op);
          if (data.op === "start" && mark !== null) marked.set(data.id, mark);
          mark = null;
        }
        port.post(message);
      },
      listen: (listener) =>
        port.listen((data) => {
          if (isRecord(data) && data.kind === "reply" && data.ok === true && marked.has(data.id))
            started.push(marked.get(data.id)!);
          listener(data);
        }),
    }),
  });
  /** Runs `then` once, right after the page posts `op` to the host, which ran it then. */
  const afterPost = (op: string, then: () => void) => {
    let done = false;
    onPost.push((sent) => {
      if (sent !== op || done) return;
      done = true;
      queueMicrotask(then);
    });
  };
  return { bridge, posted, started, afterPost, markStart: (name: string) => void (mark = name) };
}

/** A Playroom on `given`, and its end. */
function playroomOn(
  given: Promise<PlayerBridge>,
  options: Omit<Parameters<typeof usePlayerSession>[0], "bridge"> = {},
) {
  const scope = effectScope();
  const player = scope.run(() => usePlayerSession({ bridge: given, ...options }))!;
  return { player, scope, end: () => scope.stop() };
}

/** A Playroom on a new `host`. */
async function mount(
  context: TestContext,
  delayMs = 50,
  resolveAsset?: (path: string) => string | null,
  temporalContext?: () => TemporalContext,
  witness?: (session: PlayerSession) => void,
) {
  const served = host(context, delayMs);
  const { bridge } = served;
  const { player, scope } = playroomOn(Promise.resolve(bridge), {
    ...(resolveAsset === undefined ? {} : { resolveAsset }),
    ...(temporalContext === undefined ? {} : { temporalContext }),
    ...(witness === undefined ? {} : { recorder: new WitnessedRecorder(witness) }),
  });
  context.after(() => {
    scope.stop();
    bridge.client.terminate();
  });
  await player.bridge;
  return { ...served, player, scope };
}

/** A Start of `script` with the clock at 0, prepared for `player`'s host (`sourceStart`). */
const startOf = (player: { readonly bridge: Promise<PlayerBridge> }, script: string) =>
  sourceStart(player.bridge, script, () => ({ wallClockMs: 0 }));

/** Moves the page's monotonic clock on by `milliseconds` for the rest of the test. */
function later(context: TestContext, milliseconds: number) {
  const now = performance.now() + milliseconds;
  context.mock.method(performance, "now", () => now);
}

/** The scene times the stop line agrees on: what shows, the store and the host's session. */
function stopLine(bridge: PlayerBridge, player: StopHost) {
  const shown = player.session.value!;
  return {
    ui: shown.state.observedSessionTimeMs,
    store: bridge.latest(shown)!.state.observedSessionTimeMs,
    host: facade.hatch(shown, (held) => held.state.observedSessionTimeMs),
  };
}

test("an observation in transit at a stop shows before the stop line, and nothing after it", async (context) => {
  // The page's clock stands still from the Start on, so the late observation is due at once and goes in one go. It
  // stands on a whole millisecond, so that the second it moves on gives a scene time of exactly 1,000 ms.
  const clock = { now: Math.ceil(performance.now()) };
  holdClocks(context, () => clock.now);
  const witnessed: PlayerSession[] = [];
  const { bridge, player, afterPost } = await mount(context, 50, undefined, undefined, (shown) =>
    witnessed.push(shown),
  );
  player.prepare(
    await startOf(player, 'wait 1 s\nsay "arrived", instant\nshowButton "Done"\nexit'),
  );
  await player.activate();
  clock.now += 1_000;
  const afterStop: number[] = [];
  const stopWatch = watch(
    player.session,
    (session) => {
      if (player.hostError.value !== null) afterStop.push(session!.state.observedSessionTimeMs);
    },
    { flush: "sync" },
  );
  const reported: unknown[] = [];
  reportsInto(context, reported);
  const failure = new TypeError("a component failed while the observation's reply was in transit");
  // The stop comes once the observation is posted: the host ran it, and its reply is in transit.
  let stopped!: () => void;
  const stop = new Promise<void>((resolve) => (stopped = resolve));
  afterPost("observeTime", () => {
    player.reportHostError(failure);
    stopped();
  });
  document.dispatchEvent(new Event("visibilitychange"));
  await stop;
  endCapture();
  assert.deepEqual(reported, [failure]);
  const line = stopLine(bridge, player);
  assert.ok(line.ui >= 1_000, "the observation the host ran shows");
  assert.deepEqual([line.store, line.host], [line.ui, line.ui]);
  for (let index = 0; index < 10; index += 1) await turn();
  assert.deepEqual(afterStop, [], "nothing shows after the stop line");
  assert.equal(witnessed.at(-1), player.session.value, "what the stop shows is witnessed");
  stopWatch();
});

test("an adoption in transit at a stop shows, as the store and the host hold it", async (context) => {
  const { bridge, player } = await mount(context);
  player.prepare(
    await startOf(player, 'wait 1 s\nsay "caught up", instant\nshowButton "Done"\nexit'),
  );
  await player.activate();
  later(context, 2_000);
  const request = bridge.client.request;
  let stopped!: () => void;
  const stop = new Promise<void>((resolve) => (stopped = resolve));
  const reported: unknown[] = [];
  reportsInto(context, reported);
  const failure = new TypeError("a component failed while the adoption was in transit");
  context.mock.method(bridge.client, "request", (...args: Parameters<typeof request>) => {
    const result = request(...args);
    if (args[0] === "adoptCatchUp")
      queueMicrotask(() => {
        player.reportHostError(failure);
        stopped();
      });
    return result;
  });
  document.dispatchEvent(new Event("visibilitychange"));
  await stop;
  endCapture();
  assert.deepEqual(reported, [failure]);
  for (let index = 0; index < 10; index += 1) await turn();
  const line = stopLine(bridge, player);
  assert.ok(line.ui >= 1_000);
  assert.deepEqual([line.store, line.host], [line.ui, line.ui]);
});

test("a Start queued behind prepare that a Start replaced leaves the run to the replacement", async (context) => {
  const { bridge, player } = await mount(context);
  const replacement = await startOf(player, 'say "replacement", instant\nshowButton "New"\nexit');
  const token = await preparedSource(bridge, 'say "obsolete", instant\nshowButton "Old"\nexit');
  player.prepare({ plan: token, issuer: await player.bridge, options: () => ({ wallClockMs: 0 }) });
  const compiling = bridge.client.request("prepare", {
    source: scriptSource('showButton "Compile"\nexit'),
  });
  const replaced = player.activate();
  player.prepare(replacement);
  const replacing = player.activate();
  await compiling;
  await replaced;
  await replacing;
  const shown = player.session.value!;
  assert.deepEqual(
    shown.transcriptEntries.map((entry) => entry.text),
    ["replacement"],
  );
  assert.deepEqual(facade.heldRuns(bridge), [shown.diagnostic.run]);
});

const CALM = 'let mood = "calm"\nsay "${mood} now", instant\nlet answer = askText "Ready?"\nexit';
const OBSOLETE = 'say "obsolete", instant\nlet answer = askText "Old?"\nexit';

/** The scripts' builds, prepared in `bridge`'s host before anything is timed. */
async function calmAndObsolete(bridge: PlayerBridge) {
  const tokens = new Map<string, string>();
  for (const script of [CALM, OBSOLETE])
    tokens.set(script, await preparedSource(Promise.resolve(bridge), script));
  return tokens;
}

/** Drains the connection's queue: a compile's round trip, twice, then the replies' continuations. */
async function settle(bridge: PlayerBridge) {
  for (let round = 0; round < 2; round += 1)
    await bridge.client.request("prepare", { source: scriptSource("exit") });
  for (let index = 0; index < 10; index += 1) await turn();
}

/** The Playroom shows its own Start only. */
function showsItsStart(name: string, player: StopHost) {
  const shown = player.session.value!.transcriptEntries.map((entry) => entry.text);
  assert.ok(shown.includes("calm now"), `${name}: its Start shows`);
  assert.ok(!shown.includes("obsolete"), `${name}: a replaced Start shows nothing`);
}

/*
 * A Playroom's Starts over its lifetime, each as the host ran it. `waiting`: its bridge becomes ready after its Start;
 * `ready` and `issued`: before it, with the connection's queue held by a compile. `dispose`: it ends before its bridge is
 * ready; `handover`: it ends, and a next Playroom on the bridge starts; `replaced`: a second Start replaces the first.
 * An ended or replaced Playroom's waiting Start never begins.
 */
const LIFETIMES = {
  "ready/live": ["current: calm"],
  "waiting/live": ["current: calm"],
  "waiting/dispose": [],
  "waiting/handover": ["next: calm"],
  "waiting/replaced": ["current: calm"],
  "issued/replaced": ["current: obsolete", "current: calm"],
  "issued/handover": ["current: calm", "next: calm"],
} as const;

for (const [lifetime, expected] of Object.entries(LIFETIMES))
  test(`a Playroom's Starts over its lifetime are the host's (${lifetime}), and only the live one's shows`, async (context) => {
    const { bridge, started, markStart } = host(context, 1);
    const ends: (() => void)[] = [];
    context.after(() => {
      for (const end of ends) end();
      bridge.client.terminate();
    });
    const tokens = await calmAndObsolete(bridge);
    const waiting = lifetime.startsWith("waiting");
    const handover = lifetime.endsWith("handover");
    const replaced = lifetime.endsWith("replaced");
    const gate = Promise.withResolvers<PlayerBridge>();
    const current = playroomOn(waiting ? gate.promise : Promise.resolve(bridge));
    ends.push(current.end);
    const holding = waiting
      ? null
      : current.player.bridge.then(() =>
          bridge.client.request("prepare", { source: scriptSource("exit") }),
        );
    if (!waiting) await current.player.bridge;
    const activations: Promise<void>[] = [];
    const start = (by: string, player: StopHost, script: string) => {
      player.prepare({
        plan: tokens.get(script)!,
        issuer: bridge,
        options: () => {
          markStart(`${by}: ${script === CALM ? "calm" : "obsolete"}`);
          return { wallClockMs: 0 };
        },
      });
      activations.push(player.activate());
    };
    start("current", current.player, replaced ? OBSOLETE : CALM);
    if (replaced) start("current", current.player, CALM);
    let owner: StopHost | null = current.player;
    if (lifetime === "waiting/dispose" || handover) {
      current.end();
      owner = null;
    }
    if (handover) {
      const next = playroomOn(Promise.resolve(bridge));
      ends.push(next.end);
      await next.player.bridge;
      start("next", next.player, CALM);
      owner = next.player;
    }
    if (waiting) {
      gate.resolve(bridge);
      await current.player.bridge;
    }
    await Promise.all(activations);
    await holding;
    await settle(bridge);
    assert.deepEqual(started, expected, lifetime);
    if (owner !== null) showsItsStart(lifetime, owner);
  });

// One live Playroom per bridge: a second one is refused before it sends anything, whether its bridge was ready when it
// mounted or became ready after another took it, and once the live one ended a next one takes the bridge.
for (const order of ["refused while live", "ready after another"] as const)
  test(`one live Playroom per bridge: a second one is refused (${order}), and a next one takes it once the first ended`, async (context) => {
    const { bridge, posted, started, markStart } = host(context, 1);
    const ends: (() => void)[] = [];
    context.after(() => {
      for (const end of ends) end();
      bridge.client.terminate();
    });
    const tokens = await calmAndObsolete(bridge);
    const gate = Promise.withResolvers<PlayerBridge>();
    const late = order === "ready after another" ? playroomOn(gate.promise) : null;
    if (late !== null) ends.push(late.end);
    const live = playroomOn(Promise.resolve(bridge));
    ends.push(live.end);
    await live.player.bridge;
    const startCalm = (by: string, player: StopHost) => {
      player.prepare({
        plan: tokens.get(CALM)!,
        issuer: bridge,
        options: () => {
          markStart(by);
          return { wallClockMs: 0 };
        },
      });
      return player.activate();
    };
    await startCalm("live", live.player);
    await settle(bridge);
    const shown = live.player.session.value;
    const sent = posted.length;
    const second = late ?? playroomOn(Promise.resolve(bridge));
    if (late === null) ends.push(second.end);
    gate.resolve(bridge);
    await assert.rejects(second.player.bridge, ONE_PLAYER);
    second.end();
    for (let index = 0; index < 10; index += 1) await turn();
    assert.equal(posted.length, sent, `${order}: the refused Playroom sends nothing`);
    assert.equal(
      live.player.session.value,
      shown,
      `${order}: the live Playroom's session stays shown`,
    );
    showsItsStart(order, live.player);
    live.end();
    const next = playroomOn(Promise.resolve(bridge));
    ends.push(next.end);
    await next.player.bridge;
    await startCalm("next", next.player);
    await settle(bridge);
    assert.deepEqual(started, ["live", "next"], order);
    assert.notEqual(
      next.player.session.value!.id,
      shown!.id,
      `${order}: the next Playroom's own session`,
    );
    showsItsStart(order, next.player);
  });

/** The transcript of each session `player` shows from now on, as it shows. */
function shownFromNow(context: TestContext, player: StopHost): string[][] {
  const shown: string[][] = [];
  const stop = watch(
    player.session,
    (session) => void (session && shown.push(session.transcriptEntries.map((entry) => entry.text))),
    { flush: "sync" },
  );
  context.after(stop);
  return shown;
}

// A Continue that a Start replaced while the reply of its run's binding (`beginRecording`) was in transit shows nothing.
test("a Continue a Start replaced while its run's binding was in transit has no later effect", async (context) => {
  const { player, bridge, afterPost } = await mount(context);
  const fresh = await startOf(
    player,
    'let fresh = 2\nsay "fresh ${fresh}", instant\nshowButton "New"\nexit',
  );
  player.prepare(
    await startOf(player, 'let first = 1\nsay "first ${first}", instant\nshowButton "Go"\nexit'),
  );
  await player.activate();
  const reported: unknown[] = [];
  reportsInto(context, reported);
  let bound = false;
  afterPost("beginRecording", () => (bound = true));
  player.prepareRestore(
    hostIntroducedBuild(bridge, await preparedSource(bridge, 'showButton "Old"\nexit')),
  );
  const continuing = player.activate();
  for (let index = 0; index < 5 && !bound; index += 1) await turn();
  assert.ok(bound, "the Continue's binding was posted");
  const shown = shownFromNow(context, player);
  player.prepare(fresh);
  await player.activate();
  await continuing.catch(() => {});
  for (let index = 0; index < 10; index += 1) await turn();
  endCapture();
  assert.deepEqual(reported, []);
  assert.deepEqual(
    (player.session.value?.transcriptEntries ?? []).map((entry) => entry.text),
    ["fresh 2"],
  );
  // Nothing of the Continue shows meanwhile either.
  assert.deepEqual(new Set(shown.map((each) => each.join())), new Set(["fresh 2"]));
});

const pause = (milliseconds: number) => new Promise((resolve) => setTimeout(resolve, milliseconds));

// Debug mode turned on and off again while the first change waits for its reply ends off, as the script then reads it.
test("Debug mode turned on and off again before the host answered ends as last asked", async (context) => {
  const { player } = await mount(context, 80);
  player.prepare(
    await startOf(
      player,
      'let answer = askText "Ready?"\nsay "mode ${debugMode}", instant\nshowButton "Done"\nexit',
    ),
  );
  await player.activate();
  player.setDebugMode(true);
  player.setDebugMode(false);
  await pause(400);
  assert.equal(player.session.value!.state.debugMode, false);
  player.update(
    facade.hatch(player.session.value!, (held) => adapter.submitPlayerRuntimeComposer(held, "yes")!)
      .session,
  );
  assert.equal(player.session.value!.transcriptEntries.at(-1)?.text, "mode false");
});

test("a session op still awaited does not delay the halt fence: a request behind it is refused", async () => {
  const replies: unknown[] = [];
  let listen!: (data: unknown) => void;
  let settle!: () => void;
  let ran = 0;
  const session: HostSession = { revision: 0, accepts: () => true };
  const owner = deliveryOwner();
  const sessions = startBridgeHost(
    { post: (reply) => replies.push(reply), listen: (listener) => (listen = listener) },
    {
      waiting: {
        session: "existing",
        checkArguments: (_args): _args is unknown => true,
        run: () => new Promise((resolve) => (settle = () => resolve({ result: "done" }))),
      },
      add: {
        session: "existing",
        checkArguments: (_args): _args is unknown => true,
        run: () => {
          ran += 1;
          return { result: ran };
        },
      },
    },
    BUILD,
    owner,
  );
  // A session the host holds is registered inside a delivery, as an op does.
  const delivery = owner.begin();
  const id = sessions.add(session);
  owner.commit(delivery);
  const send = (requestId: number, op: string) =>
    listen({
      v: BRIDGE_VERSION,
      kind: "request",
      id: requestId,
      session: id,
      basis: 0,
      op,
      args: null,
    });
  send(1, "waiting");
  send(2, "add");
  send(3, "halt");
  settle();
  for (let index = 0; index < 10; index += 1) await Promise.resolve();
  assert.equal(ran, 0, "the request behind the awaited op never ran");
  const answered = replies.flatMap((reply) =>
    typeof reply === "object" &&
    reply !== null &&
    "kind" in reply &&
    reply.kind === "reply" &&
    "id" in reply
      ? [[reply.id, "ok" in reply && reply.ok === true]]
      : [],
  );
  // The awaited op's reply, the refusal, then the acknowledgement.
  assert.deepEqual(answered, [
    [1, true],
    [2, false],
    [3, true],
  ]);
});

for (const kind of [
  "start-in-transit",
  "start-queued",
  "continue-queued",
  "continue-begin-in-transit",
  "continue-in-transit",
] as const)
  test(`an error stop while a session begins (${kind}) shows what the host ran, and nothing after the stop line`, async (context) => {
    const { bridge, player, posted } = await mount(context);
    const afterStop: string[] = [];
    const stopWatch = watch(
      player.session,
      (shown) => {
        if (shown !== null && player.hostError.value !== null) afterStop.push(shown.id);
      },
      { flush: "sync" },
    );
    context.after(stopWatch);
    let compiled: Promise<unknown> = Promise.resolve();
    let continueSent!: () => void;
    const sent = new Promise<void>((resolve) => (continueSent = resolve));
    if (kind.startsWith("start")) {
      const token = await preparedSource(bridge, 'say "started", instant\nshowButton "Next"\nexit');
      player.prepare({
        plan: token,
        issuer: await player.bridge,
        options: () => ({ wallClockMs: 0 }),
      });
      if (kind === "start-queued")
        compiled = bridge.client.request("prepare", { source: scriptSource("exit") });
    } else {
      // Introduced before the queued work: the facade, as the host, runs while no op is awaited.
      player.prepareRestore(
        hostIntroducedBuild(
          bridge,
          await preparedSource(bridge, 'say "restored", instant\nshowButton "Next"\nexit'),
        ),
      );
      if (kind === "continue-queued")
        compiled = bridge.client.request("prepare", { source: scriptSource("exit") });
      if (kind === "continue-in-transit") {
        const request = bridge.client.request;
        context.mock.method(bridge.client, "request", (...args: Parameters<typeof request>) => {
          const result = request(...args);
          if (args[0] === "continue") continueSent();
          return result;
        });
      }
    }
    const beginning = player.activate();
    if (kind === "continue-in-transit") await sent;
    const reported: unknown[] = [];
    reportsInto(context, reported);
    const failure = new TypeError(`a component failed during ${kind}`);
    const beforeStop = posted.length;
    player.reportHostError(failure);
    endCapture();
    assert.deepEqual(reported, [failure]);
    await compiled;
    await beginning;
    for (let index = 0; index < 10; index += 1) await turn();
    const shown = player.session.value;
    for (let index = 0; index < 10; index += 1) await turn();
    assert.deepEqual(afterStop, [], "nothing shows after the stop line");
    // The stop's own posts, and nothing of the activation after them.
    assert.deepEqual(posted.slice(beforeStop), ["halt"]);
    assert.equal(player.hostError.value, "TypeError");
    if (shown !== null) {
      assert.equal(bridge.frozen(shown), true, "the stopped session's store froze");
      assert.deepEqual(stopLine(bridge, player).host, shown.state.observedSessionTimeMs);
    }
  });

test("a Start that replaces an error stop pending on a Start the host rejects runs unstopped", async (context) => {
  const { bridge, player } = await mount(context);
  const next = await startOf(player, 'say "replacement", instant\nshowButton "Next"\nexit');
  // The host holds no such plan, so it rejects the Start.
  player.prepare({
    plan: "missing-plan",
    issuer: await player.bridge,
    options: () => ({ wallClockMs: 0 }),
  });
  const rejected = player.activate();
  const reported: unknown[] = [];
  reportsInto(context, reported);
  const failure = new TypeError("a component failed while a Start began");
  player.reportHostError(failure);
  endCapture();
  assert.deepEqual(reported, [failure]);
  assert.equal(player.stopped.value, true, "input stops while the stop waits for the Start");
  player.prepare(next);
  const replacement = player.activate();
  await rejected;
  await replacement;
  for (let index = 0; index < 10; index += 1) await turn();
  const shown = player.session.value;
  assert.deepEqual(
    shown?.transcriptEntries.map((entry) => entry.text),
    ["replacement"],
  );
  assert.equal(player.hostError.value, null);
  assert.equal(bridge.frozen(shown!), false);
  assert.equal(player.stopped.value, false, "the replacement's input runs");
  assert.notEqual(await player.observe(), null, "the replacement's clock runs");
});

/*
 * Work that completes after a bridge reply shows only while the session that issued it still owns the UI: each
 * completion as its issuer publishes it (the component's pacing skip through `update`, a development jump, the clock's
 * observation), against a replacement, a stop and an unmount while its reply is in transit on a 250 ms host.
 */
const completions = {
  "a pacing skip": (bridge: PlayerBridge, player: StopHost, issuer: PlayerSession) => {
    const gate = view.playerRuntimePacingGate(issuer);
    assert.ok(gate);
    const reply = bridge.request(issuer, "skipPacing", { actionId: gate.actionId });
    // As `RuntimeInteraction` emits it once the reply arrived.
    return reply.then(() => player.update(bridge.latest(issuer)!));
  },
  "a development jump": (bridge: PlayerBridge, player: StopHost, issuer: PlayerSession) => {
    const reply = bridge.request(issuer, "stepTime", { targetMs: 5_000 });
    return reply.then(() => player.publishJump(bridge.latest(issuer)!));
  },
  "the clock's observation": async (
    _bridge: PlayerBridge,
    _player: StopHost,
    _issuer: PlayerSession,
  ) => {
    document.dispatchEvent(new Event("visibilitychange"));
    await new Promise((resolve) => setTimeout(resolve, 300));
  },
};
for (const [completion, issue] of Object.entries(completions))
  for (const interference of ["a replacement", "a stop", "an unmount"] as const)
    test(`${completion} in transit at ${interference} shows nothing of the session it was issued for`, async (context) => {
      const { bridge, player, scope } = await mount(context, 250);
      const replacement = await startOf(
        player,
        'say "replacement", instant\nshowButton "New"\nexit',
      );
      player.prepare(
        await startOf(
          player,
          'say "old paced"\nwait 10 s\nsay "old late", instant\nshowButton "Done"\nexit',
        ),
      );
      await player.activate();
      const issuer = player.session.value!;
      later(context, 1_000);
      const done = issue(bridge, player, issuer).catch(() => {});
      const changes: (string | null)[] = [];
      let at: PlayerSession | null = null;
      const reported: unknown[] = [];
      reportsInto(context, reported);
      const failure = new TypeError("a component failed");
      if (interference === "a replacement") {
        player.prepare(replacement);
        await player.activate();
      } else if (interference === "a stop") player.reportHostError(failure);
      else scope.stop();
      const stopWatch = watch(
        player.session,
        (shown) => {
          if (
            interference !== "a replacement" &&
            (interference === "an unmount" || player.hostError.value !== null)
          )
            changes.push(shown?.id ?? null);
        },
        { flush: "sync" },
      );
      context.after(stopWatch);
      at = player.session.value;
      await done;
      for (let index = 0; index < 10; index += 1) await turn();
      endCapture();
      assert.deepEqual(reported, interference === "a stop" ? [failure] : []);
      if (interference === "a replacement") {
        const shown = player.session.value!;
        assert.deepEqual(
          shown.transcriptEntries.map((entry) => entry.text),
          ["replacement"],
        );
        assert.notEqual(shown.lineage, issuer.lineage);
        assert.deepEqual(facade.heldRuns(bridge), [shown.diagnostic.run]);
        return;
      }
      if (interference === "a stop") {
        // The stop commits what the host ran, its in-transit reply included, and nothing shows after the stop line.
        assert.equal(player.hostError.value, "TypeError");
        assert.deepEqual(changes, []);
        assert.equal(bridge.frozen(player.session.value!), true);
        assert.equal(player.session.value, bridge.latest(issuer));
        return;
      }
      assert.deepEqual(changes, [], "an unmounted Playroom publishes nothing");
      assert.equal(player.session.value, at);
    });

test("a jump another publication overtook seeks media to what shows, not to the jump's older state", async (context) => {
  const elements: (EventTarget & { src: string; currentTime: number })[] = [];
  const { bridge, player } = await mount(context, 0, () => "https://fixture/voice.mp3");
  // Elements that load and seek, as the browser's do.
  Object.defineProperty(globalThis, "Audio", {
    configurable: true,
    value: class extends EventTarget {
      src = "";
      preload = "";
      volume = 1;
      duration = 30;
      paused = true;
      ended = false;
      currentTime = 0;
      constructor() {
        super();
        elements.push(this);
      }
      play = async () => {
        this.paused = false;
      };
      pause() {
        this.paused = true;
      }
      load() {}
      removeAttribute() {
        this.src = "";
      }
    },
  });
  holdClocks(context, () => 0);
  player.prepare(await startOf(player, 'playAudio async "voice.mp3"\nwait 10 s\nexit'));
  await player.activate();
  await turn();
  const audio = elements.find((element) => element.src === "https://fixture/voice.mp3");
  assert.ok(audio);
  audio.dispatchEvent(new Event("loadedmetadata"));
  // The load report goes over the bridge (the media ops): wait until it shows, so the jump below acts on the loaded
  // medium.
  const loaded = () =>
    view.playerRuntimeMedia(player.session.value!.state).media[0]?.loaded === true;
  for (let turns = 0; !loaded(); turns++) {
    assert.ok(turns < 100, "the load report did not show");
    // Its replies come on zero-delay timers, which immediate turns do not wait for.
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  const issuer = player.session.value!;
  // The jump and the observation that overtakes it share one section of the session, as the Playroom's own dependent
  // chains do: each request takes its basis when it is sent, and the Playroom's own observations, as at the audio's
  // next event, wait outside the section instead of moving the session between or under the two (#2066).
  const jumped = await bridge.section(issuer, clockTicket(), async (section) => {
    await section.send("stepTime", { targetMs: 1_100 });
    // The jump's reply arrived, but before the jump publishes, an observation of 2 s of playback overtakes it.
    const reply = section.session;
    const playing = view.playerRuntimeMedia(reply.state).media[0]!;
    audio.currentTime = 2;
    await section.send("observeTime", {
      atMs: 2_000,
      media: [{ mediaId: playing.mediaId, segment: playing.segment, progressMs: 2_000 }],
    });
    return reply;
  });
  player.update(bridge.latest(issuer)!);
  player.publishJump(jumped);
  const shown = player.session.value!;
  assert.equal(shown, bridge.latest(issuer), "the newer publication shows");
  assert.equal(
    audio.currentTime * 1_000,
    view.playerRuntimeMedia(shown.state).media[0]!.playheadMs,
  );
});

test("a Continue whose capture throws fails after its run's binding, so the failure is the restored session's", async (context) => {
  // The zone and presentation are read at the click; this one throws only for the Continue.
  let failing = false;
  const { bridge, player } = await mount(context, 50, undefined, () => {
    if (failing) throw new TypeError("no time zone");
    return DEFAULT_TEMPORAL_CONTEXT;
  });
  // A session that played before.
  player.prepare(await startOf(player, 'say "earlier", instant\nshowButton "Next"\nexit'));
  await player.activate();
  const earlier = player.session.value!;
  const introduction = hostIntroducedBuild(
    bridge,
    await preparedSource(bridge, 'say "restored", instant\nshowButton "Next"\nexit'),
  );
  player.prepareRestore(introduction);
  failing = true;
  const reported: unknown[] = [];
  reportsInto(context, reported);
  // The run the host's restored session is bound to when the failure's stop reaches it.
  const signal = bridge.client.signal.bind(bridge.client);
  const boundAtHalt: (number | null)[] = [];
  context.mock.method(bridge.client, "signal", (...args: Parameters<typeof signal>) => {
    if (args[0] === "halt") boundAtHalt.push(facade.heldRun(introduction));
    return signal(...args);
  });
  await player.activate();
  for (let index = 0; index < 10; index += 1) await turn();
  assert.equal(player.hostError.value, "TypeError");
  endCapture();
  assert.deepEqual(
    reported.map((error) => (error instanceof Error ? error.message : String(error))),
    ["no time zone"],
  );
  // The failure stopped the restored session, which the failed Continue began; not the earlier session.
  const stopped = player.session.value!;
  assert.notEqual(stopped.lineage, earlier.lineage);
  assert.deepEqual(
    stopped.transcriptEntries.map((entry) => entry.text),
    ["restored"],
  );
  assert.deepEqual(facade.heldRuns(bridge), [stopped.diagnostic.run]);
  // The Continue bound the restored session to its run before the capture's failure stopped it.
  assert.deepEqual(boundAtHalt, [stopped.diagnostic.run]);
});

test("a Continue serialized behind one still beginning records its own click's zone and clock", async (context) => {
  let epoch = 1_793_966_400_000;
  context.mock.method(Date, "now", () => epoch);
  let captures = 0;
  const { bridge, player } = await mount(context, 0, undefined, () => {
    captures += 1;
    return DEFAULT_TEMPORAL_CONTEXT;
  });
  // The first Continue's `beginRecording` reply is held, so the second waits for it (`begunInFlight`).
  const request = bridge.client.request.bind(bridge.client);
  let release!: () => void;
  const held = new Promise<void>((resolve) => (release = resolve));
  let first = true;
  context.mock.method(bridge.client, "request", (...args: Parameters<typeof request>) => {
    const reply = request(...args);
    if (args[0] !== "beginRecording" || !first) return reply;
    first = false;
    return reply.then(async (result) => (await held, result));
  });
  player.prepareRestore(
    hostIntroducedBuild(bridge, await preparedSource(bridge, 'showButton "Old"\nexit')),
  );
  const obsolete = player.activate();
  assert.equal(captures, 1);
  player.prepareRestore(
    hostIntroducedBuild(
      bridge,
      await preparedSource(bridge, 'say "new", instant\nshowButton "New"\nexit'),
    ),
  );
  const replacing = player.activate();
  assert.equal(captures, 2, "the second Continue captured in its click");
  epoch += 20_000;
  release();
  await Promise.all([obsolete, replacing]);
  assert.equal(player.hostError.value, null);
  const capture = keptState(player.session.value!).state.temporalCaptures.at(-1)!;
  assert.equal(capture.epochMs, 1_793_966_400_000, "the clock of its own click");
});

for (const form of ["a source prepare", "a held plan"] as const)
  test(`a Start serialized behind a Continue still beginning records its click's zone and clock (${form})`, async (context) => {
    let epoch = 1_793_966_400_000;
    let temporal = DEFAULT_TEMPORAL_CONTEXT;
    context.mock.method(Date, "now", () => epoch);
    const { bridge, player } = await mount(context, 0, undefined, () => temporal);
    const script = 'showButton "Go"\nexit';
    // Held before anything is timed, as a host's `prepare` holds it: the build of the script, or of its plan compiled in
    // the test's realm; the Start's options are the capture itself or a copy of it.
    const token =
      form === "a held plan"
        ? await preparedPlan(Promise.resolve(bridge), compilePlayerProject(script).plan!)
        : await preparedSource(Promise.resolve(bridge), script);
    // The Continue's `beginRecording` reply is held, so the Start waits for it (`begunInFlight`): its `start` posts only
    // once that reply is let go.
    const request = bridge.client.request.bind(bridge.client);
    const order: string[] = [];
    let letGo!: () => void;
    const held = new Promise<void>((resolve) => (letGo = resolve));
    const release = () => {
      order.push("beginRecording let go");
      letGo();
    };
    let first = true;
    context.mock.method(bridge.client, "request", (...args: Parameters<typeof request>) => {
      if (args[0] === "start") order.push("start");
      const reply = request(...args);
      if (args[0] !== "beginRecording" || !first) return reply;
      first = false;
      return reply.then(async (result) => (await held, result));
    });
    player.prepareRestore(
      hostIntroducedBuild(bridge, await preparedSource(bridge, 'showButton "Old"\nexit')),
    );
    const obsolete = player.activate();
    player.prepare({
      plan: token,
      issuer: await player.bridge,
      // As `hostedScript.ts` asks for it, or the development preview's scenarios.
      options:
        form === "a held plan"
          ? () => player.temporalCapture()
          : () => ({ ...player.temporalCapture() }),
    });
    const starting = player.activate();
    // After the click: the clock moves on, and the zone changes.
    epoch += 20_000;
    temporal = {
      ...DEFAULT_TEMPORAL_CONTEXT,
      zone: { ...DEFAULT_TEMPORAL_CONTEXT.zone, name: "Etc/UTC" },
    };
    release();
    await Promise.all([obsolete, starting]);
    for (let index = 0; index < 5; index += 1) await turn();
    assert.equal(player.hostError.value, null);
    assert.deepEqual(
      order,
      ["beginRecording let go", "start"],
      "the Start posts its start only once the Continue's begin settled",
    );
    const capture = keptState(player.session.value!).state.temporalCaptures.at(-1)!;
    assert.equal(capture.epochMs, 1_793_966_400_000, "the clock of the Start's click");
    assert.deepEqual(capture.context, DEFAULT_TEMPORAL_CONTEXT, "the zone of the Start's click");
  });

for (const camera of [false, true])
  for (const form of ["a source prepare", "a held plan"] as const)
    test(`a Start that reads the stored values records the click's capture, or the camera's answer's (${form}, camera ${camera ? "on" : "off"})`, async (context) => {
      const gate = () => {
        let open!: () => void;
        return { opened: new Promise<void>((resolve) => (open = resolve)), open: () => open() };
      };
      const cameraAnswer = gate();
      const storageRead = gate();
      const reading = gate();
      // The browser: event targets, silent audio, and a camera the player denies once `cameraAnswer` opens.
      const values = {
        document: Object.assign(new EventTarget(), { visibilityState: "visible" }),
        window: new EventTarget(),
        navigator: {
          mediaDevices: Object.assign(new EventTarget(), {
            getUserMedia: async () => {
              await cameraAnswer.opened;
              throw new DOMException("denied", "NotAllowedError");
            },
          }),
        },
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
      let epoch = 1_793_966_400_000;
      let temporal = DEFAULT_TEMPORAL_CONTEXT;
      context.mock.method(Date, "now", () => epoch);
      // The stored values are read until `storageRead` opens.
      const storage: ScriptStorageProvider = {
        scope: "stop-ownership",
        load: async () => {
          reading.open();
          await storageRead.opened;
          return [];
        },
        write: async () => {},
        replace: async () => {},
        move: async () => {},
        clear: async () => {},
      };
      const bridge = facade.createInProcessBackend(BUILD, { packageBuild: servedBuild });
      const scope = effectScope();
      const player = scope.run(() =>
        usePlayerSession({
          bridge: Promise.resolve(bridge),
          scriptStorage: storage,
          capabilities: { camera },
          temporalContext: () => temporal,
        }),
      )!;
      context.after(() => {
        scope.stop();
        bridge.client.terminate();
      });
      await player.bridge;
      const script = 'showButton "Ready"\nexit';
      const token =
        form === "a held plan"
          ? await preparedPlan(Promise.resolve(bridge), compilePlayerProject(script).plan!)
          : await preparedSource(Promise.resolve(bridge), script);
      player.prepare({
        plan: token,
        issuer: await player.bridge,
        options:
          form === "a held plan"
            ? () => player.temporalCapture()
            : () => ({ ...player.temporalCapture() }),
      });
      const starting = player.activate();
      // The camera answers a second after the click; the read of the stored values then takes 20 seconds more, and the
      // zone changes meanwhile.
      epoch += 1_000;
      cameraAnswer.open();
      await reading.opened;
      epoch += 19_000;
      temporal = {
        ...DEFAULT_TEMPORAL_CONTEXT,
        zone: { ...DEFAULT_TEMPORAL_CONTEXT.zone, name: "Etc/UTC" },
      };
      storageRead.open();
      await starting;
      for (let index = 0; index < 5; index += 1) await turn();
      assert.equal(player.hostError.value, null);
      const capture = keptState(player.session.value!).state.temporalCaptures.at(-1)!;
      assert.equal(
        capture.epochMs,
        camera ? 1_793_966_401_000 : 1_793_966_400_000,
        camera ? "the clock of the camera's answer" : "the clock of the click",
      );
      assert.deepEqual(capture.context, DEFAULT_TEMPORAL_CONTEXT, "the zone before the read");
    });
