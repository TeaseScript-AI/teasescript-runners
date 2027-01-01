import assert from "node:assert/strict";
import baseTest from "node:test";

import { compileSource } from "../../src/compiler.js";
import {
  MAX_INTERACTION_AGGREGATE_UTF8_BYTES,
  MAX_INTERACTION_OPTION_ENTRIES,
} from "../../src/interaction-limits.js";
import { skipping } from "../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

// What the compiler checks of interactions: their command names, fields, speakers, written values, result domains and
// limits.

test("selected prelude names are protected in declarations and host configuration", () => {
  for (const name of ["showButton", "askText", "askNumber", "askChoice"]) {
    const sources = [
      `let ${name} = 1`,
      `speaker ${name} {}`,
      `function ${name} { return }`,
      `function sample(${name}) { return }`,
      `function sample { let ${name} = 1\nreturn }`,
    ];
    for (const source of sources) {
      assert.ok(
        compileSource(source).diagnostics.some((diagnostic) => diagnostic.code === "TSV001"),
        `${name}: ${source}`,
      );
    }
    assert.ok(
      compileSource('say "ok"', { globals: [name] }).diagnostics.some(
        (diagnostic) => diagnostic.code === "TSV001",
      ),
      `${name}: global`,
    );
    assert.ok(
      compileSource('say "ok"', { builtins: [name] }).diagnostics.some(
        (diagnostic) => diagnostic.code === "TSV001",
      ),
      `${name}: builtin`,
    );
  }
});

test("interaction speaker references use the existing precise unknown-speaker diagnostic", () => {
  for (const source of [
    'showButton as missing "Continue"',
    "let answer = askText as missing",
    "let amount = askNumber as missing",
    'let result = askChoice as missing "A", "B"',
  ]) {
    const result = compileSource(source);
    assert.equal(result.plan, null);
    const missing = source.indexOf("missing");
    assert.deepEqual(
      result.semanticDiagnostics.map((diagnostic) => [
        diagnostic.code,
        diagnostic.span.start.offset,
        diagnostic.span.end.offset,
      ]),
      [["TSV005", missing, missing + "missing".length]],
      source,
    );
  }
});

test("mixed written-value kinds need a union-typed place, while values and text may repeat", () => {
  // `at` is the last source occurrence the diagnostic must span: the whole choice for mixed value kinds and the
  // literal for a non-finite value. Text and number values together are kept only by a declared union (#511).
  const rejected = [
    {
      source: 'let x = askChoice first: "A", 2: "B"\nexit',
      code: "TSV044",
      at: 'askChoice first: "A", 2: "B"',
    },
    { source: 'let x = askChoice 1e999: ["A"]', code: "TSC001", at: "1e999" },
  ];
  for (const { source, code, at } of rejected) {
    const result = compileSource(source);
    assert.equal(result.plan, null, source);
    const start = source.lastIndexOf(at);
    assert.deepEqual(
      result.diagnostics.map((diagnostic) => [
        diagnostic.code,
        diagnostic.span.start.offset,
        diagnostic.span.end.offset,
      ]),
      [[code, start, start + at.length]],
      source,
    );
  }
  for (const accepted of [
    'let x: string | integer = askChoice first: "A", 2: "B"\nexit',
    'let x = askChoice first: "Same", second: "Same"\nexit',
    'let x = askChoice back: "Back", "Spanking", [{ text: "Lines" }, { text: "Corner", value: "corner" }]\nexit',
    'let x = askChoice first: "A", first: "B"\nexit',
    'let x = askChoice 1: "A", 1.0: "B"\nexit',
    'let x = askChoice "Same", "Same"\nexit',
    'let x = askChoice back: "Return", "back"\nexit',
    'let x = askChoice "A", ["B", "A"]\nexit',
    "let x = askChoice 1 min, 60 s\nexit",
  ])
    assert.deepEqual(compileSource(accepted).diagnostics, [], accepted);
});

test("interaction result domains participate in existing numeric semantic checks", () => {
  assert.notEqual(compileSource("let values = askNumber..3\nexit").plan, null);

  const textRange = compileSource("let values = askText..3");
  assert.equal(textRange.plan, null);
  assert.ok(textRange.semanticDiagnostics.some((diagnostic) => diagnostic.code === "TSV010"));

  // A choice returns each button's value; an option without a written value returns itself.
  assert.notEqual(compileSource("let values = (askChoice 1, 2)..3\nexit").plan, null);
  assert.notEqual(compileSource("let values = (askChoice [1, 2])..3\nexit").plan, null);
  assert.notEqual(compileSource("let values = (askChoice [{ text: 1 }])..3\nexit").plan, null);
  // Both choices return text, which cannot start a range (V30 §6, V30 §19); options whose `text` mixes text and an
  // integer are an error within the list (V30 §12: a list holds one type).
  for (const [source, code, at] of [
    ['let values = (askChoice "a", b: "B")..3\nexit', "TSV010", '(askChoice "a", b: "B")'],
    ['let values = (askChoice [{ text: "A" }])..3\nexit', "TSV010", '(askChoice [{ text: "A" }])'],
    [
      'let values = (askChoice [{ text: "A" }, { text: 1, value: "b" }])..3\nexit',
      "TSV044",
      '[{ text: "A" }, { text: 1, value: "b" }]',
    ],
  ] as const) {
    const start = source.indexOf(at);
    const textChoice = compileSource(source);
    assert.equal(textChoice.plan, null, source);
    assert.ok(
      textChoice.semanticDiagnostics.some(
        ({ severity, code: found, span }) =>
          severity === "error" &&
          found === code &&
          span.start.offset >= start &&
          span.end.offset <= start + at.length,
      ),
      source,
    );
  }
});

