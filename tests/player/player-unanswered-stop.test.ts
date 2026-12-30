import assert from "node:assert/strict";
import test, { before, type TestContext } from "node:test";
import { effectScope, ref, shallowRef, type Ref } from "vue";

import type { UnansweredRequest } from "../../player/engine-bridge/client.js";
import type { PackageBuild } from "../../player/engine-bridge/player-ops.js";
import {
  memoryKeptSessionStore,
  type KeptSessionStore,
} from "../../player/persistence/kept-sessions.js";
import type { PlayerBridge } from "../../player/runtime/player-bridge.js";
import type { PlayerRuntimeSessionOptions } from "../../player/runtime/runtime-adapter.js";
import { playerLastKnownPlace, type PlayerSession } from "../../player/runtime/runtime-view.js";
import { validatedPlanSha256 } from "../../src/runtime/debug/source-sidecar.js";
import { waitingPlan } from "../helpers/generated-waiting/waiting-side.js";
import { buildOfPlan } from "../helpers/player/generated-builds.js";
import { answerWith, runtimeInput } from "../helpers/player/player-input.js";
import { loadPlayerModule } from "../helpers/player-modules.js";
import type { PlanStart } from "../helpers/prepared-plan.js";
import {
  loadTopology,
  topologyConnections,
  TOPOLOGIES,
  until,
  withinHostTime,
  type Topology,
} from "../helpers/player/worker-topology.js";

/*
 * The wait for a Tease that does not answer (docs/ui/playroom-ui/START-RESUME-AND-END-A-SESSION.md "Session end and failure", #3039) on a fake
 * page clock, and the player's Stop of a Tease that computes without end, on the real composable and a real Worker.
 */

interface WaitClock {
  now(): number;
  every(ms: number, tick: () => void): () => void;
  shown(): boolean;
  visibilityChanges(): number;
}
interface UnansweredWait {
  readonly request: Readonly<Ref<UnansweredRequest | null>>;
  readonly waited: Readonly<Ref<number>>;
  readonly due: Readonly<Ref<boolean>>;
  keepWaiting(): void;
  stopIfUnanswered(shown: UnansweredRequest | null, stop: () => void): boolean;
}
/** The part of a client the wait reads. */
interface Watched {
  watchUnanswered(listener: (oldest: UnansweredRequest | null) => void): () => void;
}
let useUnansweredWait: (
  client: () => Watched | null,
  clock: WaitClock,
  release?: { releasing(): boolean; lease(): UnansweredRequest | null },
) => UnansweredWait;

interface StopHost {
  readonly session: Readonly<Ref<PlayerSession | null>>;
  readonly hostError: Readonly<Ref<string | null>>;
  readonly activation: Readonly<Ref<"start" | "continue" | null>>;
  readonly recovery: Readonly<
    Ref<{ readonly offer: "start" | "continue"; readonly where: "session" | "page" } | null>
  >;
  readonly lossError: Readonly<Ref<{ readonly name: string; readonly message: string } | null>>;
  readonly engineClient: Readonly<Ref<Watched | null>>;
  readonly bridge: Promise<PlayerBridge>;
  readonly inputSection: unknown;
  loadScriptStorage(): Promise<void>;
  prepareGeneratedPackage(
    id: string,
    plan: string,
  ): Promise<{ readonly result: { readonly kind: string; readonly plan?: string } }>;
  prepareScript(plan: string, create: PlanStart): Promise<void>;
  activate(): Promise<void>;
  stopUnanswered(): void;
  reportHostError(error: unknown): void;
  scriptStorageOptions(): PlayerRuntimeSessionOptions;
}
let usePlayerSession: (options: {
  readonly bridge: Promise<PlayerBridge>;
  readonly nextConnection?: () => Promise<PlayerBridge>;
  readonly scriptStorage: {
    readonly scope: string;
    load(): Promise<[]>;
    write(): Promise<void>;
    replace(): Promise<void>;
    clear(): Promise<void>;
  };
  readonly keptSessions: KeptSessionStore;
}) => StopHost;

