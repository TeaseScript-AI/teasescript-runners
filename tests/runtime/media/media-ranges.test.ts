import assert from "node:assert/strict";
import baseTest from "node:test";

import { compileSource } from "../../../src/compiler.js";
import { wholeDuration } from "../../../src/duration.js";
import { freshPlay, playValid } from "../../helpers/runtime/emitted-play.js";
import { boundedCatchUp, Session } from "./media-session.js";
import { skipping } from "../../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

// Media ranges, repeats, positions, option checks and settled records on generated code, with and without blocks.
test("a blocking play with the Stage plays the same when restored at every step", async () => {
  const source = 'showImage "a.jpg"\nplayAudio "bell.mp3"\nhideImage\nsay "after"\nexit';
  const plays = [];
  for (const restoring of [false, true]) {
    const session = (await Session.of(source, { restoring })).load(1, 1_000).at(1_000, [1, 1_000]);
    assert.deepEqual(session.said(), ["after"]);
    assert.equal(session.state().status, "halted");
    plays.push(session.events);
  }
  assert.deepEqual(plays[1], plays[0], "the play restored at every step is the plain one");
});

test("a media statement, also with a finish block, or a failed load, may end the script", async () => {
  for (const [source, said] of [
    ['playAudio "a.mp3"\nexit', []],
    ['playAudio async "a.mp3"\nexit', []],
    ['playVideo "a.mp4" {\n  finish {\n    say "finished"\n  }\n}\nexit', ["finished"]],
  ] as const) {
    const session = (await Session.of(source)).load(1, 1_000).at(1_000, [1, 1_000]);
    assert.equal(session.state().status, "halted", source);
    assert.deepEqual(session.said(), said, source);
  }
  const failed = (await Session.of('playAudio "missing.mp3"\nexit')).fail(1);
  assert.equal(failed.state().status, "halted");
});

test("a null media option the script's own function gives is a compile error at the option", () => {
  // V30 §22: `volume` is a number, `startAt` and `endAt` exact durations; V30 §13: a known null where a use fails on
  // it is a compile error; V30 §11: `dynamic(null)` is the null it returns.
  const hidden = "function dynamic(value) {\n    return value\n}\n";
  for (const [option, name] of [
    ["volume", "v"],
    ["startAt", "s"],
    ["endAt", "e"],
  ] as const) {
    const source = `${hidden}let ${name} = dynamic(null)\nplayAudio(file: "a", ${option}: ${name})\nexit`;
    const at = source.lastIndexOf(`${name})`);
    assert.deepEqual(
      compileSource(source).diagnostics.map(({ severity, code, span }) => [
        severity,
        code,
        span.start.offset,
        span.end.offset,
      ]),
      [["error", "TSV036", at, at + 1]],
      source,
    );
  }
});

test("a null media option from outside the script fails at its span when the media starts and creates no media", () => {
  // (V30 §13: outside data, checked when it runs, with its warning)
  const globals = {
    hostValue: { kind: "object" as const, properties: [{ name: "x", value: null }] },
  };
  for (const option of ["volume", "startAt", "endAt"]) {
    const script = `playAudio(file: "a", ${option}: hostValue.x)`;
    const { session } = playValid(`${script}\nexit`, { globals, warnings: ["TSV043"] });
    const { state } = session.inspectState();
    assert.equal(state.status, "failed", script);
    const start = script.indexOf("hostValue");
    assert.deepEqual(
      [state.failure?.code, state.failure?.span.start.offset, state.failure?.span.end.offset],
      ["TSR050", start, start + "hostValue.x".length],
      script,
    );
    assert.equal(state.nextMediaId, 1, `${script}: no media was created`);
  }
});

test("an async play's indefinite repeat with a finish block, known only at runtime, fails at its span and creates no media", async () => {
  const indefinite =
    'playAudio(file: "a", async: true, repeat: loop) {\n  finish {\n    say "x"\n  }\n}';
  // (checked when it starts: its finish would never run)
  const script = `let loop = true\n${indefinite}`;
  const session = await Session.of(`${script}\nexit`);
  const state = session.state();
  assert.equal(state.status, "failed");
  const start = script.lastIndexOf(indefinite);
  assert.deepEqual(
    [state.failure?.code, state.failure?.span.start.offset, state.failure?.span.end.offset],
    ["TSR050", start, start + indefinite.length],
  );
  assert.equal(state.nextMediaId, 1, "no media was created");
});

