import assert from "node:assert/strict";
import baseTest from "node:test";

import {
  type GeneratedEvent,
  type GeneratedRuntimeSession,
  restoreGeneratedSession,
} from "../../../src/runtime/chain/session.js";
import { Session } from "./media-session.js";
import { skipping } from "../../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

// Media on generated code: loads, progress, controls, reading times and the Stage, each session saved and read back
// after every step, the save unchanged.

test("a blocking play holds the script until its load and natural end; an async play goes on once loaded", async () => {
  const blocking = await Session.of('playAudio "bell.mp3"\nsay "after bell"\nexit');
  assert.equal(blocking.state().foregroundAction?.kind, "mediaPlayback");
  blocking.load(1, 2_000).at(1_000, [1, 1_000]);
  assert.deepEqual(blocking.said(), []);
  blocking.at(2_000, [1, 2_000]);
  assert.deepEqual(blocking.said(), ["after bell"]);
  assert.equal(blocking.state().status, "halted");
  assert.equal(blocking.mediaSettlement(1)?.settlementKind, "finished");

  const background = await Session.of(
    'let music = playAudio async "music.mp3"\nsay "started ${music.duration} ${music.state}"\nexit',
    { warnings: ["TSV042", "TSV043"] },
  );
  assert.deepEqual(background.said(), []);
  background.load(1, 90_000);
  assert.deepEqual(background.said(), ["started 1 minute 30 seconds running"]);
});

test("the Stage image persists; a video covers it and stops when replaced", async () => {
  const session = await Session.of(
    [
      'showImage "images/room.jpg"',
      'let fire = playVideo async repeat "videos/fire.mp4"',
      'playVideo async "videos/other.mp4"',
      'say "${fire.state}"',
      "hideImage",
      "showImage null",
      'showImage "images/bed.jpg"',
      "wait 1 s",
      "exit",
    ].join("\n"),
    { warnings: [] },
  );
  assert.deepEqual(session.session.stageProjection(), {
    image: "images/room.jpg",
    videoMediaId: 1,
  });
  session.load(1, 5_000);
  assert.deepEqual(session.session.stageProjection(), {
    image: "images/room.jpg",
    videoMediaId: 2,
  });
  session.load(2, 5_000);
  assert.deepEqual(session.said(), ["stopped"]);
  assert.deepEqual(session.session.stageProjection(), {
    image: "images/bed.jpg",
    videoMediaId: null,
  });
  assert.equal(session.mediaSettlement(2)?.settlementKind, "stopped");
  assert.deepEqual(
    session.warnings().map((warning) => warning.slice(0, 6)),
    ["TSW011"],
  );

  // `showImage` alone stops the shown video too.
  const shown = await Session.of(
    'showImage "images/room.jpg"\nlet v = playVideo async "videos/v.mp4"\nshowImage "images/bed.jpg"\nsay "${v.state}"\nwait 1 s\nexit',
    { warnings: [] },
  );
  assert.deepEqual(shown.session.stageProjection(), { image: "images/room.jpg", videoMediaId: 1 });
  shown.load(1, 5_000);
  assert.deepEqual(shown.said(), ["stopped"]);
  assert.deepEqual(shown.session.stageProjection(), {
    image: "images/bed.jpg",
    videoMediaId: null,
  });
});

