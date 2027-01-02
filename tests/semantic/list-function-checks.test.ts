/*
 * List-function typing and validation alongside execution: each function's compile-time checks with its runs,
 * successful outcomes and the matching run-time failure when the compiler cannot see the value.
 */

import assert from "node:assert/strict";
import baseTest from "node:test";
import { compileSource } from "../../src/compiler.js";
import { LIST_FUNCTIONS } from "../../src/language-facts.js";
import { LIST_FUNCTION_CONTRACTS, type ListFunction } from "../../src/list-function-rules.js";
import type { InstructionPlan } from "../../src/plan/model.js";
import type { RuntimeCapabilityCall } from "../../src/runtime/values/builtin-calls.js";
import { PARKED_SENTENCE } from "../../src/type-inference/core/check-result/parked-faults.js";
import { compileValidPlan } from "../helpers/compile-valid-plan.js";
import { type PlayOptions, playValid } from "../helpers/runtime/emitted-play.js";
import { Story } from "../helpers/runtime/story-session.js";
import { firstStop, saidTexts } from "../helpers/type-core/emitted-build.js";
import { skipping } from "../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

function said(source: string, seed?: number): string[] {
  const result = playValid(source, seed === undefined ? {} : { seed });
  assert.equal(result.failure, null, source);
  return result.said;
}

function diagnostics(source: string): [string, string, string][] {
  return compileSource(source).diagnostics.map((diagnostic) => [
    diagnostic.code,
    diagnostic.message,
    source.slice(diagnostic.span.start.offset, diagnostic.span.end.offset),
  ]);
}

function failure(
  source: string,
  options: PlayOptions = {},
): [string | undefined, string | undefined] {
  const failed = playValid(source, options).failure;
  return [failed?.code, failed?.message];
}

/** A script's own identity function, whose result the compiler types by each call's argument (V30 §11). */
const DYNAMIC = "function dynamic(value) {\n    return value\n}\n";

/** `dynamic` as a host function, so its value comes from the host and its type is known only when the script runs. */
function host(...warnings: string[]): PlayOptions {
  return { builtins: { dynamic: (call: RuntimeCapabilityCall) => call.positional[0]! }, warnings };
}

test("statistics have the types of their values", () => {
  assert.deepEqual(
    diagnostics(
      [
        "let counts = [3, 4]",
        "let pauses = [30 s, 45 s]",
        "let total: integer = sum(counts)",
        "let lowest: integer = min(counts)",
        "let typical: number = median(counts)",
        "let rest: duration = average(pauses)",
        "let spread: duration = stddev(pauses)",
        "exit",
      ].join("\n"),
    ),
    [],
  );
  assert.deepEqual(
    diagnostics("let counts = [3, 4]\nlet typical: integer = average(counts)\nexit").map(
      ([code, , text]) => [code, text],
    ),
    [["TSV041", "average(counts)"]],
  );
});

test("statistics report empty lists, values they cannot read, and percentages outside 0 through 100", () => {
  assert.deepEqual(diagnostics('say sum(["a"])\nexit'), [
    ["TSV043", "sum(...) needs numbers, durations, or angles, not text (string).", '["a"]'],
  ]);
  assert.deepEqual(diagnostics("say median(5)\nexit"), [
    ["TSV043", "median(...) needs a list, not a whole number (integer).", "5"],
  ]);
  assert.deepEqual(diagnostics("say percentile([1, 2], 150)\nexit"), [
    ["TSV043", "percentile(...) needs a percentage from 0 through 100, not 150.", "150"],
  ]);
  assert.deepEqual(
    diagnostics('let sessions = [{ count: 10 }]\nsay sum(sessions, by: "amount")\nexit'),
    [["TSV043", "sum(...): an object in the list has no property 'amount'.", '"amount"']],
  );
  assert.deepEqual(diagnostics('say average([1, 2], by: "count")\nexit'), [
    [
      "TSV043",
      "average(...) needs a list of objects for by:, not a list that holds a whole number (integer).",
      "[1, 2]",
    ],
  ]);
  assert.deepEqual(diagnostics("say sum([1, 2], scale: 2)\nexit"), [
    ["TSV022", "sum() has no parameter 'scale'. Its only named argument is 'by:'.", "scale"],
  ]);
  const cases: [string, string, string][] = [
    [
      "sum(dynamic([]))",
      "TSR018",
      "sum(...) of an empty list has no result. Check that the list's length is above 0 first.",
    ],
    [
      "max(dynamic([]))",
      "TSR018",
      "max(...) of an empty list has no result. Check that the list's length is above 0 first.",
    ],
    ["stddev(dynamic([4]))", "TSR018", "stddev(...) needs at least 2 values, but the list has 1."],
    [
      "percentile([1, 2], dynamic(-1))",
      "TSR039",
      "percentile(...) needs a percentage from 0 through 100, not -1.",
    ],
    [
      "average(dynamic([1, dynamic(2 s)]))",
      "TSV043",
      "average(...) needs values of one kind: numbers or durations.",
    ],
    [
      "average(dynamic([1 calendar day, 2 calendar days]))",
      "TSV043",
      "average(...) needs numbers or durations, not a calendar duration. A calendar day or month has no fixed length.",
    ],
    [
      "sum([dynamic(2), dynamic(1 s)])",
      "TSV043",
      "sum(...) needs values of one kind: numbers, durations, or angles.",
    ],
    [
      'sum(dynamic([{ n: 1 }]), by: "count")',
      "TSV043",
      "sum(...): an object in the list has no property 'count'.",
    ],
    [
      'median(dynamic([1]), by: "count")',
      "TSV043",
      "median(...) needs a list of objects for by:, not a list that holds a whole number (integer).",
    ],
    ["sum(dynamic(5))", "TSV043", "sum(...) needs a list, not a whole number (integer)."],
    [
      "sum(dynamic([1e308, 1e308]))",
      "TSR036",
      "sum(...) gives a number too large to represent. Use smaller values.",
    ],
  ];
  for (const [call, code, message] of cases)
    assert.deepEqual(failure(`${DYNAMIC}say ${call}\nexit`), [code, message], call);
});

