import assert from "node:assert/strict";
import test from "node:test";

import { connectBridge } from "../../player/engine-bridge/client.js";
import { nodeWorkerPort } from "../../player/engine-bridge/node-client.js";
import type { DebugFormUnavailable, PackageBuild } from "../../player/engine-bridge/player-ops.js";
import { NO_MARKS } from "../../player/debug/debug-history-marks.js";
import { sessionTransferText } from "../../player/persistence/session-transfer.js";
import { DebugFormUnavailableError, PlayerBridge } from "../../player/runtime/player-bridge.js";
import type { PlayerSession } from "../../player/runtime/runtime-view.js";
import { compileProject } from "../../src/compiler.js";
import { generateJavaScript } from "../../src/compiler/javascript/generate.js";
import { serializeValidatedRuntimeJson } from "../../src/runtime/snapshot/checkpoint-json.js";
import { DEFAULT_TEMPORAL_CONTEXT } from "../../src/temporal.js";
import { inProcessBridge } from "../helpers/bridge/in-process.js";
import { admittedForGenerated } from "../helpers/player/worker-topology.js";

/*
 * Debug's Step and Run on a session of generated code through the engine's host (#3027): Debug Start, Step and Run at a
 * stop, armed while waiting and on a release session, the Debug switch turned off, Continue and import of a session at a statement stop, a
 * release session's first Step into the debug form, requests queued behind Step and Run or behind a restore that loads
 * the form, and the form a save is read by, loaded once per held plan, or unavailable by name.
 */

const BUILD = { commit: null, dirty: null, mode: null, appVersion: null };
const PLAYER_WORKER = new URL("../../player/engine-bridge/node-worker.js", import.meta.url);
const CAPTURE = { capture: { wallClockMs: 0, temporalContext: DEFAULT_TEMPORAL_CONTEXT } };
const UNAVAILABLE: DebugFormUnavailable = { kind: "unavailable", reason: "No debug form here." };
const FAILED = new Error("The package request failed with HTTP 503.");

const SOURCE = [
  'say "start ${debugMode}", instant',
  "wait 1 s",
  'say "a ${debugMode}", instant',
  'say "b", instant',
  "wait 5 s",
  'say "c", instant',
  "exit",
].join("\n");

function forms(source: string): { readonly release: PackageBuild; readonly debug: PackageBuild } {
  const plan = compileProject([{ path: "main.tease", source }]).plan!;
  const of = (debug: boolean) => {
    const { table, module } = generateJavaScript(plan, debug ? { form: "debug" } : {});
    return { plan: serializeValidatedRuntimeJson(plan), table: JSON.stringify(table), module };
  };
  return { release: of(false), debug: of(true) };
}
const MAIN = forms(SOURCE);

/**
 * An in-process host of the package `case` with `debug` as its debug form, or an error its debug fetches reject with,
 * counting them.
 */
async function host(
  {
    release,
    debug,
  }: {
    readonly release: PackageBuild;
    readonly debug: PackageBuild | DebugFormUnavailable | Error;
  } = MAIN,
  gate: Promise<void> = Promise.resolve(),
) {
  const fetches = { debug: 0 };
  const bridge = await inProcessBridge(undefined, async (_id, form) => {
    if (form !== "debug") return release;
    fetches.debug += 1;
    await gate;
    if (debug instanceof Error) throw debug;
    return debug;
  });
  return { bridge, token: await prepared(bridge), fetches };
}

async function prepared(bridge: PlayerBridge): Promise<string> {
  const reply = await bridge.client.request("prepare", { source: { kind: "package", id: "case" } });
  assert.ok(reply.result.kind === "prepared");
  return reply.result.plan;
}

/** A Start, or with `stepping` a Debug Start, with Debug on. */
async function start(bridge: PlayerBridge, token: string, stepping: boolean) {
  return bridge.start(
    token,
    { debugMode: true, wallClockMs: 0 },
    false,
    undefined,
    undefined,
    stepping ? { step: true } : undefined,
  );
}

const latest = (bridge: PlayerBridge, session: PlayerSession) => bridge.latest(session) ?? session;
const says = (bridge: PlayerBridge, session: PlayerSession) =>
  latest(bridge, session).events.flatMap((event) => (event.kind === "say" ? [event.text] : []));
