import assert from "node:assert/strict";
import baseTest from "node:test";

import { lines } from "../../compiler-javascript/waiting/stated-plays.js";
import { Session } from "./media-session.js";
import { skipping } from "../../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

// Where a play with cue and finish blocks stands at exact and extreme positions on generated code: the arrivals its
// timeline commits, reads and projections there, each session read back from its save after every step. A projection
// read at an observation's host stop is read with no run, live and from that stop's save. The values are the
// interpreter's for the same sources, from its media tests that these replace.

/** A session of `source` that continues from its save after every step. */
const restoring = (source: string) => Session.of(source, { restoring: true });

/** Media 1's projection, the same in the session and in the session read back from its save. */
function projected(session: Session) {
  const [media] = session.session.mediaPlaybackProjection();
  assert.deepEqual(session.restored().mediaPlaybackProjection(), [media], "read back");
  assert.ok(media !== undefined);
  return media;
}

test("fractional controls, budget ends, and terminal playheads agree with the arrival they reach", async () => {
  // A pause exactly when a fractional range end, the measured length, is due keeps that arrival, however coarse the
  // samples; the elapsed 10.1 ms reads whole.
  const source = lines(
    "function hold { m.pause() }",
    "timer async 10 ms { hold() }",
    'let m = playAudio(file: "m", async: true) {',
    "  beforeEnd 0 ms {",
    '    say "end"',
    "  }",
    "  finish {",
    '    say "finish ${m.elapsed}"',
    "  }",
    "}",
    "wait 100 ms",
    "exit",
  );
  const fine = (await restoring(source)).load(1, 10.1).at(10, [1, 10.1]).at(20);
  const late = (await restoring(source)).load(1, 10.1).at(20, [1, 20.2]);
  assert.deepEqual(fine.said(), ["end", "finish 10 milliseconds"]);
  assert.deepEqual(late.said(), fine.said());
  // Reported playback at the terminal progress projects the end of the last pass, before the run that observation
  // owes and after the save of that host stop is read back.
  const terminal = (
    await Session.of(
      'playAudio(file: "a", repeat: 7 times) {\n  at 500 ms {\n    wait 1 s\n  }\n}\nexit',
    )
  ).load(1, 1000.1);
  const end = projected(terminal).terminalProgressMs!;
  const held = projected(terminal.observe(20_000, [1, end]));
  assert.deepEqual([held.reportedProgressMs, held.playheadMs], [end, 1000.1]);
});

// Each range is a measured length. The two rows beyond countable passes end at the observation's host stop: a run
// would dispatch the cue at each of up to 2^53 passes.
test("the playhead projection stays finite and in range at pass counts beyond exact integers", async () => {
  for (const [length, repeat] of [
    [0.1, "true"],
    [1.1, "true"],
    [0.1, "9007199254740991 times"],
    [0.0000000000000001, "true"],
  ] as const) {
    const session = (
      await Session.of(
        `let m = playAudio(file: "a", async: true, repeat: ${repeat}) {\n  at 0 ms { }\n}\nwait 10 s\nexit`,
      )
    ).load(1, length);
    const media = projected(session.observe(Number.MAX_SAFE_INTEGER, [1, Number.MAX_SAFE_INTEGER]));
    assert.ok(media.playheadMs >= 0 && media.playheadMs <= media.endMs!, `${length} ${repeat}`);
  }
});

test("crossings never become due before an on-time observation could report them", async () => {
  // A control at 10 ms on the curve progress = time does not reach the end of a 10.1 ms measured range, however late it
  // is observed.
  const control = lines(
    "function hold { m.pause() }",
    "timer async 10 ms { hold() }",
    'let m = playAudio(file: "m", async: true, repeat: 3 times) {',
    "  beforeEnd 0 ms {",
    '    say "end"',
    "  }",
    "}",
    "wait 100 ms",
    "exit",
  );
  const fine = (await restoring(control)).load(1, 10.1).at(10, [1, 10]).at(20);
  const late = (await restoring(control)).load(1, 10.1).at(20, [1, 20]);
  assert.deepEqual(late.said(), fine.said());
  assert.deepEqual(
    [late.activeMedia(1)?.elapsedMs, late.activeMedia(1)?.passesCompleted],
    [fine.activeMedia(1)?.elapsedMs, fine.activeMedia(1)?.passesCompleted],
  );
  // An exact sample at a fractional time and an interpolation of the same curve give the same cue time at the end of a
  // measured range.
  for (const q of [10, 10.1, 10.5, 10.9]) {
    const source = `let clock = timer async 100 ms\nlet m = playAudio(file: "m", async: true, repeat: 3 times) {\n  beforeEnd 0 ms {\n    say "\${clock.elapsed}"\n  }\n}\nwait 100 ms\nexit`;
    const exact = (await restoring(source)).load(1, q).at(q, [1, q]).at(20, [1, 20]);
    const interpolated = (await restoring(source)).load(1, q).at(20, [1, 20]);
    assert.deepEqual(interpolated.said(), exact.said(), String(q));
  }
});

