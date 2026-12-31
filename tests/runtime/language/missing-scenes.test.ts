import assert from "node:assert/strict";
import test from "node:test";

import { compileProject, type ProjectSourceFile } from "../../../src/compiler.js";
import { missingScene } from "../../../src/runtime/operations/transfers.js";
import { playContinued } from "../../helpers/runtime/emitted-play.js";
import { project } from "../../helpers/runtime/file-transfers-host.js";

// A `goto` or `call` of a file that is not there yet compiles with a warning, and a play stops there (ADR 0022 §4.5,
// #9564). Each play waits first, so it is also restored and forked at every stop (`playContinued`).

const GLOBALS = { globals: ["hostValue"] };

/** Each diagnostic as `path:line severity code message`. */
const told = (files: readonly ProjectSourceFile[]): string[] =>
  compileProject(files, GLOBALS).diagnostics.map(
    ({ path, span, severity, code, message }) =>
      `${path}:${span.start.line + 1} ${severity} ${code} ${message}`,
  );

/** Those lines without their messages. */
const codes = (files: readonly ProjectSourceFile[]) =>
  told(files).map((line) => line.split(" ", 3).join(" "));

const gap = (place: string, name: string, more = "") =>
  `${place} warning TSV082 There is no scene '${name}' yet. If the story gets here, it stops.${more}`;

test("a play stops at a scene that is not there yet, from wherever it goes there, and says its name", async () => {
  for (const [main, place, others] of [
    ['wait 1 s\ngoto "bed.tease"', "main.tease:2:1"],
    ['wait 1 s\ncall "bed.tease"\nsay "never"\nexit', "main.tease:2:1"],
    ['function go { goto "bed.tease" }\nwait 1 s\ngo()\nexit', "main.tease:1:15"],
    ['timer async 1 s { call "bed.tease" }\nwait 5 s\nexit', "main.tease:1:19"],
    ['call "hall.tease"\nexit', "hall.tease:2:1", { "hall.tease": 'wait 1 s\ngoto "bed.tease"' }],
  ] as const) {
    const files = project(main, others);
    const [path, line] = place.split(":");
    assert.deepEqual(told(files), [gap(`${path}:${line}`, "bed.tease")], main);
    const { said, failure } = await playContinued(files, {
      ending: "failed",
      warnings: ["TSV082"],
    });
    const { start } = failure!.span;
    assert.deepEqual(
      [said, `${failure!.path}:${start.line + 1}:${start.column + 1}`, failure!.message],
      [[], place, "Here comes 'bed.tease'. It is not written yet."],
    );
    assert.equal(failure!.code, "TSR073");
  }
});

test("each kind of scene that is not there yet has its own words", () => {
  const span = { so: 0, sl: 0, sc: 0, eo: 0, el: 0, ec: 0 };
  assert.deepEqual(
    (["file", "empty", "label", "pattern"] as const).map(
      (what) => missingScene({ what, name: "bed" }, span).message,
    ),
    [
      "Here comes 'bed'. It is not written yet.",
      "Here comes 'bed'. It has nothing to play yet.",
      "Here comes the label 'bed'. It is not written yet.",
      "Here comes a scene that fits 'bed'. None is written yet.",
    ],
  );
});

test("one missing scene is one warning, at the first line that leads there, and names the other files", () => {
  // (a function's body is checked after the lines below it)
  const lines =
    'function go { goto "bed.tease" }\nif hostValue == 1 { go() }\ncall "bed.tease"\nexit';
  assert.deepEqual(told(project(lines)), [gap("main.tease:1", "bed.tease")]);
  const others = (count: number) => {
    const paths = ["a", "b", "c", "d", "e"].slice(0, count).map((name) => `${name}.tease`);
    return project(
      `${paths.map((path) => `call "${path}"`).join("\n")}\nexit`,
      Object.fromEntries(paths.map((path) => [path, 'goto "bed.tease"'])),
    );
  };
  for (const [count, more] of [
    [2, " 'b.tease' leads there too."],
    [3, " 'b.tease' and 'c.tease' lead there too."],
    [4, " 'b.tease', 'c.tease' and 'd.tease' lead there too."],
    [5, " 'b.tease', 'c.tease' and 2 other files lead there too."],
  ] as const)
    assert.deepEqual(told(others(count)), [gap("a.tease:1", "bed.tease", more)]);
});

test("a missing scene that may hold the exit is told once, and one that no play comes to does not hide a missing exit", () => {
  const loop = 'while true { call "day.tease" }';
  assert.deepEqual(codes(project(loop)), ["main.tease:1 warning TSV082"]);
  assert.deepEqual(codes(project(loop, { "day.tease": "end" })), ["main.tease:1 warning TSV053"]);
  const beside = { "side.tease": 'goto "bed.tease"' };
  assert.deepEqual(codes(project("while true { wait 1 s }", beside)), [
    "main.tease:1 warning TSV058",
    "main.tease:1 warning TSV053",
    "side.tease:1 warning TSV082",
    "side.tease:1 warning TSV065",
  ]);
  // (whether the loop's own warning, TSV058, stands beside these depends on the test: #7947)
  for (const never of ["1 == 2", "mood is string"])
    assert.deepEqual(
      codes(
        project(`let mood = 1\nwhile true { wait 1 s\nif ${never} { goto "bed.tease" } }`),
      ).filter((line) => !line.endsWith("TSV058")),
      ["main.tease:3 warning TSV082", "main.tease:2 warning TSV053", "main.tease:3 warning TSV065"],
      never,
    );
});

test("the lines behind a call of a missing scene are checked as code that runs", () => {
  const fault = 'let n = 1\ncall "bed.tease"\nsay "${n.size}"';
  assert.deepEqual(codes(project(`${fault}\nexit`)), [
    "main.tease:2 warning TSV082",
    "main.tease:3 error TSV043",
  ]);
  assert.deepEqual(codes(project('call "bed.tease"')), [
    "main.tease:1 warning TSV082",
    "main.tease:1 warning TSV052",
  ]);
});

test("the compile lists each missing scene with every place that leads there, and whether it can run", () => {
  const places = (files: readonly ProjectSourceFile[]) =>
    compileProject(files, GLOBALS).missingScenes.map((scene) => [
      scene.what,
      scene.name,
      ...scene.places.map(({ path, span, canRun }) => `${path}:${span.start.line + 1} ${canRun}`),
    ]);
  const main =
    'if hostValue == 1 { goto "bed.tease" }\nif false { goto "bed.tease" }\ngoto "hall.tease"';
  const side = { "side.tease": 'goto "bed.tease"' };
  assert.deepEqual(places(project(main, side)), [
    ["file", "bed.tease", "main.tease:1 true", "main.tease:2 false", "side.tease:1 false"],
    ["file", "hall.tease", "main.tease:3 true"],
  ]);
  // A session comes to a global function of a file whose own lines nothing starts.
  const tour = 'global function tour { goto "bed.tease" }\ngoto "bed.tease"';
  assert.deepEqual(places(project("tour()\nexit", { "lib.tease": tour })), [
    ["file", "bed.tease", "lib.tease:1 true", "lib.tease:2 false"],
  ]);
  // An error that keeps the checks of the story's ways from running leaves open which code can run.
  assert.deepEqual(places(project('unknown()\ngoto "bed.tease"')), [
    ["file", "bed.tease", "main.tease:2 null"],
  ]);
});
