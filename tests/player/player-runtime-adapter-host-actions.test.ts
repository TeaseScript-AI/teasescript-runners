// The runtime adapter's host actions (split from `player-runtime-adapter.test.ts`): media reports, the camera and image
// requests.
import assert from "node:assert/strict";
import baseTest from "node:test";
import {
  answerPlayerRuntimeCapture,
  answerPlayerRuntimeImage,
  createPlayerRuntimeRestorePoint,
  observePlayerRuntimeTime,
  reportPlayerRuntimeMediaLoad,
  skipPlayerRuntimeImage,
  submitPlayerRuntimeComposer,
  type PlayerRuntimeSession,
} from "../../player/runtime/runtime-adapter.js";
import {
  activePlayerRuntimeCapture,
  playerRuntimeForeground,
  playerRuntimeMedia,
} from "../../player/runtime/runtime-view.js";
import { generatedStart, restoredFrom } from "../helpers/player/generated-builds.js";
import { skipping } from "../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

test("runtime adapter forwards media reports, projects a live seek, and restores pending samples", async () => {
  const start = await generatedStart(
    [
      'showImage "images/room.jpg"',
      'let music = playAudio async "music.mp3" {',
      "  at 1 s {",
      "    music.position = 3 s",
      "  }",
      "}",
      "wait 10 s",
      'say "done ${music.position} ${music.elapsed}", instant',
      "exit",
    ].join("\n"),
  );
  let session = start.session;
  assert.deepEqual(playerRuntimeMedia(session.state).stage, {
    image: "images/room.jpg",
    videoMediaId: null,
  });
  assert.equal(playerRuntimeMedia(session.state).media[0]?.loaded, false);
  const loaded = reportPlayerRuntimeMediaLoad(session, 1, { kind: "loaded", durationMs: 10_000 });
  assert.equal(loaded.outcome.kind, "accepted");
  session = observePlayerRuntimeTime(loaded.session, 1_500, [
    { mediaId: 1, segment: 1, progressMs: 1_500 },
  ]).session;
  // The cue at 1 s seeked to 3 s: a new segment starts there.
  let [media] = playerRuntimeMedia(session.state).media;
  assert.deepEqual(
    { segment: media?.segment, playheadMs: media?.playheadMs, reported: media?.reportedProgressMs },
    { segment: 2, playheadMs: 3_000, reported: 0 },
  );
  session = observePlayerRuntimeTime(session, 2_000, [
    { mediaId: 1, segment: 2, progressMs: 500 },
  ]).session;
  const restored = restoredFrom(start.held, createPlayerRuntimeRestorePoint(session));
  assert.deepEqual(playerRuntimeMedia(restored.state), playerRuntimeMedia(session.state));
  [media] = playerRuntimeMedia(restored.state).media;
  assert.deepEqual(
    { playheadMs: media?.playheadMs, reported: media?.reportedProgressMs },
    { playheadMs: 3_500, reported: 500 },
  );
  const finished = observePlayerRuntimeTime(restored, 10_000, [
    { mediaId: 1, segment: 2, progressMs: 8_500 },
  ]).session;
  assert.equal(finished.state.status, "halted");
  const last = finished.transcriptEntries.at(-1);
  assert.equal(last?.kind === "message" ? last.text : undefined, "done 10 seconds 8 seconds");
});

test("the Playroom answers takePhoto() with a vouched reference or an unavailable camera", async () => {
  const { session } = await generatedStart(
    "let photo = takePhoto()\nshowImage photo\nlet second = takePhoto()\nexit",
  );
  const pending = activePlayerRuntimeCapture(session.state);
  assert.ok(pending !== null);
  const reference = "captured-media:session:1";
  const unvouched = answerPlayerRuntimeCapture(session, pending.actionId, {
    kind: "captured",
    reference,
  });
  assert.equal(unvouched.outcome.kind, "invalidPayload");
  const answered = answerPlayerRuntimeCapture(
    session,
    pending.actionId,
    { kind: "captured", reference },
    { holds: (candidate, kind) => candidate === reference && kind === "image" },
  );
  assert.equal(answered.outcome.kind, "completed");
  // The session continued to the next capture and shows the photo.
  assert.equal(playerRuntimeMedia(answered.session.state).stage.image, reference);
  const next = activePlayerRuntimeCapture(answered.session.state);
  assert.ok(next !== null && next.actionId !== pending.actionId);
  const unavailable = answerPlayerRuntimeCapture(answered.session, next.actionId, {
    kind: "unavailable",
    reason: "denied",
  });
  assert.equal(unavailable.outcome.kind, "completed");
  assert.equal(unavailable.session.state.status, "halted");
  assert.ok(
    unavailable.session.events.some(
      (event) => event.kind === "developerWarning" && event.code === "TSW015",
    ),
  );
});

