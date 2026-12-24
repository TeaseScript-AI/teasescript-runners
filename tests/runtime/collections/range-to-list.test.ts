import assert from "node:assert/strict";
import baseTest from "node:test";

import { compileSource } from "../../../src/compiler.js";
import type { RuntimeCapabilityCall } from "../../../src/runtime/values/builtin-calls.js";
import { type PlayOptions, playValid } from "../../helpers/runtime/emitted-play.js";
import { skipping } from "../../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

/*
 * `range.toList()` (V30 §6): the whole numbers of a range as a new list, and the fixes that name it where a range is
 * given in place of a list.
 */

/** A script identity: the compiler follows its calls (V30 §11), so it knows what one gives, unlike a host value. */
const PICK = "function pick(value) {\n    return value\n}\n";

/** A host function that gives back its argument, so `pick(...)` gives a value that comes from the host. */
function host(...warnings: string[]): PlayOptions {
  return { builtins: { pick: (call: RuntimeCapabilityCall) => call.positional[0]! }, warnings };
}

const MAYBE =
  "function maybe(flag: boolean): range? {\n    if flag {\n        return 1..=3\n    }\n    return null\n}\n";

function said(...lines: string[]): string[] {
  const result = playValid([...lines, "exit"].join("\n"));
  assert.equal(result.failure, null, lines.join("\n"));
  return result.said;
}

function diagnostics(source: string): [string, string, string][] {
  return compileSource(source).diagnostics.map((diagnostic) => [
    diagnostic.code,
    diagnostic.message,
    source.slice(diagnostic.span.start.offset, diagnostic.span.end.offset),
  ]);
}

function failure(source: string, options: PlayOptions = {}): [string, string, string] | null {
  const fault = playValid(source, options).failure;
  return fault === null
    ? null
    : [fault.code, fault.message, source.slice(fault.span.start.offset, fault.span.end.offset)];
}

test("toList gives the whole numbers of a range in order, as for goes through them", async () => {
  assert.deepEqual(
    said(
      "say (1..=5).toList()\nsay (1..5).toList()\nsay (-2..=1).toList()\nsay (3..=3).toList()",
      // An inclusive range that ends at 0 includes 0.
      "let zeroEnd = -2..=0\nsay zeroEnd.toList()",
      // A range kept in a variable, or in a list, has it too.
      "let r = 2..=4",
      "let ranges = [r]",
      "say r.toList()\nsay ranges[0].toList().length",
      // The list is new, of whole numbers, and changes without changing the range.
      "let numbers = r.toList()",
      "numbers.add(9)",
      "let more: integer[] = (1..=2).toList()",
      "more += r.toList()",
      "say numbers\nsay r.toList()\nsay more",
    ),
    [
      "[1, 2, 3, 4, 5]",
      "[1, 2, 3, 4]",
      "[-2, -1, 0, 1]",
      "[3]",
      "[-2, -1, 0]",
      "[2, 3, 4]",
      "3",
      "[2, 3, 4, 9]",
      "[2, 3, 4]",
      "[1, 2, 2, 3, 4]",
    ],
  );
  assert.deepEqual(diagnostics('let numbers = (1..=3).toList()\nnumbers.add("x")\nexit'), [
    [
      "TSV041",
      "'numbers' holds whole numbers (integer[]) since line 1, so it cannot contain text (string). To allow both, declare it as 'let numbers: (integer | string)[] = (1..=3).toList()'.",
      '"x"',
    ],
  ]);
});

test("toList gives [] for a range that contains no numbers, with a warning when both bounds are numbers", () => {
  const source = [
    "say (1..1).toList()",
    "say (5..=1).toList()",
    // A computed bound stays silent, even where the compiler knows its value, and a range kept in a variable warns
    // where it is written.
    "let high = 5",
    "let reversed = 5..=1",
    "say (high..=1).toList()",
    "say ((2 + 3)..=1).toList()",
    "say reversed.toList()",
    "exit",
  ].join("\n");
  assert.deepEqual(diagnostics(source), [
    [
      "TSV046",
      "This range contains no numbers, so toList() returns []: '1..1' excludes its end. Write '1..=1' for the single number 1.",
      "(1..1)",
    ],
    [
      "TSV046",
      "This range contains no numbers, so toList() returns []: a range never counts down. Write '1..=5' to count up.",
      "(5..=1)",
    ],
    [
      "TSV046",
      "This range contains no numbers: a range never counts down. Write '1..=5' to count up.",
      "5..=1",
    ],
  ]);
  assert.deepEqual(playValid(source, { warnings: ["TSV046", "TSV046", "TSV046"] }).said, [
    "[]",
    "[]",
    "[]",
    "[]",
    "[]",
  ]);
});

