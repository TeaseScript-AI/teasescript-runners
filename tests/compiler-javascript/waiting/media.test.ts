import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import baseTest from "node:test";

import { compileProject } from "../../../src/compiler.js";
import type { InstructionPlan } from "../../../src/plan/model.js";
import { waitingFixture } from "../../helpers/generated-waiting/waiting-side.js";
import { closing, type Expected, exit, fault, says, stack, warning } from "../played.js";
import { type Way, wrongRow } from "./played-rows.js";
import { skipping } from "../../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

// The stage's plays of audio and video and `stopAudio` (V30 §22), played on generated code by a host that reports each
// medium loaded with 10 s once it plays (`played-rows.ts`), plays it in scene time from then, reports its progress at
// each observation and observes a wait on it where it ends.

const MODULES = "tests/helpers/generated-waiting/modules";

/** What a medium's request shows of it, as played (V30 §22): its source, range, volume and repeat, from its start. */
interface Played {
  readonly media?: "audio" | "video";
  readonly startAtMs?: number;
  readonly endAtMs?: number;
  readonly volume?: number;
  readonly repeat?: string;
}

const ONCE = '{"kind":"once"}';
const ALWAYS = '{"kind":"indefinite"}';
/** `repeat: 60 s`: a minute of active playback. */
const MINUTE = '{"kind":"budget","milliseconds":60000}';

/** A medium's request. */
const requested = (source: string, played: Played = {}): string => {
  const { media = "audio", startAtMs = 0, endAtMs, volume = 1, repeat = ONCE } = played;
  return `request media media(media="${media}" source="${source}" state="running" startAtMs=${startAtMs}${endAtMs === undefined ? "" : ` endAtMs=${endAtMs}`} volume=${volume} repeat=${repeat} cues=[] positionMs=${startAtMs} elapsedMs=0)`;
};

/** A medium's line: its source, state, volume, position, duration (`null` until loaded) and elapsed playback. */
const medium = (
  source: string,
  state: string,
  volume: number,
  positionMs: number,
  durationMs: number | null,
  elapsedMs: number,
): string => `media "${source}" ${state} ${volume} ${positionMs} ${durationMs} ${elapsedMs}`;

const LOAD = 'load {"kind":"loaded","durationMs":10000}';

/**
 * An async play: its request, its wait until the host reports it loaded, and its report (V30 §22); `within`, the
 * operation's lines between its wait and its medium's, and `settled`, those of settled media after it.
 */
const asyncPlay = (
  source: string,
  played: Played = {},
  within: readonly Expected[] = [],
  settled: readonly Expected[] = [],
): Expected[] => {
  const { volume = 1, startAtMs = 0 } = played;
  return [
    requested(source, played),
    'request mediaPlayback until="loaded"',
    ...within,
    medium(source, "running", volume, startAtMs, null, 0),
    ...settled,
    LOAD,
    'completed mediaPlayback completed outcome="loaded"',
    medium(source, "running", volume, startAtMs, 10000, 0),
  ];
};

/** A blocking play's request, its wait until it ends, and its load: the observation at its end is the row's. */
const blockingPlay = (source: string, within: readonly Expected[] = []): Expected[] => [
  requested(source),
  'request mediaPlayback until="ended"',
  ...within,
  medium(source, "running", 1, 0, null, 0),
  LOAD,
  medium(source, "running", 1, 0, 10000, 0),
];

/** An observation at `nowMs`, with each medium's progress the host reports. */
const observed = (nowMs: number, ...progress: readonly (readonly [string, number])[]): string =>
  `observe ${nowMs}${progress.length === 0 ? "" : ` progress=${JSON.stringify(progress)}`}`;

/** The end of a blocking play: its medium finishes and its wait ends with it. */
const FINISHED = [
  "completed media finished",
  'completed mediaPlayback completed outcome="finished"',
];

/** A paced say's reading time until `deadlineMs`, its request and its end; a `wait`'s. */
const pacing = (deadlineMs: number) =>
  `request chatPacingGate deadlineMs=${deadlineMs} skippable=true`;
const paced = (deadlineMs: number) => `completed chatPacingGate completed deadlineMs=${deadlineMs}`;
const delayed = (deadlineMs: number) => `request delay deadlineMs=${deadlineMs} display="hidden"`;
const waitedOut = (deadlineMs: number) => `completed delay completed deadlineMs=${deadlineMs}`;

/**
 * Each media fixture's lines. A paced say waits 1,500 ms and the larger of 300 ms a word and 30 ms a character
 * (`docs/runtime/INTERACTIONS.md`, "Smart-autoplay session settings"); a handle says its file and state (V30 "Lists in
 * text"); `exit` stops every medium (V30 §22).
 */
