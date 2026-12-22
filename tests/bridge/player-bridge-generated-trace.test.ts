import assert from "node:assert/strict";
import test from "node:test";

import type { DebugView, DebugViewRequest } from "../../player/debug/debug-view.js";
import { connectBridge } from "../../player/engine-bridge/client.js";
import { nodeWorkerPort } from "../../player/engine-bridge/node-client.js";
import type { DebugFormUnavailable, PackageBuild } from "../../player/engine-bridge/player-ops.js";
import { NO_MARKS } from "../../player/debug/debug-history-marks.js";
import { PlayerBridge } from "../../player/runtime/player-bridge.js";
import type { PlayerSession } from "../../player/runtime/runtime-view.js";
import { compileProject } from "../../src/compiler.js";
import { generateJavaScript } from "../../src/compiler/javascript/generate.js";
import { serializeValidatedRuntimeJson } from "../../src/runtime/snapshot/checkpoint-json.js";
import { inProcessBridge } from "../helpers/bridge/in-process.js";

/*
 * Debug's value trace on generated code through the engine's host (#3027 step 7, design report 51456): in the debug
 * form, from a Start, a release session's fork, Step, a restore and a lost Worker; untraced without a form. One session
 * owns the epoch: another's Start or command takes it, a restore is its own session's, a call that anchors nothing
 * hands nothing on, and no publication holds a recorder.
 */

const BUILD = { commit: null, dirty: null, mode: null, appVersion: null };
const PLAYER_WORKER = new URL("../../player/engine-bridge/node-worker.js", import.meta.url);

