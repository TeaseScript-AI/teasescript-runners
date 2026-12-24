import assert from "node:assert/strict";
import baseTest from "node:test";

import { compileProject } from "../../../src/compiler.js";
import { generateJavaScript } from "../../../src/compiler/javascript/generate.js";
import { FIXTURE_COMPILE_OPTIONS } from "../../helpers/generated-waiting/waiting-side.js";
import { assertStatedPlays, lines, played, type StatedPlay, statedSide } from "./stated-plays.js";
import { skipping } from "../../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

// Media cue and finish blocks, each row stated from V30 §22 ("Cues"), V30 §27 ("Expiry blocks", "Time" and the
// observation contract it names, `docs/runtime/TIME-AND-MEDIA.md`) and V30 §14, with the drive's host
// (`stated-plays.ts`): each media 5,000 ms unless `mediaMs` says, loaded at its first stop. A timeline stamp is the
// scene time after the host operation, which catch-up leaves at the observed time.

const ROWS: Readonly<Record<string, StatedPlay>> = {
  // V30 §22: `finish` runs once after the invocation finishes naturally, at 5 s.
  "a finish": {
    files: lines(
      'playAudio async "a.mp3" {',
      "    finish {",
      '        say "finish", instant',
      "    }",
      "}",
      "wait 4 s",
      'say "before", instant',
      "wait 2 s",
      'say "after", instant',
      "exit",
    ),
    says: ["before", "finish", "after"],
    ending: "halted",
  },
  // V30 §27: blocks run one at a time in due order (1 s, 4 s, 5 s), not in the order written.
  "at, beforeEnd and finish, written in reverse": {
    files: lines(
      'playAudio async "a.mp3" {',
      "    finish {",
      '        say "finish", instant',
      "    }",
      "    beforeEnd 1 s {",
      '        say "beforeEnd", instant',
      "    }",
      "    at 1 s {",
      '        say "at", instant',
      "    }",
      "}",
      "wait 6 s",
      'say "after", instant',
      "exit",
    ),
    says: ["at", "beforeEnd", "finish", "after"],
    ending: "halted",
  },
  // V30 §22: an ordinary block runs at the end of every pass: 1, 2 and 3 s before main's 3.5 s.
  "an ordinary block of a repeating play": {
    files: lines(
      "let n = 0",
      'playAudio async repeat "a.mp3" {',
      "    n += 1",
      '    say "pass ${n}", instant',
      "}",
      "wait 3500 ms",
      'say "after", instant',
      "exit",
    ),
    mediaMs: 1000,
    says: ["pass 1", "pass 2", "pass 3", "after"],
    ending: "halted",
  },
  // V30 §27: a due block interrupts while the main path waits on media.
  "a cue of a blocking play": {
    files: lines(
      'playAudio "a.mp3" {',
      "    at 1 s {",
      '        say "cue", instant',
      "    }",
      "}",
      'say "after", instant',
      "exit",
    ),
    says: ["cue", "after"],
    ending: "halted",
  },
  // V30 §22: a cue position is an ordinary expression: `t * 1 s` is 2 s, between main's says at 1.5 and 2.5 s, and
  // the cue reads the playhead at its point (V30 §22's `position`, shown as V30 §16 shows a duration).
  "a computed cue position": {
    files: lines(
      "let t = 2",
      'let m = playAudio async "a.mp3" {',
      "    at t * 1 s {",
      '        say "cue at ${m.position}", instant',
      "    }",
      "}",
      "wait 1500 ms",
      'say "before", instant',
      "wait 1 s",
      'say "after", instant',
      "exit",
    ),
    says: ["before", "cue at 2 seconds", "after"],
    ending: "halted",
  },
  // V30 §22: "Arguments evaluate in source order, followed by the cue positions in block order".
  "named arguments and cue positions in source order": {
    files: lines(
      "function v {",
      '    say "volume", instant',
      "    return 1",
      "}",
      "function f {",
      '    say "file", instant',
      '    return "a.mp3"',
      "}",
      "function p(k) {",
      '    say "position ${k}", instant',
      "    return k * 1 s",
      "}",
      "playAudio(volume: v(), file: f(), async: true) {",
      "    at p(2) {",
      '        say "cue 2", instant',
      "    }",
      "    at p(1) {",
      '        say "cue 1", instant',
      "    }",
      "}",
      "wait 3 s",
      "exit",
    ),
    says: ["volume", "file", "position 2", "position 1", "cue 1", "cue 2"],
    ending: "halted",
  },
  // A play before an `if`, in it, in a loop's rounds and after it, each cue at 1 s of a 2 s wait. V30 §14: each
  // round's block has its round's `x`.
  "plays before, in and after an if and a loop": {
    files: lines(
      "let k = 1",
      'playAudio async "a.mp3" {',
      "    at 1 s {",
      '        say "before", instant',
      "    }",
      "}",
      "wait 2 s",
      "if k > 0 {",
      '    playAudio async "b.mp3" {',
      "        at 1 s {",
      '            say "if", instant',
      "        }",
      "    }",
      "    wait 2 s",
      "}",
      "for x in [1, 2] {",
      '    playAudio async "c.mp3" {',
      "        at 1 s {",
      '            say "loop ${x}", instant',
      "        }",
      "    }",
      "    wait 2 s",
      "}",
      'playAudio async "d.mp3" {',
      "    at 1 s {",
      '        say "after", instant',
      "    }",
      "}",
      "wait 2 s",
      "exit",
    ),
    says: ["before", "if", "loop 1", "loop 2", "after"],
    ending: "halted",
  },
  // V30 §27: main's `wait 3 s` stands still while the block runs (1 to 2 s), so ends at 4 s. Stamps (V30 §27's
  // contract): catch-up pauses "with scene time at the moment that work became due" and "continues toward the
  // observed time once execution waits or ends", so the block's says leave the observation at 3 s.
  "a wait in a cue block": {
    files: lines(
      'playAudio async "a.mp3" {',
      "    at 1 s {",
      '        say "cue", instant',
      "        wait 1 s",
      '        say "cue done", instant',
      "    }",
      "}",
      "wait 3 s",
      'say "main", instant',
      "exit",
    ),
    says: ["cue", "cue done", "main"],
    ending: "halted",
    timeline: ["3000 cue", "3000 cue done", "4000 main"],
  },
  // V30 §27: the block may itself wait, here on a question, answered `A1`; then main goes on.
  "an ask in a cue block": {
    files: lines(
      'playAudio async "a.mp3" {',
      "    at 1 s {",
      '        let a = askText("name?")',
      '        say "hi ${a}", instant',
      "    }",
      "}",
      "wait 3 s",
      'say "main", instant',
      "exit",
    ),
    says: ["name?", "hi A1", "main"],
    ending: "halted",
  },
  // A blocking play's finish runs at its end, 5 s, the observation's time, and saves to persistent storage. V30 §27's
  // contract: the acknowledgement "is accepted at the current scene time", 5 s, before the block's next say.
  "a save in a finish block": {
    files: lines(
      "let n = 0",
      'playAudio "a.mp3" {',
      "    finish {",
      "        n += 1",
      '        save n as "count"',
      '        say "saved ${n}", instant',
      "    }",
      "}",
      "wait 1 s",
      "exit",
    ),
    fresh: { persistentScriptStorage: true },
    says: ["saved 1"],
    ending: "halted",
    timeline: ["5000 stored", "5000 saved 1"],
  },
  // V30 §14: the block shares the function's local, one variable.
  "a cue changing a function's local": {
    files: lines(
      "function scene {",
      "    let n = 0",
      '    playAudio async "a.mp3" {',
      "        at 1 s {",
      "            n += 1",
      "        }",
      "    }",
      "    wait 2 s",
      '    say "n ${n}", instant',
      "}",
      "scene()",
      "exit",
    ),
    says: ["n 1"],
    ending: "halted",
  },
  "a cue changing a local of an if's scope": {
    files: lines(
      "let k = 1",
      "if k > 0 {",
      "    let n = 0",
      '    playAudio async "a.mp3" {',
      "        at 1 s {",
      "            n += 1",
      "        }",
      "    }",
      "    wait 2 s",
      '    say "n ${n}", instant',
      "}",
      "exit",
    ),
    says: ["n 1"],
    ending: "halted",
  },
  // A play in a timer's and in a button's block; main's 8 s outlast the inner play's start and cue.
  "a play in a timer's block": {
    files: lines(
      "timer async hidden 1 s {",
      '    say "timer", instant',
      '    playAudio async "a.mp3" {',
      "        at 1 s {",
      '            say "inner cue", instant',
      "        }",
      "    }",
      "}",
      "wait 8 s",
      'say "end", instant',
      "exit",
    ),
    says: ["timer", "inner cue", "end"],
    ending: "halted",
  },
  "a play in a button's block": {
    files: lines(
      'showPermanentButton "Go" {',
      '    say "button", instant',
      '    playAudio async "a.mp3" {',
      "        at 1 s {",
      '            say "inner cue", instant',
      "        }",
      "    }",
      "}",
      "wait 8 s",
      'say "end", instant',
      "exit",
    ),
    presses: [1],
    says: ["button", "inner cue", "end"],
    ending: "halted",
  },
  // A play in a cue block; the stop after the one that reports the inner play's end lets its finish run before `end`.
  "a play in a cue block": {
    files: lines(
      'playAudio async "a.mp3" {',
      "    at 1 s {",
      '        playAudio async "b.mp3" {',
      "            finish {",
      '                say "inner finish", instant',
      "            }",
      "        }",
      "    }",
      "}",
      "wait 8 s",
      "wait 1 s",
      'say "end", instant',
      "exit",
    ),
    says: ["inner finish", "end"],
    ending: "halted",
  },
  // V30 §22: in `let NAME = playAudio async … { … }` every block sees `NAME` as its own handle; `finish` never runs
  // after `stop()`.
  "the handle stopped in its cue": {
    files: lines(
      'let music = playAudio async "a.mp3" {',
      "    at 1 s {",
      "        music.stop()",
      '        say "${music.state}", instant',
      "    }",
      "    finish {",
      '        say "finish", instant',
      "    }",
      "}",
      "wait 6 s",
      'say "end", instant',
      "exit",
    ),
    says: ["stopped", "end"],
    ending: "halted",
  },
  // V30 §14: a block inside a block shares its variables, here the cue's own handle, read by a timer at 2 s.
  "the handle shared with a timer in its cue": {
    files: lines(
      'let music = playAudio async "a.mp3" {',
      "    at 1 s {",
      "        timer async hidden 1 s {",
      '            say "${music.state}", instant',
      "        }",
      "    }",
      "}",
      "wait 3 s",
      "exit",
    ),
    says: ["running"],
    ending: "halted",
  },
  // The cue's handle rebound to another play, which it stops; the first play still finishes, and its `finish` sees
  // its own handle.
  "the handle rebound in its cue": {
    files: lines(
      'let music = playAudio async "a.mp3" {',
      "    at 1 s {",
      '        music = playAudio async "b.mp3"',
      "        music.stop()",
      '        say "${music.state}", instant',
      "    }",
      "    finish {",
      '        say "finish ${music.state}", instant',
      "    }",
      "}",
      "wait 6 s",
      "exit",
    ),
    says: ["stopped", "finish finished"],
    ending: "halted",
  },
  "the handle unread in its block": {
    files: lines(
      'let music = playAudio async "a.mp3" {',
      "    finish {",
      '        say "done", instant',
      "    }",
      "}",
      "wait 6 s",
      "exit",
    ),
    says: ["done"],
    ending: "halted",
  },
  // V30 §22: "including inside a function".
  "the handle in a function's play": {
    files: lines(
      "function scene {",
      '    let music = playAudio async "a.mp3" {',
      "        finish {",
      '            say "${music.state}", instant',
      "        }",
      "    }",
      "    wait 6 s",
      "}",
      "scene()",
      "exit",
    ),
    says: ["finished"],
    ending: "halted",
  },
  // The video's repeat ends at 1 s; its progress is reported only after main's `wait 2 s` was met. V30 §22 (#3870):
  // the `null` video's replacement leaves the queued `finish` of the video it finished, which runs at the boundary
  // after the play; the play's own `TSW011` comes first. Stamps: V30 §27's contract, "the script continues after a
  // `wait` … at its deadline", 2 s.
  "a late-reported finish before a null video": {
    files: lines(
      'playVideo(file: "v.mp4", async: true, repeat: 1 s) {',
      "    finish {",
      '        say "old finish", instant',
      "    }",
      "}",
      "wait 2 s",
      "playVideo async null",
      'say "after", instant',
      "exit",
    ),
    late: 500,
    says: ["old finish", "after"],
    ending: "halted",
    timeline: ["2000 TSW011", "2000 old finish", "2000 after"],
  },
  // The same with the progress reported with the delay: the finish runs at 1 s, during main's wait, and catch-up
  // "continues toward the observed time once execution waits or ends" (V30 §27's contract), 2 s.
  "a finish reported on time before a null video": {
    files: lines(
      'playVideo(file: "v.mp4", async: true, repeat: 1 s) {',
      "    finish {",
      '        say "old finish", instant',
      "    }",
      "}",
      "wait 2 s",
      "playVideo async null",
      'say "after", instant',
      "exit",
    ),
    says: ["old finish", "after"],
    ending: "halted",
    timeline: ["2000 old finish", "2000 TSW011", "2000 after"],
  },
};

test("media cue and finish blocks run as V30 §22 says, wherever the play stands, also restored at each stop", async () => {
  await assertStatedPlays(ROWS);
});

test("a play's volume is evaluated before its cue position, in the module's own walk", async () => {
  const source = lines(
    'playAudio(file: "a.mp3", async: true, volume: hostThing(0)) {',
    "    at hostThing(1) * 1 s {",
    '        say "cue", instant',
    "    }",
    "}",
    "wait 2 s",
    "exit",
  );
  const plan = compileProject([{ path: "main.tease", source }], FIXTURE_COMPILE_OPTIONS).plan!;
  for (const restoreAtStops of [false, true]) {
    const calls: number[] = [];
    const host = {
      capabilities: {
        builtins: {
          hostThing: ({ positional }: { positional: readonly unknown[] }) => {
            calls.push(Number(positional[0]));
            return calls.length === 1 ? 0.5 : 1;
          },
        },
      },
    };
    const side = await statedSide(generateJavaScript(plan), plan, { seed: 7 }, host, {
      restoreAtStops,
      forkRestored: false,
      forkAtStops: false,
    });
    const play = played(side, {});
    assert.deepEqual([calls, play.says, play.ending], [[0, 1], ["cue"], "halted"]);
  }
});
