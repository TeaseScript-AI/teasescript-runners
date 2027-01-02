import assert from "node:assert/strict";
import baseTest from "node:test";

import { compileSource } from "../../../src/compiler.js";
import { parse } from "../../../src/parser.js";
import { validateInstructionPlan } from "../../../src/plan/validation.js";
import type { RuntimeCapabilityCall } from "../../../src/runtime/values/builtin-calls.js";
import type { SerializableRuntimeValue } from "../../../src/values/value-shapes.js";
import { compileValidPlan } from "../../helpers/compile-valid-plan.js";
import {
  playContinued,
  type PlayOptions,
  playValid,
  savedAtFirstStop,
} from "../../helpers/runtime/emitted-play.js";
import { skipping } from "../../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

/** A script identity: the compiler follows its calls (V30 §11), so it knows what one gives, unlike a host value. */
const DYNAMIC = "function dynamic(value) {\n    return value\n}\n";

/** A host function that gives back its argument, so `dynamic(...)` gives a value that comes from the host. */
function host(...warnings: string[]): PlayOptions {
  return { builtins: { dynamic: (call: RuntimeCapabilityCall) => call.positional[0]! }, warnings };
}

function says(source: string, warnings: readonly string[] = []): string[] {
  const result = playValid(source, { warnings });
  assert.equal(result.failure, null, JSON.stringify(result.failure));
  return result.said;
}

/** The runtime failure of `source`, played with `options` (its stored values, its warnings' codes). */
function failure(source: string, options: PlayOptions = {}): [string, string] | null {
  const failed = playValid(source, options).failure;
  return failed === null ? null : [failed.code, failed.message];
}

function diagnostics(source: string): [string, string, string][] {
  return compileSource(source).diagnostics.map((diagnostic) => [
    diagnostic.code,
    diagnostic.message,
    source.slice(diagnostic.span.start.offset, diagnostic.span.end.offset),
  ]);
}

function codes(source: string): [string, string][] {
  return diagnostics(source).map(([code, , text]) => [code, text]);
}

/** Each diagnostic's severity, code and the source text it marks. */
function marked(source: string): [string, string, string][] {
  return compileSource(source).diagnostics.map((diagnostic) => [
    diagnostic.severity,
    diagnostic.code,
    source.slice(diagnostic.span.start.offset, diagnostic.span.end.offset),
  ]);
}

test("a dict literal takes written, quoted, and computed keys in source order, and say shows its entries", () => {
  assert.deepEqual(
    says(
      [
        'let spare = "spare"',
        'let toys = dict{ collar: "leather collar", "soft cuffs": "wrist cuffs", [spare]: "spare gag" }',
        "say toys",
        'say toys["soft cuffs"]',
        "say dict{}",
        'say [dict{ "a\\"b": [1, 2] }]',
        // A collision from runtime data replaces the earlier entry in its position.
        'let first = "x"',
        'let again = "x"',
        "say dict{ [first]: 1, z: 2, [again]: 3 }",
        "exit",
      ].join("\n"),
    ),
    [
      'dict{ "collar": "leather collar", "soft cuffs": "wrist cuffs", "spare": "spare gag" }',
      "wrist cuffs",
      "dict{}",
      '[dict{ "a\\"b": [1, 2] }]',
      'dict{ "x": 3, "z": 2 }',
    ],
  );
  // Each key is evaluated before its value.
  assert.deepEqual(
    says(
      [
        "function key(name) {",
        '    say "key ${name}"',
        "    return name",
        "}",
        "function value(amount) {",
        '    say "value ${amount}"',
        "    return amount",
        "}",
        'let table = dict{ [key("a")]: value(1), [key("b")]: value(2) }',
        "say table",
        "exit",
      ].join("\n"),
    ),
    ["key a", "value 1", "key b", "value 2", 'dict{ "a": 1, "b": 2 }'],
  );
});