test("a property's values that code writes later reach by:, y:, x:, and weight:", () => {
  // Every call reads `count`, which is 0 and 2; with those weights, randomWeighted can only choose the second element.
  const calls: [string, string][] = [
    ['sum(items, by: "count")', "2"],
    ['average(items, by: "count")', "1"],
    ['median(items, by: "count")', "1"],
    ['percentile(items, 50, by: "count")', "1"],
    ['stddev(items, by: "count")', "1.4142135623730951"],
    ['min(items, by: "count")', "0"],
    ['max(items, by: "count")', "2"],
    ['linearRegression(items, y: "count").slope', "2"],
    ['linearRegression(items, x: "count", y: "n").slope', "1"],
    ['randomWeighted(items, weight: "count").name', "b"],
  ];
  const start = 'let items = [{ name: "a", n: 1 }, { name: "b", n: 3 }]';
  // (ADR 0021 rule 1.4: a store of a property an object literal lacks is a compile error, so the stories that change
  // `count` later start with it declared; at 4 and 0 every call but min reads them apart from the later values, and
  // randomWeighted could only choose the first element)
  const declared = 'let items = [{ name: "a", n: 1, count: 4 }, { name: "b", n: 3, count: 0 }]';
  const report = `say "${calls.map(([call]) => `\${${call}}`).join(" ")}"`;
  const expected = [calls.map(([, value]) => value).join(" ")];
  // A function that only a timer block calls is checked after the top level, but runs during the wait.
  const story = new Story(
    [
      declared,
      "timer async 1 s {",
      "    fill()",
      "}",
      "wait 2 s",
      report,
      "exit",
      "function fill {",
      "    items[0].count = 0",
      "    items[1].count = 2",
      "}",
    ].join("\n"),
  ).at(10_000);
  assert.equal(story.failure, null);
  assert.deepEqual(
    story.events.flatMap((event) => (event.kind === "say" ? [event.text] : [])),
    expected,
  );
  // In a loop, the second pass reads the values that code later in the body wrote.
  assert.deepEqual(
    said(
      [
        declared,
        "let pass = 0",
        "while pass < 2 {",
        "    if pass == 1 {",
        `        ${report}`,
        "    }",
        "    items[0].count = 0",
        "    items[1].count = 2",
        "    pass += 1",
        "}",
        "exit",
      ].join("\n"),
    ),
    expected,
  );
  // A property that no code gives the elements stays a compile error.
  assert.deepEqual(
    diagnostics(`${start}\n${report}\nexit`),
    calls.map(([call]) => [
      "TSV043",
      `${call.slice(0, call.indexOf("("))}(...): an object in the list has no property 'count'.`,
      '"count"',
    ]),
  );
  // A list whose first element alone has the property compiles, and the runtime reports the other.
  const partly = new Story(
    `let items = [{ name: "a", n: 1, count: 2 }, { name: "b", n: 3 }]\nsay "\${sum(items, by: "count")}"\nexit`,
  ).at(10_000);
  assert.deepEqual(
    [partly.failure?.code, partly.failure?.message],
    ["TSV043", "sum(...): an object in the list has no property 'count'."],
  );
});

