import assert from "node:assert/strict";
import test from "node:test";

import { parse } from "../../src/parser.js";

/** The diagnostics of `source`, each as `CODE line:column message`. */
function errorsOf(source: string): string[] {
  return parse(source).diagnostics.map(
    ({ code, span, message }) =>
      `${code} ${span.start.line + 1}:${span.start.column + 1} ${message}`,
  );
}

const duration = (after: string) =>
  `Expected a timer duration such as '30 s' or '(5..10) s' after '${after}'.`;
const blockNeedsAsync = " A timer with a block needs 'async'.";
const valueNeedsAsync = " A timer kept in a variable or used as a value needs 'async'.";
const range = "A range case needs a number literal on each side, such as 1..5 or 1..=5.";

test("a timer or wait without its duration asks for it, and its block is read", () => {
  // `let = 5` is the second mistake, which must still be reported.
  const slips: readonly (readonly [string, string])[] = [
    ["timer { let = 5 }", `TSP012 1:7 ${duration("timer async")}${blockNeedsAsync}`],
    ["let t = timer async {\n  let = 5\n}", `TSP012 1:21 ${duration("timer async")}`],
    [
      "wait {\n  let = 5\n}",
      "TSP012 1:6 Expected a duration such as '5 s' after 'wait'. A wait has no block, so write the statements on the lines after it, without '{' and '}'.",
    ],
  ];
  for (const [source, expected] of slips) {
    const [first, second, ...more] = errorsOf(`${source}\nexit`);
    assert.equal(first, expected, source);
    assert.match(second!, /^TSP013 .* after 'let'\.$/, source);
    assert.deepEqual(more, [], source);
  }
  assert.deepEqual(errorsOf("timer async {}\nexit"), [`TSP012 1:13 ${duration("timer async")}`]);
  assert.deepEqual(errorsOf("let t = timer\nexit"), [
    `TSP012 1:14 ${duration("timer async")}${valueNeedsAsync}`,
  ]);
});

test("a word of a short timer that stands wrongly before its duration gets an error that says where it goes", () => {
  const hiddenAsync =
    "'async' is in the wrong place. Write 'timer async hidden' and then the duration.";
  const slips: readonly (readonly [string, ...string[]])[] = [
    ["timer hidden async 5 s", `1:14 ${hiddenAsync}`],
    ['timer hidden async 5 s "Hold" { say "x" }', `1:14 ${hiddenAsync}`],
    [
      "let t = timer visible hidden 5 s",
      `1:23 A timer has one display. Keep 'visible' or 'hidden', not both.${valueNeedsAsync}`,
    ],
    [
      "timer hidden hidden 5 s",
      "1:14 This timer already has 'hidden'. Leave out the second 'hidden'.",
    ],
    // Each word that was written is named: neither display is dropped by the advice on `async`.
    [
      "timer visible async hidden 5 s",
      "1:15 'async' is in the wrong place. Write 'timer async visible' and then the duration.",
      "1:21 A timer has one display. Keep 'visible' or 'hidden', not both.",
    ],
  ];
  for (const [source, ...expected] of slips)
    assert.deepEqual(
      errorsOf(`${source}\nexit`),
      expected.map((error) => `TSP002 ${error}`),
      source,
    );
});

test("a word of a timer stays a variable where no number follows it", () => {
  // The second line's start on the same line, or a duration that is a variable itself.
  for (const [rest, message] of [
    [
      "limit = 3",
      "Each statement stands on a line of its own. If this word starts a second one, start a new line before it.",
    ],
    [
      "long",
      "The statement is already complete before 'long'. Either something is missing there, or 'long' does not belong on this line.",
    ],
  ] as const)
    assert.deepEqual(
      errorsOf(`timer hidden async ${rest}\nexit`),
      [`TSP002 1:20 ${message}`],
      rest,
    );
});

test("a range case without a side gets one error, and its block is read", () => {
  const slips: readonly (readonly [string, string])[] = [
    ["case 5.. { let = 5 }", "1:17"],
    ["case 1, 8..=\n{ let = 5 }", "1:20"],
    ["case ..5 { let = 5 }", "1:17"],
    ["case 5.., 9 { let = 5 } default { exit }", "1:17"],
  ];
  for (const [clause, place] of slips) {
    const [first, second, ...more] = errorsOf(`switch x { ${clause} }`);
    assert.equal(first, `TSP012 ${place} ${range}`, clause);
    assert.match(second!, /^TSP013 .* after 'let'\.$/, clause);
    assert.deepEqual(more, [], clause);
  }
});

test("what the language reads as a duration, an argument or an object keeps its reading", () => {
  const scripts = [
    // Variables named like a timer's words.
    "timer hidden async",
    'timer hidden async "Hold"',
    'timer hidden async { say "x" }',
    'let t = timer async visible hidden { say "x" }',
    "timer visible hidden min",
    // An object in place of a duration or a range's end, which later checks refuse.
    "timer { a: 1 }",
    'switch x { case 5..{ a: 1 } { say "x" } }',
    // An expression that starts with a text or an object, which compiles.
    'timer "abc".length s',
    "wait { a: 5 }.a s",
    // A label in place of the duration, which later checks refuse.
    'let l = [timer async "Hold"]',
  ];
  for (const source of scripts) assert.deepEqual(errorsOf(`${source}\nexit`), [], source);
  assert.deepEqual(errorsOf('timer { "a": 1 }\nexit'), [
    `TSP004 1:9 The names in an object stand without quotes, as in '{ size: 1 }'. A dict takes names in quotes, as in 'dict{ "tea": 2 }'.`,
  ]);
});
