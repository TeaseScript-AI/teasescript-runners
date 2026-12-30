import assert from "node:assert/strict";
import baseTest from "node:test";

import { BridgeRequestError, connectBridge } from "../../player/engine-bridge/client.js";
import { loadBuildSource } from "../../player/engine-bridge/build-source.js";
import { nodeWorkerPort } from "../../player/engine-bridge/node-client.js";
import type { HeldMedia } from "../../player/engine-bridge/held-media.js";
import type { PackageBuild } from "../../player/engine-bridge/player-ops.js";
import type { GeneratedRecording } from "../../player/debug/generated-recording.js";
import { replayGeneratedRecording } from "../../player/debug/generated-replay.js";
import { NO_MARKS } from "../../player/debug/debug-history-marks.js";
import { PlayerBridge } from "../../player/runtime/player-bridge.js";
import type { PlayerCaptureAnswer } from "../../player/runtime/runtime-adapter.js";
import type { PlayerSession } from "../../player/runtime/runtime-view.js";
import { compileProject } from "../../src/compiler.js";
import { generateJavaScript } from "../../src/compiler/javascript/generate.js";
import type { RandomOutcome } from "../../src/playback.js";
import { serializeValidatedRuntimeJson } from "../../src/runtime/snapshot/checkpoint-json.js";
import { DEFAULT_TEMPORAL_CONTEXT } from "../../src/temporal.js";
import { buildId } from "../helpers/player/generated-builds.js";
import { skipping } from "../helpers/core-refusals.js";
import { answeringBridge } from "../helpers/bridge/untyped.js";

const test = skipping(baseTest, import.meta.url);

/*
 * Recording a session of generated code in a Worker, replayed in the test's realm from its anchor to the save the
 * Worker keeps of the publication shown (#3040; its design, #3040 comment 54365). Expected values: docs/DEBUGGER.md
 * "Debug export", #3040's comments 35226 (facts 2, 5, 8, 9, 21, 23) and 34699 (fact 4). The recorder's endings and
 * limits on the runner: `tests/player/player-generated-recording.test.ts`.
 */

const BUILD = { commit: null, dirty: null, mode: null, appVersion: null };
const PLAYER_WORKER = new URL("../../player/engine-bridge/node-worker.js", import.meta.url);
const OPTIONS = { debugMode: true, wallClockMs: 0, seed: 7 };
const CONTINUE = { capture: { wallClockMs: 60_000, temporalContext: DEFAULT_TEMPORAL_CONTEXT } };
const lines = (...parts: readonly string[]) => parts.join("\n");
const number = (value: number): RandomOutcome => ({ kind: "number", value });

interface Host {
  readonly bridge: PlayerBridge;
  readonly token: string;
  readonly owner: number;
  readonly builds: Parameters<typeof replayGeneratedRecording>[0];
  /** The release build without `change`, where `change` was given. */
  readonly sound: Parameters<typeof replayGeneratedRecording>[0]["release"] | null;
  /** The ids of the plan's random sites. */
  readonly sites: readonly string[];
}

/** A Worker given `source`'s release and debug builds, `change` applied to the release module. */
async function host(source: string, change?: (module: string) => string): Promise<Host> {
  const { plan, diagnostics } = compileProject([{ path: "main.tease", source }]);
  assert.ok(plan !== null, diagnostics[0]?.message);
  const of = (debug: boolean): PackageBuild => {
    const { table, module } = generateJavaScript(plan, debug ? { form: "debug" } : {});
    return {
      plan: serializeValidatedRuntimeJson(plan),
      table: JSON.stringify(table),
      module: debug || change === undefined ? module : change(module),
    };
  };
  const release = of(false);
  const debug = of(true);
  const id = buildId(release);
  const bridge = new PlayerBridge(
    await connectBridge(nodeWorkerPort(PLAYER_WORKER, BUILD, { [id]: { release, debug } }), BUILD),
  );
  const reply = await bridge.client.request("prepare", {
    source: { kind: "package", id, plan: id },
  });
  assert.ok(reply.result.kind === "prepared");
  return {
    bridge,
    token: reply.result.plan,
    owner: bridge.claim(Symbol("playroom")),
    sites: reply.result.metadata.randomSites.map(({ id }) => id),
    builds: {
      release: await loadBuildSource(plan, release.table, release.module),
      debug: await loadBuildSource(plan, debug.table, debug.module, "debug"),
    },
    sound:
      change === undefined
        ? null
        : await loadBuildSource(plan, release.table, generateJavaScript(plan).module),
  };
}