const FIXTURES: readonly (readonly [fixture: string, lines: readonly Expected[]])[] = [
  // Two passes of 1 s to 4 s end after 6 s of playback; the blocking bell after its 10 s. A `null` file plays nothing
  // and warns (TSW011): RECORDED, it is a medium of source `""` stopped at once, which its handle reads, as the runtime
  // makes it (`docs/runtime/TIME-AND-MEDIA.md` says only that it plays nothing and creates no wait). A new video stops
  // the one before.
  [
    "media-start",
    [
      ...asyncPlay("music.mp3", {
        startAtMs: 1000,
        endAtMs: 4000,
        volume: 0.5,
        repeat: '{"kind":"count","passes":2}',
      }),
      ...says("running", "10 seconds"),
      ...blockingPlay("bell.mp3"),
      observed(10000, ["music.mp3", 6000], ["bell.mp3", 10000]),
      "completed media finished",
      ...FINISHED,
      'media "bell.mp3" gone',
      medium("music.mp3", "finished", 0.5, 4000, 10000, 6000),
      requested(""),
      warning("TSW011", "playAudio async null"),
      "completed media stopped",
      ...says("null"),
      ...asyncPlay(
        "film.mp4",
        { media: "video", repeat: ALWAYS },
        [],
        [medium("", "stopped", 1, 0, null, 0)],
      ),
      "completed media stopped",
      requested("next.mp4", { media: "video" }),
      'request mediaPlayback until="loaded"',
      medium("next.mp4", "running", 1, 0, null, 0),
      medium("film.mp4", "stopped", 1, 0, 10000, 0),
      LOAD,
      'completed mediaPlayback completed outcome="loaded"',
      medium("next.mp4", "running", 1, 0, 10000, 0),
      ...says('<media "film.mp4", stopped>', '<media "next.mp4", playing at 0 seconds>'),
      exit("exit"),
      medium("next.mp4", "stopped", 1, 0, 10000, 0),
    ],
  ],
  // A pause and a seek start new segments; a second `pause()` and `stop()` do nothing, and a store to a stopped
  // medium's volume warns (TSW010); `remaining = 0 s` ends the pass (V30 "Media handles"). RECORDED: the warning
  // stands at the volume the store names, which V30 does not state.
  [
    "media-controls",
    [
      ...asyncPlay("music.mp3", { repeat: ALWAYS }),
      delayed(2000),
      observed(2000, ["music.mp3", 2000]),
      waitedOut(2000),
      ...says("2 seconds"),
      delayed(3000),
      medium("music.mp3", "running", 0.25, 7000, 10000, 2000),
      observed(3000, ["music.mp3", 1000]),
      waitedOut(3000),
      ...says('<media "music.mp3", playing at 8 seconds>'),
      "completed media stopped",
      warning("TSW010", "«music.volume» = 1"),
      ...says("stopped", "0 seconds"),
      exit("exit"),
      medium("music.mp3", "stopped", 0.25, 0, 10000, 3000),
    ],
  ],
  // The short medium finishes at its 10 s, the paused one makes no progress; `stopAudio` stops the audio, in the order
  // started, and leaves the video, which `showImage` stops.
  [
    "media-stop",
    [
      ...asyncPlay("a.mp3", { repeat: ALWAYS }),
      ...asyncPlay("b.mp3", { repeat: ALWAYS }),
      ...asyncPlay("short.mp3"),
      ...asyncPlay("film.mp4", { media: "video", repeat: ALWAYS }),
      delayed(20000),
      medium("b.mp3", "paused", 1, 0, 10000, 0),
      observed(20000, ["a.mp3", 20000], ["short.mp3", 10000], ["film.mp4", 20000]),
      "completed media finished",
      waitedOut(20000),
      // Two passes of the repeating audio and video, 10 s each, are over.
      medium("a.mp3", "running", 1, 0, 10000, 20000),
      medium("film.mp4", "running", 1, 0, 10000, 20000),
      medium("short.mp3", "finished", 1, 10000, 10000, 10000),
      "completed media stopped",
      "completed media stopped",
      ...says("stopped stopped finished running"),
      pacing(22700),
      medium("a.mp3", "stopped", 1, 0, 10000, 20000),
      medium("b.mp3", "stopped", 1, 0, 10000, 0),
      observed(22700, ["film.mp4", 22700]),
      paced(22700),
      "completed media stopped",
      ...says("stopped"),
      pacing(24500),
      'stage "room.png"',
      medium("film.mp4", "stopped", 1, 2700, 10000, 22700),
      observed(24500),
      paced(24500),
      exit("exit"),
    ],
  ],
  // `music.duration` is 10 s, so the start is 10 s before the file's start, a duration it cannot use: TSR050 at the
  // argument (V30 §22).
  [
    "media-fault",
    [
      ...asyncPlay("music.mp3"),
      ...says("running"),
      pacing(1800),
      observed(1800, ["music.mp3", 1800]),
      paced(1800),
      fault("TSR050", "argument", "startAt: «late»"),
    ],
  ],
];