/**
 * Where the session stands: at a statement stop (its phase and line), at an event hold (`event` and its line), or its
 * status; and whether Step is armed.
 */
function where(bridge: PlayerBridge, session: PlayerSession) {
  const { state, facts } = latest(bridge, session);
  const stop = facts.steps?.stop ?? null;
  return {
    at:
      stop === null
        ? state.status
        : `${stop.kind === "statement" ? stop.phase : stop.kind} ${stop.path}:${stop.line}:${stop.column}`,
    stepping: facts.steps?.stepping ?? null,
  };
}

const step = (bridge: PlayerBridge, session: PlayerSession) =>
  bridge.request(session, "debugStep", null);
const run = (bridge: PlayerBridge, session: PlayerSession) =>
  bridge.request(session, "debugRun", null);
const mode = (bridge: PlayerBridge, session: PlayerSession, on: boolean) =>
  bridge.request(session, "setDebugMode", { on });
const observe = (bridge: PlayerBridge, session: PlayerSession, atMs: number) =>
  bridge.request(session, "observeTime", { atMs, media: [] });

async function stepped(steps: number) {
  const at = await host();
  const session = await start(at.bridge, at.token, true);
  for (let index = 0; index < steps; index += 1) await step(at.bridge, session);
  return { ...at, session };
}

/** At the stop before `say "a …"`: Debug Start, two Steps (the second enters the wait), the wait elapsed. */
async function atStopBeforeA() {
  const at = await stepped(2);
  await observe(at.bridge, at.session, 1000);
  return at;
}

async function keepOf(bridge: PlayerBridge, token: string, session: PlayerSession) {
  const shown = latest(bridge, session);
  const keep = await bridge.read(shown, "captureKeep", { plan: token });
  assert.ok(keep.kind === "captured");
  return { ...keep, planJson: keep.planJson!, events: shown.events.slice(0, keep.eventsThrough) };
}

async function transferOf(bridge: PlayerBridge, session: PlayerSession): Promise<string> {
  const shown = latest(bridge, session);
  const checkpoint = await bridge.read(shown, "captureCheckpoint");
  return sessionTransferText(
    {
      scope: "probe",
      release: null,
      name: null,
      session: {
        checkpointJson: checkpoint.checkpointJson,
        events: shown.events.slice(0, checkpoint.eventsThrough),
      },
      entries: [],
      media: [],
    },
    false,
  );
}

type Restore = (
  to: Awaited<ReturnType<typeof host>>,
  from: { readonly bridge: PlayerBridge; readonly token: string; readonly session: PlayerSession },
) => Promise<PlayerSession>;

const CONTINUE: Restore = async (to, from) => {
  const keep = await keepOf(from.bridge, from.token, from.session);
  const restored = await to.bridge.restoreKept(
    to.token,
    keep.planJson,
    keep.snapshotJson,
    keep.events,
    NO_MARKS,
  );
  assert.ok(typeof restored === "object");
  return restored;
};

const IMPORT: Restore = async (to, from) => {
  const text = await transferOf(from.bridge, from.session);
  const read = (await to.bridge.client.request("readTransfer", { text })).result;
  assert.ok(read.kind === "session");
  await to.bridge.client.request("reviewTransfer", {
    ticket: read.ticket,
    scope: "probe",
    plan: to.token,
  });
  const { snapshotJson } = (
    await to.bridge.client.request("transferCommit", { ticket: read.ticket })
  ).result;
  const planJson = (await to.bridge.client.request("planText", { plan: to.token })).result;
  const restored = await to.bridge.restoreKept(
    to.token,
    planJson,
    snapshotJson,
    read.events,
    NO_MARKS,
  );
  assert.ok(typeof restored === "object");
  return restored;
};

