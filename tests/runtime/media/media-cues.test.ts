import assert from "node:assert/strict";
import baseTest from "node:test";

import { lines } from "../../compiler-javascript/waiting/stated-plays.js";
import { hostPlay, Session } from "./media-session.js";
import { skipping } from "../../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

// A media play's cue and finish blocks on generated code, each session read back from its save after every step
// (`Session`) and continued from it: their order, controls, resumes and settled records. The values are the
// interpreter's for the same sources, from its media tests that these replace; arrivals and projections at exact
// positions are `media-cue-arrivals.test.ts`'s.

/** A session of `source` that continues from its save after every step. */
const restoring = (source: string) => Session.of(source, { restoring: true });

/** Each media setting's settlement in `session`, `"<mediaId> <kind>"`, and each media wait's `"wait <mediaId> <outcome>"`. */
function mediaSettlements(session: Session): string[] {
  return session.events.flatMap((event) =>
    event.kind === "actionCompleted" && event.settlement.actionKind === "media"
      ? [`${event.settlement.mediaId} ${event.settlement.settlementKind}`]
      : event.kind === "actionCompleted" && event.settlement.actionKind === "mediaPlayback"
        ? [`wait ${event.settlement.mediaId} ${event.settlement.outcome}`]
        : [],
  );
}

test("stop() never runs finish; stopping again is silent and other controls warn", async () => {
  const session = (
    await restoring(
      lines(
        'let music = playAudio async "music.mp3" {',
        "  at 1 s {",
        '    say "cue"',
        "  }",
        "  finish {",
        '    say "never"',
        "  }",
        "}",
        "wait 5 s",
        "music.stop()",
        "music.stop()",
        "music.pause()",
        'say "${music.state}"',
        "exit",
      ),
    )
  )
    .load(1, 10_000)
    .at(5_000, [1, 5_000]);
  assert.deepEqual(session.said(), ["cue", "stopped"]);
  assert.deepEqual(
    session.warnings().map((warning) => warning.slice(0, 6)),
    ["TSW010"],
  );
});

test("one late observation and many small ones give the same result under linear playback", async () => {
  const source = lines(
    'let music = playAudio async repeat "loop.mp3" {',
    "  at 3 s {",
    '    say "cue ${music.position}"',
    "  }",
    "}",
    "timer async 5 s {",
    "  music.stop()",
    '  say "timer ${music.elapsed}"',
    "}",
    "wait 12 s",
    'say "done ${music.state} ${music.elapsed}"',
    "exit",
  );
  const late = (await restoring(source)).load(1, 4_000).at(0, [1, 0]).at(12_000, [1, 12_000]);
  const small = (await restoring(source)).load(1, 4_000).at(0, [1, 0]);
  for (const seconds of [3, 4, 5, 12]) small.at(seconds * 1_000, [1, seconds * 1_000]);
  assert.deepEqual(late.said(), ["cue 3 seconds", "timer 5 seconds", "done stopped 5 seconds"]);
  assert.deepEqual(small.said(), late.said());
});

test("a stall reported by equal progress delays cues; elapsed excludes stalls and pauses", async () => {
  const session = (
    await restoring(
      lines(
        'let music = playAudio async "music.mp3" {',
        "  at 2 s {",
        '    say "cue ${music.elapsed}"',
        "  }",
        "}",
        "timer async 3 s {",
        '  say "timer ${music.elapsed}"',
        "  music.pause()",
        "}",
        "wait 10 s",
        'say "done ${music.elapsed} ${music.state}"',
        "exit",
      ),
    )
  )
    // Plays 1 s, stalls for 3 s, then plays again.
    .load(1, 60_000)
    .at(0, [1, 0])
    .at(1_000, [1, 1_000])
    .at(4_000, [1, 1_000])
    .at(6_000, [1, 3_000])
    .at(10_000, [1, 3_000]);
  assert.deepEqual(session.said(), ["timer 1 second", "done 1 second paused"]);
});

