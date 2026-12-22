import assert from "node:assert/strict";
import test from "node:test";

import { BridgeRequestError, connectBridge } from "../../player/engine-bridge/client.js";
import { createInProcessBackend, hatch, introduceNow } from "../helpers/bridge/in-process.js";
import {
  buildLoader,
  buildId,
  buildsOf,
  generatedBuildOf,
  heldBuildOf,
  preparedBuild,
} from "../helpers/player/generated-builds.js";
import { publicationFacts } from "../../player/engine-bridge/instruction-facts.js";
import { nodeWorkerPort } from "../../player/engine-bridge/node-client.js";
import type { PlanMetadata } from "../../player/engine-bridge/player-ops.js";
import { PlayerBridge } from "../../player/runtime/player-bridge.js";
import {
  playerRuntimeKeptStateJson,
  restoreGeneratedPlayerSession,
  type PlayerProject,
} from "../../player/runtime/runtime-adapter.js";
import {
  playerRuntimeCameraView,
  playerRuntimeMedia,
  playerRuntimeMediaOrigin,
  type PlayerSession,
} from "../../player/runtime/runtime-view.js";
import type { MediaLoadReport } from "../../src/index.js";
import { DEFAULT_TEMPORAL_CONTEXT } from "../../src/temporal.js";
import { viewCalls, viewed, withoutViews } from "../helpers/debug-readers.js";
import { NO_MARKS } from "../../player/debug/debug-history-marks.js";
import { asMalformed } from "../helpers/bridge/untyped.js";
import { assertPasses } from "../helpers/player/media/player-media.js";

/*
 * The media ops' bridge: media load reports as an op, the media origin in the view's instruction facts, and the plan
 * metadata a Playroom reads by token. Each case runs in-process and through a Node Worker.
 */

const BUILD = { commit: null, dirty: null, mode: null, appVersion: null };
const PLAYER_WORKER = new URL("../../player/engine-bridge/node-worker.js", import.meta.url);
const START = { wallClockMs: 0, temporalContext: DEFAULT_TEMPORAL_CONTEXT };

/**
 * One small script with media of each kind of step: a Stage image and the camera view, an audio that repeats with cues
 * and is sought, paused by a timer block and resumed, a sound that fails to load, and a medium started in another file.
 */
const PROJECT: PlayerProject = {
  files: [
    { path: "rooms/hall.tease", source: 'global function bell {\n  playAudio async "bell.mp3"\n}' },
    {
      path: "main.tease",
      source: [
        'showImage "hall.jpg"',
        "showCamera",
        'let m = playAudio async repeat "loop.mp3" {',
        "  at 1 s {",
        '    say "one", instant',
        "  }",
        "}",
        'playAudio async "broken.mp3"',
        "bell()",
        "timer async 2 s {",
        "  m.pause()",
        "  wait 1 s",
        "  m.resume()",
        "}",
        "m.position = 500 ms",
        "wait 6 s",
        "m.stop()",
        'say "done", instant',
        "exit",
      ].join("\n"),
    },
  ],
};
/** Where each medium's `playAudio` is, read from the sources above. */
const ORIGINS: Readonly<Record<string, { readonly path: string; readonly line: number }>> = {
  "loop.mp3": { path: "main.tease", line: 3 },
  "broken.mp3": { path: "main.tease", line: 8 },
  "bell.mp3": { path: "rooms/hall.tease", line: 2 },
};
const PROJECT_BUILD = generatedBuildOf(PROJECT);

/** The in-process backend, its host given the project's build. */
const inProcess = async (): Promise<PlayerBridge> =>
  createInProcessBackend(BUILD, { packageBuild: buildLoader(PROJECT_BUILD) });

/** A Node Worker's bridge, its host given the project's build. */
const workerBridge = async (): Promise<PlayerBridge> =>
  new PlayerBridge(
    await connectBridge(nodeWorkerPort(PLAYER_WORKER, BUILD, buildsOf(PROJECT_BUILD)), BUILD),
  );

async function prepared(bridge: PlayerBridge): Promise<{ token: string; metadata: PlanMetadata }> {
  const reply = await bridge.client.request("prepare", {
    source: { kind: "package", id: buildId(PROJECT_BUILD) },
  });
  const result = reply.result;
  if (result.kind !== "prepared") throw new Error(`The project did not prepare: ${result.kind}`);
  return { token: result.plan, metadata: result.metadata };
}

/**
 * Whether the tape views the session's calls (the view projection): what it shows then holds what Debug's readers give
 * (`viewed`).
 */
let viewing = false;

/** What a session shows, comparable across backends, with the readers over it. */
const shown = (session: PlayerSession) => ({
  revision: session.revision,
  state: session.state,
  ...(viewing ? { viewed: viewed(session) } : { facts: session.facts }),
  events: [...session.events],
  media: playerRuntimeMedia(session.state),
  camera: playerRuntimeCameraView(session.state),
});

