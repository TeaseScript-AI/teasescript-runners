import assert from "node:assert/strict";
import test from "node:test";

import { NO_MARKS } from "../../player/debug/debug-history-marks.js";
import { HeldSession } from "../../player/engine-bridge/ops/session.js";
import { playerOpsContext } from "../../player/engine-bridge/player-ops.js";
import { connectBridge } from "../../player/engine-bridge/client.js";
import { nodeWorkerPort } from "../../player/engine-bridge/node-client.js";
import {
  advanceExportObservation,
  ensureRun,
  ExportObservation,
  runIncident,
  type Observation,
  type ObservedSession,
} from "../../player/engine-bridge/recording/export-observation.js";
import { PlayerBridge } from "../../player/runtime/player-bridge.js";
import { coverageGaps, product, type Coordinates } from "../helpers/family-coverage.js";
import {
  buildsOf,
  generatedBuildOf,
  generatedStart,
  preparedBuild,
} from "../helpers/player/generated-builds.js";

/*
 * The export observation (`recording/export-observation.ts`) over a Worker, after a storage edit or none (`AXES`): each
 * Playroom error stop's acknowledgement names that stop and the run's first incident, frozen at the publication the
 * first stop froze, with the save and edit mark it froze. The lifecycle ops are `player-bridge-recording-ops`'s; the
 * routes and runs, `player-recording-routes`' and `player-rewind-activations`'.
 */

const BUILD = { commit: null, dirty: null, mode: null, appVersion: null };
const PLAYER_WORKER = new URL("../../player/engine-bridge/node-worker.js", import.meta.url);
const NAME = 'let name = askText "Name?"\nsay "Hi ${name}", instant\nexit';
/** `NAME` as the development server builds a package, which each Worker here is given. */
const NAME_BUILD = generatedBuildOf(NAME);

const AXES = { edit: ["none", "edited"] } as const;
type Axis = keyof typeof AXES;
type Value<A extends Axis> = (typeof AXES)[A][number];

async function worker(): Promise<PlayerBridge> {
  return new PlayerBridge(
    await connectBridge(nodeWorkerPort(PLAYER_WORKER, BUILD, buildsOf(NAME_BUILD)), BUILD),
  );
}

interface Observed {
  /** Each stop's acknowledgement: its diagnostic identity and the run's incident. */
  readonly stops: readonly { readonly diagnostic: unknown; readonly incident: unknown }[];
  /** The saved value of the edit's key the stop froze, `absent` without it. */
  readonly stored: number | "absent";
  readonly edited: boolean;
}

async function runCase(c: { readonly [A in Axis]: Value<A> }): Promise<Observed> {
  const bridge = await worker();
  try {
    const plan = await preparedBuild(bridge, NAME_BUILD);
    const session = await bridge.start(plan, { wallClockMs: 0 }, false, undefined, {
      run: 1,
      retires: null,
    });
    if (c.edit === "edited")
      await bridge.request(session, "applyStorageEdit", {
        key: "edited",
        value: 1,
        expected: null,
      });
    // Two stops: the second acknowledges its own stop beside the first stop's incident.
    const acknowledged: Observed["stops"][number][] = [];
    for (const at of [1, 2]) {
      const { result } = await bridge.client.signal(
        "halt",
        { error: "TypeError", run: 1, stop: at, retires: null },
        session.id,
      );
      // EVIDENCE: validation: a Playroom error stop's acknowledgement carries these (`HeldSession.atStop`).
      const { diagnostic, incident } = result as { diagnostic: unknown; incident: unknown };
      acknowledged.push({ diagnostic, incident });
    }
    // What the stops froze: the session's save after them.
    const { checkpointJson } = await bridge.read(bridge.latest(session)!, "captureCheckpoint");
    // EVIDENCE: fixture: a session of generated code's save holds its state.
    const saved = (
      JSON.parse(checkpointJson) as {
        readonly state: { readonly scriptStorage: readonly { key: string; value: unknown }[] };
      }
    ).state.scriptStorage.find((entry) => entry.key === "edited");
    return {
      stops: acknowledged,
      stored: saved === undefined ? "absent" : Number(saved.value),
      edited: bridge.latest(session)!.marks.editedWhileDebugging != null,
    };
  } finally {
    bridge.client.terminate();
  }
}

/** What each case must give, from its coordinates alone. */
function expected(c: { readonly [A in Axis]: Value<A> }): Observed {
  const edited = c.edit === "edited";
  // The first stop's incident, at the publication it froze: the start's say and question, and an applied edit's event.
  const incident = {
    errorName: "TypeError",
    run: 1,
    stop: 1,
    revision: edited ? 2 : 1,
    eventsThrough: edited ? 3 : 2,
  };
  return {
    // Each stop names itself; the run's incident stays the first stop's.
    stops: [1, 2].map((stop) => ({ diagnostic: { run: 1, stop }, incident })),
    stored: edited ? 1 : "absent",
    edited,
  };
}

test("a Playroom error stop's acknowledgement names its stop and the run's first incident, as an edit left it", async () => {
  const cases = product({ ...AXES });
  const observed: Coordinates[] = [];
  for (const coordinates of cases) {
    // EVIDENCE: invariant: `product` gives the declared axes' values.
    const c = coordinates as { readonly [A in Axis]: Value<A> };
    assert.deepEqual(await runCase(c), expected(c), JSON.stringify(c));
    observed.push(coordinates);
  }
  assert.deepEqual(coverageGaps(product({ ...AXES }), observed, { tuples: true }), []);
});