test("possibly null lists and values of list functions need a check first", () => {
  assert.deepEqual(
    diagnostics(
      [
        "function measure(samples: list[integer]?, share: number?) {",
        "    let result: integer = sum(samples)",
        "    say percentile([1, 2], share)",
        "    return result",
        "}",
        "say measure(null, null)",
        "exit",
      ].join("\n"),
    ),
    [
      [
        "TSV043",
        "'samples' must be checked for null before it is used here: its type is 'list[integer]?' (line 1). Check it first: if samples != null { ... }, or give a fallback: samples otherwise ...",
        "samples",
      ],
      [
        "TSV043",
        "'share' must be checked for null before it is used here: its type is 'number?' (line 1). Check it first: if share != null { ... }, or give a fallback: share otherwise 0",
        "share",
      ],
    ],
  );
  assert.deepEqual(diagnostics("let samples: list[integer?] = [1, null]\nsay sum(samples)\nexit"), [
    ["TSV043", "sum(...) needs numbers, durations, or angles, not null.", "samples"],
  ]);
  // Known elements and a known property name are checked also where the property's type stays unknown.
  assert.deepEqual(
    diagnostics('let samples: list[object?] = [null]\nsay sum(samples, by: "n")\nexit'),
    [
      [
        "TSV043",
        "sum(...) needs a list of objects for by:, not a list that holds null.",
        "samples",
      ],
    ],
  );
  assert.deepEqual(
    diagnostics('let samples: list[object | integer] = [1]\nsay sum(samples, by: "n")\nexit'),
    [
      [
        "TSV043",
        "sum(...) needs a list of objects for by:, not a list that holds a whole number (integer).",
        "samples",
      ],
    ],
  );
  assert.deepEqual(
    diagnostics(`${DYNAMIC}say randomWeighted(dynamic([{ p: 1 }]), weight: null)\nexit`),
    [
      [
        "TSV043",
        "randomWeighted(...) needs the name of a property as its weight:, not null.",
        "null",
      ],
    ],
  );
  assert.deepEqual(diagnostics(`${DYNAMIC}say predict(dynamic(1), "x")\nexit`), [
    [
      "TSV043",
      "predict(...) needs a number, date, datetime, or absolute date and time as its x, not text (string).",
      '"x"',
    ],
  ]);
  assert.deepEqual(
    diagnostics('function measure(line: object) {\n    return predict(line, "a")\n}\nexit'),
    [
      [
        "TSV043",
        "predict(...) needs a number, date, datetime, or absolute date and time as its x, not text (string).",
        '"a"',
      ],
    ],
  );
  // Each kind x may be is checked on its own; the line decides at runtime.
  assert.deepEqual(
    said(
      "function measure(line, point: number | date) {\n    return predict(line, point)\n}\nsay measure(linearRegression([1, 2]), 2)\nexit",
    ),
    ["3"],
  );
  assert.deepEqual(diagnostics(`${DYNAMIC}say sum(dynamic([{ n: 1 }]), by: 1)\nexit`), [
    [
      "TSV043",
      "sum(...) needs the name of a property as its by:, not a whole number (integer).",
      "1",
    ],
  ]);
});

test("take and takeLast return a new list of the first or last elements", () => {
  assert.deepEqual(
    said(
      [
        "let scores = [1, 2, 3, 4, 5]",
        "let recent = scores.takeLast(2)",
        "recent.add(6)",
        'say "${scores.take(2).join()} | ${recent.join()} | ${scores.take(10).join()} | ${scores.takeLast(0).length} | ${scores.join()}"',
        "exit",
      ].join("\n"),
    ),
    ["1, 2 | 4, 5, 6 | 1, 2, 3, 4, 5 | 0 | 1, 2, 3, 4, 5"],
  );
  assert.deepEqual(diagnostics("let kept: list[integer] = [1, 2].take(1)\nexit"), []);
  assert.deepEqual(diagnostics("say [1, 2].take(-1)\nexit"), [
    ["TSV043", "take() needs a whole number of at least 0, not -1.", "-1"],
  ]);
  assert.deepEqual(diagnostics("say [1, 2].takeLast(1.5)\nexit"), [
    [
      "TSV043",
      "takeLast() needs a whole number (integer), but '1.5' is a number that can have decimals. Round the number with the floor, round or ceil function first.",
      "1.5",
    ],
  ]);
  assert.deepEqual(diagnostics("say set[1, 2].take(1)\nexit"), [
    ["TSV043", "A set has no take(). Copy it into a list with toList() first.", "take"],
  ]);
  // Only lists have take and takeLast, so a visible count is checked whatever the compiler knows about the receiver.
  for (const count of ['"a"', "null", "1.5", "-1"])
    assert.deepEqual(
      diagnostics(`${DYNAMIC}say dynamic([1, 2]).take(${count}).length\nexit`).map(
        ([code]) => code,
      ),
      ["TSV043"],
      count,
    );
  assert.deepEqual(diagnostics("function f(m: integer?) {\n    say [1, 2].takeLast(m)\n}\nexit"), [
    [
      "TSV043",
      "'m' must be checked for null before it is used here. Check it first: if m != null { ... }, or give a fallback: m otherwise 0",
      "m",
    ],
  ]);
  assert.deepEqual(failure(`${DYNAMIC}say [1, 2].takeLast(dynamic(-2))\nexit`), [
    "TSV043",
    "takeLast() needs a whole number of at least 0, not -2.",
  ]);
});

