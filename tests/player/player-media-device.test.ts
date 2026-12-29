import assert from "node:assert/strict";
import baseTest from "node:test";
import {
  MediaDevice,
  MediaLoadQueue,
  POSITION_DEADLINE_MS,
  SOURCE_UNAVAILABLE_MESSAGE,
  VIDEO_UNSUPPORTED_MESSAGE,
} from "../../player/media/media-device.js";
import {
  createPlayerRuntimeRestorePoint,
  observePlayerRuntimeTime,
  reportPlayerRuntimeMediaLoad,
  restoreGeneratedPlayerSession,
  type PlayerRuntimeSession,
} from "../../player/runtime/runtime-adapter.js";
import { playerRuntimeDeadlines, playerRuntimeMedia } from "../../player/runtime/runtime-view.js";
import type { MediaLoadReport } from "../../src/index.js";
import {
  generatedRunner,
  generatedStart,
  restoredFrom,
  saveOf,
} from "../helpers/player/generated-builds.js";
import { FakeElement, harness, NO_WAITS } from "../helpers/player/media/player-media.js";
import { skipping } from "../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

const settle = () => new Promise((resolve) => setImmediate(resolve));

test("device loads resolved audio once, plays it, and completes blocking playback from measured progress", async () => {
  const player = await harness('playAudio "sounds/bell.mp3"\nsay "after", instant\nexit');
  player.start();
  const [element] = player.elements;
  assert.equal(element?.src, "asset:sounds/bell.mp3");
  assert.equal(element?.preload, "auto");
  element!.metadata(2);
  assert.deepEqual(player.loads, [[1, { kind: "loaded", durationMs: 2000 }]]);
  assert.equal(element!.paused, false);
  player.tick(1000);
  assert.deepEqual(player.texts(), []);
  // A stall: wall time passes without playback, so blocking playback does not finish early.
  player.tick(5000, 0);
  assert.deepEqual(player.texts(), []);
  player.tick(1000);
  assert.deepEqual(player.texts(), ["after"]);
  assert.equal(element!.src, "", "a settled instance releases its element");
  element!.metadata(2);
  assert.equal(player.loads.length, 1, "no second load report");
  await settle();
});

test("video and unavailable sources are reported as failed so the script continues", async () => {
  // Scoped to the current Playroom, which cannot play video yet; replace this row when video playback lands.
  const video = await harness('playVideo "videos/intro.mp4"\nsay "after video", instant\nexit');
  video.start();
  assert.deepEqual(video.loads, [[1, { kind: "failed", message: VIDEO_UNSUPPORTED_MESSAGE }]]);
  assert.deepEqual(video.texts(), ["after video"]);

  const missing = await harness(
    'playAudio "https://example.com/a.mp3"\nsay "after", instant\nexit',
    () => null,
  );
  missing.start();
  assert.deepEqual(missing.loads, [[1, { kind: "failed", message: SOURCE_UNAVAILABLE_MESSAGE }]]);
  assert.deepEqual(missing.texts(), ["after"]);
});

test("device repeats the requested range and stops audible output at the projected end", async () => {
  const player = await harness(
    'playAudio(file: "music.mp3", startAt: 1 s, endAt: 2 s, repeat: 3 times, volume: 0.5)\nsay "done", instant\nexit',
  );
  player.start();
  const [element] = player.elements;
  element!.metadata(10);
  assert.equal(element!.position, 1, "positioned at the range start");
  assert.equal(element!.volume, 0.5);
  player.tick(1100);
  assert.equal(element!.position, 1, "wrapped from the range end back to its start");
  player.tick(1000);
  player.tick(1000);
  assert.deepEqual(player.texts(), ["done"]);
  assert.equal(element!.paused, true);
});

test("a repeated range restarts at its end by the device's own measurement, with no sample or observation, and asks for one at its finish (#6744)", async () => {
  const player = await harness(
    'playAudio(file: "music.mp3", startAt: 1 s, endAt: 2 s, repeat: 2 times, async: true)\nwait 10 s\nexit',
  );
  player.start();
  const [element] = player.elements;
  element!.metadata(10);
  await settle();
  assert.deepEqual([player.deadlines(), player.passEnds()], [[], [1000]]);
  element!.advance(1);
  player.expireDeadlines();
  assert.deepEqual(element!.seeks, [1, 1], "the second pass is sought at the range's end");
  assert.equal(element!.paused, false);
  assert.equal(player.observationRequests, 0);
  await settle();
  element!.advance(1);
  player.expireDeadlines();
  assert.deepEqual(
    [element!.paused, player.observationRequests],
    [true, 1],
    "the finish asks for an observation",
  );
});

test("a stall asks for an observation where it starts and where playback goes on; a start alone asks for none (#6744)", async () => {
  const player = await harness(
    'playAudio(file: "music.mp3", repeat: true, async: true)\nwait 10 s\nexit',
  );
  player.start();
  const [element] = player.elements;
  element!.metadata(10);
  await settle();
  const asked = () => player.observationRequests;
  const from = asked();
  element!.emit("playing");
  assert.equal(asked(), from, "a start");
  element!.emit("waiting");
  element!.emit("waiting");
  assert.equal(asked(), from + 1, "the stall's start, once");
  element!.emit("playing");
  assert.equal(asked(), from + 2, "playback goes on");
});

test("pause, resume and a cue seek reposition the element for each new segment", async () => {
  const player = await harness(
    [
      'let music = playAudio async "music.mp3" {',
      "  at 1 s {",
      "    music.position = 5 s",
      "  }",
      "}",
      "wait 3 s",
      "music.pause()",
      "wait 1 s",
      "music.resume()",
      "wait 10 s",
      "exit",
    ].join("\n"),
  );
  player.start();
  const [element] = player.elements;
  element!.metadata(20);
  player.tick(1200);
  assert.equal(element!.position, 5, "the cue's seek starts a segment at the projected playhead");
  player.tick(2000);
  assert.equal(element!.paused, true, "paused media is silent");
  const pausedAt = element!.position;
  player.tick(1000);
  assert.equal(element!.paused, false, "resumed");
  assert.ok(Math.abs(element!.position - pausedAt) < 0.25, "resumed from the paused playhead");
});

test("refused playback reports no progress until a deliberate retry succeeds", async () => {
  const player = await harness('playAudio "bell.mp3"\nsay "after", instant\nexit');
  player.start();
  const [element] = player.elements;
  element!.refuse = true;
  element!.metadata(1);
  await settle();
  assert.equal(player.blocked, true);
  player.tick(3000, 0);
  assert.deepEqual(player.texts(), [], "blocked audio is never reported as played");
  element!.refuse = false;
  player.device.retryBlocked();
  await settle();
  assert.equal(player.blocked, false);
  player.tick(1000);
  assert.deepEqual(player.texts(), ["after"]);
});