test("reads, writes, and dict methods keep insertion order, and get gives the default for a missing key", () => {
  assert.deepEqual(
    says(
      [
        'let toys = dict{ collar: "leather", cuffs: "wrist" }',
        'toys["collar"] = "chain"',
        'toys["gag"] = "ball"',
        "say toys",
        "say toys.length",
        'say toys.contains("cuffs")',
        'say toys.contains("rope")',
        "say toys.keys",
        "say toys.values",
        'say toys.remove("cuffs")',
        "say toys",
        'say toys.get("rope", default: "none")',
        'say toys.get("gag", default: "none")',
        "toys.clear()",
        "say toys",
        "let notes: dict[string, string?] = dict{ quiet: null }",
        'say notes.get("quiet", default: "unset")',
        "let counts: dict[string, integer] = dict{}",
        'counts["spank"] = counts.get("spank", default: 0) + 1',
        'counts["spank"] += 2',
        "say counts",
        "exit",
      ].join("\n"),
      ["TSV081", "TSV081"],
    ),
    [
      'dict{ "collar": "chain", "cuffs": "wrist", "gag": "ball" }',
      "3",
      "true",
      "false",
      '["collar", "cuffs", "gag"]',
      '["chain", "wrist", "ball"]',
      "wrist",
      'dict{ "collar": "chain", "gag": "ball" }',
      "none",
      "ball",
      "dict{}",
      "null",
      'dict{ "spank": 3 }',
    ],
  );
});

test("a missing key, a key that is not text, and ${dict} fail with the fix", () => {
  // (drawn, so that the compiler does not know the key)
  const toys = 'let toys = dict{ collar: "leather" }\nlet name = ["cuffs"].random()\n';
  const missing = 'Dictionary has no key "cuffs". Check toys.contains(name) first.';
  // A computed key's read: dict-operations.test.ts, "a key the dict does not have fails, …".
  assert.deepEqual(failure(`${toys}let old = toys.remove(name)\nexit`), ["TSR061", missing]);
  const counts = 'let counts = dict{ a: 1 }\ncounts[["a"].random()] = 1\n';
  assert.deepEqual(failure(`${counts}counts["b"] += 1\nexit`), [
    "TSR061",
    'Dictionary has no key "b". Check counts.contains("b") first, or give it a value for when it is missing, with counts.get("b", default: …).',
  ]);
  assert.deepEqual(failure(`${toys}say toys[dynamic(5)]\nexit`, host("TSV043")), [
    "TSR062",
    'A dict key is text (string), but this is a whole number (integer). Write a number key as text, as in "${id}".',
  ]);
  assert.deepEqual(failure(`${toys}say "\${dynamic(toys)}"\nexit`, host("TSV042")), [
    "TSV042",
    "'${...}' cannot show a dict. Select one value with 'dict[key]', or show every value with 'dict.values.join()'.",
  ]);
});

test("a key the compiler sees is not text, and ${dict}, are compile errors with the fix", () => {
  const toys = 'let toys = dict{ collar: "leather" }\nlet name = "cuffs"\n';
  assert.deepEqual(diagnostics(`${toys}let id = 5\nsay toys[id]\nsay "\${toys}"\nexit`), [
    [
      "TSV043",
      'A dict key is text (string), but this is a whole number (integer). Write a number key as text, as in "${id}".',
      "id",
    ],
    [
      "TSV042",
      "'${...}' cannot show a dict. Select one value with 'toys[key]', or show every value with 'toys.values.join()'.",
      "toys",
    ],
  ]);
});

test("a dict literal's read and remove of a key it does not have are compile errors with the runtime's text", () => {
  // With the runtime's text, which a key spelled as a call gets at runtime (dict-operations.test.ts, "a key the dict
  // does not have fails, …").
  const literal = 'Dictionary has no key "b". Check it with contains("b") first';
  assert.deepEqual(diagnostics('say dict{ a: 1 }["b"]\nsay dict{ a: 1 }.remove("b")\nexit'), [
    [
      "TSV043",
      `${literal}, or give it a value for when it is missing, with get("b", default: …).`,
      '"b"',
    ],
    ["TSV043", `${literal}.`, '"b"'],
  ]);
});

test("a loop goes through the keys as they were when it started", () => {
  assert.deepEqual(
    says(
      [
        "let toys = dict{ a: 1, b: 2, c: 3 }",
        "for key in toys {",
        "    say key",
        '    toys["${key}${key}"] = 0',
        '    if toys.contains("b") {',
        '        toys.remove("b")',
        "    }",
        "}",
        "say toys",
        "exit",
      ].join("\n"),
    ),
    ["a", "b", "c", 'dict{ "a": 1, "c": 3, "aa": 0, "bb": 0, "cc": 0 }'],
  );
  assert.deepEqual(codes("for key in dict{ a: 1 } {\n    let n: integer = key\n}\nexit"), [
    ["TSV041", "key"],
  ]);
});