test("crossings and reads use the exact reported values", async () => {
  // The double 1.2 lies below 1.2, so the 1 ms cue is crossed just after 5 ms, which a float quotient rounds to 5.
  const crossing = (
    await restoring(
      'let clock = timer async 100 ms\nlet m = playAudio async "a" {\n  at 1 ms {\n    say "${clock.elapsed}", instant\n  }\n}\nwait 100 ms\nexit',
    )
  )
    .load(1, 100)
    .at(6, [1, 1.2]);
  assert.deepEqual(crossing.said(), ["6 milliseconds"]);
});

test("at the scene time of a cue its block reads and pauses at the cue, wherever the samples around it fall (#5009)", async () => {
  // The samples stand 0.3 ms behind scene time, which puts the crossing just after 1000 ms, due at 1001 ms.
  const cue = (...body: string[]) =>
    lines(
      'let m = playAudio(file: "m", async: true) {',
      "  at 1 s {",
      ...body.map((line) => `    ${line}`),
      "  }",
      "}",
      "wait 10 s",
      "exit",
    );
  const read = cue('say "${m.position} ${m.elapsed}", instant');
  const said = ["1 second 1 second"];
  // The last observation before the event's time falls after the crossing, and the save holds what it kept.
  const close = (await restoring(read)).load(1, 2_000).at(1_000.4, [1, 1_000.1]);
  assert.deepEqual(close.said(), []);
  assert.deepEqual(close.at(1_100, [1, 1_099.7]).said(), said);
  // Once the event's time has passed, the samples before it go, so a save does not grow until the next event.
  assert.equal(close.activeMedia(1)?.points.length, 1);
  // The block waits at the event's own time and reads after the wait.
  const held = await Session.of(cue('say "here"', 'say "${m.position}", instant'), {
    restoring: true,
    pacing: true,
  });
  assert.deepEqual(held.load(1, 2_000).at(1_001, [1, 1_000.7]).skip().said(), ["here", "1 second"]);
  const paused = (await restoring(cue("m.pause()"))).load(1, 2_000).at(1_100, [1, 1_099.7]);
  assert.deepEqual(
    [paused.activeMedia(1)?.positionMs, paused.activeMedia(1)?.elapsedMs],
    [1_000, 1_000],
  );
  // A pass of a measured length ends at a fractional progress, and playback stalls there before the next one starts.
  const stalled = await restoring(
    'let m = playAudio(file: "m", async: true, repeat: 2 times) {\n  at 0 ms {\n    say "${m.position}", instant\n  }\n}\nwait 10 s\nexit',
  );
  stalled.load(1, 2_000.5).at(2_010, [1, 2_000.5]).at(2_200.25, [1, 2_000.5]);
  assert.deepEqual(stalled.at(2_300.25, [1, 2_100.5]).said(), ["0 seconds", "0 seconds"]);
});

test("a terminal playhead stays at the range end beyond exactly countable passes", async () => {
  // Each range is a measured length.
  for (const [length, repeat] of [
    [0.7, "9007199254740991 times"],
    [0.00000000000001, "9007199254740991 times"],
    [0.0625, "1000000000000000 ms"],
    [0.1, "1000000000000000 ms"],
  ] as const) {
    const session = (
      await Session.of(
        `let m = playAudio(file: "a", async: true, repeat: ${repeat}) {\n  at 0 ms { }\n}\nwait 1000000 s\nexit`,
      )
    ).load(1, length);
    const terminal = projected(session).terminalProgressMs!;
    const media = projected(session.observe(1, [1, terminal]));
    if (length === 0.1)
      // The double nearest 0.1 ms does not divide the repeat duration, so it ends inside a pass and stays there.
      assert.ok(
        Number.isFinite(media.playheadMs) &&
          media.playheadMs > 0 &&
          media.playheadMs < media.endMs!,
        String(media.playheadMs),
      );
    else assert.equal(media.playheadMs, media.endMs, `${length} ${repeat}`);
  }
});

test("a repeat duration ends inside its stretch, after its exact cue arrival, and before any departure", async () => {
  // A duration ending at the cue it reached fires that cue once, also when the sample passes it.
  const atCue = (
    await restoring(
      'let m = playAudio(file: "m", async: true, startAt: 1 ms, endAt: 10 ms, repeat: 2 ms) {\n  at 3 ms {\n    say "Q", instant\n  }\n  at 5 ms {\n    say "C", instant\n  }\n}\nwait 100 ms\nexit',
    )
  )
    .load(1, 100)
    .at(5, [1, 2.5]);
  assert.deepEqual(atCue.said(), ["Q"]);
  // A duration used up where a pause left start cues pending fires them and finishes.
  const paused = (
    await restoring(
      lines(
        "function holdAndGoOn {",
        "  m.pause()",
        "  m.resume()",
        "}",
        "timer async 16 ms { holdAndGoOn() }",
        'let m = playAudio(file: "m", async: true, endAt: 2 ms, repeat: 1 ms) {',
        "  at 1 ms {",
        '    say "C", instant',
        "  }",
        "  finish {",
        '    say "F", instant',
        "  }",
        "}",
        "wait 1000 ms",
        "exit",
      ),
    )
  )
    .load(1, 100)
    .at(32, [1, 2]);
  assert.deepEqual(paused.said(), ["C", "F"]);
});

