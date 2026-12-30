import assert from "node:assert/strict";
import test from "node:test";

import { compileSource, parse } from "../../src/index.js";

// How an `enum` is written, and what the parser says to a slip in one (V30 §15, #9514).

/** The errors of `source`, each as its code with its line and column from 1, and the start of its message. */
function errors(source: string): string[] {
  return compileSource(source).diagnostics.map(
    ({ code, message, span }) =>
      `${code} ${span.start.line + 1}:${span.start.column + 1} ${message.split(/[,:.]/u)[0]}`,
  );
}

test("a line break or a comma separates the entries, which may have the names of keywords", () => {
  for (const [source, ...entries] of [
    ["enum Mood { calm, angry }", "calm", "angry"],
    [
      'enum Mood\n{\n  calm // one\n\n  angry\n  { level: 1,\n    text: "x" }\n  sad,\n  glad }',
      "calm",
      "angry",
      "sad",
      "glad",
    ],
    [
      "enum Step {\n  end\n  say { level: 1 }\n  repeat\n  if, null, enum\n}",
      "end",
      "say",
      "repeat",
      "if",
      "null",
      "enum",
    ],
    ["enum Mood { }"],
  ] as const) {
    const { program, diagnostics } = parse(`${source}\nexit`);
    assert.deepEqual(diagnostics, [], source);
    assert.deepEqual(
      program.enums?.map((each) => each.entries.map(({ name }) => name.name)),
      [entries],
      source,
    );
    assert.deepEqual(
      program.statements.map(({ kind }) => kind),
      ["exitStatement"],
      source,
    );
  }
});

test("a slip in an enum is one error where it stands", () => {
  const after = "After the name of an entry comes its data between braces";
  const brace = "Expected '{' after the enum's name";
  for (const [source, ...expected] of [
    ["enum Mood { calm angry }", `TSP017 1:18 ${after}`],
    [
      "enum Mood {\n  calm: { level: 1 }\n  angry = { level: 1 }\n}",
      `TSP017 2:7 ${after}`,
      `TSP017 3:9 ${after}`,
    ],
    ["enum Mood { calm = 1 }", `TSP017 1:18 ${after}`],
    ["enum Mood { calm, }", "TSP004 1:19 Expected an entry after '"],
    ['enum Mood { "calm" }', "TSP004 1:13 Expected the name of an entry"],
    ["enum { calm }", "TSP013 1:6 Expected a name after 'enum'"],
    ["enum Mood", `TSP018 1:10 ${brace}`],
    ["enum Mood = [calm]", `TSP018 1:11 ${brace}`],
    ['enum Mood {\n  calm\n\nsay "Hi"', "TSP007 4:1 Expected '}' to close the enum"],
  ] as const)
    assert.deepEqual(errors(`${source}\nexit`), expected, source);
});

test("an enum in a block is an error, but not below a block that lost its closing brace", () => {
  const nested = "An enum stands only in the outer level of a file";
  assert.deepEqual(errors("if true {\n  enum Mood { calm }\n}\nexit"), [`TSP001 2:3 ${nested}`]);
  assert.deepEqual(
    errors('if true {\n  say "x"\n\nenum Mood { calm }\nexit').map((each) => each.slice(0, 6)),
    ["TSP007"],
  );
});

test("an enum as a type is told apart from a word that is no type", () => {
  const planned = "'Mood' is an enum";
  const other = "'Moon' is not a type";
  for (const [use, at] of [
    ["let mood: %? = null", "1:11"],
    ["function f(mood: % | string) { }", "1:18"],
    ["let mood = 1\nif mood is not % { }", "2:16"],
    ["let mood = 1\nswitch mood { case is % { } }", "2:23"],
  ] as const)
    assert.deepEqual(
      ["Mood", "Moon"].map((type) =>
        errors(`${use.replace("%", type)}\nenum Mood { calm }\nexit`).map((each) =>
          each.replace(/^'is.*$/u, ""),
        ),
      ),
      [
        [`TSP021 ${at} ${planned}`],
        [`TSP021 ${at} ${use.includes(" is not ") ? "'is not' checks a type" : other}`],
      ],
      use,
    );
});