test("media waits for the reading time before it, on the story path and inside a block", async () => {
  const session = await Session.of(
    [
      'say "This is my room."',
      'showImage "images/bed.jpg"',
      'say "And this is my bed."',
      "exit",
    ].join("\n"),
    { pacing: true },
  );
  assert.equal(session.state().stageImage, null);
  assert.equal(session.state().foregroundAction?.kind, "chatPacingGate");
  session.skip();
  assert.equal(session.state().stageImage, "images/bed.jpg");
  assert.deepEqual(session.said(), ["This is my room.", "And this is my bed."]);

  const interrupt = await Session.of(
    [
      "timer async 1 s {",
      '  say "Now."',
      '  showImage "images/now.jpg"',
      "}",
      "wait 10 s",
      "exit",
    ].join("\n"),
    { pacing: true },
  );
  interrupt.at(1_000);
  assert.deepEqual(interrupt.said(), ["Now."]);
  assert.equal(interrupt.state().stageImage, null);
  // One word: 1500 + max(1 * 300, 4 * 30) ms after the block started.
  interrupt.at(2_799);
  assert.equal(interrupt.state().stageImage, null);
  interrupt.at(2_800);
  assert.equal(interrupt.state().stageImage, "images/now.jpg");
});

test("the projection reports load state, playhead, and terminal progress of repeated media", async () => {
  const session = await Session.of(
    'let m = playAudio(file: "a.mp3", async: true, repeat: 3 times, startAt: 1 s)\nwait 10 s\nm.position = 2 s\nwait 10 s\nexit',
  );
  let [media] = session.session.mediaPlaybackProjection();
  assert.equal(media?.loaded, false);
  session.load(1, 3_000).at(0, [1, 0]).at(2_500, [1, 2_500]);
  [media] = session.session.mediaPlaybackProjection();
  assert.deepEqual(
    {
      segment: media?.segment,
      playheadMs: media?.playheadMs,
      reported: media?.reportedProgressMs,
      terminal: media?.terminalProgressMs,
      end: media?.endMs,
    },
    { segment: 1, playheadMs: 1_500, reported: 2_500, terminal: 6_000, end: 3_000 },
  );
  session.at(10_000, [1, 10_000]);
  assert.equal(session.media(1)?.state, "finished");
});

test("media controls on any receiver wait for pacing and evaluate the receiver once", async () => {
  const session = await Session.of(
    [
      'let music = playAudio async "music.mp3"',
      "let calls = 0",
      "let box = [music]",
      "function current {",
      "  calls += 1",
      "  return music",
      "}",
      'say "Pause now."',
      "current().pause()",
      'say "Paused ${calls}."',
      "box[0 + 0].resume()",
      'say "${music.state}"',
      "exit",
    ].join("\n"),
    { pacing: true, warnings: [] },
  );
  session.load(1, 60_000);
  assert.equal(session.media(1)?.state, "running", "the pause waits for the message");
  session.skip();
  assert.equal(session.media(1)?.state, "paused");
  session.skip();
  assert.deepEqual(session.said(), ["Pause now.", "Paused 1.", "running"]);
});

test("a timer block due before an async play's assignment runs first, and the assignment then reads running", async () => {
  const plays: GeneratedEvent[][] = [];
  for (const restoring of [false, true]) {
    const session = await Session.of(
      'timer async 0 s {\n  say "timer"\n}\nlet m = playAudio async "a.mp3"\nsay "${m.state}"\nwait 2 s\nexit',
      { restoring, warnings: [] },
    );
    session.load(1, 1_000);
    assert.deepEqual(session.said(), ["timer", "running"]);
    session.at(1_000, [1, 1_000]).at(2_000);
    assert.equal(session.state().status, "halted");
    plays.push(session.events);
  }
  assert.deepEqual(plays[1], plays[0], "the play restored at every step is the plain one");
});

test("a host function cannot hand out the handle of media that is still loading", async () => {
  // The play holds media ID 1 while it waits for the load; only the host could name it before the binding.
  const session = await Session.of(
    'timer async 1 s {\n  host().pause()\n}\nlet m = playAudio async "a.mp3"\nexit',
    { builtins: { host: () => ({ kind: "mediaHandle", mediaId: 1 }) }, warnings: ["TSV043"] },
  );
  assert.equal(session.state().foregroundAction?.kind, "mediaPlayback");
  session.at(1_000);
  assert.equal(session.state().status, "failed");
  assert.equal(session.state().failure?.code, "TSR013");
  const media = session.activeMedia(1);
  assert.deepEqual(
    [media?.state, media?.loaded, media?.segment, media?.points],
    ["running", false, 0, []],
  );
});