const latest = (at: Host, session: PlayerSession) => at.bridge.latest(session) ?? session;
const start = (at: Host) => at.bridge.start(at.token, OPTIONS, false, { owner: at.owner });
const observe = (at: Host, session: PlayerSession, atMs: number) =>
  at.bridge.request(session, "observeTime", { atMs, media: [] });
const answer = (at: Host, session: PlayerSession, text: string, observeAtMs?: number) => {
  const action = latest(at, session).state.foregroundAction;
  assert.ok(action !== null);
  return answeringBridge(at.bridge).request(session, "submitComposer", {
    actionId: action.actionId,
    text,
    input: "enter",
    ...(observeAtMs === undefined ? {} : { observe: { atMs: observeAtMs, media: [] } }),
  });
};
const randomIntent = (at: Host) => ({
  owner: at.owner,
  control: { sites: [] },
  resetAt: 0,
  intent: at.bridge.nextRandomIntent(),
});
/** Choose outcomes on, pausing at every draw (`useRandomControl.flushRandom`). */
async function chooseOutcomes(at: Host, session: PlayerSession) {
  await at.bridge.client.request("loadDebugForm", { plan: at.token });
  await at.bridge.client.request(
    "randomControl",
    { intent: randomIntent(at) },
    { after: session.id },
  );
}
const drawOf = (at: Host, session: PlayerSession) => latest(at, session).state.randomDraw ?? null;
const resolve = (
  at: Host,
  session: PlayerSession,
  outcome: "natural" | RandomOutcome,
  drawId = drawOf(at, session)!.drawId,
) => at.bridge.request(session, "resolveDraw", { drawId, outcome, record: null });

async function recordingOf(at: Host): Promise<GeneratedRecording> {
  const { result } = await at.bridge.client.request("readRecording", { ticket: null });
  assert.ok(result !== null, "the connection holds a recording");
  return result;
}

/** What the Worker keeps of the publication shown: its save, and the events it shows. */
async function shownOf(at: Host, session: PlayerSession) {
  const shown = latest(at, session);
  const keep = await at.bridge.read(shown, "captureKeep", { plan: at.token });
  assert.ok(keep.kind === "captured");
  return { save: keep.snapshotJson, events: shown.events.slice(0, keep.eventsThrough) };
}

/** A session restored from `kept` in the Worker. */
async function restoredOf(at: Host, kept: Awaited<ReturnType<typeof shownOf>>) {
  const restored = await at.bridge.restoreKept(
    at.token,
    (await at.bridge.client.request("planText", { plan: at.token })).result,
    kept.save,
    kept.events,
    NO_MARKS,
  );
  assert.ok(typeof restored === "object", String(restored));
  return restored;
}

/** Checks the connection's recording ends at `session`'s save shown and replays to it, with the events shown after the first `from`. */
async function assertReplaysShown(at: Host, session: PlayerSession, from = 0) {
  const shown = await shownOf(at, session);
  const recording = await recordingOf(at);
  assert.equal(
    recording.end,
    shown.save,
    "the recording ends at the save of the publication shown",
  );
  const verdict = replayGeneratedRecording(at.builds, recording);
  assert.ok(verdict.kind === "reproduced", JSON.stringify(verdict));
  assert.equal(verdict.end, shown.save, "the replay reaches the save of the publication shown");
  assert.deepEqual(
    JSON.parse(JSON.stringify(verdict.events)),
    JSON.parse(JSON.stringify(shown.events.slice(from))),
    "the replay emits the events shown since the anchor",
  );
  return recording;
}

const kinds = (recording: GeneratedRecording) => recording.invocations.map(({ kind }) => kind);