const negative = (name: string, shown: string) =>
  `Media ${name} must be a duration of at least 0 seconds, but this is ${shown}.`;

/**
 * Each row, [the source with $ for the value, the value, its milliseconds, the compile error]: the error at the value,
 * and the same value from the host, stored in `e` written as a duration, failing when the media starts; the failed
 * session's save reads back to itself.
 */
async function checkComputed(
  rows: readonly (readonly [
    template: string,
    value: string,
    milliseconds: number,
    expected: string,
  ])[],
): Promise<void> {
  const prefix = "let e: duration = hostValue\n";
  for (const [template, value, milliseconds, expected] of rows) {
    const at = template.indexOf("$");
    const source = `${template.replace("$", value)}\nexit`;
    assert.deepEqual(
      compileSource(source).diagnostics.map(({ code, message, span }) => [
        code,
        message,
        span.start.offset,
        span.end.offset,
      ]),
      [["TSV036", expected, at, at + value.length]],
      source,
    );
    const unknown = `${prefix}${template.replace("$", "e")}\nexit`;
    const { session, restore } = await freshPlay(unknown, {
      globals: { hostValue: wholeDuration(milliseconds) },
      warnings: ["TSV041"],
    });
    session.run();
    const failure = session.view().failure;
    const start = prefix.length + at;
    assert.deepEqual(
      [failure?.code, failure?.span.start.offset, failure?.span.end.offset, failure?.message],
      ["TSR050", start, start + 1, expected],
      unknown,
    );
    const save = session.exportSave();
    assert.equal(restore(save).exportSave(), save, "a save reads back to itself");
  }
}

test("a media position or repeat duration the compiler can compute is checked like the literal it equals", async () => {
  const later = (end: string, start: string) =>
    `Media endAt must be later than startAt, but endAt is ${end} and startAt is ${start}.`;
  const zero = (shown: string) =>
    `Media repeat must be true, false, a count such as '3 times', or a positive duration, but this is ${shown}.`;
  await checkComputed([
    ['playAudio(file: "a", startAt: $)', "-1 s", -1000, negative("startAt", "-1 second")],
    ['playAudio(file: "a", startAt: $)', "(1 - 2) s", -1000, negative("startAt", "-1 second")],
    [
      'playVideo(file: "a", startAt: $)',
      "500 ms - 1 s",
      -500,
      negative("startAt", "-500 milliseconds"),
    ],
    ['playAudio(file: "a", startAt: 2 s, endAt: $)', "1 s", 1000, later("1 second", "2 seconds")],
    [
      'playAudio(file: "a", startAt: (1 + 1) s, endAt: $)',
      "1 s",
      1000,
      later("1 second", "2 seconds"),
    ],
    ['playAudio(file: "a", endAt: $)', "1 s - 1 s", 0, later("0 seconds", "0 seconds")],
    ['playAudio(file: "a", repeat: $)', "0 s", 0, zero("0 seconds")],
    ['playAudio(file: "a", repeat: $)', "(1 - 1) s", 0, zero("0 seconds")],
  ]);
  // Valid values from constant arithmetic play as the literals they equal.
  const media = (
    await Session.of(
      'playAudio(file: "a", startAt: (1 + 1) s, endAt: 1 s + 2 s, repeat: (30 + 30) s) {\n  at 1 min - 59 s {\n  }\n}\nexit',
    )
  ).activeMedia(1);
  assert.deepEqual(
    [media?.startAtMs, media?.endAtMs, media?.repeat, media?.cues.map((cue) => cue.offsetMs)],
    [2_000, 3_000, { kind: "budget", milliseconds: 60_000 }, [1_000]],
  );
});

test("a cue position the compiler can compute is checked like the literal it equals", async () => {
  await checkComputed([
    ['playAudio "a" {\n  at $ {\n  }\n}', "1 s - 2 s", -1000, negative("at position", "-1 second")],
    [
      'playAudio "a" {\n  beforeEnd $ {\n  }\n}',
      "(1 - 2) s",
      -1000,
      negative("beforeEnd position", "-1 second"),
    ],
  ]);
});

