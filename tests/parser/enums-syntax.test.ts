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
    ["enum Mood { calm level: 1 }", `TSP017 1:18 ${after}`],
    ["enum Mood {\n  calm\n]", "TSP007 3:1 An enum ends with '}'"],
    ["enum Mood { calm, }", "TSP004 1:19 Expected an entry after '"],
    ['enum Mood { "calm" }', "TSP004 1:13 Expected the name of an entry"],
    ["enum { calm }", "TSP013 1:6 Expected a name after 'enum'"],
    ["enum Mood", `TSP018 1:10 ${brace}`],
    ["enum Mood = [calm]", `TSP018 1:11 ${brace}`],
    ["enum Mood [\n  calm\n]", `TSP018 1:11 ${brace}`],
    ["enum Mood\n  calm\n  angry { level: 1 }\n}", "TSP018 1:10 A '{' is missing here"],
    ['enum Mood {\n  calm\n\nsay "Hi"', "TSP007 4:1 Expected '}' to close the enum"],
    ["let n = 1\nenum Mood {\n  calm\nn = 2", "TSP007 4:1 Expected '}' to close the enum"],
  ] as const)
    assert.deepEqual(errors(`${source}\nexit`), expected, source);
});

/** The places of the errors of `source`, the entries of its enum and the kinds of its statements. */
function read(source: string) {
  const { program, diagnostics } = parse(source);
  return [
    diagnostics.map(({ code, span }) => `${code} ${span.start.line + 1}:${span.start.column + 1}`),
    program.enums?.flatMap(({ entries }) => entries.map(({ name }) => name.name)),
    program.statements.map(({ kind }) => kind),
  ];
}

test("an entry with a slip costs no other one where its end shows, and no line below the enum", () => {
  for (const [entry, code, name] of [
    ['"calm" { level: 1, code: 2 }', "TSP004 2:3"],
    ["calm:\n  { level: 1 }", "TSP017 2:7", "calm"],
    ["calm sad { level: 1, code: 2 }", "TSP017 2:8", "calm"],
    ["calm(level: 1, code: 2)", "TSP017 2:7", "calm"],
    ['if = "If"', "TSP017 2:6", "if"],
    // A bracket that nothing closes, or another kind does.
    ["calm (level: 1, code: 2", "TSP017 2:8", "calm"],
    ["calm [level: 1, code: 2}", "TSP017 2:8", "calm"],
    ["calm { level: 1,", "TSP017 2:18", "calm"],
    ["calm { level: { x: }, code: 2 }", "TSP012 2:22", "calm"],
    ["calm { level: 1 + 2) * 3, code: 2 }", "TSP017 2:22", "calm"],
    ["calm) { level: 1 }", "TSP017 2:7", "calm"],
    // Data that lost its '{', also below the name.
    ["calm level: 1, code: 2 }", "TSP017 2:8", "calm"],
    ["calm\n    level: 1,\n    code: 2\n  }", "TSP017 2:7", "calm"],
  ] as const)
    assert.deepEqual(
      read(`enum Mood {\n  ${entry}\n  angry { level: 2 }\n}\nsay "ok"\nexit`),
      [[code], name === undefined ? ["angry"] : [name, "angry"], ["sayStatement", "exitStatement"]],
      entry,
    );
  for (const [open, close, at] of [
    ["", "}", "1:10"],
    ["\n[", "]", "2:1"],
  ] as const)
    assert.deepEqual(
      read(`enum Mood${open}\n  calm // one\n  { level: 1 }\n  end, say\n${close}\nsay "ok"\nexit`),
      [[`TSP018 ${at}`], ["calm", "end", "say"], ["sayStatement", "exitStatement"]],
    );
  // Nothing closes the enum: a line that reads as a statement is one, also one with a slip of its own.
  assert.deepEqual(read("enum Mood {\n  calm\nlet broken =\nexit").slice(0, 2), [
    ["TSP007 3:1", "TSP012 4:1"],
    ["calm"],
  ]);
  assert.deepEqual(
    read("let n = 1\nenum Mood {\n  calm\n  say { level: 1 }\nn += [1, 2].length\nexit"),
    [["TSP007 5:1"], ["calm", "say"], ["letStatement", "assignmentStatement", "exitStatement"]],
  );
  // Nor does a missing name leave the entries to be read as statements.
  assert.deepEqual(read('enum {\n  "calm"\n  angry { level: 2 }\n}\nexit'), [
    ["TSP013 1:6", "TSP004 2:3"],
    undefined,
    ["exitStatement"],
  ]);
});

test("a brace lost or too many in the data is told alone where one change gives the entries back", () => {
  for (const [entry, at] of [
    ["calm { mood: level: 1 } },", "2:16"],
    ["calm { mood: [level: 1 } },", "2:16"],
    ["calm { mood: { level: 1 } }, code: 2 },", "2:29"],
    ["calm {{ level: 1, code: 2 },", "2:9"],
    ["calm { level: 1 }},", "2:20"],
    ["calm { level: 1 }\n  }", "2:19"],
  ] as const) {
    const source = `enum Mood {\n  ${entry}\n  angry { level: 2 }\n}\nsay "ok"\nexit`;
    assert.deepEqual(
      read(source),
      [[`TSP017 ${at}`], ["calm", "angry"], ["sayStatement", "exitStatement"]],
      entry,
    );
    const { start, end } = parse(source).program.enums![0]!.entries[1]!.data!.span;
    assert.equal(source.slice(start.offset, end.offset), "{ level: 2 }", entry);
  }
  // What reads as a statement behind the enum stays one, though it could be an entry too.
  assert.deepEqual(read('enum Mood { calm { level: 1 } }\nsay { text: "ok" }\n}\nexit'), [
    ["TSP001 3:1"],
    ["calm"],
    ["sayStatement", "exitStatement"],
  ]);
  // Nor is a mistake of its own taken for part of the enum.
  assert.deepEqual(
    read(
      "enum Mood {\n  calm { level: 1 + 2) },\n  angry { level: 2 }\n}\nif true { exit } }\nexit",
    ),
    [
      ["TSP017 2:22", "TSP002 5:18"],
      ["calm", "angry"],
      ["ifStatement", "exitStatement"],
    ],
  );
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
  // A property that has the word as its name declares no enum.
  assert.deepEqual(
    errors("let item = { enum: 2 }\nlet delay = item.enum s\nlet other: s = 1\nexit"),
    ["TSP021 3:12 's' is not a type"],
  );
});

test("an enum in a longer type is one error, at its name", () => {
  for (const use of [
    "let moods: list[Mood] = []",
    "if 1 is Mood? { }",
    "if 1 is list[Mood | string] { }",
    "switch 1 { case is not string | Mood { } }",
  ])
    assert.deepEqual(errors(`${use}\nenum Mood { calm }\nexit`), [
      `TSP021 1:${use.indexOf("Mood") + 1} 'Mood' is an enum`,
    ]);
});