test("for key, value goes through the entries as they were when it started, with a copy of each value", () => {
  assert.deepEqual(
    says(
      [
        "let toys = dict{ rope: { uses: 1 }, cuffs: { uses: 2 } }",
        "let calls = 0",
        "function source {",
        "    calls += 1",
        "    return toys",
        "}",
        "for key, value in source() {",
        // Changing the copy, or the source's entries, changes neither the other nor a later entry.
        "    value.uses += 10",
        "    if toys.contains(key) {",
        "        toys[key].uses += 100",
        "    }",
        '    toys["added"] = { uses: 0 }',
        '    if toys.contains("cuffs") {',
        '        toys.remove("cuffs")',
        "    }",
        '    say "${key} ${value.uses}"',
        "}",
        "say calls",
        "say toys",
        "for key, value in dict{} {",
        '    say "never"',
        "}",
        "exit",
      ].join("\n"),
      ["TSV065"],
    ),
    ["rope 11", "cuffs 12", "1", 'dict{ "rope": { uses: 101 }, "added": { uses: 0 } }'],
  );
});

test("nested dict pair loops support break and continue", () => {
  assert.deepEqual(
    says(
      [
        "let grid = dict{ a: dict{ x: 1, y: 2 }, b: dict{ x: 3 }, c: dict{ x: 4 } }",
        "for row, cells in grid {",
        '    if row == "c" {',
        "        break",
        "    }",
        "    for column, n in cells {",
        '        if column == "y" {',
        "            continue",
        "        }",
        '        say "${row}${column}=${n}"',
        "    }",
        "}",
        "exit",
      ].join("\n"),
    ),
    ["ax=1", "bx=3"],
  );
});

test("for key, value takes a dict, a text key, and the dict's value type, which assignments may widen", () => {
  // The source may be a part of a list or dict, whose own index or key is judged by what holds that part (V30 §23, §40).
  assert.deepEqual(says("for key, value in [dict{ a: 1 }][0] {\n    say value\n}\nexit"), ["1"]);
  assert.deepEqual(
    says('let d = dict{ a: ["x", "y"] }\nfor item in d["a"] {\n    say item\n}\nexit'),
    ["x", "y"],
  );
  assert.deepEqual(marked('let d = dict{ a: ["x"] }\nfor item in d[0] {\n    say item\n}\nexit'), [
    ["error", "TSV043", "0"],
  ]);
  assert.deepEqual(
    says("for key, value in dict{ a: 1 } {\n    value = 1.5\n    say value\n}\nexit"),
    ["1.5"],
  );
  assert.deepEqual(codes("for key, value in dict{ a: 1 } {\n    let n: integer = key\n}\nexit"), [
    ["TSV041", "key"],
  ]);
  assert.deepEqual(codes('for key, value in dict{ a: "x" } {\n    value = 1\n}\nexit'), [
    ["TSV041", "1"],
  ]);
  // A source the compiler can see is no dict is a compile error, and no plan (V30 §23).
  for (const written of ["[1, 2]", "3"]) {
    const source = `for key, value in ${written} {\n}\nexit`;
    const { diagnostics: found, plan } = compileSource(source);
    assert.deepEqual(
      found.map(({ severity, code, span }) => [
        severity,
        code,
        source.slice(span.start.offset, span.end.offset),
      ]),
      [["error", "TSV012", written]],
    );
    assert.equal(plan, null);
  }
  // A line may break after the comma, also with a blank line.
  assert.deepEqual(says("for key,\n    value in dict{ a: 1 } {\n    say value\n}\nexit"), ["1"]);
  assert.deepEqual(says("for key,\n\n    value in dict{ a: 1 } {\n    say value\n}\nexit"), ["1"]);
  // Without a value name, the next line's closing brace or statement stays for recovery.
  for (const source of [
    'if true {\n    for key,\n}\nsay "after"\nexit',
    'if true {\n    for key,\n\n}\nsay "after"\nexit',
    'for key,\nsay "after"\nexit',
  ]) {
    const parsed = parse(source);
    assert.deepEqual(
      parsed.diagnostics.map((diagnostic) => diagnostic.code),
      ["TSP013"],
      source,
    );
    assert.deepEqual(
      parsed.program.statements.map((statement) => statement.kind),
      source.startsWith("if")
        ? ["ifStatement", "sayStatement", "exitStatement"]
        : ["sayStatement", "exitStatement"],
      source,
    );
  }
  assert.deepEqual(codes("for key, key in dict{ a: 1 } {\n}\nexit"), [["TSV001", "key"]]);
  // The header error comes first; the unparsed block then recovers.
  assert.equal(codes("for key, in dict{ a: 1 } {\n}\nexit")[0]?.[0], "TSP013");
  // A source the compiler cannot know, a load under a computed key, gets a warning and is checked when the loop starts.
  assert.deepEqual(
    failure('for key, value in load("source" + "", default: dict{}) {\n}\nexit', {
      scriptStorage: [{ key: "source", value: { kind: "list", items: [1] } }],
      warnings: ["TSV012"],
    }),
    [
      "TSR044",
      "'for key, value' goes through the keys and values of a dict, but this is a list. Go through a list with one variable.",
    ],
  );
});

