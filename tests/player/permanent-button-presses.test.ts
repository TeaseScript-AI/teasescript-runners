import assert from "node:assert/strict";
import test, { before, type TestContext } from "node:test";
import { effectScope, type Ref } from "vue";

import { memoryKeptSessionStore } from "../../player/persistence/kept-sessions.js";
import type { KeptSessionStore } from "../../player/persistence/kept-sessions.js";
import type { ScriptStorageProvider } from "../../player/persistence/script-storage.js";
import type { SerializableRuntimeValue } from "../../src/values/value-shapes.js";
import type { PlayerBridge } from "../../player/runtime/player-bridge.js";
import type { PlayerRuntimeSessionOptions } from "../../player/runtime/runtime-adapter.js";
import type { PlayerSession } from "../../player/runtime/runtime-view.js";
import type * as InProcess from "../helpers/bridge/in-process.js";
import { servedBuild } from "../helpers/player/build-registry.js";
import {
  browser,
  formsOf,
  loadDebugStepsPage,
  page,
  replies,
  sceneClock,
  stores,
} from "../helpers/player/debug-steps-page.js";
import { loadPlayerModule } from "../helpers/player-modules.js";
import { sourceStart, type PlanStart } from "../helpers/prepared-plan.js";
import { until } from "../helpers/player/worker-topology.js";

/*
 * A permanent button's click through the Playroom while a storage write holds the scene (#3708): the button shows
 * inactive from the click, the runtime takes the click at its observed time whatever the Playroom observes later, a
 * reload keeps it, and a reply of an earlier run changes nothing of a later one.
 */

interface PressHost {
  readonly session: Readonly<Ref<PlayerSession | null>>;
  readonly hostError: Readonly<Ref<string | null>>;
  readonly activation: Readonly<Ref<"start" | "continue" | null>>;
  readonly permanentButtons: Readonly<
    Ref<readonly { readonly buttonId: number; readonly busy: boolean }[]>
  >;
  readonly bridge: Promise<PlayerBridge>;
  loadScriptStorage(): Promise<void>;
  scriptStorageOptions(): PlayerRuntimeSessionOptions;
  prepare(create: PlanStart): void;
  prepareScript(plan: string, create: PlanStart): Promise<void>;
  activate(): Promise<void>;
  pressPermanentButton(buttonId: number): Promise<void>;
}
let usePlayerSession: (options: {
  readonly bridge: Promise<PlayerBridge>;
  readonly scriptStorage?: ScriptStorageProvider;
  readonly keptSessions?: KeptSessionStore;
}) => PressHost;
let facade: typeof InProcess;

before(async () => {
  await loadDebugStepsPage();
  const module = await loadPlayerModule("player/vue/src/session/usePlayerSession.ts");
  // EVIDENCE: validation: Vite loaded the real source module; this is the part of its host API the tests use.
  usePlayerSession = module.usePlayerSession as typeof usePlayerSession;
  // EVIDENCE: validation: the bundle the composable runs in, whose facade makes its hosts.
  facade = (await loadPlayerModule("tests/helpers/bridge/in-process.ts")) as typeof facade;
});

const BUILD = { commit: null, dirty: null, mode: null, appVersion: null };
const button = (name: string, body = `say "${name}", instant`) =>
  `let ${name} = showPermanentButton "${name}" {\n  ${body}\n}`;
const lines = (...source: string[]) =>
  [...source, 'say "back", instant', 'showButton "End"', "exit"].join("\n");
const said = (host: Pick<PressHost, "session">) =>
  host.session.value?.transcriptEntries.map((entry) => entry.text) ?? [];
const busy = (host: PressHost) => host.permanentButtons.value.map((shown) => shown.busy);

