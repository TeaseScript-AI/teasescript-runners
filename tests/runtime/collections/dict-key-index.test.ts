import assert from "node:assert/strict";
import baseTest from "node:test";

import type { RuntimeCapabilityCall } from "../../../src/runtime/values/builtin-calls.js";
import { playContinued, type PlayOptions, playValid } from "../../helpers/runtime/emitted-play.js";
import { skipping } from "../../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

/** A script identity: the compiler follows its calls (V30 §11), so it knows what one gives, unlike a host value. */
const DYNAMIC = "function dynamic(value) {\n    return value\n}\n";

/** A host function that gives back its argument, so `dynamic(...)` gives a value that comes from the host. */
function host(...warnings: string[]): PlayOptions {
  return { builtins: { dynamic: (call: RuntimeCapabilityCall) => call.positional[0]! }, warnings };
}

/** What a script that runs to its end, waiting nowhere, says. */
function says(source: string, options: PlayOptions = {}): string[] {
  const result = playValid(source, options);
  assert.equal(result.failure, null);
  assert.equal(result.status, "halted", "the script waits");
  return result.said;
}

function failure(source: string, options: PlayOptions = {}): [string[], string, string] {
  const result = playValid(source, options);
  assert.ok(result.failure !== null, "the script did not fail");
  return [result.said, result.failure.code, result.failure.message];
}

test("dict keys keep source order, replacement in place, stored nulls, and their meaning as plain text", () => {
  assert.deepEqual(
    says(
      [
        DYNAMIC,
        'let first = dynamic("x")',
        'let second = dynamic("y")',
        // Number-like keys stay text in source order, and a later equal key replaces the first in its position.
        'let d = dict{ "2": "two", "10": "ten", "1": "one", [first]: "x1", [second]: "y", [first]: "x2" }',
        "say d",
        // Names that JavaScript objects inherit are ordinary keys, missing until stored.
        'say d.contains("toString")',
        'say d.contains("__proto__")',
        'say d.get("constructor", default: "none")',
        'say d.contains("hasOwnProperty")',
        'say d.contains("02")',
        'd["__proto__"] = "proto"',
        'd["constructor"] = "maker"',
        'd["toString"] = "text"',
        'say d["__proto__"]',
        'say d.contains("constructor")',
        // A removed key that comes back is added at the end.
        'd.remove("2")',
        'd["2"] = "again"',
        "say d.keys",
        'say d.remove("__proto__")',
        'say d.contains("__proto__")',
        // A stored null is a value, not a missing key.
        'let notes: dict[string, string?] = dict{ quiet: null, loud: "yes" }',
        'say notes.contains("quiet")',
        'say notes.get("quiet", default: "unset")',
        'say notes["quiet"]',
        'say notes.remove("quiet")',
        'say notes.get("quiet", default: "unset")',
        "exit",
      ].join("\n"),
      // (the two names that no line stores)
      { warnings: ["TSV081", "TSV081"] },
    ),
    [
      'dict{ "2": "two", "10": "ten", "1": "one", "x": "x2", "y": "y" }',
      "false",
      "false",
      "none",
      "false",
      "false",
      "proto",
      "true",
      '["10", "1", "x", "y", "__proto__", "constructor", "toString", "2"]',
      "proto",
      "false",
      "true",
      "null",
      "null",
      "null",
      "unset",
    ],
  );
});

test("a lookup evaluates the default only for a missing key and fails for a key that is not text", () => {
  const prefix = [
    "function note(text) {",
    '    say "default ${text}"',
    "    return text",
    "}",
    'let d = dict{ a: "kept" }',
    // (a key the compiler does not know, so that it says nothing of the names below)
    'd[["a"].random()] = "kept"',
  ].join("\n");
  assert.deepEqual(
    says(
      `${prefix}\nsay d.get("a", default: note("one"))\nsay d.get("b", default: note("two"))\nexit`,
    ),
    ["kept", "default two", "two"],
  );
  const missing = (key: string) =>
    `Dictionary has no key "${key}". Check d.contains("${key}") first`;
  assert.deepEqual(failure(`${prefix}\nsay d["toString"]\nexit`), [
    [],
    "TSR061",
    `${missing("toString")}, or give it a value for when it is missing, with d.get("toString", default: …).`,
  ]);
  assert.deepEqual(failure(`${prefix}\nsay d.remove("constructor")\nexit`), [
    [],
    "TSR061",
    `${missing("constructor")}.`,
  ]);
  const notText =
    'A dict key is text (string), but this is a whole number (integer). Write a number key as text, as in "${id}".';
  assert.deepEqual(failure(`${prefix}\nsay d[dynamic(2)]\nexit`, host("TSV043")), [
    [],
    "TSR062",
    notText,
  ]);
  assert.deepEqual(
    failure(`${prefix}\nsay d.get(dynamic(2), default: note("three"))\nexit`, host("TSV043")),
    [[], "TSR062", notText],
  );
  // The calls in a literal's entries run in source order before a key that is not text fails it.
  assert.deepEqual(
    failure(`${prefix}\nsay dict{ a: note("a"), [dynamic(2)]: note("b") }\nexit`, host("TSV043")),
    [["default a", "default b"], "TSR062", notText],
  );
});