const source = (first: number) =>
  [
    `let a = ${first}`,
    'say "a ${a}", instant',
    "wait 1 s",
    "let b = a + 1",
    'say "b ${b}", instant',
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
const MAIN = forms(source(1));
/** A second package, whose session takes the epoch from the first's. */
const OTHER = forms(source(5));
const UNAVAILABLE: DebugFormUnavailable = { kind: "unavailable", reason: "No debug form here." };

const VIEW = {
  messages: { limit: 20, openNewest: false },
  selected: null,
  variables: { filter: "", pages: {} },
  image: false,
  trees: {},
} satisfies DebugViewRequest;

async function prepared(bridge: PlayerBridge, id = "case"): Promise<string> {
  const reply = await bridge.client.request("prepare", { source: { kind: "package", id } });
  assert.ok(reply.result.kind === "prepared");
  return reply.result.plan;
}

/** An in-process host of the package `case` with `debug` as its debug form, and of `other`. */
async function host(debug: PackageBuild | DebugFormUnavailable = MAIN.debug) {
  const bridge = await inProcessBridge(undefined, async (id, form) =>
    id === "other" ? OTHER[form ?? "release"] : form === "debug" ? debug : MAIN.release,
  );
  return { bridge, token: await prepared(bridge) };
}

/** Debug's tracing set on `bridge` with the connection's next serial; the intent and the trace the host names. */
async function tracing(bridge: PlayerBridge, on: boolean) {
  const intent = { on, intent: bridge.nextTracingIntent() };
  const reply = await bridge.client.request("debugTracing", intent);
  return { intent, traceId: reply.result.traceId };
}

const start = (bridge: PlayerBridge, token: string, stepping = false) =>
  bridge.start(
    token,
    { wallClockMs: 0, seed: 7 },
    false,
    undefined,
    undefined,
    stepping ? { step: true } : undefined,
  );
const latest = (bridge: PlayerBridge, session: PlayerSession) => bridge.latest(session) ?? session;
const observe = (bridge: PlayerBridge, session: PlayerSession, atMs: number) =>
  bridge.request(session, "observeTime", { atMs, media: [] });

/**
 * What a view tells of the trace: its ID, its epoch's origin and number, the recent messages' count, and each live
 * variable's record as its row says it (its note, else its title), `null` without one.
 */
async function seen(bridge: PlayerBridge, session: PlayerSession) {
  const view: DebugView = await bridge.debugView(latest(bridge, session), VIEW, null);
  return {
    traceId: view.traceId,
    origin: view.status?.origin ?? null,
    epoch: view.status?.epoch ?? null,
    messages: view.messages?.count ?? null,
    recorded: Object.fromEntries(
      (view.variables ?? []).flatMap((group) =>
        group.variables.map((variable) => {
          const row = variable.rows?.[0];
          return [variable.name, row?.kind === "record" ? (row.text.note ?? row.text.title) : null];
        }),
      ),
    ),
  };
}

async function keepOf(bridge: PlayerBridge, token: string, session: PlayerSession) {
  const shown = latest(bridge, session);
  const keep = await bridge.read(shown, "captureKeep", { plan: token });
  assert.ok(keep.kind === "captured");
  return { ...keep, planJson: keep.planJson!, events: shown.events.slice(0, keep.eventsThrough) };
}

test("a trace turned on mid-session attaches at the release session's next op, once its debug form is loaded", async () => {
  const { bridge, token } = await host();
  const session = await start(bridge, token);
  assert.equal(latest(bridge, session).facts.steps, null, "the release form");
  const { traceId } = await tracing(bridge, true);
  await bridge.client.request("loadDebugForm", { plan: token });
  await observe(bridge, session, 1000);
  assert.notEqual(latest(bridge, session).facts.steps, null, "forked into the debug form");
  // `a` was written before the trace began, so its read is an unrecorded record; `b`'s write and its message are
  // recorded (DEBUGGING.md, "Epochs").
  assert.deepEqual(await seen(bridge, session), {
    traceId,
    origin: "attach",
    epoch: 1,
    messages: 1,
    recorded: { a: "Not recorded before Debug", b: "let b" },
  });
});

test("Step under a trace records the statement it runs", async () => {
  const { bridge, token } = await host();
  await tracing(bridge, true);
  const session = await start(bridge, token, true);
  assert.deepEqual((await seen(bridge, session)).recorded, {});
  await bridge.request(session, "debugStep", null);
  const after = await seen(bridge, session);
  assert.deepEqual([after.origin, after.recorded], ["start", { a: "let a" }]);
});

test("a Start while Debug traces runs the debug form and traces from its first statement; Debug mode set goes on in the same epoch", async () => {
  const { bridge, token } = await host();
  const { traceId } = await tracing(bridge, true);
  const session = await start(bridge, token);
  assert.notEqual(latest(bridge, session).facts.steps, null, "the debug form");
  assert.deepEqual(await seen(bridge, session), {
    traceId,
    origin: "start",
    epoch: 1,
    messages: 1,
    recorded: { a: "let a" },
  });
  await bridge.request(session, "setDebugMode", { on: true });
  await observe(bridge, session, 1000);
  const after = await seen(bridge, session);
  assert.deepEqual([after.origin, after.epoch, after.messages], ["start", 1, 2]);
});

test("after a lost Worker, a fresh one traces the kept session from its restore", async () => {
  const builds = { case: { release: MAIN.release, debug: MAIN.debug } };
  const worker = async () =>
    new PlayerBridge(await connectBridge(nodeWorkerPort(PLAYER_WORKER, BUILD, builds), BUILD));
  const lost = await worker();
  let keep;
  try {
    const token = await prepared(lost);
    await tracing(lost, true);
    keep = await keepOf(lost, token, await start(lost, token));
  } finally {
    lost.client.terminate();
  }
  const fresh = await worker();
  try {
    const token = await prepared(fresh);
    const { intent, traceId } = await tracing(fresh, true);
    const restored = await fresh.restoreKept(
      token,
      keep.planJson,
      keep.snapshotJson,
      keep.events,
      NO_MARKS,
    );
    assert.ok(typeof restored === "object");
    await fresh.client.request("loadDebugForm", { plan: token });
    await fresh.request(restored, "restartTrace", { tracing: intent });
    await observe(fresh, restored, 1000);
    assert.deepEqual(await seen(fresh, restored), {
      traceId,
      // The fresh connection's trace: its first epoch.
      origin: "restore",
      epoch: 1,
      messages: 1,
      recorded: { a: "Restored value: earlier history unavailable", b: "let b" },
    });
  } finally {
    fresh.client.terminate();
  }
});

test("a session with no debug form runs untraced, and is viewed as without a trace", async () => {
  const { bridge, token } = await host(UNAVAILABLE);
  await tracing(bridge, true);
  const session = await start(bridge, token);
  await observe(bridge, session, 1000);
  assert.deepEqual(await seen(bridge, session), {
    traceId: null,
    origin: null,
    epoch: null,
    messages: null,
    recorded: { a: null, b: null },
  });
});

/** The kept session `keep` restored on `bridge` under `token`, as Continue restores it. */
async function restoredFrom(
  bridge: PlayerBridge,
  token: string,
  keep: Awaited<ReturnType<typeof keepOf>>,
): Promise<PlayerSession> {
  const restored = await bridge.restoreKept(
    token,
    keep.planJson,
    keep.snapshotJson,
    keep.events,
    NO_MARKS,
  );
  assert.ok(typeof restored === "object");
  return restored;
}

async function chat(bridge: PlayerBridge, session: PlayerSession) {
  const view = await bridge.debugView(latest(bridge, session), VIEW, null);
  return (
    view.messages?.rows.flatMap((row) => (row.kind === "record" ? [row.text.value] : [])) ?? null
  );
}

test("another session's Start takes the epoch: the stopped one is viewed untraced, and a selection of the old epoch explains nothing", async () => {
  const { bridge, token } = await host();
  const other = await prepared(bridge, "other");
  const { traceId } = await tracing(bridge, true);
  const first = await start(bridge, token);
  await bridge.halt(latest(bridge, first));
  const second = await start(bridge, other);
  assert.deepEqual(await seen(bridge, first), {
    traceId: null,
    origin: null,
    epoch: null,
    messages: null,
    recorded: { a: null },
  });
  assert.deepEqual(
    [(await seen(bridge, second)).epoch, await chat(bridge, second)],
    [2, ['"a 5"']],
  );
  // Both sessions' first message has the same sequence; a selection names the wire epoch it was made in.
  const said = (session: PlayerSession) =>
    latest(bridge, session).events.find((event) => event.kind === "say")!.sequence;
  assert.equal(said(first), said(second));
  const origin = async (epoch: number) =>
    (
      await bridge.debugView(
        latest(bridge, second),
        { ...VIEW, selected: { sequence: said(second), epoch } },
        null,
      )
    ).selected?.origin.kind ?? null;
  assert.deepEqual([traceId, await origin(1), await origin(2)], [1, null, "record"]);
});

test("a restore's introduction and its calls that anchor nothing hand on nothing; its armed restore waits for its own command", async () => {
  const { bridge, token } = await host();
  const other = await prepared(bridge, "other");
  const keep = await keepOf(bridge, token, await start(bridge, token));
  const { intent } = await tracing(bridge, true);
  const owner = await start(bridge, other);
  await bridge.client.request("loadDebugForm", { plan: token });
  const restored = await restoredFrom(bridge, token, keep);
  await bridge.request(restored, "restartTrace", { tracing: intent });
  await keepOf(bridge, token, restored);
  await bridge.request(latest(bridge, restored), "setDebugMode", { on: true });
  assert.equal((await seen(bridge, restored)).traceId, null);
  await observe(bridge, owner, 1000);
  const owned = await seen(bridge, owner);
  assert.deepEqual([owned.origin, owned.epoch, owned.messages], ["start", 1, 2]);
  await observe(bridge, restored, 1000);
  assert.deepEqual(await seen(bridge, restored), {
    traceId: 1,
    origin: "restore",
    epoch: 2,
    messages: 1,
    recorded: { a: "Restored value: earlier history unavailable", b: "let b" },
  });
});

test("two restored sessions armed at once each begin their own restore epoch", async () => {
  const { bridge, token } = await host();
  const { intent } = await tracing(bridge, true);
  const keep = await keepOf(bridge, token, await start(bridge, token));
  const one = await restoredFrom(bridge, token, keep);
  const two = await restoredFrom(bridge, token, keep);
  await bridge.request(one, "restartTrace", { tracing: intent });
  await bridge.request(two, "restartTrace", { tracing: intent });
  const epoch = async (session: PlayerSession) => {
    await observe(bridge, session, 1000);
    const { origin, epoch: number } = await seen(bridge, session);
    return [origin, number];
  };
  assert.deepEqual(
    [await epoch(one), await epoch(two)],
    [
      ["restore", 2],
      ["restore", 3],
    ],
  );
});

test("off, and the release of the session that owns the epoch, drop its history", async () => {
  const { bridge, token } = await host();
  await tracing(bridge, true);
  const first = await start(bridge, token);
  await tracing(bridge, false);
  const { traceId } = await tracing(bridge, true);
  // A new trace: the first session attaches at its next command, its earlier history gone.
  assert.equal((await seen(bridge, first)).traceId, null);
  await observe(bridge, first, 1000);
  const again = await seen(bridge, first);
  assert.deepEqual([traceId, again.origin, again.epoch, again.messages], [2, "attach", 1, 1]);
  // Released, the owner takes its epoch with it; the wire epoch counts on from it.
  const second = await start(bridge, token);
  bridge.release(latest(bridge, second));
  await observe(bridge, first, 6000);
  const after = await seen(bridge, first);
  assert.deepEqual([after.origin, after.epoch, await chat(bridge, first)], ["attach", 3, ['"c"']]);
});

test("the trace changes no event and no kept byte", async () => {
  const played = async (traced: boolean) => {
    const { bridge, token } = await host();
    if (traced) await tracing(bridge, true);
    const session = await start(bridge, token);
    await observe(bridge, session, 1000);
    const { snapshotJson, events } = await keepOf(bridge, token, session);
    return { snapshotJson, events };
  };
  assert.deepEqual(await played(true), await played(false));
});

test("a release session that adopted a catch-up copy keeps its trace identity into the debug form", async () => {
  const { bridge, token } = await host();
  const session = await start(bridge, token);
  await bridge.request(session, "beginCatchUp", { targetMs: 1000 });
  assert.equal(await bridge.request(session, "stepCatchUp", { budgetMs: 60_000 }), "done");
  await bridge.request(session, "adoptCatchUp", null);
  await tracing(bridge, true);
  await bridge.client.request("loadDebugForm", { plan: token });
  await observe(bridge, latest(bridge, session), 6000);
  const after = await seen(bridge, session);
  assert.deepEqual(
    [after.origin, after.epoch, await chat(bridge, session)],
    ["attach", 1, ['"c"']],
  );
});

test("a restore armed under an older intent, or before the trace went off, begins none; a new trace counts its epochs from 1", async () => {
  const { bridge, token } = await host();
  const older = await tracing(bridge, true);
  const keep = await keepOf(bridge, token, await start(bridge, token));
  const restored = await restoredFrom(bridge, token, keep);
  const newer = await tracing(bridge, true);
  await bridge.request(restored, "restartTrace", { tracing: older.intent });
  await observe(bridge, restored, 1000);
  const attached = await seen(bridge, restored);
  assert.deepEqual([newer.traceId, attached.origin, attached.epoch], [1, "attach", 2]);
  await bridge.request(latest(bridge, restored), "restartTrace", { tracing: newer.intent });
  // Another session takes the epoch and leaves, so the trace's last epoch is 3 when it goes off.
  const other = await start(bridge, token);
  bridge.release(latest(bridge, other));
  await tracing(bridge, false);
  const again = await tracing(bridge, true);
  await observe(bridge, latest(bridge, restored), 6000);
  const after = await seen(bridge, restored);
  assert.deepEqual([again.traceId, after.origin, after.epoch], [2, "attach", 1]);
});

test("a restore armed for the session that owns the epoch begins a new restore epoch at its next command", async () => {
  const { bridge, token } = await host();
  const { intent } = await tracing(bridge, true);
  const keep = await keepOf(bridge, token, await start(bridge, token));
  const restored = await restoredFrom(bridge, token, keep);
  await observe(bridge, restored, 1000);
  const owned = await seen(bridge, restored);
  assert.deepEqual([owned.origin, owned.epoch], ["attach", 2]);
  await bridge.request(latest(bridge, restored), "restartTrace", { tracing: intent });
  await observe(bridge, latest(bridge, restored), 6000);
  const after = await seen(bridge, restored);
  assert.deepEqual(
    [after.origin, after.epoch, await chat(bridge, restored)],
    ["restore", 3, ['"c"']],
  );
});

test("a session that ended keeps its final epoch: a restart arms it no restore", async () => {
  const { bridge, token } = await host();
  const { intent } = await tracing(bridge, true);
  const session = await start(bridge, token);
  await observe(bridge, session, 6000);
  assert.equal(latest(bridge, session).state.status, "halted");
  await bridge.request(latest(bridge, session), "restartTrace", { tracing: intent });
  await observe(bridge, latest(bridge, session), 7000);
  const after = await seen(bridge, session);
  assert.deepEqual([after.origin, after.epoch, after.messages], ["start", 1, 3]);
});