const PAIR_LOOP = [
  "let toys = dict{ rope: [1], cuffs: [2] }",
  "for key, value in toys {",
  "    wait 1 s",
  "    value.add(3)",
  "    toys[key] = value",
  '    say "${key} ${value.length}"',
  "}",
  "say toys",
  "exit",
].join("\n");

test("a dict pair loop resumes from a save at every stop", async () => {
  assert.deepEqual((await playContinued(PAIR_LOOP)).said, [
    "rope 2",
    "cuffs 2",
    'dict{ "rope": [1, 3], "cuffs": [2, 3] }',
  ]);
});

test("a plan for a dict pair loop needs two different names", () => {
  const plan = compileValidPlan(PAIR_LOOP);
  const forged = JSON.parse(JSON.stringify(plan));
  const loop = forged.instructions.find(
    (instruction: { kind: string }) => instruction.kind === "loopStart",
  );
  loop.valueVariable = loop.variable;
  assert.equal(validateInstructionPlan(forged).valid, false);
  loop.valueVariable = 7;
  assert.equal(validateInstructionPlan(forged).valid, false);
});

test("dicts compare by keys and values in any order and are copied like other values", () => {
  assert.deepEqual(
    says(
      [
        // A known dict and a known object are never equal, which the compiler warns about (ADR 0021 rule 4.5).
        "function dynamic(value) {",
        "    return value",
        "}",
        "let a = dict{ x: [1], y: [1, 2] }",
        "say a == dict{ y: [1, 2], x: [1] }",
        "say a == dict{ x: [1] }",
        "say dict{ x: 1 } == dict{ x: 2 }",
        "say dynamic(dict{ x: 1 }) == { x: 1 }",
        "let c = a",
        'c["x"] = [5]',
        'c["y"].add(3)',
        "say a",
        "say c",
        "let keys = a.keys",
        'keys.add("z")',
        "say a.keys",
        "function change(table) {",
        '    table["x"] = [9]',
        "    return table",
        "}",
        'say change(a)["x"]',
        'say a["x"]',
        "exit",
      ].join("\n"),
    ),
    [
      "true",
      "false",
      "false",
      "false",
      'dict{ "x": [1], "y": [1, 2] }',
      'dict{ "x": [5], "y": [1, 2, 3] }',
      '["x", "y"]',
      "[9]",
      "[1]",
    ],
  );
});

test("typed storage keeps a dict and its entry order, and a typed load checks every value", () => {
  assert.deepEqual(
    says(
      [
        'save dict{ cuffs: "wrist", collar: "leather" } as "toys"',
        'let toys: dict[string, string] = load "toys", default: dict{}',
        "say toys",
        'say toys == dict{ collar: "leather", cuffs: "wrist" }',
        "exit",
      ].join("\n"),
    ),
    ['dict{ "cuffs": "wrist", "collar": "leather" }', "true"],
  );
  assert.deepEqual(
    // A key computed at runtime has no type, so its value is checked where it is stored.
    failure(
      'save dict{ a: "x" } as "k"\nlet counts: dict[string, integer] = load "" + "k", default: dict{}\nexit',
      // #6398: a second warning for the one load.
      { warnings: ["TSV041", "TSV041"] },
    ),
    [
      "TSR058",
      `'counts' holds a dict (dict[string, integer]), so it cannot take a dict with text (string) "x" at ["a"].`,
    ],
  );
});

