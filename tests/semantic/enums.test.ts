import assert from "node:assert/strict";
import baseTest from "node:test";

import { compileProject, compileSource } from "../../src/index.js";
import { skipping } from "../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

// An `enum`, its names and its data (V30 §15, #9514): each right script beside its wrong twin.

const TWO = `enum Exercise {
  squats { text: "Squats", level: 1 }
  plank { text: "Plank", level: 1 }
}
enum Mood { calm, angry }
`;

/** The problems of `source`, each as its code with its line and column from 1, and its message. */
function problems(source: string): [string, string][] {
  return compileSource(`${source}\nexit`).diagnostics.map(({ code, message, span }) => [
    `${code} ${span.start.line + 1}:${span.start.column + 1}`,
    message,
  ]);
}

/** Only the codes and places of `problems`. */
const places = (source: string) => problems(source).map(([place]) => place);

test("an enum compiles, with every kind of fixed data", () => {
  for (const source of [
    TWO,
    `enum Mood { calm { a: null, b: [], c: 5 s, d: 30 deg, e: (1 + 1) min, f: /x/i, g: dict{ "k": 1 }, h: 1..3, i: set[-1], j: { k: true } } }`,
    // One property as a whole number, as a fraction, as null, and missing.
    "enum Mood { calm { level: 1 }, angry { level: 1.5 }, sad { level: null }, glad }",
  ])
    assert.deepEqual(problems(source), [], source);
});

test("a name that an enum does not have is asked for, or its entries are named", () => {
  assert.deepEqual(problems(`${TWO}let mood = Mood.clam\nsay "\${Mood.x}"\nMood.jump()`), [
    ["TSV085 6:17", "The enum 'Mood' has no entry 'clam'. Did you mean the entry 'calm'?"],
    ["TSV085 7:13", "The enum 'Mood' has no entry 'x'. Its entries are 'calm' and 'angry'."],
    ["TSV085 8:6", "The enum 'Mood' has no entry 'jump'. Its entries are 'calm' and 'angry'."],
  ]);
});

test("the first form a creator thinks of gets the one that fits", () => {
  for (const [source, place, words] of [
    ["let pick = Exercise.random()", "TSV085 6:21", "'Exercise.toList().random()'"],
    ["let count = Exercise.length", "TSV085 6:22", "'Exercise.toList().length'"],
    ["let all = Exercise.entries", "TSV085 6:20", "'Exercise.toList()'"],
    ["for each in Exercise { say each }", "TSV028 6:13", "'Exercise.toList()'"],
    ["let mood = calm", "TSV002 6:12", "'Mood.calm'"],
    ['switch 1 {\n  case calm { say "Hi" }\n}', "TSV085 7:8", "'Mood.calm'"],
  ] as const) {
    const [found, ...more] = problems(TWO + source);
    assert.deepEqual([found![0], more], [place, []], source);
    assert.ok(found![1].includes(words), found![1]);
  }
});

test("an entry, a property and the name of the enum each stand once", () => {
  for (const [source, ...expected] of [
    ["enum Mood { calm, angry, calm }", "TSV007 1:26"],
    ["enum Mood { calm { level: 1, level: 2 } }", "TSV007 1:30"],
    ["enum Mood { calm, toList }", "TSV001 1:19"],
    ["enum Mood { calm }\nlet Mood = 1", "TSV001 2:5"],
    ["enum Mood { calm }\nenum Mood { angry }", "TSV001 2:6"],
    ["function Mood { }\nenum Mood { calm }", "TSV001 1:10"],
    ["enum Mood { calm }\nfunction f(Mood) { }", "TSV001 2:12"],
    ["global Mood = 1\nenum Mood { calm }", "TSV001 1:8", "TSV001 2:6"],
    ["enum say { calm }", "TSV001 1:6"],
    ["let enum = 1", "TSV001 1:5"],
  ] as const)
    assert.deepEqual(places(source).toSorted(), expected, source);
});

test("data that could change is an error at the part that could", () => {
  for (const [value, at] of [
    ['"For ${name}"', 10],
    ['askInteger "How many?"', 10],
    ["[1, name]", 14],
    ["1 + length(name)", 14],
  ] as const)
    assert.deepEqual(
      places(`const name = "Bo"\nenum E { a {\n  level: ${value} } }`),
      [`TSV086 3:${at}`],
      value,
    );
});

test("a property has one type in every entry, and the data the errors of any object", () => {
  assert.deepEqual(
    problems(
      `enum E {\n  a { level: 1, best: { count: 1 }, steps: [1] }\n  b { level: "high" }\n  c { best: { count: "x" } }\n  d { steps: ["x"] }\n}`,
    ),
    [
      ["level", "3:14"],
      ["best.count", "4:22"],
      ["steps", "5:15"],
    ].map(([property, at]) => [
      `TSV044 ${at}`,
      `'${property}' has another type here than in an entry above. Give '${property}' one type in every entry of 'E'.`,
    ]),
  );
  assert.deepEqual(places("enum E { a { level: 1 / 0 } }"), ["TSV050 1:21"]);
  // A list inside the data, or one beside the enum, has the words for a list.
  for (const source of [
    'enum E { a { rows: [{ rows: 1 }, { rows: "x" }] } }',
    'enum E { a { rows: 1 } }\nlet all = [{ rows: 1 }, { rows: "x" }]',
  ])
    assert.match(
      problems(source)[0]![1],
      /^This list mixes objects whose property 'rows' /u,
      source,
    );
});

test("another file does not know the enum, nor does a global function", () => {
  const { files } = compileProject([
    { path: "main.tease", source: `${TWO}global function f { say "\${Mood.calm}" }\nf()\nexit` },
    { path: "other.tease", source: 'let Mood = "own"\nsay Mood\nexit' },
  ]);
  assert.deepEqual(
    files.map(({ diagnostics }) =>
      diagnostics.flatMap(({ severity, code }) => (severity === "error" ? [code] : [])),
    ),
    [["TSV056"], []],
  );
});
