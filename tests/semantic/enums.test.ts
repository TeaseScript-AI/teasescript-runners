import assert from "node:assert/strict";
import baseTest from "node:test";

import { compileProject, compileSource } from "../../src/index.js";
import { skipping } from "../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

// An `enum`, its names and its data (V30 §15, #9514): each right script beside its wrong twin.

const EXERCISE = `enum Exercise {
  squats { text: "Squats", level: 1 }
  plank { text: "Plank", level: 1 }
}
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
    `enum Mood { calm { a: null, b: [], c: 5 s, d: 30 deg, e: (1 + 1) min, f: /x/i, g: dict{ "k": 1 }, h: 1..3, i: set[-1], j: { k: true } } }`,
    // Reckoned from fixed values, as the start value of a global may be.
    "enum Mood { calm { a: [5, 10].length * 2, b: 1 is integer, c: { value: 1 }.value } }",
    // One property as a whole number, as a fraction, as null, and missing.
    "enum Mood { calm { level: 1 }, angry { level: 1.5 }, sad { level: null }, glad }",
  ])
    assert.deepEqual(problems(source), [], source);
});

test("a name that an enum does not have is asked for, or its entries are named", () => {
  const none = (name: string) => `The enum 'Mood' has no entry '${name}'. `;
  const all = "Its entries are 'calm' and 'angry'.";
  assert.deepEqual(
    problems(
      `enum Mood { calm, angry }\nlet mood = Mood.clam\nsay "\${Mood.x}"\nMood.toTimestamp()\nMood.clam = 1\nglobal start = Mood.jump()`,
    ),
    [
      ["TSV085 2:17", `${none("clam")}Did you mean the entry 'calm'?`],
      ["TSV085 3:13", none("x") + all],
      ["TSV085 4:6", none("toTimestamp") + all],
      ["TSV085 5:6", `${none("clam")}Did you mean the entry 'calm'?`],
      ["TSV085 6:21", none("jump") + all],
    ],
  );
});

test("the first form a creator thinks of hears what is planned, and what a list has today", () => {
  for (const [source, place, words] of [
    ["let some = Mood.take(1)", "TSV085 2:17", "On a list, call 'take' with parentheses"],
    ["let count = Mood.length", "TSV085 2:18", "On a list, read 'length' without parentheses"],
    ["let all = Mood.entries", "TSV085 2:16", "'Mood.toList()'"],
    ["for each in Mood { say each }", "TSV028 2:13", "'Mood.toList()'"],
    ["let mood = calm", "TSV002 2:12", "'Mood.calm'"],
    ['switch 1 {\n  case calm { say "Hi" }\n}', "TSV085 3:8", "'Mood.calm'"],
  ] as const) {
    const [found, ...more] = problems(`enum Mood { calm }\n${source}`);
    assert.deepEqual([found![0], more], [place, []], source);
    assert.ok(found![1].includes(words), found![1]);
    assert.ok(found![1].includes("does not work yet"), found![1]);
  }
  assert.deepEqual(places("enum Mood { calm }\nMood()\n(Mood)()"), ["TSV019 2:1", "TSV028 3:2"]);
  const [[, call] = []] = problems("enum Mood { calm }\ncall Mood");
  assert.match(call ?? "", /'Mood' is an enum\. Write the path of the file/u);
});

test("a name of the script that an entry has too means what the script gave it", () => {
  assert.deepEqual(
    places(
      'enum Cast { vera, player }\nglobal speaker vera { firstName: "Vera" }\nswitch vera {\n  case vera { say "a" }\n}\nswitch player {\n  case player { say "b" }\n}',
    ),
    [],
  );
  // A variable is no case value, with or without an enum, also where its line comes later.
  for (const [before, after] of [
    ["let calm = 1\n", ""],
    ["", "\nlet calm = 1"],
  ] as const)
    assert.deepEqual(
      places(`${before}enum Mood { calm }\nswitch 1 { case calm { say "a" } }${after}`).map(
        (each) => each.slice(0, 6),
      ),
      ["TSV047"],
    );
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
    // As the name of a function may be.
    ["enum Mood { calm }\nlabel Mood\nglobal function f(Mood) { }"],
  ] as const)
    assert.deepEqual(places(source).toSorted(), expected, source);
});

test("data that could change is an error at the part that could", () => {
  for (const [value, at] of [
    ['"For ${name}"', 10],
    ['askInteger "How many?"', 10],
    ["[1, name]", 14],
    ["1 + length(name)", 14],
    ['load "level", default: 1', 10],
    ["E.a", 10],
    ["(name.length)", 11],
  ] as const)
    assert.deepEqual(
      places(`const name = "Bo"\nenum E { a {\n  level: ${value} } }`),
      [`TSV086 3:${at}`],
      value,
    );
  assert.deepEqual(places("enum E { a { b: unknown, b: [1, unknown] } }").toSorted(), [
    "TSV007 1:26",
    "TSV086 1:17",
    "TSV086 1:33",
  ]);
});

test("a property has one type in every entry, and the data the errors of any object", () => {
  assert.deepEqual(
    problems(
      `enum E {\n  a { level: 1, best: { count: 1 }, rows: [{ of: 1 }] }\n  b { level: ("high") }\n  c { best: { count: "x" } }\n  d { rows: [{ of: "x" }] }\n}`,
    ),
    [
      ["level", "3:3"],
      ["best.count", "4:3"],
      ["rows.of", "5:3"],
    ].map(([property, at]) => [
      `TSV044 ${at}`,
      `The entries of the enum 'E' mix types: '${property}' holds a whole number (integer) in one and text (string) in another. Give '${property}' one type in every entry.`,
    ]),
  );
  assert.deepEqual(places("enum E { a { level: 1 / 0 } }"), ["TSV050 1:21"]);
  // A list inside the data, or one beside the enum, has the words for a list. No type can be written inside.
  for (const source of [
    'enum E { a { rows: [{ rows: 1 }, { rows: "x" }] } }',
    'enum E { a { rows: 1 } }\nlet all = [{ rows: 1 }, { rows: "x" }]',
  ])
    assert.match(
      problems(source)[0]![1],
      /^This list mixes objects whose property 'rows' /u,
      source,
    );
  assert.deepEqual(
    problems(
      'enum E { a { rows: [1, "x"], more: [1] + ["x"] } }\nlet all = [1, "x"]\nglobal rows = E.a.rows',
    ).map(([place, message]) => [place, message.split(". ").at(-1)]),
    [
      ["TSV044 1:24", "Use values of one type in it."],
      ["TSV044 1:36", "Use values of one type in both lists."],
      ["TSV044 2:15", `To allow both, declare it as 'let all: (integer | string)[] = [1, "x"]'.`],
    ],
  );
});

/** The code and severity of each problem in the files of a project, `main.tease` and `other.tease`. */
const inFiles = (main: string, other: string) =>
  compileProject([
    { path: "main.tease", source: main },
    { path: "other.tease", source: other },
  ]).files.map(({ diagnostics }) => diagnostics.map(({ severity, code }) => `${severity} ${code}`));

test("another file does not know the enum, nor does a global function", () => {
  assert.deepEqual(
    inFiles(
      'enum Mood { calm { level: 1 } }\nglobal function f { say "${Mood.calm.level}" }\nf()\ngoto "other.tease"',
      'let Mood = "own"\nsay Mood\nexit',
    ),
    [["error TSV056"], []],
  );
  // Each file has its own enum of a name, also in what is set before the story.
  assert.deepEqual(
    inFiles(
      'enum Mood { calm { level: 1 } }\nglobal first = Mood.calm.level\nsay "${first + 1}"\ngoto "other.tease"',
      'enum Mood { calm { level: "low" } }\nglobal second = Mood.toObject()\nsay second.calm.level\nexit',
    ),
    [[], []],
  );
});

test("two types in an enum are a warning in a file that never runs, and an error in one that does", () => {
  const other = 'enum E { a { b: 1 }, c { b: "x" } }\nend';
  assert.deepEqual(inFiles("exit", other)[1]!.includes("warning TSV044"), true);
  assert.deepEqual(inFiles('call "other.tease"\nexit', other), [[], ["error TSV044"]]);
  // A file of enums alone runs nothing by itself, so it needs no ending.
  assert.deepEqual(inFiles("exit", "enum E { a { b: 1 }, c { b: 2 } }"), [[], []]);
});

test("the data of an enum is read, and its object made, as the same object written there", () => {
  const written = '{ squats: { text: "Squats", level: 1 }, plank: { text: "Plank", level: 1 } }';
  for (const [use, ...expected] of [
    ['let mine = %\nmine.squats.level = "high"', "TSV041 6:21"],
    ["let mine = %\nmine.squats.level = 2.5\nlet more = mine.lunges", "TSV043 7:12"],
    ["function f(own: string) { }\nf(%)", "TSV041 6:3"],
    ['if %.squats.level == 1 { say "one" } else { say "more" }'],
  ] as const)
    for (const object of ["Exercise.toObject()", written])
      assert.deepEqual(
        places(EXERCISE + use.replace("%", object)),
        expected,
        `${use} with ${object}`,
      );
});

test("a write to an enum, a wrong toObject and a property that an entry lacks each say what to write", () => {
  for (const [source, place, words] of [
    ["Exercise.squats.level = 2", "TSV004 5:1", "'let mine = Exercise.toObject()'"],
    ["(Exercise.squats).level += 1", "TSV004 5:1", "'(Exercise.squats).level'"],
    ["Exercise.squats = { level: 2 }", "TSV004 5:1", "'Exercise.squats'"],
    ["let mine = Exercise.toObject", "TSV028 5:12", "'Exercise.toObject()'"],
    ["let mine = Exercise.toObject(1)", "TSV020 5:12", "takes no arguments"],
    ["enum Mood { calm }\nlet mine = Mood.toObject()", "TSV085 6:12", "'calm { level: 1 }'"],
    ["Exercise.squat.level = 2", "TSV085 5:10", "'squats'"],
    ["let colour = Exercise.squats.colour", "TSV043 5:14", "'colour'"],
    ["let first = Exercise.squats[0]", "TSV043 5:13", "has no elements"],
  ] as const) {
    const [found, ...more] = problems(EXERCISE + source);
    assert.deepEqual([found?.[0], more], [place, []], source);
    assert.ok(found![1].includes(words), found![1]);
  }
  const song = 'enum Song { a { files: ["a.mp3"] } }\n';
  assert.deepEqual(places(`${song}Song.a.files.add("b.mp3")`), ["TSV004 2:1"]);
  assert.deepEqual(places(`${song}let mine = Song.toObject()\nmine.a.files.add("b.mp3")`), []);
});

test("an error in the data of an enum is told once, however often it is used", () => {
  const uses = 'global mine = E.toObject()\nlet more = E.toObject()\nsay "${E.a.level}"';
  for (const [data, code] of [
    ["level: 1, level: 2", "TSV007 1:24"],
    ["level: 1 / 0", "TSV050 1:21"],
    ["level: mood", "TSV086 1:21"],
    ['level: 1 }, c { level: "x"', "TSV044 1:26"],
  ] as const)
    assert.deepEqual(places(`enum E { a { ${data} } }\n${uses}`), [code], data);
});