test("a retry plays every refused element, each with the source it was refused with, in the same turn and no other", async () => {
  const player = await harness(
    [
      'playAudio async "bell.mp3"',
      'playAudio async "chime.mp3"',
      'playAudio async "music.mp3"',
      "wait 10 s",
      "exit",
    ].join("\n"),
  );
  player.start();
  // Each playAudio runs once the one before it has loaded; the first two are refused, the third plays.
  for (const refuse of [true, true, false]) {
    const element = player.elements.at(-1)!;
    element.refuse = refuse;
    element.metadata(10);
    await settle();
  }
  const [bell, chime, music] = player.elements;
  assert.ok(bell !== undefined && chime !== undefined && music !== undefined);
  assert.equal(player.blocked, true);
  const refusedWith = [bell, chime].map((element) => element.playedSources.at(-1));
  const plays = [bell, chime, music].map((element) => element.plays);
  bell.refuse = false;
  chime.refuse = false;
  // Retry calls stay synchronous, so a caller can make them directly from a user-activation handler.
  player.device.retryBlocked();
  assert.deepEqual(
    [bell, chime, music].map((element, index) => element.plays - plays[index]!),
    [1, 1, 0],
    "each refused element is retried once, during the call, and a playing one is not",
  );
  assert.deepEqual(
    [bell, chime].map((element) => element.playedSources.at(-1)),
    refusedWith,
    "each is retried with the source it was refused with",
  );
  await settle();
  assert.equal(player.blocked, false);
  assert.deepEqual(
    [bell, chime, music].map((element) => element.paused),
    [false, false, false],
  );
});

test("restore reconnects a fresh element at the saved playhead without reloading or repeating cues", async () => {
  const source = [
    'let music = playAudio async "music.mp3" {',
    "  at 1 s {",
    '    say "cue", instant',
    "  }",
    "}",
    "wait 10 s",
    'say "done", instant',
    "exit",
  ].join("\n");
  const original = await harness(source);
  original.start();
  original.elements[0]!.metadata(4);
  original.tick(1500);
  assert.deepEqual(original.texts(), ["cue"]);
  const restored = restoredFrom(original.held, createPlayerRuntimeRestorePoint(original.session));

  const player = await harness(source);
  player.replace(restored);
  const [element] = player.elements;
  assert.equal(element?.src, "asset:music.mp3");
  element!.metadata(4);
  assert.deepEqual(player.loads, [], "restored media is already loaded");
  assert.equal(element!.position, 1.5, "positioned at the restored playhead");
  assert.equal(element!.paused, false);
  // Progress continues from the saved value, so the runtime's playhead advances by what was played since.
  player.tick(1000);
  assert.equal(playerRuntimeMedia(player.session.state).media[0]?.playheadMs, 2500);
  player.tick(10_000, 1.5);
  assert.deepEqual(player.texts(), ["cue", "done"], "the cue ran once across restore");
});

/** A sound `wait`s for, restored at 1.5 s into its file, as #6016's cases continue it. */
async function restoredAtOneAndAHalf(
  narrow: (element: Element, targetS: number) => void = () => {},
  durationS = 4,
) {
  const source = ['playAudio async "music.mp3"', "wait 10 s", 'say "done", instant', "exit"].join(
    "\n",
  );
  const original = await harness(source);
  original.start();
  original.elements[0]!.metadata(4);
  original.tick(1500);
  const player = await harness(source);
  player.replace(restoredFrom(original.held, createPlayerRuntimeRestorePoint(original.session)));
  const element = player.elements[0]!;
  narrow(element, 1.5);
  element.metadata(durationS);
  return { element, player, targetS: 1.5 };
}

type Element = Awaited<ReturnType<typeof harness>>["elements"][number];
const failures = (player: Awaited<ReturnType<typeof harness>>) =>
  player.loads.filter(([, report]) => report.kind === "failed").length;

/**
 * A later segment of a sound, as a cue's seek or a resume begins one, in `state`, the element playing before it or, for
 * a paused one, paused by an earlier pause: projections given to the device while #5783 holds a script's control of its
 * handle. `resume` runs a paused one.
 */
async function laterSegment(
  narrow: (element: Element, targetS: number) => void,
  state: "running" | "paused",
) {
  const player = await harness('playAudio async "music.mp3"\nwait 20 s\nexit');
  player.start();
  const element = player.elements[0]!;
  element.metadata(20);
  player.tick(100);
  await settle();
  assert.equal(element.paused, false, "it plays before the new segment");
  const now = playerRuntimeMedia(player.session.state).media[0]!;
  if (state === "paused") {
    player.device.reconcile([{ ...now, state }]);
    assert.equal(element.paused, true, "it stands paused before the new segment");
  }
  narrow(element, 3);
  const later = {
    ...now,
    state,
    segment: now.segment + 1,
    playheadMs: 3000,
    reportedProgressMs: 0,
    playheadPass: 0,
    firstPassEndProgressMs: now.endMs! - 3000,
    terminalProgressMs: now.endMs! - 3000,
  };
  player.device.reconcile([later]);
  const resume = () => player.device.reconcile([{ ...later, state: "running" }]);
  return { element, player, targetS: 3, ...(state === "paused" && { resume }) };
}

// Each place the device positions an element from (#6016, design report 2's callers): `narrow` runs just before the
// request, given the target, and the case returns with its seek made or refused; one paused at its request plays once
// `resume` ran.
const CALLERS: Record<
  string,
  (narrow: (element: Element, targetS: number) => void) => Promise<{
    readonly element: Element;
    readonly player: Awaited<ReturnType<typeof harness>>;
    readonly targetS: number;
    readonly resume?: () => void;
    /** What the script says once the sound failed, where it goes on without it. */
    readonly afterFailure?: readonly string[];
  }>
> = {
  // The look's case: a creator trims the leading click of a clip.
  "a new instance's startAt": async (narrow) => {
    const player = await harness(
      'playAudio(file: "clip.wav", startAt: 25 ms, endAt: 1 s)\nsay "after", instant\nexit',
    );
    player.start();
    const element = player.elements[0]!;
    narrow(element, 0.025);
    element.metadata(2);
    return { element, player, targetS: 0.025, afterFailure: ["after"] };
  },
  "a restored playhead": (narrow) => restoredAtOneAndAHalf(narrow),
  "a development time jump": async (narrow) => {
    const player = await harness('playAudio async "music.mp3"\nwait 20 s\nexit');
    player.start();
    const element = player.elements[0]!;
    element.metadata(20);
    player.tick(100);
    await settle();
    assert.equal(element.paused, false, "it plays before the jump");
    narrow(element, 4);
    player.jump(4000);
    return { element, player, targetS: 4 };
  },
  "the next pass of a repeated range": async (narrow) => {
    const player = await harness(
      'playAudio(file: "music.mp3", startAt: 1 s, endAt: 2 s, repeat: 3 times)\nsay "done", instant\nexit',
    );
    player.start();
    const element = player.elements[0]!;
    element.metadata(10);
    player.tick(100);
    await settle();
    assert.equal(element.paused, false, "it plays before the wrap");
    narrow(element, 1);
    player.tick(1000);
    return { element, player, targetS: 1 };
  },
  "a later segment while playing": (narrow) => laterSegment(narrow, "running"),
  "a later segment while paused": (narrow) => laterSegment(narrow, "paused"),
};

// What the browser makes of the seek, and what the device does with it (design report 2, clauses 2 and 3).
const ADMISSIONS: Record<
  string,
  {
    readonly narrow: (element: Element) => void;
    /** Whether the device writes the seek: only to a target in a seekable range. */
    readonly written: boolean;
    readonly plays: boolean;
    /** Whether only the positioning deadline ends it. */
    readonly expires?: true;
    /** What changes once the seek was written and before it completes. */
    readonly meanwhile?: (element: Element) => void;
  }