test("toList with an argument reports arity alone on an empty range", () => {
  assert.deepEqual(diagnostics("say (4..1).toList(1)\nexit"), [
    ["TSV020", "toList() takes no arguments, received 1.", "(4..1).toList(1)"],
  ]);
});

test("toList rejects a fractional end", () => {
  assert.deepEqual(diagnostics("let n = 7 / 2\nlet numbers = (1..=n).toList()\nexit"), [
    [
      "TSV010",
      "toList() needs a range of whole numbers, but its end is a number. Round the bounds with the floor, round or ceil function first.",
      "n",
    ],
  ]);
});

test("toList rejects a fractional start", () => {
  assert.deepEqual(diagnostics("let numbers = (0.5..3).toList()\nexit"), [
    [
      "TSV010",
      "toList() needs a range of whole numbers, but its start is a number. Round the bounds with the floor, round or ceil function first.",
      "0.5",
    ],
  ]);
});

test("toList on a stored range takes no arguments", () => {
  assert.deepEqual(diagnostics("let r = 1..=3\nlet numbers = r.toList(1)\nexit"), [
    ["TSV020", "toList() takes no arguments, received 1.", "r.toList(1)"],
  ]);
});

test("a range has no count method", () => {
  assert.deepEqual(diagnostics("let r = 1..=3\nlet n = r.count(1)\nexit"), [
    ["TSV043", "A range has no method 'count', so 'r.count(1)' cannot be used.", "r.count(1)"],
  ]);
});

test("toList checks stored and calculated bounds at runtime", () => {
  assert.deepEqual(failure("let r = 1..2.5\nsay r.toList()\nexit"), [
    "TSR045",
    "toList() needs a range of whole numbers, but this range is 1..2.5. Round the bounds with the floor, round or ceil function first.",
    "r.toList()",
  ]);
  assert.deepEqual(failure(`${PICK}say (1..=pick(2.5)).toList()\nexit`), [
    "TSR045",
    "toList() needs a range of whole numbers, but this range is 1..=2.5. Round the bounds with the floor, round or ceil function first.",
    "(1..=pick(2.5)).toList()",
  ]);
  assert.deepEqual(failure("let r = 0..=9007199254740993\nsay r.toList()\nexit"), [
    "TSR045",
    "toList() needs a range of whole numbers, but the bounds of 0..=9007199254740992 are too large. Use bounds closer to 0.",
    "r.toList()",
  ]);
});

const tooMany = (range: string, numbers: string) =>
  `toList() can make a list of at most 1,000,000 numbers, but ${range} holds ${numbers}. Use a smaller range.`;

for (const [source, range, numbers, span] of [
  ["let numbers = (1..=1000001).toList()\nexit", "1..=1000001", "1,000,001", "(1..=1000001)"],
  ["let numbers = (0..1000 * 1001).toList()\nexit", "0..1001000", "1,001,000", "(0..1000 * 1001)"],
  [
    "let numbers = (1..=2000000000).toList()\nexit",
    "1..=2000000000",
    "2,000,000,000",
    "(1..=2000000000)",
  ],
] as const) {
  test(`toList rejects the oversized range ${span.slice(1, -1)} at compile time`, () => {
    assert.deepEqual(diagnostics(source), [["TSV043", tooMany(range, numbers), span]]);
  });
}

test("toList makes at most 1,000,000 numbers and refuses a larger range before it builds a list", () => {
  assert.deepEqual(said("say (1..=1000000).toList().length\nsay (0..1000000).toList()[999999]"), [
    "1000000",
    "999999",
  ]);
  assert.deepEqual(failure("let r = 1..=1000001\nsay r.toList()\nexit"), [
    "TSR045",
    tooMany("1..=1000001", "1,000,001"),
    "r.toList()",
  ]);
  assert.deepEqual(failure(`${PICK}say (0..pick(1000001)).toList()\nexit`), [
    "TSR045",
    tooMany("0..1000001", "1,000,001"),
    "(0..pick(1000001)).toList()",
  ]);
  // The check comes before any number is added: a list of this range could never be built, and the variable it was
  // meant for gets nothing.
  const huge = playValid("let r = 0..=9007199254740990\nlet numbers = r.toList()\nexit");
  assert.deepEqual(
    [huge.failure?.code, huge.failure?.message],
    ["TSR045", tooMany("0..=9007199254740990", "9,007,199,254,740,991")],
  );
  assert.equal(
    huge.session
      .inspectState()
      .chain[0]?.bindings.some((binding) => binding.name === "numbers" && binding.value !== null),
    false,
  );
});

