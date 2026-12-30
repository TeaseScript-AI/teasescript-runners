import assert from "node:assert/strict";
import test from "node:test";

import { compileSource } from "../../src/index.js";

// A first cue without its `{` can read as a command of the creator, whose own name `at` may be (V30 §38). One error at its
// word tells it, only where one `{` explains every error of its statement (#9055).

function errors(source: string): [place: string, message: string][] {
  return compileSource(source)
    .diagnostics.filter(({ severity }) => severity === "error")
    .map(({ code, span, message }) => [
      `${code} ${span.start.line + 1}:${span.start.column + 1}`,
      message,
    ]);
}

const places = (source: string) => errors(source).map(([place]) => place);
const told = (word: string) =>
  `If '${word}' starts a cue, it needs a '{' before the first command, as in '${word === "finish" ? word : `${word} 1 s`} { say "Hi" }'. If '${word}' is a name of your own, check which play command the next cue belongs to.`;

const OWN = `function at(x) {\n  say "Called"\n}\n`;

test("a first cue without its '{' gives one error, at its word", () => {
  // (the '{' that is lost stands as '¦{')
  for (const [meant, place, word] of [
    [
      `playAudio "a.mp3" {\n  at (1 s + 2 s) ¦{\n    say "a"\n  }\n  finish { exit }\n}\n`,
      "2:3",
      "at",
    ],
    // On one line, in a function, above a cue that also has its position in parentheses.
    [
      `function play {\n  playVideo(file: "a.mp4") {\n    beforeEnd (1 s) ¦{ say "a" }\n    at (2 s) { exit }\n  }\n}\nplay()\n`,
      "3:5",
      "beforeEnd",
    ],
    [
      `playAudio "a.mp3" {\n  finish ¦{\n    say "a"\n  }\n  at (5 s) { exit }\n}\n`,
      "2:3",
      "finish",
    ],
    // In the cue of another block, which then seems to end early too, and below calls that start a block and are right.
    [
      `${OWN}playAudio "c.mp3" {\n  at (2)\n}\nplayVideo "a.mp4" {\n  at 1 s {\n    at (3)\n    say "a"\n  }\n  at 2 s {\n    playAudio "b.mp3" {\n      at (1 s) ¦{\n        say "b"\n      }\n      finish { say "c" }\n    }\n  }\n  at (5 s) { exit }\n}\n`,
      "14:7",
      "at",
    ],
    // Where the first command goes on with the position, or takes its unit.
    [
      `let clock = timer async 5 s\nplayAudio "a.mp3" {\n  at (1 s) ¦{(clock).stop()\n  }\n  finish { exit }\n}\n`,
      "3:3",
      "at",
    ],
    [
      `let clock = timer async 5 s\nlet n = 2\nplayAudio "a.mp3" {\n  at (n + 1) s¦{clock.stop() }\n  finish { exit }\n}\n`,
      "4:3",
      "at",
    ],
  ] as const) {
    const source = `${meant.replace("¦{", "")}exit\n`;
    assert.deepEqual(errors(source), [[`TSP018 ${place}`, told(word)]], source);
    assert.deepEqual(places(`${meant.replace("¦", "")}exit\n`), [], meant);
  }
  // A right command of the creator's own, where the play line of the next cue is lost.
  const own = (lost: string) =>
    `let at = [timer async 5 s]\nplayAudio "a.mp3" {\n  at [0].stop()\n}\n${lost}  at (5 s) { exit }\n}\nexit\n`;
  assert.deepEqual(errors(own("")), [["TSP018 3:3", told("at")]]);
  assert.deepEqual(places(own('playVideo "b.mp4" {\n')), []);
  const block = (cue: string, next = "at (5 s) { exit }") =>
    `playAudio "a.mp3" {\n  ${cue}\n    say "a"\n  }\n  ${next}\n}\n`;
  // Above it a cue outside its block, below what is no play block, or a play block without a cue.
  for (const above of ["timer async 1 s { at (2 s) }", 'playAudio "b.mp3" { say "b" }'])
    assert.deepEqual(places(`${OWN}${above}\nfinish { say "c" }\n${block("at (1 s)")}`), [
      "TSP001 5:1",
      "TSP018 7:3",
    ]);
  // Where another repair tells it already, its error stays.
  assert.deepEqual(errors(`${block("at 1 s", "finish { exit }")}exit\n`), [
    [
      "TSP018 2:9",
      `A '{' is missing here. A block starts with one '{' and ends with one '}', as in 'if score > 3 { say "Yes" }'.`,
    ],
  ]);
  // A mistake in another statement keeps its error. The script keeps its reading, so the global of the next cue shows none.
  assert.deepEqual(
    places(`${block("at (1 s)", "finish { global score = 1 }")}global score = 2\nwait\n`),
    ["TSP018 2:3", "TSP012 8:5"],
  );
  // So does a comma lost behind a property with the name of an operator, which is not told as one (#9443).
  assert.deepEqual(
    places(`let f = [{ in: 1 }]\nlet v = [f [0].in 2]\n${block("at (1 s)", "finish { exit }")}`),
    ["TSP017 2:19", "TSP018 4:3"],
  );
});

