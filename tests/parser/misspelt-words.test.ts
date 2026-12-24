import assert from "node:assert/strict";
import test from "node:test";

import { compileSource } from "../../src/index.js";
import { playValid } from "../helpers/runtime/emitted-play.js";

// What a misspelt word at the start of a line was meant as, and the advice on forms beside it (#8114, step 3a).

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
      `Did you mean the function 'openDoor'? A function takes its values in parentheses, as in 'openDoor("main")'.`,
      `openDoor("back")\n${door}`,
      ["back"],
    ],
    [
      "scroe 20\nlet score = 3",
      "Did you mean the variable 'score'? A variable gets a value with '=', as in 'score = 20'.",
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

test("a form beside a known slip hears how it is written, and that line compiles", () => {
  const clock =
    "A length of time has no ':' in it. Write it in one unit, as in '90 s' for a minute and a half, or '90 min' for an hour and a half.";
  const path = `The path of a file stands between double quotes, as in 'goto "rooms/hall.tease"' or 'call "rooms/hall.tease"'.`;
  for (const [slip, place, message, followed] of [
    [
      "box.size *= 2",
      "TSP012 2:11",
      "Only '+=' and '-=' calculate and store at once. For another calculation, write the property again after '=', as in 'box.size = box.size * (2 + 1)'.",
      "box.size = box.size * (2 + 1)",
    ],
    [
      "box.lid.size **= 2",
      "TSP012 2:15",
      "Only '+=' and '-=' calculate and store at once. For a power, write the property again after '=', as in 'box.size = pow(box.size, 2)'.",
      "box.size = pow(box.size, 2)",
    ],
    [
      'label "cellar"',
      "TSP039 2:7",
      "The name of a label is one word without quotes, as in 'label darkRoom'. A 'goto' takes the same word, as in 'goto darkRoom'.",
      null,
    ],
    [
      "label cellar:",
      "TSP002 2:13",
      "A label is only 'label' and its name, without ':' after it, as in 'label darkRoom'. The next statement starts on a new line.",
      null,
    ],
    [
      "goto rooms/hall",
      "TSP002 2:11",
      `${path} The name of a label is one word, without a sign such as '/' in it, as in 'goto darkRoom'.`,
      null,
    ],
    ["goto dark hall.tease", "TSP002 2:11", path, null],
    [
      "let rest = 1:30",
      "TSP002 2:13",
      `No value is written as two numbers with ':' between them. A length of time has one unit, as in '90 s' for a minute and a half. A time of day is made from text, as in 'toTime("18:30")'. A ratio is a division, as in '16 / 9'.`,
      'let rest = toTime("18:30")',
    ],
    ["timer(duration: 1:30)", "TSP017 2:18", clock, "timer(duration: 90 s)"],
    [
      "if chance(max(box.size, 1) * 2%) { exit }",
      "TSP012 2:32",
      "'chance' takes a percentage as a plain number, without '%', as in 'chance(50)'.",
      "if chance(max(box.size, 1) * 2) { exit }",
    ],
  ] as const) {
    assert.deepEqual(firstError(`let box = { size: 2 }\n${slip}\nexit`), [place, message], slip);
    if (followed !== null)
      assert.equal(firstError(`let box = { size: 2 }\n${followed}\nexit`), undefined, followed);
  }
  assert.match(firstError("pause (2..5) s\nexit")?.[1] ?? "", /^To wait, write how long/);
  // A value of another call, or in a text, is no chance.
  for (const source of ["say chance(max(2%, 3))", 'say chance("${50%}")'])
    assert.match(firstError(`${source}\nexit`)?.[1] ?? "", /^Expected an expression after/, source);
});
