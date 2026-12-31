import assert from "node:assert/strict";
import baseTest from "node:test";

import { compareCodePoints } from "../../../src/code-points.js";
import { compileSource } from "../../../src/compiler.js";
import type { RuntimeCapabilityCall } from "../../../src/runtime/values/builtin-calls.js";
import { playContinued, type PlayOptions, playValid } from "../../helpers/runtime/emitted-play.js";
import { skipping } from "../../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

function said(source: string, seed?: number): string[] {
  const result = playValid(source, seed === undefined ? {} : { seed });
  assert.equal(result.failure, null, source);
  return result.said;
}

function failure(
  source: string,
  options: PlayOptions = {},
): [string | undefined, string | undefined] {
  const result = playValid(source, options);
  return [result.failure?.code, result.failure?.message];
}

function diagnostics(source: string): [string, string, string][] {
  return compileSource(source).diagnostics.map((diagnostic) => [
    diagnostic.code,
    diagnostic.message,
    source.slice(diagnostic.span.start.offset, diagnostic.span.end.offset),
  ]);
}

/** A script identity: the compiler follows its calls (V30 §11), so it knows what one gives, unlike a host value. */
const DYNAMIC = "function dynamic(value) {\n    return value\n}\n";

/** A host function that gives back its argument, so `dynamic(...)` gives a value that comes from the host. */
function host(...warnings: string[]): PlayOptions {
  return { builtins: { dynamic: (call: RuntimeCapabilityCall) => call.positional[0]! }, warnings };
}

test("sort orders numbers, text by code point, and durations in place", () => {
  assert.deepEqual(
    said(
      [
        "let numbers = [3, 1.5, -2, 2]",
        "numbers.sort()",
        'let words = ["b", "B", "adam", "Zoe", "a", "😀", "ｚ"]',
        "words.sort()",
        "let pauses = [2 s, 500 ms, 1 min]",
        "pauses.sort()",
        "let none = []",
        "none.sort()",
        "let one = [7]",
        "one.sort()",
        'say "${numbers.join()} | ${words.join()} | ${pauses.join()} | ${none.length} ${one.join()}"',
        "exit",
      ].join("\n"),
    ),
    ["-2, 1.5, 2, 3 | B, Zoe, a, adam, b, ｚ, 😀 | 500 milliseconds, 2 seconds, 1 minute | 0 7"],
  );
});

test("comparisons order text by code point, as sort does", () => {
  // U+1F600 is above U+FF5A, but its first UTF-16 unit is below.
  assert.deepEqual(
    said('say "${"😀" < "ｚ"} ${"😀" <= "ｚ"} ${"😀" > "ｚ"} ${"😀" >= "ｚ"}"\nexit'),
    ["false false true true"],
  );
});

test("the text order ranks lone surrogates and split pairs by code point", () => {
  // Each left text comes first: U+DBFF before U+1F600, U+D83D U+E000 before U+1F600, U+D83D before U+1F600, and U+DC00
  // before U+E000.
  const pairs: [string, string][] = [
    ["\uDBFF", "😀"],
    ["\uD83D\uE000", "😀"],
    ["\uD83D", "😀"],
    ["\uDC00", "\uE000"],
  ];
  for (const [left, right] of pairs)
    assert.deepEqual(
      [Math.sign(compareCodePoints(left, right)), Math.sign(compareCodePoints(right, left))],
      [-1, 1],
      JSON.stringify([left, right]),
    );
});

test("shuffle reorders in place with the session RNG, drawing once per element after the first", () => {
  const source = (list: string) =>
    [
      `let items = ${list}`,
      "items.shuffle()",
      'say "${items.join()}|${randomInteger(1..=1000000)}"',
      "exit",
    ].join("\n");
  const [shuffled] = said(source("[1, 2, 3, 4, 5]"), 99);
  assert.deepEqual(said(source("[1, 2, 3, 4, 5]"), 99), [shuffled]);
  const [order, draw] = shuffled!.split("|");
  assert.deepEqual(order!.split(", ").sort(), ["1", "2", "3", "4", "5"]);
  // The draws depend only on the length, so a list of other values leaves the same next random number.
  assert.equal(said(source('["a", "b", "c", "d", "e"]'), 99)[0]!.split("|")[1], draw);
  // A list of fewer than two elements draws nothing.
  const untouched = said('say "${randomInteger(1..=1000000)}"\nexit', 99)[0];
  assert.equal(said(source("[]"), 99)[0], `|${untouched}`);
  assert.equal(said(source('["only"]'), 99)[0], `only|${untouched}`);
});

test("shuffle is a Fisher-Yates shuffle over the session's random draws", () => {
  // The published xorshift32 (13, 17, 5) from the seed, each state divided by 2^32 (`xorshift32-v1`); from the last
  // position down, each draw picks the element to swap in from the positions not yet fixed (`floor(draw × (position +
  // 1))`); then randomInteger's draw (`1 + floor(draw × 1,000,000)`). Each result worked out by those steps.
  const source =
    'let items = ["a", "b", "c", "d"]\nitems.shuffle()\nsay "${items.join()}|${randomInteger(1..=1000000)}"\nexit';
  for (const [seed, expected] of [
    [1, "c, b, d, a|71619"],
    [99, "c, d, b, a|472183"],
    [0x6d2b79f5, "a, c, d, b|396255"],
  ] as const)
    assert.deepEqual(said(source, seed), [expected], `seed ${seed}`);
});

