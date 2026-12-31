import assert from "node:assert/strict";
import test from "node:test";

import { compileSource } from "../../src/index.js";
import { playValid } from "../helpers/runtime/emitted-play.js";

// What the parser says where no statement starts with the first word or sign of a line (#8114).

/** The first error of `source`: its code, its line and column from 1, and its message. */
function firstError(source: string): [string, string, string] | undefined {
  const error = compileSource(source).diagnostics.find(({ severity }) => severity === "error");
  if (error === undefined) return undefined;
  const { line, column } = error.span.start;
  return [error.code, `${line + 1}:${column + 1}`, error.message];
}

const OPERATOR_FIRST =
  "No statement starts with an operator, such as '+', '..' or 'and'. To go on with the value above, move the operator directly after that value, before any comment, or put the whole value in parentheses.";
const HANDLE = `A sound, a video or a timer is controlled through the variable that holds it, as in 'let music = playAudio async "song.mp3"' and later 'music.pause()', 'music.resume()' or 'music.stop()'. A function of the script runs with parentheses after its name, as in 'openDoor()'.`;

test("a wrong first word or sign is answered with how such a line is written", () => {
  for (const [message, ...slips] of [
    [
      "This word is no command. If it should be one, check its spelling, capital letters included. A function runs only with parentheses after its name, as in 'openDoor()'.",
      ["openDoor", "TSP001 1:1"],
      ["procedure", "TSP001 1:1"],
      ["record", "TSP001 1:1"],
      ["if chance(50) { openDoor }", "TSP001 1:17"],
    ],
    [
      `This word is no command. If it should be one, check its spelling, capital letters included. A function takes its values in parentheses, as in 'openDoor("main")', and a variable gets a value with '=', as in 'score = 20'.`,
      ['sya "Hello"', "TSP001 1:1"],
      ["openDoor door", "TSP001 1:1"],
      ["wihle true { exit }", "TSP001 1:1"],
      ["round 2.5", "TSP001 1:1"],
      ['loop { say "x" }', "TSP001 1:1"],
    ],
    [
      "This '}' closes nothing. If there is an error before it, correct that first. Otherwise a '}' above it closes its block too early, this one is too many, or the line that should open its block is missing.",
      ["}", "TSP001 1:1"],
      ["if true { exit } }", "TSP002 1:18"],
    ],
    [
      "To give a variable a new value, leave out 'set', as in 'score = 20'. A new variable takes 'let', as in 'let score = 20'. Only a set of values has 'set' before it, as in 'let tags = set[\"red\", \"blue\"]'.",
      ["set score = 20", "TSP017 1:5"],
      ["if true { set score += 5 }", "TSP017 1:15"],
    ],
    [
      "Only '+=' and '-=' calculate and store at once. For another calculation, write the variable again after '=', as in 'score = score * (2 + 1)'.",
      ["score *= 2", "TSP012 1:8"],
      ["score /= 2", "TSP012 1:8"],
      ["score %= 2", "TSP012 1:8"],
    ],
    [
      "Only '+=' and '-=' calculate and store at once. For a power, write the variable again after '=', as in 'score = pow(score, 2)'.",
      ["score **= 2", "TSP012 1:8"],
    ],
    [
      `A function starts with 'function' instead of 'procedure', as in 'function greet(name) { say "Hi \${name}" }'.`,
      ["procedure greet { exit }", "TSP001 1:1"],
    ],
    [
      "An object has no 'record' before it, as in 'let result = { points: 4 }'. Its fields need no declaration.",
      ["record { a: 1 }", "TSP001 1:1"],
      ["record point { a: 1 }", "TSP001 1:1"],
      ["record point = { a: 1 }", "TSP001 1:1"],
      ["let point = record { a: 1 }", "TSP002 1:20"],
    ],
    [
      HANDLE,
      ["stop music", "TSP001 1:1"],
      ['pause "a.mp3"', "TSP001 1:1"],
      ["resume", "TSP001 1:1"],
    ],
    [`'exit' ends the Tease, and 'break' leaves a loop. ${HANDLE}`, ["stop", "TSP001 1:1"]],
    [
      `To wait, write how long, as in 'wait 5 s'. ${HANDLE}`,
      ["pause", "TSP001 1:1"],
      ["pause 5 s", "TSP001 1:1"],
    ],
    [
      OPERATOR_FIRST,
      ["let a = 1\n+ 2", "TSP016 2:1"],
      ["let a = 1\n-(2)", "TSP016 2:1"],
      ["let a = [1]\n+ [2]", "TSP016 2:1"],
      ["let a = 1\n< a", "TSP001 2:1"],
      ["* 2", "TSP001 1:1"],
      ["let a = 1\n* 2", "TSP001 2:1"],
      ["let a = 1\n..3", "TSP001 2:1"],
      ["let a = true\nand false", "TSP001 2:1"],
      // The head of a block asks too.
      ["if true\nand true { exit }", "TSP018 2:1"],
    ],
    ...(
      [
        ["and", "&&"],
        ["or", "||"],
        ["otherwise", "??"],
      ] as const
    ).map(
      ([word, symbol]) =>
        [
          `Replace '${symbol}' with '${word}'. No statement starts with '${word}', so to go on with the value above, move it directly after that value, before any comment, or put the whole value in parentheses.`,
          [`let a = b\n${symbol} c`, "TSP001 2:1"],
        ] as const,
    ),
    [
      `'askImage' takes its question and its options in parentheses, as in 'askImage("Show me your shoes", hint: "In daylight")'.`,
      ['askImage "Show me"', "TSP001 1:1"],
      ['let image = askImage "Show me"', "TSP002 1:22"],
    ],
    [
      `'takePhoto' needs parentheses after it, as in 'takePhoto()'. Tags stand in them, as in 'takePhoto(tags: ["face"])'.`,
      ["takePhoto", "TSP001 1:1"],
      ['let photo = takePhoto tags: ["face"]', "TSP002 1:23"],
    ],
    [
      "'showCamera' shows the camera in a window of its own, and 'showCamera stage' shows it over the stage image. It takes nothing else.",
      ["showCamera window", "TSP002 1:12"],
    ],
    [
      "'hideCamera' takes nothing after it. It hides every camera view.",
      ["hideCamera view", "TSP002 1:12"],
    ],
  ] as const)
    for (const [slip, place] of slips) {
      const [code, at, words] = firstError(`${slip}\nexit`) ?? [];
      assert.deepEqual([`${code} ${at}`, words], [place, message], slip);
    }
});

