import assert from "node:assert/strict";
import test from "node:test";

import { compileSource } from "../../src/index.js";
import { RENAMED_TYPES } from "../../src/language-facts.js";

/** Each error of `source` as `line:column message`, counted from 1. */
function errors(source: string): string[] {
  return compileSource(source)
    .diagnostics.filter(({ severity }) => severity === "error")
    .map(({ span, message }) => `${span.start.line + 1}:${span.start.column + 1} ${message}`);
}

const TESTED = (test: string) => `let x = "sad"\nif x ${test} { say "yes" }\nexit`;
const CASE = (test: string) =>
  `let x = "sad"\nswitch x {\n    case ${test} { say "yes" }\n    default { say "no" }\n}\nexit`;

const SOME_TYPE =
  "Use a type such as string, integer, number, boolean, duration, or a list type such as list[string].";

test("a word that is no type hears in a declaration which type was meant", () => {
  for (const [word, advice] of [
    ["str", "Use 'string'."],
    ["Int", "Use 'integer'."],
    ["timeOfDay", "Use 'time'."],
    ["array", "Use 'list', or a list type such as list[string]."],
    [
      "None",
      "Use 'is null' for a missing value and 'is not null' for a present one, and write '?' after the type of a value that may be null, as in 'string?'.",
    ],
    ["intger", "Did you mean the type 'integer'?"],
    ["Boolean", "Did you mean the type 'boolean'?"],
    ["mood", SOME_TYPE],
    // One letter from `range`, but a word of its own.
    ["orange", SOME_TYPE],
  ] as const)
    assert.deepEqual(
      errors(`function f(a: ${word}, b) {\n    say "a"\n}\nexit`),
      [`1:15 '${word}' is not a type. ${advice}`],
      word,
    );
  // What follows the word gets no second error.
  assert.deepEqual(errors("let a: array<string> = []\nexit"), [
    "1:8 'array' is not a type. Use 'list', or a list type such as list[string].",
  ]);
});

test("a word alone after 'is' may be a type or a value, and hears the likelier first", () => {
  const compare = `use '==', as in 'mood == "happy"' with a text or 'mood == favourite' with a variable.`;
  const differ = compare.replaceAll("==", "!=");
  for (const [source, said] of [
    [TESTED("is text"), `2:9 'text' is not a type. Use 'string'. To compare instead, ${compare}`],
    [
      TESTED("is strng"),
      `2:9 'is' checks a type, and 'strng' is not one. To compare, ${compare} Did you mean the type 'string'?`,
    ],
    [
      TESTED("is not happy"),
      `2:13 'is not' checks a type, and 'happy' is not one. To compare, ${differ} For a type, use one such as string, integer, number, boolean, duration, or a list type such as list[string].`,
    ],
    [
      'let x = "sad"\nlet same = x is text\nexit',
      `2:17 'text' is not a type. Use 'string'. To compare instead, ${compare}`,
    ],
    // A protected name, which no variable can have.
    [TESTED("is timestamp"), "2:9 'timestamp' is not a type. Use 'absoluteDateTime'."],
    [
      TESTED("is not (text)"),
      `2:13 'text' is not a type. Use 'string'. To compare instead, ${differ}`,
    ],
    [
      CASE("is text"),
      `3:13 'text' is not a type. Use 'string'. To compare with a fixed value, such as a text or a number, write it after 'case', or several with commas, as in 'case "open", "closed"'. To compare with a variable or a computed value, use 'if' and '=='.`,
    ],
    [
      CASE("is not text"),
      `3:17 'text' is not a type. Use 'string'. To leave out one text, number or variable, use 'if' and '!=' in place of the 'switch', as in 'if mood != "happy"' or 'if mood != favourite'.`,
    ],
  ] as const)
    assert.deepEqual(errors(source), [said], source);
});

test("a value after 'is' is told how two values are compared", () => {
  for (const [source, said] of [
    [TESTED('is not "happy"'), "2:13 'is not' checks a type. Use '!=' to compare values."],
    [TESTED("is text.length"), "2:9 'is' checks a type. Use '==' to compare values."],
    [TESTED("is text[0]"), "2:9 'is' checks a type. Use '==' to compare values."],
    [
      CASE("is not (target)"),
      `3:17 'target' is not a type. Use a type such as string, integer, number, boolean, duration, or a list type such as list[string]. To leave out one text, number or variable, use 'if' and '!=' in place of the 'switch', as in 'if mood != "happy"' or 'if mood != favourite'.`,
    ],
  ] as const)
    assert.deepEqual(errors(source), [said], source);
  // A word that may be a part of a value hears of no type, and the error at its sign stays.
  for (const [value, sign] of [
    ["(int || bool)", "2:14 TeaseScript writes 'or'"],
    ["text | flags.ready", "2:14 TeaseScript writes 'or'"],
    ["text ? 1 : 2", "2:14 TeaseScript has no choice with '?'"],
  ] as const) {
    const said = errors(TESTED(`is ${value}`));
    for (const start of [sign, "2:9 'is' checks a type. Use '==' to compare values."])
      assert.ok(
        said.some((error) => error.startsWith(start)),
        `${value}: ${said.join(" ")}`,
      );
  }
});

test("the type a word of another language is told to use compiles in its place", () => {
  for (const type of new Set(RENAMED_TYPES.values()))
    for (const source of [
      `function f(a: ${type === "null" ? "string?" : type}) {\n    say "a"\n}\nexit`,
      `function f(a) {\n    if a is ${type} { say "a" }\n}\nexit`,
    ])
      assert.deepEqual(errors(source), [], source);
});