> = {
  "lands on its target": { narrow: () => {}, written: true, plays: true },
  "lands 4 ms late": {
    narrow: (element) => (element.landingOffsetS = 0.004),
    written: true,
    plays: true,
  },
  "lands 8 ms early": {
    narrow: (element) => (element.landingOffsetS = -0.008),
    written: true,
    plays: true,
  },
  "lands 50 ms late": {
    narrow: (element) => (element.landingOffsetS = 0.05),
    written: true,
    plays: false,
  },
  "a target outside the seekable range, as a file served whole": {
    narrow: (element) => (element.seekableRanges = [[0, 0]]),
    written: false,
    plays: false,
  },
  "no seekable range": {
    narrow: (element) => (element.seekableRanges = []),
    written: false,
    plays: false,
  },
  "a target the browser no longer offers when its seek completes": {
    narrow: () => {},
    meanwhile: (element) => (element.seekableRanges = [[0, 0]]),
    written: true,
    plays: false,
  },
  "a source that ends at the landing, when its seek completes": {
    narrow: () => {},
    meanwhile: (element) => (element.duration = element.position),
    written: true,
    plays: false,
  },
  "a source that ends at the landing, its position read short of the end": {
    narrow: () => {},
    meanwhile: (element) => {
      element.duration = element.position;
      element.endReadShortS = 0.0006;
    },
    written: true,
    plays: false,
  },
  "a seek that never completes": { narrow: () => {}, written: true, plays: false, expires: true },
};

// The element as the request finds it: ready, or ended with its end read short, at the target (a browser may read its
// end short of the duration, Mozilla's bug 1839576). An ended element is never taken as already at the target: it is
// sought, so each admission's answer is the same from both.
const STARTS: Record<string, (element: Element, targetS: number) => void> = {
  "": () => {},
  "from an element that ended where it reads the target, ": (element, targetS) => {
    element.pause();
    element.position = targetS;
    element.ended = true;
  },
};

for (const [caller, request] of Object.entries(CALLERS))
  for (const [start, from] of Object.entries(STARTS))
    for (const [admission, outcome] of Object.entries(ADMISSIONS))
      test(`${caller}, ${start}${admission}: ${outcome.plays ? "plays from its landing" : "plays nothing and reports one failure"} (#6016)`, async () => {
        let seeks = 0;
        let plays = 0;
        const { element, player, targetS, resume, afterFailure } = await request(
          (element, targetS) => {
            element.deferSeeked = true;
            from(element, targetS);
            outcome.narrow(element);
            seeks = element.seeks.length;
            plays = element.plays;
          },
        );
        assert.equal(element.paused, true, "nothing plays while it positions");
        assert.equal(element.seeks.length - seeks, outcome.written ? 1 : 0, "the seeks written");
        outcome.meanwhile?.(element);
        if (outcome.expires) {
          assert.deepEqual(player.deadlines(), [POSITION_DEADLINE_MS]);
          player.expireDeadlines();
        } else element.completeSeek();
        if (resume !== undefined) {
          assert.equal(element.paused, true, "a paused segment stays silent once positioned");
          resume();
        }
        assert.equal(element.paused, !outcome.plays);
        assert.equal(element.playsAtEnd, 0, "no play() at the source's end");
        assert.equal(failures(player), outcome.plays ? 0 : 1, "failures");
        assert.deepEqual(player.deadlines(), [], "no deadline runs once it was decided");
        if (outcome.plays)
          assert.ok(Math.abs(element.position - targetS) <= 0.03, "where it landed");
        else {
          assert.equal(element.plays, plays, "nothing played");
          if (afterFailure !== undefined) assert.deepEqual(player.texts(), afterFailure);
        }
        if (outcome.expires) {
          // A late completion changes nothing.
          element.completeSeek();
          assert.equal(element.paused, true);
          assert.equal(failures(player), 1);
        }
      });

/** A repeated range whose every seek lands `offsetS` from its target. */
async function repeatedLanding(offsetS: number) {
  const player = await harness(
    'playAudio(file: "music.mp3", startAt: 1 s, endAt: 2 s, repeat: 3 times)\nsay "done", instant\nexit',
  );
  player.start();
  const element = player.elements[0]!;
  element.landingOffsetS = offsetS;
  element.metadata(10);
  for (let pass = 0; pass < 3; pass++) player.tick(1100);
  return { player, element };
}

test("a repeated range whose seeks land a few milliseconds off plays each pass once, ending at its third range end (#6016)", async () => {
  for (const offsetS of [0.0048, -0.008]) {
    const { player, element } = await repeatedLanding(offsetS);
    assert.deepEqual(player.texts(), ["done"], `${offsetS}`);
    assert.equal(element.plays, 3, `three passes, no fourth (${offsetS})`);
    assert.equal(element.paused, true);
  }
});

test("a stall at a landing 4 ms late reports the requested progress, not the displacement (#6016)", async () => {
  // A restored sound, its landing off by 4 ms: progress stays at the saved 1,500 ms until it plays on.
  const { element, player } = await restoredAtOneAndAHalf(
    (element) => (element.landingOffsetS = 0.004),
  );
  assert.equal(element.paused, false);
  player.tick(1000, 0);
  assert.equal(player.device.sample()[0]?.progressMs, 1500);
  // Played on, the stretch from the landing to the range end maps onto the 2,500 ms left: not the 1,240 ms played.
  player.tick(1240);
  const mapped = 1500 + (2500 * 1240) / 2496;
  assert.ok(Math.abs(player.device.sample()[0]!.progressMs - mapped) < 1e-6);
  // A jump lands 4 ms late as well, and a stall there reports the jumped progress.
  player.jump(player.session.state.observedSessionTimeMs + 500);
  const jumped = playerRuntimeMedia(player.session.state).media[0]!.reportedProgressMs;
  player.tick(500, 0);
  assert.equal(player.device.sample()[0]?.progressMs, jumped);
});

test("a repeat duration's stall after two passes whose seeks land 4 ms late holds the progress of their two whole passes (#6016)", async () => {
  const player = await harness(
    'playAudio(file: "music.mp3", endAt: 1 s, repeat: 2500 ms)\nsay "done", instant\nexit',
  );
  player.start();
  const [element] = player.elements;
  element!.landingOffsetS = 0.004;
  element!.metadata(10);
  player.tick(1100);
  player.tick(1100);
  player.tick(500, 0);
  assert.equal(player.device.sample()[0]?.progressMs, 2000);
  player.tick(600);
  assert.deepEqual(player.texts(), ["done"]);
});

test("a repeated range continued from a save in its second pass ends after its third pass, at the progress the runtime waits for (#6016)", async () => {
  const source =
    'playAudio(file: "music.mp3", startAt: 100 ms, endAt: 1.3 s, repeat: 3 times)\nsay "done", instant\nexit';
  const original = await harness(source);
  original.start();
  original.elements[0]!.metadata(10);
  original.tick(1100);
  original.tick(700);
  original.tick(500);
  const player = await harness(source);
  player.replace(restoredFrom(original.held, createPlayerRuntimeRestorePoint(original.session)));
  const [element] = player.elements;
  element!.landingOffsetS = 0.004;
  element!.metadata(10);
  assert.equal(element!.paused, false);
  // The rest of the second pass, then the third.
  player.tick(800);
  assert.deepEqual(player.texts(), []);
  player.tick(1300);
  assert.deepEqual(player.texts(), ["done"]);
  assert.equal(element!.plays, 2, "the rest of the second pass and the third, no fourth");
});