test("indexOf, lastIndexOf, and count find a value by ==, and a missing value has no position", () => {
  assert.deepEqual(
    said(
      [
        DYNAMIC,
        "let xs = [3, 5, 3]",
        'say "${xs.indexOf(3) == 0} ${xs.lastIndexOf(3) == 2} ${xs.indexOf(9) == null} ${xs.count(3) == 2} ${xs.count(9) == 0}"',
        // Equality is ==, as for contains: nested lists and objects by value, and values of other kinds never.
        "let nested = [[1, 2], [3], [1, 2]]",
        'let records = [{ a: [1], b: "y" }, { a: [1], b: "x" }]',
        'say "${nested.indexOf([1, 2])} ${nested.lastIndexOf([1, 2])} ${records.indexOf({ b: "x", a: [1] })} ${nested.indexOf([2, 1])} ${nested.count([1, 2])}"',
        'say "${[1, 2].indexOf("1")} ${[null, 1].indexOf(null)} ${[1, 2].count("1")} ${dynamic([1, 5]).lastIndexOf(5)}"',
        // A checked position is a whole number.
        'let queue = ["wash", "feed", "walk"]',
        'let at = queue.indexOf("feed")',
        "if at != null {",
        "    say queue[at + 1]",
        "}",
        'let last = queue.lastIndexOf("sleep")',
        "if last == null {",
        '    say "not queued"',
        "}",
        'let washes: integer = queue.count("wash")',
        "say washes",
        "exit",
      ].join("\n"),
    ),
    ["true true true true true", "0 2 1 null 2", "null 0 0 1", "walk", "not queued", "1"],
  );
  const check = (name: string) =>
    `'${name}' must be checked for null before it is used here. Check it first: if ${name} != null { ... }, or give a fallback: ${name} otherwise 0`;
  const cases: [string, [string, string, string][]][] = [
    [
      "let xs = [1, 2]\nsay xs[xs.indexOf(2)]\nexit",
      [
        [
          "TSV043",
          "This value must be checked for null before it is used here. Keep it in a variable and check it first, as in: if value != null { ... }, or give a fallback: value otherwise 0",
          "xs.indexOf(2)",
        ],
      ],
    ],
    ["let xs = [1, 2]\nlet at = xs.indexOf(2)\nsay at + 1\nexit", [["TSV043", check("at"), "at"]]],
    [
      "let xs = [1, 2]\nlet at = xs.lastIndexOf(2)\nsay xs.take(at)\nexit",
      [["TSV043", check("at"), "at"]],
    ],
    [
      "say set[1].indexOf(1)\nexit",
      [
        [
          "TSV043",
          "A set has no positions, so it has no indexOf(). Copy it into a list with toList() first.",
          "indexOf",
        ],
      ],
    ],
    [
      "say set[1].count(1)\nexit",
      [
        [
          "TSV043",
          "A set holds each member once, so it has no count(). Use contains(...) instead.",
          "count",
        ],
      ],
    ],
    [
      "say [1].indexOf()\nexit",
      [["TSV020", "indexOf() takes 1 argument (value), received 0.", "[1].indexOf()"]],
    ],
    [
      "say [1].count(value: 1)\nexit",
      [["TSV022", "count() takes its arguments without names. Remove 'value:'.", "value"]],
    ],
    // Only lists count, and lists search for any value, so the arguments are checked whatever the receiver is.
    [
      `${DYNAMIC}say dynamic([1]).lastIndexOf(1, 2)\nexit`,
      [
        [
          "TSV020",
          "lastIndexOf() takes 1 argument (value), received 2.",
          "dynamic([1]).lastIndexOf(1, 2)",
        ],
      ],
    ],
  ];
  for (const [source, expected] of cases) assert.deepEqual(diagnostics(source), expected, source);
  assert.deepEqual(failure(`${DYNAMIC}say dynamic(set[1]).indexOf(1)\nexit`), [
    "TSR016",
    "A set has no positions, so it has no indexOf(). Copy it into a list with toList() first.",
  ]);
});

test("get gives the element at an index, or its default for an index the list does not have", () => {
  assert.deepEqual(
    said(
      [
        'say "${[1, 2].get(0, default: 9) == 1} ${[1, 2].get(2, default: 9) == 9} ${[1, 2].get(-1, default: 9) == 9}"',
        // A default of another type makes the result optional or a union, which a check narrows.
        'let deck = ["ace", "king"]',
        "let card = deck.get(2, default: null)",
        "if card == null {",
        '    say "no card"',
        "}",
        "let next = deck.get(1, default: null)",
        "if next != null {",
        "    say next.uppercase()",
        "}",
        "let shown: string | integer = deck.get(5, default: 0)",
        "say shown",
        // A kept element is a copy, as with grid[0].
        "let grid = [[1], [2]]",
        "let row = grid.get(0, default: [])",
        "row.add(9)",
        "say grid",
        "say row",
        "exit",
      ].join("\n"),
    ),
    ["true true true", "no card", "KING", "0", "[[1], [2]]", "[1, 9]"],
  );
  const deck = 'let deck = ["ace", "king"]\n';
  const cases: [string, [string, string, string][]][] = [
    [
      `${deck}let card: string = deck.get(0, default: null)\nexit`,
      [
        [
          "TSV041",
          "'deck.get(0, default: null)' must be checked for null before it is used here: 'get' on line 2 can give null. Keep the value in a new variable and check that it is not null first, or give a fallback, as in 'deck.get(0, default: null) otherwise \"\"'.",
          "deck.get(0, default: null)",
        ],
      ],
    ],
    // The index is checked as for deck[index]: a whole number, also when the compiler can see it is not.
    [
      `${deck}say deck.get(0.5, default: "")\nexit`,
      [
        [
          "TSV043",
          "A list index must be a whole number (integer), but '0.5' is a number that can have decimals. Round the number with the floor, round or ceil function first.",
          "0.5",
        ],
      ],
    ],
    [
      `${deck}let at = deck.indexOf("king")\nsay deck.get(at, default: "")\nexit`,
      [
        [
          "TSV043",
          `'at' must be checked for null before it is used here: 'indexOf' on line 2 can give null. Check 'at' first, as in 'if at != null { say deck.get(at, default: "") }', or give a fallback, as in 'at otherwise 0'.`,
          "at",
        ],
      ],
    ],
  ];
  for (const [source, expected] of cases) assert.deepEqual(diagnostics(source), expected, source);
  assert.deepEqual(
    failure("say dynamic(set[1]).get(0, default: 3)\nexit", host("TSV043", "TSV043", "TSV043")),
    ["TSR016", "A set has no positions, so it has no 'get()'. Use 'contains(...)' instead."],
  );
});