async function withHost<T>(at: Promise<Host>, body: (at: Host) => Promise<T>): Promise<T> {
  const held = await at;
  try {
    return await body(held);
  } finally {
    held.bridge.client.terminate();
  }
}

const TWO_DRAWS = lines(
  'timer async 500 ms { say "tick", instant }',
  "wait 1 s",
  "let x = randomInteger(1..=3)",
  "let y = randomInteger(1..=3)",
  'say "${x} ${y}", instant',
  "wait 10 s",
  "exit",
);

/** `draws` draws in a loop, run by the call that reaches them. */
const drawLoop = (draws: number) => [
  `for i in 1..=${draws} {`,
  "  let n = randomInteger(1..=3)",
  "}",
];

/** What `recording`'s invocations keep, as the recorder charges it: each one's arguments, inputs and result as JSON. */
const charged = (recording: GeneratedRecording) =>
  recording.invocations.reduce(
    (sum, { args, seq: _seq, call: _call, ...kept }) =>
      sum + JSON.stringify(args).length + JSON.stringify(kept).length,
    0,
  );

/**
 * Checks that the connection's recording replays to `session`'s save shown, emitting the events shown last: those after
 * the state the recording starts again at, wherever that is.
 */
async function assertReplaysTail(at: Host, session: PlayerSession) {
  const shown = await shownOf(at, session);
  const recording = await recordingOf(at);
  assert.ok(recording.complete, String(recording.reason));
  const verdict = replayGeneratedRecording(at.builds, recording);
  assert.ok(verdict.kind === "reproduced", JSON.stringify(verdict));
  assert.equal(verdict.end, shown.save, "the replay reaches the save of the publication shown");
  assert.deepEqual(
    JSON.parse(JSON.stringify(verdict.events)),
    JSON.parse(JSON.stringify(shown.events.slice(shown.events.length - verdict.events.length))),
    "the replay emits the events shown last",
  );
  return recording;
}

test("at a fixed argument size, a call whose decisions pass the limit alone, or past the calls before it, starts the recording again after it", async () => {
  // Choose outcomes' random mode at every site: each draw a decision the recording keeps.
  const started = (at: Host) =>
    at.bridge.start(at.token, OPTIONS, false, {
      owner: at.owner,
      intent: {
        ...randomIntent(at),
        control: { sites: at.sites.map((id) => [id, "random"] as const) },
      },
    });
  await withHost(host(lines(...drawLoop(30_000), "wait 10 s", "exit")), async (at) => {
    const session = await started(at);
    assert.equal(latest(at, session).state.status, "waiting");
    const empty = await assertReplaysTail(at, session);
    assert.deepEqual([kinds(empty), empty.anchor?.save], [[], (await shownOf(at, session)).save]);
    await observe(at, session, 11_000);
    assert.deepEqual(kinds(await assertReplaysTail(at, session)), ["observeTime", "run"]);
  });
  await withHost(
    host(lines(...drawLoop(15_000), "wait 1 s", ...drawLoop(15_000), "wait 10 s", "exit")),
    async (at) => {
      const session = await started(at);
      const first = await recordingOf(at);
      assert.deepEqual([first.complete, kinds(first)], [true, ["run"]]);
      await observe(at, session, 1_000);
      assert.equal(latest(at, session).state.status, "waiting");
      // The observation is kept; the run after it, which draws, passes the limit and the recording starts after it.
      const empty = await assertReplaysTail(at, session);
      assert.deepEqual([kinds(empty), empty.anchor?.save], [[], (await shownOf(at, session)).save]);
    },
  );
});

test("an ordinary Debug session whose answers pass the limit keeps a complete recording, started again where it passed", () =>
  withHost(
    host(
      lines(
        "let n = 0",
        "while n < 60 {",
        '  let answer = askText "Next?"',
        "  n = n + 1",
        "}",
        "exit",
      ),
    ),
    async (at) => {
      const session = await start(at);
      const first = await recordingOf(at);
      // Each answer keeps its text more than once: about 55,000 code units, so the limit passes near answer 38.
      for (let n = 0; n < 60; n++) await answer(at, session, "a".repeat(16_384));
      assert.equal(latest(at, session).state.status, "halted");
      const recording = await assertReplaysTail(at, session);
      assert.notEqual(recording.anchor?.save, first.anchor?.save, "started again");
      assert.ok(recording.invocations.some(({ kind }) => kind === "completeAction"));
    },
  ));