test("a repeat duration ending inside the last pass never carries the position past the range", async () => {
  // Ten measured 1.1 ms passes sum to just over 11 ms in doubles.
  const budget = (
    await Session.of('let m = playAudio(file: "a", async: true, repeat: 11 ms)\nwait 1 s\nexit')
  ).load(1, 1.1);
  const [projected] = budget.session.mediaPlaybackProjection();
  budget.at(10, [1, projected!.terminalProgressMs!]);
  assert.equal(budget.media(1)?.state, "finished");
  assert.ok(budget.media(1)!.positionMs <= 1.1);
});

test("a wrapped start beyond the previous pass end is a state a save keeps", async () => {
  // The `Session` reads every save back and requires the same text.
  const wrapped = (
    await Session.of('let m = playAudio(file: "a", async: true, repeat: 7 times)\nwait 10 s\nexit')
  )
    .load(1, 1.1)
    .at(1, [1, 6.6]);
  assert.equal(wrapped.media(1)?.state, "running");
});

test("reads at a reported sample use it exactly", async () => {
  const read = (
    await Session.of(
      'let m = playAudio async "a"\nwait 5 ms\nsay "${m.position} ${m.elapsed} ${m.remaining}", instant\nm.pause()\nwait 100 ms\nexit',
      { warnings: ["TSV042", "TSV043"] },
    )
  )
    .load(1, 100)
    .at(6, [1, 0.6]);
  assert.deepEqual(read.said(), ["0 seconds 0 seconds 100 milliseconds"]);
});

test("after a seek and a wrap, a repeat duration's end stays inside the range", async () => {
  // The range ends one double below 1000 ms, so the duration ends that far after the wrap.
  const seek = (
    await Session.of(
      'let m = playAudio(file: "m", async: true, startAt: 1 ms, repeat: 1 ms)\nm.position = 999 ms\nwait 100 ms\nexit',
      { warnings: ["TSV043"] },
    )
  )
    .load(1, 999.9999999999999)
    .at(2, [1, 1]);
  const finished = seek.media(1)!;
  assert.equal(finished.state, "finished");
  assert.ok(finished.positionMs >= 1 && finished.positionMs <= 999.9999999999999);
});

test("a late observation across silent repeat passes equals observing every pass end on time", async () => {
  // Pass ends without in-range cues are skipped arithmetically during catch-up (docs/runtime/TIME-AND-MEDIA.md). The
  // oracle observes in 5-millisecond steps, shorter than every pass here, so it commits each pass end separately. Each
  // source comes with its media's measured lengths and its warnings.
  const sources: readonly (readonly [
    source: string,
    warnings: readonly string[],
    length: number,
    secondLength?: number,
  ])[] = [
    [
      'let m = playAudio(file: "a", async: true, repeat: true)\nwait 997 ms\nsay "${m.elapsed} ${m.position}"\nexit',
      [],
      5.1,
    ],
    [
      'let m = playAudio(file: "a", async: true, repeat: true)\nlet t = timer(duration: 97 ms, async: true, repeat: true) { say "${m.elapsed} ${m.position}" }\nwait 1000 ms\nexit',
      [],
      7.5,
    ],
    // A lower action ID at a pass end's exact time runs before that pass end commits, so it reads the arrival unwrapped.
    [
      'timer async 100 ms { say "${m.position}" }\nlet m = playAudio(file: "a", async: true, endAt: 10 ms, repeat: true)\nwait 150 ms\nsay "${m.elapsed}"\nexit',
      [],
      10,
    ],
    [
      'let m = playAudio(file: "a", async: true, repeat: true)\nlet n = playAudio(file: "b", async: true, repeat: 100 times)\nwait 1000 ms\nsay "${m.position} ${n.state} ${n.elapsed}"\nexit',
      [],
      5.7,
      8.9,
    ],
    // With a finish, a seek, and a cue the range leaves out. Only the seek store warns, so this test stays listed under
    // #5783.
    [
      'let m = playAudio(file: "a", async: true, repeat: 150 times) {\n  finish { say "done" }\n}\nwait 1000 ms\nsay "${m.state} ${m.elapsed}"\nexit',
      [],
      6.3,
    ],
    [
      'let m = playAudio(file: "a", async: true, startAt: 1 ms, repeat: 777 ms) {\n  finish { say "done ${m.position}" }\n}\nwait 1000 ms\nexit',
      [],
      6.3,
    ],
    [
      'let m = playAudio(file: "a", async: true, startAt: 2 ms, repeat: true) {\n  at 1 ms { say "never" }\n}\nm.position = 3 ms\nwait 500 ms\nsay "${m.elapsed} ${m.position}"\nexit',
      [],
      9.3,
    ],
  ];
  for (const [source, warnings, length, secondLength] of sources) {
    const start = async (): Promise<Session> => {
      const session = (await Session.of(source, { warnings })).load(1, length);
      return secondLength === undefined ? session : session.load(2, secondLength);
    };
    const reports = (session: Session, nowMs: number): [number, number][] =>
      [1, 2].flatMap((mediaId): [number, number][] =>
        session.media(mediaId)?.state === "running" ? [[mediaId, nowMs]] : [],
      );
    const fine = await start();
    for (let nowMs = 5; nowMs <= 1_200; nowMs += 5) fine.at(nowMs, ...reports(fine, nowMs));
    const late = await start();
    late.at(1_200, ...reports(late, 1_200));
    assert.deepEqual(late.events, fine.events, source);
    assert.ok(late.said().length > 0, source);
    assert.deepEqual(late.media(1), fine.media(1), source);
    assert.deepEqual(late.media(2), fine.media(2), source);
    assert.equal(late.state().status, fine.state().status, source);
  }
});