test("a block due during a reading time runs before the statement after it, which sees its change", async () => {
  const session = await Session.of(
    [
      'let a = playAudio async "a.mp3"',
      'let b = playAudio async "b.mp3"',
      "let h = a",
      "timer async 1 s {",
      "  h = b",
      "}",
      'say "gate", 2 s',
      "h.pause()",
      "wait 10 s",
      "exit",
    ].join("\n"),
    { pacing: true },
  );
  session.load(1, 60_000).load(2, 60_000).at(2_000);
  assert.equal(session.media(1)?.state, "running");
  assert.equal(session.media(2)?.state, "paused");
});

test("an async play whose loaded source leaves no range continues as a failed load", async () => {
  const session = await Session.of(
    'let m = playAudio(file: "a", async: true, startAt: 2 s)\nsay "${m.state} ${m.duration}"\nexit',
    { warnings: ["TSV042", "TSV043"] },
  );
  session.load(1, 1_000);
  assert.deepEqual(session.said(), ["stopped 1 second"]);
  assert.equal(session.warnings().filter((warning) => warning.startsWith("TSW013")).length, 1);
});

test("stopAudio waits for the reading time before it, on the story path and inside a timer block", async () => {
  const story = await Session.of(
    [
      'let m = playAudio async "m.mp3"',
      'say "Listen."',
      "stopAudio",
      'say "${m.state}"',
      "exit",
    ].join("\n"),
    { pacing: true, warnings: [] },
  );
  story.load(1, 60_000);
  assert.equal(story.state().foregroundAction?.kind, "chatPacingGate");
  assert.equal(story.media(1)?.state, "running");
  story.skip();
  assert.deepEqual(story.said(), ["Listen.", "stopped"]);

  const interrupt = await Session.of(
    [
      'let m = playAudio async "m.mp3"',
      "timer async 1 s {",
      '  say "Now."',
      "  stopAudio",
      "}",
      "wait 10 s",
      "exit",
    ].join("\n"),
    { pacing: true },
  );
  interrupt.load(1, 60_000).at(1_000, [1, 1_000]);
  assert.equal(interrupt.media(1)?.state, "running");
  interrupt.at(2_800, [1, 2_800]);
  assert.equal(interrupt.media(1)?.state, "stopped");
});

test("reporting the projected terminal progress ends fractional ranges, also after a pause or seek", async () => {
  const terminal = (session: Session): number => {
    const [media] = session.session.mediaPlaybackProjection();
    assert.notEqual(media?.terminalProgressMs, null);
    return media!.terminalProgressMs!;
  };
  // Each range ends at the measured length.
  for (const length of [0.1, 10.1, 1000.1]) {
    for (const repeat of ["3 times", "10 times", "100 times", "1000 ms"]) {
      const session = await Session.of(`playAudio(file: "a", repeat: ${repeat})\nsay "done"\nexit`);
      session.load(1, length);
      session.at(1, [1, terminal(session)]);
      assert.deepEqual(session.said(), ["done"], `${length} ${repeat}`);
    }
    const controlled = await Session.of(
      [
        'let m = playAudio(file: "a", async: true, repeat: 7 times)',
        "wait 1 s",
        "m.pause()",
        "m.resume()",
        "m.position = 0 ms",
        "wait 1000000 s",
        "exit",
      ].join("\n"),
    );
    controlled.load(1, length).at(1_000, [1, 0.25]);
    controlled.at(2_000, [1, terminal(controlled)]);
    assert.equal(controlled.media(1)?.state, "finished", String(length));
  }
});