test("a catch-up copy that passes the limit starts its own recording again; a drop leaves the session's, an adoption takes the copy's, and an earlier ticket keeps what it captured", () =>
  withHost(host(TWO_DRAWS), async (at) => {
    const session = await start(at);
    // Reports of a media the session does not have, their result of a fixed size, fill the recording to 10 code units
    // short of the limit.
    const report = (data: string) =>
      at.bridge.request(session, "reportMediaLoad", {
        mediaId: 999,
        report: { kind: "failed", message: data },
      });
    const before = charged(await recordingOf(at));
    await report("");
    const empty = charged(await recordingOf(at)) - before;
    await report("x".repeat(2 * 1024 * 1024 - charged(await recordingOf(at)) - empty - 10));
    const filled = await recordingOf(at);
    assert.equal(charged(filled), 2 * 1024 * 1024 - 10);
    const captured = (await at.bridge.client.request("captureRecording", { session: session.id }))
      .result;
    assert.ok(captured.kind === "captured");
    const catchUp = async (adopt: boolean) => {
      await at.bridge.request(session, "beginCatchUp", { targetMs: 600 });
      let step = "more";
      for (let n = 0; n < 20 && step === "more"; n++)
        step = await at.bridge.request(session, "stepCatchUp", { budgetMs: 200 });
      assert.equal(step, "done");
      if (adopt)
        assert.deepEqual(await at.bridge.request(session, "adoptCatchUp", null), { adopted: true });
      else await at.bridge.request(session, "dropCatchUp", null);
    };
    await catchUp(false);
    assert.deepEqual(await recordingOf(at), filled, "a dropped copy changes nothing");
    await catchUp(true);
    const adopted = await assertReplaysTail(at, session);
    assert.notEqual(adopted.anchor?.save, filled.anchor?.save, "the copy started again");
    assert.equal(adopted.epoch, filled.epoch);
    const read = await at.bridge.client.request("readRecording", { ticket: captured.ticket });
    assert.deepEqual(read.result, filled, "the ticket keeps the recording it captured");
    await at.bridge.client.request("releaseRecording", { ticket: captured.ticket });
  }));

test("a recording begins at Start's fresh state, keeps the answer's input, and replays to the save shown", () =>
  withHost(
    host(
      lines(
        'say "a", instant',
        'let n = askText "Name?"',
        'say "hi ${n}", instant',
        "wait 1 s",
        "exit",
      ),
    ),
    async (at) => {
      const session = await start(at);
      await answer(at, session, "Ann");
      await observe(at, session, 1_000);
      assert.equal(latest(at, session).state.status, "halted");
      const recording = await assertReplaysShown(at, session);
      // An accepted answer and an observation are each followed by the run that continues the session.
      assert.deepEqual(kinds(recording), ["run", "completeAction", "run", "observeTime", "run"]);
      assert.deepEqual(
        [recording.endsBy, recording.complete, recording.invocations[1]!.input],
        ["live", true, "enter"],
      );
    },
  ));

test("an answer that carries its time observation records the observation, then the answer, and replays to the save shown (#6970)", () =>
  withHost(host(lines('let n = askText "Name?"', 'say "hi ${n}", instant', "exit")), async (at) => {
    const session = await start(at);
    await answer(at, session, "Ann", 400);
    assert.equal(latest(at, session).state.status, "halted");
    const recording = await assertReplaysShown(at, session);
    const recorded = kinds(recording);
    assert.ok(
      recorded.indexOf("observeTime") >= 0 &&
        recorded.indexOf("observeTime") < recorded.indexOf("completeAction"),
      recorded.join(", "),
    );
  }));

