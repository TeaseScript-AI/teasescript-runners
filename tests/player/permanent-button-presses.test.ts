import assert from "node:assert/strict";
import test, { before, type TestContext } from "node:test";
import { effectScope, type Ref } from "vue";

import type { PlayerBridge } from "../../player/runtime/player-bridge.js";
import type { PlayerSession } from "../../player/runtime/runtime-view.js";
import type * as InProcess from "../helpers/bridge/in-process.js";
import { servedBuild } from "../helpers/player/build-registry.js";
import {
  browser,
  loadDebugStepsPage,
  replies,
  sceneClock,
} from "../helpers/player/debug-steps-page.js";
import { loadPlayerModule } from "../helpers/player-modules.js";
import { sourceStart, type PlanStart } from "../helpers/prepared-plan.js";
import { until } from "../helpers/player/worker-topology.js";

/*
 * A permanent button's click through the Playroom (#3708): the button shows inactive from the click until its block ends,
 * and a reply of an earlier run changes nothing of a later one.
 */

interface PressHost {
  readonly session: Readonly<Ref<PlayerSession | null>>;
  readonly hostError: Readonly<Ref<string | null>>;
  readonly permanentButtons: Readonly<
    Ref<readonly { readonly buttonId: number; readonly busy: boolean }[]>
  >;
  readonly bridge: Promise<PlayerBridge>;
  prepare(create: PlanStart): void;
  activate(): Promise<void>;
  pressPermanentButton(buttonId: number): Promise<void>;
}
let usePlayerSession: (options: { readonly bridge: Promise<PlayerBridge> }) => PressHost;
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

/** A Playroom on its own in-process host, `wrapPort` its port's gate. */
async function mount(context: TestContext, wrapPort?: ReturnType<typeof replies>["wrapPort"]) {
  const bridge = facade.createInProcessBackend(BUILD, {
    packageBuild: servedBuild,
    ...(wrapPort === undefined ? {} : { wrapPort }),
  });
  const scope = effectScope();
  const host = scope.run(() => usePlayerSession({ bridge: Promise.resolve(bridge) }))!;
  context.after(() => {
    scope.stop();
    bridge.client.terminate();
  });
  await host.bridge;
  return { bridge, host };
}

async function start(host: PressHost, bridge: PlayerBridge, source: string) {
  host.prepare(await sourceStart(bridge, source, () => ({ wallClockMs: 0 })));
  await host.activate();
}

test("a click shows its button inactive from the click until its block ends", async (context) => {
  browser(context);
  const clock = sceneClock(context);
  const gate = replies();
  const { host, bridge } = await mount(context, gate.wrapPort);
  await start(host, bridge, lines(button("a"), button("b", 'wait 1 s\n  say "b", instant')));
  clock.advance(100);
  const reply = gate.hold("pressPermanentButton");
  const pressing = host.pressPermanentButton(2);
  const release = await reply;
  assert.deepEqual(busy(host), [false, true], "inactive while its click is on its way");
  release();
  await pressing;
  assert.deepEqual(busy(host), [false, true], "inactive while its block runs");
  clock.advance(1_000);
  await until(() => said(host).includes("b"), "b's block ran", "host");
  assert.deepEqual(busy(host), [false, false]);
  assert.equal(host.hostError.value, null);
});

test("the reply to an earlier run's click changes nothing of a later run's click of the same button", async (context) => {
  browser(context);
  const clock = sceneClock(context);
  const gate = replies();
  const { host, bridge } = await mount(context, gate.wrapPort);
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
