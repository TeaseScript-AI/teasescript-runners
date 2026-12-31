import assert from "node:assert/strict";
import baseTest, { after, before, type TestContext } from "node:test";
import { effectScope, type Ref } from "vue";
import { DEMO_PLAYER_PROFILE } from "../../player/demo-player-profile.js";
import { DEFAULT_TEMPORAL_CONTEXT, type TemporalContext } from "../../src/temporal.js";
import type * as InProcess from "../helpers/bridge/in-process.js";
import type { ScriptStorageProvider } from "../../player/persistence/script-storage.js";
import type { PlayerBridge } from "../../player/runtime/player-bridge.js";
import {
  activePlayerRuntimeCapture,
  activePlayerRuntimeInteraction,
  playerRuntimeForeground,
  type PlayerSession,
} from "../../player/runtime/runtime-view.js";
import { loadPlayerModule } from "../helpers/player-modules.js";
import { loadTopology, topologyBridge } from "../helpers/player/worker-topology.js";
import type { PlanStart } from "../helpers/prepared-plan.js";
import { skipping } from "../helpers/core-refusals.js";
import { answeringBridge } from "../helpers/bridge/untyped.js";

const test = skipping(baseTest, import.meta.url);

/*
 * The development preview's Start of a fixed scenario (`scenarioStart.ts`): its generated code built in the engine's host
 * at page setup, from the host's own copy of the source, then a Start prepared with the options it reads at the click.
 */

const SCENARIOS = ["opening", "camera", "viewfinder", "buttons"] as const;
type Scenario = (typeof SCENARIOS)[number];

interface ScenarioPlayer {
  readonly session: Readonly<Ref<PlayerSession | null>>;
  readonly hostError: Readonly<Ref<string | null>>;
  readonly bridge: Promise<PlayerBridge>;
  prepare(create: PlanStart): void;
  prepareScript(plan: string, create: PlanStart): Promise<void>;
  activate(): Promise<void>;
  loadScriptStorage(): Promise<void>;
}
let usePlayerSession: (options: {
  readonly bridge: Promise<PlayerBridge>;
  readonly scriptStorage?: ScriptStorageProvider;
}) => ScenarioPlayer;
let prepareScenario: (
  player: ScenarioPlayer,
  name: Scenario,
  options?: { readonly storage?: boolean },
) => Promise<void>;
let createInProcessBackend: typeof InProcess.createInProcessBackend;
const restore: (() => void)[] = [];
before(async () => {
  const session = await loadPlayerModule("player/vue/src/session/usePlayerSession.ts");
  const scenario = await loadPlayerModule("player/vue/src/development/scenarioStart.ts");
  const facade = await loadPlayerModule("tests/helpers/bridge/in-process.ts");
  assert.equal(typeof session.usePlayerSession, "function");
  assert.equal(typeof scenario.prepareScenario, "function");
  assert.equal(typeof facade.createInProcessBackend, "function");
  // EVIDENCE: validation: Vite loaded the real source modules and the exports are callable; these are their APIs.
  usePlayerSession = session.usePlayerSession as typeof usePlayerSession;
  // EVIDENCE: validation: checked as a function above, from the same bundle.
  prepareScenario = scenario.prepareScenario as typeof prepareScenario;
  // EVIDENCE: validation: checked as a function above, from the bundle the composable runs in.
  createInProcessBackend = facade.createInProcessBackend as typeof createInProcessBackend;
  await loadTopology();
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
    restore.push(() => {
      if (previous) Object.defineProperty(globalThis, name, previous);
      else Reflect.deleteProperty(globalThis, name);
    });
  }
});
after(() => {
  for (const undo of restore) undo();
});

const BUILD = { commit: null, dirty: null, mode: null, appVersion: null };

/** What Debug's trace view reads, of which a session of generated code answers only its variables. */
const TRACE_VIEW = {
  request: {
    messages: { limit: 20, openNewest: true },
    selected: null,
    variables: { filter: "", pages: {} },
    image: true,
    trees: {},
  },
};

/**
 * A Playroom on a new in-process host whose requests, Start preparations and storage reads are recorded in order, with
 * each `prepare`'s source; with `refuse`, the host's `prepare` fails with it instead.
 */