test("the main path reads and stops media at scene time however late playback is observed", async () => {
  const source = [
    'let music = playAudio async "a.mp3"',
    "wait 1 s",
    'say "${music.position}", instant',
    "music.stop()",
    "wait 1 s",
    'say "${music.elapsed}", instant',
    "exit",
  ].join("\n");
  const warnings: string[] = [];
  const fine = (await Session.of(source, { warnings })).load(1, 10_000);
  fine.at(1_000, [1, 1_000]).at(5_000, [1, 5_000]);
  const late = (await Session.of(source, { warnings })).load(1, 10_000);
  late.at(5_000, [1, 5_000]);
  assert.deepEqual(late.said(), ["1 second", "1 second"]);
  assert.deepEqual(late.said(), fine.said());
  assert.deepEqual(late.media(1)?.positionMs, fine.media(1)?.positionMs);
});

test("a time added to a sound's position adds to the position read before a message's reading time", async () => {
  // V30 §5, in a script without a block.
  const source =
    'let music = playAudio async "a.mp3"\nmusic.position += (say "Skip", 20 s).text.length * 1 s\nsay "${music.position}", instant\nexit';
  for (const restoring of [false, true]) {
    const session = (await Session.of(source, { restoring })).load(1, 60_000);
    assert.deepEqual(session.at(20_000, [1, 20_000]).said(), ["Skip", "4 seconds"]);
  }
});

test("reads at a fractional sample are whole milliseconds like interpolated reads", async () => {
  const source = [
    'let m = playAudio async "a"',
    "wait 10 ms",
    'say "${m.position} ${m.elapsed} ${m.remaining}", instant',
    "m.pause()",
    "wait 100 ms",
    "exit",
  ].join("\n");
  const warnings = ["TSV042", "TSV043"];
  const fine = (await Session.of(source, { warnings })).load(1, 1_000).at(10, [1, 10.1]).at(20);
  const late = (await Session.of(source, { warnings })).load(1, 1_000).at(20, [1, 20.2]);
  assert.deepEqual(fine.said(), ["10 milliseconds 10 milliseconds 990 milliseconds"]);
  assert.deepEqual(late.said(), fine.said());
  assert.deepEqual(late.media(1), fine.media(1));
});

test("malformed media reports are refused without changing the session or the caller's input", async () => {
  const { session } = (await Session.of('let m = playAudio async "a.mp3"\nwait 10 s\nexit')).load(
    1,
    5_000,
  );
  const before = session.exportSave();
  const valid = { mediaId: 1, segment: 1, progressMs: 500 };
  for (const reports of [
    [{ mediaId: 1, segment: 1, progressMs: -1 }],
    [{ mediaId: 1, segment: 1 }],
    [valid, { mediaId: 0, segment: 1, progressMs: 500 }],
    [{ mediaId: 1, segment: -1, progressMs: 500 }, valid],
    "not a list",
  ]) {
    const input = structuredClone(reports);
    const result = session.observeTime(1_000, reports);
    assert.equal(result.outcome.kind, "invalidObservation", JSON.stringify(reports));
    assert.deepEqual(result.events, []);
    assert.equal(session.exportSave(), before);
    assert.deepEqual(reports, input, "caller input stays unchanged");
  }
  for (const report of [
    { kind: "loaded", durationMs: -1 },
    { kind: "loaded" },
    { kind: "paused" },
    null,
  ]) {
    const result = session.reportMediaLoad(1, report);
    assert.equal(result.outcome.kind, "invalidReport", JSON.stringify(report));
    assert.deepEqual(result.events, []);
    assert.equal(session.exportSave(), before);
  }
  assert.equal(session.reportMediaLoad(2, { kind: "failed" }).outcome.kind, "unknownMedia");
  assert.equal(
    session.reportMediaLoad(1, { kind: "loaded", durationMs: 1 }).outcome.kind,
    "ignored",
  );
});

