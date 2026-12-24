import assert from "node:assert/strict";
import baseTest from "node:test";

import { compileSource } from "../../../src/compiler.js";
import { serializableEquals } from "../../../src/runtime/values/serializable-values.js";
import type { SerializableRuntimeValue } from "../../../src/values/value-shapes.js";
import { playContinued, playValid } from "../../helpers/runtime/emitted-play.js";
import { skipping } from "../../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

test("objects, lists, sets, and ranges compare by value", () => {
  const cases = [
    ["{ a: 1, b: [1, 2] } == { b: [1, 2], a: 1 }", "true"],
    ['{ a: { b: "x" } } == { a: { b: "x" } }', "true"],
    ["{ a: 1 } == { a: 1, b: 2 }", "false"],
    ["{ a: null } == { b: null }", "false"],
    ["{ a: 1 } != { a: 2 }", "true"],
    ["[1, 2] == [1, 2]", "true"],
    ["[1, 2] == [2, 1]", "false"],
    ["[[1], []] == [[1], []]", "true"],
    ["set[1, 2] == set[2, 1]", "true"],
    ["set[1, 2] == set[1]", "false"],
    ["dynamic([1]) == set[1]", "false"],
    ["dynamic({ a: 1 }) == [1]", "false"],
    ["1..3 == 1..3", "true"],
    ["1..3 == 1..=3", "false"],
    ["{ wait: 1 s } == { wait: 1000 ms }", "true"],
    ['dynamic({ a: 1 }) == "{ a: 1 }"', "false"],
  ] as const;
  for (const [expression, expected] of cases) {
    // Known values of different kinds are never equal, which the compiler warns about (ADR 0021 rule 4.5).
    const result = playValid(
      `function dynamic(value) {\n  return value\n}\nsay "\${${expression}}"\nexit`,
    );
    assert.equal(result.failure, null, expression);
    assert.deepEqual(result.said, [expected], expression);
  }
});

/** A speaker whose list a later operand changes through a variable that holds the same speaker. */
const SPEAKER_PATH = "speaker announcer { samples: [3, 9, 17] }\nlet other = announcer\n";
/** The change in place and through a function, each with what declares it. */
const SPEAKER_CHANGES = [
  [SPEAKER_PATH, "other.samples.removeFirst()"],
  [`${SPEAKER_PATH}function take {\n    return other.samples.removeFirst()\n}\n`, "take()"],
] as const;

const SPEAKER_RECEIVERS = [
  "[announcer][0]",
  "[announcer].first",
  "{ who: announcer }.who",
  'dict { who: announcer }["who"]',
  "(null otherwise [announcer])[0]",
  "(null otherwise { cast: [announcer] }).cast[0]",
];