test("reverse puts a list in reverse order in place, keeping its elements as they are", () => {
  assert.deepEqual(
    said(
      DYNAMIC +
        [
          "let numbers = [1, 2, 3]",
          "let result = numbers.reverse()",
          "let none: integer[] = []",
          "none.reverse()",
          "let nested = [[1, 2], [3]]",
          "nested.reverse()",
          'let people = [{ name: "Ada", toys: ["rope"] }, { name: "Bo", toys: [] }]',
          "people.reverse()",
          'say "${numbers.join()} | ${result} | ${none.length} | ${nested == [[3], [1, 2]]} | ${people[1].toys.join()}"',
          // Through a property, an element, a dict value, and values whose type the compiler cannot know, which reverse
          // as what they are when the script runs.
          "let box = { items: [1, 2], rows: [[1, 2]], table: dict{ a: [1, 2] } }",
          "box.items.reverse()",
          "box.rows[0].reverse()",
          'box.table["a"].reverse()',
          "let unknown = dynamic([1, 2])",
          "unknown.reverse()",
          'say "${box.items.join()} ${box.rows[0].join()} ${box.table["a"].join()} ${unknown.join()} ${dynamic("ab").reverse()}"',
          // A loop visits the elements as they were when it started.
          "let order = [1, 2, 3]",
          "for item in order {",
          "    order.reverse()",
          '    say "${item}: ${order.join()}"',
          "}",
          "exit",
        ].join("\n"),
    ),
    [
      "3, 2, 1 | null | 0 | true | rope",
      "2, 1 2, 1 2, 1 2, 1 ba",
      "1: 3, 2, 1",
      "2: 1, 2, 3",
      "3: 3, 2, 1",
    ],
  );
});

test("sort, shuffle, reverse, and set operations play the same restored or forked at every stop", async () => {
  // Seed 1 shuffles four elements to the third, second, fourth and first (the shuffle test above).
  const played = await playContinued(
    [
      'let tasks = ["kneel", "crawl", "beg", "wait"]',
      "tasks.shuffle()",
      'say tasks.join(" ")',
      "wait 1 s",
      "tasks.reverse()",
      'say tasks.join(" ")',
      "tasks.sort()",
      'say tasks.join(" ")',
      'say tasks.difference(["beg"]).union(set["rest"]).join(" ")',
      "exit",
    ].join("\n"),
    { seed: 1 },
  );
  assert.deepEqual(played.said, [
    "beg crawl wait kneel",
    "kneel wait crawl beg",
    "beg crawl kneel wait",
    "crawl kneel wait rest",
  ]);
});

test("a prepared element reference is used at its position after the list is reordered", () => {
  const source = (reorder: string) =>
    [
      'let items = [{ name: "first", done: false }, { name: "second", done: false }, { name: "third", done: false }]',
      "function mark {",
      `    items.${reorder}()`,
      "    return true",
      "}",
      "items[0].done = mark()",
      "say items[0].name",
      "for item in items {",
      "    if item.done { say item.name }",
      "}",
      "exit",
    ].join("\n");
  // The element first after the shuffle is the one marked done.
  for (const seed of [1, 2, 3, 4]) {
    const [front, ...done] = said(source("shuffle"), seed);
    assert.deepEqual(done, [front], `seed ${seed}`);
  }
  assert.deepEqual(said(source("reverse")), ["third", "third"]);
});

test("set operations return a new collection of the receiver's kind with each element once", () => {
  assert.deepEqual(
    said(
      [
        'let mine = ["collar", "gag", "cuffs", "gag"]',
        'let yours = ["cuffs", "collar", "rope", "rope"]',
        'say "${mine.intersection(yours).join()} | ${mine.union(yours).join()} | ${mine.difference(yours).join()}"',
        'say "${mine.union(set["rope", "gag"]).join()} | ${mine.join()} | ${yours.join()}"',
        "let numbers = set[1, 2, 3]",
        'say "${numbers.intersection([3, 2, 9]).toList().join()} | ${numbers.union(set[4, 1]).toList().join()} | ${numbers.difference([1]).toList().join()} | ${numbers.length}"',
        "let objects = [{ n: 1 }, { n: 2 }, { n: 1 }]",
        'say "${objects.intersection([{ n: 2 }]).length} ${objects.union([{ n: 3 }]).length} ${objects.difference([{ n: 1 }])[0].n}"',
        "let pauses = [1 s, 2 s]",
        "say pauses.difference([1000 ms]).join()",
        "exit",
      ].join("\n"),
    ),
    [
      "collar, cuffs | collar, gag, cuffs, rope | gag",
      "collar, gag, cuffs, rope | collar, gag, cuffs, gag | cuffs, collar, rope, rope",
      "2, 3 | 1, 2, 3, 4 | 2, 3 | 3",
      "1 3 2",
      "2 seconds",
    ],
  );
});