const refusedAs = (code: string) => (error: unknown) =>
  error instanceof BridgeRequestError && error.code === code;

/**
 * Plays `session` on: each unloaded medium is reported loaded (3 s) or, for `broken.mp3`, failed; then time moves
 * 500 ms with each running medium's progress. Every step's result and view is recorded, and every origin is checked.
 */
async function play(
  bridge: PlayerBridge,
  start: PlayerSession,
  steps: unknown[],
  limit = 40,
): Promise<PlayerSession> {
  let session = start;
  let atMs = session.state.observedSessionTimeMs;
  for (let step = 0; step < limit && session.state.status === "waiting"; step++) {
    const { media } = playerRuntimeMedia(session.state);
    for (const medium of media) {
      // Every medium the view shows names where it comes from.
      assert.deepEqual(
        playerRuntimeMediaOrigin(session, medium.mediaId)?.location,
        ORIGINS[medium.source],
        medium.source,
      );
      if (medium.loaded) continue;
      const report: MediaLoadReport =
        medium.source === "broken.mp3"
          ? { kind: "failed", message: "Not a sound." }
          : { kind: "loaded", durationMs: 3_000 };
      const result = await bridge.request(session, "reportMediaLoad", {
        mediaId: medium.mediaId,
        report,
      });
      session = bridge.latest(session)!;
      steps.push({ op: "reportMediaLoad", result, shown: shown(session) });
    }
    atMs += 500;
    const progress = playerRuntimeMedia(session.state).media.flatMap((medium) =>
      medium.loaded && medium.state === "running"
        ? [
            {
              mediaId: medium.mediaId,
              segment: medium.segment,
              progressMs: medium.reportedProgressMs + 500,
            },
          ]
        : [],
    );
    const result = await bridge.request(session, "observeTime", { atMs, media: progress });
    session = bridge.latest(session)!;
    assertPasses(playerRuntimeMedia(session.state).media);
    steps.push({ op: "observeTime", result, shown: shown(session) });
  }
  return session;
}

/** A tape of the media ops: refusals without effect, then the script played to its end. */
async function tape(
  bridge: PlayerBridge,
  calls = false,
): Promise<{ steps: unknown[]; last: PlayerSession }> {
  const { token, metadata } = await prepared(bridge);
  let session = await bridge.start(token, START, false);
  viewing = calls;
  if (calls) session = await viewCalls(bridge, session, true);
  const steps: unknown[] = [shown(session), metadata];
  // `planMetadata` gives what `prepare` gave; a token the host does not hold gives null.
  steps.push((await bridge.client.request("planMetadata", { plan: token })).result);
  assert.equal((await bridge.client.request("planMetadata", { plan: "p999" })).result, null);
  // Malformed on purpose, as the rows below: the host refuses them.
  await assert.rejects(
    bridge.client.request("planMetadata", asMalformed({ plan: 1 })),
    refusedAs("arguments"),
  );
  const loaded: MediaLoadReport = { kind: "loaded", durationMs: 3_000 };
  for (const args of [
    { mediaId: -1, report: loaded },
    { mediaId: 1.5, report: loaded },
    { mediaId: "1", report: loaded },
    { mediaId: 1, report: "loaded" },
    { mediaId: 1, report: loaded, more: 1 },
  ])
    await assert.rejects(
      bridge.request(session, "reportMediaLoad", asMalformed(args)),
      refusedAs("arguments"),
    );
  // A medium the session does not have, and a report the engine refuses: refusals, which change nothing. The bogus
  // report is no `MediaLoadReport`, sent as it is on purpose.
  for (const args of [
    { mediaId: 99, report: loaded },
    { mediaId: playerRuntimeMedia(session.state).media[0]!.mediaId, report: { kind: "bogus" } },
  ]) {
    const result = await bridge.request(session, "reportMediaLoad", asMalformed(args));
    session = bridge.latest(session)!;
    steps.push({ op: "reportMediaLoad", result, shown: shown(session) });
  }
  session = await play(bridge, session, steps);
  // A late report of a medium that stopped long ago changes nothing.
  const result = await bridge.request(session, "reportMediaLoad", { mediaId: 1, report: loaded });
  steps.push({ op: "reportMediaLoad", result, shown: shown(bridge.latest(session)!) });
  viewing = false;
  return { steps, last: bridge.latest(session)! };
}