test("each operand is read when it is evaluated, left to right", async () => {
  const cases = [
    ['let items = [1]\nsay "${items == [items.removeAt(0)]}"\nexit', "true"],
    [
      'let items = [1]\nfunction take {\n    return items.removeAt(0)\n}\nsay "${items == [take()]}"\nexit',
      "true",
    ],
    ['let items = [1, 2]\nsay "${items != [items.removeFirst(), 2]}"\nexit', "false"],
    ['let items = [1]\nsay "${[items.removeAt(0)] == items}"\nexit', "false"],
    // A list's `reverse` changes it, although text's only reads.
    [
      'let items = [2, 1]\nsay "${items == [items.reverse(), items].get(1, default: [])}"\nexit',
      "false",
    ],
  ] as const;
  for (const [source, expected] of cases) {
    const result = playValid(source);
    assert.equal(result.failure, null, source);
    assert.deepEqual(result.said, [expected], source);
  }
  const within = [
    // A join's left side, also a property, an element or a found entry, and a join's current value.
    ["let x = [7, 8]\nsay x + [x.removeFirst()]\nexit", "[7, 8, 7]"],
    ["let x = { items: [7, 8] }\nsay x.items + [x.items.removeFirst()]\nexit", "[7, 8, 7]"],
    ["let x = [[7, 8]]\nsay x[0] + [x[0].removeFirst()]\nexit", "[7, 8, 7]"],
    ["let x = [[7, 8]]\nsay x.get(0, default: [0]) + [x[0].removeFirst()]\nexit", "[7, 8, 7]"],
    [
      'let x = dict { "a": [7, 8] }\nsay x.get("a", default: [0]) + [x["a"].removeFirst()]\nexit',
      "[7, 8, 7]",
    ],
    ["let x = [7, 8]\nx += [x.removeFirst()]\nsay x\nexit", "[7, 8, 7]"],
    ["let x = [7, 8]\nx = x + [x.removeFirst()]\nsay x\nexit", "[7, 8, 7]"],
    ["global x = [7, 8]\nx += [x.removeFirst()]\nsay x\nexit", "[7, 8, 7]"],
    // Only what is read changes: the path's target is stored to as before.
    [
      "let o = { items: [7, 8] }\no.items += [o.items.removeFirst()]\nsay o\nexit",
      "{ items: [7, 8, 7] }",
    ],
    // An index read's receiver whose root the expression calculated, read from a copy of that root.
    ["let x = [[7, 8]]\nsay x.get(0, default: [0])[x[0].removeFirst() - 7]\nexit", "7"],
    ["let m = [[7, 8]]\nsay (null otherwise m)[0][m[0].removeFirst() - 7]\nexit", "7"],
    // One whose receiver comes from a variable reads through a path, after its key, also through a function (V30 §5).
    ["let x = [1, 2]\nsay x[x.removeFirst() - 1]\nexit", "2"],
    [
      "let x = [1, 2]\nfunction take {\n    return x.removeFirst()\n}\nsay x[take() - 1]\nexit",
      "2",
    ],
  ] as const;
  for (const [source, expected] of within) {
    const result = playValid(source);
    assert.equal(result.failure, null, source);
    assert.deepEqual(result.said, [expected], source);
  }
});

// A path continues through a speaker even when the root was calculated (V30 §5).
test("a calculated receiver still reaches the speaker after the key changes its samples", () => {
  for (const receiver of SPEAKER_RECEIVERS)
    for (const [setup, key] of SPEAKER_CHANGES) {
      const source = `${setup}say ${receiver}.samples[${key} - 2]\nexit`;
      const result = playValid(source, { warnings: Array<string>(6).fill("TSV043") });
      assert.equal(result.failure, null, source);
      assert.deepEqual(result.said, ["17"], source);
    }
});

for (const [setup, key] of SPEAKER_CHANGES)
  test(`set[announcer].first reads samples after ${key}`, () => {
    const source = `${setup}say set[announcer].first.samples[${key} - 2]\nexit`;
    const result = playValid(source, { warnings: Array<string>(6).fill("TSV043") });
    assert.equal(result.failure, null, source);
    assert.deepEqual(result.said, ["17"], source);
  });

test("list contains and remove find an object by value", () => {
  const result = playValid(
    [
      "let offenses = [",
      '    { label: "late", text: "I was late" },',
      '    { label: "rude", text: "I was rude" },',
      '    { label: "late", text: "I was late" }',
      "]",
      'offenses.remove({ text: "I was late", label: "late" })',
      'say "${offenses.length} ${offenses[0].label} ${offenses[1].label}"',
      'say "${offenses.contains({ label: "rude", text: "I was rude" })}"',
      'offenses.remove({ label: "rude" })',
      'say "${offenses.length}"',
      "exit",
    ].join("\n"),
  );
  assert.equal(result.failure, null);
  assert.deepEqual(result.said, ["2 rude late", "true", "2"]);
  assert.deepEqual(
    result.events.flatMap((event) => (event.kind === "developerWarning" ? [event.code] : [])),
    ["TSW002"],
  );
});

test("removeAt, removeFirst, and removeLast remove and return an element", () => {
  const result = playValid(
    [
      'let tasks = ["wash", "feed", "walk", "sleep", "read"]',
      "let first = tasks.removeFirst()",
      "let middle = tasks.removeAt(1)",
      "let last = tasks.removeLast()",
      'say "${first} ${middle} ${last} ${tasks[0]} ${tasks[1]}"',
      "tasks.removeAt(tasks.length - 1)",
      "tasks.removeFirst()",
      'say "${tasks.length}"',
      'let offenses = [{ label: "late" }, { label: "rude" }]',
      "let picked = offenses.removeAt(1)",
      'say "${picked.label} ${offenses.length}"',
      "exit",
    ].join("\n"),
  );
  assert.equal(result.failure, null);
  assert.deepEqual(result.said, ["wash walk read feed sleep", "0", "rude 1"]);
});

