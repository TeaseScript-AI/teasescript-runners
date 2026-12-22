import assert from "node:assert/strict";
import test from "node:test";

import type { PlayerProject } from "../../player/runtime/runtime-adapter.js";
import { BridgeRequestError, connectBridge } from "../../player/engine-bridge/client.js";
import { nodeWorkerPort } from "../../player/engine-bridge/node-client.js";
import { PlayerBridge } from "../../player/runtime/player-bridge.js";
import {
  playerRuntimeCalls,
  playerRuntimeDebugNow,
  playerRuntimeMedia,
  playerRuntimePermanentButtons,
  type PlayerSession,
} from "../../player/runtime/runtime-view.js";
import { DEFAULT_TEMPORAL_CONTEXT } from "../../src/temporal.js";
import { viewCalls, viewed } from "../helpers/debug-readers.js";
import { hatch, inProcessBridge as inProcessBackend } from "../helpers/bridge/in-process.js";
import { preparedBuild, servedBuilds } from "../helpers/player/generated-builds.js";
import { untypedBridge } from "../helpers/bridge/untyped.js";

/*
 * The view projection: every publication carries the critical view, the state without its active calls;
 * the call view comes with publications only while the main side views the session's calls (`viewCalls`), and with
 * the stop's acknowledgement. Debug's readers read the published view alone.
 */

const BUILD = { commit: null, dirty: null, mode: null, appVersion: null };
const PLAYER_WORKER = new URL("../../player/engine-bridge/node-worker.js", import.meta.url);
const START = { wallClockMs: 0, temporalContext: DEFAULT_TEMPORAL_CONTEXT };

/** A wait inside two nested function calls, and a lock after them. */
const SCRIPT = [
  "function inner {",
  "  wait 2 s",
  "}",
  "function outer {",
  "  inner()",
  "}",
  "outer()",
  'say "after", instant',
  'let locked = encryptText("payload", password: askPassword("Choose"), publicKey: false, timeLock: false)',
  'say "done", instant',
  "exit",
].join("\n");

/** The builds of `SCRIPT` and of each kind's project (`KINDS`), as a development server serves them. */
const SERVED = servedBuilds(SCRIPT);

/** `script`'s generated build, prepared in `bridge`'s host. */
const prepared = (bridge: PlayerBridge, script: string | PlayerProject = SCRIPT): Promise<string> =>
  preparedBuild(bridge, SERVED.of(script));

/** The in-process backend, its host given the builds served. */
const inProcessBridge = (delayMs?: number): Promise<PlayerBridge> =>
  inProcessBackend(delayMs, SERVED.loader);

async function worker(): Promise<PlayerBridge> {
  return new PlayerBridge(
    await connectBridge(nodeWorkerPort(PLAYER_WORKER, BUILD, SERVED.builds()), BUILD),
  );
}

/** `body` on a Worker's backend, ended after it. */
async function onWorker(body: (bridge: PlayerBridge, name: string) => Promise<void>) {
  const remote = await worker();
  try {
    await body(remote, "worker");
  } finally {
    remote.client.terminate();
  }
}

test("without a demand no publication carries the calls; with one each does; after it ends none does", async () => {
  await onWorker(async (bridge, name) => {
    let session = await bridge.start(await prepared(bridge), START, false);
    const minimal = (current: PlayerSession) => {
      assert.equal("calls" in current.state, false, name);
      assert.equal(current.callView, null, name);
      viewed(current);
    };
    minimal(session);
    await bridge.request(session, "observeTime", { atMs: 500, media: [] });
    session = bridge.latest(session)!;
    minimal(session);

    session = await viewCalls(bridge, session, true);
    // The merged session is the same publication, with its calls: two frames, `outer` and `inner`.
    assert.deepEqual(
      playerRuntimeCalls(session)?.map((call) => call.name),
      ["inner", "outer"],
      name,
    );
    await bridge.request(session, "observeTime", { atMs: 1_000, media: [] });
    session = bridge.latest(session)!;
    assert.equal(session.callView?.calls.length, 2, name);
    assert.equal("calls" in session.state, false, name);
    viewed(session);

    session = await viewCalls(bridge, session, false);
    minimal(session);
    await bridge.request(session, "observeTime", { atMs: 1_500, media: [] });
    minimal(bridge.latest(session)!);
  });
});

test("a call view reply of another revision than the store's is dropped", async () => {
  const bridge = await inProcessBridge();
  const session = await bridge.start(await prepared(bridge), START, false);
  const store = bridge.store(session)!;
  const reply = {
    revision: session.revision - 1,
    facts: { owners: {}, next: null, calls: [], steps: null },
    callView: { calls: [] },
  };
  assert.equal(store.mergeCallView(reply), null);
  assert.equal(store.session, session);
  assert.equal(store.mergeCallView({ ...reply, revision: session.revision + 1 }), null);
  assert.equal(store.session, session);
});