test("a repeat duration that ends 0.4 ms into a second pass plays that pass, from the range start (#6016)", async () => {
  const player = await harness(
    'playAudio(file: "tone.wav", repeat: 1001 ms)\nsay "after", instant\nexit',
  );
  player.start();
  const [element] = player.elements;
  element!.metadata(1.0006);
  player.tick(1001, 1.0006);
  assert.deepEqual(element!.seeks, [0], "the second pass starts at the range start");
  assert.deepEqual(player.texts(), []);
  player.tick(100);
  assert.deepEqual(player.texts(), ["after"]);
});

test("a landing at the range end, within the allowance, has no pass left to play: it fails before playing (#6016)", async () => {
  const player = await harness(
    'playAudio(file: "clip.wav", startAt: 980 ms, endAt: 1 s)\nsay "after", instant\nexit',
  );
  player.start();
  const [element] = player.elements;
  element!.landingOffsetS = 0.03;
  element!.metadata(2);
  assert.equal(element!.plays, 0);
  assert.equal(failures(player), 1);
  assert.deepEqual(player.texts(), ["after"]);
});

// The end of a source (#6016; final review 90868, finding 1): where the pass ends, by the duration the browser reads
// after the load (the same, 20 ms off within the landing allowance, 50 ms off beyond it), by the place the pass was
// asked from. Each answer is written before the rows run: a source that ends more than the allowance before the range
// end fails once; every other row plays its two passes, each once.
const PASS_ENDS = { "at the source's end": "", "at an authored end before it": ", endAt: 1500 ms" };
const READ_DURATIONS = {
  "the same": 0,
  "20 ms shorter": -0.02,
  "20 ms longer": 0.02,
  "50 ms shorter": -0.05,
  "50 ms longer": 0.05,
};
const passFails = (end: string, read: string) =>
  end === "at the source's end" && read === "50 ms shorter";
/** A 2 s chime played twice up to `end`, its pass asked from each place; `read` changes its duration after the load. */
const PASS_CALLERS: Record<
  string,
  (end: string, read: (element: Element) => void) => Promise<Awaited<ReturnType<typeof harness>>>
> = {
  "a first play": async (end, read) => {
    const player = await harness(
      `playAudio(file: "chime.mp3"${end}, repeat: 2 times)\nsay "after", instant\nexit`,
    );
    player.start();
    player.elements[0]!.metadata(2);
    read(player.elements[0]!);
    return player;
  },
  "a Continue": async (end, read) => {
    const source = `playAudio(file: "chime.mp3"${end}, repeat: 2 times)\nsay "after", instant\nexit`;
    const original = await harness(source);
    original.start();
    original.elements[0]!.metadata(2);
    original.tick(1000);
    const player = await harness(source);
    player.replace(restoredFrom(original.held, createPlayerRuntimeRestorePoint(original.session)));
    player.elements[0]!.metadata(2);
    read(player.elements[0]!);
    return player;
  },
  "a jump": async (end, read) => {
    const player = await harness(
      `playAudio(file: "chime.mp3"${end}, repeat: 2 times)\nsay "after", instant\nexit`,
    );
    player.start();
    player.elements[0]!.metadata(2);
    player.tick(100);
    player.jump(600);
    read(player.elements[0]!);
    return player;
  },
  "a wrap": async (end, read) => {
    const player = await harness(
      `playAudio(file: "chime.mp3"${end}, repeat: 2 times)\nsay "after", instant\nexit`,
    );
    player.start();
    player.elements[0]!.metadata(2);
    player.tick(2100);
    assert.deepEqual(player.elements[0]!.seeks, [0], "the second pass begun");
    read(player.elements[0]!);
    return player;
  },
};

test("every combination of a pass's end, the duration read after the load and the place the pass was asked from has its row (#6016)", () => {
  assert.equal(
    Object.keys(PASS_ENDS).length *
      Object.keys(READ_DURATIONS).length *
      Object.keys(PASS_CALLERS).length,
    40,
  );
});

for (const [caller, ask] of Object.entries(PASS_CALLERS))
  for (const [end, endAt] of Object.entries(PASS_ENDS))
    for (const [read, deltaS] of Object.entries(READ_DURATIONS))
      test(`${caller}, a pass ${end}, its source read ${read}: ${passFails(end, read) ? "fails once" : "plays both passes, each once"} (#6016)`, async () => {
        const player = await ask(endAt, (element) => (element.duration = 2 + deltaS));
        const [element] = player.elements;
        for (let second = 0; second < 5; second++) player.tick(1000);
        const fails = passFails(end, read);
        assert.equal(failures(player), fails ? 1 : 0, "failures");
        assert.equal(
          element!.seeks.filter((seek) => seek === 0).length,
          fails && caller !== "a wrap" ? 0 : 1,
          "the passes begun at the range start",
        );
        // The first pass ends at its exact progress, the second at twice that, each pass played once.
        const passMs = end === "at the source's end" ? 2000 : 1500;
        const reported = player.reports.map((report) => report.progressMs);
        // A failing first pass reports no end.
        assert.equal(
          reported.includes(passMs),
          !fails || caller === "a wrap",
          "the first pass's end",
        );
        assert.equal(reported.includes(2 * passMs), !fails, "the second pass's end");
        assert.equal(
          element!.plays,
          { "a first play": 2, "a Continue": 2, "a jump": 3, "a wrap": 2 }[caller]! -
            (fails && caller !== "a wrap" ? 1 : 0),
          "play() calls",
        );
        assert.deepEqual(player.texts(), ["after"]);
      });

test("without seekable ranges a sound plays from the start it stands at (#6016)", async () => {
  const atStart = await harness('playAudio "music.mp3"\nsay "after", instant\nexit');
  atStart.start();
  atStart.elements[0]!.seekableRanges = [];
  atStart.elements[0]!.metadata(1);
  assert.equal(atStart.elements[0]!.paused, false, "a new sound needs no seek to play from 0");
  atStart.tick(1000);
  assert.deepEqual(atStart.texts(), ["after"]);
  assert.equal(failures(atStart), 0);
});

test("a jump while a seek is under way keeps the element paused, drops that landing and seeks to the latest playhead once it completed (#6016)", async () => {
  const player = await harness('playAudio async "music.mp3"\nwait 30 s\nexit');
  player.start();
  const [element] = player.elements;
  element!.metadata(30);
  player.tick(100);
  await settle();
  element!.deferSeeked = true;
  player.jump(4000);
  player.jump(8000);
  assert.deepEqual(element!.seeks, [4], "one seek at a time");
  element!.completeSeek();
  assert.equal(element!.paused, true, "the earlier landing plays nothing");
  assert.equal(element!.seeks.length, 2, "the latest playhead's seek");
  const latest = element!.seeks[1]!;
  element!.completeSeek();
  assert.equal(element!.paused, false);
  assert.equal(element!.position, latest);
  assert.equal(failures(player), 0);
});

test("a source that ends before the range end it loaded with fails once, after the progress it played, and the script goes on (#6016)", async () => {
  const player = await harness('playAudio "music.mp3"\nsay "after", instant\nexit');
  player.start();
  const [element] = player.elements;
  element!.metadata(2);
  // The browser finds the source shorter than its metadata said.
  element!.duration = 1.5;
  player.tick(1600);
  assert.equal(element!.playsAtEnd, 0);
  assert.equal(failures(player), 1);
  assert.deepEqual(player.phases, ["load", "playback"]);
  assert.deepEqual(player.texts(), ["after"]);
});

