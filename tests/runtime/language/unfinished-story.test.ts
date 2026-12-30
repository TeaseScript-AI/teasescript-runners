import assert from "node:assert/strict";
import test from "node:test";

import { compileProject, type ProjectSourceFile } from "../../../src/compiler.js";
import { playToEnd } from "../../helpers/runtime/emitted-play.js";
import { project } from "../../helpers/runtime/file-transfers-host.js";

// A story without its end compiles with a warning that names what is missing, and plays up to there (V30 §30, #9418).
// A play that waits is also restored and forked at every stop, the stop at the missing end included (`playToEnd`).

/** The host global that decides a way in some scripts, unknown to the compiler. */
const GLOBALS = { globals: ["hostValue"] };

/** Each diagnostic as `path:line severity code message`. */
function told(files: readonly ProjectSourceFile[]): string[] {
  return compileProject(files, GLOBALS).diagnostics.map(
    ({ path, span, severity, code, message }) =>
      `${path}:${span.start.line + 1} ${severity} ${code} ${message}`,
  );
}

/** Those lines without their messages. */
const codes = (lines: readonly string[]) => lines.map((line) => line.split(" ", 3).join(" "));

/** What a play of files with these warnings says before it stops at a missing end, then the stop's place and message. */
async function stopped(
  files: readonly ProjectSourceFile[],
  warnings: readonly string[],
  hostValue = 0,
): Promise<string[]> {
  const { said, failure } = await playToEnd(files, {
    globals: { hostValue },
    ending: "failed",
    warnings,
  });
  const { start, end } = failure!.span;
  assert.deepEqual(start, end, "the stop marks no code");
  return [...said, `${start.line + 1}:${start.column + 1} ${failure!.code} ${failure!.message}`];
}

const noExit = (path: string, place: string) =>
  `${place} TSR072 '${path}' ended without 'exit'. The creator can finish the story by adding 'exit' there.`;
const noEnd = (path: string, place: string) =>
  `${place} TSR072 '${path}' ended without 'end'. The creator can add 'end' there to return to the file that called it.`;

const CALLS = 'call "scene.tease"\nsay "back", instant\nexit';

test("a story without an exit at its end plays up to there", async () => {
  const files = project('say "a", instant\nwait 1 s\nsay "b", instant\n\n');
  assert.deepEqual(told(files), [
    "main.tease:3 warning TSV052 The Tease stops after line 3, because 'main.tease' has no 'exit' at its end. Write 'exit' below that line to finish the story.",
  ]);
  assert.deepEqual(await stopped(files, ["TSV052"]), ["a", "b", noExit("main.tease", "3:17")]);
  // Only declarations: the story starts and has nothing to run.
  const declarations = project("function finish { exit }");
  assert.deepEqual(codes(told(declarations)), ["main.tease:1 warning TSV053"]);
  assert.deepEqual(await stopped(declarations, ["TSV053"]), [noExit("main.tease", "1:25")]);
});

test("a called file without its end stops there and does not go back", async () => {
  const files = project(CALLS, { "scene.tease": 'wait 1 s\nsay "s", instant' });
  assert.deepEqual(told(files), [
    "scene.tease:2 warning TSV052 The Tease stops after line 2 and does not go back to the 'call' that is waiting, because 'scene.tease' has no 'end' at its end. Write 'end' below that line to go back.",
  ]);
  assert.deepEqual(await stopped(files, ["TSV052"]), ["s", noEnd("scene.tease", "2:17")]);
});

test("a file that a call or a goto starts lacks either ending, and the play says which", async () => {
  const files = project(
    'if hostValue == 1 { call "scene.tease" } else { goto "scene.tease" }\nexit',
    { "scene.tease": 'say "s", instant\nif hostValue == 2 { end }' },
  );
  // The end fails after the goto, but such a play may run past the file's end instead: no proof, so no error (TSV070).
  const lines = told(files);
  assert.deepEqual(codes(lines), ["scene.tease:2 warning TSV079", "scene.tease:2 warning TSV071"]);
  assert.match(
    lines[0]!,
    /can go on past line 2 to the end of 'scene\.tease', which has no 'end' or 'exit' there.* An 'end' there goes back only when a 'call' is waiting\. Write 'exit' below/u,
  );
  // (the code before the file's end is the `end` in the block)
  const warnings = ["TSV079", "TSV071"];
  assert.deepEqual(await stopped(files, warnings, 1), ["s", noEnd("scene.tease", "2:26")]);
  assert.deepEqual(await stopped(files, warnings, 0), ["s", noExit("scene.tease", "2:26")]);
});