before(async () => {
  const wait = await loadPlayerModule("player/vue/src/start-and-end/useUnansweredWait.ts");
  assert.equal(typeof wait.useUnansweredWait, "function");
  // EVIDENCE: validation: Vite loaded the real source module and the export is callable; this is its API.
  useUnansweredWait = wait.useUnansweredWait as typeof useUnansweredWait;
  const session = await loadPlayerModule("player/vue/src/session/usePlayerSession.ts");
  assert.equal(typeof session.usePlayerSession, "function");
  // EVIDENCE: validation: as above; the session composable's host API.
  usePlayerSession = session.usePlayerSession as typeof usePlayerSession;
  await loadTopology();
});

/** A page clock the test moves: `advance` runs the ticks every 250 ms; `gap` is time the page did not run. */
function fakeClock() {
  let now = 0;
  let shown = true;
  let changes = 0;
  const ticks = new Set<() => void>();
  const run = () => {
    for (const tick of ticks) tick();
  };
  return {
    clock: {
      now: () => now,
      every: (_ms: number, tick: () => void) => {
        ticks.add(tick);
        return () => void ticks.delete(tick);
      },
      shown: () => shown,
      visibilityChanges: () => changes,
    } satisfies WaitClock,
    advance(ms: number) {
      for (let passed = 0; passed < ms; passed += 250) {
        now += 250;
        run();
      }
    },
    gap(ms: number) {
      now += ms;
      run();
    },
    hide: () => void ((shown = false), (changes += 1)),
    show: () => void ((shown = true), (changes += 1)),
    ticking: () => ticks.size,
  };
}

/** A client whose oldest unanswered request the test sets. */
function fakeClient() {
  let oldest: UnansweredRequest | null = null;
  const listeners = new Set<(oldest: UnansweredRequest | null) => void>();
  return {
    watchUnanswered(listener: (oldest: UnansweredRequest | null) => void) {
      listeners.add(listener);
      listener(oldest);
      return () => void listeners.delete(listener);
    },
    set(op: string | null, session: string | null = null): UnansweredRequest | null {
      oldest = op === null ? null : { op, session };
      for (const listener of listeners) listener(oldest);
      return oldest;
    },
  };
}

function waitOn(context: TestContext, client: () => Watched | null) {
  const time = fakeClock();
  const scope = effectScope();
  const wait = scope.run(() => useUnansweredWait(client, time.clock))!;
  context.after(() => scope.stop());
  return { time, wait };
}

test("Technical details give a time as less than a second, whole seconds to 119, then whole minutes", async () => {
  const details = await loadPlayerModule("player/vue/src/start-and-end/technical-details.ts");
  assert.equal(typeof details.technicalDuration, "function");
  // EVIDENCE: validation: Vite loaded the real source module and the export is callable; this is its API.
  const duration = details.technicalDuration as (ms: number) => string;
  assert.deepEqual([999, 1000, 119_999, 120_000].map(duration), [
    "less than a second",
    "1 second",
    "119 seconds",
    "2 minutes",
  ]);
});

test("the wait counts a session's request and a Start, never a request of no session", (context) => {
  const client = fakeClient();
  const { time, wait } = waitOn(context, () => client);
  client.set("prepare");
  time.advance(10_000);
  assert.equal(wait.request.value, null);
  assert.equal(wait.due.value, false);
  for (const [op, session] of [
    ["start", null],
    ["submitComposer", "s1"],
  ] as const) {
    const request = client.set(op, session);
    assert.equal(wait.request.value, request);
    time.advance(4_750);
    assert.equal(wait.due.value, false, op);
    time.advance(250);
    assert.equal(wait.due.value, true, op);
  }
  client.set(null);
  assert.equal(wait.due.value, false);
  assert.equal(time.ticking(), 0, "no tick runs without a request to wait for");
});