for (const form of ["after its seek", "where its element already stands"] as const)
  test(`a sound continued at 1.5 s from a source now 1.5 s long, ${form}, plays nothing and fails once (#6016)`, async () => {
    const { element, player } = await restoredAtOneAndAHalf((element) => {
      if (form === "where its element already stands") element.position = 1.5;
    }, 1.5);
    assert.equal(element.plays, 0);
    assert.equal(failures(player), 1);
    assert.deepEqual(player.phases, ["playback"]);
  });

test("an update that still shows a sound running after its element reached the source's end measures it there instead of playing it again (#6016)", async () => {
  const player = await harness('playAudio async "clip.mp3"\nwait 5 s\nsay "after", instant\nexit');
  player.start();
  const [element] = player.elements;
  element!.metadata(1);
  await settle();
  player.tick(950);
  // The browser plays the rest and ends before the next observation; a reply published meanwhile shows it running.
  element!.advance(0.05);
  assert.equal(element!.ended, true);
  player.update(player.session);
  assert.equal(element!.playsAtEnd, 0, "no play() at the source's end");
  player.tick(5000, 0);
  assert.equal(failures(player), 0);
  assert.deepEqual(player.texts(), ["after"]);
});

test("a source that ended at its full length while the browser reads its position a little short plays its next pass, with no failure (#6016)", async () => {
  const player = await harness(
    'playAudio(file: "tone.wav", repeat: 2 times)\nsay "after", instant\nexit',
  );
  player.start();
  const [element] = player.elements;
  element!.metadata(1.0006);
  await settle();
  element!.advance(1.0006);
  // Its duration unchanged, the browser reads the end position short of it (Mozilla's bug 1839576).
  element!.position = 1;
  player.tick(1001, 0);
  assert.deepEqual(element!.seeks, [0], "the second pass starts at the range start");
  assert.equal(failures(player), 0);
  player.tick(1100);
  assert.deepEqual(player.texts(), ["after"]);
});

test("a repeated range whose start is the position a browser reads at the source's end seeks there again and plays its second pass (#6016)", async () => {
  const player = await harness(
    'playAudio(file: "tone.wav", startAt: 1 s, repeat: 2 times)\nsay "after", instant\nexit',
  );
  player.start();
  const [element] = player.elements;
  element!.metadata(1.0006);
  await settle();
  // The browser reads its end position short of the duration, at the range start (Mozilla's bug 1839576).
  element!.endReadShortS = 0.0006;
  element!.advance(0.001);
  assert.deepEqual(element!.seeks, [1, 1], "the second pass is sought, not taken as already there");
  assert.equal(player.observationRequests, 0, "the device started the second pass itself");
  assert.equal(element!.paused, false);
  assert.deepEqual(player.texts(), [], "the second pass plays before the script goes on");
  player.tick(10);
  assert.equal(failures(player), 0);
  assert.deepEqual(player.texts(), ["after"]);
});

test("a seek that lands at the source's end, its position read short at the target, plays nothing and fails once (#6016)", async () => {
  const player = await harness(
    'playAudio(file: "tone.wav", startAt: 1 s, repeat: 3 times)\nsay "after", instant\nexit',
  );
  player.start();
  const [element] = player.elements;
  element!.landingOffsetS = 0.001;
  element!.endReadShortS = 0.0006;
  element!.metadata(1.0006);
  assert.equal(element!.ended, true);
  assert.equal(element!.plays, 0);
  assert.equal(failures(player), 1);
  assert.deepEqual(player.texts(), ["after"]);
});

test("overlapping instances of one file each play out once", async () => {
  const player = await harness(
    [
      'playAudio async "swat.wav"',
      "wait 400 ms",
      'playAudio async "swat.wav"',
      "wait 2 s",
      'say "after", instant',
      "exit",
    ].join("\n"),
  );
  player.start();
  const [first] = player.elements;
  first!.metadata(0.7);
  player.tick(100, 0);
  player.tick(300);
  const second = player.elements[1]!;
  assert.notEqual(second, first, "each instance has its own element");
  second.metadata(0.7);
  player.tick(200);
  assert.equal(first!.paused, false, "the second instance does not stop the first");
  assert.equal(second.paused, false);
  player.tick(200);
  // The first instance reached its end: it releases its element instead of replaying as another pass.
  assert.equal(first!.src, "");
  assert.equal(first!.plays, 1);
  assert.equal(second.paused, false);
  player.tick(2000);
  assert.deepEqual(player.texts(), ["after"]);
  assert.equal(second.plays, 1);
  assert.equal(second.src, "");
});

test("measured progress whose steps sum a rounding error short of the range end does not replay the range", async () => {
  const player = await harness('playAudio "tone.wav"\nsay "after", instant\nexit');
  player.start();
  const [element] = player.elements;
  element!.metadata(1);
  // Browser-like positions whose summed steps reach the end as 999.9999999999999 ms.
  for (const played of [0.042796, 0.067988, 0.07439, 0.066488, 0.071681]) player.tick(100, played);
  player.tick(700);
  assert.deepEqual(player.texts(), ["after"]);
  assert.equal(
    element!.src,
    "",
    "the ended instance released its element instead of starting another pass",
  );
});

test("refused playback of a 1 ms repeat duration still waits for a retry", async () => {
  const player = await harness(
    'playAudio(file: "tone.wav", repeat: 1 ms) {\n  finish {\n    say "finish", instant\n  }\n}\nsay "after", instant\nexit',
  );
  player.start();
  const [element] = player.elements;
  element!.refuse = true;
  element!.metadata(1);
  await settle();
  player.tick(100, 0);
  assert.deepEqual(player.texts(), [], "unplayed audio must not complete");
  assert.equal(player.blocked, true);
  element!.refuse = false;
  player.device.retryBlocked();
  await settle();
  player.tick(100);
  assert.deepEqual(player.texts(), ["finish", "after"]);
});

test("a stall reports unchanged progress, so a nearby cue waits for actual playback", async () => {
  const player = await harness(
    [
      'let music = playAudio async "music.mp3" {',
      "  at 1 s {",
      '    say "cue", instant',
      "  }",
      "}",
      "wait 30 s",
      "exit",
    ].join("\n"),
  );
  player.start();
  player.elements[0]!.metadata(10);
  player.tick(900);
  player.tick(5000, 0);
  assert.deepEqual(player.device.sample(), [{ mediaId: 1, segment: 1, progressMs: 900 }]);
  assert.deepEqual(player.texts(), [], "the cue must not run during the stall");
  player.tick(200);
  assert.deepEqual(player.texts(), ["cue"]);
});

test("an element error after loading reports one playback failure, invents no progress, and ends a blocking play (#2113)", async () => {
  const player = await harness('playAudio "music.mp3"\nsay "after"\nexit');
  player.start();
  const [element] = player.elements;
  element!.metadata(10);
  player.tick(500);
  assert.deepEqual(player.device.sample(), [{ mediaId: 1, segment: 1, progressMs: 500 }]);
  element!.emit("error");
  element!.emit("ended");
  element!.emit("error");
  assert.equal(element!.paused, true);
  assert.deepEqual(
    player.loads.map(([, report]) => report),
    [
      { kind: "loaded", durationMs: 10_000 },
      { kind: "failed", message: "The Playroom could not play this media source." },
    ],
  );
  assert.deepEqual(player.phases, ["load", "playback"]);
  // The runtime stopped the media: reconciliation released it, and the script went on.
  assert.deepEqual(player.device.sample(), []);
  assert.deepEqual(player.texts(), ["after"]);
});