test("a host value stored into a dict[string, integer] fails with the place that holds it", () => {
  assert.deepEqual(
    failure(
      `let counts: dict[string, integer] = dict{}\ncounts["a"] = dynamic("x")\nexit`,
      host("TSV041"),
    ),
    [
      "TSR058",
      `A value of 'counts' holds a whole number (integer), so it cannot take text (string) "x".`,
    ],
  );
  // (a dict or null is a dict wherever a store reaches its value; a dict below a property, by the part check a whole
  // replacement makes)
  assert.deepEqual(
    failure(
      `let counts: dict[string, integer]? = dict{}\nif counts != null {\n  counts["a"] = bad\n}\nexit`,
      { globals: { bad: "x" }, warnings: ["TSV041"] },
    ),
    [
      "TSR058",
      `A value of 'counts' holds a whole number (integer), so it cannot take text (string) "x".`,
    ],
  );
  const slot = (value: SerializableRuntimeValue): SerializableRuntimeValue => ({
    kind: "object",
    properties: [{ name: "slot", value: { kind: "dict", entries: [{ key: "a", value }] } }],
  });
  assert.deepEqual(
    failure(
      "let seed: integer = 7\nlet bins = before\nbins.slot = dict{ a: seed }\nbins = after\nexit",
      { globals: { before: slot(1), after: slot("x") }, warnings: ["TSV041", "TSV043", "TSV041"] },
    ),
    [
      "TSR058",
      `A value of 'bins.slot' holds a whole number (integer), so it cannot take text (string) "x".`,
    ],
  );
});

test("execution resumed from a save at every stop, also inside a call that changes a dict, matches", async () => {
  const played = await playContinued(
    [
      "let table = dict{ a: { n: 1 }, b: { n: 2 } }",
      "function bump(key) {",
      "    wait 1 ms",
      '    say "bump ${key}"',
      '    table.remove("a")',
      "    return 5",
      "}",
      "function tag(text) {",
      "    wait 1 ms",
      '    say "tag ${text}"',
      "    return text",
      "}",
      "function drop(key) {",
      "    table.remove(key)",
      "    return { n: -2 }",
      "}",
      // The receiver `table["b"]` is prepared before the call removes another key.
      'table["b"].n = bump("b")',
      'table[tag("c")] = { n: 0 }',
      "for key in table {",
      "    say key",
      "}",
      "say table",
      'say table.get("z", default: { n: -1 })',
      // A default is evaluated only for a key the dict lacks: `c` is there, so `drop` does not run (V30 §40).
      'say table.get("c", default: drop("c"))',
      "say table",
      "exit",
    ].join("\n"),
  );
  assert.deepEqual(played.said, [
    "bump b",
    "tag c",
    "b",
    "c",
    'dict{ "b": { n: 5 }, "c": { n: 0 } }',
    "{ n: -1 }",
    "{ n: 0 }",
    'dict{ "b": { n: 5 }, "c": { n: 0 } }',
  ]);
});

test("a save keeps dicts and prepared dict keys", async () => {
  const source = [
    "let table = dict{ a: { n: 1 }, b: { n: 2 } }",
    "let handles = dict{ beat: timer async 10 s }",
    "function pause {",
    "    wait 1 s",
    "    return 5",
    "}",
    'table["b"].n = pause()',
    "say table",
    "exit",
  ].join("\n");
  const { save, restore } = await savedAtFirstStop(source);
  // The good continuation resumes from the read save, so a reader that refuses its prepared key fails here.
  const good = restore(save);
  const wait = good.view().foregroundAction;
  assert.ok(wait?.kind === "delay");
  assert.deepEqual(
    [...good.observeTime(wait.deadlineMs).events, ...good.run().events].flatMap((event) =>
      event.kind === "say" ? [event.text] : [],
    ),
    ['dict{ "a": { n: 1 }, "b": { n: 5 } }'],
  );
  assert.equal(good.view().status, "halted");
});

test("a mixed dict literal needs an explicit union", () => {
  assert.deepEqual(diagnostics('let mixed = dict{ a: 1, b: "x" }\nexit'), [
    [
      "TSV044",
      `This dict mixes a whole number (integer) and text (string). A dict holds one type. To allow both, put the type before '=' in the declaration, as in ': dict[string, integer | string]'.`,
      '"x"',
    ],
  ]);
});

test("dict values follow the declared or inferred type and keys must be distinct", () => {
  assert.deepEqual(
    says('let either: dict[string, integer | string] = dict{ a: 1, b: "x" }\nsay either\nexit'),
    ['dict{ "a": 1, "b": "x" }'],
  );
  assert.deepEqual(codes('let c = dict{ a: 1 }\nc["b"] = "x"\nexit'), [["TSV041", '"x"']]);
  // An unannotated dict widens to numbers; a declared one stays strict.
  assert.deepEqual(says('let w = dict{ a: 1 }\nw["b"] = 2.5\nsay w\nexit'), [
    'dict{ "a": 1, "b": 2.5 }',
  ]);
  assert.deepEqual(codes('let s: dict[string, integer] = dict{}\ns["a"] = 2.5\nexit'), [
    ["TSV041", "2.5"],
  ]);

  // The result is a copy of the default: it has the default's type, but its values are its own.
  assert.deepEqual(
    says(
      [
        "let backup = []",
        "let table = dict{}",
        'let copy = table.get("missing", default: backup)',
        'copy.add("first")',
        'backup.add("text")',
        "say copy",
        "say backup",
        "exit",
      ].join("\n"),
      ["TSV081"],
    ),
    ['["first"]', '["text"]'],
  );
  assert.deepEqual(codes('let d = dict{ a: 1, "a": 2, ["${"a"}"]: 3 }'), [
    ["TSV007", '"a"'],
    ["TSV007", '"${"a"}"'],
  ]);
});

