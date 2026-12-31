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

const EXIT =
  "If the story gets here, it stops, because nothing follows. Write 'exit' to finish the session.";
const EITHER =
  "If the story gets here, it stops, because nothing follows. Write 'exit' to finish the session, or 'end' to go back to the file that called this one.";
const CALLS = 'call "scene.tease"\nsay "back", instant\nexit';

test("a story without an exit at its end plays up to there", async () => {
  const files = project('say "a", instant\nwait 1 s\nsay "b", instant\n\n');
  assert.deepEqual(told(files), [`main.tease:3 warning TSV052 ${EXIT}`]);
  assert.deepEqual(await stopped(files, ["TSV052"]), ["a", "b", noExit("main.tease", "3:17")]);
  // Only declarations: the story starts and has nothing to run.
  const declarations = project("function finish { exit }");
  assert.deepEqual(codes(told(declarations)), ["main.tease:1 warning TSV053"]);
  assert.deepEqual(await stopped(declarations, ["TSV053"]), [noExit("main.tease", "1:25")]);
});

test("a called file without its end stops there and does not go back", async () => {
  const files = project(CALLS, { "scene.tease": 'wait 1 s\nsay "s", instant' });
  assert.deepEqual(told(files), [`scene.tease:2 warning TSV052 ${EITHER}`]);
  assert.deepEqual(await stopped(files, ["TSV052"]), ["s", noEnd("scene.tease", "2:17")]);
});

test("a file that a call or a goto starts stops with the ending that this play lacks", async () => {
  const files = project(
    'if hostValue == 1 { call "scene.tease" } else { goto "scene.tease" }\nexit',
    { "scene.tease": 'say "s", instant\nif hostValue == 2 { end }' },
  );
  // The end fails after the goto, but such a play may run past the file's end instead: no proof, so no error (TSV070).
  const warnings = ["TSV052", "TSV071"];
  assert.deepEqual(
    codes(told(files)),
    warnings.map((code) => `scene.tease:2 warning ${code}`),
  );
  // (the code before the file's end is the `end` in the block)
  assert.deepEqual(await stopped(files, warnings, 1), ["s", noEnd("scene.tease", "2:26")]);
  assert.deepEqual(await stopped(files, warnings, 0), ["s", noExit("scene.tease", "2:26")]);
});

test("the warning names 'end' only for a file that some call names or may name", () => {
  for (const [main, message, others] of [
    ['timer async 1 s { goto "scene.tease" }\nwait 4 s\nexit', EXIT],
    ['timer async 1 s { call "scene.tease" }\nwait 4 s\nexit', EITHER],
    ['if hostValue == 1 { goto "scene.tease" }\ncall script(hostValue)\nexit', EITHER],
    // (a known value decides that this call never picks the scene)
    [
      'let least = 3\nif hostValue == 1 { goto "scene.tease" }\ncall tagged "level" > least\nexit',
      EXIT,
      { "room.tease": "---\ntags: level: 5\n---\nend" },
    ],
  ] as const) {
    const files = project(main, {
      "scene.tease": '---\ntags: level: 1\n---\nsay "s", instant',
      ...others,
    });
    const lines = told(files).filter((line) => /^\S+ (?:error|warning TSV052) /u.test(line));
    assert.deepEqual(lines, [`scene.tease:4 warning TSV052 ${message}`], main);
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
  const reached = project('goto "scene.tease"', { "scene.tease": 'say "s", instant' });
  assert.deepEqual(told(reached), [`scene.tease:1 warning TSV052 ${EXIT}`]);
  // The call may name main.tease as far as the compiler knows, whose one missing ending is told once all the same.
  const picked = project(
    'let trip = askChoice "art", "zoo"\ncall script("${trip}.tease")\nsay "home", instant',
    { "art.tease": "end", "zoo.tease": "end" },
  );
  assert.deepEqual(codes(told(picked)), [
    "main.tease:2 warning TSV073",
    "main.tease:3 warning TSV052",
  ]);
  // Nor does a call of the file that the story ends in make two of it.
  const visited = project('if askBoolean "Visit?" { call "scene.tease" }\ngoto "scene.tease"', {
    "scene.tease": 'say "s", instant',
  });
  assert.deepEqual(codes(told(visited)), ["scene.tease:1 warning TSV052"]);
});

test("a file of only a label runs nothing: a call comes back from it, and a goto to it is an error", async () => {
  const label = { "scene.tease": "label start" };
  assert.deepEqual((await playToEnd(project(CALLS, label))).said, ["back"]);
  assert.deepEqual(codes(told(project('goto "scene.tease"', label))), [
    "main.tease:1 error TSV057",
  ]);
});