test("restored media that was loaded already reports an element error as a playback failure, once", async () => {
  const source = 'playAudio "music.mp3"\nsay "after"\nexit';
  const original = await harness(source);
  original.start();
  original.elements[0]!.metadata(10);
  original.tick(1000);
  const player = await harness(source);
  player.replace(restoredFrom(original.held, createPlayerRuntimeRestorePoint(original.session)));
  const [element] = player.elements;
  element!.metadata(10);
  assert.equal(player.loads.length, 0, "restored media is already loaded");
  element!.emit("error");
  element!.emit("error");
  assert.deepEqual(
    player.loads.map(([, report]) => report),
    [{ kind: "failed", message: "The Playroom could not play this media source." }],
  );
  assert.deepEqual(player.phases, ["playback"]);
  assert.deepEqual(player.texts(), ["after"]);
});

test("an element error between the loaded report and its publication is still reported, once", async () => {
  const player = await harness('playAudio "music.mp3"\nsay "after"\nexit');
  player.start();
  const [element] = player.elements;
  // The loaded report is sent, but the error comes before its publication reaches the device.
  const { device } = player;
  const reconcile = device.reconcile.bind(device);
  const deferred: Array<Parameters<typeof reconcile>[0]> = [];
  device.reconcile = (media) => void deferred.push(media);
  element!.metadata(10);
  // Twice, before either publication: the device's own flag keeps it to one report.
  element!.emit("error");
  element!.emit("error");
  device.reconcile = reconcile;
  for (const media of deferred) reconcile(media);
  assert.deepEqual(
    player.loads.map(([, report]) => report.kind),
    ["loaded", "failed"],
  );
  assert.deepEqual(player.texts(), ["after"]);
});

test("a media error clears the refused-playback state it can no longer retry", async () => {
  const player = await harness('let music = playAudio async "music.mp3"\nwait 30 s\nexit');
  player.start();
  const [element] = player.elements;
  element!.refuse = true;
  element!.metadata(10);
  await settle();
  assert.equal(player.blocked, true);
  element!.emit("error");
  assert.equal(player.blocked, false);
});

test("a retry never plays audio the script has paused", async () => {
  const player = await harness(
    'let music = playAudio async "music.mp3"\nwait 0.1 s\nmusic.pause()\nwait 10 s\nexit',
  );
  player.start();
  const [element] = player.elements;
  element!.refuse = true;
  element!.metadata(10);
  await settle();
  assert.equal(player.blocked, true);
  player.tick(200, 0);
  assert.equal(playerRuntimeMedia(player.session.state).media[0]?.state, "paused");
  assert.equal(player.blocked, false, "paused media is not refused playback");
  element!.refuse = false;
  const plays = element!.plays;
  player.device.retryBlocked();
  await settle();
  assert.equal(element!.plays, plays, "a retry must not even briefly start paused media");
  assert.equal(element!.paused, true);
});

/** A queue whose deliveries the test answers one by one: each records what it was offered and waits for `finish`. */
function gatedQueue() {
  const deliveries: {
    readonly reports: readonly (readonly [number, MediaLoadReport])[];
    readonly observe: boolean;
    readonly acknowledge: (mediaId: number) => void;
    readonly finish: (error?: Error) => void;
  }[] = [];
  let changes = 0;
  const failures: unknown[] = [];
  const queue = new MediaLoadQueue(
    (reports, observe, acknowledge) =>
      new Promise<void>((resolve, reject) =>
        deliveries.push({
          reports,
          observe,
          acknowledge,
          finish: (error) => (error === undefined ? resolve() : reject(error)),
        }),
      ),
    () => changes++,
    (error) => failures.push(error),
  );
  return { queue, deliveries, changes: () => changes, failures };
}
const LOADED = { kind: "loaded", durationMs: 1000 } as const;
const FAILED = { kind: "failed", message: "no" } as const;

test("the load queue offers new reports in order after an observation, and keeps what was not acknowledged", async () => {
  const { queue, deliveries, changes } = gatedQueue();
  queue.add(7, LOADED);
  queue.add(3, FAILED);
  await settle();
  assert.equal(deliveries.length, 1, "one delivery for the reports of one task");
  assert.deepEqual(
    deliveries[0]!.reports.map(([mediaId]) => mediaId),
    [7, 3],
  );
  assert.equal(deliveries[0]!.observe, true);
  // 7 cannot be taken yet (`executionPending`); 3 is.
  deliveries[0]!.acknowledge(3);
  deliveries[0]!.finish();
  await settle();
  assert.deepEqual([queue.size, changes()], [1, 1]);
  // A retry, after the session changed, offers 7 again without observing; a delivery's end requests nothing more.
  queue.retry();
  await settle();
  assert.equal(deliveries.length, 2);
  assert.deepEqual([deliveries[1]!.reports, deliveries[1]!.observe], [[[7, LOADED]], false]);
  deliveries[1]!.acknowledge(7);
  deliveries[1]!.finish();
  await settle();
  assert.deepEqual([queue.size, deliveries.length], [0, 2]);
});

test("the load queue runs one delivery at a time and coalesces requests made meanwhile", async () => {
  const { queue, deliveries } = gatedQueue();
  queue.add(1, LOADED);
  await settle();
  // While the first delivery runs: a newer report for 1, a report for 2, and two retries.
  queue.add(1, FAILED);
  queue.add(2, LOADED);
  queue.retry();
  queue.retry();
  await settle();
  assert.equal(deliveries.length, 1);
  // Acknowledging the report it offered keeps the newer one for the same medium.
  deliveries[0]!.acknowledge(1);
  deliveries[0]!.finish();
  await settle();
  assert.equal(deliveries.length, 2, "one more delivery for everything requested meanwhile");
  assert.deepEqual(deliveries[1]!.reports, [
    [1, FAILED],
    [2, LOADED],
  ]);
  assert.equal(deliveries[1]!.observe, true, "new reports arrived, so it observes");
});

test("a report added as a delivery ends is offered only after an observation, also by the delivery that follows", async () => {
  const { queue, deliveries } = gatedQueue();
  queue.add(1, LOADED);
  queue.add(3, LOADED);
  await settle();
  deliveries[0]!.acknowledge(1);
  // A retry while 3 waits; then, as the delivery ends, a new report, whose own request comes only after a microtask.
  queue.retry();
  deliveries[0]!.finish();
  queue.add(2, LOADED);
  await settle();
  assert.deepEqual(
    deliveries[1]!.reports.map(([mediaId]) => mediaId),
    [3, 2],
  );
  assert.equal(deliveries[1]!.observe, true, "2 is new, so the delivery observes first");
});

test("a cleared load queue keeps nothing a delivery under way acknowledges after the clear", async () => {
  const { queue, deliveries } = gatedQueue();
  queue.add(1, LOADED);
  await settle();
  queue.clear();
  queue.add(1, LOADED);
  deliveries[0]!.acknowledge(1);
  deliveries[0]!.finish();
  await settle();
  // The report added after the clear is another one, still queued and offered next.
  assert.equal(queue.size, 1);
  assert.equal(deliveries.length, 2);
});