test("a widened dict value cannot initialize an integer", () => {
  // V30 §12 requires an error even if this particular entry holds a whole number.
  const source = 'let w = dict{ a: 1 }\nw["b"] = 2.5\nlet n: integer = w["a"]\nexit';
  assert.deepEqual(codes(source), [["TSV041", 'w["a"]']]);
  assert.equal(compileSource(source).plan, null);
});

// (V30 §12, ADR 0021 rule 1.3: `backup` is empty when `get` copies it, so the copy takes its own type)
test("adding to a copy of an empty dict default takes the copy's own type", () => {
  assert.deepEqual(
    codes(
      'let backup = []\nlet table = dict{}\nlet copy = table.get("missing", default: backup)\ncopy.add(1)\nbackup.add("text")\nexit',
    ),
    [["TSV081", '"missing"']],
  );
});

test("dict get, contains and clear report invalid arguments", () => {
  assert.deepEqual(
    diagnostics(
      'let c = dict{ a: 1 }\nsay c.get("a")\nsay c.get("a", fallback: 0)\nsay c.contains()\nc.clear(1)\nexit',
    ),
    [
      [
        "TSV020",
        "'get(key, default: value)' needs a 'default:' for a missing key. Read a key that must exist as 'dict[key]'.",
        'c.get("a")',
      ],
      [
        "TSV022",
        "get() has no parameter 'fallback'. Its only named argument is 'default:'.",
        "fallback",
      ],
      ["TSV020", "contains() takes 1 argument (key), received 0.", "c.contains()"],
      ["TSV020", "clear() takes no arguments, received 1.", "c.clear(1)"],
    ],
  );
});

test("dict methods and properties report invalid names and assignments", () => {
  assert.deepEqual(
    diagnostics(
      'let toys = dict{ collar: "x" }\ntoys.add("y")\nsay toys.first\ntoys.collar = "y"\nexit',
    ),
    [
      [
        "TSV043",
        "A dict has no method 'add', so 'toys.add(\"y\")' cannot be used. Assign the value to a key of the dict instead.",
        'toys.add("y")',
      ],
      [
        "TSV043",
        "A dict has no property 'first', so 'toys.first' cannot be used. Use one of the dict's properties instead: length, keys, or values. To read a value by its key, write the key in brackets, where 'toys' has that key.",
        "toys.first",
      ],
      [
        "TSV043",
        "A dict has no property 'collar', so 'toys.collar' cannot be used. To store a value by its key, write the key in brackets.",
        "toys.collar",
      ],
    ],
  );
});

test("a nullable dict parameter needs a check before a key read", () => {
  // No run calls f, so the read of its nullable parameter only warns (ADR 0021 rule 1.8).
  assert.deepEqual(
    marked('function f(maybe: dict[string, string]?) {\n    say maybe["a"]\n}\nexit'),
    [["warning", "TSV043", 'maybe["a"]']],
  );
});