const FRESH = { seed: 7, globals: {} };

/** The warnings a fixture's compile gives: a media handle's property, known only when the script runs (V30 §22). */
const WARNINGS: Readonly<Record<string, readonly string[]>> = {
  "media-start": ["TSV043", "TSV043"],
  "media-controls": Array<string>(5).fill("TSV043"),
  "media-stop": [],
};

/** `source` compiled with the host global `h`. */
function compiled(source: string): InstructionPlan {
  const result = compileProject([{ path: "main.tease", source }], { globals: ["h"] });
  assert.deepEqual(
    result.diagnostics.filter((diagnostic) => diagnostic.severity === "error"),
    [],
    source,
  );
  return result.plan!;
}

test("plays and stopAudio in a top sequence play as their lines say on the chain, restored at each stop or not", async () => {
  const wrong: string[] = [];
  for (const [name, lines] of FIXTURES) {
    const { plan } = await waitingFixture(name, WARNINGS[name]);
    const message = await wrongRow({
      files: readFileSync(`${MODULES}/${name}.tease`, "utf8"),
      plan,
      fresh: FRESH,
      lines,
      ways: ["-", "R"],
    });
    if (message !== null) wrong.push(`${name}: ${message}`);
  }
  // A play in an author function's region, restored at its own stop, its handle returned and stopped by the caller.
  const inFunction =
    'function f {\n  return playAudio(file: "a.mp3", async: true, repeat: 60 s)\n}\nlet m = f()\nsay "${m.state}", instant\nm.stop()\nsay "${m.state}", instant\nexit';
  assert.ok(
    compiled(inFunction).instructions.some(
      (instruction) =>
        instruction.kind === "playMedia" && instruction.destinationTemporary !== null,
    ),
  );
  const inFunctionLines = [
    ...asyncPlay("a.mp3", { repeat: MINUTE }, [stack(["f", "f()"])]),
    ...says("running"),
    "completed media stopped",
    ...says("stopped"),
    closing(),
    "stack",
    medium("a.mp3", "stopped", 1, 0, 10000, 0),
  ];
  // A `stopAudio` inside an `if` that the host's `h` takes.
  const stopped =
    'let a = playAudio async repeat "a.mp3"\nif h {\n  stopAudio\n}\nsay "${a.state}"\nexit';
  const stoppedLines = [
    ...asyncPlay("a.mp3", { repeat: ALWAYS }),
    "completed media stopped",
    ...says("stopped"),
    pacing(1800),
    medium("a.mp3", "stopped", 1, 0, 10000, 0),
    observed(1800),
    paced(1800),
    closing(),
  ];
  for (const [source, lines, fresh] of [
    [inFunction, inFunctionLines, FRESH],
    [stopped, stoppedLines, { seed: 7, globals: { h: true } }],
  ] as const) {
    const message = await wrongRow({
      files: source,
      plan: compiled(source),
      fresh,
      lines,
      ways: ["R"],
    });
    if (message !== null) wrong.push(`${source.slice(0, 40)}: ${message}`);
  }
  assert.deepEqual(wrong, []);
});

/**
 * Plays inside an if's ways, scope blocks and loop bodies (`mediaCode`), each resuming through the waits' dispatch, with
 * the ways each plays in. Media no handle reaches are gone once they settle (`docs/runtime/TIME-AND-MEDIA.md`).
 */