test("a delivery that ends with an error keeps the acknowledgements it made", async () => {
  const { queue, deliveries, failures } = gatedQueue();
  queue.add(1, LOADED);
  queue.add(2, LOADED);
  await settle();
  deliveries[0]!.acknowledge(1);
  deliveries[0]!.finish(new Error("refused"));
  await settle();
  assert.equal(queue.size, 1, "1 stays acknowledged, 2 waits");
  assert.equal(failures.length, 1, "the error is not lost");
  queue.retry();
  await settle();
  assert.deepEqual(deliveries[1]!.reports, [[2, LOADED]]);
});

// The Playroom host loop around MediaLoadQueue: observe current time, then deliver; keep pending reports queued.
function queued(initial: PlayerRuntimeSession) {
  let session = initial;
  let now = session.state.observedSessionTimeMs;
  const queue = new MediaLoadQueue(async (reports, observe, acknowledge) => {
    if (observe) {
      const result = observePlayerRuntimeTime(session, now);
      if (result.outcome.kind === "observed") session = result.session;
    }
    for (const [mediaId, report] of reports) {
      const result = reportPlayerRuntimeMediaLoad(session, mediaId, report);
      if (result.outcome.kind === "executionPending") continue;
      if (result.outcome.kind === "accepted") session = result.session;
      acknowledge(mediaId);
    }
  });
  return {
    queue,
    get session() {
      return session;
    },
    at(ms: number) {
      now = ms;
    },
  };
}

test("a load report applies at the current scene time, not the last observation", async () => {
  const host = queued(
    (await generatedStart('playAudio async "bell.mp3"\nwait 50 ms\nsay "after", instant\nexit'))
      .session,
  );
  host.at(75);
  host.queue.add(1, { kind: "loaded", durationMs: 1000 });
  await settle();
  assert.equal(host.queue.size, 0);
  assert.ok(
    playerRuntimeDeadlines(host.session.state).includes(125),
    "the wait starts when loading was reported",
  );
});

test("an execution-pending load report is delivered after the engine ran queued work", async () => {
  const source =
    'timer async 1 s {\n  say "timer", instant\n}\nplayVideo "intro.mp4"\nsay "after", instant\nexit';
  const { held, runner, events } = await generatedRunner(source);
  // A save whose timer expiry is queued but has not run yet.
  runner.observeTime(2000);
  const restored = restoreGeneratedPlayerSession(held.restore(saveOf(runner)), events);
  assert.equal(
    reportPlayerRuntimeMediaLoad(restored, 1, {
      kind: "failed",
      message: VIDEO_UNSUPPORTED_MESSAGE,
    }).outcome.kind,
    "executionPending",
  );
  const host = queued(restored);
  host.at(2000);
  host.queue.add(1, { kind: "failed", message: VIDEO_UNSUPPORTED_MESSAGE });
  await settle();
  assert.equal(host.queue.size, 0);
  const texts = host.session.transcriptEntries.flatMap((entry) =>
    entry.kind === "message" ? [entry.text] : [],
  );
  assert.deepEqual(texts, ["timer", "after"]);
});

test("a released element is reused for the next media without keeping the previous media's listeners", async () => {
  const player = await harness(
    'playAudio "sounds/a.mp3"\nplayAudio "sounds/b.mp3"\nsay "after", instant\nexit',
    undefined,
    { reuse: true },
  );
  player.start();
  const [element] = player.elements;
  element!.metadata(1);
  player.tick(1000);
  // The first media ended; the second took over its element, which a browser may already allow to play.
  assert.equal(player.elements.length, 1);
  assert.equal(element!.src, "asset:sounds/b.mp3");
  for (const type of ["loadedmetadata", "error", "seeked", "ended"])
    assert.equal(element!.listeners.get(type)?.length, 1, type);
  element!.metadata(1);
  assert.deepEqual(
    player.loads.map(([mediaId]) => mediaId),
    [1, 2],
  );
  player.tick(1000);
  assert.deepEqual(player.texts(), ["after"]);
});

test("a late play() result of a released media never pauses the element's next media", async () => {
  const player = await harness('playAudio "sounds/a.mp3"\nexit', undefined, { reuse: true });
  player.start();
  const [element] = player.elements;
  element!.deferPlays = true;
  element!.metadata(5);
  assert.equal(element!.pendingPlays.length, 1);
  // Another session takes over the element while the first play() is still pending.
  player.replace((await generatedStart('playAudio "sounds/b.mp3"\nexit')).session);
  assert.equal(element!.src, "asset:sounds/b.mp3");
  element!.metadata(5);
  element!.pendingPlays[0]!();
  await settle();
  assert.equal(element!.paused, false);
  element!.pendingPlays[1]!();
  await settle();
  assert.equal(element!.paused, false);
});

for (const [stands, put] of [
  // The browser reached the end and paused, before an observation could start the next pass.
  ["at its source's end", (element: Element) => element.advance(1)],
  // As a system's media control pauses it.
  ["paused by the browser", (element: Element) => element.pause()],
] as const)
  test(`a jump that arrives while the element stands ${stands} plays nothing before its landing (#6016)`, async () => {
    const player = await harness(
      'playAudio(file: "music.mp3", repeat: 3 times)\nsay "done", instant\nexit',
    );
    player.start();
    const [element] = player.elements;
    element!.metadata(1);
    await settle();
    put(element!);
    const plays = element!.plays;
    element!.deferSeeked = true;
    player.jump(500);
    assert.deepEqual([element!.plays, element!.paused], [plays, true]);
    element!.completeSeek();
    assert.deepEqual([element!.plays, element!.paused, element!.playsAtEnd], [plays + 1, false, 0]);
  });

test("short of the range end, rounding never reports the pass end early (#6016)", () => {
  // Values where the mapping's last step rounds up to the pass end at a position still before the range end.
  const element = new FakeElement();
  const device = new MediaDevice({
    ...NO_WAITS,
    createElement: () => element,
    resolveSource: (source) => source,
    reportLoad: () => {},
    requestObservation: () => {},
    blockedChanged: () => {},
    startDeadline: () => () => {},
  });
  const passEndMs = 2521.085 + (907 - 339);
  device.reconcile([
    {
      mediaId: 1,
      media: "audio",
      source: "a.mp3",
      state: "running",
      loaded: true,
      volume: 1,
      segment: 1,
      startAtMs: 0,
      endMs: 907,
      reportedProgressMs: 2521.085,
      playheadMs: 339,
      playheadPass: 0,
      firstPassEndProgressMs: passEndMs,
      terminalProgressMs: null,
    },
  ]);
  element.metadata(2);
  assert.equal(element.position, 0.339);
  element.position = 0.9069999999999999;
  const [report] = device.sample();
  assert.ok(report!.progressMs < passEndMs, `${report!.progressMs}`);
});

/** A device over `element` alone, its refused-playback state in `blocked`. */
function deviceOf(element: FakeElement) {
  const state = { blocked: false };
  const device = new MediaDevice({
    ...NO_WAITS,
    createElement: () => element,
    resolveSource: (source) => source,
    reportLoad: () => {},
    requestObservation: () => {},
    blockedChanged: (value) => (state.blocked = value),
    startDeadline: () => () => {},
  });
  return { device, state };
}