test("a first cue is not told where its '{' alone does not explain the errors", () => {
  const block = (body: string, cue = "at (1 s)") =>
    `playAudio "a.mp3" {\n  ${cue}\n    ${body}\n  }\n  finish { exit }\n}\n`;
  for (const [source, ...expected] of [
    // A word with a capital too many in it, which reads as the word itself.
    [block('Say "a"'), "TSP001 3:5", "TSP001 5:3", "TSP001 6:1"],
    // A second mistake in the same statement: a lost comma, and a number that is not finite.
    [block("let v = { a: 1 b: 2 }"), "TSP017 3:20", "TSP001 5:3", "TSP001 6:1"],
    [block(`let v = 1${"0".repeat(400)}`), "TSP001 5:3", "TSP001 6:1", "TSC001 3:13"],
    // One above the cue in the same statement, the value that 'caption' lacks. The '{' would hide it.
    [
      `let scene = { caption:\nsay ${block('say "a"').replace("playAudio", "playAudio async")}}\n`,
      "TSP012 2:1",
      "TSP017 1:23",
      "TSP001 6:3",
      "TSP001 7:1",
      "TSP001 8:1",
    ],
    // One in another statement that a repair explains, which is not made as well.
    [`let v = [1 2]\n${block('say "a"')}`, "TSP017 1:12", "TSP001 6:3", "TSP001 7:1"],
    // A second '}' too many.
    [`${block('say "a"')}}\n`, "TSP001 5:3", "TSP001 6:1", "TSP001 7:1"],
    // A '}' that lacks as well.
    [`${block('say "a"')}if true {\n  exit\n`, "TSP001 5:3", "TSP001 6:1", "TSP007 9:1"],
    // A '}' where the '{' belongs, which may be the wrong one of the two (#9054).
    [`playAudio "a.mp3" {\n  at (1 s) }\n  finish { exit }\n}\n`, "TSP001 3:3", "TSP001 4:1"],
    // No cue below it in the block: a call of the creator's function, with a '}' too many.
    [`${OWN}playAudio "a.mp3" {\n  at (3)\n  say "a"\n}\n}\nexit\n`, "TSP001 8:1"],
    // The '(' right behind the word makes it a call (V30 §22).
    [`${OWN}${block('say "a"', "at(1 s)")}`, "TSP001 8:3", "TSP001 9:1"],
    // Calls whose own play command lacks the '{': the block above it holds them, and is right.
    [
      `${OWN}playAudio "a.mp3" {\n  at (1)\n  say "a"\n}\nplayVideo "b.mp4"\n  at (3 s) { say "b" }\n  at (5 s) { exit }\n}\n`,
      "TSP002 9:12",
      "TSP002 10:12",
      "TSP001 11:1",
    ],
  ] as const)
    assert.deepEqual(places(source), expected, source);
});