test("a wide literal and a large dict a script builds keep every key in order and in reach", () => {
  const width = 40;
  const literal = Array.from({ length: width }, (_, index) => `k${index}: ${index}`).join(", ");
  const result = playValid(
    [
      `let wide = dict{ ${literal} }`,
      "let total = 0",
      "let position = 0",
      "let ordered = true",
      "for key in wide {",
      '    if key != "k${position}" {',
      "        ordered = false",
      "    }",
      "    total += wide[key]",
      "    position += 1",
      "}",
      "say ordered",
      "say total",
      `say wide.contains("k${width - 1}")`,
      `say wide.contains("k${width}")`,
      "let counts: dict[string, integer] = dict{}",
      "for i in 0..200 {",
      '    let key = "k${i % 40}"',
      "    counts[key] = counts.get(key, default: 0) + 1",
      "}",
      "say counts.length",
      "for i in 0..40 {",
      "    if i % 2 == 0 {",
      '        counts.remove("k${i}")',
      "    }",
      "}",
      'counts["k0"] = 100',
      "say counts.length",
      "say counts.keys[0]",
      "say counts.keys[20]",
      'say counts.get("k2", default: -1)',
      'say counts["k39"]',
      'say counts["k0"]',
      "exit",
    ].join("\n"),
    { warnings: ["TSV081"] },
  );
  assert.equal(result.failure, null);
  assert.deepEqual(result.said, [
    "true",
    String((width * (width - 1)) / 2),
    "true",
    "false",
    "40",
    "21",
    "k1",
    "k0",
    "-1",
    "5",
    "100",
  ]);
});

test("every change to a dict, also one reached through a path or a call, keeps its lookups exact", () => {
  assert.deepEqual(
    says(
      [
        "let d = dict{ a: 1, b: 2 }",
        'say d.contains("a")',
        'd["c"] = 3',
        'd["a"] = 10',
        'd["b"] += 5',
        'say [d["a"], d["b"], d["c"]]',
        "say d.keys",
        'd.remove("a")',
        'say d.contains("a")',
        'say d.get("a", default: 0)',
        "d.clear()",
        'say d.contains("b")',
        'd["b"] = 1',
        'say d.contains("c")',
        "say d",
        "d = dict{ z: 26 }",
        'say d.contains("b")',
        "let rows = [dict{ k: 1 }]",
        'say rows[0].contains("k")',
        'rows[0]["j"] = 2',
        'rows[0].remove("k")',
        'say rows[0].contains("k")',
        "say rows",
        "let holder = { table: dict{ k: 1 } }",
        'say holder.table.contains("k")',
        'holder.table["m"] = 6',
        'holder.table.remove("k")',
        'say holder.table.contains("k")',
        'say holder.table["m"]',
        "let outer = dict{ inner: dict{ k: 1 } }",
        'say outer["inner"].contains("k")',
        'outer["inner"]["n"] = 2',
        'outer["inner"].clear()',
        'outer["inner"]["k"] = 3',
        'say outer["inner"].contains("n")',
        "say outer",
        // A function changes a dict that its caller reads.
        "let shared = dict{ k: 1, l: 2 }",
        "function change {",
        '    shared.remove("k")',
        '    shared["k"] = 3',
        '    shared["m"] = 4',
        "}",
        'say shared.contains("m")',
        "change()",
        'say shared.contains("m")',
        "say shared",
        // A pair loop goes through the entries it took, while the dict changes.
        "let walked = dict{ a: 1, b: 2 }",
        "for key, value in walked {",
        "    walked.remove(key)",
        '    walked["${key}${key}"] = value',
        "}",
        'say walked.contains("a")',
        "say walked",
        "exit",
      ].join("\n"),
    ),
    [
      "true",
      "[10, 7, 3]",
      '["a", "b", "c"]',
      "false",
      "0",
      "false",
      "false",
      'dict{ "b": 1 }',
      "false",
      "true",
      "false",
      '[dict{ "j": 2 }]',
      "true",
      "false",
      "6",
      "true",
      "false",
      'dict{ "inner": dict{ "k": 3 } }',
      "false",
      "true",
      'dict{ "l": 2, "k": 3, "m": 4 }',
      "false",
      'dict{ "aa": 1, "bb": 2 }',
    ],
  );
});