test("a catch-up copy's recording is the session's once adopted; Choose outcomes moves it into the debug form, and each draw's resolution extends the call that paused", () =>
  withHost(host(TWO_DRAWS), async (at) => {
    const session = await start(at);
    const first = await recordingOf(at);
    const catchUp = async (adopt: boolean | null, targetMs = 600) => {
      await at.bridge.request(session, "beginCatchUp", { targetMs });
      let step = "more";
      for (let n = 0; n < 20 && step === "more"; n++)
        step = await at.bridge.request(session, "stepCatchUp", { budgetMs: 200 });
      assert.equal(step, "done");
      if (adopt)
        assert.deepEqual(await at.bridge.request(session, "adoptCatchUp", null), { adopted: true });
      else if (adopt === false) await at.bridge.request(session, "dropCatchUp", null);
    };
    await catchUp(false);
    assert.deepEqual(await recordingOf(at), first, "a dropped copy changes nothing");
    await catchUp(true);
    const adopted = await assertReplaysShown(at, session);
    // A recording begun while a copy catches up drops the copy, which carries the recording before it.
    await catchUp(null, 900);
    const from = (await shownOf(at, session)).events.length;
    await at.bridge.request(session, "beginRecording", null);
    const begun = await recordingOf(at);
    assert.ok(begun.epoch > adopted.epoch);
    assert.deepEqual(await at.bridge.request(session, "adoptCatchUp", null), { adopted: false });
    assert.equal((await recordingOf(at)).epoch, begun.epoch);
    await chooseOutcomes(at, session);
    await observe(at, session, 1_000);
    const draw = drawOf(at, session);
    assert.ok(draw !== null, "the author's draw pauses");
    const paused = await assertReplaysShown(at, session, from);
    assert.deepEqual(kinds(paused).filter((kind) => kind === "intoDebugForm").length, 1);
    assert.equal(
      (await resolve(at, session, number(3), draw.drawId + 1)).outcome.kind,
      "staleDraw",
    );
    assert.deepEqual(await recordingOf(at), paused, "a refused resolution is no invocation");
    await resolve(at, session, number(2));
    assert.notEqual(drawOf(at, session), null, "the resolution runs on to the second draw");
    await resolve(at, session, "natural");
    assert.equal(latest(at, session).state.status, "waiting");
    const done = await assertReplaysShown(at, session, from);
    const last = paused.invocations.at(-1)!;
    assert.deepEqual(
      done.invocations.slice(paused.invocations.length).map(({ kind, call }) => [kind, call]),
      [
        ["resumeRandomDraw", last.call],
        ["resumeRandomDraw", last.call],
        ["run", last.call + 1],
      ],
    );
  }));

test("a recording begun at a restored state keeps Continue's capture, and freezes at a language failure", () =>
  withHost(
    host(
      lines(
        'say "before", instant',
        'let value = askText "Value?"',
        'say "answer ${value}", instant',
        'let values = ["only"]',
        'say "${values[5]}", instant',
        "exit",
      ),
    ),
    async (at) => {
      const kept = await shownOf(at, await start(at));
      const session = await restoredOf(at, kept);
      await at.bridge.request(session, "beginRecording", null);
      await at.bridge.request(session, "continue", CONTINUE);
      await answer(at, session, "Jane");
      assert.equal(latest(at, session).state.status, "failed");
      const recording = await assertReplaysShown(at, session, kept.events.length);
      assert.deepEqual(
        [recording.anchor?.save, recording.endsBy, kinds(recording)[0]],
        [kept.save, "failed", "recordContinueCapture"],
      );
      await observe(at, session, 4_000).catch(() => null);
      assert.deepEqual(await recordingOf(at), recording, "a later call adds nothing");
    },
  ));