test("seeks clamp, skip jumped cues, fire a landing cue once playback proceeds, and end a pass at once", async () => {
  const session = (
    await restoring(
      lines(
        'let m = playAudio async repeat "loop.mp3" {',
        "  at 1 s {",
        '    say "one"',
        "  }",
        "  at 2 s {",
        '    say "two"',
        "  }",
        "  beforeEnd 0 s {",
        '    say "end"',
        "  }",
        "}",
        "m.position = 2 s",
        'say "seek ${m.position}", instant',
        "wait 1 s",
        "m.remaining = 0 s",
        'say "after end ${m.position} ${m.elapsed}"',
        "m.position = -5 s",
        'say "clamped ${m.position}"',
        "m.stop()",
        "exit",
      ),
    )
  )
    .load(1, 3_000)
    .at(0, [1, 0])
    .at(500, [1, 500])
    .at(1_000, [1, 1_000]);
  // The wait ends as the pass ends naturally; the seek then completes the next pass at once.
  assert.deepEqual(session.said(), [
    "seek 2 seconds",
    "two",
    "end",
    "end",
    "after end 0 seconds 1 second",
    "clamped 0 seconds",
  ]);
});

test("pausing keeps the position and cues pending; resume continues; no-op calls stay silent", async () => {
  const session = (
    await restoring(
      lines(
        'let m = playAudio async "music.mp3" {',
        "  at 0 s {",
        '    say "start"',
        "  }",
        "}",
        "m.pause()",
        "m.pause()",
        'say "paused ${m.position}"',
        "wait 2 s",
        "m.resume()",
        "m.resume()",
        "wait 5 s",
        'say "at ${m.position}"',
        "exit",
      ),
    )
  )
    .load(1, 60_000)
    .at(2_000);
  assert.deepEqual(session.said(), ["paused 0 seconds"]);
  session.at(3_000, [1, 1_000]).at(7_000, [1, 5_000]);
  assert.deepEqual(session.said(), ["paused 0 seconds", "start", "at 5 seconds"]);
  assert.deepEqual(session.warnings(), []);
});

test("a duration repeat can end mid-pass and finishes after the reached cues", async () => {
  const session = (
    await restoring(
      lines(
        'playAudio(file: "loop.mp3", repeat: 2500 ms) {',
        "  at 500 ms {",
        '    say "half"',
        "  }",
        "  finish {",
        '    say "finish"',
        "  }",
        "}",
        'say "done"',
        "exit",
      ),
    )
  )
    .load(1, 1_000)
    .at(0, [1, 0])
    .at(3_000, [1, 3_000]);
  assert.deepEqual(session.said(), ["half", "half", "half", "finish", "done"]);
  // Playback started at scene time 0, so it settles at its 2.5 s budget.
  assert.deepEqual(
    [session.mediaSettlement(1)?.settlementKind, session.mediaSettlement(1)?.completedAtMs],
    ["finished", 2_500],
  );
});

/**
 * Each source and its says when played by `hostPlay`, as the interpreter said them under the same host, and the length
 * its media load with if not the host's default.
 */
const RESUMED: Readonly<
  Record<string, readonly [source: string, says: readonly string[], durationMs?: number]>