test("a list in a text field is a compile error when the compiler can see it", () => {
  // `at` is the last source occurrence the diagnostic must span.
  const cases = [
    ['let labels = ["Go"]\nshowButton labels\nexit', "a button label", "labels"],
    ['let hints = ["Name?"]\nlet answer = askText hints\nexit', "an ask question", "hints"],
    ['showButton ["Go", "Run"]\nexit', "a button label", '["Go", "Run"]'],
    ['let answer = askText ["Name?"]\nexit', "an ask question", '["Name?"]'],
    ['let answer = askNumber hint: ["Count?"]\nexit', "an input hint", '["Count?"]'],
    [
      'let answer = askChoice first: [{ text: ["A"] }]\nexit',
      "the text of a choice option",
      '["A"]',
    ],
    ['timer(duration: 1 s, label: ["Beat"])\nexit', "a timer label", '["Beat"]'],
    ['speaker coach { title: ["Coach"] }\nexit', "the speaker's title", '["Coach"]'],
    [
      'speaker coach {}\ncoach.displayName = ["Coach"]\nexit',
      "the speaker's displayName",
      '["Coach"]',
    ],
  ] as const;
  for (const [source, field, at] of cases) {
    const result = compileSource(source);
    const start = source.lastIndexOf(at);
    assert.equal(result.plan, null, source);
    assert.deepEqual(
      result.diagnostics.map((diagnostic) => [
        diagnostic.code,
        diagnostic.message,
        diagnostic.span.start.offset,
        diagnostic.span.end.offset,
      ]),
      [
        [
          "TSV040",
          `A list cannot be ${field}. Select one element with "\${list}" or list.random().`,
          start,
          start + at.length,
        ],
      ],
      source,
    );
  }
});

test("a text field rejects other values it cannot show when the compiler can see them", () => {
  const cases = [
    ["showButton { bad: 1 }\nexit", "A button label cannot be an object.", "{ bad: 1 }"],
    ["showButton 1..2\nexit", "A button label cannot be a range.", "1..2"],
    [
      "let answer = askText set[1]\nexit",
      "An ask question cannot be a set (integer set).",
      "set[1]",
    ],
    [
      'let answer = askText "Name?", hint: set[1]\nexit',
      "An input hint cannot be a set (integer set).",
      "set[1]",
    ],
  ] as const;
  for (const [source, message, at] of cases) {
    const result = compileSource(source);
    assert.equal(result.plan, null, source);
    const start = source.lastIndexOf(at);
    assert.deepEqual(
      result.diagnostics.map((diagnostic) => [
        diagnostic.code,
        diagnostic.message,
        diagnostic.span.start.offset,
        diagnostic.span.end.offset,
      ]),
      [["TSV042", message, start, start + at.length]],
      source,
    );
  }
});

test("oversized static compact interactions return no plan and a diagnostic at the interaction span", () => {
  // The button label is the only authored definition string, so it alone exceeds the aggregate.
  const oversizedButton = `showButton "${"x".repeat(MAX_INTERACTION_AGGREGATE_UTF8_BYTES + 1)}"`;
  const options = Array.from(
    { length: MAX_INTERACTION_OPTION_ENTRIES + 1 },
    (_, index) => `"option-${index}"`,
  ).join(", ");
  const oversizedChoice = `let result = askChoice ${options}`;
  // The compiler sees that the choice has too many buttons before plan validation would.
  for (const [statement, start, code] of [
    [oversizedButton, 0, "TSC006"],
    [oversizedChoice, oversizedChoice.indexOf("askChoice"), "TSV029"],
  ] as const) {
    const result = compileSource(`${statement}\nexit`);
    assert.equal(result.plan, null);
    const diagnostic = result.diagnostics.find((candidate) => candidate.code === code);
    assert.deepEqual(diagnostic?.span, {
      start: { offset: start, line: 0, column: start },
      end: { offset: statement.length, line: 0, column: statement.length },
    });
  }
});
