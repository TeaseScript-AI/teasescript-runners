import assert from "node:assert/strict";
import baseTest from "node:test";

import type { GeneratedEvent } from "../../../src/runtime/chain/session.js";
import { Session } from "./media-session.js";
import { skipping } from "../../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

// A playback failure after load (#2113): the Playroom reports `failed` for media it already reported `loaded`, as when the
// browser's audio output errors. It stops the media as a stop does and releases its wait, so the script goes on.

/** Each media's and media wait's settlement among `events`. */
function settlements(events: readonly GeneratedEvent[]): string[] {
  return events.flatMap((event) =>
    event.kind === "actionCompleted" && event.settlement.actionKind === "media"
      ? [`${event.settlement.mediaId} ${event.settlement.settlementKind}`]
      : event.kind === "actionCompleted" && event.settlement.actionKind === "mediaPlayback"
        ? [`wait ${event.settlement.mediaId} ${event.settlement.outcome}`]
        : [],
  );
}

/** What a report of `mediaId` came to: its outcome's kind. An ignored report has no events. */
function reported(
  session: Session,
  mediaId: number,
  report: Parameters<Session["session"]["reportMediaLoad"]>[1],
) {
  const { outcome, events } = session.session.reportMediaLoad(mediaId, report);
  if (outcome.kind === "ignored") assert.deepEqual(events, []);
  return outcome.kind;
}

test("a blocking play that fails after load warns, stops, and releases its wait without later cues or finish", async () => {
  const session = await Session.of(
    [
      'playAudio "bell.mp3" {',
      "  at 1 s {",
      '    say "played cue"',
      "  }",
      "  at 5 s {",
      '    say "never: later cue"',
      "  }",
      "  finish {",
      '    say "never: finish"',
      "  }",
      "}",
      'say "after"',
      "exit",
    ].join("\n"),
  );
  session.load(1, 10_000).at(2_000, [1, 2_000]);
  assert.deepEqual(session.said(), ["played cue"]);
  session.fail(1);
  assert.deepEqual(session.said(), ["played cue", "after"]);
  assert.deepEqual(session.warnings(), ['TSW013 Media "bell.mp3" could not be played.']);
  assert.deepEqual(settlements(session.events), ["1 stopped", "wait 1 stopped"]);
  assert.equal(session.session.view().status, "halted");
});

test("an async play that fails after load stops, keeps its duration, and leaves the foreground wait alone", async () => {
  const session = await Session.of(
    [
      'let m = playAudio async "music.mp3"',
      "wait 10 s",
      'say "${m.state} ${m.duration} ${m.remaining}"',
      "exit",
    ].join("\n"),
    { warnings: ["TSV042", "TSV043", "TSV042", "TSV043"] },
  );
  session.load(1, 90_000).at(1_000, [1, 1_000]).fail(1);
  assert.equal(session.state().foregroundAction?.kind, "delay");
  assert.deepEqual(session.said(), []);
  session.at(10_000);
  assert.deepEqual(session.said(), ["stopped 1 minute 30 seconds 0 seconds"]);
  assert.deepEqual(settlements(session.events), ["wait 1 loaded", "1 stopped"]);
});

test("a failure while a cue block runs lets that block complete and drops the cues not yet started", async () => {
  const session = await Session.of(
    [
      'playAudio "bell.mp3" {',
      "  at 1 s {",
      '    say "cue starts"',
      "    wait 5 s",
      '    say "cue ends"',
      "  }",
      "  at 3 s {",
      '    say "never: queued cue"',
      "  }",
      "}",
      'say "after"',
      "exit",
    ].join("\n"),
  );
  session.load(1, 10_000).at(1_000, [1, 1_000]);
  assert.deepEqual(session.said(), ["cue starts"]);
  session.fail(1).at(6_000);
  assert.deepEqual(session.said(), ["cue starts", "cue ends", "after"]);
  assert.deepEqual(settlements(session.events), ["1 stopped", "wait 1 stopped"]);
});

test("a failure after load waits for catch-up like host input, unchanged, and is accepted on retry", async () => {
  const session = await Session.of(
    'timer async 500 ms {\n  let x = 1\n}\nlet a = playAudio async "a.mp3"\nwait 10 s\nexit',
  );
  session.load(1, 5_000).observe(1_000);
  assert.equal(session.state().currentSessionTimeMs, 500);
  const before = session.session.inspectState();
  const pending = session.session.reportMediaLoad(1, { kind: "failed" });
  assert.deepEqual(pending.outcome, { kind: "executionPending", mediaId: 1 });
  assert.deepEqual(session.session.inspectState(), before);
  assert.deepEqual(pending.events, []);
  session.session.run();
  assert.equal(reported(session, 1, { kind: "failed" }), "accepted");
  assert.equal(session.restored().exportSave(), session.session.exportSave());
});

test("a second failure, a second load, and a report for media that finished are ignored", async () => {
  const failed = await Session.of('let m = playAudio async "music.mp3"\nwait 10 s\nexit');
  failed.load(1, 5_000);
  assert.equal(reported(failed, 1, { kind: "loaded", durationMs: 5_000 }), "ignored");
  failed.fail(1);
  assert.equal(reported(failed, 1, { kind: "failed" }), "ignored");
  assert.deepEqual(settlements(failed.events), ["wait 1 loaded", "1 stopped"]);

  const finished = await Session.of('playAudio "bell.mp3"\nwait 10 s\nexit');
  finished.load(1, 2_000).at(2_000, [1, 2_000]);
  assert.deepEqual(settlements(finished.events), ["1 finished", "wait 1 finished"]);
  assert.equal(reported(finished, 1, { kind: "failed" }), "ignored");
});

test("the state a playback failure leaves survives a save and goes on as before", async () => {
  const session = await Session.of(
    'let m = playAudio async "music.mp3"\nwait 3 s\nsay "${m.state}"\nexit',
    { warnings: [] },
  );
  session.load(1, 5_000).at(1_000, [1, 1_000]).fail(1);
  const restored = session.restored();
  assert.deepEqual(restored.inspectState(), session.session.inspectState());
  const resumed = [...restored.observeTime(3_000, []).events, ...restored.run().events];
  const tail = session.events.length;
  session.at(3_000);
  assert.deepEqual(restored.inspectState(), session.session.inspectState());
  assert.deepEqual(session.said(), ["stopped"]);
  // The restored run says the same, its content included, as the uninterrupted one after the save.
  const says = (events: readonly GeneratedEvent[]) =>
    events.filter((event) => event.kind === "say");
  assert.deepEqual(says(resumed), says(session.events.slice(tail)));
});
