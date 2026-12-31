import assert from "node:assert/strict";
import test from "node:test";

import { compilePlayerProject } from "../../player/runtime/compile-project.js";
import { BridgeRequestError, connectBridge } from "../../player/engine-bridge/client.js";
import { hatch, inProcessBridge } from "../helpers/bridge/in-process.js";
import { nodeWorkerPort } from "../../player/engine-bridge/node-client.js";
import type { CheckpointCapture, KeepCapture } from "../../player/engine-bridge/ops/persistence.js";
import {
  playerBridgeOps,
  type PackageBuild,
  type PrepareResult,
} from "../../player/engine-bridge/player-ops.js";
import { keptBuildIdentityText } from "../../player/persistence/kept-build-identity.js";
import { PlayerBridge } from "../../player/runtime/player-bridge.js";
import {
  createPlayerRuntimeRestorePoint,
  playerRuntimeKeptStateJson,
} from "../../player/runtime/runtime-adapter.js";
import type { PlayerSession } from "../../player/runtime/runtime-view.js";
import type { InstructionPlan } from "../../src/index.js";
import { GENERATOR_VERSION } from "../../src/compiler/javascript/model.js";
import { INSTRUCTION_PLAN_VERSION } from "../../src/plan/model.js";
import { validatedPlanSha256 } from "../../src/plan/plan-hash.js";
import { RUNTIME_ABI } from "../../src/runtime/entries/abi.js";
import { DEFAULT_TEMPORAL_CONTEXT } from "../../src/temporal.js";
import { NO_MARKS } from "../../player/debug/debug-history-marks.js";
import { serveBuild, servedBuild } from "../helpers/player/build-registry.js";
import { buildOfPlan } from "../helpers/player/generated-builds.js";
import { asMalformed } from "../helpers/bridge/untyped.js";

/*
 * The ops that read what the Playroom keeps and exports of a session of generated code in the host after the session's
 * earlier requests, restore a kept session there, and keep the plan's text in the host. They give what the adapter gives
 * in the main realm, in-process and over a Worker.
 */

const BUILD = { commit: null, dirty: null, mode: null, appVersion: null };
const PLAYER_WORKER = new URL("../../player/engine-bridge/node-worker.js", import.meta.url);
const START = { wallClockMs: 0, temporalContext: DEFAULT_TEMPORAL_CONTEXT };

/** Timers, a save, a deep value and a question: a state with something of everything a kept session holds. */
const SCRIPT = [
  // Under 256, the list nesting from which the type checker refuses the script (TSC014, #6874).
  `let deep = ${"[".repeat(200)}1${"]".repeat(200)}`,
  'timer async 30 s { say "late", instant }',
  'say "One"',
  "wait 2 s",
  "let n = randomInteger(1..=6)",
  'say "rolled ${n}", instant',
  'let go = askChoice "Go"',
  "exit",
].join("\n");
const PLAN = compilePlayerProject(SCRIPT).plan!;
const OTHER = compilePlayerProject('say "other"\nexit').plan!;
const ENDING = compilePlayerProject('say "x", instant\nexit').plan!;

/** The generated builds of this file's plans, by id, which its hosts load as a package's. */
const BUILDS: Record<string, PackageBuild> = {};
const ids = new Map<InstructionPlan, string>();
for (const plan of [PLAN, OTHER, ENDING]) {
  const build = buildOfPlan(plan);
  const id = serveBuild(build);
  BUILDS[id] = build;
  ids.set(plan, id);
}

/** What a kept session of `plan`'s build holds in place of its JSON: the build's code identity and revision. */
const identity = (plan: InstructionPlan) =>
  keptBuildIdentityText({
    plan: `sha256:${validatedPlanSha256(plan)}`,
    planVersion: INSTRUCTION_PLAN_VERSION,
    generator: GENERATOR_VERSION,
    runtimeAbi: RUNTIME_ABI,
  });
const PLAN_TEXT = identity(PLAN);

/** `plan`'s token in the host of `bridge`, prepared as a package's build. */
async function prepared(bridge: PlayerBridge, plan = PLAN): Promise<string> {
  const id = ids.get(plan)!;
  const reply = await bridge.client.request("prepare", { source: { kind: "package", id } });
  // EVIDENCE: validation: `prepare` replies from the same build with its result.
  const result = reply.result as PrepareResult;
  assert.equal(result.kind, "prepared");
  const token = result.kind === "prepared" ? result.plan : "";
  const text = await bridge.client.request("planText", { plan: token }).then(
    ({ result: held }) => held,
    () => null,
  );
  assert.equal(text, identity(plan), "the host holds the plan's build");
  return token;
}

const inProcess = () => inProcessBridge(undefined, servedBuild);

type Captured = Extract<KeepCapture, { readonly kind: "captured" }>;

