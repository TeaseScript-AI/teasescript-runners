import assert from "node:assert/strict";
import test from "node:test";

import { compileSource } from "../../src/index.js";

// A range or `empty` after `is`, and a comma for a decimal point (#8114).

/** Each error of `source` as its code with its line and column from 1, and its message. */
function errors(source: string): string[] {
  return compileSource(source)
    .diagnostics.filter(({ severity }) => severity === "error")
    .map(
      ({ code, span, message }) =>
        `${code} ${span.start.line + 1}:${span.start.column + 1} ${message}`,
    );
}

/** Asserts that `source` has one error, with `said`, and that `repaired`, written as it says, compiles. */
function hears(source: string, said: string, repaired: string): void {
  assert.deepEqual(errors(source), [said], source);
  assert.deepEqual(errors(repaired), [], repaired);
}

const SCORE = (use: string) => `let score = 3\n${use}\nexit`;
const NAMES = (use: string) => `let names = ["Ann"]\n${use}\nexit`;

test("a range after 'is' hears the two comparisons that test it", () => {
  const inside = (place: string, range: string, last: string) =>
    `TSP021 ${place} 'is' checks a type. To test whether a number lies in a range, compare it with both ends, as in '(score >= 2 and score ${last} 4)' for '${range}'. To compare two ranges, use '=='.`;
  hears(
    SCORE('let low = 2\nif (score) is -low..4 { say "in" }'),
    inside("3:15", "2..4", "<"),
    SCORE('let low = 2\nif (score >= -low and score < 4) { say "in" }'),
  );
  hears(
    SCORE("while score is (2..=4) { score += 1 }"),
    inside("2:16", "2..=4", "<="),
    SCORE("while (score >= 2 and score <= 4) { score += 1 }"),
  );
  hears(
    SCORE('if score is not 2..4 { say "out" }'),
    `TSP021 2:17 'is not' checks a type. To test whether a number lies outside a range, compare it with both ends, as in 'not (score >= 2 and score < 4)' for '2..4'. To compare two ranges, use '!='.`,
    SCORE('if not (score >= 2 and score < 4) { say "out" }'),
  );
});

test("a range after 'case is' hears the range case, and 'if' where a case has none", () => {
  const CASE = (test: string) =>
    SCORE(`let low = 2\nswitch score {\n  case ${test} { say "a" }\n  default { say "b" }\n}`);
  const said = (range: string, last: string) =>
    `TSP021 4:11 'case is' checks a type. To match the numbers in a range, leave out 'is', as in 'case ${range}'. A range in a case has a written number on each side. With a variable there, use 'if' and compare with both ends, as in 'if (score >= 2 and score ${last} 4)'. To compare two ranges, use 'if' and '=='.`;
  hears(CASE("is -2..4"), said("2..4", "<"), CASE("-2..4"));
  hears(
    CASE("is low..=4"),
    said("2..=4", "<="),
    SCORE('let low = 2\nif (score >= low and score <= 4) { say "a" } else { say "b" }'),
  );
  hears(
    CASE("is not (2..4)"),
    `TSP021 4:15 'case is not' checks a type. To match the numbers outside a range, use 'if' in place of the 'switch' and compare with both ends, as in 'if not (score >= 2 and score < 4)' for '2..4'. To compare two ranges, use 'if' and '!='.`,
    SCORE('if not (score >= 2 and score < 4) { say "a" } else { say "b" }'),
  );
});

test("'empty' after 'is' hears the length and null, and that it may be a variable", () => {
  hears(
    NAMES('if names is empty { say "none" }'),
    "TSP021 2:13 'is' checks a type, and 'empty' is not one. A text, a list, a set or a dict is empty when its length is 0, as in 'names.length == 0' or '(first + last).length == 0'. A missing value equals null, as in 'names == null'. To compare with a variable, use '==', as in 'names == others'.",
    NAMES('if names.length == 0 { say "none" }'),
  );
  hears(
    NAMES("while names is not Empty { names.removeLast() }"),
    "TSP021 2:20 'is not' checks a type, and 'Empty' is not one. A text, a list, a set or a dict is not empty when its length is above 0, as in 'names.length > 0' or '(first + last).length > 0'. A value that is there does not equal null, as in 'names != null'. To compare with a variable, use '!=', as in 'names != others'.",
    NAMES("while names.length > 0 { names.removeLast() }"),
  );
  const CASE = (test: string) =>
    `let names: string? = load("name", default: null)\nswitch names { case ${test} { say "a" } default { say "b" } }\nexit`;
  hears(
    CASE("is empty"),
    `TSP021 2:24 'case is' checks a type, and 'empty' is not one. An empty text has the case 'case ""', and a missing value 'case null'. A list, a set or a dict is empty when its length is 0, which 'if' tests, as in 'if names.length == 0' or 'if (first + last).length == 0'. To compare with a variable, use 'if' and '==', as in 'if names == others'.`,
    CASE('"", null'),
  );
  hears(
    CASE("is not empty"),
    "TSP021 2:28 'case is not' checks a type, and 'empty' is not one. A text, a list, a set or a dict is not empty when its length is above 0, which an 'if' in place of the 'switch' tests, as in 'if names.length > 0' or 'if (first + last).length > 0'. A value that is there has the case 'case is not null'. To compare with a variable, use 'if' and '!=', as in 'if names != others'.",
    CASE("is not null"),
  );
});