test("an image request is presented, survives a restore while it waits, and shows the chosen image", async () => {
  const { held, session } = await generatedStart(
    'let pick = askImage(message: "Show me.", hint: "Add an image", types: [".png"])\nshowImage pick\nexit',
  );
  const presented = playerRuntimeForeground(session);
  assert.deepEqual(presented, {
    kind: "ask-image",
    accessibleName: "Answer",
    hint: "Add an image",
    allowFile: true,
    allowCamera: true,
    skip: null,
    types: [".png"],
    mime: null,
  });
  // Typed text does not answer an image request, and without `allowSkip: true` there is no skip.
  assert.equal(submitPlayerRuntimeComposer(session, "me.png"), null);
  assert.equal(submitPlayerRuntimeComposer(session, "Skip"), null);
  assert.equal(skipPlayerRuntimeImage(session), null);
  const restored = restoredFrom(held, createPlayerRuntimeRestorePoint(session));
  assert.deepEqual(playerRuntimeForeground(restored), presented);
  assert.deepEqual(restored.transcriptEntries, session.transcriptEntries);
  const reference = "captured-media:session:1";
  const store = {
    holds: (candidate: string, kind: "image") => candidate === reference && kind === "image",
  };
  assert.equal(
    answerPlayerRuntimeImage(restored, "images/coast.svg", store)?.outcome.kind,
    "invalidPayload",
  );
  const answered = answerPlayerRuntimeImage(restored, reference, store);
  assert.equal(answered?.outcome.kind, "completed");
  assert.equal(answered.session.state.status, "halted");
  assert.equal(playerRuntimeMedia(answered.session.state).stage.image, reference);
  assert.deepEqual(
    answered.session.transcriptEntries.map((entry) => entry.text),
    ["Show me.", "Image"],
  );
  const prompt = answered.session.transcriptEntries[0];
  assert.ok(prompt?.kind === "message");
  const speaker = answered.session.speakers[prompt.speakerId];
  assert.deepEqual([speaker?.name, speaker?.avatar], ["Narrator", "N"]);
  // Without a pending image request there is nothing to answer.
  assert.equal(answerPlayerRuntimeImage(answered.session, reference, store), null);
});

test("a skippable image request offers Skip, also after a restore, and a skip answers null", async () => {
  const { held, session } = await generatedStart(
    'let pick = askImage("Show me.", allowSkip: true)\nif pick == null {\n  say "No photo, then.", instant\n}\nexit',
  );
  const presented = playerRuntimeForeground(session);
  assert.ok(presented?.kind === "ask-image");
  assert.equal(presented.skip, "Skip");
  const point = createPlayerRuntimeRestorePoint(session);
  // The skip control's exact text skips, as its button does; other text is not an answer.
  for (const skip of [
    skipPlayerRuntimeImage,
    (restored: PlayerRuntimeSession) => submitPlayerRuntimeComposer(restored, "Skip"),
  ]) {
    const restored = restoredFrom(held, point);
    assert.deepEqual(playerRuntimeForeground(restored), presented);
    assert.equal(submitPlayerRuntimeComposer(restored, "skip"), null);
    const skipped = skip(restored);
    assert.equal(skipped?.outcome.kind, "completed");
    assert.equal(skipped.session.state.status, "halted");
    assert.deepEqual(
      skipped.session.transcriptEntries.map((entry) => entry.text),
      ["Show me.", "Skip", "No photo, then."],
    );
  }
});

test("an image request without a hint shows the default hint, and an explicitly empty one stays empty", async () => {
  const hintOf = async (source: string) => {
    const presented = playerRuntimeForeground((await generatedStart(source)).session);
    return presented?.kind === "ask-image" ? presented.hint : null;
  };
  assert.equal(await hintOf('let pick = askImage("Show me.")\nexit'), "Add an image…");
  assert.equal(await hintOf('let pick = askImage("Show me.", hint: "")\nexit'), "");
});