/** A keep's capture of `session`, with the held plan `plan`'s JSON when given; it must capture the state. */
async function keepOf(
  bridge: PlayerBridge,
  session: PlayerSession,
  plan: string | null,
): Promise<Captured> {
  const keep = await bridge.read(session, "captureKeep", { plan });
  if (keep.kind !== "captured") assert.fail(`The capture gave ${keep.kind}.`);
  return keep;
}

const worker = async () =>
  new PlayerBridge(await connectBridge(nodeWorkerPort(PLAYER_WORKER, BUILD, BUILDS), BUILD));

/** Runs `body` on a Node Worker; terminates the Worker after. */
async function onWorker<T>(body: (bridge: PlayerBridge) => Promise<T>): Promise<T> {
  const remote = await worker();
  try {
    return await body(remote);
  } finally {
    remote.client.terminate();
  }
}

test("a Worker keep capture includes the build identity when requested", async () => {
  // The plan's text is its build's identity; a capture without it carries none.
  const [first, second] = await onWorker(async (bridge) => {
    const plan = await prepared(bridge);
    const session = await bridge.start(plan, START, false);
    return [await keepOf(bridge, session, plan), await keepOf(bridge, session, null)];
  });
  assert.equal(first!.planJson, PLAN_TEXT, "the requested capture's identity");
  assert.equal(second!.planJson, null, "an unrequested capture carries none");
});

test("a capture's bytes are what the adapter writes of the host's session, and its events end at its cursor", async () => {
  const bridge = await inProcess();
  const plan = await prepared(bridge);
  const session = await bridge.start(plan, START, false);
  await bridge.request(session, "observeTime", { atMs: 2_500, media: [] });
  const shown = bridge.latest(session)!;
  const keep = await keepOf(bridge, shown, null);
  const point = await bridge.read(shown, "captureCheckpoint");
  assert.equal(
    keep.snapshotJson,
    hatch(shown, (held) => playerRuntimeKeptStateJson(held)),
  );
  assert.equal(
    point.checkpointJson,
    hatch(shown, (held) => createPlayerRuntimeRestorePoint(held).checkpointJson),
  );
  assert.deepEqual([keep.revision, keep.eventsThrough], [shown.revision, shown.events.length]);
});

test("a read waits for the session's earlier requests, so it shows what was posted before it", async () => {
  const bridge = await worker();
  try {
    const plan = await prepared(bridge);
    const session = await bridge.start(
      plan,
      { ...START, scriptStorage: [], persistentScriptStorage: true },
      false,
    );
    // Posted together: an observation, Debug's storage edit waiting for its reply, then the read, which follows both.
    const observed = bridge.request(session, "observeTime", { atMs: 1_000, media: [] });
    const edited = bridge.request(session, "applyStorageEdit", {
      key: "edited",
      value: 7,
      expected: null,
    });
    const read = keepOf(bridge, session, null);
    await Promise.all([observed, edited]);
    const keep = await read;
    const shown = bridge.latest(session)!;
    assert.deepEqual([keep.revision, keep.eventsThrough], [shown.revision, shown.events.length]);
    assert.match(keep.snapshotJson, /"key":"edited"/u);
  } finally {
    bridge.client.terminate();
  }
});

test("a read works after a Playroom error stop, at the stop line, which the session's own ops cannot pass", async () => {
  const bridge = await inProcess();
  const plan = await prepared(bridge);
  const session = await bridge.start(plan, START, false);
  await bridge.request(session, "observeTime", { atMs: 1_000, media: [] });
  await bridge.halt(session);
  const shown = bridge.latest(session)!;
  const keep = await keepOf(bridge, shown, null);
  assert.deepEqual([keep.revision, keep.eventsThrough], [shown.revision, shown.events.length]);
  await assert.rejects(
    bridge.request(shown, "observeTime", { atMs: 2_000, media: [] }),
    (error: unknown) => error instanceof BridgeRequestError && error.code === "halted",
  );
});

test("a read of a released session finds none: a keep's capture answers gone, a checkpoint's refuses", async () => {
  const bridge = await inProcess();
  const plan = await prepared(bridge);
  const session = await bridge.start(plan, START, false);
  bridge.release(session);
  assert.deepEqual(await bridge.read(session, "captureKeep", { plan }), { kind: "gone" });
  const error = await bridge.read(session, "captureCheckpoint").catch((caught: unknown) => caught);
  assert.ok(error instanceof BridgeRequestError);
  assert.deepEqual([error.kind, error.name], ["engine", "SessionGoneError"]);
});