test("the observation's deciding function keeps the first incident, and refuses every run that ended, also before it began", () => {
  const owner = new ExportObservation();
  const session: { run: number | null; observation: unknown } = { run: null, observation: null };
  const stop = (at: number, error = "TypeError", run = 1) => ({
    error,
    run,
    stop: at,
    retires: null,
  });
  // EVIDENCE: fixture: an observed session is its run and latest observation, which this literal has.
  const observed = session as ObservedSession;
  const steps: [string, unknown][] = [];
  const step = (name: string, observation: Observation) =>
    steps.push([name, advanceExportObservation(owner, observation)]);
  step("begin", { kind: "beginRun", run: 1, retires: null });
  step("bind", { kind: "bindSession", session: observed, run: owner.current });
  step("publish", { kind: "publication", session: observed, revision: 3, eventsThrough: 5 });
  step("stop requested", { kind: "stopRequested", stop: stop(1) });
  step("stop committed", {
    kind: "stopCommitted",
    stop: stop(1),
    session: { run: 1, revision: 3, eventsThrough: 5 },
  });
  step("second stop committed", {
    kind: "stopCommitted",
    stop: stop(2, "RangeError"),
    session: { run: 1, revision: 4, eventsThrough: 6 },
  });
  step("next run retires it", { kind: "beginRun", run: 2, retires: 1 });
  step("repeat of the live run's begin", { kind: "beginRun", run: 2, retires: 1 });
  step("stop of the live run", { kind: "stopRequested", stop: stop(1, "RangeError", 2) });
  step("its commit", { kind: "stopCommitted", stop: stop(1, "RangeError", 2), session: null });
  step("late begin of the retired run", { kind: "beginRun", run: 1, retires: null });
  step("late stop of the retired run", { kind: "stopRequested", stop: stop(3) });
  step("late commit of the retired run", {
    kind: "stopCommitted",
    stop: stop(3),
    session: { run: 1, revision: 5, eventsThrough: 7 },
  });
  step("retire", { kind: "retire", run: 2 });
  step("late retirement of an older run", { kind: "retire", run: 1 });
  step("begin after its retirement", { kind: "beginRun", run: 2, retires: 1 });
  step("retirement before the begin", { kind: "retire", run: 4 });
  step("begin retired before it was seen", { kind: "beginRun", run: 4, retires: 2 });
  step("a newer run", { kind: "beginRun", run: 5, retires: 4 });
  const incident = { errorName: "TypeError", run: 1, stop: 1, revision: 3, eventsThrough: 5 };
  assert.deepEqual(steps, [
    ["begin", { kind: "admitted" }],
    ["bind", { kind: "recorded" }],
    ["publish", { kind: "recorded" }],
    ["stop requested", { kind: "admitted" }],
    ["stop committed", { kind: "incident", incident }],
    ["second stop committed", { kind: "incident", incident }],
    ["next run retires it", { kind: "admitted" }],
    ["repeat of the live run's begin", { kind: "admitted" }],
    ["stop of the live run", { kind: "admitted" }],
    [
      "its commit",
      {
        kind: "incident",
        incident: { errorName: "RangeError", run: 2, stop: 1, revision: null, eventsThrough: null },
      },
    ],
    ["late begin of the retired run", { kind: "refused" }],
    ["late stop of the retired run", { kind: "refused" }],
    ["late commit of the retired run", { kind: "refused" }],
    ["retire", { kind: "recorded" }],
    ["late retirement of an older run", { kind: "recorded" }],
    ["begin after its retirement", { kind: "refused" }],
    ["retirement before the begin", { kind: "recorded" }],
    ["begin retired before it was seen", { kind: "refused" }],
    ["a newer run", { kind: "admitted" }],
  ]);
  assert.deepEqual(session, { run: 1, observation: { run: 1, revision: 3, eventsThrough: 5 } });
  // Only the newest run lives; every run through 4 ended, run 3 too, which never began.
  assert.deepEqual([...owner.runs.keys()], [5]);
  assert.equal(owner.current, 5);
  assert.equal(owner.retiredThrough, 4);
});

// A stop whose run ended is inert at the session, and one accepted while its run lived commits nothing
// once the run ended before the work it let finish settled.
test("a held session takes no stop of an ended run, and an accepted stop whose run ended meanwhile commits nothing", async () => {
  const context = playerOpsContext();
  const owner = context.exportObservation;
  const stop = (run: number, at: number) => ({ error: "TypeError", run, stop: at, retires: null });
  const make = async () =>
    new HeldSession(
      (await generatedStart('say "Hello", instant\nexit')).session,
      "p1",
      context,
      NO_MARKS,
    );
  assert.equal(ensureRun(owner, { run: 1, retires: null }), true);
  const accepted = await make();
  assert.equal(accepted.stopRequested(stop(1, 1)), true);
  advanceExportObservation(owner, { kind: "retire", run: 1 });
  const reply = accepted.atStop(stop(1, 1));
  assert.deepEqual(
    { keys: Object.keys(reply).sort(), runs: [...owner.runs.keys()] },
    { keys: ["callView", "facts", "revision"], runs: [] },
  );
  // A later run's session refuses a late stop of the ended run, unbound and unstopped by it.
  assert.equal(ensureRun(owner, { run: 2, retires: 1 }), true);
  const later = await make();
  assert.equal(later.stopRequested(stop(1, 2)), false);
  const plain = later.atStop(stop(1, 2));
  assert.deepEqual(
    { run: later.run, keys: Object.keys(plain).sort() },
    { run: 2, keys: ["callView", "facts", "revision"] },
  );
  assert.equal(runIncident(owner, 2), null);
});