test("a get whose default is of another type than its written place is one compile error at the get", () => {
  const deck = 'let deck = ["ace", "king"]\n';
  assert.deepEqual(diagnostics(`${deck}let card: string = deck.get(0, default: 0)\nexit`), [
    [
      "TSV041",
      "'card' is declared as string, so it cannot start as text (string) or a whole number (integer). Keep it in a variable and check it first, as in: if value is string { ... }",
      "deck.get(0, default: 0)",
    ],
  ]);
});

// V30 §16: "The default types only the result, never the list."
test("a get's default types the element of an inner empty list", () => {
  assert.deepEqual(
    diagnostics("let rows = [[]]\nfor v in rows.get(0, default: [0]) {\n    say v + 1\n}\nexit"),
    [],
  );
});

test("a get on a written union of a list and a dict needs a test of which it is", () => {
  assert.deepEqual(
    diagnostics(
      'function pick(c: list[string] | dict[string, string]) {\n    say c.get(0, default: "")\n}\nexit',
    ),
    [
      [
        "TSV043",
        "'c' may be a dict (dict[string, string]). Check it first: if c is list[string] { ... }",
        "c",
      ],
    ],
  );
});

test("a set's get has the runtime's text when compiled", () => {
  assert.deepEqual(diagnostics('say set["ace"].get(0, default: "")\nexit'), [
    ["TSV043", "A set has no positions, so it has no 'get()'. Use 'contains(...)' instead.", "get"],
  ]);
});

test("a list's get of a shape it does not take is a compile error that names the fix", () => {
  const deck = 'let deck = ["ace", "king"]\n';
  const cases: [string, [string, string, string][]][] = [
    [
      `${deck}say deck.get(0)\nexit`,
      [
        [
          "TSV020",
          "'get(index, default: value)' needs a 'default:' for an index the list does not have. Read an element that must exist as 'list[index]'.",
          "deck.get(0)",
        ],
      ],
    ],
    [
      `${deck}say deck.get(0, "")\nexit`,
      [
        [
          "TSV020",
          "get() takes 1 argument (index) and a 'default:', received 2.",
          'deck.get(0, "")',
        ],
      ],
    ],
    [
      `${deck}say deck.get(0, fallback: "")\nexit`,
      [
        [
          "TSV022",
          "get() has no parameter 'fallback'. Its only named argument is 'default:'.",
          "fallback",
        ],
      ],
    ],
  ];
  for (const [source, expected] of cases) assert.deepEqual(diagnostics(source), expected, source);
});

// V30 §16: an index of unknown type is checked to be whole when the script runs; a non-whole value fails with TSR024.
test("an index from the host gives the element at a whole-number position and fails when it is no whole number", () => {
  const result = playValid(
    "let scores = [10, 20]\nsay scores.get(dynamic(1.0), default: 0)\nsay scores.get(dynamic(1.5), default: 0)\nexit",
    host("TSV043", "TSV043"),
  );
  assert.deepEqual(result.said, ["20"]);
  assert.deepEqual(
    [result.failure?.code, result.failure?.message],
    [
      "TSR024",
      "A list index must be a whole number (integer), but this is 1.5. Round the number with the floor, round or ceil function first.",
    ],
  );
});

test("a get without a default on a value from the host is a compile error, as a dict's get also needs one", () => {
  const source = "say dynamic([1]).get(0)\nexit";
  assert.deepEqual(
    compileSource(source, { builtins: ["dynamic"] }).diagnostics.map((diagnostic) => [
      diagnostic.code,
      diagnostic.message,
      source.slice(diagnostic.span.start.offset, diagnostic.span.end.offset),
    ]),
    [
      [
        "TSV020",
        "'get(index or key, default: value)' needs a 'default:' for an index or key the value does not have. Read one that must exist as 'value[index]'.",
        "dynamic([1]).get(0)",
      ],
    ],
  );
});

test("get decides the element type of an empty list from its default, as a first value does, but not from null", () => {
  assert.deepEqual(
    said(
      [
        // Counting needs no declared type.
        "let scores = []",
        "scores.add(scores.get(0, default: 0) + 1)",
        "scores.add(scores.get(0, default: 0) + 1)",
        "say scores",
        // A null default decides nothing, so a later element decides the type alone, before or after the read.
        "let i = 0",
        "let names = []",
        "say names.get(i, default: null)",
        'names.add("ann")',
        "for name in names {",
        "    say name.uppercase()",
        "}",
        "let pets = []",
        'pets.add("rex")',
        "let pet = pets.get(i, default: null)",
        "if pet != null {",
        "    say pet.uppercase()",
        "}",
        "exit",
      ].join("\n"),
    ),
    ["[1, 2]", "null", "ANN", "REX"],
  );
  assert.deepEqual(diagnostics('let l = []\nsay l.get(0, default: 0)\nl.add("x")\nexit'), [
    [
      "TSV041",
      "'l' holds integer values (list[integer]) since line 2, so it cannot contain text (string). To allow both, put the type before '=' in the declaration, as in ': list[integer | string]'.",
      '"x"',
    ],
  ]);
  // Parts of a deciding default that the compiler cannot know are checked against the type when the script runs, also
  // where a read or a copy saw the list undecided before.
  for (const before of ["", "say xs.get(0, default: null)\n", "let copy = xs\n"])
    assert.deepEqual(
      failure(
        `${DYNAMIC}let v = null\nv = dynamic("y")\nlet xs = []\n${before}say xs.get(0, default: [v])\nxs.add([1])\nexit`,
      ),
      [
        "TSR058",
        `An element of 'xs' holds a list (list[integer?]), so it cannot take a list with text (string) "y" at [0].`,
      ],
      before,
    );
});