> = {
  "a repeating play's start and end cues across a seek": [
    'let music = playAudio async repeat "loop.mp3" {\n  at 0 s {\n    say "start ${music.position}"\n  }\n  beforeEnd 0 s {\n    say "end"\n  }\n}\nwait 2 s\nmusic.position = 500 ms\nwait 1 s\nmusic.stop()\nexit',
    ["start 0 seconds", "end", "start 0 seconds", "end", "end", "start 0 seconds"],
  ],
  "a cue that pauses and resumes its own play in a function": [
    'function scene {\n  let m = playAudio(file: "a.mp3", async: true, repeat: 2 times) {\n    at 250 ms {\n      m.pause()\n      say "paused"\n      m.resume()\n    }\n    finish {\n      say "finished"\n    }\n  }\n  wait 3 s\n}\nscene()\nexit',
    ["paused", "paused", "finished"],
  ],
  "a blocking video replaced by its own cue's Stage image, after an async video it replaced": [
    'let v = playVideo async "a.mp4"\nplayVideo "b.mp4" {\n  at 250 ms {\n    showImage "x.jpg"\n  }\n}\nsay "${v.state}"\nexit',
    ["stopped"],
  ],
  // Both ranges end at the measured 100.1 ms. After each resume, `f` stands still until the next observation reports
  // it, at 50, 49.8 and 99.6 ms, which read whole; its seven passes play 700.7 ms.
  "fractional ranges, a cue that pauses and resumes, and a blocking repeat duration": [
    'let f = playAudio(file: "f.mp3", async: true, repeat: 7 times) {\n  at 50 ms {\n    f.pause()\n    f.resume()\n  }\n  finish {\n    say "f ${f.elapsed}"\n  }\n}\nplayAudio(file: "b.mp3", repeat: 777 ms) {\n  beforeEnd 10 ms {\n    say "b ${f.position}"\n  }\n}\nsay "after"\nexit',
    [
      "b 50 milliseconds",
      "b 50 milliseconds",
      "b 50 milliseconds",
      "b 50 milliseconds",
      "b 50 milliseconds",
      "b 100 milliseconds",
      "b 100 milliseconds",
      "f 701 milliseconds",
      "after",
    ],
    100.1,
  ],
  "stopAudio in a timer block and at the end, beside a paused sound and a video": [
    'let a = playAudio async repeat "a.mp3" {\n  at 250 ms {\n    say "a ${a.position}"\n  }\n}\nlet b = playAudio async "b.mp3"\nb.pause()\nlet v = playVideo async repeat "v.mp4"\ntimer async 1500 ms {\n  stopAudio\n  say "${a.state} ${b.state} ${v.state}"\n}\nplayAudio(file: "c.mp3", repeat: 3 times)\nsay "after ${v.state}"\nstopAudio\nexit',
    ["a 250 milliseconds", "a 250 milliseconds", "stopped stopped running", "after running"],
  ],
};

/**
 * `source`'s host play, which restored, forked, or both, after every operation gives the plain play's operations, their
 * whole results, and the save after each.
 */
async function resumed(source: string, label: string, durationMs?: number) {
  const plain = await hostPlay(source, "plain", durationMs);
  for (const way of ["restored", "forked", "restored and forked"] as const) {
    const play = await hostPlay(source, way, durationMs);
    assert.deepEqual(play.operations, plain.operations, `${label}, ${way}`);
    assert.deepEqual(play.saves, plain.saves, `${label}, ${way}`);
  }
  return plain;
}

test("media blocks resume equivalently restored and forked after every operation", async () => {
  for (const [label, [source, says, durationMs]] of Object.entries(RESUMED)) {
    const play = await resumed(source, label, durationMs);
    assert.deepEqual([play.said, play.status], [says, "halted"], label);
  }
});

test("controlling other media inside a cue block keeps the catch-up order of work due at the same time", async () => {
  const source = (timerBody: string) =>
    lines(
      "function holdB { b.pause() }",
      "function stopB { b.stop() }",
      'let a = playAudio async "a.mp3" {',
      "  at 500 ms {",
      '    say "a"',
      "    holdB()",
      "  }",
      "}",
      "timer async 500 ms {",
      `  ${timerBody}`,
      "}",
      'let b = playAudio async "b.mp3" {',
      "  at 500 ms {",
      '    say "b"',
      "  }",
      "}",
      "wait 10 s",
      'say "${b.state} ${b.position}"',
      "b.resume()",
      "wait 10 s",
      "exit",
    );
  const paused = (await restoring(source('say "timer"')))
    .load(1, 1_000)
    .load(2, 1_000)
    .at(1_000, [1, 1_000], [2, 1_000]);
  // The cue of b at 500 ms follows the timer; b was paused exactly there, so it fires once b plays on.
  assert.deepEqual(paused.said(), ["a", "timer"]);
  paused.at(10_000).at(10_500, [2, 500]);
  assert.deepEqual(paused.said(), ["a", "timer", "paused 500 milliseconds", "b"]);

  const stopped = (await restoring(source('say "timer"\n  stopB()')))
    .load(1, 1_000)
    .load(2, 1_000)
    .at(1_000, [1, 1_000], [2, 1_000]);
  assert.deepEqual(stopped.said(), ["a", "timer"]);
});