test("Debug Start stops before the first statement; Step goes on to the next, Run on to the wait; the ops are admitted for generated code", async () => {
  for (const op of ["loadDebugForm", "debugStep", "debugRun"])
    assert.ok(admittedForGenerated(op), op);
  const started = await stepped(0);
  assert.deepEqual(
    [says(started.bridge, started.session), where(started.bridge, started.session)],
    [[], { at: "statement main.tease:1:1", stepping: true }],
  );
  await step(started.bridge, started.session);
  assert.deepEqual(
    [says(started.bridge, started.session), where(started.bridge, started.session)],
    [["start true"], { at: "statement main.tease:2:1", stepping: true }],
  );
  const ran = await stepped(0);
  await run(ran.bridge, ran.session);
  assert.deepEqual(
    [says(ran.bridge, ran.session), where(ran.bridge, ran.session)],
    [["start true"], { at: "waiting", stepping: false }],
  );
});

test("at a stop, Debug turned off sets the mode, then Run releases it, so the next statement reads Debug off", async () => {
  const off = await atStopBeforeA();
  await mode(off.bridge, off.session, false);
  await run(off.bridge, off.session);
  assert.deepEqual(says(off.bridge, off.session), ["start true", "a false", "b"]);
  assert.equal(where(off.bridge, off.session).at, "waiting");
  // In the other order, the statement released first reads Debug on.
  const late = await atStopBeforeA();
  await run(late.bridge, late.session);
  await mode(late.bridge, late.session, false);
  assert.deepEqual(says(late.bridge, late.session), ["start true", "a true", "b"]);
});

for (const [label, restore] of [
  ["Continue", CONTINUE],
  ["import", IMPORT],
] as const) {
  test(`${label} of a session at a stop restores it there; with the features on Step goes on, with them off the capture, the mode and Run release it`, async () => {
    const from = await atStopBeforeA();
    const shownAt = where(from.bridge, from.session).at;
    const on = await host();
    const restored = await restore(on, from);
    assert.deepEqual(
      [says(on.bridge, restored), where(on.bridge, restored)],
      [["start true"], { at: shownAt, stepping: false }],
    );
    await step(on.bridge, restored);
    assert.deepEqual(says(on.bridge, restored), ["start true", "a true"]);
    const off = await host();
    const again = await restore(off, from);
    await mode(off.bridge, again, false);
    assert.equal((await off.bridge.request(again, "continue", CAPTURE)).kind, "recorded");
    await run(off.bridge, again);
    assert.deepEqual(
      [says(off.bridge, again), where(off.bridge, again).at],
      [["start true", "a false", "b"], "waiting"],
    );
  });
}

test("a stop inside a function is saved with only its top frame at the stop's address, and restored and stepped there", async () => {
  const nested = forms(
    'function sayLater {\n  say "function", instant\n  return 1\n}\nlet n = sayLater()\nwait 1 s\nexit',
  );
  const at = await host(nested);
  const session = await start(at.bridge, at.token, true);
  await step(at.bridge, session);
  await step(at.bridge, session);
  const keep = await keepOf(at.bridge, at.token, session);
  // EVIDENCE: the keep is the host's save of a session, whose state's chain lists its frames' places.
  const chain = (JSON.parse(keep.snapshotJson) as { state: { chain: { place: number }[] } }).state
    .chain;
  assert.deepEqual(
    chain.map((frame) => frame.place < 0),
    [false, true],
  );
  const to = await host(nested);
  const restored = await CONTINUE(to, { ...at, session });
  assert.deepEqual(where(to.bridge, restored), { at: "statement main.tease:3:3", stepping: false });
  await step(to.bridge, restored);
  assert.deepEqual(says(to.bridge, restored), ["function"]);
  assert.deepEqual(where(to.bridge, restored), { at: "statement main.tease:6:1", stepping: true });
});

