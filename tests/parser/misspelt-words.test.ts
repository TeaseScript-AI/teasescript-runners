import assert from "node:assert/strict";
import test from "node:test";

import { compileSource } from "../../src/index.js";
import { playValid } from "../helpers/runtime/emitted-play.js";

// What a misspelt word at the start of a line was meant as (#8114, step 3a).

/** The first error of `source`: its code, its line and column from 1, and its message. */
function firstError(source: string): readonly [string, string] | undefined {
  const error = compileSource(source).diagnostics.find(({ severity }) => severity === "error");
  if (error === undefined) return undefined;
  const { line, column } = error.span.start;
  return [`${error.code} ${line + 1}:${column + 1}`, error.message];
}

const ALONE = "If not, a function runs only with parentheses after its name, as in 'openDoor()'.";
const VALUED = `If not, a function takes its values in parentheses, as in 'openDoor("main")', and a variable gets a value with '=', as in 'score = 20'.`;
const COMPLETE =
  "The statement is already complete before '{'. Either something is missing there, or '{' does not belong on this line.";

test("a misspelt word of the language is asked about first, and the word asked about is right", () => {
  for (const [slip, meant, place, message] of [
    // The script's own name is further away.
    [
      'shwoImage "a.jpg"\nfunction showSImage(x) { say x }',
      "showImage",
      "TSP001 1:1",
      `Did you mean 'showImage'? ${VALUED}`,
    ],
    // A second letter that is wrong beside the capital.
    ["Wiat 5 s", "wait", "TSP001 1:1", `Did you mean 'wait'? ${VALUED}`],
    ['repaet 3 {\n  say "x"\n}', "repeat", "TSP001 1:1", `Did you mean 'repeat'? ${VALUED}`],
    [
      'if true { say "a" }\nesle\n{ say "b" }',
      "else",
      "TSP001 2:1",
      `Did you mean 'else'? ${ALONE}`,
    ],
    ["exti", "exit", "TSP001 1:1", `Did you mean 'exit'? ${ALONE}`],
    [
      'lgobal function f { say "x" }',
      "global",
      "TSP001 1:1",
      "Did you mean 'global'? Expected a supported TeaseScript statement.",
    ],
    [
      "wiat (2..5) s",
      "wait",
      "TSP016 1:1",
      "Did you mean 'wait'? Only function or method calls may be used as expression statements.",
    ],
    [
      "function f {\n  retrun -1\n}",
      "return",
      "TSP016 2:3",
      "Did you mean 'return'? Only function or method calls may be used as expression statements.",
    ],
    [
      'repaet (3) {\n  say "x"\n}',
      "repeat",
      "TSP002 1:12",
      `Did you mean 'repeat' before the parentheses? ${COMPLETE}`,
    ],
    [
      'if true { say "a" } esle { say "b" }',
      "else",
      "TSP002 1:21",
      "Did you mean 'else'? The statement is already complete before 'esle'. Either something is missing there, or 'esle' does not belong on this line.",
    ],
  ] as const) {
    assert.deepEqual(firstError(`${slip}\nexit`), [place, message], slip);
    const written = /shwoImage|Wiat|wiat|repaet|esle|exti|lgobal|retrun/;
    assert.equal(firstError(`${slip.replace(written, meant)}\nexit`), undefined, meant);
  }
});

test("a name of the script is asked about with how it is used", () => {
  const door = 'function openDoor(which = "main") { say which, instant }';
  for (const [slip, message, followed, said] of [
    [
      `opnDoor\n${door}`,
      "Did you mean the function 'openDoor'? A function runs only with parentheses after its name, as in 'openDoor()'.",
      `openDoor()\n${door}`,
      ["main"],
    ],
    [
      `opnDoor "back"\n${door}`,
      `Did you mean the function 'openDoor'? A function takes its values in parentheses, as in 'openDoor("main")', and a variable gets a value with '=', as in 'score = 20'.`,
      `openDoor("back")\n${door}`,
      ["back"],
    ],
    [
      "scroe 20\nlet score = 3",
      `Did you mean the variable 'score'? A function takes its values in parentheses, as in 'openDoor("main")', and a variable gets a value with '=', as in 'score = 20'.`,
      "let score = 3\nscore = 20\nsay score, instant",
      ["20"],
    ],
  ] as const) {
    assert.equal(firstError(`${slip}\nexit`)?.[1], message, slip);
    assert.deepEqual(playValid(followed.replace(/(\nfunction|$)/, "\nexit$1")).said, said);
  }
});

test("nothing is asked about a word that is right, too short, or nearest to two names or a misfit", () => {
  for (const source of [
    // Declared below, also under a name that is near a word of the language.
    'waits 5\nfunction waits(n) { say "x" }',
    'Wait 5\nfunction Wait(n) { say "x" }',
    // A type of the language, and near 'timer'.
    'time "18:30"',
    // The nearest name has three letters, or two, also where only capitals differ.
    "lett x = 5",
    "HP 5\nlet hp = 1",
    // An earlier name of a command.
    'chosse "A"',
    // Two functions are equally near, and one of a series is another thing.
    'doorC\nfunction doorA { say "a" }\nfunction doorB { say "b" }',
    'room3 "x"\nfunction room1(x) { say x }',
    // The variable is as near as 'const' or 'say', and to store in it would run.
    "cosnt limit = 5\nlet count = 0",
    'says "two days"\nlet days = "Monday"',
    // A variable is no statement by itself, and a speaker starts none.
    "scroe\nlet score = 3",
    'vear "Hello"\nspeaker vera { name: "Vera" }',
    'Dave "Hello"\nspeaker dave { name: "Dave" }',
    // No block follows a 'save': the word may name a function.
    'wave(times) { say "x" }',
    // The chain has its last branch, or none.
    'if true { say "a" } else { say "b" }\nesle { say "c" }',
    'if true { say "a" } else { say "b" } esle { say "c" }',
    'esle { say "c" }',
    "fallback\nfunction fallBack { exit }",
  ])
    assert.doesNotMatch(firstError(`${source}\nexit`)?.[1] ?? "", /Did you mean/, source);
});