test("a range given where a list is needed names toList in the fix", () => {
  assert.deepEqual(
    [
      "let x = [0]\nx += 1..=3\nexit",
      "let x = [0]\nlet r = 1..3\nx += r\nexit",
      `${MAYBE}let x = [0]\nlet r = maybe(true)\nlet backup = 4..=5\nx += r otherwise backup\nexit`,
      "let x = [0]\nlet y = x + (1..3)\nexit",
      "let x = [0]\nlet y = (1..3) + x\nexit",
      "let x = [0]\nlet y = x.union(1..=3)\nexit",
    ].map((source) =>
      compileSource(source).diagnostics.map((diagnostic) => [
        diagnostic.severity,
        diagnostic.code,
        diagnostic.message,
      ]),
    ),
    [
      [
        [
          "error",
          "TSV043",
          "'+' needs a list, but '1..=3' is a range. To add the numbers of a range, convert the range with the toList method first.",
        ],
      ],
      [
        [
          "error",
          "TSV043",
          "'+' needs a list, but 'r' is a range. To add the numbers of a range, convert the range with the toList method first.",
        ],
      ],
      [
        [
          "warning",
          "TSV041",
          "'x' holds whole numbers (integer[]) since line 7, but 'r otherwise backup' may be a value of another type here. If it is, the Tease stops with an error at this line. Keep 'r otherwise backup' in a new variable, as in 'let value = r otherwise backup', and check it, as in 'if value is integer { x += value }'. The type of 'r otherwise backup' is known only when the script runs.",
        ],
        [
          "error",
          "TSV043",
          "'+' needs a list, but 'r otherwise backup' is a range. To add the numbers of a range, convert the range with the toList method first.",
        ],
      ],
      [
        [
          "error",
          "TSV043",
          "'+' needs a list, but '1..3' is a range. Write '(1..3).toList()' to add the numbers of the range.",
        ],
      ],
      [
        [
          "error",
          "TSV043",
          "'+' needs a list, but '1..3' is a range. Write '(1..3).toList()' to add the numbers of the range.",
        ],
      ],
      [
        [
          "error",
          "TSV043",
          "union() needs a list or a set for 'other', but '1..=3' is a range. Copy '1..=3' into a list with the toList method first.",
        ],
      ],
    ],
  );
  // The fix runs as written, also where the range is the result of an operator.
  assert.deepEqual(
    playValid(
      `${MAYBE}let x = [0]\nlet r = maybe(true)\nlet backup = 4..=5\nx += (r otherwise backup).toList()\nsay x\nexit`,
    ).failure,
    null,
  );
  // A range the compiler cannot see fails with the same fix when the script runs.
  const join =
    "'+' joins two texts or two lists and adds numbers or durations, but these are a list and a range. To add the numbers of a range to the list, convert the range with toList() first.";
  assert.deepEqual(
    failure(`let x = [0]\nx += pick(1..=3)\nexit`, host("TSV041", "TSV043"))?.slice(0, 2),
    ["TSR009", join],
  );
  assert.deepEqual(failure(`say [0] + pick(1..=3)\nexit`, host("TSV043"))?.slice(0, 2), [
    "TSR009",
    join,
  ]);
  assert.deepEqual(failure(`say pick(1..=3) + [0]\nexit`, host("TSV043"))?.slice(0, 2), [
    "TSR009",
    "'+' joins two texts or two lists and adds numbers or durations, but these are a range and a list. To add the numbers of a range to the list, convert the range with toList() first.",
  ]);
  assert.deepEqual(
    failure(`let x = [0]\nx.addAll(pick(1..=3))\nexit`, host("TSV041"))?.slice(0, 2),
    [
      "TSV043",
      "addAll() needs a list, not a range. Make a list of its numbers with toList() first.",
    ],
  );
  assert.deepEqual(failure(`say [0].union(pick(1..=3))\nexit`, host("TSV043"))?.slice(0, 2), [
    "TSV043",
    "union() needs a list or a set, not a range. Make a list of its numbers with toList() first.",
  ]);
});

test("a range given to addAll is a compile error that names toList", () => {
  assert.deepEqual(
    diagnostics("let x = [0]\nx.addAll(1..=3)\nexit").map(([code, message]) => [code, message]),
    [
      [
        "TSV043",
        "addAll() needs a list, not a range. Make a list of its numbers with toList() first.",
      ],
    ],
  );
});

test("a range given to sum is a compile error that names toList", () => {
  assert.deepEqual(
    diagnostics("let total = sum(1..=3)\nexit").map(([code, message]) => [code, message]),
    [
      [
        "TSV043",
        "sum(...) needs a list, not a range. Make a list of its numbers with toList() first.",
      ],
    ],
  );
});

test("a range from the host given to sum fails when the script runs, naming toList", () => {
  assert.deepEqual(failure(`say sum(pick(1..=3))\nexit`, host("TSV043"))?.slice(0, 2), [
    "TSV043",
    "sum(...) needs a list, not a range. Make a list of its numbers with toList() first.",
  ]);
});