test("a terminal blocking play still runs finish after an earlier cue in one late observation", async () => {
  const session = (
    await restoring(
      'playAudio "a.mp3" {\n  at 500 ms {\n    say "cue"\n  }\n  finish {\n    say "finish"\n  }\n}\nexit',
    )
  )
    .load(1, 1_000)
    .at(1_000, [1, 1_000]);
  assert.deepEqual([session.said(), session.state().status], [["cue", "finish"], "halted"]);
});

test("pausing media exactly where its repeat duration runs out still finishes it", async () => {
  const session = (
    await restoring(
      lines(
        "function holdB { b.pause() }",
        'playAudio async "a.mp3" {',
        "  at 500 ms {",
        "    holdB()",
        "  }",
        "}",
        'let b = playAudio(file: "b.mp3", async: true, repeat: 500 ms) {',
        "  finish {",
        '    say "b finished ${b.elapsed}"',
        "  }",
        "}",
        "wait 10 s",
        "exit",
      ),
    )
  )
    .load(1, 1_000)
    .load(2, 1_000)
    .at(1_000, [1, 1_000], [2, 1_000]);
  assert.deepEqual(
    [session.media(2)?.state, session.said()],
    ["finished", ["b finished 500 milliseconds"]],
  );
});

test("a seek to a fractional cue where the repeat duration runs out still runs it, running or paused", async (context) => {
  for (const paused of [false, true]) {
    await context.test(paused ? "paused" : "running", async () => {
      // The cue and the seek lie 250 ms before the measured end of 1000.3 ms.
      const session = (
        await restoring(
          lines(
            "function seek {",
            ...(paused ? ["  b.pause()"] : []),
            "  b.remaining = 250 ms",
            '  say "during ${b.state}", instant',
            "}",
            "timer async 500 ms { seek() }",
            'let b = playAudio(file: "b.mp3", async: true, repeat: 500 ms) {',
            '  beforeEnd 250 ms { say "landing cue", instant }',
            '  finish { say "finish", instant }',
            "}",
            "wait 2 s",
            "exit",
          ),
        )
      )
        .load(1, 1000.3)
        .at(1_000, [1, 1_000]);
      assert.deepEqual(
        [session.said(), session.media(1)?.positionMs],
        [["during finished", "landing cue", "finish"], 750.3],
      );
    });
  }
});

test("cues at one point run in source order, also when written differently, before finish", async () => {
  const session = (
    await restoring(
      lines(
        'playAudio "a.mp3" {',
        "  beforeEnd 1500 ms {",
        '    say "first"',
        "  }",
        "  at 500 ms {",
        '    say "second"',
        "  }",
        "  finish {",
        '    say "finish"',
        "  }",
        "}",
        "exit",
      ),
    )
  )
    .load(1, 2_000)
    .at(2_000, [1, 2_000]);
  assert.deepEqual(session.said(), ["first", "second", "finish"]);
});

test("the session end keeps the exit statement's span however late the media is observed", async () => {
  const source =
    'let m = playAudio async "m.mp3" {\n  at 100 ms {\n    say "cue"\n  }\n}\nwait 1 s\nexit';
  const ending = (session: Session) => {
    const event = session.events.find((candidate) => candidate.kind === "exit");
    assert.ok(event !== undefined);
    return event.span;
  };
  const fine = (await restoring(source)).load(1, 1_000).at(100, [1, 100]).at(1_000, [1, 1_000]);
  const late = (await restoring(source)).load(1, 1_000).at(1_000, [1, 1_000]);
  // The end is attributed to the authored exit statement.
  const exit = source.lastIndexOf("exit");
  assert.deepEqual(
    [ending(fine).start.offset, ending(fine).end.offset],
    [exit, exit + "exit".length],
  );
  assert.deepEqual(ending(late), ending(fine));
});

test("stop() cancels a cue block that is queued and not yet started", async () => {
  const session = (
    await restoring(
      lines(
        'let m = playAudio async "m.mp3" {',
        "  at 500 ms {",
        '    say "never"',
        "  }",
        "}",
        "timer async 400 ms {",
        "  wait 200 ms",
        "  m.stop()",
        '  say "stopped"',
        "}",
        "wait 2 s",
        "exit",
      ),
    )
  )
    // The timer block waits from 400 ms to 600 ms; the cue at 500 ms queues behind it and is dropped by stop().
    .load(1, 1_000)
    .at(1_000, [1, 1_000]);
  assert.deepEqual([session.said(), session.state().pendingTimerHandlers], [["stopped"], []]);
});