/** The name and message of `restoreKept`'s refusal of `plan` once the connection let go of it (`teardown`). */
async function letGo(
  bridge: PlayerBridge,
  plan: string,
  planJson: string,
): Promise<readonly [string, string]> {
  await bridge.client.request("teardown", null);
  const gone = await bridge
    .restoreKept(plan, planJson, "{}", [], NO_MARKS)
    .catch((caught: unknown) => caught);
  assert.ok(gone instanceof BridgeRequestError);
  return [gone.name, gone.message];
}

test("a kept session restores against the held plan; another plan, an ended session, a damaged state and a plan let go of do not", async () => {
  const played = await onWorker(async (bridge) => {
    const plan = await prepared(bridge);
    const session = await bridge.start(plan, START, false);
    await bridge.request(session, "observeTime", { atMs: 2_500, media: [] });
    const shown = bridge.latest(session)!;
    const keep = await keepOf(bridge, shown, plan);
    const events = shown.events.slice(0, keep.eventsThrough);
    const restored = await bridge.restoreKept(
      plan,
      keep.planJson!,
      keep.snapshotJson,
      events,
      NO_MARKS,
    );
    assert.ok(typeof restored === "object");
    const otherPlan = await bridge.restoreKept(
      plan,
      identity(OTHER),
      keep.snapshotJson,
      events,
      NO_MARKS,
    );
    const damaged = await bridge
      .restoreKept(plan, keep.planJson!, '{"broken":true}', events, NO_MARKS)
      .catch((error: unknown) => error);
    assert.ok(damaged instanceof BridgeRequestError);
    // An ended session: the same script's state after it exits.
    const ending = await prepared(bridge, ENDING);
    const ended = await bridge.start(ending, START, false);
    const endedKeep = await keepOf(bridge, ended, ending);
    const endedOutcome = await bridge.restoreKept(
      ending,
      endedKeep.planJson!,
      endedKeep.snapshotJson,
      ended.events,
      NO_MARKS,
    );
    return {
      restored: {
        revision: restored.revision,
        state: restored.state,
        events: [...restored.events],
      },
      restoredJson: await keepOf(bridge, restored, null),
      otherPlan,
      damaged: [damaged.name, damaged.code, damaged.info],
      endedOutcome,
      keptJson: keep.snapshotJson,
      gone: await letGo(bridge, plan, keep.planJson!),
    };
  });
  assert.equal(played.otherPlan, "otherPlan");
  assert.equal(played.endedOutcome, "ended");
  assert.equal(played.damaged[0], "CheckpointError");
  // A plan let go of: the restore finds no plan.
  assert.deepEqual(played.gone, ["Error", "No plan 'p1' is held."]);
  // Restored, nothing ran: the state is the one kept.
  assert.equal(played.restoredJson.snapshotJson, played.keptJson);
});

test("a session-free read names an op of ReadOps, with that op's arguments, and resolves to its result", () => {
  const typed = async (bridge: PlayerBridge, session: PlayerSession) => {
    const keep: KeepCapture = await bridge.read(session, "captureKeep", { plan: null });
    const checkpoint: CheckpointCapture = await bridge.read(session, "captureCheckpoint");
    // @ts-expect-error -- no read op of that name.
    await bridge.read(session, "planText", { plan: "p1" });
    // @ts-expect-error -- `captureKeep` takes its plan.
    await bridge.read(session, "captureKeep", {});
    return [keep, checkpoint];
  };
  assert.equal(typeof typed, "function");
});

test("a kept session's events are checked at the op: an unknown kind, a malformed sequence or a reversed log is refused", async () => {
  await onWorker(async (bridge) => {
    const plan = await prepared(bridge);
    const session = await bridge.start(plan, START, false);
    await bridge.request(session, "observeTime", { atMs: 2_500, media: [] });
    const shown = bridge.latest(session)!;
    const keep = await keepOf(bridge, shown, plan);
    const events = shown.events.slice(0, keep.eventsThrough);
    for (const bad of [
      events.map((event, index) =>
        index === 0 ? { ...event, kind: "unrecognized-event" } : event,
      ),
      events.map((event, index) => (index === 0 ? { ...event, sequence: "x" } : event)),
      [...events].reverse(),
    ])
      await assert.rejects(
        bridge.client.request(
          "restoreKept",
          asMalformed({
            plan,
            planJson: keep.planJson,
            snapshotJson: keep.snapshotJson,
            events: bad,
            marks: NO_MARKS,
          }),
        ),
        /Malformed arguments/u,
      );
  });
});

test("every op that takes an event list checks it with one function at its boundary (`isEventLog`)", () => {
  const takers = Object.entries(playerBridgeOps())
    .filter(([, op]) => op.checkArguments.toString().includes("args.events"))
    .map(([name, op]) => [name, op.checkArguments.toString().includes("isEventLog(args.events)")]);
  assert.deepEqual(takers.sort(), [
    ["restoreKept", true],
    ["rewindBack", true],
    ["rewindForward", true],
  ]);
});