test("get's default has the value type or is null, and types only the result", () => {
  // A null default gives an optional value, which a test narrows.
  const optional = [
    "let scores = dict{ anna: 3 }",
    'let s = scores.get(["bea"].random(), default: null)',
    'let a = scores.get("anna", default: null)',
  ];
  assert.deepEqual(
    says(
      [
        ...optional,
        "if s != null {",
        '    say "Score: ${s + 1}"',
        "} else {",
        '    say "No score"',
        "}",
        "if a != null {",
        '    say "Score: ${a + 1}"',
        "}",
        "exit",
      ].join("\n"),
    ),
    ["No score", "Score: 4"],
  );
  assert.deepEqual(
    diagnostics([...optional, "say s + 1", "let t: boolean = a", "exit"].join("\n")),
    [
      [
        "TSV043",
        "'s' must be checked for null before it is used here: 'get' on line 2 can give null. Check 's' first, as in 'if s != null { say s + 1 }', or give a fallback, as in '(s otherwise 0)'.",
        "s",
      ],
      [
        "TSV041",
        "'t' is declared as true or false (boolean), so it cannot take a whole number (integer) or null. To allow both, put the type before '=' in the declaration, as in ': boolean | integer | null'.",
        "a",
      ],
    ],
  );
  // A default of another type is a compile error (V30 §18, §40), unless the result lands directly in a place with a
  // written union that holds both.
  const either = [
    "let scores = dict{ anna: 3 }",
    'let u = scores.get(["bea"].random(), default: "none")',
  ];
  assert.deepEqual(
    marked([...either, "if u is string {", '    say "Text: ${u}"', "}", "exit"].join("\n")),
    [["error", "TSV041", '"none"']],
  );
  assert.deepEqual(
    says(
      [
        "let scores = dict{ anna: 3 }",
        'let u: integer | string = scores.get(["bea"].random(), default: "none")',
        "if u is string {",
        '    say "Text: ${u}"',
        "}",
        "exit",
      ].join("\n"),
    ),
    ["Text: none"],
  );
  assert.deepEqual(marked([...either, "let t: boolean = u", "exit"].join("\n")), [
    ["error", "TSV041", '"none"'],
    ["error", "TSV041", "u"],
  ]);
  assert.deepEqual(
    marked(
      [
        "let scores = dict{ anna: 3 }",
        'if scores.get(["bea"].random(), default: "0") == 0 {',
        '    say "No score yet"',
        "} else {",
        '    say "Text is never a number"',
        "}",
        "exit",
      ].join("\n"),
    ),
    [["error", "TSV041", '"0"']],
  );
  // The types join as in a literal: an empty list default takes the element type of the dict's lists.
  assert.deepEqual(
    says(
      [
        "let rounds: dict[string, list[integer]] = dict{ warmup: [10, 20] }",
        'for count in rounds.get("warmup", default: []) {',
        "    say count + 1",
        "}",
        'say rounds.get(["cooldown"].random(), default: []).length',
        "exit",
      ].join("\n"),
    ),
    ["11", "21", "0"],
  );
  // The default types only the result: the store of the integer makes `counts` a `dict[string, integer]` (V30 §40), so
  // counting and grouping need no declared type.
  assert.deepEqual(
    says(
      [
        "let counts = dict{}",
        'for item in ["rope", "gag", "rope"] {',
        "    counts[item] = counts.get(item, default: 0) + 1",
        "}",
        "say counts",
        "let groups = dict{}",
        'groups["r"] = groups.get("r", default: []) + ["rope"]',
        'groups["g"] = groups.get("g", default: []) + ["gag"]',
        'groups["r"] = groups.get("r", default: []) + ["rack"]',
        "say groups",
        "exit",
      ].join("\n"),
    ),
    ['dict{ "rope": 2, "gag": 1 }', 'dict{ "r": ["rope", "rack"], "g": ["gag"] }'],
  );
  // A null default decides nothing either, so a later value decides the value type alone.
  assert.deepEqual(
    says(
      [
        "let names = dict{}",
        'say names.get("b", default: null)',
        'names["b"] = "ann"',
        "for key, name in names {",
        "    say name.uppercase()",
        "}",
        "exit",
      ].join("\n"),
    ),
    ["null", "ANN"],
  );
  // A read in a branch that narrowed the dict stores nothing into it, so the later text decides its type.
  assert.deepEqual(
    codes(
      'let e = dict{}\nif e is dict[string, integer] {\n    say e.get("b", default: 0)\n}\ne["b"] = "x"\nexit',
    ),
    [],
  );
  assert.deepEqual(
    marked(
      [
        "function show(scores: (dict[string, integer])?) {",
        "    if scores != null {",
        '        let s = scores.get("bea", default: "none")',
        "        if s is string {",
        '            say "${s} of ${scores.length}"',
        "        }",
        "    }",
        "}",
        "show(dict{ anna: 3 })",
        "exit",
      ].join("\n"),
    ),
    [["error", "TSV041", '"none"']],
  );
});

test("a number default read before a dict's first store of text is the error at the default", () => {
  // ADR 0021 rule 1.1: the type the store decides holds also before it.
  assert.deepEqual(marked('let e = dict{}\nsay e.get("a", default: 0)\ne["b"] = "x"\nexit'), [
    ["error", "TSV041", "0"],
  ]);
});