test("get with a null default gives the element type or null for lists of values, lists, and objects", () => {
  const lists = [
    "let scores: list[integer] = [10, 20]",
    "let rows: list[list[integer]] = [[1, 2], [3]]",
    'let people = [{ name: "Ann", age: 30 }]',
    "",
  ].join("\n");
  assert.deepEqual(
    said(
      [
        lists,
        "let score = scores.get(1, default: null)",
        "if score != null {",
        "    say score + 1",
        "}",
        "let row = rows.get(0, default: null)",
        "if row != null {",
        "    say row[0] + 1",
        "}",
        "let person = people.get(0, default: null)",
        "if person != null {",
        "    say person.age + 1",
        "}",
        'say "${scores.get(2, default: null) == null} ${rows.get(2, default: null) == null} ${people.get(2, default: null) == null}"',
        "exit",
      ].join("\n"),
    ),
    ["21", "2", "31", "true true true"],
  );
  const cases: [string, [string, string, string][]][] = [
    [
      `${lists}let score: integer = scores.get(0, default: null)\nexit`,
      [
        [
          "TSV041",
          "'scores.get(0, default: null)' must be checked for null before it is used here: 'get' on line 4 can give null. Keep the value in a new variable and check that it is not null first, or give a fallback, as in 'scores.get(0, default: null) otherwise 0'.",
          "scores.get(0, default: null)",
        ],
      ],
    ],
    [
      `${lists}let row: list[integer] = rows.get(0, default: null)\nexit`,
      [
        [
          "TSV041",
          "'rows.get(0, default: null)' must be checked for null before it is used here: 'get' on line 4 can give null. Keep the value in a new variable and check that it is not null first, or give a fallback of the same type with 'otherwise'.",
          "rows.get(0, default: null)",
        ],
      ],
    ],
    [
      `${lists}let person = people.get(0, default: null)\nsay person.age\nexit`,
      [
        [
          "TSV043",
          "'person' must be checked for null before it is used here: 'get' on line 4 can give null. Check 'person' first, as in 'if person != null { say person.age }', or give a fallback of the same type with 'otherwise'.",
          "person.age",
        ],
      ],
    ],
    // An element type that already holds null stays as written.
    [
      "let maybe: list[null | integer] = [null, 1]\nlet n: integer = maybe.get(1, default: null)\nexit",
      [
        [
          "TSV041",
          "'maybe.get(1, default: null)' must be checked for null before it is used here: 'get' on line 2 can give null. Keep the value in a new variable and check that it is not null first, or give a fallback, as in 'maybe.get(1, default: null) otherwise 0'.",
          "maybe.get(1, default: null)",
        ],
      ],
    ],
  ];
  for (const [source, expected] of cases) assert.deepEqual(diagnostics(source), expected, source);
});

test("linearRegression fits a line through the points of a list, and predict reads it", () => {
  assert.deepEqual(
    said(
      [
        "let fit = linearRegression([2, 4, 6, 8])",
        "say fit",
        'say "${predict(fit, 10)}"',
        // x is measured in days from the first point: 0, 2, and 3.
        "let sessions = [",
        '    { day: toDate("2026-10-01"), count: 10 },',
        '    { day: toDate("2026-10-03"), count: 14 },',
        '    { day: toDate("2026-10-04"), count: 15 }',
        "]",
        'let trend = linearRegression(sessions, x: "day", y: "count")',
        'say "${round(trend.slope, decimals: 4)} ${round(trend.intercept, decimals: 4)} ${round(trend.r2, decimals: 4)} ${trend.start}"',
        'say "${round(predict(trend, toDate("2026-10-10")), decimals: 1)} ${round(predict(linearRegression(sessions, y: "count"), 3), decimals: 1)}"',
        "let laps = linearRegression([62 s, 60 s, 59 s, 57 s])",
        'say "${laps.slope} ${laps.intercept} ${predict(laps, 5)}"',
        // Half a day apart: the slope is per day.
        'let times = [{ at: toDateTime("2026-10-01T08:00"), n: 1 }, { at: toDateTime("2026-10-01T20:00"), n: 2 }]',
        'let stamps = [{ at: toAbsoluteDateTime("2026-10-01T00:00:00Z"), n: 0 }, { at: toAbsoluteDateTime("2026-10-03T00:00:00Z"), n: 4 }]',
        'say "${linearRegression(times, x: "at", y: "n").slope} ${linearRegression(stamps, x: "at", y: "n").slope} ${linearRegression([5, 5, 5]).r2}"',
        "exit",
      ].join("\n"),
    ),
    [
      "{ slope: 2, intercept: 2, r2: 1, start: 0 }",
      "22",
      "1.7143 10.1429 0.9796 2026-10-01",
      "25.6 18",
      "-1.6 seconds 1 minute 1.9 seconds 53.9 seconds",
      "2 2 1",
    ],
  );
  assert.deepEqual(
    diagnostics(
      [
        'let trend = linearRegression([{ day: toDate("2026-10-01"), count: 1 }], x: "day", y: "count")',
        "let rate: number = trend.slope",
        "let first: date = trend.start",
        'let expected: number = predict(trend, toDate("2026-10-02"))',
        "let laps = linearRegression([62 s, 60 s])",
        "let pace: duration = predict(laps, 3)",
        "exit",
      ].join("\n"),
    ),
    [],
  );
});