const NESTED: readonly (readonly [
  name: string,
  source: string,
  lines: readonly Expected[],
  ways: readonly Way[],
])[] = [
  [
    "an if's two ways, a scope block, a repeat and a while body",
    'let n = 1\nif n > 0 {\n  playAudio(file: "a.mp3", async: true)\n}\nif n < 0 {\n  say "t", instant\n} else {\n  playAudio(file: "b.mp3")\n}\nswitch n {\n  default {\n    playVideo(file: "v.mp4", async: true)\n  }\n}\nrepeat 2 {\n  playAudio(file: "c.mp3")\n}\nlet i = 0\nwhile i < 1 {\n  i = i + 1\n  playAudio(file: "d.mp3", async: true)\n}\nstopAudio\nexit',
    [
      ...asyncPlay("a.mp3"),
      ...blockingPlay("b.mp3"),
      observed(10000, ["a.mp3", 10000], ["b.mp3", 10000]),
      "completed media finished",
      ...FINISHED,
      'media "a.mp3" gone',
      'media "b.mp3" gone',
      ...asyncPlay("v.mp4", { media: "video" }),
      ...blockingPlay("c.mp3"),
      observed(20000, ["v.mp4", 10000], ["c.mp3", 10000]),
      "completed media finished",
      ...FINISHED,
      'media "v.mp4" gone',
      'media "c.mp3" gone',
      ...blockingPlay("c.mp3"),
      observed(30000, ["c.mp3", 10000]),
      ...FINISHED,
      'media "c.mp3" gone',
      ...asyncPlay("d.mp3"),
      "completed media stopped",
      closing(),
      'media "d.mp3" gone',
    ],
    ["R"],
  ],
  // Each round's handle is its own; the first round's play still answers a control in the second.
  [
    "a play used as a value in each round",
    'let ps = []\nfor x in [1, 2] {\n  let p = playAudio(file: "a.mp3", async: true, repeat: 60 s)\n  ps.add(p)\n  wait 1 s\n  if x == 2 {\n    ps[0].stop()\n    say "${ps[0].state} ${p.state}", instant\n  }\n}\nexit',
    [
      ...asyncPlay("a.mp3", { repeat: MINUTE }),
      delayed(1000),
      observed(1000, ["a.mp3", 1000]),
      waitedOut(1000),
      ...asyncPlay("a.mp3", { repeat: MINUTE }),
      delayed(2000),
      observed(2000, ["a.mp3", 2000], ["a.mp3", 1000]),
      waitedOut(2000),
      "completed media stopped",
      ...says("stopped running"),
      closing(),
      medium("a.mp3", "stopped", 1, 2000, 10000, 2000),
      medium("a.mp3", "stopped", 1, 1000, 10000, 1000),
    ],
    ["-", "R", "A"],
  ],
  // It resumes in the round and the frame it waited in.
  [
    "a blocking play in a function called from a loop",
    'function sting(x) {\n  if x > 0 {\n    playAudio(file: "b.mp3")\n    say "after ${x}", instant\n  }\n}\nfor x in [1, 0, 2] {\n  sting(x)\n}\nexit',
    [
      ...blockingPlay("b.mp3", [stack(["sting", "«sting(x)»\n}"])]),
      observed(10000, ["b.mp3", 10000]),
      ...FINISHED,
      'media "b.mp3" gone',
      ...says("after 1"),
      ...blockingPlay("b.mp3"),
      observed(20000, ["b.mp3", 10000]),
      ...FINISHED,
      'media "b.mp3" gone',
      ...says("after 2"),
      closing(),
      "stack",
    ],
    ["-", "R", "A"],
  ],
  [
    "left by a break, a return and an exit",
    'function bg(n) {\n  if n > 0 {\n    let m = playAudio(file: "c.mp3", async: true, repeat: 60 s)\n    return n\n  }\n  return 0\n}\nfor x in [1, 2] {\n  let m = playAudio(file: "a.mp3", async: true, repeat: 60 s)\n  wait 1 s\n  break\n}\nsay bg(1), instant\nwait 1 s\nlet s = 1\nswitch s {\n  default {\n    let k = playAudio(file: "d.mp3", async: true, repeat: 60 s)\n    wait 1 s\n    exit\n  }\n}\nexit',
    [
      ...asyncPlay("a.mp3", { repeat: MINUTE }),
      delayed(1000),
      observed(1000, ["a.mp3", 1000]),
      waitedOut(1000),
      ...asyncPlay("c.mp3", { repeat: MINUTE }, [stack(["bg", "bg(1)"])]),
      ...says("1"),
      delayed(2000),
      "stack",
      observed(2000, ["a.mp3", 2000], ["c.mp3", 1000]),
      waitedOut(2000),
      ...asyncPlay("d.mp3", { repeat: MINUTE }),
      delayed(3000),
      observed(3000, ["a.mp3", 3000], ["c.mp3", 2000], ["d.mp3", 1000]),
      waitedOut(3000),
      exit("«exit»\n  }"),
      'media "a.mp3" gone',
      'media "c.mp3" gone',
      'media "d.mp3" gone',
    ],
    ["R"],
  ],
];

test("plays in the if ways, scope blocks and loop bodies of a root or a function play as their lines say, restored at each stop, and some also as they are and forked", async () => {
  const wrong: string[] = [];
  for (const [name, source, lines, ways] of NESTED) {
    const message = await wrongRow({ files: source, plan: compiled(source), lines, ways });
    if (message !== null) wrong.push(`${name}: ${message}`);
  }
  assert.deepEqual(wrong, []);
});
