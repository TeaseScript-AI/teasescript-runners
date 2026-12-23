import assert from "node:assert/strict";
import test from "node:test";

import { compileSource } from "../../src/index.js";

// What the parser says where a statement was complete and its line goes on, or its block does not start (#8114).

/** The errors of `source`, each as its code, its line and column from 1, and its message. */
function errors(source: string): [string, string, string][] {
  return compileSource(source).diagnostics.flatMap(({ severity, code, span, message }) =>
    severity === "error"
      ? [[code, `${span.start.line + 1}:${span.start.column + 1}`, message]]
      : [],
  );
}

test("a slip that ends a statement too early is one error that shows how such a line is written", () => {
  const examples = new Set<string>();
  for (const [message, ...slips] of [
    [
      `Text stands between double quotes, as in 'say "Good girl"'. To show a number from a variable in it, write it as in 'say "Score: \${score}"'.`,
      ["say as vera Good girl, kneel", "1:18"],
      ["showButton Go on", "1:15"],
      ["say score points", "1:11"],
      ["say Good!", "1:9"],
      ["say Listen: kneel", "1:11"],
      // A popup has no pause.
      ["showPopup Take a rest, 5 minutes", "1:16"],
    ],
    [
      `Text stands between double quotes, as in 'say "Good girl"'. A pause or 'instant' after it stands outside them, as in 'say "Good girl", 2 s'.`,
      ["say Stay there, 10 minutes", "1:10"],
      ["say Good girl, instant", "1:10"],
      ["say Good girl, 2", "1:10"],
    ],
    [
      `Text stands between double quotes. An option after it stands outside them, as in 'showButton "Go on", timeout: 2 s'.`,
      ["showButton Go on, timeout: 5 s", "1:15"],
    ],
    [
      `If this word starts a second statement, start a new line before it. If it belongs to the text, the text stands between double quotes, as in 'say "Good girl"'.`,
      ["say Please wait here", "1:12"],
      ["say 1 wait 5 s", "1:7"],
      ["say score wait randomInteger(1..=2) s", "1:11"],
      ["say score score += 1", "1:11"],
      ["say score wait 5 s, instant", "1:11"],
      ["say score greet()", "1:11"],
    ],
    [
      `The text ends at the '"' before this word. For a quote inside a text, write '\\"', as in 'say "She said \\"Hi\\""'. To show a number from a variable in it, write it as in 'say "Score: \${score}"'.`,
      ['say "She said "kneel" to you"', "1:16"],
    ],
    [
      "A number has no comma in it: a decimal has a dot, as in '1.5', and a large number has no separators, as in '1000'. Separate values stand in a list, as in '[2, 3]'.",
      ["let speed = 1,5", "1:14"],
      ["let coins = 1,000.50 + 100", "1:14"],
      // The head of a block asks too.
      ["if 3 > 2,5 { exit }", "1:9"],
    ],
    [
      "A number has no comma in it: a decimal has a dot, as in '1.5 s', and a large number has no separators, as in '1000 ms'.",
      ["wait 1,500 s", "1:7"],
    ],
    [
      "A large number is written without spaces, as in '1000'. Separate values stand in a list, as in '[2, 3]'.",
      ["let size = 640 480", "1:16"],
      ["say 1 000 strokes", "1:7"],
    ],
    [
      "A loop goes through a range of numbers, as in 'for i in 1..=10 { say i }', or through a list, as in 'for i in [1, 3] { say i }'.",
      ["for i in 1,10 { exit }", "1:11"],
    ],
    ["A number has no '_' in it. Write its digits together, as in '1000'.", ["say 1_000", "1:6"]],
    [
      "Numbers are written in decimal digits. '0xFF', for example, is 255.",
      ["let bits = 0b101", "1:13"],
    ],
    [
      `For a colour, write a text, as in '"#00FF00"'. For a number, write decimal digits.`,
      ["let colour = 0xFF0000", "1:15"],
    ],
    [
      "To make a list of a range, put the whole range in parentheses, as in '(2..=4).toList()'.",
      ["let numbers = 1..=5.toList()", "1:21"],
    ],
    [
      `A popup takes named arguments only in parentheses, and its text is called 'message', as in 'showPopup(message: "Ready?", buttonText: "Go")'.`,
      ['showPopup title: "Done"', "1:16"],
      ["showPopup Well done, buttonText: Thanks", "1:16"],
    ],
    [
      `The text of a button comes first and has no name, as in 'showButton "Go", timeout: 2 s'.`,
      ['showButton text: "Go"', "1:16"],
      ["showButton timeout: 5 s", "1:19"],
    ],
    [
      `'in' stands only in a 'for'. To ask whether a list holds a value, write it as in 'bag.contains("key")'.`,
      ['if "key" in bag { bag.add("map") }', "1:10"],
    ],
    [
      `'in' stands only in a 'for'. To ask whether a list lacks a value, write it as in 'not bag.contains("key")'.`,
      ['if "key" not in bag { bag.add("map") }', "1:10"],
      ['let gone = askText("What?") not in bag', "1:29"],
    ],
    [
      `TeaseScript has no choice with '?' and ':'. Use 'if' and 'else', as in 'if score > 3 { say "big" } else { say "small" }'.`,
      ['say score > 3 ? "a" : "b"', "1:15"],
      ["say score ? 1 : 2", "1:11"],
      ['global door = true ? "open" : "closed"', "1:20"],
    ],
    [
      `TeaseScript has no choice with '?' and ':'. Give the variable a plain first value, and choose on the next line, as in 'if score > 3 { size = "big" } else { size = "small" }'.`,
      ['let who = known ? "Ada" : askText("Name?")', "1:17"],
    ],
    [
      `Only the form with parentheses can repeat a timer, as in 'timer(duration: 5 s, async: true, repeat: true) { say "Tick" }'. The script goes on while the timer runs.`,
      ["timer 5 s, repeat", "1:10"],
      ["let t = timer async 5 s repeat { exit }", "1:25"],
    ],
    [
      `Only the form with parentheses can repeat a timer, as in 'timer(duration: 5 s, async: true, display: "hidden", label: "Rest", repeat: true) { say "Tick" }'. The script goes on while the timer runs.`,
      ['timer 5 s "Beat" repeat { exit }', "1:18"],
      ["timer hidden 5 s, repeat { exit }", "1:17"],
    ],
    [
      "Each statement stands on a line of its own. If this word starts a second one, start a new line before it.",
      ['say "First" say "Second"', "1:13"],
      ["let a = 1 b = 2", "1:11"],
      ['say score say "Done"', "1:11"],
      ["exit repeat { exit }", "1:6"],
      // A count makes it a loop.
      ["timer 5 s repeat 3 { exit }", "1:11"],
    ],
  ] as const) {
    for (const [slip, place] of slips)
      assert.deepEqual(
        errors(`${slip}\nexit`).map(([, at, words]) => [at, words]),
        [[place, message]],
        slip,
      );
    for (const [, example] of message.matchAll(/'((?:say|for|if|timer|show\w+)[ (].+?)'(?=[.,])/g))
      examples.add(example!);
  }
  // An example that is a whole statement compiles as it stands.
  for (const example of examples)
    assert.deepEqual(errors(`let score = 3\nlet size = ""\n${example}\nexit`), [], example);
});