test("after Continue at a kept draw, a refused resolution between two accepted ones is no invocation, and the first resolution starts a call of its own", () =>
  withHost(host(TWO_DRAWS), async (at) => {
    const started = await start(at);
    await chooseOutcomes(at, started);
    await observe(at, started, 1_000);
    const kept = await shownOf(at, started);
    const session = await restoredOf(at, kept);
    await at.bridge.client.request(
      "adoptRandom",
      { session: session.id, intent: randomIntent(at) },
      { after: session.id },
    );
    await at.bridge.request(session, "beginRecording", null);
    // Continue's capture is refused while the draw waits (`randomDrawPending`): no invocation.
    await at.bridge.request(session, "continue", CONTINUE);
    await resolve(at, session, number(3));
    const second = drawOf(at, session);
    assert.ok(second !== null);
    assert.equal((await resolve(at, session, number(9))).outcome.kind, "invalidOutcome");
    await resolve(at, session, number(1));
    const recording = await assertReplaysShown(at, session, kept.events.length);
    assert.equal(recording.anchor?.save, kept.save);
    assert.deepEqual(
      recording.invocations.map(({ kind, call }) => [kind, call]),
      [
        ["resumeRandomDraw", 1],
        ["resumeRandomDraw", 1],
        ["run", 2],
      ],
    );
  }));

test("an answer's media store is recorded as given: absent, present and never asked, or present with the engine's questions", () =>
  withHost(
    host(lines("let image = takePhoto()", 'say "camera settled", instant', "exit")),
    async (at) => {
      const session = await start(at);
      const actionId = latest(at, session).state.foregroundAction!.actionId;
      const capture = (given: PlayerCaptureAnswer, held: HeldMedia | null) =>
        at.bridge.request(session, "answerCapture", { actionId, answer: given, held });
      const photo: PlayerCaptureAnswer = { kind: "captured", reference: "photo-1" };
      const answers: readonly (readonly [PlayerCaptureAnswer, HeldMedia | null, string])[] = [
        [photo, null, "invalidPayload"],
        [{ kind: "captured", reference: "" }, [], "invalidPayload"],
        [photo, [], "invalidPayload"],
        [photo, [{ reference: "photo-1", kind: "image" }], "completed"],
      ];
      for (const [given, held, outcome] of answers)
        assert.equal((await capture(given, held)).kind, outcome);
      const recording = await assertReplaysShown(at, session);
      assert.deepEqual(
        recording.invocations.flatMap(({ kind, admission }) =>
          kind === "completeAction" ? [admission] : [],
        ),
        [
          { kind: "absent" },
          { kind: "present", queries: [] },
          { kind: "present", queries: [{ reference: "photo-1", kind: "image", result: false }] },
          { kind: "present", queries: [{ reference: "photo-1", kind: "image", result: true }] },
        ],
      );
    },
  ));

test("a call that throws freezes the recording at it, and its end is the state that call started from", () =>
  withHost(
    host(
      lines(
        "timer async 1 s {",
        '  say "before", instant',
        "  if true {",
        '    say "deep", instant',
        "  }",
        "}",
        'let pick = askChoice ["Again"]',
        "exit",
      ),
      // The build's code throws in the timer block's middle (`player-bridge-session.test.ts`'s planted throw).
      (module) => {
        const planted = module.replace('return "deep";', 'throw new RangeError("deep");');
        assert.notEqual(planted, module, "the block's say is in the module");
        return planted;
      },
    ),
    async (at) => {
      const session = await start(at);
      // The state the throwing run starts from, on the build without the planted throw: Start, then the observation.
      const sound = at.sound!.fresh(OPTIONS);
      sound.run();
      sound.observeTime(1_000, []);
      const before = sound.exportSave();
      const error = await observe(at, session, 1_000).then(
        () => null,
        (failure: unknown) => failure,
      );
      assert.ok(error instanceof BridgeRequestError && error.kind === "engine" && error.ended);
      const recording = await recordingOf(at);
      assert.deepEqual(kinds(recording), ["run", "observeTime", "run"]);
      assert.deepEqual(
        [recording.endsBy, recording.complete, recording.invocations.at(-1)!.result],
        ["thrown", true, { kind: "thrown", name: "RangeError", status: "waiting" }],
      );
      assert.equal(
        recording.end,
        before,
        "the rebuilt end is the state the run that threw started from",
      );
      const verdict = replayGeneratedRecording(at.builds, recording);
      assert.ok(verdict.kind === "reproduced", JSON.stringify(verdict));
      assert.equal(verdict.end, before);
    },
  ));