for (const [source, code, message, text] of [
  [
    "let items = [1]\nitems.sort(1)\nexit",
    "TSV020",
    "sort() takes no arguments without a name, received 1. Its named arguments are 'by:' and 'descending:'.",
    "items.sort(1)",
  ],
  [
    "let items = [1]\nitems.reverse(1)\nexit",
    "TSV020",
    "reverse() takes no arguments, received 1.",
    "items.reverse(1)",
  ],
  // Text and lists both have reverse() without arguments, so its arguments are checked on any receiver.
  [
    `${DYNAMIC}let items = dynamic([1])\nitems.reverse(by: 1)\nexit`,
    "TSV022",
    "reverse() takes its arguments without names. Remove 'by:'.",
    "by",
  ],
  [
    "let items = [1]\nsay items.union()\nexit",
    "TSV020",
    "union() takes 1 argument (other), received 0.",
    "items.union()",
  ],
] as const) {
  test(`the compiler marks '${text}' in a misused collection method`, () => {
    assert.deepEqual(diagnostics(source), [[code, message, text]], source);
  });
}

for (const [title, source, message, text] of [
  [
    "sort() of a list of true or false values is a compile error at the call",
    "let flags = [true, false]\nflags.sort()\nexit",
    "sort() sorts numbers, text, durations, angles, or date and time values, but 'flags' holds true or false values.",
    "flags.sort()",
  ],
  [
    "shuffle() of a set is a compile error at the call",
    "let tags = set[1, 2]\ntags.shuffle()\nexit",
    "A set has no method 'shuffle', so 'tags.shuffle()' cannot be used. Copy 'tags' into a list with the toList method first.",
    "tags.shuffle()",
  ],
  [
    "reverse() of a set is a compile error at the call",
    "let tags = set[1, 2]\ntags.reverse()\nexit",
    "A set has no method 'reverse', so 'tags.reverse()' cannot be used. Copy 'tags' into a list with the toList method first.",
    "tags.reverse()",
  ],
] as const)
  test(title, () => {
    assert.deepEqual(diagnostics(source), [["TSV043", message, text]]);
  });

test("union checks its argument and joins the element types of both operands", () => {
  const cases: [string, string, string, string][] = [
    [
      "let items = [1]\nsay items.union(5)\nexit",
      "TSV043",
      "union() needs a list or a set for 'other', but '5' is a whole number (integer).",
      "5",
    ],
    [
      "let tags = set[1]\nsay tags.union([{ n: 1 }])\nexit",
      "TSV044",
      "union() would mix a whole number (integer) and an object. A set holds one type. To allow both, put the type of the set before '=', as in ': (integer | object) set'.",
      "tags.union([{ n: 1 }])",
    ],
    [
      'let items = [1]\nsay items.union(["x"])\nexit',
      "TSV044",
      "union() would mix a whole number (integer) and text (string). A list holds one type. To allow both, put the type of the list before '=', as in ': (integer | string)[]'.",
      'items.union(["x"])',
    ],
    [
      'say set[1].union(set["x"])\nexit',
      "TSV044",
      "union() would mix a whole number (integer) and text (string). A set holds one type. To allow both, put the type of the set before '=', as in ': (integer | string) set'.",
      'set[1].union(set["x"])',
    ],
  ];
  for (const [source, code, message, text] of cases)
    assert.deepEqual(diagnostics(source), [[code, message, text]], source);
  assert.deepEqual(
    diagnostics(
      "let counts: integer[] = [3, 1]\nlet both: number[] = counts.union([2.5])\nlet same: integer[] = counts.intersection(set[1])\nexit",
    ),
    [],
  );
});

test("values the compiler cannot know are checked at runtime", () => {
  assert.deepEqual(failure(`let items = dynamic([true])\nitems.sort()\nexit`, host("TSV043")), [
    "TSV043",
    "sort() sorts numbers, text, durations, angles, or date and time values, not true or false (boolean).",
  ]);
  assert.deepEqual(failure(`let tags = dynamic(set[1, 2])\ntags.reverse()\nexit`, host("TSV043")), [
    "TSR016",
    "A set keeps its insertion order, so it has no reverse(). Copy it into a list with toList() first.",
  ]);
  assert.deepEqual(failure(`let items = [1]\nsay items.union(dynamic(5))\nexit`, host("TSV043")), [
    "TSV043",
    "union() needs a list or a set, not a whole number (integer).",
  ]);
});

test("a host list given an element of another kind fails to sort when the script runs", () => {
  assert.deepEqual(
    failure(
      `let items = dynamic([1])\nitems.add("a")\nitems.sort()\nexit`,
      host("TSV043", "TSV043"),
    ),
    ["TSR060", "sort() needs elements of one kind, but this list has numbers and texts."],
  );
});

test("toJson writes a list that difference(...) empties, though its objects hold what JSON cannot", () => {
  const source =
    "let rows = [{ pattern: /x/ }]\nlet none = rows.difference(rows)\nsay toJson(none)\nexit";
  assert.deepEqual(playValid(source).said, ["[]"]);
});