test("catch-up across 10^12 silent repeat passes finishes within the bound with on-time values", async () => {
  const forever =
    'let m = playAudio(file: "a", async: true, endAt: 1 ms, repeat: true)\nwait 1000000000 s\nsay "${m.elapsed == 1000000000 s}"\nexit';
  const endless = boundedCatchUp(
    forever,
    (await Session.of(forever, { warnings: [] })).load(1, 10),
    1e12,
    1e12,
  );
  assert.deepEqual(endless.said, ["true"]);
  // EVIDENCE: fixture: a generated save's settled media are plain records.
  assert.equal((endless.state.settledMedia as { elapsedMs: number }[])[0]?.elapsedMs, 1e12);

  const counted =
    'let m = playAudio(file: "a", async: true, endAt: 1 ms, repeat: 1000000000000 times) {\n  finish { say "done ${m.elapsed == 1000000000 s}" }\n}\nwait 2000000000 s\nexit';
  const passes = boundedCatchUp(counted, (await Session.of(counted)).load(1, 10), 2e12, 2e12);
  assert.deepEqual(passes.said, ["done true"]);
  // EVIDENCE: fixture: a generated save's media are plain records.
  const [ended] = passes.state.settledMedia as { state: string; elapsedMs: number }[];
  assert.deepEqual([ended?.state, ended?.elapsedMs], ["finished", 1e12]);

  const budget =
    'let m = playAudio(file: "a", async: true, repeat: 1000000000250 ms) {\n  finish { say "done ${m.position}" }\n}\nwait 2000000000 s\nexit';
  // The range ends at the measured 1.5 ms.
  const spent = boundedCatchUp(budget, (await Session.of(budget)).load(1, 1.5), 2e12, 2e12);
  assert.equal(spent.said.length, 1);
  // EVIDENCE: fixture: a generated save's media are plain records.
  const [finished] = spent.state.settledMedia as { state: string; elapsedMs: number }[];
  assert.deepEqual([finished?.state, finished?.elapsedMs], ["finished", 1_000_000_000_250]);
});

test("a source that never loaded keeps a stopped record with no duration", async () => {
  const failed = (await Session.of('let m = playAudio async "gone.mp3"\nwait 1 s\nexit')).fail(1);
  assert.deepEqual(failed.state().settledMedia, [
    {
      mediaId: 1,
      source: "gone.mp3",
      state: "stopped",
      durationMs: null,
      volume: 1,
      positionMs: 0,
      elapsedMs: 0,
    },
  ]);
});