test("a session reads media load and progress reports only from their captured plain data", async () => {
  // Like every host request, a report is captured once: an accessor is refused without being called, and a proxy is
  // read through its property descriptors, never through `get`.
  const { session, build } = await Session.of(
    'let music = playAudio async "music.mp3"\nlet voice = playAudio async "voice.mp3"\nwait 10 s\nexit',
  );
  let reads = 0;
  const read = (value: unknown) => {
    reads += 1;
    return value;
  };
  const throwing = () => {
    throw new Error("host trap");
  };
  const music = () => {
    for (const action of session.inspectState().state.backgroundActions)
      if (action.kind === "media" && action.media.mediaId === 1) return action.media;
    assert.fail("music plays");
  };
  // A refusal changes nothing, and the session stays usable with a valid save.
  const refuses = (
    kind: string,
    operate: () => { readonly outcome: { readonly kind: string }; readonly events: unknown },
  ) => {
    const before = session.exportSave();
    const result = operate();
    assert.equal(result.outcome.kind, kind);
    assert.deepEqual(result.events, []);
    assert.equal(session.exportSave(), before);
  };

  for (const report of [
    {
      kind: "loaded",
      get durationMs() {
        return read(reads === 0 ? 1_000 : Number.NaN);
      },
    },
    {
      kind: "failed",
      get message() {
        return read(Symbol("message"));
      },
    },
    {
      kind: "loaded",
      get durationMs() {
        return throwing();
      },
    },
    new Proxy({ kind: "loaded", durationMs: 1_000 }, { ownKeys: throwing }),
  ])
    refuses("invalidReport", () => session.reportMediaLoad(1, report));
  const lying = new Proxy({ kind: "loaded", durationMs: 10_000 }, { get: () => read(Number.NaN) });
  assert.equal(session.reportMediaLoad(1, lying).outcome.kind, "accepted");
  assert.equal(music().durationMs, 10_000);
  session.run();
  const failed = session.reportMediaLoad(2, { kind: "failed", message: "gone" });
  assert.equal(failed.outcome.kind, "accepted");
  assert.deepEqual(
    failed.events.flatMap((event) => (event.kind === "developerWarning" ? [event.message] : [])),
    ['Media "voice.mp3" could not be played: gone.'],
  );
  session.run();

  const { segment } = music();
  for (const reports of [
    [
      {
        mediaId: 1,
        segment,
        get progressMs() {
          return read(1_000);
        },
      },
    ],
    [
      { mediaId: 1, segment, progressMs: 500 },
      {
        mediaId: 1,
        segment,
        get progressMs() {
          return throwing();
        },
      },
    ],
    new Proxy([{ mediaId: 1, segment, progressMs: 1_000 }], { ownKeys: throwing }),
  ])
    refuses("invalidObservation", () => session.observeTime(1_000, reports));
  const observed = session.observeTime(
    1_000,
    new Proxy([{ mediaId: 1, segment, progressMs: 1_000 }], { get: throwing }),
  );
  assert.equal(observed.outcome.kind, "observed");
  assert.deepEqual(music().points.at(-1), { atMs: 1_000, progressMs: 1_000 });
  assert.equal(reads, 0);
  const save = session.exportSave();
  assert.equal(restoreGeneratedSession(build, save).exportSave(), save);
});