test("removal fails at runtime for an invalid index or an empty list", () => {
  // Stored values the compiler cannot know: a typed index, and under a computed key, which has no type, a fraction
  // and a set, each with the warning of its check when the script runs (V30 §13).
  const scriptStorage = [
    { key: "index", value: -1 },
    { key: "fraction", value: 0.5 },
    { key: "receiver", value: { kind: "set" as const, items: [1] } },
  ];
  const cases = [
    [
      'let items = ["a"]\nitems.removeAt(1)\nexit',
      [],
      "TSR025",
      "Cannot remove index 1: 'items' has 1 element, so its only index is 0. Check the index against 'items.length' first.",
    ],
    [
      'let items = ["a"]\nlet index: integer = load("index", default: 0)\nitems.removeAt(index)\nexit',
      [],
      "TSV045",
      "A list index cannot be negative, but the index is -1. The first element is at index 0, and the last at 'items.length - 1'.",
    ],
    [
      "let items = []\nitems.removeAt(0)\nexit",
      [],
      "TSR025",
      "Cannot remove index 0: 'items' is empty. Check 'items.length' first.",
    ],
    [
      'let items = ["a"]\nitems.removeAt(load("fraction" + "", default: 0))\nexit',
      ["TSV043"],
      "TSR024",
      "A list index must be a whole number (integer), but this is 0.5. Round the number with the floor, round or ceil function first.",
    ],
    [
      "let items = []\nitems.removeFirst()\nexit",
      [],
      "TSR018",
      "Cannot call removeFirst() on an empty list. Check that the list's length is above 0 first.",
    ],
    [
      'let items = ["a"]\nitems.removeLast()\nlet gone = items.removeLast()\nexit',
      [],
      "TSR018",
      "Cannot call removeLast() on an empty list. Check that the list's length is above 0 first.",
    ],
    [
      'let items = load("receiver" + "", default: [0])\nitems.removeAt(0)\nexit',
      ["TSV043"],
      "TSR016",
      "Sets have no method 'removeAt'.",
    ],
  ] as const;
  for (const [source, warnings, code, message] of cases) {
    const failure = playValid(source, { scriptStorage, warnings }).failure;
    assert.deepEqual([failure?.code, failure?.message], [code, message], source);
  }
});

const NEGATIVE_INDEX =
  "error TSV045 A list index cannot be negative, but the index is -1. The first element is at index 0, and the last at 'items.length - 1'.";

function checkIndex(statement: string, expected: string | null) {
  const diagnostics = compileSource(`let items = [1]\n${statement}\nexit`).diagnostics;
  assert.deepEqual(
    diagnostics.map(
      (diagnostic) => `${diagnostic.severity} ${diagnostic.code} ${diagnostic.message}`,
    ),
    expected === null ? [] : [expected],
    statement,
  );
}

test("the compiler reports a list index it can see is invalid", () => {
  const fractional = (use: string, value: string) =>
    `error TSV043 ${use} a whole number (integer), but '${value}' is a number that can have decimals. Round the number with the floor, round or ceil function first.`;
  const wrongKind = (use: string, value: string, kind: string) =>
    `error TSV043 ${use} a whole number (integer), but '${value}' is ${kind}. Use a whole number here.`;
  const cases = [
    ["items.removeAt(-1)", NEGATIVE_INDEX],
    ["items.removeAt(0.5)", fractional("removeAt() needs", "0.5")],
    ['items.removeAt("0")', wrongKind("removeAt() needs", '"0"', "text (string)")],
    ["say items[1 / 2]", fractional("A list index must be", "1 / 2")],
    [
      'let index: string = "0"\nitems.removeAt(index)',
      wrongKind("removeAt() needs", "index", "text (string)"),
    ],
    [
      "let flag = true\nsay items[flag]",
      wrongKind("A list index must be", "flag", "true or false (boolean)"),
    ],
    ['let name = "a"\nitems[name] = 2', wrongKind("A list index must be", "name", "text (string)")],
    ["items.removeAt(1 < 2)", wrongKind("removeAt() needs", "1 < 2", "true or false (boolean)")],
    ["items.removeAt(1.0)", fractional("removeAt() needs", "1.0")],
    ["let index: number = 0\nsay items[index]", fractional("A list index must be", "index")],
    [
      "let s = set[1]\ns.removeAt(0)",
      "error TSV043 A set has no method 'removeAt', so 's.removeAt(0)' cannot be used.",
    ],
    // No run calls remove, so the use of its nullable parameter only warns (ADR 0021 rule 1.8).
    [
      "function remove(index: integer?) {\n    items.removeAt(index)\n}",
      "warning TSV043 removeAt() needs a whole number (integer), but 'index' may be null here. If it is, the Tease stops with an error at this line. Check 'index' first, as in 'if index != null { items.removeAt(index) }', or give a fallback after 'otherwise'. This line never runs.",
    ],
  ] as const;
  for (const [statement, expected] of cases) checkIndex(statement, expected);
});

