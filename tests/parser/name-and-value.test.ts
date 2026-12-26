import assert from "node:assert/strict";
import test from "node:test";

import { compileSource } from "../../src/index.js";

// What the parser says to a `=` where `:` belongs after a name (#8114, step 2f; #1147).

/** The errors of `source` in the order of the file, each as its code with its line and column from 1, and its message. */
function errors(source: string): [string, string][] {
  return compileSource(source)
    .diagnostics.filter(({ severity }) => severity === "error")
    .sort((left, right) => left.span.start.offset - right.span.start.offset)
    .map(({ code, span, message }) => [
      `${code} ${span.start.line + 1}:${span.start.column + 1}`,
      message,
    ]);
}

const COLON = "':' stands between a name and its value, not '=', as in";
const COMPARE = " To compare two values, write '=='.";

test("a '=' after a name hears that ':' belongs there, with an example that compiles, and its own line where that is all it needs", () => {
  const examples = new Set<string>();
  for (const [message, example, ...slips] of [
    [
      `In an object, ${COLON} '{ size: 1 }'.`,
      "let box = { size: 1 }",
      ["let box = { weight = 4 }", "TSP005 1:20", "let box = { weight: 4 }"],
    ],
    [
      `In a dict, ${COLON} 'dict{ "tea": 2 }'.`,
      'let prices = dict{ "tea": 2 }',
      ['let prices = dict{ "milk" = 1 }', "TSP005 1:27", 'let prices = dict{ "milk": 1 }'],
    ],
    [
      `In a speaker's block, ${COLON} 'firstName: "Vera"'.`,
      'speaker vera {\n  firstName: "Vera"\n}',
      ['speaker ann {\n  firstName = "Ann"\n}', "TSP005 2:13", 'firstName: "Ann"'],
      [
        'speaker ann {\n  firstName: "Ann"\n  textColor = "red"\n}',
        "TSP005 3:13",
        'textColor: "red"',
      ],
    ],
    [
      `In the options of a message, ${COLON} 'say prose(align: "center") "Hello"'.`,
      'say prose(align: "center") "Hello"',
      ['say bubble(color = "red") "Go"', "TSP005 1:18", 'say bubble(color: "red") "Go"'],
    ],
    [
      `In a call, ${COLON} 'greet(name: "Bo")'.${COMPARE}`,
      'function greet(name) { say name }\ngreet(name: "Bo")',
      ["let four = twice(n = 2)", "TSP005 1:20", "let four = twice(n: 2)"],
      // As a statement, where the assignment that seems to follow stands first.
      ['greet(\n  who = "Bo"\n)', "TSP005 2:7", 'who: "Bo"'],
      // In a condition too, where `==` alone would not do.
      ['if same(who = "Bo") { exit }', "TSP005 1:13", 'if same(who: "Bo") { exit }'],
      // A name that no value starts with.
      ["let a = max(repeat = 3)", "TSP005 1:20", "let a = max(repeat: 3)"],
    ],
    [
      `In a call, ${COLON} 'playAudio(file: "sounds/bell.mp3", volume: 0.5)'.`,
      'playAudio(file: "sounds/bell.mp3", volume: 0.5)',
      [
        'playAudio(file: "a.mp3", volume = 1)',
        "TSP005 1:33",
        'playAudio(file: "a.mp3", volume: 1)',
      ],
    ],
    [
      `In a call, ${COLON} 'playVideo(file: "videos/intro.mp4", volume: 0.5)'.`,
      'playVideo(file: "videos/intro.mp4", volume: 0.5)',
      [
        'playVideo(file: "a.mp4", repeat = 3 times)',
        "TSP005 1:33",
        'playVideo(file: "a.mp4", repeat: 3 times)',
      ],
    ],
    [
      `'playAudio' takes named options only in parentheses. There, ${COLON} 'playAudio(file: "sounds/bell.mp3", volume: 0.5)'.`,
      'playAudio(file: "sounds/bell.mp3", volume: 0.5)',
      ['playAudio "a.mp3", volume = 1', "TSP002 1:18"],
      ["playAudio settings.playVideo, volume = 1", "TSP002 1:29"],
    ],
    [
      `'playVideo' takes named options only in parentheses. There, ${COLON} 'playVideo(file: "videos/intro.mp4", volume: 0.5)'.`,
      'playVideo(file: "videos/intro.mp4", volume: 0.5)',
      ['playVideo "a.mp4", volume = 1', "TSP002 1:18"],
    ],
    [
      `'showPopup' takes options only in parentheses, and its text is called 'message'. There, ${COLON} 'showPopup(message: "Ready?", buttonText: "Go")'.`,
      'showPopup(message: "Ready?", buttonText: "Go")',
      ['showPopup "Done", buttonText = "Next"', "TSP032 1:17"],
      ['let done = showPopup "Done", buttonText = "Next"', "TSP002 1:28"],
    ],
    [
      `In the options of a button, ${COLON} 'showButton "Go on", timeout: 5 s'.`,
      'showButton "Go on", timeout: 5 s',
      ['showButton "Go", background = "red"', "TSP005 1:29", 'showButton "Go", background: "red"'],
      [
        'let on = showButton "Go", timeout = 5 s',
        "TSP005 1:35",
        'let on = showButton "Go", timeout: 5 s',
      ],
    ],
    [
      `In the options of a button, ${COLON} 'showPermanentButton "Stop", persist: true { goto stopped }'.`,
      'showPermanentButton "Stop", persist: true { goto stopped }\nlabel stopped',
      [
        'showPermanentButton "Out", persist = true { exit }',
        "TSP005 1:36",
        'showPermanentButton "Out", persist: true { exit }',
      ],
    ],
  ] as const) {
    for (const [slip, place, line] of slips) {
      const compares = message.endsWith(COMPARE) ? COMPARE : "";
      const rule = message.slice(0, message.length - compares.length);
      const told = line === undefined ? message : `${rule} Write '${line}'.${compares}`;
      assert.deepEqual(errors(`${slip}\nexit`)[0], [place, told], slip);
    }
    examples.add(example);
  }
  for (const example of examples) assert.deepEqual(errors(`${example}\nexit`), [], example);
});