test("a load or failure report waits while catch-up or a due block owes a run, then anchors at the observed time", async () => {
  const pending = (session: GeneratedRuntimeSession, report: unknown) => {
    const before = session.exportSave();
    const result = session.reportMediaLoad(1, report);
    assert.deepEqual(result.outcome, { kind: "executionPending", mediaId: 1 });
    assert.deepEqual(result.events, []);
    assert.equal(session.exportSave(), before);
  };
  const accepted = (play: Session, report: unknown) => {
    assert.deepEqual(play.session.reportMediaLoad(1, report).outcome, { kind: "accepted" });
    const save = play.session.exportSave();
    assert.equal(restoreGeneratedSession(play.build, save).exportSave(), save);
  };

  // Catch-up owes a run: a wait ended behind the observed time, and no block is due.
  const behind = (
    await Session.of('let a = playAudio async "a.mp3"\nwait 1 s\nwait 10 s\nexit')
  ).load(1, 60_000);
  behind.session.observeTime(5_000, [{ mediaId: 1, segment: 1, progressMs: 5_000 }]);
  const held = behind.state();
  assert.deepEqual([held.currentSessionTimeMs, held.observedSessionTimeMs], [1_000, 5_000]);
  assert.equal(held.pendingTimerHandlers.length, 0);
  // A playback failure after the load is host input too.
  pending(behind.session, { kind: "failed" });
  behind.session.run();
  accepted(behind, { kind: "failed" });

  // A due block owes a run while scene time is behind; once it ran, the load anchors at the observed time.
  const source =
    'timer async 500 ms {\n  let x = 1\n}\nlet a = playAudio async "a.mp3"\nwait 10 s\nexit';
  const blocked = await Session.of(source);
  blocked.session.observeTime(1_000);
  assert.equal(blocked.state().currentSessionTimeMs, 500);
  pending(blocked.session, { kind: "loaded", durationMs: 2_000 });
  blocked.session.run();
  assert.equal(blocked.state().currentSessionTimeMs, 1_000);
  accepted(blocked, { kind: "loaded", durationMs: 2_000 });
  assert.deepEqual(blocked.activeMedia(1)?.points, [{ atMs: 1_000, progressMs: 0 }]);

  // A due block owes a run though scene time has caught up.
  const due = await Session.of(source);
  due.session.observeTime(500);
  const state = due.state();
  assert.equal(state.currentSessionTimeMs, state.observedSessionTimeMs);
  for (const report of [{ kind: "loaded", durationMs: 2_000 }, { kind: "failed" }])
    pending(due.session, report);
  due.session.run();
  accepted(due, { kind: "loaded", durationMs: 2_000 });
});

test("a long play and settle loop keeps settledMedia and the save bounded", async () => {
  const session = await Session.of(
    [
      "let count = 0",
      "while count < 200 {",
      '  let clip = playAudio async "clip.mp3"',
      "  clip.stop()",
      "  count += 1",
      "}",
      'say "played ${count}"',
      "exit",
    ].join("\n"),
  );
  const sizes: number[] = [];
  for (let mediaId = 1; mediaId <= 200; mediaId += 1) {
    session.load(mediaId, 1_000);
    assert.equal(session.state().settledMedia.length, 0, `after media ${mediaId}`);
    sizes.push(session.session.exportSave().length);
  }
  assert.deepEqual(session.said(), ["played 200"]);
  // A load report for a dropped clip is ignored, as for any settled media, not refused as unknown.
  assert.deepEqual(
    session.session.reportMediaLoad(1, { kind: "loaded", durationMs: 1_000 }).outcome,
    { kind: "ignored" },
  );
  // Without collection each settled clip would add its record; the save grows by less than one record.
  const kept = (
    await Session.of('let clip = playAudio async "clip.mp3"\nclip.stop()\nwait 1 s\nexit')
  ).load(1, 1_000);
  const record = JSON.stringify(kept.state().settledMedia.at(0)).length;
  assert.ok(sizes.at(-2)! - sizes[10]! < record);
});

test("a save holds a record for every media handle, and the next operation drops it after release", async () => {
  const session = (
    await Session.of(
      'let m: media | integer = playAudio async "a.mp3"\nm.stop()\nwait 1 s\nm = 0\nwait 1 s\nexit',
    )
  ).load(1, 1_000);
  // The handle in `m` keeps the stopped media's record.
  assert.equal(session.state().settledMedia.length, 1);
  // Once `m = 0` ran, the operation drops the record.
  session.at(1_000);
  assert.equal(session.state().settledMedia.length, 0);
});