test("a call view request behind an op whose reply is in transit: the op's publication shows first, without calls", async () => {
  await onWorker(async (local) => {
    const session = await local.start(await prepared(local), START, false);
    const applied: { readonly revision: number; readonly calls: boolean }[] = [];
    const record = () => {
      const latest = local.latest(session)!;
      applied.push({ revision: latest.revision, calls: latest.callView !== null });
    };
    const observed = local.request(session, "observeTime", { atMs: 500, media: [] }).then(record);
    const merged = local.viewCalls(session, true).then((next) => {
      record();
      return next;
    });
    await observed;
    const after = await merged;
    // FIFO: the observation's publication, then the call view merged into that same revision.
    assert.deepEqual(applied, [
      { revision: session.revision + 1, calls: false },
      { revision: session.revision + 1, calls: true },
    ]);
    assert.equal(after, local.latest(session));
  });
});

test("a facade call flushes a call view reply in transit and keeps it across a same-revision keep", async () => {
  const bridge = await inProcessBridge(50);
  const session = await bridge.start(await prepared(bridge), START, true);
  const pending = bridge.viewCalls(session, true);
  const events = bridge.latest(session)!.events.length;
  // The facade delivers the session's replies in transit first: the call view is merged before it runs.
  const seen = hatch(session, () => bridge.latest(session)!);
  assert.notEqual(seen.callView, null);
  assert.equal(seen.events.length, events, "no event is replayed");
  assert.equal(await pending, seen);
  // `beginRecording` keeps the session at its revision without publishing; the call view stays.
  await bridge.request(seen, "beginRecording", null);
  assert.equal(bridge.latest(session)!.callView?.calls.length, 2);
  assert.equal(bridge.latest(session)!.revision, seen.revision);
});

test("a Playroom error stop freezes the session with its call view, unasked, and changes nothing it shows", async () => {
  await onWorker(async (bridge, name) => {
    const session = await bridge.start(await prepared(bridge), START, false);
    await bridge.request(session, "observeTime", { atMs: 500, media: [] });
    const before = bridge.latest(session)!;
    assert.equal(before.callView, null);
    await bridge.halt(session);
    const frozen = bridge.latest(session)!;
    assert.equal(bridge.frozen(session), true, name);
    assert.deepEqual(
      [frozen.revision, frozen.state, frozen.events.length],
      [before.revision, before.state, before.events.length],
      name,
    );
    assert.deepEqual(
      playerRuntimeCalls(frozen)?.map((call) => call.name),
      ["inner", "outer"],
      name,
    );
    assert.equal(playerRuntimeDebugNow(frozen, 0)?.waitingAt?.kind, "wait", name);
    // Nothing reaches the stopped session: a call view request is refused.
    await assert.rejects(
      bridge.viewCalls(frozen, true),
      (error: unknown) => error instanceof BridgeRequestError && error.code === "halted",
    );
  });
});

test("a call view request crossing the stop: after the stop the session has its call view, its state unchanged", async () => {
  // A reply waits on one timer queue whatever its delay, and the stop flushes it at once, so one delay is enough.
  const bridge = await inProcessBridge(0);
  const session = await bridge.start(await prepared(bridge), START, false);
  const before = bridge.latest(session)!;
  const requested = bridge.viewCalls(session, true).then(
    () => "merged",
    (error: unknown) =>
      error instanceof BridgeRequestError && error.code === "halted" ? "refused" : "failed",
  );
  await bridge.halt(session);
  assert.notEqual(await requested, "failed");
  const frozen = bridge.latest(session)!;
  assert.deepEqual([frozen.revision, frozen.state], [before.revision, before.state]);
  assert.equal(frozen.callView?.calls.length, 2);
});

test("Debug's readers give results that share nothing with the view they read", async () => {
  const bridge = await inProcessBridge();
  let session = await bridge.start(await prepared(bridge), START, false);
  // To the lock: through the wait, the call returns and the next say.
  await bridge.request(session, "observeTime", { atMs: 3_000, media: [] });
  session = await viewCalls(bridge, bridge.latest(session)!, true);
  const foreground = session.state.foregroundAction;
  assert.equal(foreground?.kind, "lock");
  const now = playerRuntimeDebugNow(session, 0)!;
  const choices = now.waitingAt?.lock?.choices;
  assert.ok(choices !== undefined && foreground.kind === "lock");
  assert.notEqual(choices, foreground.choices);
  assert.equal(Object.isFrozen(choices), true);
  assert.deepEqual(choices, foreground.choices);
  // No object of the result, an array included, is an object of the view.
  const viewObjects = new Set<unknown>();
  const collect = (value: unknown) => {
    if (typeof value !== "object" || value === null || viewObjects.has(value)) return;
    viewObjects.add(value);
    for (const item of Object.values(value)) collect(item);
  };
  collect(session);
  const shared: unknown[] = [];
  const check = (value: unknown) => {
    if (typeof value !== "object" || value === null) return;
    if (viewObjects.has(value)) shared.push(value);
    for (const item of Object.values(value)) check(item);
  };
  check(now);
  check(playerRuntimeCalls(session));
  assert.deepEqual(shared, []);
});