function scenarioPlayer(
  context: TestContext,
  entries: readonly [string, number][] = [],
  temporalContext?: () => TemporalContext,
  refuse?: Error,
) {
  const bridge = createInProcessBackend(BUILD);
  const order: string[] = [];
  const started: unknown[] = [];
  const sources: unknown[] = [];
  const request = bridge.client.request.bind(bridge.client);
  context.mock.method(bridge.client, "request", (...args: Parameters<typeof request>) => {
    order.push(`request ${args[0]}`);
    const sent = args[1];
    if (args[0] === "start" && typeof sent === "object" && sent !== null && "options" in sent)
      started.push(sent.options);
    if (args[0] === "prepare" && typeof sent === "object" && sent !== null && "source" in sent) {
      sources.push(sent.source);
      if (refuse !== undefined) return Promise.reject(refuse);
    }
    return request(...args);
  });
  const storage: ScriptStorageProvider = {
    scope: "scenario",
    load: async () => {
      order.push("storage read");
      return entries.map(([key, value]) => ({ key, value }));
    },
  };
  const scope = effectScope();
  const player = scope.run(() =>
    usePlayerSession({
      bridge: Promise.resolve(bridge),
      scriptStorage: storage,
      ...(temporalContext === undefined ? {} : { temporalContext }),
    }),
  )!;
  context.after(() => {
    scope.stop();
    bridge.client.terminate();
  });
  const prepared: PlanStart[] = [];
  const prepare = player.prepare.bind(player);
  context.mock.method(player, "prepare", (create: PlanStart) => {
    order.push("prepare Start");
    prepared.push(create);
    prepare(create);
  });
  const prepareScript = player.prepareScript.bind(player);
  context.mock.method(player, "prepareScript", (plan: string, create: PlanStart) => {
    order.push("prepare script");
    prepared.push(create);
    return prepareScript(plan, create);
  });
  return { bridge, player, order, prepared, scope, started, sources };
}

test("a scenario is built once in the engine's host by its name, then prepares a Start, not a script, of generated code", async (context) => {
  const { bridge, player, order, sources } = scenarioPlayer(context);
  await prepareScenario(player, "opening");
  assert.deepEqual(order, ["request prepare", "prepare Start"]);
  assert.deepEqual(sources, [{ kind: "scenario", name: "opening" }], "the name, never its source");
  await player.activate();
  const session = player.session.value;
  assert.ok(session, "the Start's session");
  assert.equal(player.hostError.value, null);
  // Only a session of generated code answers its variables without a value trace.
  const view = await bridge.debugView(session, TRACE_VIEW.request, null);
  assert.equal(view.traceId, null);
  assert.notEqual(view.variables, null, "a session of generated code");
});

test("a scenario's Start reads the click's zone, presentation and clock and the demo profile; with storage, the stored values too", async (context) => {
  // The player's zone and presentation, distinct at each moment: the preparation, the options' read, the click and
  // after it.
  const temporalAt = (
    name: string,
    initialOffsetSeconds: number,
    hourCycle: TemporalContext["presentation"]["hourCycle"],
  ): TemporalContext => ({
    zone: { name, initialOffsetSeconds, transitions: [] },
    presentation: { ...DEFAULT_TEMPORAL_CONTEXT.presentation, hourCycle },
  });
  const atPreparation = temporalAt("Europe/Amsterdam", 3_600, "h11");
  const atRead = temporalAt("Europe/London", 0, "h12");
  const atClick = temporalAt("Asia/Tokyo", 32_400, "h23");
  const afterClick = temporalAt("America/New_York", -18_000, "h24");
  for (const storage of [false, true]) {
    await context.test(storage ? "with storage" : "without storage", async (subtest) => {
      let temporal = atPreparation;
      const { player, prepared, started } = scenarioPlayer(subtest, [["kept", 4]], () => temporal);
      if (storage) await player.loadScriptStorage();
      await prepareScenario(player, "camera", { storage });
      let now = 1_000;
      temporal = atRead;
      subtest.mock.method(Date, "now", () => now);
      const options = prepared[0]!.options();
      now = 2_000;
      temporal = atClick;
      assert.equal(options.wallClockMs, 1_000, "the clock as the options are read");
      assert.ok(options.temporalContext, "the zone and presentation");
      assert.deepEqual(
        options.temporalContext,
        atRead,
        "the zone and presentation as the options are read",
      );
      assert.deepEqual(options.playerProfile, DEMO_PLAYER_PROFILE);
      assert.deepEqual(
        options.scriptStorage,
        storage ? [{ key: "kept", value: 4 }] : undefined,
        "the stored values exactly with storage",
      );
      const activating = player.activate();
      now = 3_000;
      temporal = afterClick;
      await activating;
      assert.equal(started.length, 1);
      // EVIDENCE: fixture: a `start` request carries the Start's options (`start`'s argument check, ops/session.ts).
      const sent = started[0] as typeof options;
      assert.equal(sent.wallClockMs, 2_000, "the clock at the click");
      assert.deepEqual(sent.temporalContext, atClick, "the zone and presentation at the click");
      assert.deepEqual(sent.playerProfile, DEMO_PLAYER_PROFILE);
      assert.deepEqual(
        sent.scriptStorage,
        storage ? [{ key: "kept", value: 4 }] : undefined,
        "the stored values exactly with storage",
      );
    });
  }
});