test("a dict restored from a save at any stop finds the keys it had and takes changes", async () => {
  const result = await playContinued(
    [
      "let d = dict{ a: 1, b: 2 }",
      'say d.contains("a")',
      "wait 1 s",
      'd["c"] = 3',
      'd.remove("a")',
      "wait 1 s",
      'say d.contains("a")',
      "say d.keys",
      'd["a"] = 4',
      "wait 1 s",
      'say d["a"]',
      "say d.keys",
      "d.clear()",
      "wait 1 s",
      'say d.contains("b")',
      'd["b"] = 5',
      "say d",
      "exit",
    ].join("\n"),
  );
  assert.deepEqual(result.said, [
    "true",
    "false",
    '["b", "c"]',
    "4",
    '["b", "c", "a"]',
    "false",
    'dict{ "b": 5 }',
  ]);
});

test("a copy of a dict and the dict it came from change apart", () => {
  assert.deepEqual(
    says(
      [
        "let a = dict{ x: 1, y: 2 }",
        'say a.contains("x")',
        "let b = a",
        'say b.contains("x")',
        'b["z"] = 3',
        'b.remove("x")',
        'a["y"] = 20',
        "say a",
        "say b",
        'say a.contains("z")',
        'say b.contains("x")',
        "function grow(table: dict[string, integer]): dict[string, integer] {",
        '    table["w"] = 4',
        '    table.remove("y")',
        "    return table",
        "}",
        "let c = grow(a)",
        'c["x"] = 100',
        "say a",
        "say c",
        "let pair = [a, a]",
        'pair[0]["q"] = 1',
        'say pair[1].contains("q")',
        'say a.contains("q")',
        "say a == dict{ y: 20, x: 1 }",
        "exit",
      ].join("\n"),
      { warnings: ["TSV081", "TSV081"] },
    ),
    [
      "true",
      "true",
      'dict{ "x": 1, "y": 20 }',
      'dict{ "y": 2, "z": 3 }',
      "false",
      "false",
      'dict{ "x": 1, "y": 20 }',
      'dict{ "x": 100, "w": 4 }',
      "false",
      "false",
      "true",
    ],
  );
});

const PREPARED_CHANGES = [
  'let d = dict{ "k": [1], "other": [2] }',
  "function grow {",
  "    for i in 0..10 {",
  '        d["n${i}"] = [i]',
  "    }",
  "    return 3",
  "}",
  'd["k"].add(grow())',
  'say d["k"]',
  "say d.length",
  "function move {",
  '    d.remove("k")',
  '    d["k"] = [9]',
  "    return 4",
  "}",
  'd["k"].add(move())',
  'say d["k"]',
  "say d.keys[d.length - 1]",
  "function swap {",
  '    d["other"] = [7]',
  "    return 5",
  "}",
  'd["other"].add(swap())',
  'say d["other"]',
  "function wipe {",
  "    d.clear()",
  '    d["k"] = [0]',
  "    return 6",
  "}",
  'd["k"].add(wipe())',
  "say d",
  'let e = dict{ "k": [[1]], "j": [[5]] }',
  'e["j"][0].add(e["k"].length)',
  "say e",
  "exit",
].join("\n");
const PREPARED_RESULTS = [
  "[1, 3]",
  "12",
  "[9, 4]",
  "k",
  "[7, 5]",
  'dict{ "k": [0, 6] }',
  'dict{ "k": [[1]], "j": [[5, 1]] }',
];

test("a prepared dict change follows the key across growth, removal and replacement", () => {
  assert.deepEqual(says(PREPARED_CHANGES), PREPARED_RESULTS);
});

test("prepared dict changes survive a save inside each call", async () => {
  const waiting = PREPARED_CHANGES.replaceAll(/^(function \w+ \{)$/gmu, "$1\n    wait 1 ms");
  assert.deepEqual((await playContinued(waiting)).said, PREPARED_RESULTS);
});

test("a prepared dict change fails when its key is gone", () => {
  assert.deepEqual(
    failure('let e = dict{ "k": [[1]] }\ne["k"][e.remove("k").length - 1].add(4)\nexit'),
    [
      [],
      "TSR061",
      'The key "k" of the dict this path uses no longer exists: something in the same statement removed it or replaced the dict. Make that change in a separate statement.',
    ],
  );
});