test("where no row knows the slip, the error says only what stands wrongly", () => {
  for (const [slip, place, named] of [
    ["let o = new Thing()", "1:13", "'Thing'"],
    ["let version = 1.5.2", "1:18", "'.2'"],
    ["let sure = true ?", "1:17", "'?'"],
    ['say line as vera, "x"', "1:10", "'as'"],
    ["say line instant", "1:10", "'instant'"],
    ['say vera "Hello"', "1:10", "'\"Hello\"'"],
    ['say "a" "b ${1  + 2}"', "1:9", "'\"b ${1  + 2}\"'"],
    ['say "a" """b\nc"""', "1:9", "the text"],
    [`say "a" "${"x".repeat(59)}"`, "1:9", "the text"],
    ['say "Hello" speaker vera', "1:13", "'speaker'"],
    ['if chance(50) { say "a" } end', "1:27", "'end'"],
  ] as const)
    assert.deepEqual(
      errors(`${slip}\nexit`),
      [
        [
          "TSP002",
          place,
          `The statement is already complete before ${named}. Either something is missing there, or ${named} does not belong on this line.`,
        ],
      ],
      slip,
    );
  assert.equal(errors("if true size = 5\nexit")[0]?.[2], "Expected '{' to start the block.");
  assert.equal(errors("while true in { exit }")[0]?.[2], "Expected '{' to start the block.");
  // The text ends at a backtick, and '~=' is read as '!=': the lexer reports both.
  for (const [slip, named] of [
    ["say `Hello`name", "'name'"],
    ['say "a" "${1 ~= 2}"', "the text"],
  ])
    assert.match(errors(`${slip}\nexit`)[1]![2]!, new RegExp(`complete before ${named}\\.`), slip);
});

test("a place that has an error gets no second one, and the next mistake keeps its own", () => {
  for (const [source, places] of [
    ['if true say "big"\nlet = 5', ["TSP018 1:9", "TSP013 2:5"]],
    ['if true\n  say "big"\nlet = 5', ["TSP018 2:3", "TSP013 3:5"]],
    ["wait 5 sec now", ["TSP033 1:8", "TSP002 1:12"]],
    ["exit ~= 1", ["TSP037 1:6"]],
    // Two closers missing at one place are two mistakes.
    ["let v = max(1, max(2, 3", ["TSP017 1:24", "TSP017 1:24"]],
  ] as const)
    assert.deepEqual(
      errors(`${source}\nexit`).map(([code, place]) => `${code} ${place}`),
      places,
      source,
    );
});