test("a '=' that is no name's keeps the error it had", () => {
  for (const [source, place, words] of [
    // After a `(` that nothing closes, the line is the next statement.
    ['let next = random(\nlog = "x"', "TSP017 2:5", "Expected ')' after"],
    ['if true {\n  let next = random(\n  log = "x"\n}', "TSP017 3:7", "Expected ')' after"],
    ["greet(1) = 2", "TSP015 1:1", "The left side of an assignment"],
    // A second variable, not an option of the command before it.
    ['let song = playAudio async "a.mp3", b = 2', "TSP002 1:35", "is already complete before ','"],
    // No command, but a property named like one.
    ['let x = { playAudio: "a" }, volume = 5', "TSP002 1:27", "is already complete before ','"],
    ['showButton "Go", colour = "red"', "TSP032 1:16", "only 'background:' and 'timeout:'"],
    ['let names = { "Ada", "Bo" }', "TSP004 1:15", "Expected an object property name."],
  ] as const) {
    const [first] = errors(`${source}\nexit`);
    assert.equal(first?.[0], place, source);
    assert.ok(first[1].includes(words), first[1]);
  }
  // Only the statement that ends where a command ended hears of that command's options.
  const later = errors('greet(playAudio "a.mp3", volume = 1)\nlet b = 1, c = 2\nexit').at(-1);
  assert.equal(later?.[0], "TSP002 2:10");
  assert.ok(later[1].includes("is already complete before ','"), later[1]);
  // The command needs parentheses first, so the line with only the `:` is not shown.
  assert.ok(!errors('greet(playAudio "a.mp3", volume = 1)\nexit')[0]![1].includes(" Write '"));
  // A name that no value starts with hears it once.
  for (const source of ["playAudio(repeat = 3 times)\nexit", "let a = max(repeat = 3)\nexit"])
    assert.equal(errors(source).filter(([, words]) => words.includes(COLON)).length, 1, source);
});