test("the media ops (#1913) refuse unknown media and malformed reports, then take the media's reports, in a Worker", async () => {
  const worker = await workerBridge();
  try {
    const played = await tape(worker);
    // With the call view (the view projection) the critical view is the same.
    const full = await tape(worker, true);
    assert.deepEqual(withoutViews(full.steps), withoutViews(played.steps, ["facts"]));
    // The refusals came first, then the media's own reports.
    const outcomes = played.steps.flatMap((step) => {
      const outcome =
        typeof step === "object" &&
        step !== null &&
        "op" in step &&
        step.op === "reportMediaLoad" &&
        "result" in step &&
        typeof step.result === "object" &&
        step.result !== null &&
        "kind" in step.result
          ? step.result.kind
          : null;
      return typeof outcome === "string" ? [outcome] : [];
    });
    assert.deepEqual(outcomes.slice(0, 2), ["unknownMedia", "invalidReport"]);
    assert.ok(outcomes.includes("accepted"));
    assert.equal(played.last.state.status, "halted");
    const said = played.last.transcriptEntries.map((entry) => entry.text);
    assert.ok(said.includes("one") && said.includes("done"), said.join(" | "));
  } finally {
    worker.client.terminate();
  }
});

/** The save of the in-process run after `steps` of play, and the save the run ends with. */
async function checkpoint(playSteps: number): Promise<{ json: string; final: unknown }> {
  const bridge = await inProcess();
  const { token } = await prepared(bridge);
  const started = await bridge.start(token, START, false);
  const paused = await play(bridge, started, [], playSteps);
  const json = hatch(paused, playerRuntimeKeptStateJson);
  const finished = await play(bridge, paused, []);
  return { json, final: hatch(finished, playerRuntimeKeptStateJson) };
}

for (const [when, playSteps] of [
  ["waits for its load", 0],
  ["plays", 3],
] as const)
  test(`a session restored while a medium ${when} plays on through the media ops, in-process and in a Worker`, async () => {
    const { json, final } = await checkpoint(playSteps);
    // In-process through the tests' factory (`introduceNow`); the Playroom restores through the `restoreKept` op.
    const local = await inProcess();
    const { token } = await prepared(local);
    const restoredHere = introduceNow(
      local,
      (host) => restoreGeneratedPlayerSession(host.build(token).restore(json), []),
      NO_MARKS,
    );
    if (playSteps === 0)
      assert.ok(
        playerRuntimeMedia(restoredHere.state).media.some((medium) => !medium.loaded),
        "a medium waits for its load",
      );
    const localSteps: unknown[] = [];
    const restored = await play(local, restoredHere, localSteps);
    assert.deepEqual(
      hatch(restored, playerRuntimeKeptStateJson),
      final,
      "the uninterrupted run's state",
    );
    // In a Worker, restored in its realm by `restoreKept`, then played through the same ops: the same replies and views.
    const worker = await workerBridge();
    try {
      const held = await prepared(worker);
      const identity = (await heldBuildOf(PROJECT_BUILD)).identity;
      const remote = await worker.restoreKept(held.token, identity, json, [], NO_MARKS);
      if (typeof remote === "string") assert.fail(`the save restored as ${remote}`);
      const steps: unknown[] = [];
      await play(worker, remote, steps);
      assert.deepEqual(steps, localSteps);
    } finally {
      worker.client.terminate();
    }
  });

test("instruction facts are made once per instruction of a plan, however often its sessions publish", async () => {
  const bridge = await inProcess();
  const { token } = await prepared(bridge);
  const session = await bridge.start(token, START, false);
  // The facts of one publication are the same objects in the next: read from the plan's cache, not made again.
  const first = hatch(session, (held) => publicationFacts(held, false).owners);
  const later = await play(bridge, session, [], 2);
  const again = hatch(later, (held) => publicationFacts(held, false).owners);
  for (const id of Object.keys(first).map(Number))
    if (id in again) assert.equal(again[id], first[id]);
  assert.ok(Object.keys(first).length > 0);
});

test("a medium an observation in transit already stopped has no origin once the transit is delivered first", async () => {
  // As `reportFailedMedia` looks a failing medium up: the session's replies in transit apply first, as through the
  // facade, so a medium the host already stopped gives no unusable-media notice.
  const build = generatedBuildOf(
    'let m = playAudio async "a.mp3"\nwait 1 s\nm.stop()\nshowButton "x"\nexit',
  );
  const bridge = createInProcessBackend(BUILD, { delayMs: 250, packageBuild: buildLoader(build) });
  const token = await preparedBuild(bridge, build);
  let session = await bridge.start(token, START, false);
  const { mediaId } = playerRuntimeMedia(session.state).media[0]!;
  await bridge.request(session, "reportMediaLoad", {
    mediaId,
    report: { kind: "loaded", durationMs: 9_000 },
  });
  session = bridge.latest(session)!;
  assert.ok(playerRuntimeMediaOrigin(session, mediaId), "the medium plays");
  // The observation that reaches `m.stop()`: once its reply applied, the medium has no origin.
  const stopping = bridge.request(session, "observeTime", { atMs: 1_500, media: [] });
  assert.ok(playerRuntimeMediaOrigin(bridge.latest(session)!, mediaId), "not yet applied");
  await stopping;
  assert.equal(playerRuntimeMediaOrigin(bridge.latest(session)!, mediaId), null);
});