test("position reads and the terminal playhead use the arrival the timeline commits", async () => {
  // The duration ends at the 2 ms cue after a wrap, at segment progress 3 from 2^53 - 2, a sum no double holds. The
  // timer due with that arrival is older, runs first and reads the position capped there.
  const read = (
    await restoring(
      lines(
        'function read { say "before ${m.position}", instant }',
        "timer async 3 ms { read() }",
        'let m = playAudio(file: "m", async: true, startAt: 0 ms, endAt: 9007199254740991 ms, repeat: 3 ms) {',
        '  at 2 ms { say "C ${m.position}", instant }',
        '  finish { say "after ${m.position}", instant }',
        "}",
        "m.position = 9007199254740990 ms",
        "wait 100 ms",
        "exit",
      ),
    )
  )
    .load(1, Number.MAX_SAFE_INTEGER)
    .at(2, [1, 1])
    .at(4, [1, 5.5]);
  assert.deepEqual(read.said(), [
    "before 2 milliseconds",
    "C 2 milliseconds",
    "after 2 milliseconds",
  ]);
  // The playhead projected at the observation's host stop is where the run that follows finishes the media, inside a
  // pass of the measured range.
  const terminal = (
    await Session.of(
      'let m = playAudio(file: "a", async: true, startAt: 1 ms, repeat: 2498 ms) {\n  at 1 ms { }\n}\nwait 10000 ms\nexit',
    )
  ).load(1, 1000.3);
  const { playheadMs } = projected(terminal.observe(2_499, [1, 2_498]));
  terminal.at(2_500);
  assert.deepEqual(
    [terminal.media(1)?.state, terminal.media(1)?.positionMs],
    ["finished", playheadMs],
  );
});

test("held projections and reads at an arrival use the position the timeline commits there", async () => {
  // A held cue arrival, nonterminal or where the duration ends, projects the exact cue position: after a wrap, the 2 ms
  // cue lies at segment progress 3 from 2^53 - 2, a sum no double holds.
  for (const repeat of ["3 times", "3 ms"]) {
    const session = (
      await Session.of(
        lines(
          "timer async 5 ms {",
          "  let x = 1",
          "}",
          `let m = playAudio(file: "a", async: true, endAt: 9007199254740991 ms, repeat: ${repeat}) {`,
          "  at 2 ms { }",
          "}",
          "m.position = 9007199254740990 ms",
          "wait 1000 ms",
          "exit",
        ),
      )
    )
      .load(1, Number.MAX_SAFE_INTEGER)
      .at(2, [1, 1]);
    assert.equal(projected(session.observe(5, [1, 3])).playheadMs, 2, repeat);
  }
  // `remaining` read just before a duration arrival agrees with the position committed there: in the measured range
  // from 1 to 1000.3 ms, 2398 ms end at 400.4 ms, 599.9 ms before the end, and both read whole.
  const remaining = (
    await restoring(
      lines(
        "let saved = 0 ms",
        "timer async 2398 ms {",
        // `remaining` is null while the media's length is unknown, so it is checked first.
        "  let left = m.remaining",
        "  if left != null {",
        "    saved = left",
        "  }",
        "}",
        'let m = playAudio(file: "a", async: true, startAt: 1 ms, repeat: 2398 ms) {',
        "  finish {",
        '    say "${saved} ${m.position}", instant',
        "  }",
        "}",
        "wait 10000 ms",
        "exit",
      ),
    )
  )
    .load(1, 1000.3)
    .at(2_398, [1, 2_398]);
  assert.deepEqual(remaining.said(), ["600 milliseconds 400 milliseconds"]);
});

test("a control at the end of a pass leaves pending start cues at the start until playback departs", async () => {
  for (const control of ["m.pause()", "m.stop()"]) {
    const session = (
      await restoring(
        `let m = playAudio(file: "a", async: true, startAt: 1 ms, repeat: 3 times) {\n  at 1 ms { say "start", instant }\n  beforeEnd 0 ms { ${control} }\n}\nwait 100 ms\nexit`,
      )
    )
      .load(1, 3.4)
      .at(50, [1, 50]);
    assert.equal(session.media(1)?.positionMs, 1, control);
    if (control === "m.pause()")
      assert.equal(session.activeMedia(1)?.startCuesPending, true, control);
  }
});
