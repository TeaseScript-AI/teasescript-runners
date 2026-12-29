import assert from "node:assert/strict";
import test from "node:test";

import { compileSource } from "../../src/index.js";

// What the parser says to a slip in a declaration, or in the name of a label (#7875, #8114, #7878).

/** The errors of `source`, each as its code, its line and column from 1, and its message. */
function errors(source: string): [string, string][] {
  return compileSource(source).diagnostics.flatMap(({ severity, code, span, message }) =>
    severity === "error"
      ? [[`${code} ${span.start.line + 1}:${span.start.column + 1}`, message]]
      : [],
  );
}

test("a slip in a declaration is one error that shows how it is written", () => {
  const examples = new Set<string>();
  for (const [message, ...slips] of [
    [
      "A name is one word, without a space or a sign such as '-' in it, as in 'petName' or 'pet_name'.",
      ['let pet name = "Bo"', "TSP014 1:9"],
      // The first word is no name, so it is not reported as a protected one.
      ['let player-name: string = "Bo"', "TSP014 1:11"],
      ["global const room-2 = 1", "TSP014 1:18"],
      ["speaker miss vera { }", "TSP002 1:14"],
    ],
    [
      `The name of a function is one word, without a space or a sign such as '-' in it, as in 'openDoor'. The values it takes stand between parentheses after the name, as in 'function greet(name) { say "Hi \${name}" }'.`,
      ["function open-door(x) { exit }", "TSP018 1:14"],
      ["function greet name { exit }", "TSP018 1:16"],
    ],
    [
      "A name is one word, without a space or a sign such as '-' in it, as in 'petName' or 'pet_name'. A type stands after the name and a ':', as in 'let score: integer = 5'.",
      ["let y as integer = 5", "TSP014 1:7"],
      ["let y as float = 5", "TSP014 1:7"],
      ['global string x = "Bo"', "TSP014 1:15"],
      ["let int y = 5", "TSP014 1:9"],
      ['let date night = "Friday"', "TSP014 1:10"],
    ],
    [
      "A new variable starts with 'let', and its type stands after the name and a ':', as in 'let score: integer = 5'.",
      ["integer score = 5", "TSP001 1:1"],
      ['text name = "Bo"', "TSP001 1:1"],
      // A name that is also a unit.
      ["integer s = 5", "TSP015 1:1"],
      ["integer y = 5", "TSP033 1:9"],
    ],
    [
      "A name is one word, as in 'petName'. For a variable, write 'let' alone before its name, as in 'let score = 1'.",
      ['let var name = "Bo"', "TSP014 1:9"],
      ["let let limit = 5", "TSP014 1:9"],
    ],
    [
      "A name is one word, as in 'petName'. For a variable that all files share, write 'global' alone before its name, as in 'global score = 1'.",
      ["global let score = 1", "TSP014 1:12"],
      ["let global score: integer = 1", "TSP014 1:12"],
      ["global var score = 1", "TSP014 1:12"],
      ["global global score = 1", "TSP014 1:15"],
    ],
    [
      "A name is one word, as in 'petName'. For a constant, write 'const' alone before its name, as in 'const limit = 5'. For one that all files share, write 'global const', as in 'global const limit = 5'.",
      ["let const limit = 5", "TSP014 1:11"],
      ["const global limit = 5", "TSP014 1:14"],
      ["global const let limit = 5", "TSP014 1:18"],
    ],
    [
      "One '=' gives a variable its value, as in 'let score = 5'. '==' asks whether two values are equal.",
      ["let y == 5", "TSP014 1:7"],
      ["global y: integer == 5", "TSP014 1:19"],
    ],
    [
      "A variable gets its value with '=' alone, as in 'let score = 5'. After the name, a ':' introduces a type, as in 'let score: integer = 5'.",
      ["let y := 5", "TSP021 1:8"],
    ],
    [
      "A variable gets its value with '=', as in 'let score = 1'. For several variables, each has a declaration on a line of its own, as in 'let score = 1' and below it 'let lives = 3'.",
      ["let a, b = 1, 2", "TSP014 1:6"],
      ["let a: integer, b: integer = 1, 2", "TSP014 1:15"],
      ["let ready, true", "TSP014 1:10"],
      ["global score: integer, default: 5", "TSP014 1:22"],
    ],
    [
      "The name of a label is one word, without a space or a sign such as '-' or '.' in it, as in 'label darkRoom', and a 'goto' takes the same word. A statement after it starts on a line of its own.",
      ["label the end", "TSP002 1:11"],
      ["goto emergency exit", "TSP002 1:16"],
    ],
    [
      "The name of a label is one word, without a space or a sign such as '-' or '.' in it, as in 'label darkRoom'. A 'goto' takes the same word, as in 'goto darkRoom'.",
      ["goto my room", "TSP002 1:9"],
      ["goto my-room", "TSP002 1:8"],
    ],
  ] as const) {
    for (const [slip, place] of slips)
      assert.deepEqual(errors(`${slip}\nexit`), [[place, message]], slip);
    for (const [, example] of message.matchAll(/'((?:let|const|global) [^']+ = \d+)'/g))
      examples.add(example!);
  }
  assert.equal(examples.size, 7);
  for (const example of examples) assert.deepEqual(errors(`${example}\nexit`), [], example);
});

test("a declaration that may be another slip keeps the general answer", () => {
  for (const slip of ["let points 5", "let points -5", "let my score", "let points", "let y += 5"])
    assert.deepEqual(
      errors(`${slip}\nexit`).map(([, message]) => message),
      ["Expected '=' in the variable declaration."],
      slip,
    );
  // A file's path, and a second statement.
  assert.match(errors("goto my hall.tease")[0]![1], /^The statement is already complete before /);
  assert.match(errors("goto room-2.tease")[0]![1], /^The statement is already complete before /);
  assert.match(errors('label hall say "Hi"\nexit')[0]![1], /^Each statement stands on a line /);
  assert.match(errors("speaker vera if true { exit }")[0]![1], /^Each statement stands on a line /);
  assert.match(errors("text hello")[0]![1], /^This word is no command\./);
  assert.equal(
    errors("let text = true\ntext and = 2")[0]![1],
    "Expected an expression after 'and'.",
  );
  // The name itself is a protected one.
  assert.deepEqual(
    errors('let player as string = "Bo"\nexit').map(([place]) => place),
    ["TSP014 1:12", "TSV001 1:5"],
  );
});