/**
 * The debug facts no tape of the session, input, media or resource ops reaches: a called file's frame, a blocking timer
 * and one that a block suspended, a timed button's countdown, and the frames of a permanent button's and a media cue's
 * blocks. Each runs on a Worker with its calls viewed, each cut equal to the same cut in process, where `viewed` checks
 * every reader against the readers before the view projection; the facts seen must cover each kind.
 */
const KINDS: readonly {
  readonly name: string;
  readonly project: string | PlayerProject;
  /** What to do next with the session, or `null` when done. */
  readonly next: (session: PlayerSession, step: number) => readonly [string, unknown] | null;
}[] = [
  {
    name: "called file",
    project: {
      files: [
        { path: "main.tease", source: 'call "rooms/hall.tease"\nsay "back", instant\nexit\n' },
        { path: "rooms/hall.tease", source: "wait 2 s\nend\n" },
      ],
    },
    next: () => null,
  },
  {
    name: "blocking and suspended timers",
    project: [
      "timer async 1 s {",
      "  wait 5 s",
      "}",
      'timer(duration: 10 s, display: "visible", label: "Blocking")',
      "exit",
    ].join("\n"),
    next: (_session, step) => (step === 0 ? ["observeTime", { atMs: 1_000, media: [] }] : null),
  },
  { name: "timed button", project: 'showButton "Go", timeout: 5 s\nexit', next: () => null },
  {
    name: "permanent button block",
    project: 'showPermanentButton "Tick" {\n    wait 3 s\n}\nshowButton "End"\nexit',
    next: (session, step) =>
      step === 0
        ? [
            "pressPermanentButton",
            { buttonId: playerRuntimePermanentButtons(session.state)[0]!.buttonId },
          ]
        : null,
  },
  {
    name: "media cue block",
    project:
      'let m = playAudio async "a.mp3" {\n    at 1 s {\n        wait 4 s\n    }\n}\nwait 10 s\nexit',
    next: (session, step) => {
      const medium = playerRuntimeMedia(session.state).media[0];
      if (medium === undefined) return null;
      if (step === 0)
        return [
          "reportMediaLoad",
          { mediaId: medium.mediaId, report: { kind: "loaded", durationMs: 3_000 } },
        ];
      if (step === 1)
        return [
          "observeTime",
          {
            atMs: 1_500,
            media: [{ mediaId: medium.mediaId, segment: medium.segment, progressMs: 1_500 }],
          },
        ];
      return null;
    },
  },
];
for (const kind of KINDS) SERVED.of(kind.project);

test("button, file, media and timer calls, blocking and background timers and a button countdown come through Worker publications as in process, where the readers give them as before the reply's views (#1918)", async () => {
  await onWorker(async (bridge, backend) => {
    const seen = {
      calls: new Set<string>(),
      timers: new Set<string>(),
      countdowns: new Set<string>(),
    };
    for (const kind of KINDS) {
      // `viewed` checks its readers against the plan only in process.
      const local = await inProcessBridge();
      let session = await bridge.start(await prepared(bridge, kind.project), START, false);
      let mirror = await local.start(await prepared(local, kind.project), START, false);
      session = await viewCalls(bridge, session, true);
      mirror = await viewCalls(local, mirror, true);
      for (let step = 0; ; step += 1) {
        // Each cut has its call view, so `viewed` checks the full readers.
        assert.ok(
          session.callView !== null && mirror.callView !== null,
          `${kind.name}: call view at step ${step}`,
        );
        const result = viewed(session);
        assert.deepEqual(result, viewed(mirror), `${backend}: ${kind.name}, step ${step}`);
        for (const call of result.calls ?? []) seen.calls.add(call.kind);
        for (const timer of result.now?.timers ?? [])
          seen.timers.add(`${timer.blocking ? "blocking" : "background"} ${timer.state}`);
        if (result.countdown !== null) seen.countdowns.add(result.countdown.kind);
        const next = kind.next(session, step);
        const mirrored = kind.next(mirror, step);
        if (next === null || mirrored === null) {
          assert.equal(next, mirrored, `${kind.name}: both end at step ${step}`);
          break;
        }
        // The kind's next op, picked at run time.
        await untypedBridge(bridge).request(session, next[0], next[1]);
        await untypedBridge(local).request(mirror, mirrored[0], mirrored[1]);
        session = bridge.latest(session)!;
        mirror = local.latest(mirror)!;
      }
    }
    // Every kind of call; blocking timers running and suspended, and a background one; the timed button's countdown.
    assert.deepEqual([...seen.calls].sort(), ["button", "file", "media", "timer"], backend);
    for (const timer of ["blocking running", "blocking suspended", "background running"])
      assert.ok(seen.timers.has(timer), `${backend}: ${timer}`);
    assert.ok(seen.countdowns.has("button"), backend);
  });
});