test("while waiting with Step armed, Step runs nothing, Run disarms, Debug off disarms, and a restore disarms", async () => {
  const armed = await stepped(2);
  const before = latest(armed.bridge, armed.session).revision;
  await step(armed.bridge, armed.session);
  assert.deepEqual(
    [says(armed.bridge, armed.session), where(armed.bridge, armed.session)],
    [["start true"], { at: "waiting", stepping: true }],
  );
  assert.ok(latest(armed.bridge, armed.session).revision > before);
  await observe(armed.bridge, armed.session, 1000);
  assert.equal(where(armed.bridge, armed.session).at, "statement main.tease:3:1");
  const ran = await stepped(2);
  await run(ran.bridge, ran.session);
  await observe(ran.bridge, ran.session, 1000);
  assert.deepEqual(
    [says(ran.bridge, ran.session), where(ran.bridge, ran.session)],
    [["start true", "a true", "b"], { at: "waiting", stepping: false }],
  );
  const off = await stepped(2);
  await mode(off.bridge, off.session, false);
  await run(off.bridge, off.session);
  await observe(off.bridge, off.session, 1000);
  assert.deepEqual(says(off.bridge, off.session), ["start true", "a false", "b"]);
  for (const restore of [CONTINUE, IMPORT]) {
    const from = await stepped(2);
    const to = await host();
    const restored = await restore(to, from);
    // A save not at a stop is read by the release build, fetching no debug form.
    assert.equal(to.fetches.debug, 0);
    await observe(to.bridge, restored, 1000);
    assert.deepEqual(says(to.bridge, restored), ["start true", "a true", "b"]);
  }
});

test("a release session's first Step forks it into the debug form and arms it, dropping a catch-up copy in flight; its Run changes nothing", async () => {
  const at = await host();
  const session = await start(at.bridge, at.token, false);
  assert.equal(latest(at.bridge, session).facts.steps, null);
  const revision = latest(at.bridge, session).revision;
  await run(at.bridge, session);
  assert.equal(latest(at.bridge, session).revision, revision);
  await at.bridge.request(session, "beginCatchUp", { targetMs: 7000 });
  await step(at.bridge, session);
  assert.deepEqual(where(at.bridge, session), { at: "waiting", stepping: true });
  assert.equal(await at.bridge.request(session, "stepCatchUp", { budgetMs: 1000 }), "dropped");
  assert.deepEqual(await at.bridge.request(session, "adoptCatchUp", null), { adopted: false });
  await observe(at.bridge, session, 1000);
  assert.deepEqual(
    [says(at.bridge, session), where(at.bridge, session)],
    [["start true"], { at: "statement main.tease:3:1", stepping: true }],
  );
  // Run on a debug session waiting with Step off changes nothing it shows.
  await run(at.bridge, session);
  const shown = says(at.bridge, session);
  await run(at.bridge, session);
  assert.deepEqual(says(at.bridge, session), shown);
});

test("Step and Run read no basis: each sent before an earlier one's reply applies after it", async () => {
  const off = await atStopBeforeA();
  await Promise.all([
    step(off.bridge, off.session),
    mode(off.bridge, off.session, false),
    run(off.bridge, off.session),
  ]);
  assert.deepEqual(
    [says(off.bridge, off.session), where(off.bridge, off.session).at],
    [["start true", "a true", "b"], "waiting"],
  );
  const twice = await stepped(0);
  await Promise.all([step(twice.bridge, twice.session), step(twice.bridge, twice.session)]);
  assert.deepEqual(
    [says(twice.bridge, twice.session), where(twice.bridge, twice.session).at],
    [["start true"], "waiting"],
  );
});

test("a stop has no foreground action; in a timer's block the waiting ask is suspended, an observation ahead is recorded, and Now's next is the stop", async () => {
  const block = forms(
    'timer async 250 ms { say "tick", instant }\nlet go = askChoice ["Go"]\nsay "done", instant\nexit',
  );
  const at = await host(block);
  const session = await start(at.bridge, at.token, true);
  await step(at.bridge, session);
  await step(at.bridge, session);
  await observe(at.bridge, session, 250);
  await observe(at.bridge, session, 900);
  const shown = latest(at.bridge, session);
  assert.deepEqual(
    {
      ...where(at.bridge, session),
      foreground: shown.state.foregroundAction,
      suspended: shown.state.interruptions[0]?.suspendedAction?.kind ?? null,
      currentMs: shown.state.currentSessionTimeMs,
      observedMs: shown.state.observedSessionTimeMs,
    },
    {
      at: "statement main.tease:1:22",
      stepping: true,
      foreground: null,
      suspended: "interaction",
      currentMs: 250,
      observedMs: 900,
    },
  );
  const viewed = await at.bridge.viewCalls(session, true);
  assert.deepEqual(
    [viewed?.facts.next?.path, viewed?.facts.next?.line, viewed?.callView?.calls.length],
    ["main.tease", 1, 1],
  );
  assert.deepEqual(await at.bridge.request(session, "stepTime", { targetMs: 5000 }), {
    moved: false,
  });
});