/** A provider whose writes each wait until the test lets them go (`writes`). */
function gatedStorage(scope = "presses") {
  const writes: (() => void)[] = [];
  const data = new Map<string, SerializableRuntimeValue>();
  const provider: ScriptStorageProvider = {
    scope,
    load: async () => [...data].map(([key, value]) => ({ key, value })),
    write: async (key, value) => {
      await new Promise<void>((resolve) => writes.push(resolve));
      data.set(key, value);
    },
    replace: async () => {},
    move: async () => {},
    clear: async () => {},
  };
  return { writes, provider };
}

/** A Playroom on its own in-process host, `wrapPort` its port's gate. */
async function mount(
  context: TestContext,
  options: {
    readonly scriptStorage?: ScriptStorageProvider;
    readonly keptSessions?: KeptSessionStore;
  } = {},
  wrapPort?: ReturnType<typeof replies>["wrapPort"],
) {
  const bridge = facade.createInProcessBackend(BUILD, {
    packageBuild: servedBuild,
    ...(wrapPort === undefined ? {} : { wrapPort }),
  });
  const scope = effectScope();
  const host = scope.run(() => usePlayerSession({ bridge: Promise.resolve(bridge), ...options }))!;
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    scope.stop();
    bridge.client.terminate();
  };
  context.after(close);
  await host.bridge;
  if (options.scriptStorage !== undefined) await host.loadScriptStorage();
  return { bridge, host, close };
}

async function start(host: PressHost, bridge: PlayerBridge, source: string, kept = false) {
  const prepared = await sourceStart(bridge, source, () => ({
    ...host.scriptStorageOptions(),
    wallClockMs: 0,
  }));
  if (kept) await host.prepareScript(prepared.plan, prepared);
  else host.prepare(prepared);
  await host.activate();
  return prepared;
}

/** A at 100 queues its block behind the write, which holds the scene there; B at 101 waits for its time. */
async function heldPair(
  host: Pick<PressHost, "session" | "pressPermanentButton">,
  clock: ReturnType<typeof sceneClock>,
) {
  clock.advance(100);
  await host.pressPermanentButton(1);
  clock.advance(1);
  await host.pressPermanentButton(2);
  const { currentSessionTimeMs, observedSessionTimeMs } = host.session.value!.state;
  assert.deepEqual([currentSessionTimeMs, observedSessionTimeMs], [100, 101]);
}

test("a click shows its button inactive from the click until its block ends", async (context) => {
  browser(context);
  const clock = sceneClock(context);
  const storage = gatedStorage();
  const gate = replies();
  const { host, bridge } = await mount(context, { scriptStorage: storage.provider }, gate.wrapPort);
  await start(host, bridge, lines(button("a"), button("b"), 'save 1 as "seen"'));
  await until(() => storage.writes.length === 1, "the write waits", "host");
  clock.advance(100);
  await host.pressPermanentButton(1);
  clock.advance(1);
  const reply = gate.hold("pressPermanentButton");
  const pressing = host.pressPermanentButton(2);
  const release = await reply;
  assert.deepEqual(busy(host), [true, true], "inactive while its click is on its way");
  release();
  await pressing;
  assert.deepEqual(busy(host), [true, true], "inactive while its click waits for its time");
  storage.writes[0]!();
  await until(() => said(host).includes("b"), "b's block ran", "host");
  assert.deepEqual(said(host), ["a", "back", "b"]);
  assert.deepEqual(busy(host), [false, false]);
  assert.equal(host.hostError.value, null);
});