test("a file always runs past its end where each play of its last statement does, else perhaps", () => {
  const helpers =
    'function greet { say "hi", instant }\nfunction mayGreet { if hostValue == 1 { greet() } }\nfunction finish { exit }\n';
  const scene = { "scene.tease": 'say "s"' };
  const button = 'showPermanentButton "Stop" { exit }\n';
  const rows: readonly (readonly [string, string, Record<string, string>?])[] = [
    ["greet()", "TSV052"],
    ["mayGreet()", "TSV052"],
    ['if hostValue == 1 { say "y" }', "TSV052"],
    ['repeat 2 { say "z" }', "TSV052"],
    ["if 1 == 2 { exit }", "TSV052"],
    ['call "room.tease"', "TSV052", { "room.tease": 'say "r"\nend' }],
    ["finish()", "TSV079"],
    ["if hostValue == 1 { exit }", "TSV079"],
    [
      'if hostValue == 1 { goto "loop.tease" }',
      "TSV079",
      { "loop.tease": 'while true { showButton "On" }' },
    ],
    ['if hostValue == 1 { while true { showButton "On" } }', "TSV079"],
    ['while askBoolean "More?" { greet() }', "TSV079"],
    ['label again\nif askBoolean "Again?" { goto again }', "TSV079"],
    // A block that may leave or stay counts wherever the last statement waits, also in a file that it calls.
    ['showPermanentButton "Stop" { call "scene.tease" }\nwait 4 s', "TSV079", scene],
    [`${button}call "room.tease"`, "TSV079", { "room.tease": "wait 4 s\nend" }],
    [`${button}call "room.tease"`, "TSV052", { "room.tease": 'say "r", instant\nend' }],
    ['timer async 1 s { while true { showButton "On" } }\nwait 4 s', "TSV079"],
    ["timer async 0 s { exit }", "TSV079"],
    ['showPermanentButton "Back" { goto late }\nlabel late\nwait 4 s', "TSV079"],
    ['timer async 1 s { wait 2 s }\nshowPermanentButton "Hint" { say "h" }\nwait 4 s', "TSV052"],
    // Such blocks keep the play together where each may be due again before the last is done.
    ["timer(duration: 1 s, async: true, repeat: true) { wait 2 s }\nwait 4 s", "TSV079"],
    [
      'showPermanentButton "A" { wait 2 s }\nshowPermanentButton "B" { wait 2 s }\nwait 4 s',
      "TSV079",
    ],
  ];
  for (const [last, code, others] of rows) {
    const files = project(`${helpers}${last}`, others);
    const ends = compileProject(files, GLOBALS).diagnostics.filter(
      ({ path, code: each }) => path === "main.tease" && (each === "TSV052" || each === "TSV079"),
    );
    assert.deepEqual(
      ends.map((each) => each.code),
      [code],
      last,
    );
  }
});

test("where a block's goto may start a file, either ending may be missing, and exit always works", () => {
  const late = (ending: string) =>
    `timer async 1 s { goto late }\nwait 5 s\n${ending}\nlabel late\nsay "late", instant`;
  const button = 'showPermanentButton "Stop" { goto "scene.tease" }\n';
  const scene = { "scene.tease": 'say "s", instant' };
  const waits = { ...scene, "room.tease": "wait 4 s\nend" };
  for (const [files, missing] of [
    [project(late("exit")), "'exit'"],
    [project(CALLS, { "scene.tease": late("end") }), "'end'"],
    [project('timer async 1 s { call "scene.tease" }\nwait 4 s\nexit', scene), "'end'"],
    [project(`${button}wait 4 s\nexit`, scene), "'end' or 'exit'"],
    [project(`${button}call "room.tease"\nexit`, waits), "'end' or 'exit'"],
    // The button outlives its file, so its goto to a label may take the place of another one.
    [
      project('call "scene.tease"\nwait 4 s\nexit', {
        "scene.tease":
          'showPermanentButton "Stop", persist: true { goto late }\nend\nlabel late\nsay "l", instant',
      }),
      "'end' or 'exit'",
    ],
  ] as const) {
    const lines = told(files);
    assert.equal(lines.length, 1, lines.join("\n"));
    assert.ok(lines[0]!.includes(`has no ${missing} at its end`), lines[0]);
  }
});

test("a block that calls a file without its end may stop the play, so it proves no error at an end", () => {
  const files = project(
    'if hostValue == 1 { call "room.tease" } else { goto "room.tease" }\nexit',
    {
      "room.tease": 'timer async 1 s { call "scene.tease" }\nwait 4 s\nend',
      "scene.tease": 'say "s", instant',
    },
  );
  assert.deepEqual(codes(told(files)), [
    "room.tease:1 warning TSV073",
    "room.tease:3 warning TSV071",
    "scene.tease:1 warning TSV052",
  ]);
});

test("a play stops below the last label or code of its file, where the ending belongs", async () => {
  for (const [source, warnings, place] of [
    ["goto last\nexit\nlabel last\n\n", ["TSV066", "TSV052"], "3:11"],
    ['say "a", instant\nfunction later { say "n" }\n', ["TSV052"], "1:17"],
  ] as const) {
    const said = await stopped(project(source), warnings);
    assert.equal(said.at(-1), noExit("main.tease", place));
  }
});

test("a missing end does not hide that the story has no exit, and a missing exit is told once", () => {
  assert.deepEqual(
    codes(
      told(
        project('label again\ncall "scene.tease"\ngoto again', {
          "scene.tease": 'say "s", instant',
        }),
      ),
    ),
    ["main.tease:3 warning TSV053", "scene.tease:1 warning TSV052"],
  );
  // The ending of a file that nothing starts is no ending of the story.
  const beside = told(project("while true { wait 1 s }", { "other.tease": 'say "o"' }));
  assert.deepEqual(codes(beside), [
    "main.tease:1 warning TSV058",
    "main.tease:1 warning TSV053",
    "other.tease:1 warning TSV065",
    "other.tease:1 warning TSV052",
  ]);
  assert.ok(beside[3]!.includes(" If 'other.tease' is started, the Tease stops after line 1"));
  // A file that a block may start is told to end with an exit, so that is told once too.
  const late = project('timer async 1 s { goto "scene.tease" }\nwhile true { wait 1 s }', {
    "scene.tease": 'say "s", instant',
  });
  assert.deepEqual(codes(told(late)), ["scene.tease:1 warning TSV052"]);
});

test("a file of only a label runs nothing: a call comes back from it, and a goto to it is an error", async () => {
  const label = { "scene.tease": "label start" };
  assert.deepEqual((await playToEnd(project(CALLS, label))).said, ["back"]);
  assert.deepEqual(codes(told(project('goto "scene.tease"', label))), [
    "main.tease:1 error TSV057",
  ]);
});