test("a negative index fails on a list read", () => {
  checkIndex("say items[-1]", NEGATIVE_INDEX);
});

test("a negative index fails on a list store", () => {
  checkIndex("items[-(1)] = 2", NEGATIVE_INDEX);
});

test("a null check before removeAt in an uncalled function", () => {
  // #6411: the check narrows 'index', so this warning is the checker's gap, not V30's.
  checkIndex(
    "function remove(index: integer?) {\n    if index != null {\n        items.removeAt(index)\n    }\n}",
    "warning TSV043 removeAt() needs a whole number (integer), but 'index' may be null here. If it is, the Tease stops with an error at this line. Check 'index' first, as in 'if index != null { items.removeAt(index) }', or give a fallback after 'otherwise'. This line never runs.",
  );
});

test("a removed element has the static type of the list's elements", () => {
  const cases = [
    'let next = [1, 2].removeFirst()\nnext = "x"\nexit',
    "let last: string = [1, 2].removeLast()\nexit",
    'let items = [1]\nitems.add(["x"].removeAt(0))\nexit',
  ];
  for (const source of cases) {
    assert.deepEqual(
      compileSource(source).diagnostics.map((diagnostic) => diagnostic.code),
      ["TSV041"],
      source,
    );
  }
});

test("removal by value and position plays the same restored or forked at every stop", async () => {
  const played = await playContinued(
    [
      "let offenses = [",
      '    { label: "late", text: "I was late" },',
      '    { label: "rude", text: "I was rude" },',
      '    { label: "lazy", text: "I was lazy" },',
      '    { label: "loud", text: "I was loud" }',
      "]",
      'offenses.remove({ label: "rude", text: "I was rude" })',
      'say "${offenses.length}"',
      "wait 1 s",
      "let gone = offenses.removeAt(0)",
      "let newest = offenses.removeLast()",
      'say "${gone.label} ${newest.label} ${offenses == [{ text: "I was lazy", label: "lazy" }]}"',
      'say "${offenses.removeFirst().label} ${offenses.length}"',
      "exit",
    ].join("\n"),
  );
  assert.deepEqual(played.said, ["3", "late loud true", "lazy 0"]);
});

test("structural equality stops at a scalar mismatch before visiting nested values", () => {
  // Only the length of these payloads may be read; visiting an element throws.
  const unvisited = <T>(length: number): T[] =>
    new Proxy<T[]>([], {
      get: (_target, key) => {
        if (key === "length") return length;
        throw new Error(`Visited payload member ${String(key)}.`);
      },
    });
  const payloads: SerializableRuntimeValue[] = [
    { kind: "list", items: unvisited(4096) },
    { kind: "set", items: unvisited(4096) },
    { kind: "object", properties: unvisited(4096) },
  ];
  for (const payload of payloads) {
    const record = (id: number): SerializableRuntimeValue => ({
      kind: "object",
      properties: [
        { name: "payload", value: payload },
        { name: "id", value: id },
      ],
    });
    assert.equal(serializableEquals(record(1), record(2)), false);
  }
});

test("structural equality compares deeply nested values without native recursion", () => {
  const depth = 100_000;
  const nested = (): SerializableRuntimeValue => {
    let value: SerializableRuntimeValue = 1;
    for (let level = 0; level < depth; level += 1) value = { kind: "list", items: [value] };
    return value;
  };
  assert.equal(serializableEquals(nested(), nested()), true);
});