test("stopAudio and Stage replacement leave the queued blocks of media that already finished", async () => {
  for (const [play, file, control] of [
    ["playAudio", "m.mp3", "stopAudio"],
    ["playVideo", "m.mp4", 'showImage "room.jpg"'],
    ["playVideo", "m.mp4", "hideImage"],
    ["playVideo", "m.mp4", 'playVideo async "other.mp4"'],
  ] as const) {
    const session = (
      await restoring(
        lines(
          `let m = ${play} async "${file}" {`,
          "  at 500 ms {",
          '    say "cue"',
          "  }",
          "  finish {",
          '    say "finish"',
          "  }",
          "}",
          "timer async 400 ms {",
          "  wait 800 ms",
          `  ${control}`,
          '  say "${m.state}"',
          "}",
          "wait 2 s",
          "exit",
        ),
      )
    )
      // As in the stop() case, the cue and finish queue behind the timer block, which only stop() would cancel.
      .load(1, 1_000)
      .at(1_000, [1, 1_000])
      .at(1_200);
    if (control.startsWith("playVideo")) session.load(2, 10_000);
    session.at(2_800);
    assert.deepEqual(
      [session.said(), session.state().status],
      [["finished", "cue", "finish"], "halted"],
      control,
    );
  }
});

test("stopAudio stops running and paused audio in start order and leaves finished audio and video", async () => {
  const session = (
    await restoring(
      lines(
        'let a = playAudio async repeat "a.mp3"',
        'let b = playAudio async "b.mp3"',
        'let c = playAudio async "c.mp3" {',
        "  finish {",
        '    say "c finished"',
        "  }",
        "}",
        'let v = playVideo async repeat "v.mp4"',
        "b.pause()",
        "wait 2 s",
        "stopAudio",
        'say "${a.state} ${a.position} ${b.state} ${b.position} ${c.state} ${v.state}"',
        "stopAudio",
        'say "${v.state}"',
        "exit",
      ),
    )
  )
    .load(1, 10_000)
    .load(2, 10_000)
    .load(3, 1_000)
    .load(4, 10_000)
    .at(2_000, [1, 2_000], [3, 1_000], [4, 2_000]);
  assert.deepEqual(session.said(), [
    "c finished",
    "stopped 2 seconds stopped 0 seconds finished running",
    "running",
  ]);
  // Each sound settles like stop() on its handle, in the order the sounds started; a second stopAudio finds none.
  assert.deepEqual(
    mediaSettlements(session).filter((settlement) => !settlement.startsWith("wait")),
    ["3 finished", "1 stopped", "2 stopped"],
  );
  assert.deepEqual([session.warnings(), session.state().status], [[], "halted"]);
});

test("stopAudio in a timer block ends a blocking play, which continues when the block returns", async () => {
  // Like a failed load, or a blocking video that a block replaces, the stopped sound releases the script's wait.
  const session = (
    await restoring(
      lines(
        "timer async 1 s {",
        "  stopAudio",
        '  say "stopped"',
        "}",
        'playAudio "long.mp3" {',
        "  finish {",
        '    say "never"',
        "  }",
        "}",
        'say "after"',
        "exit",
      ),
    )
  )
    .load(1, 60_000)
    .at(1_000, [1, 1_000]);
  assert.deepEqual(
    [session.said(), mediaSettlements(session), session.state().status],
    [["stopped", "after"], ["1 stopped", "wait 1 stopped"], "halted"],
  );
});

/** The settled records of a save's state. */
function settledOf(save: string): Record<string, unknown>[] {
  // EVIDENCE: fixture: a generated save is plain JSON data, its settled media plain records.
  return (JSON.parse(save) as { state: { settledMedia: Record<string, unknown>[] } }).state
    .settledMedia;
}