test("each line that these sentences show compiles", () => {
  for (const line of [
    "openDoor()",
    'openDoor("main")',
    "score = 20",
    'let tags = set["red", "blue"]',
    "wait 5 s",
    "score = score * (2 + 1)",
    "score = pow(score, 2)",
    'function greet(name) { say "Hi ${name}" }',
    "let result = { points: 4 }",
    'let music = playAudio async "song.mp3"\nmusic.pause()\nmusic.resume()\nmusic.stop()',
    'askImage("Show me your shoes", hint: "In daylight")',
    "takePhoto()",
    'takePhoto(tags: ["face"])',
    "showCamera stage",
  ])
    assert.equal(
      firstError(
        `let score: number = 3\nfunction openDoor(which = "main") { say which }\n${line}\nexit`,
      ),
      undefined,
      line,
    );
  // An operator directly after the value above, or parentheses, carries the value over the line break.
  for (const operator of ["+", "-", "*", "/", "%", "..", "..=", "==", "!=", "<", ">=", "is"]) {
    const right = operator === "is" ? "integer" : "2";
    const source = `let a = 1 ${operator}\n${right}\nlet b = (1\n${operator} ${right})\nexit`;
    assert.equal(firstError(source), undefined, operator);
  }
});

test("the advice on an operator keeps the whole value where a comment ends the line above", () => {
  const play = (lines: string) => `function tax { return 3 }\n${lines}\nsay score, instant\nexit`;
  assert.equal(firstError(play("let score = 10 // before tax\n- tax()"))?.[2], OPERATOR_FIRST);
  for (const followed of [
    "let score = 10 - // before tax\ntax()",
    "let score = (10 // before tax\n- tax())",
  ])
    assert.deepEqual(playValid(play(followed)).said, ["7"], followed);
});

test("a first word or sign that may be another slip keeps the general answer", () => {
  for (const [slip, answer] of [
    // A name of the engine that is not built, or that is no function, is spelt right.
    ['notify "Hello"', /^Expected a supported/],
    ['vera: "Hello"', /^Expected a supported/],
    ["**kneel** now", /^Expected a supported/],
    ["noInterrupts { exit }", /^Expected a supported/],
    ["<p>Hello", /^Expected a supported/],
    ["& ready", /^Expected a supported/],
    ["| ready", /^Expected a supported/],
    ["? ready", /^Expected a supported/],
    ["--count", /^Only function or method calls/],
    ["score == 5", /^Only function or method calls/],
    // An operator inside a line.
    ["if true { + 2 }", /^Only function or method calls/],
    // What is chosen anew each time cannot be written twice.
    ["players.random().score *= 3", /^Expected an expression after/],
    ["scores[pick()] *= 3", /^Expected an expression after/],
    ["let double = score *= 2", /^Expected an expression after/],
    // A property that has the name of a command.
    ["let on = config.showCamera false", /^The statement is already complete/],
    ["let on = config.record { a: 1 }", /^The statement is already complete/],
    ["let a = set score", /^Expected '\['/],
    ["set = 5", /^Expected '\['/],
    ["score ** 3", /^Expected an expression after/],
    ["if true } exit }", /^Expected '\{'/],
  ] as const)
    assert.match(firstError(`${slip}\nexit`)?.[2] ?? "", answer, slip);
});