test("a click waiting for its time when the page is kept and reloaded runs once after the reload", async (context) => {
  const surface = browser(context);
  const clock = sceneClock(context);
  const storage = gatedStorage();
  const kept = memoryKeptSessionStore();
  const options = { scriptStorage: storage.provider, keptSessions: kept };
  const first = await mount(context, options);
  const source = lines(button("a"), button("b"), 'save 1 as "seen"');
  await start(first.host, first.bridge, source, true);
  await until(() => storage.writes.length === 1, "the write waits", "host");
  await heldPair(first.host, clock);
  surface.hideAndShow();
  const keptAt = async () => {
    const snapshot = (await kept.session(storage.provider.scope))?.snapshotJson;
    // EVIDENCE: test-only: the kept session's JSON text, a save whose state holds its observed time.
    const saved = (typeof snapshot === "string" ? JSON.parse(snapshot) : {}) as {
      readonly state?: { readonly observedSessionTimeMs?: number };
    };
    return saved.state?.observedSessionTimeMs;
  };
  for (let tries = 0; (await keptAt()) !== 101; tries += 1) {
    assert.ok(tries < 250, "the page kept the session with B's click");
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  first.close();
  const second = await mount(context, options);
  const prepared = await sourceStart(second.bridge, source, () => ({
    ...second.host.scriptStorageOptions(),
    wallClockMs: 0,
  }));
  await second.host.prepareScript(prepared.plan, prepared);
  assert.equal(second.host.activation.value, "continue");
  await second.host.activate();
  await until(() => storage.writes.length === 2, "the reload writes again", "host");
  storage.writes[1]!();
  await until(() => said(second.host).includes("b"), "B's block ran", "host");
  assert.deepEqual(said(second.host), ["a", "back", "b"]);
  assert.deepEqual(busy(second.host), [false, false]);
});

test("the reply to an earlier run's click changes nothing of a later run's click of the same button", async (context) => {
  browser(context);
  const clock = sceneClock(context);
  const gate = replies();
  const { host, bridge } = await mount(context, {}, gate.wrapPort);
  await start(
    host,
    bridge,
    [
      'let old = showPermanentButton "Old" {\n  say "old", instant\n}',
      'showButton "End"',
      "exit",
    ].join("\n"),
  );
  const firstLineage = host.session.value!.lineage;
  const oldReply = gate.hold("pressPermanentButton");
  clock.advance(100);
  const oldClick = host.pressPermanentButton(1);
  const releaseOld = await oldReply;
  const started = start(
    host,
    bridge,
    [
      'let fresh = showPermanentButton "New" {\n  say "new", instant\n}',
      'showButton "End"',
      "exit",
    ].join("\n"),
  );
  await until(
    () => host.session.value !== null && host.session.value.lineage !== firstLineage,
    "the new run shows",
    "host",
  );
  const observation = gate.hold("observeInput");
  clock.advance(1);
  const newClick = host.pressPermanentButton(1);
  const releaseObservation = await observation;
  releaseOld();
  await oldClick;
  assert.deepEqual(
    busy(host),
    [true],
    "the earlier run's reply leaves the later click's button inactive",
  );
  releaseObservation();
  await newClick;
  await started;
  await until(() => said(host).includes("new"), "the new run's block ran", "host");
  assert.deepEqual(said(host), ["new"]);
  assert.equal(host.hostError.value, null);
});

test("a click waiting for its time survives a random draw paused in an earlier click's block", async (context) => {
  browser(context);
  const clock = sceneClock(context);
  const storage = gatedStorage("test");
  const source = lines(
    button("a"),
    button("b", 'let won = chance(50)\n  say "b", instant'),
    button("c"),
    'save 1 as "seen"',
  );
  const forms = formsOf(source);
  const repositories = stores();
  const { player, debug } = await page(
    context,
    { ...repositories, debugRooms: { ...repositories.debugRooms, values: () => storage.provider } },
    forms.debug,
    true,
    forms.release,
  );
  await until(
    () => debug.random.value?.available.value === true,
    "Choose outcomes is offered",
    "host",
  );
  debug.random.value!.enabled.value = true;
  await player.activate();
  await until(() => storage.writes.length === 1, "the write waits", "host");
  await heldPair(player, clock);
  clock.advance(2);
  await player.pressPermanentButton(3);
  storage.writes[0]!();
  await until(() => player.randomDraw.value !== null, "B's block pauses at its draw", "host");
  await player.resolveRandomDraw(player.randomDraw.value!.drawId, "natural");
  await until(() => said(player).includes("c"), "C's block ran", "host");
  assert.deepEqual(said(player), ["a", "back", "b", "c"]);
});