test("a stop's keep or import whose plan has no debug form now, or whose load of it fails, is refused with why, after a foreign keep's and a foreign import's own refusals; a failed load is not kept", async () => {
  const from = await atStopBeforeA();
  const keep = await keepOf(from.bridge, from.token, from.session);
  const text = await transferOf(from.bridge, from.session);
  // The keep's restore and the import's review each ask for the form: an unavailable one is kept, a failed load is not.
  for (const [debug, reason, fetches] of [
    [UNAVAILABLE, UNAVAILABLE.reason, 1],
    [FAILED, FAILED.message, 2],
  ] as const) {
    const without = await host({ release: MAIN.release, debug });
    await assert.rejects(
      without.bridge.restoreKept(
        without.token,
        keep.planJson,
        keep.snapshotJson,
        keep.events,
        NO_MARKS,
      ),
      (error) => error instanceof DebugFormUnavailableError && error.reason === reason,
    );
    const read = (await without.bridge.client.request("readTransfer", { text })).result;
    assert.ok(read.kind === "session");
    const review = (scope: string) =>
      without.bridge.client.request("reviewTransfer", {
        ticket: read.ticket,
        scope,
        plan: without.token,
      });
    // Where a failed load is asked again, the fetch count also shows that this refusal asks for no form.
    if (debug === FAILED)
      await assert.rejects(review("another"), {
        name: "StorageTransferError",
        message: /belongs to another Tease/,
      });
    await assert.rejects(review("probe"), {
      name: "StorageTransferError",
      message: "This session needs Debug, which isn't available right now. Try again later.",
    });
    assert.equal(without.fetches.debug, fetches, reason);
  }
  const foreign = await host(forms('say "other", instant\nexit'));
  assert.equal(
    await foreign.bridge.restoreKept(
      foreign.token,
      keep.planJson,
      keep.snapshotJson,
      keep.events,
      NO_MARKS,
    ),
    "otherPlan",
  );
  assert.equal(foreign.fetches.debug, 0);
});

test("the debug form is fetched once per held plan, again after a failed fetch, and is unavailable with why for a scenario, a package changed since Prepare and a bundle of other code (another generator or engine interface), and loaded again after a malformed interface level", async () => {
  const once = await host();
  await once.bridge.client.request("loadDebugForm", { plan: once.token });
  await once.bridge.client.request("loadDebugForm", { plan: once.token });
  const session = await start(once.bridge, once.token, true);
  await step(once.bridge, session);
  assert.equal(once.fetches.debug, 1);
  let failing = true;
  const retried = await inProcessBridge(undefined, async (_id, asked) => {
    if (asked !== "debug") return MAIN.release;
    if (!failing) return MAIN.debug;
    failing = false;
    throw new Error("The package request failed with HTTP 500.");
  });
  const token = await prepared(retried);
  await assert.rejects(retried.client.request("loadDebugForm", { plan: token }), {
    message: /HTTP 500/,
  });
  assert.deepEqual((await retried.client.request("loadDebugForm", { plan: token })).result, {
    kind: "available",
  });
  const form = async (debug: PackageBuild | DebugFormUnavailable) => {
    const at = await host({ release: MAIN.release, debug });
    return (await at.bridge.client.request("loadDebugForm", { plan: at.token })).result;
  };
  assert.deepEqual(await form(MAIN.debug), { kind: "available" });
  assert.deepEqual(await form(UNAVAILABLE), UNAVAILABLE);
  assert.deepEqual(await form(forms('say "edited", instant\nexit').debug), {
    kind: "unavailable",
    reason: "The package changed since this page loaded it.",
  });
  // EVIDENCE: a generated table is JSON with a numeric `generator` and `runtimeAbi` (`GeneratedTable`).
  const table = JSON.parse(MAIN.debug.table) as {
    readonly generator: number;
    readonly runtimeAbi: number;
  };
  for (const other of [{ generator: table.generator + 1 }, { runtimeAbi: table.runtimeAbi + 1 }])
    assert.deepEqual(
      await form({ ...MAIN.debug, table: JSON.stringify({ ...table, ...other }) }),
      { kind: "unavailable", reason: "The server's debug form is of other code." },
      JSON.stringify(other),
    );
  // A malformed interface level is the load's refusal, not another engine's code: the next ask loads again.
  for (const runtimeAbi of [0, -1, 1.5, 2 ** 53]) {
    let malformed = true;
    const corrected = await inProcessBridge(undefined, async (_id, asked) => {
      if (asked !== "debug") return MAIN.release;
      if (!malformed) return MAIN.debug;
      malformed = false;
      return { ...MAIN.debug, table: JSON.stringify({ ...table, runtimeAbi }) };
    });
    const plan = await prepared(corrected);
    await assert.rejects(corrected.client.request("loadDebugForm", { plan }), String(runtimeAbi));
    assert.deepEqual(
      (await corrected.client.request("loadDebugForm", { plan })).result,
      { kind: "available" },
      String(runtimeAbi),
    );
  }
  const scenario = await inProcessBridge();
  const prepare = await scenario.client.request("prepare", {
    source: { kind: "scenario", name: "opening" },
  });
  assert.ok(prepare.result.kind === "prepared");
  assert.deepEqual(
    (await scenario.client.request("loadDebugForm", { plan: prepare.result.plan })).result,
    { kind: "unavailable", reason: "A development scenario has no debug form." },
  );
  // With no debug form, Debug Start is refused by name and the release Start still plays.
  const without = await host({ release: MAIN.release, debug: UNAVAILABLE });
  await assert.rejects(start(without.bridge, without.token, true), {
    name: "GeneratedSessionRefused",
    message: UNAVAILABLE.reason,
  });
  assert.equal((await start(without.bridge, without.token, false)).state.status, "waiting");
});