test("a get default of another type than its dict's values is the error, also one a function without types gives", () => {
  // (V30 §18, §40: "let b = counts.get("x", default: "none") // compile error"; per call `dynamic` returns its
  // argument's text and `lookup`'s table is a dict[string, integer], V30 §11)
  assert.deepEqual(
    marked(
      [
        DYNAMIC,
        "let c: dict[string, integer] = dict{}",
        'say c.get("z", default: dynamic("x"))',
        "let e = dict{}",
        'let q = e.get("z", default: dynamic("y"))',
        'e["k"] = 1',
        "say q",
        "function lookup(table) {",
        '    return table.get("x", default: "none")',
        "}",
        "say lookup(dict{ a: 1 })",
        "say lookup(dict{ x: 2 })",
        "exit",
      ].join("\n"),
    ),
    [
      ["error", "TSV041", 'dynamic("x")'],
      ["error", "TSV041", 'dynamic("y")'],
      ["error", "TSV041", '"none"'],
    ],
  );
});

// A later store decides the dict's type (ADR 0021 rule 1.1), and the default `[v]` holds text.
for (const [before, title] of [
  [
    "",
    "a list default with text on a dict a later store makes list[integer] is the error at the default",
  ],
  [
    "let copy = e\n",
    "a list default with text is the error at the default also after a copy of the undecided dict",
  ],
] as const)
  test(title, () => {
    assert.deepEqual(
      marked(
        `${DYNAMIC}let v = null\nv = dynamic("y")\nlet e = dict{}\n${before}say e.get("z", default: [v])\ne["k"] = [1]\nexit`,
      ),
      [["error", "TSV041", "[v]"]],
    );
  });

test("objects have fixed properties instead of dict keys", () => {
  assert.deepEqual(
    diagnostics('let door = { name: "x" }\nlet k = "name"\nsay door[k]\nsay door["name"]\nexit'),
    [
      [
        "TSV043",
        "An object has no elements, so 'door[k]' cannot be used. Use a dict to look up by name.",
        "door[k]",
      ],
      [
        "TSV043",
        "An object has no elements, so 'door[\"name\"]' cannot be used. Use a dict to look up by name. If 'door' has a property 'name', use a dot instead of brackets.",
        'door["name"]',
      ],
    ],
  );
});

test("a dict cannot supply choices", () => {
  assert.deepEqual(codes('let pick = askChoice dict{ a: "x" }\nexit'), [
    ["TSV029", 'dict{ a: "x" }'],
  ]);
});

test("dict is a protected name", () => {
  assert.deepEqual(codes("let dict = 1"), [["TSV001", "dict"]]);
});

test("is dict and is dict[string, T] test the values, and typed parameters take dicts", () => {
  assert.deepEqual(
    says(
      [
        DYNAMIC,
        "let v = dynamic(dict{ a: 1 })",
        "say v is dict",
        "say v is dict[string, integer]",
        "say v is dict[string, string]",
        "say dynamic({ a: 1 }) is dict",
        "say dynamic(dict{}) is dict[string, string]",
        "function total(points: dict[string, integer]): integer {",
        "    let subtotal = 0",
        "    for key in points {",
        "        subtotal += points[key]",
        "    }",
        "    return subtotal",
        "}",
        "say total(dict{ a: 1, b: 2 })",
        "exit",
      ].join("\n"),
    ),
    ["true", "true", "false", "false", "true", "3"],
  );
});

test("a dict[string, integer] parameter rejects a text entry", () => {
  assert.deepEqual(
    codes(
      'function total(points: dict[string, integer]): integer {\n    return points.length\n}\nsay total(dict{ a: "x" })\nexit',
    ),
    [["TSV041", '"x"']],
  );
});

test("a store or an add through dict values is a compile error, since values is a new list", () => {
  // V30 §16 and §40: the change would be lost with the copy; only a list or a set has `add`, so whatever the values of
  // `d: dict` are, an add through them is lost too (r4-474).
  const start = 'let d: dict = dict{ "x": [0] }\nfunction f {\n    d.clear()\n    return 7\n}\n';
  assert.deepEqual(marked(`${start}d.values[0][0] = f()\nexit`), [
    ["error", "TSV067", "d.values[0][0]"],
  ]);
  assert.deepEqual(marked(`${start}d.values[0].add(f())\nexit`), [
    ["error", "TSV067", "d.values[0]"],
  ]);
});

test("a dict values read sees the replacement entry after a call", async () => {
  const healed = await playContinued(
    'let d = dict{ "x": [0] }\nfunction f {\n    wait 1 ms\n    d.clear()\n    d["y"] = [7]\n    return 7\n}\nsay d.values[0].contains(f())\nexit',
  );
  assert.deepEqual(healed.said, ["true"]);
});