test("linearRegression and predict report too few points, one x, and values of the wrong kind", () => {
  assert.deepEqual(
    diagnostics(
      'let fit = linearRegression([1, 2, 3])\nsay predict(fit, toDate("2026-01-01"))\nexit',
    ),
    [
      [
        "TSV043",
        "predict(...) needs a number as its x, like the line's start, not a date.",
        'toDate("2026-01-01")',
      ],
    ],
  );
  assert.deepEqual(
    diagnostics(
      'say linearRegression([{ at: "a", n: 1 }, { at: "b", n: 2 }], x: "at", y: "n").slope\nexit',
    ).map(([, message]) => message),
    [
      "linearRegression(...) needs numbers, dates, dates and times, or absolute dates and times as x values, not text (string).",
    ],
  );
  assert.deepEqual(diagnostics('say linearRegression([{ day: 1 }], x: "day")\nexit'), [
    [
      "TSV043",
      "linearRegression(...) needs y: with x:, the property that holds the values.",
      '"day"',
    ],
  ]);
  assert.deepEqual(diagnostics('say linearRegression(["a", "b"])\nexit'), [
    [
      "TSV043",
      "linearRegression(...) needs numbers or durations, not text (string).",
      '["a", "b"]',
    ],
  ]);
  assert.deepEqual(diagnostics("say predict({ slope: 1 }, 2)\nexit")[0]?.[0], "TSV043");
  const cases: [string, string, string][] = [
    [
      "linearRegression(dynamic([1]))",
      "TSR018",
      "linearRegression(...) needs at least 2 points, but the list has 1.",
    ],
    [
      'linearRegression(dynamic([{ x: 1, y: 2 }, { x: 1, y: 3 }]), x: "x", y: "y")',
      "TSR036",
      "linearRegression(...) has no result: every point has the same x, so the line's slope cannot be determined. Use points with at least two different x values.",
    ],
    [
      'linearRegression(dynamic([{ x: toTime("08:00"), y: 2 }, { x: toTime("09:00"), y: 3 }]), x: "x", y: "y")',
      "TSV043",
      "linearRegression(...) needs numbers, dates, dates and times, or absolute dates and times as x values, not a time.",
    ],
    [
      "predict(dynamic({ slope: 1 }), 2)",
      "TSV043",
      "predict(...) needs a line from linearRegression(...), with slope, intercept, and start, not an object.",
    ],
    [
      'predict(linearRegression([1, 2]), dynamic(toDate("2026-01-01")))',
      "TSV043",
      "predict(...) needs a number as its x, like the line's start, not a date.",
    ],
    [
      'predict(linearRegression([{ at: toAbsoluteDateTime("2026-01-01T00:00:00Z"), n: 1 }, { at: toAbsoluteDateTime("2026-01-02T00:00:00Z"), n: 2 }], x: "at", y: "n"), dynamic(toDate("2026-01-01")))',
      "TSV043",
      "predict(...) needs an absolute date and time as its x, like the line's start, not a date.",
    ],
  ];
  for (const [call, code, message] of cases)
    assert.deepEqual(failure(`${DYNAMIC}say ${call}\nexit`), [code, message], call);
});