test("while Debug's rewind's release waits, the wait counts any request of the Worker, and else the lease's return", (context) => {
  const client = fakeClient();
  const time = fakeClock();
  const releasing = ref(false);
  const lease = shallowRef<UnansweredRequest | null>(null);
  const scope = effectScope();
  const wait = scope.run(() =>
    useUnansweredWait(() => client, time.clock, {
      releasing: () => releasing.value,
      lease: () => lease.value,
    }),
  )!;
  context.after(() => scope.stop());
  const read = client.set("planMetadata");
  assert.equal(wait.request.value, null, "a read of no session, while nothing releases");
  releasing.value = true;
  lease.value = { op: "return", session: null };
  assert.equal(wait.request.value, read, "the release waits for the read first");
  time.advance(5_000);
  assert.equal(wait.due.value, true);
  client.set(null);
  assert.equal(wait.request.value, lease.value, "then for the lease");
  assert.equal(wait.due.value, false, "a new wait");
  time.advance(5_000);
  assert.equal(wait.due.value, true);
  lease.value = null;
  releasing.value = false;
  assert.equal(wait.request.value, null);
});

test("the wait starts again from nothing when the oldest unanswered request changes", (context) => {
  const client = fakeClient();
  const { time, wait } = waitOn(context, () => client);
  client.set("submitComposer", "s1");
  time.advance(4_000);
  // The first was answered; the request behind it, of the same op, is the oldest now.
  const second = client.set("submitComposer", "s1");
  assert.equal(wait.request.value, second);
  assert.equal(wait.waited.value, 0);
  time.advance(4_750);
  assert.equal(wait.due.value, false);
  time.advance(250);
  assert.equal(wait.due.value, true);
  assert.equal(time.ticking(), 1);
});

test("time the page is hidden or does not run adds no waiting", (context) => {
  const client = fakeClient();
  const { time, wait } = waitOn(context, () => client);
  client.set("start");
  // A page the browser froze a minute, still shown: its first tick back opens no dialog.
  time.gap(60_000);
  assert.equal(wait.due.value, false);
  time.hide();
  time.advance(60_000);
  time.show();
  assert.equal(wait.due.value, false);
  // Hidden and shown again between two ticks, with no tick while hidden: that interval adds nothing.
  time.advance(4_500);
  time.hide();
  time.show();
  time.advance(250);
  assert.equal(wait.due.value, false);
  time.advance(250);
  assert.equal(wait.due.value, true);
});

test("after Keep waiting the dialog is due once the same wait lasts 15 seconds more; a new wait is due after 5", (context) => {
  const client = fakeClient();
  const { time, wait } = waitOn(context, () => client);
  client.set("selectChoice", "s1");
  time.advance(5_000);
  assert.equal(wait.due.value, true);
  wait.keepWaiting();
  assert.equal(wait.due.value, false);
  time.advance(14_750);
  assert.equal(wait.due.value, false);
  time.advance(250);
  assert.equal(wait.due.value, true);
  client.set("activateButton", "s1");
  time.advance(5_000);
  assert.equal(wait.due.value, true);
});

test("Stop runs only while the request the dialog named is unanswered", (context) => {
  const client = fakeClient();
  const { wait } = waitOn(context, () => client);
  const named = client.set("submitComposer", "s1");
  let stops = 0;
  const stop = () => void (stops += 1);
  // Its answer was handled first, and the next request is another one.
  client.set("observeTime", "s1");
  assert.equal(wait.stopIfUnanswered(named, stop), false);
  client.set(null);
  assert.equal(wait.stopIfUnanswered(named, stop), false);
  assert.equal(wait.stopIfUnanswered(null, stop), false);
  assert.equal(stops, 0);
  const current = client.set("submitComposer", "s1");
  assert.equal(wait.stopIfUnanswered(current, stop), true);
  assert.equal(stops, 1);
});

test("the wait follows the current client, and none without one", async (context) => {
  const first = fakeClient();
  const second = fakeClient();
  const current = shallowRef<Watched | null>(first);
  const { time, wait } = waitOn(context, () => current.value);
  first.set("start");
  current.value = null;
  await until(() => wait.request.value === null, "the wait without a client", "step");
  const request = second.set("submitComposer", "s1");
  current.value = second;
  await until(() => wait.request.value === request, "the wait of the new client", "step");
  // The first client's requests no longer count.
  first.set("start");
  assert.equal(wait.request.value, request);
  time.advance(5_000);
  assert.equal(wait.due.value, true);
});