test("settled media stay readable through every handle and cue block that still reaches them", async () => {
  const play = await resumed(
    lines(
      "let kept = []",
      "let table = dict{}",
      "function scene {",
      '  let local = playAudio async "local.mp3"',
      "  timer async 3 s {",
      '    say "timer ${local.state}"',
      "  }",
      "  local.stop()",
      "}",
      "function short {",
      '  let tune = playAudio async "tune.mp3" {',
      "    finish {",
      '      say "own ${tune.state}"',
      "    }",
      "  }",
      "}",
      "scene()",
      "short()",
      'kept.add(playAudio async "listed.mp3")',
      "kept[0].stop()",
      'table["keyed"] = playAudio async "keyed.mp3"',
      'table["keyed"].stop()',
      'playAudio async "unnamed.mp3" {',
      "  finish {",
      "    wait 1 s",
      '    say "late finish"',
      "  }",
      "}",
      "wait 4 s",
      'say "${kept[0].state} ${table["keyed"].duration} ${kept[0].remaining}"',
      "exit",
    ),
    "settled media readable",
  );
  assert.deepEqual(play.said, [
    "own finished",
    "late finish",
    "timer stopped",
    "stopped 1 second 0 seconds",
  ]);
  // The list and the dict keep theirs; the rest went once their timer or cue block no longer needed them.
  assert.deepEqual(
    settledOf(play.saves.at(-1)!).map((media) => media.mediaId),
    [3, 4],
  );
});

test("a settled record keeps only what its handle reads, in every save", async () => {
  const play = await resumed(
    lines(
      "function start(n: integer): media {",
      '  let tune = playAudio(file: "done.mp3", async: true, startAt: 200 ms, endAt: 700 ms, repeat: 2 times, volume: 0.5) {',
      '    at 300 ms { say "cue ${n}" }',
      '    finish { say "finish ${n} ${tune.state}" }',
      "  }",
      "  return tune",
      "}",
      "let done = start(1)",
      'let cut = playAudio async "cut.mp3"',
      "wait 250 ms",
      "cut.stop()",
      'let empty = playAudio(file: "empty.mp3", async: true, startAt: 2 s)',
      "wait 2 s",
      "for m in [done, cut, empty] {",
      "  say m",
      '  say "${m.position} ${m.elapsed} ${m.remaining} ${m.duration} ${m.volume}"',
      "  m.pause()",
      "  m.resume()",
      "  m.position = 0 s",
      "  m.remaining = 0 s",
      "  m.volume = 1",
      "  m.stop()",
      '  say "${m.state} ${m.position} ${m.elapsed} ${m.remaining}"',
      "}",
      "exit",
    ),
    "settled records' keys",
  );
  // Two passes of the 500 ms range end at its end; the stopped clip keeps where it stood; the empty range never played.
  assert.deepEqual(play.said, [
    "cue 1",
    "cue 1",
    "finish 1 finished",
    '<media "done.mp3", finished>',
    "700 milliseconds 1 second 0 seconds 1 second 0.5",
    "finished 700 milliseconds 1 second 0 seconds",
    '<media "cut.mp3", stopped>',
    "250 milliseconds 250 milliseconds 0 seconds 1 second 1",
    "stopped 250 milliseconds 250 milliseconds 0 seconds",
    '<media "empty.mp3", stopped>',
    "2 seconds 0 seconds 0 seconds 1 second 1",
    "stopped 2 seconds 0 seconds 0 seconds",
  ]);
  // Controls of settled media change nothing: each warns except the silent stop.
  const warnings = play.operations.flatMap(({ result: { events } }) =>
    events.filter((event) => event.kind === "developerWarning" && event.code === "TSW010"),
  );
  assert.equal(warnings.length, 15);
  // Its play's instruction, and what its cues owe, only while a block of it is queued or runs (the reader requires it).
  const kept = play.saves.flatMap(settledOf);
  assert.ok(kept.length > 0);
  const read = ["source", "state", "durationMs", "volume", "positionMs", "elapsedMs"];
  for (const media of kept)
    assert.ok(
      [
        ["mediaId", ...read],
        ["mediaId", "owningInstruction", ...read],
        ["mediaId", "owningInstruction", "cuesOwed", ...read],
      ].some((keys) => Object.keys(media).join() === keys.join()),
      Object.keys(media).join(),
    );
});