test("a restore that awaits the form keeps other requests in arrival order; another session's halt is taken on receipt", async () => {
  const from = await stepped(0);
  const keep = await keepOf(from.bridge, from.token, from.session);
  for (const halting of [false, true]) {
    let open!: () => void;
    const gate = new Promise<void>((resolve) => (open = resolve));
    const at = await host(MAIN, gate);
    const shown = await start(at.bridge, at.token, false);
    const order: string[] = [];
    const noted = <T>(label: string, promise: Promise<T>) =>
      promise.then(
        () => void order.push(`${label}: ok`),
        (error: unknown) =>
          void order.push(
            `${label}: ${error instanceof Error && "code" in error ? String(error.code) : String(error)}`,
          ),
      );
    const restoring = noted(
      "restoreKept",
      at.bridge.restoreKept(at.token, keep.planJson, keep.snapshotJson, keep.events, NO_MARKS),
    );
    const halted = halting ? noted("halt", at.bridge.halt(shown)) : Promise.resolve();
    const observed = noted("observeTime", observe(at.bridge, shown, 1000));
    await new Promise((resolve) => setTimeout(resolve, 10));
    const beforeOpen = [...order];
    open();
    await Promise.all([restoring, halted, observed]);
    assert.deepEqual(
      { beforeOpen, order },
      halting
        ? {
            beforeOpen: ["halt: ok"],
            order: ["halt: ok", "restoreKept: ok", "observeTime: halted"],
          }
        : { beforeOpen: [], order: ["restoreKept: ok", "observeTime: ok"] },
    );
  }
});

test("a Node Worker given both forms steps a Debug Start, and one given an unavailable arm says why", async () => {
  for (const [debug, expected] of [
    [MAIN.debug, { kind: "available" }],
    [UNAVAILABLE, UNAVAILABLE],
  ] as const) {
    const bridge = new PlayerBridge(
      await connectBridge(
        nodeWorkerPort(PLAYER_WORKER, BUILD, { case: { release: MAIN.release, debug } }),
        BUILD,
      ),
    );
    try {
      const token = await prepared(bridge);
      assert.deepEqual(
        (await bridge.client.request("loadDebugForm", { plan: token })).result,
        expected,
      );
      if (expected.kind === "available") {
        const session = await start(bridge, token, true);
        assert.deepEqual(where(bridge, session), {
          at: "statement main.tease:1:1",
          stepping: true,
        });
      }
    } finally {
      bridge.client.terminate();
    }
  }
});