test("a scenario with storage reads the stored values before it is prepared", async (context) => {
  const { player, order } = scenarioPlayer(context);
  await prepareScenario(player, "camera", { storage: true });
  assert.deepEqual(order, ["storage read", "request prepare", "prepare script"]);
});

test("a scenario the engine's host does not build is the Playroom's error stop, and prepares no Start", async (context) => {
  const refusal = new Error("The host refused to build the scenario.");
  const { player, order } = scenarioPlayer(context, [], undefined, refusal);
  const logged = context.mock.method(console, "error", () => {});
  await prepareScenario(player, "buttons");
  assert.deepEqual(order, ["request prepare"]);
  assert.equal(player.hostError.value, "Error");
  assert.ok(
    logged.mock.calls.some((call) => call.arguments.some((argument) => argument === refusal)),
    "the stop reports the host's refusal",
  );
});

test("a page whose scope ended before the host's reply prepares no Start and reports nothing", async (context) => {
  const { player, order } = scenarioPlayer(context);
  const page = effectScope();
  const preparing = page.run(() => prepareScenario(player, "opening"))!;
  page.stop();
  await preparing;
  assert.deepEqual(order, ["request prepare"]);
  assert.equal(player.hostError.value, null);
});

test("each scenario plays to its end on generated code on the engine's Worker", async (context) => {
  for (const name of SCENARIOS)
    await context.test(name, async (subtest) => {
      const { bridge } = await topologyBridge(subtest, "worker");
      const reply = await bridge.client.request("prepare", { source: { kind: "scenario", name } });
      assert.equal(reply.result.kind, "prepared");
      if (reply.result.kind !== "prepared") return;
      let session = await bridge.start(
        reply.result.plan,
        { wallClockMs: 0, temporalContext: DEFAULT_TEMPORAL_CONTEXT },
        false,
      );
      // As a player: each medium loads, the camera is unavailable, and the first choice or button is taken.
      const loaded = new Set<number>();
      for (let step = 1; step <= 20 && session.state.status !== "halted"; step += 1) {
        for (const medium of session.state.media)
          if (!medium.loaded && !loaded.has(medium.mediaId)) {
            loaded.add(medium.mediaId);
            await bridge.request(session, "reportMediaLoad", {
              mediaId: medium.mediaId,
              report: { kind: "loaded", durationMs: 1_000 },
            });
            session = bridge.latest(session)!;
          }
        await bridge.request(session, "observeTime", { atMs: step * 2_000, media: [] });
        session = bridge.latest(session)!;
        const capture = activePlayerRuntimeCapture(session.state);
        const action = activePlayerRuntimeInteraction(session.state);
        const foreground = playerRuntimeForeground(session);
        if (capture !== null)
          await bridge.request(session, "answerCapture", {
            actionId: capture.actionId,
            answer: { kind: "unavailable", reason: "denied" },
            held: null,
          });
        else if (action !== null && foreground?.kind === "choose")
          await answeringBridge(bridge).request(session, "selectChoice", {
            actionId: action.actionId,
            optionId: foreground.options[0]!.id,
            input: "button",
          });
        else if (action !== null && foreground?.kind === "show-button")
          await answeringBridge(bridge).request(session, "activateButton", {
            actionId: action.actionId,
            input: "button",
          });
        session = bridge.latest(session)!;
      }
      assert.equal(session.state.status, "halted");
      assert.equal(session.state.failure, null);
    });
});