test("randomWeighted chooses with one draw of the session generator, in proportion to the weights", () => {
  // The same seed gives the same draw, so the first draw decides the choice: "a" below 3/4 of the total weight. Seeds
  // 1 to 8 draw near 0; the last two fall on either side of 3/4.
  const twoDraws = compileValidPlan('say "${random()}"\nsay "${random()}"\nexit');
  const weighted = compileValidPlan(
    'say randomWeighted(dict{ "a": 3, "b": 0, "c": 1 })\nsay "${random()}"\nexit',
  );
  const saidWith = (plan: InstructionPlan, seed: number): string[] => {
    const { events, session } = firstStop(plan, { seed });
    assert.equal(session.view().failure, null, `seed ${seed}`);
    return saidTexts(events);
  };
  const chosenKeys = new Set<string>();
  for (const seed of [1, 2, 3, 4, 5, 6, 7, 8, 12000, 13000]) {
    const [draw, next] = saidWith(twoDraws, seed).map(Number);
    const [chosen, after] = saidWith(weighted, seed);
    assert.equal(chosen, draw! * 4 < 3 ? "a" : "c", `seed ${seed}`);
    chosenKeys.add(chosen!);
    // One draw only: the next random() is the generator's second number.
    assert.equal(Number(after), next, `seed ${seed}`);
  }
  assert.deepEqual([...chosenKeys].sort(), ["a", "c"]);
  // Only the proportions of the weights count, not their size.
  for (const seed of [5000, 123456789, 987654321, 2654435761]) {
    const chosen = ["5e-324", "1", "1e308"].map(
      (weight) => said(`say randomWeighted(dict{ "a": ${weight}, "b": ${weight} })\nexit`, seed)[0],
    );
    assert.deepEqual(new Set(chosen).size, 1, `seed ${seed}: ${chosen.join(", ")}`);
  }
  // A list of objects gives a copy of the chosen element.
  assert.deepEqual(
    said(
      [
        'let tasks = [{ name: "squats", chance: 0 }, { name: "plank", chance: 2 }]',
        'let task = randomWeighted(tasks, weight: "chance")',
        'task.name = "rest"',
        'say "${task.name} ${tasks[1].name}"',
        "exit",
      ].join("\n"),
    ),
    ["rest plank"],
  );
  assert.deepEqual(
    diagnostics(
      [
        'let key: string = randomWeighted(dict{ "a": 1 })',
        'let task = randomWeighted([{ name: "a", chance: 1 }], weight: "chance")',
        "let name: string = task.name",
        "exit",
      ].join("\n"),
    ),
    [],
  );
  assert.deepEqual(
    diagnostics('say randomWeighted(dict{ "a": "often" })\nexit')[0]?.[1],
    "randomWeighted(...) needs numbers, not text (string).",
  );
  assert.deepEqual(diagnostics('say randomWeighted([{ name: "a" }])\nexit')[0]?.[0], "TSV043");
  const cases: [string, string, string][] = [
    [
      'randomWeighted(dynamic(dict{ "a": 0 }))',
      "TSR039",
      "randomWeighted(...) needs at least one weight above 0.",
    ],
    [
      'randomWeighted(dynamic(dict{ "a": -1, "b": 2 }))',
      "TSR039",
      "randomWeighted(...) needs weights of at least 0, not -1.",
    ],
    [
      "randomWeighted(dynamic(dict{}))",
      "TSR018",
      "randomWeighted(...) of an empty dict has nothing to choose.",
    ],
    [
      'randomWeighted(dynamic(dict{ "a": "often" }))',
      "TSR060",
      "randomWeighted(...) needs numbers as weights, not text (string).",
    ],
  ];
  for (const [call, code, message] of cases)
    assert.deepEqual(failure(`${DYNAMIC}say ${call}\nexit`), [code, message], call);
});

test("a domain of a list function's numbers fails alike when the compiler can see them, whatever the list is", () => {
  for (const name of LIST_FUNCTIONS) {
    const contract: ListFunction = LIST_FUNCTION_CONTRACTS[name];
    if (contract.takes !== "values") continue;
    for (const domain of contract.domains)
      for (const value of [-1, 101, 100.5]) {
        const call = (list: string, number: string): string =>
          `${name}(${contract.parameters.map((parameter) => (parameter === "list" ? list : domain.reads.includes(parameter) ? number : "1")).join(", ")})`;
        const message = domain.problem([value]);
        assert.notEqual(message, undefined, `${name} ${value}`);
        assert.deepEqual(
          failure(`say ${call("dynamic([1, 2])", `dynamic(${value})`)}\nexit`, host("TSV078")),
          ["TSR039", message],
        );
        // (an unknown list, in a function no one calls: a warning, ADR 0021 rule 1.11)
        for (const [source, text] of [
          [`say ${call("[1, 2]", String(value))}\nexit`, message],
          [
            `function f(xs) {\n    return ${call("xs", String(value))}\n}\nexit`,
            `${message} ${PARKED_SENTENCE}`,
          ],
        ] as const)
          assert.deepEqual(diagnostics(source), [["TSV043", text, String(value)]], source);
      }
  }
});

test("values of another kind, or of several kinds, fail alike when the compiler can see them and at runtime", () => {
  const lists = [
    'let xs: list[integer | string] = [1, "a"]',
    "let xs: list[integer | duration] = [1, 2 s]",
    "let xs: list[calendarDuration | duration] = [1 calendar month, 2 s]",
  ];
  for (const name of LIST_FUNCTIONS) {
    const contract: ListFunction = LIST_FUNCTION_CONTRACTS[name];
    if (contract.takes === "line") continue;
    const rest = contract.parameters.length > 1 ? ", 50" : "";
    for (const list of lists) {
      const compiled = diagnostics(`${list}\nsay ${name}(xs${rest})\nexit`);
      assert.equal(compiled.length, 1, `${name}: ${list}`);
      assert.deepEqual(
        failure(`${DYNAMIC}${list}\nsay ${name}(dynamic(xs)${rest})\nexit`),
        ["TSV043", compiled[0]![1]],
        `${name}: ${list}`,
      );
    }
  }
  // An x value of a line, which is a number or one kind of date and time value.
  const points = 'let points = [{ x: toTime("12:00"), y: 1 }, { x: toTime("13:00"), y: 2 }]';
  const compiled = diagnostics(`${points}\nsay linearRegression(points, y: "y", x: "x")\nexit`);
  assert.deepEqual(
    failure(`${DYNAMIC}${points}\nsay linearRegression(dynamic(points), y: "y", x: "x")\nexit`),
    ["TSV043", compiled[0]?.[1]],
  );
});