test("a release session's Run, and its Step refused without a debug form, keep its catch-up copy, which it adopts", async () => {
  const at = await host({ release: MAIN.release, debug: UNAVAILABLE });
  const session = await start(at.bridge, at.token, false);
  await at.bridge.request(session, "beginCatchUp", { targetMs: 1500 });
  await run(at.bridge, session);
  await assert.rejects(step(at.bridge, session), { message: UNAVAILABLE.reason });
  assert.equal(await at.bridge.request(session, "stepCatchUp", { budgetMs: 1000 }), "done");
  assert.deepEqual(await at.bridge.request(session, "adoptCatchUp", null), { adopted: true });
  assert.deepEqual(says(at.bridge, session), ["start true", "a true", "b"]);
});

/** A Start in diagnostic run `run`, the one before it retired; with `stepping` a Debug Start. */
const startIn = (bridge: PlayerBridge, token: string, run: number, stepping = false) =>
  bridge.start(
    token,
    { debugMode: true, wallClockMs: 0 },
    false,
    undefined,
    { run, retires: run === 1 ? null : run - 1 },
    stepping ? { step: true } : undefined,
  );
/** A diagnostic halt of `session` in run `run`; resolves with what the stop froze. */
const haltIn = async (bridge: PlayerBridge, session: PlayerSession, run: number) =>
  // EVIDENCE: test: a diagnostic halt's acknowledgement carries the stopped publication's revision and incident.
  (
    await bridge.client.signal(
      "halt",
      { error: "ProbeError", run, stop: 1, retires: run === 1 ? null : run - 1 },
      session.id,
    )
  ).result as { readonly revision: number; readonly incident: { readonly run: number } } | null;

test("a session whose code threw is halted with its last publication's call view and incident", async () => {
  const plan = compileProject([
    { path: "main.tease", source: 'wait 1 s\nsay "after", instant\nexit' },
  ]).plan!;
  const { table, module } = generateJavaScript(plan);
  const marker = "export default function program(";
  // The program's root region throws when it resumes after the wait.
  const throwing = `${module.replace(marker, "function program(")}
export default function (rt) {
  const parts = program(rt);
  const root = parts.files[0];
  let entries = 0;
  return { ...parts, files: [(frame) => {
    if (entries++ !== 0) throw new Error("The region failed on resume.");
    return root(frame);
  }] };
}
`;
  const at = await host({
    release: {
      plan: serializeValidatedRuntimeJson(plan),
      table: JSON.stringify(table),
      module: throwing,
    },
    debug: UNAVAILABLE,
  });
  const session = await startIn(at.bridge, at.token, 1);
  await assert.rejects(observe(at.bridge, session, 1000), {
    message: "The region failed on resume.",
  });
  const stopped = await haltIn(at.bridge, session, 1);
  assert.deepEqual([stopped?.revision, stopped?.incident.run], [session.revision, 1]);
});

test("a Debug Start whose diagnostic run a halt retired while its form loaded is refused as retired", async () => {
  let open!: () => void;
  const at = await host(MAIN, new Promise<void>((resolve) => (open = resolve)));
  const earlier = await startIn(at.bridge, at.token, 1);
  const pending = startIn(at.bridge, at.token, 2, true);
  await new Promise((resolve) => setTimeout(resolve, 10));
  await haltIn(at.bridge, earlier, 3);
  open();
  await assert.rejects(pending, { code: "retired" });
});

test("a halt of a session during its own Step is acknowledged with the stop after the Step's reply, before a queued release", async () => {
  let open!: () => void;
  const at = await host(MAIN, new Promise<void>((resolve) => (open = resolve)));
  const session = await startIn(at.bridge, at.token, 1);
  const order: string[] = [];
  const stepping = step(at.bridge, session).then(() => void order.push("step"));
  await new Promise((resolve) => setTimeout(resolve, 10));
  const stopped = haltIn(at.bridge, session, 1).then((payload) => {
    order.push("halt");
    return payload;
  });
  const released = at.bridge.client
    .request("release", null, { session: session.id })
    .then(() => void order.push("release"));
  open();
  const [, payload] = await Promise.all([stepping, stopped, released]);
  assert.deepEqual([order, payload?.incident.run], [["step", "halt", "release"], 1]);
});