test("a single value after 'is' keeps its sentence, and a range with an error of its own too", () => {
  const compare = "'is' checks a type. Use '==' to compare values.";
  assert.deepEqual(errors(SCORE("if score is (2..4).toList() { exit }")), [
    `TSP021 2:13 ${compare}`,
  ]);
  // Two comparisons would read a call twice, or skip it.
  for (const use of ["if max(1, score) is 2..4 { exit }", "if score is 2..max(1, 4) { exit }"])
    assert.match(errors(SCORE(use))[0]!, /'is' checks a type\. Use '==' to compare values\.$/);
  assert.match(
    errors("switch randomInteger(1..=6) { case is not 2..4 { exit } }\nexit")[0]!,
    /'case is not' checks a type\. To leave out one text, number or variable/,
  );
  for (const broken of ["2..", "2..4 | 3"])
    assert.ok(errors(SCORE(`if score is ${broken} { exit }`)).includes(`TSP021 2:13 ${compare}`));
  for (const list of ["(2..4).toList()", "(2..4\n).toList()"])
    assert.match(
      errors(SCORE(`switch score { case is ${list} { exit } }`))[0]!,
      /^TSP021 2:24 'case is' checks a type\. To compare with a fixed/,
    );
});

const COMMA =
  "A number has no comma in it: a decimal has a dot, as in '1.5', and a large number has no separators, as in '1000'.";
const VALUE = `${COMMA} Separate values stand in a list, as in '[2, 3]'.`;

test("a comma for a decimal point is named where no value can follow the comma", () => {
  const GREET = 'function greet(name, size) { say "${name} ${size}" }\n';
  for (const [slip, said, repaired] of [
    ["let box = { size: 1,5 }", `TSP004 1:21 ${VALUE}`, "let box = { size: 1.5 }"],
    [
      'let box = dict{ "rest": 1,5 s }',
      "TSP004 1:27 A number has no comma in it: a decimal has a dot, as in '1.5 s', and a large number has no separators, as in '1000 ms'.",
      'let box = dict{ "rest": 1.5 s }',
    ],
    [
      'playAudio(file: "a.mp3", volume: 0,5)',
      `TSP035 1:36 ${COMMA} The parenthesized playAudio form uses named arguments, such as 'playAudio(file: "sounds/bell.mp3")'.`,
      'playAudio(file: "a.mp3", volume: 0.5)',
    ],
    [
      `${GREET}greet(name: "Bo", size: 1,5)`,
      `TSP019 2:27 ${COMMA} A positional argument may not follow a named argument. Move it before the named arguments, or name it too.`,
      `${GREET}greet(name: "Bo", size: 1.5)`,
    ],
    ["speaker vera {\n  age: 1,5\n}", `TSP011 2:9 ${VALUE}`, "speaker vera {\n  age: 1.5\n}"],
    [
      'showButton "Go", timeout: 1,5 s',
      "TSP032 1:28 A number has no comma in it: a decimal has a dot, as in '1.5 s', and a large number has no separators, as in '1000 ms'. A button written as in 'showButton \"Continue\"' takes only 'background:' and 'timeout:' after its text, as in 'showButton \"Continue\", timeout: 5 s'. Another statement stands on a line of its own.",
      'showButton "Go", timeout: 1.5 s',
    ],
    [
      "let pick = askChoice 1.5, 2, prefill: 1,5",
      `TSP032 1:40 ${COMMA} askChoice takes one 'prefill:', after its options, as in 'askChoice 5, 10, prefill: 10'.`,
      "let pick = askChoice 1.5, 2, prefill: 1.5",
    ],
    ["function f(a = 1,5) { say a }", `TSP025 1:18 ${VALUE}`, "function f(a = 1.5) { say a }"],
    [
      "let n = (1,5 + 2) * 3",
      `TSP017 1:11 ${COMMA} Expected ')' after the expression.`,
      "let n = (1.5 + 2) * 3",
    ],
    [
      'say "${2 * 1,5}"',
      `TSP009 1:13 ${COMMA} Only one complete expression is allowed in string interpolation.`,
      'say "${2 * 1.5}"',
    ],
  ] as const)
    hears(`${slip}\nexit`, said, `${repaired}\nexit`);
});

test("a decimal comma in an option without parentheses hears of both, with the words before the file", () => {
  const said = (command: string, file: string, words: string) =>
    `'${command}' takes named options only in parentheses, where the file has a name too, as in '${command}(file: "${file}", ${words}volume: 0.5)'. A number has no comma in it: a decimal has a dot, as in '0.5'.`;
  for (const [slip, message, repaired] of [
    [
      'playAudio async "a.mp3", volume: 0,5',
      `TSP002 1:24 ${said("playAudio", "sounds/bell.mp3", "async: true, ")}`,
      'playAudio(file: "a.mp3", async: true, volume: 0.5)',
    ],
    [
      'let clip = playVideo async repeat "a.mp4", startAt: 2 s, volume: 0,5',
      `TSP002 1:42 ${said("playVideo", "videos/intro.mp4", "async: true, repeat: true, ")}`,
      'let clip = playVideo(file: "a.mp4", async: true, repeat: true, startAt: 2 s, volume: 0.5)',
    ],
  ] as const)
    hears(`${slip}\nexit`, message, `${repaired}\nexit`);
});

test("a comma that may separate two values or two entries is no decimal comma", () => {
  assert.deepEqual(
    errors("let xs = [1,5]\nlet n = max(1,5)\nswitch 1 { case 1,5 { exit } }\nexit"),
    [],
  );
  for (const other of [
    "let box = { size: 1, 5 }",
    "let box = { size: 1,5: 2 }",
    'playAudio(file: "a.mp3", 5)',
    'playAudio "a.mp3", volume: 0.5',
    'playAudio repeat "a.mp3", volume: 0,5',
  ])
    for (const error of errors(`${other}\nexit`)) assert.doesNotMatch(error, /decimal/, other);
});