/** A loaded 4 s sound that plays from its start, as the runtime projects it. */
const PLAYING = {
  mediaId: 1,
  media: "audio",
  source: "a.mp3",
  state: "running",
  loaded: true,
  volume: 1,
  segment: 1,
  startAtMs: 0,
  endMs: 4000,
  reportedProgressMs: 0,
  playheadMs: 0,
  playheadPass: 0,
  firstPassEndProgressMs: 4000,
  terminalProgressMs: 4000,
} as const;

test("a jump into a segment a cue's seek began counts on from the jump's progress, not from 0 (#6016)", () => {
  const element = new FakeElement();
  const { device } = deviceOf(element);
  device.reconcile([PLAYING]);
  element.metadata(4);
  // The jump passed a seek to 500 ms and 1 s of play after it.
  device.jumped([
    {
      ...PLAYING,
      segment: 2,
      playheadMs: 1500,
      reportedProgressMs: 1000,
      firstPassEndProgressMs: 3500,
      terminalProgressMs: 3500,
    },
  ]);
  assert.equal(element.position, 1.5);
  // A stall at the landing.
  assert.deepEqual(device.sample(), [{ mediaId: 1, segment: 2, progressMs: 1000 }]);
});

test("a jump to a held state withdraws the refused-playback retry at once, before its seek completes (#6016)", async () => {
  const element = new FakeElement();
  element.refuse = true;
  const { device, state } = deviceOf(element);
  device.reconcile([PLAYING]);
  element.metadata(4);
  await settle();
  assert.equal(state.blocked, true);
  element.deferSeeked = true;
  // A jump to a Debug statement stop: the session holds, its sound paused at the jump's playhead.
  device.jumped([{ ...PLAYING, state: "paused", playheadMs: 2000, reportedProgressMs: 2000 }]);
  assert.equal(element.seeking, true);
  assert.deepEqual({ host: state.blocked, device: device.blocked }, { host: false, device: false });
  element.completeSeek();
  assert.deepEqual({ host: state.blocked, device: device.blocked }, { host: false, device: false });
});

const NOT_LOADED = { kind: "failed", message: "The Playroom could not load this media source." };
const NOT_PLAYED = { kind: "failed", message: "The Playroom could not play this media source." };

test("a sound that never comes is given up after ten seconds; its next play fails at once, and once it has rested it is asked for anew (#8567)", async () => {
  const play = 'playAudio async "a.mp3"\nsay "on", instant\nwait 1 s\n';
  const player = await harness(`${play}${play}${play}exit`);
  player.start();
  player.seconds(9);
  assert.deepEqual([player.loads, player.texts()], [[], []]);
  player.seconds(1);
  assert.deepEqual([player.loads, player.texts()], [[[1, NOT_LOADED]], ["on"]]);
  player.tick(1000);
  assert.deepEqual(
    [player.loads[1], player.elements.length, player.texts()],
    [[2, NOT_LOADED], 1, ["on", "on"]],
  );
  player.expireDeadlines();
  player.tick(1000);
  player.elements.at(-1)!.metadata(3);
  assert.deepEqual([player.elements.at(-1)!.plays, player.texts()], [1, ["on", "on", "on"]]);
});

test("a sound the script waits for is given up ten seconds after it last played on (#8567)", async () => {
  const player = await harness('playAudio "a.mp3"\nsay "after", instant\nexit');
  player.start();
  player.elements[0]!.metadata(60);
  player.seconds(9);
  // The runtime need not ask for progress while a sound plays on.
  player.elements[0]!.advance(0.5);
  // The second in which it played on, and nine more.
  player.seconds(10);
  assert.deepEqual([player.loads.length, player.texts()], [1, []]);
  player.seconds(1);
  assert.deepEqual([player.loads[1], player.texts()], [[1, NOT_PLAYED], ["after"]]);
});

test("a sound that nobody waits for, or that the browser refuses to start, is not given up (#8567)", async () => {
  for (const [source, refuse] of [
    ['playAudio async "a.mp3"\nwait 60 s\nexit', false],
    ['playAudio "a.mp3"\nexit', true],
  ] as const) {
    const player = await harness(source);
    player.start();
    player.elements[0]!.refuse = refuse;
    player.elements[0]!.metadata(3);
    await settle();
    // An observation reconciles, which would begin a count.
    player.tick(100, 0);
    player.seconds(30);
    assert.equal(player.loads.length, 1, source);
  }
});

test("a retry of refused playback gives the sound ten fresh seconds, also where the browser leaves it unanswered (#8567)", async () => {
  const player = await harness('playAudio "a.mp3"\nexit');
  player.start();
  const [element] = player.elements;
  player.seconds(6);
  element!.refuse = true;
  element!.metadata(3);
  await settle();
  player.device.retryBlocked();
  player.seconds(6);
  await settle();
  assert.equal(player.blocked, true);
  element!.refuse = false;
  element!.deferPlays = true;
  player.device.retryBlocked();
  player.seconds(9);
  assert.equal(player.loads.length, 1);
  player.seconds(1);
  assert.deepEqual(player.loads[1], [1, NOT_PLAYED]);
});

test("a missing file is given up as it fails, and one the host has is loaded once more first (#8191)", async () => {
  const source = 'playAudio "a.mp3"\nsay "after", instant\nexit';
  for (const hasFile of [false, true]) {
    const player = await harness(source, undefined, { hasFile });
    player.start();
    const [element] = player.elements;
    if (hasFile) {
      element!.emit("error");
      element!.src = "";
      await settle();
      assert.deepEqual([element!.src, player.texts()], ["asset:a.mp3", []]);
    }
    element!.emit("error");
    await settle();
    assert.deepEqual([player.loads, player.texts()], [[[1, NOT_LOADED]], ["after"]]);
  }
});

test("a short sound that repeats is not given up when it stands at its start at every second (#8567)", async () => {
  const player = await harness('playAudio(file: "tick.mp3", repeat: 200 times)\nexit');
  player.start();
  const [element] = player.elements;
  element!.metadata(0.1);
  for (let second = 0; second < 12; second++) {
    player.tick(100);
    assert.equal(element!.position, 0);
    player.seconds(1);
  }
  assert.equal(player.loads.length, 1);
});

test("a sound the network lost is asked for again within the same ten seconds, and after one given up only once a sound has loaded (#8191)", async () => {
  const names = ["a", "b", "c", "d"];
  const player = await harness(
    names.map((name) => `playAudio "${name}.mp3"\nsay "${name}", instant\n`).join("") + "exit",
    undefined,
    { hasFile: null },
  );
  player.start();
  const last = () => player.elements.at(-1)!;
  const lost = async () => {
    last().emit("error");
    await settle();
    last().src = "";
  };
  await lost();
  player.seconds(6);
  player.askAgain();
  assert.equal(last().src, "asset:a.mp3");
  await lost();
  player.seconds(3);
  assert.deepEqual(player.texts(), []);
  player.seconds(1);
  assert.deepEqual(player.texts(), ["a"]);
  await lost();
  assert.deepEqual(player.texts(), ["a", "b"]);
  last().metadata(1);
  player.tick(1000);
  assert.deepEqual(player.texts(), ["a", "b", "c"]);
  await lost();
  player.askAgain();
  assert.deepEqual([last().src, player.texts()], ["asset:d.mp3", ["a", "b", "c"]]);
});