// The composable on a Worker.

const SCOPE = "unanswered";
const ENDLESS = "ask-endless";
const ENDLESS_AT_START = "ask-endless-at-start";

/**
 * `ask`'s generated `module` with a loop that never ends written in before its first statement at `place`: only here,
 * never a build the waiting fixtures' lists play.
 */
function endlessText(module: string, place: string): string {
  const anchor = `        case ${place}:\n`;
  assert.equal(module.split(anchor).length, 2, `ask's module has one ${anchor.trim()}`);
  return module.replace(anchor, `${anchor}          for (;;);\n`);
}

/** The generated builds of `ask.tease` that compute without end: after the name's answer, and at Start. */
function packageBuilds(): Readonly<Record<string, PackageBuild>> {
  const generated = buildOfPlan(waitingPlan("ask"));
  const build = (place: string): PackageBuild => ({
    ...generated,
    module: endlessText(generated.module, place),
  });
  return { [ENDLESS]: build("8"), [ENDLESS_AT_START]: build("0") };
}

/** The browser surface the composable uses: a shown page, and audio elements that never load. */
function browser(context: TestContext) {
  const surface = {
    document: Object.assign(new EventTarget(), { visibilityState: "visible" }),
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
}

/**
 * The real composable on `topology` with a factory of fresh connections and the wait on a fake clock, its page prepared
 * with the generated build `id`.
 */
async function page(context: TestContext, topology: Topology, source: { readonly id: string }) {
  browser(context);
  const memory = memoryKeptSessionStore();
  // A discard waits for `discards.held`, which a test may replace by a promise it settles.
  const discards = { held: Promise.resolve() };
  const kept: KeptSessionStore = {
    ...memory,
    discard: async (scope) => {
      await discards.held;
      await memory.discard(scope);
    },
  };
  // A Worker in a loop spins until it is ended: by Stop, or in every outcome, a failed assertion included, by the
  // topology's own cleanup (`topologyBridge`'s `context.after`) and, apart from the client Stop ends it through, by its
  // thread's own `terminate` (`lose`, whose promise only a loss settles).
  const connections = await topologyConnections(context, topology, {
    packageBuilds: packageBuilds(),
  });
  context.after(() => {
    for (const made of connections.made) void made.lose();
  });
  const time = fakeClock();
  const scope = effectScope();
  const { player, wait } = scope.run(() => {
    const player = usePlayerSession({
      bridge: Promise.resolve(connections.first.bridge),
      nextConnection: () => connections.next(),
      scriptStorage: {
        scope: SCOPE,
        load: async () => [],
        write: async () => {},
        replace: async () => {},
        clear: async () => {},
      },
      keptSessions: kept,
    });
    return { player, wait: useUnansweredWait(() => player.engineClient.value, time.clock) };
  })!;
  context.after(() => scope.stop());
  await player.loadScriptStorage();
  const prepared = await player.prepareGeneratedPackage(
    source.id,
    validatedPlanSha256(waitingPlan("ask")),
  );
  const plan = prepared.result.plan;
  assert.ok(plan !== undefined, "the script was prepared");
  const start: PlanStart = {
    plan,
    issuer: await player.bridge,
    options: () => ({ ...player.scriptStorageOptions(), wallClockMs: 0 }),
  };
  await player.prepareScript(plan, start);
  return { connections, player, wait, time, kept, discards };
}

/** Waits until the session asks its question, and the store keeps it there. */
async function keptAtTheQuestion(player: StopHost, kept: KeptSessionStore) {
  await until(() => player.session.value?.state.foregroundAction != null, "the question", "step");
  for (const within = withinHostTime(); ;) {
    const stored = await kept.session(SCOPE);
    if (stored !== null && stored.events.length > 0) return;
    assert.ok(within(), "the session was not kept");
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

/** Answers the shown question with "Ann", as the composer does, without waiting for the reply. */
async function answerName(player: StopHost) {
  const input = await runtimeInput();
  void answerWith(player, input.intents.composer("Ann", "enter")).catch(() => {});
}

for (const topology of TOPOLOGIES) {
  test(`Stop of a Tease that computes without end after an answer ends its Worker without a stop and discards its kept session; Start runs on one fresh Worker, ${topology}`, async (context) => {
    const { connections, player, wait, time, kept, discards } = await page(context, topology, {
      id: ENDLESS,
    });
    await player.activate();
    await keptAtTheQuestion(player, kept);
    let release = () => {};
    discards.held = new Promise((resolve) => (release = resolve));
    await answerName(player);
    await until(() => wait.request.value?.op === "submitComposer", "the unanswered answer", "step");
    // The page knows no later place than the question it answered.
    assert.deepEqual(playerLastKnownPlace(player.session.value!), { path: "main.tease", line: 1 });
    time.advance(5_000);
    assert.equal(wait.due.value, true);
    assert.equal(
      wait.stopIfUnanswered(wait.request.value, () => player.stopUnanswered()),
      true,
    );
    assert.equal(connections.ends(connections.first), 1, "Stop ended the Worker");
    await connections.first.exited;
    assert.equal(wait.request.value, null);
    // Nothing stopped unexpectedly: no stop dialog, no error; the start page offers Start.
    assert.equal(player.recovery.value, null);
    assert.equal(player.lossError.value, null);
    assert.equal(player.hostError.value, null);
    assert.equal(player.session.value, null);
    assert.equal(player.activation.value, "start");
    assert.equal(connections.calls(), 0, "no Worker opens before the click");
    // Start while the discard is held: its fresh Worker opens only once the discard is done.
    const started = player.activate();
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(connections.calls(), 0, "no Worker opens while the discard is held");
    release();
    await started;
    assert.equal(await kept.session(SCOPE), null);
    await until(() => player.session.value?.state.foregroundAction != null, "the question", "step");
    assert.equal(connections.calls(), 1);
    assert.equal(await player.bridge, connections.current().bridge);
    assert.ok(connections.current().posts.some((post) => post.op === "start"));
    assert.equal(player.hostError.value, null);
  });

  test(`Stop of a Start that does not answer shows Start again on the start page, ${topology}`, async (context) => {
    // A held reply would not do: the gate holds the replies to what was posted before the Start too.
    const { connections, player, wait, time } = await page(context, topology, {
      id: ENDLESS_AT_START,
    });
    void player.activate();
    await until(() => wait.request.value?.op === "start", "the unanswered Start", "step");
    time.advance(5_000);
    assert.equal(wait.due.value, true);
    wait.stopIfUnanswered(wait.request.value, () => player.stopUnanswered());
    assert.equal(connections.ends(connections.first), 1);
    assert.equal(player.recovery.value, null);
    assert.equal(player.hostError.value, null);
    assert.equal(player.activation.value, "start");
    void player.activate();
    await until(() => wait.request.value?.op === "start", "the fresh Worker's Start", "step");
    assert.equal(connections.calls(), 1);
    assert.notEqual(connections.current(), connections.first);
  });

  test(`a Playroom error stop still waiting for the stuck Worker stands after Stop, with its error, ${topology}`, async (context) => {
    const { connections, player, wait, time, kept } = await page(context, topology, {
      id: ENDLESS,
    });
    await player.activate();
    await keptAtTheQuestion(player, kept);
    await answerName(player);
    await until(() => wait.request.value?.op === "submitComposer", "the unanswered answer", "step");
    // The error stop's halt waits for a Worker that cannot answer.
    player.reportHostError(new TypeError("forced by the test"));
    assert.equal(player.hostError.value, null);
    time.advance(5_000);
    wait.stopIfUnanswered(wait.request.value, () => player.stopUnanswered());
    assert.equal(connections.ends(connections.first), 1);
    assert.equal(player.hostError.value, "TypeError");
    assert.equal(player.recovery.value, null);
  });
}
