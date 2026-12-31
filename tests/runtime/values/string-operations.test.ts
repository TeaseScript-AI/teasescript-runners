import assert from "node:assert/strict";
import { constants } from "node:buffer";
import baseTest from "node:test";

import { compileProject, compileSource } from "../../../src/compiler.js";
import { MAX_TEXT_LENGTH, withTextLengthLimit } from "../../../src/runtime/values/text-length.js";
import type { RuntimeCapabilityCall } from "../../../src/runtime/values/builtin-calls.js";
import { PARKED_SENTENCE } from "../../../src/type-inference/core/check-result/parked-faults.js";
import {
  stringLength,
  TEXT_METHODS,
  type DomainValue,
  type TextMethod,
  type TextMethodName,
} from "../../../src/text-operations.js";
import { playContinued, playValid } from "../../helpers/runtime/emitted-play.js";
import { firstStop } from "../../helpers/type-core/emitted-build.js";
import { skipping } from "../../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

function said(source: string): string[] {
  const result = playValid(source);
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

test("text operations return new values and leave the original unchanged", () => {
  assert.deepEqual(
    said(
      [
        'let name = "  ada lovelace  "',
        "let clean = name.trim()",
        'say "[${clean}] [${name}]"',
        'say "${clean.uppercaseFirst()}|${clean.uppercase()}|${"MiXeD".lowercase()}"',
        'say "[${name.trimStart()}] [${name.trimEnd()}]"',
        'say "${clean.contains("love")} ${clean.contains("Love")} ${clean.startsWith("ada")} ${clean.endsWith("ace")}"',
        'say "${clean.indexOf("l")} ${clean.indexOf("z")} ${clean.substring(4)} ${clean.substring(0, 3)}"',
        'say clean.replace("a", "A")',
        'say "${"".uppercaseFirst().length} ${"".trim().length}"',
        'say "${clean.lastIndexOf("a")} ${clean.lastIndexOf("z")} ${"ab".repeat(3)}|${"ab".repeat(0)}|"',
        'say "${"7".padStart(3, "0")} ${"7".padEnd(3, "-")} ${"long".padStart(2, "0")} ${"ab".padStart(7, "xyz")}"',
        "exit",
      ].join("\n"),
    ),
    [
      "[ada lovelace] [  ada lovelace  ]",
      "Ada lovelace|ADA LOVELACE|mixed",
      "[ada lovelace  ] [  ada lovelace]",
      "true false true true",
      "4 null lovelace ada",
      "AdA lovelAce",
      "0 0",
      "9 null ababab||",
      "007 7-- long xyzxyab",
    ],
  );
});

test("lengths and positions count code points", () => {
  assert.deepEqual(
    said(
      [
        'let text = "a😀b"',
        'say "${text.length} ${text.indexOf("b")} ${text.substring(1, 2)} ${text.substring(2)}"',
        'say text.split("").join("|")',
        'say "${"😀a😀".lastIndexOf("😀")} ${text.lastIndexOf("")} ${"x".padStart(4, "😀a")} ${"x".padEnd(3, "😀a").length}"',
        'say "😀".repeat(2).length',
        "exit",
      ].join("\n"),
    ),
    ["3 2 😀 b", "a|😀|b", "2 3 😀a😀x 3", "2"],
  );
});

test("reverse gives a new text with the code points in reverse order", () => {
  assert.deepEqual(
    said(
      [
        'let word = "abc"',
        "let backwards = word.reverse()",
        'say "${backwards} ${word} ${"".reverse() == ""}"',
        // A character outside the Basic Multilingual Plane is one code point, as `length` counts it.
        'say "${"a😀b".reverse()} ${"a😀b".reverse().length}"',
        // Longer than the part the runtime turns around at a time, with a surrogate pair across the boundary.
        'let long = "😀".repeat(5000) + "a"',
        'say long.reverse() == "a" + "😀".repeat(5000)',
        // A call whose new text is not kept is allowed, as for the other text operations.
        '"ignored".reverse()',
        "exit",
      ].join("\n"),
    ),
    ["cba abc true", "b😀a 3", "true"],
  );
});

test("indexOf and lastIndexOf give null for a part that does not occur, so a position needs a check", () => {
  assert.deepEqual(
    said(
      [
        'say "${"abc".indexOf("x") == null} ${"abc".lastIndexOf("x") == null} ${"abcb".indexOf("b")} ${"abcb".lastIndexOf("b")}"',
        // Text from elsewhere, such as what a message shows, gives the same results.
        'let line = say "Hello", instant',
        'say "${line.text.indexOf("x")} ${line.text.lastIndexOf("l")}"',
        'let path = "games/quiz/start"',
        'let slash = path.lastIndexOf("/")',
        "if slash != null {",
        "    say path.substring(slash + 1)",
        "}",
        'let dot = path.indexOf(".")',
        "if dot == null {",
        '    say "no extension"',
        "} else {",
        "    say path.substring(dot)",
        "}",
        "exit",
      ].join("\n"),
    ),
    ["true true 1 3", "Hello", "null 3", "start", "no extension"],
  );
  assert.deepEqual(
    [
      'let path = "a/b"\nsay path.substring(0, path.indexOf("/"))\nexit',
      'let path = "a/b"\nlet slash = path.indexOf("/")\nsay path.substring(slash + 1)\nexit',
      'let path = "a/b"\nlet slash = path.lastIndexOf("/")\nsay path.repeat(slash)\nexit',
      'let path = "a/b"\nlet slash: integer = path.indexOf("/")\nexit',
      'function find(part: string?) {\n    say "a/b".contains(part)\n}\nexit',
    ].map((source) => diagnostics(source)),
    [
      [
        [
          "TSV043",
          "'path.indexOf(\"/\")' must be checked for null before it is used here: 'indexOf' on line 2 can give null. Keep the value in a new variable, as in 'let value = path.indexOf(\"/\")', and check it, as in 'if value != null { say path.substring(0, value) }', or give a fallback, as in 'path.indexOf(\"/\") otherwise 0'.",
          'path.indexOf("/")',
        ],
      ],
      [
        [
          "TSV043",
          "'slash' must be checked for null before it is used here: 'indexOf' on line 2 can give null. Check 'slash' first, as in 'if slash != null { say path.substring(slash + 1) }', or give a fallback, as in '(slash otherwise 0)'.",
          "slash",
        ],
      ],
      [
        [
          "TSV043",
          "'slash' must be checked for null before it is used here: 'lastIndexOf' on line 2 can give null. Check 'slash' first, as in 'if slash != null { say path.repeat(slash) }', or give a fallback, as in 'slash otherwise 0'.",
          "slash",
        ],
      ],
      [
        [
          "TSV041",
          "'path.indexOf(\"/\")' must be checked for null before it is used here: 'indexOf' on line 2 can give null. Keep the value in a new variable and check that it is not null first, or give a fallback, as in 'path.indexOf(\"/\") otherwise 0'.",
          'path.indexOf("/")',
        ],
      ],
      [
        [
          "TSV043",
          "contains() needs text (string) or a regex for 'part', but 'part' may be null here. If it is, the Tease stops with an error at this line. Check 'part' first, as in 'if part != null { say \"a/b\".contains(part) }', or give a fallback, as in 'part otherwise \"\"'. This line never runs.",
          "part",
        ],
      ],
    ],
  );
});

test("count gives how often a part occurs, counted from the start without overlap", () => {
  assert.deepEqual(
    said(
      [
        'say "${"banana".count("a")} ${"banana".count("ana")} ${"aaaa".count("aa")} ${"banana".count("x")}"',
        // Literal and case-sensitive, like indexOf, and counted in code points.
        'say "${"Banana".count("b")} ${"a.b.c".count(".")} ${"😀a😀".count("😀")} ${"".count("a")}"',
        // A list still counts its elements.
        'say "${[1, 2, 1].count(1)} ${["a", "ab"].count("a")}"',
        'let n: integer = "abab".count("ab")',
        'say "${n}"',
        "exit",
      ].join("\n"),
    ),
    ["3 1 2 0", "0 2 2 0", "2 1", "2"],
  );
  assert.deepEqual(
    [
      'let t = "abc"\nsay t.count("")\nexit',
      'let t = "abc"\nsay t.count(1)\nexit',
      'let t = "abc"\nsay t.count()\nexit',
    ].map((source) => diagnostics(source)),
    [
      [["TSV043", "count() needs non-empty text for 'part'.", '""']],
      [
        [
          "TSV043",
          "count() needs text (string) or a regex for 'part', not a whole number (integer). Convert the value with the toString function.",
          "1",
        ],
      ],
      [["TSV020", "count() takes 1 argument (part), received 0.", "t.count()"]],
    ],
  );
  // Text the compiler cannot know is checked when the script runs, on a receiver of known or unknown type.
  for (const source of ["say text.count(part)\nexit", 'say "abc".count(part)\nexit']) {
    const result = playValid(source, { globals: { text: "abc", part: "" } });
    assert.equal(result.failure?.code, "TSV043", source);
    assert.equal(result.failure?.message, "count() needs non-empty text for 'part'.");
  }
});

test("case conversion is locale independent", () => {
  assert.deepEqual(
    said('say "Straße".uppercase()\nsay "TITLE".lowercase()\nsay "ß".uppercaseFirst()\nexit'),
    ["STRASSE", "title", "SS"],
  );
});

test("split keeps empty parts, replace is literal, and list join converts scalars", () => {
  assert.deepEqual(
    said(
      [
        'let parts = "a,b,,c,".split(",")',
        'say "${parts.length} ${parts.join("+")}"',
        'say "a.b.a".replace("a", "$&")',
        'say "${["red", "blue"].join()} | ${[2, -0].join()} | ${[true, false].join()} | ${[90 seconds].join()}"',
        'say [].join("-")',
        "let maybe: string[]? = null",
        "let name: string? = null",
        'say "${[maybe].join()} | ${[name, "a"].join()}"',
        "exit",
      ].join("\n"),
    ),
    [
      "5 a+b++c+",
      "$&.b.$&",
      "red, blue | 2, 0 | true, false | 1 minute 30 seconds",
      "",
      "null | null, a",
    ],
  );
});

test("every split gives a list of its own, which can change without changing the text or another split", () => {
  assert.deepEqual(
    said(
      [
        'let line = "a,b"',
        'let first = line.split(",")',
        'first.add("c")',
        'first[0] = "z"',
        'let letters = "ab".split("")',
        'letters[1] = "y"',
        'say "${line} ${first.join("+")} ${line.split(",").join("+")} ${letters.join("+")} ${"ab".split("").join("+")}"',
        "exit",
      ].join("\n"),
    ),
    ["a,b z+b+c a+b a+y a+b"],
  );
});

test("positions stay on code points for combining marks, expanding case, and lone surrogates", () => {
  assert.deepEqual(
    said(
      [
        'let accent = "cafe\u0301!"',
        'say "${accent.length} ${accent.substring(4, 5).length} ${accent.substring(5)} ${"abc".substring(3, 3).length}"',
        'say "${"İ".lowercase().length} ${"ﬀ".uppercase()}"',
        "exit",
      ].join("\n"),
    ),
    ["6 1 ! 0", "2 FF"],
  );

  // A lone high surrogate before a lone low one joins into one code point, so padding needs another round.
  const result = playValid(
    [
      'say "${emoji.indexOf(low)} ${emoji.lastIndexOf(low)} ${emoji.contains(low)} ${emoji.endsWith(low)} ${emoji.split(low).length} ${emoji.replace(low, "x")} ${low.contains(low)}"',
      'say "${high.padEnd(3, low).length} ${"x".padStart(5, "${low}${high}").length}"',
      "exit",
    ].join("\n"),
    {
      globals: { emoji: "a😀", low: "\udE00", high: "\ud800" },
      warnings: [
        ...Array.from({ length: 6 }, () => "TSV043"),
        "TSV042",
        ...Array.from({ length: 7 }, () => "TSV043"),
        "TSV042",
        "TSV042",
      ],
    },
  );
  assert.equal(result.failure, null);
  assert.deepEqual(result.said, ["null null false false 1 a😀 true", "3 5"]);
});

test("misuse the compiler can see is a compile error that names the fix", () => {
  const cases: [string, string, string, string][] = [
    [
      'let t = "abc"\nsay t.size\nexit',
      "TSV043",
      "Text (string) has no property 'size', so 't.size' cannot be used. Use 't.length'.",
      "t.size",
    ],
    [
      'let t = "abc"\nsay t.trim\nexit',
      "TSV043",
      "Text (string) has no property 'trim', so 't.trim' cannot be used. Write 't.trim()' with parentheses.",
      "t.trim",
    ],
    [
      "let count = 5\nsay count.uppercase()\nexit",
      "TSV043",
      "A whole number (integer) has no method 'uppercase', so 'count.uppercase()' cannot be used. Convert the value to text first with the toString function.",
      "count.uppercase()",
    ],
    [
      "let ok = true\nsay ok.size\nexit",
      "TSV043",
      "True or false (boolean) has no property 'size', so 'ok.size' cannot be used.",
      "ok.size",
    ],
    [
      'let t = "abc"\nsay t.contains(1)\nexit',
      "TSV043",
      "contains() needs text (string) or a regex for 'part', but '1' is a whole number (integer). Convert the value with the toString function.",
      "1",
    ],
    [
      'let items = ["a"]\nsay items.join(true)\nexit',
      "TSV043",
      "join() needs text (string) for 'separator', but 'true' is true or false (boolean). Convert the value with the toString function.",
      "true",
    ],
    [
      'let items = ["a"]\nsay items.join\nexit',
      "TSV043",
      "A list has no property 'join', so 'items.join' cannot be used. Write 'items.join()' with parentheses.",
      "items.join",
    ],
    [
      'let t = "abc"\nsay t.repeat(1.5)\nexit',
      "TSV043",
      "repeat() needs a whole number (integer) for 'count', but '1.5' is a number that can have decimals. Convert the number with the toInteger function, which drops the fraction.",
      "1.5",
    ],
    [
      'let t = "abc"\nsay t.substring("1")\nexit',
      "TSV043",
      `substring() needs a whole number (integer) for 'start', but '"1"' is text (string). Convert the text with the toInteger function.`,
      '"1"',
    ],
    [
      'let t = "abc"\nsay t.repeat(-2)\nexit',
      "TSV043",
      "repeat() needs 'count' to be 0 or more, not -2.",
      "-2",
    ],
    [
      'let t = "abc"\nsay t.padEnd(-1, " ")\nexit',
      "TSV043",
      "padEnd() needs 'length' to be 0 or more, not -1.",
      "-1",
    ],
    [
      'let t = "abc"\nsay t.substring(-1)\nexit',
      "TSV043",
      "substring() needs 'start' to be 0 or more, not -1.",
      "-1",
    ],
    [
      'say "abc".substring(1, 4)\nexit',
      "TSV043",
      "substring() needs 'end' from 0 through 3 (the length of the text), not 4.",
      "4",
    ],
    [
      'say "abc".substring(2, 1)\nexit',
      "TSV043",
      "substring() needs 'end' not before 'start', but 1 is before 2.",
      "1",
    ],
    [
      'let t = "abc"\nsay t.replace("", "x")\nexit',
      "TSV043",
      "replace() needs non-empty text for 'search'.",
      '""',
    ],
    [
      'let t = "abc"\nsay t.padStart(5, "")\nexit',
      "TSV043",
      "padStart() needs non-empty text for 'fill'.",
      '""',
    ],
    [
      'let t = "abc"\nt.length = 0\nexit',
      "TSV043",
      "Text (string) has no property 'length' that can be set, so 't.length' cannot be set. Assign a new text to 't' instead.",
      "t.length",
    ],
    [
      "say [[1], [2]].join()\nexit",
      "TSV042",
      "join() can only join text, numbers, true or false, null, durations, angles, date and time values, script references, and regexes, but '[[1], [2]]' holds lists. Select an element or a property first.",
      "[[1], [2]].join()",
    ],
    // (#6410: today's text asks a literal null for a value)
    [
      "say null.trim()\nexit",
      "TSV043",
      "'null' is null here, so it has no method 'trim'. Give 'null' a value first.",
      "null.trim()",
    ],
    [
      'let count = 2\nsay "x".repeat(count)\ncount = 2.5\nexit',
      "TSV043",
      "repeat() needs a whole number (integer) for 'count', but 'count' is a number that can have decimals. 'count' is a number because line 3 can store a non-whole number in it. Convert the number with the toInteger function, which drops the fraction.",
      "count",
    ],
  ];
  for (const [source, code, message, text] of cases)
    assert.deepEqual(diagnostics(source), [[code, message, text]], source);
  // `contains` also belongs to lists and sets, which may contain any value, so only its shape is checked.
  assert.deepEqual(diagnostics("function has(value) { return value.contains(1) }\nexit"), []);
});

test("a text method's call of a shape it does not take is a compile error that names the fix", () => {
  const cases: [string, string, string, string][] = [
    [
      'let t = "abc"\nsay t.toUpperCase()\nexit',
      "TSV043",
      "Text has no method 'toUpperCase'. Use uppercase().",
      "toUpperCase",
    ],
    ['let t = "abc"\nsay t.nope()\nexit', "TSV043", "Text has no method 'nope'.", "nope"],
    [
      'let t = "abc"\nsay t.length()\nexit',
      "TSV043",
      "'length' is a property, not a method. Write .length without parentheses.",
      "length",
    ],
    [
      'let t = "abc"\nsay t.reverse(1)\nexit',
      "TSV020",
      "reverse() takes no arguments, received 1.",
      "t.reverse(1)",
    ],
    [
      'let t = "abc"\nsay t.padStart(5)\nexit',
      "TSV020",
      "padStart() takes 2 arguments (length, fill), received 1.",
      "t.padStart(5)",
    ],
    [
      'let t = "abc"\nsay t.trim(1)\nexit',
      "TSV020",
      "trim() takes no arguments, received 1.",
      "t.trim(1)",
    ],
    [
      'let t = "abc"\nsay t.substring()\nexit',
      "TSV020",
      "substring() takes 1 to 2 arguments (start, end), received 0.",
      "t.substring()",
    ],
    [
      'let t = "abc"\nsay t.padStart(length: 5, fill: "0")\nexit',
      "TSV022",
      "padStart() takes its arguments without names. Remove 'length:'.",
      "length",
    ],
    [
      "function shout(value) { return value.trim(1) }\nexit",
      "TSV020",
      "trim() takes no arguments, received 1.",
      "value.trim(1)",
    ],
    // `contains` also belongs to lists and sets, which may contain any value, so only its shape is checked.
    [
      "function has(value) { return value.contains(1, 2) }\nexit",
      "TSV020",
      "contains() takes 1 argument (value), received 2.",
      "value.contains(1, 2)",
    ],
  ];
  for (const [source, code, message, text] of cases)
    assert.deepEqual(diagnostics(source), [[code, message, text]], source);
});

test("a property assigned on null is a compile error", () => {
  assert.deepEqual(diagnostics("null.length = 0\nexit"), [
    [
      "TSV043",
      "Only objects, speakers, and timer, media, and message handles have properties to assign, but this is null.",
      "null",
    ],
  ]);
});

test("a visibly negative count on a value of unknown type is a compile error", () => {
  assert.deepEqual(diagnostics("function shout(value) { return value.repeat(-1) }\nexit"), [
    ["TSV043", "repeat() needs 'count' to be 0 or more, not -1.", "-1"],
  ]);
});

test("values the compiler cannot know are checked at runtime, with messages that name the fix", () => {
  const cases: [string, Record<string, string | number | boolean | null>, string, string][] = [
    [
      "say text.substring(at)\nexit",
      { text: "abc", at: 4 },
      "TSV043",
      "substring() needs 'start' from 0 through 3 (the length of the text), not 4.",
    ],
    [
      "say text.substring(at)\nexit",
      { text: "abc", at: -1 },
      "TSV043",
      "substring() needs 'start' to be 0 or more, not -1.",
    ],
    [
      "say text.substring(2, at)\nexit",
      { text: "abc", at: 1 },
      "TSV043",
      "substring() needs 'end' not before 'start', but 1 is before 2.",
    ],
    [
      "say text.substring(at)\nexit",
      { text: "abc", at: 0.5 },
      "TSR024",
      "substring() needs a whole number (integer) for 'start', not a number. Convert the number with the toInteger function, which drops the fraction.",
    ],
    [
      'say text.replace(part, "x")\nexit',
      { text: "abc", part: "" },
      "TSV043",
      "replace() needs non-empty text for 'search'.",
    ],
    [
      "say text.contains(part)\nexit",
      { text: "abc", part: 1 },
      "TSV043",
      "contains() needs text (string) or a regex for 'part', not a whole number (integer). Convert the value with the toString function.",
    ],
    [
      "say text.repeat(times)\nexit",
      { text: "abc", times: -1 },
      "TSV043",
      "repeat() needs 'count' to be 0 or more, not -1.",
    ],
    [
      "say text.repeat(times)\nexit",
      { text: "abc", times: 1.5 },
      "TSV043",
      "repeat() needs a whole number (integer) for 'count', not a number. Convert the number with the toInteger function, which drops the fraction.",
    ],
    [
      "say text.padStart(size, fill)\nexit",
      { text: "abc", size: 5, fill: "" },
      "TSV043",
      "padStart() needs non-empty text for 'fill'.",
    ],
    [
      'say text.padEnd(size, "-")\nexit',
      { text: "abc", size: "5" },
      "TSV043",
      "padEnd() needs a whole number (integer) for 'length', not text (string). Convert the text with the toInteger function.",
    ],
    [
      "say [text].join(separator)\nexit",
      { text: "a", separator: null },
      "TSV043",
      "join() needs text (string) for 'separator', not null.",
    ],
    [
      "say value.trim()\nexit",
      { value: 5 },
      "TSR016",
      "A whole number (integer) has no method 'trim'. Convert the value to text first with the toString function.",
    ],
    [
      "say value.length\nexit",
      { value: null },
      "TSR017",
      "The value null has no property 'length'. Check that it is not null first.",
    ],
    ["say value.add(1)\nexit", { value: "abc" }, "TSR016", "Text has no method 'add'."],
    [
      "say value.size\nexit",
      { value: "abc" },
      "TSR017",
      "Text has no property 'size'. Use length.",
    ],
  ];
  // (V30 §13: a use of a value from outside that the compiler cannot prove warns, and the value is checked when the
  // script runs; each case's warnings in compiler order, `value.add(1)`'s as `value.trim()`'s)
  const [one, two] = [["TSV043"], ["TSV043", "TSV043"]];
  const warned = [
    two,
    two,
    two,
    two,
    two,
    one,
    two,
    two,
    [...two, ...one],
    two,
    ["TSV042", ...one],
    one,
    one,
    one,
    one,
  ];
  for (const [at, [source, globals, code, message]] of cases.entries()) {
    const result = playValid(source, { globals, warnings: warned[at]! });
    assert.deepEqual(
      [result.failure?.code, result.failure?.message],
      [code, message],
      `${source} ${JSON.stringify(globals)}`,
    );
    const call = source.split("\n")[0]!.replace(/^say /u, "");
    assert.deepEqual(
      [result.failure?.span.start.offset, result.failure?.span.end.offset],
      [4, 4 + call.length],
      source,
    );
  }
  // (V30 §13: the script's own function returns the list of lists, so the join is certainly wrong: a compile error)
  const nested = 'function dynamic(value) { return value }\nsay dynamic([["a"]]).join()\nexit';
  assert.equal(compileSource(nested).plan, null);
  assert.deepEqual(diagnostics(nested), [
    [
      "TSV042",
      "join() can only join text, numbers, true or false, null, durations, angles, date and time values, script references, and regexes, but '[[\"a\"]]' holds lists. Select an element or a property first.",
      'dynamic([["a"]]).join()',
    ],
  ]);
  // (V30 §13: from a host function the list of lists is known only when the script runs, so the join warns and fails
  // there)
  const hosted = playValid('say dynamic([["a"]]).join()\nexit', {
    builtins: { dynamic: (call: RuntimeCapabilityCall) => call.positional[0]! },
    warnings: ["TSV043"],
  });
  assert.deepEqual(
    [hosted.failure?.code, hosted.failure?.message],
    [
      "TSV042",
      "join() can only join text, numbers, true or false, null, durations, angles, date and time values, script references, and regexes, not a list. Select an element or a property first.",
    ],
  );
});

/** Calls of methods of text whose arguments fail one domain: each domain of every contract has one. */
const INVALID: readonly {
  readonly name: TextMethodName;
  readonly text: string;
  readonly values: readonly string[];
}[] = [
  { name: "count", text: "banana", values: ['""'] },
  { name: "substring", text: "abc", values: ["-1"] },
  { name: "substring", text: "abc", values: ["1", "-1"] },
  { name: "substring", text: "a😀c", values: ["4"] },
  { name: "substring", text: "abc", values: ["1", "4"] },
  { name: "substring", text: "abc", values: ["2", "1"] },
  { name: "replace", text: "aaa", values: ['""', '"x"'] },
  { name: "replace", text: "aaa", values: ["/(a)/", '"$2"'] },
  { name: "repeat", text: "ab", values: ["-1"] },
  { name: "padStart", text: "7", values: ["-1", '"0"'] },
  { name: "padStart", text: "7", values: ["3", '""'] },
  { name: "padEnd", text: "7", values: ["-1", '"0"'] },
  { name: "padEnd", text: "7", values: ["3", '""'] },
];

function writtenValue(source: string): DomainValue {
  if (source.startsWith("/")) return { kind: "regex", source: source.slice(1, -1), flags: "" };
  const text: unknown = JSON.parse(source);
  return typeof text === "string" ? text : Number(source);
}

test("a domain of a text method fails alike when the compiler sees the values it reads, whatever the others are", () => {
  const covered = new Set<string>();
  for (const { name, text, values } of INVALID) {
    const method: TextMethod = TEXT_METHODS[name];
    const read = (reads: readonly (number | "length")[]) =>
      reads.map((position) =>
        position === "length" ? stringLength(text) : writtenValue(values[position]!),
      );
    const failing = method.domains.findIndex(
      (domain) =>
        domain.reads.every((position) => position === "length" || position < values.length) &&
        domain.problem(read(domain.reads), method) !== undefined,
    );
    covered.add(`${name} ${failing}`);
    const domain = method.domains[failing]!;
    const message = domain.problem(read(domain.reads), method)!;
    const receiver = JSON.stringify(text);
    const parameters = values.map((_, position) => `p${position}`).join(", ");
    // The runtime checks the values it is given.
    const failure = playValid(
      `function f(t, ${parameters}) {\n    return t.${name}(${parameters})\n}\nsay f(${receiver}, ${values.join(", ")})\nexit`,
    ).failure;
    assert.deepEqual([failure?.code, failure?.message], ["TSV043", message], `${name} ${values}`);
    // The compiler gives the runtime's text at the last argument the domain reads, when it sees all the values and when it
    // sees only those the domain reads, here in a function no one calls (a warning, ADR 0021 rule 1.11).
    const last = Math.max(
      ...domain.reads.map((position) => (position === "length" ? -1 : position)),
    );
    const call = `${receiver}.${name}(${values.join(", ")})`;
    assert.deepEqual(diagnostics(`say ${call}\nexit`), [["TSV043", message, values[last]!]], call);
    const seen = `${receiver}.${name}(${values.map((value, position) => (domain.reads.includes(position) ? value : `p${position}`)).join(", ")})`;
    assert.deepEqual(
      diagnostics(`function f(${parameters}) {\n    return ${seen}\n}\nexit`),
      [["TSV043", `${message} ${PARKED_SENTENCE}`, values[last]!]],
      seen,
    );
  }
  for (const [name, method] of Object.entries(TEXT_METHODS))
    method.domains.forEach((_, index) =>
      assert.ok(covered.has(`${name} ${index}`), `${name} domain ${index}`),
    );
  // Values the compiler cannot see, and values that no domain refuses, compile.
  for (const source of [
    'say "abc".substring(3)\nsay "abc".substring(0, 3)\nsay "ab".repeat(0)\nsay "7".padStart(0, "0")\nexit',
    'say "aaa".replace(/(a)/, "$1$0$$")\nsay "aaa".replace("a", "$2")\nsay "aaa".count(/x*/)\nexit',
    'function f(t, n) {\n    return t.substring(4) + "abc".substring(n, 1) + t.replace(n, "$2")\n}\nexit',
  ])
    assert.deepEqual(diagnostics(source), [], source);
});

test("text operations have static result types", () => {
  assert.deepEqual(
    diagnostics(
      [
        'let t = "a,b"',
        "let size: integer = t.length",
        'let at: integer? = t.indexOf("b")',
        'let last: integer? = t.lastIndexOf("a")',
        'let found: boolean = t.contains("a") and t.startsWith("a") and t.endsWith("b")',
        'let parts: string[] = t.split(",")',
        'let joined: string = "${parts.join(" ")}${t.trim()}${t.repeat(2)}${t.padStart(5, "0")}"',
        "let backwards: string = t.reverse()",
        "exit",
      ].join("\n"),
    ),
    [],
  );
  assert.deepEqual(diagnostics('let t = "a"\nlet at: string = t.indexOf("a")\nexit'), [
    [
      "TSV041",
      "'at' is declared as text (string), so it cannot take a whole number (integer) or null. To allow both, put the type before '=' in the declaration, as in ': string | integer | null'.",
      't.indexOf("a")',
    ],
  ]);
});

test("object properties named like text operations keep working", () => {
  assert.deepEqual(
    said('let box = { length: 3, trim: "no" }\nsay "${box.length} ${box.trim}"\nexit'),
    ["3 no"],
  );
});

test("a grouped method call keeps its receiver and argument order, and uses its receiver's path where it leads", () => {
  const source = [
    'let text = "old"',
    "function replaceText {",
    '    text = "new"',
    '    return "old"',
    "}",
    'say ("  a  ".trim)()',
    "say (text.contains)(replaceText())",
    "exit",
  ].join("\n");
  // As `text.contains(replaceText())`, the call reads `text` after its argument ran (V30 §5).
  assert.deepEqual(said(source), ["a", "false"]);
});

test("receivers are checked before user-call arguments run", () => {
  const source = [
    "let calls = 0",
    "function part {",
    "    calls += 1",
    '    return "b"',
    "}",
    'say "${"abc".contains(part())} ${calls}"',
    "say n.contains(part())",
    "exit",
  ].join("\n");
  const result = playValid(source, { globals: { n: 5 }, warnings: ["TSV043"] });
  assert.deepEqual(result.said, ["true 1"]);
  assert.equal(result.failure?.code, "TSR016");
  assert.equal(
    result.session.inspectState().chain[0]?.bindings.find((binding) => binding.name === "calls")
      ?.value,
    1,
  );
});

test("text operations play the same restored or forked at every stop", async () => {
  const played = await playContinued(
    [
      'let words = "one two three".split(" ")',
      "let shouted = []",
      "for word in words {",
      "    shouted.add(word.uppercaseFirst())",
      "    wait 1 ms",
      "}",
      'say shouted.join(" ")',
      'say "${words.join("").length}"',
      "exit",
    ].join("\n"),
  );
  assert.deepEqual(played.said, ["One Two Three", "11"]);
});

test("an operation that would make a text longer than any text can be fails with TSR084", (context) => {
  // The limit is what V8 can hold, here and in every other host.
  assert.equal(MAX_TEXT_LENGTH, constants.MAX_STRING_LENGTH);
  const limit = "but a text can hold at most about 536 million.";
  // Doubling builds long texts without copying them.
  const doubled = (times: number, text = "x") =>
    [`let s = "${text}"`, `repeat ${times} {`, "    s = s + s", "}"].join("\n");
  const high = String.fromCharCode(0xd800);
  const low = String.fromCharCode(0xdc00);
  const ending = (source: string) => {
    const failure = playValid(source).failure;
    return [failure?.code, failure === null ? null : failure.span.start.line + 1, failure?.message];
  };
  for (const [source, line, message] of [
    [
      'let s = "x".repeat(9007199254740991)\nexit',
      1,
      `Text too long: repeat(9007199254740991) would make about 9,007,199,254,740,991 characters, ${limit}`,
    ],
    [
      `let s = "x".repeat(${MAX_TEXT_LENGTH + 1})\nexit`,
      1,
      `Text too long: repeat(536870889) would make about 536,870,889 characters, ${limit}`,
    ],
    [
      'let s = "x".padStart(600000000, "x")\nexit',
      1,
      `Text too long: padStart(600000000) would make about 600,000,000 characters, ${limit}`,
    ],
    [
      'let s = "x".padEnd(600000000, "ab")\nexit',
      1,
      `Text too long: padEnd(600000000) would make about 600,000,000 characters, ${limit}`,
    ],
    // Lone surrogates join while padding, so the length the text would reach is not known.
    [
      `let s = "${high}".padEnd(536870889, "${low}")\nexit`,
      1,
      `Text too long: padEnd(536870889) would make a text longer than a text can hold, which is about 536 million characters.`,
    ],
    [
      `${doubled(30)}\nexit`,
      3,
      `Text too long: joining with + would make about 536,870,912 characters, ${limit}`,
    ],
    [
      'let s = "x"\nrepeat 30 {\n    s = "${s}${s}"\n}\nexit',
      3,
      `Text too long: \${…} would make a text longer than a text can hold, which is about 536 million characters.`,
    ],
    [
      `${doubled(27)}\nlet joined = [s, s, s, s, s].join("")\nexit`,
      5,
      `Text too long: join would make about 671,088,640 characters, ${limit}`,
    ],
    [
      `${doubled(27)}\nlet grown = "aaaaa".replace("a", s)\nexit`,
      5,
      `Text too long: replace would make about 671,088,640 characters, ${limit}`,
    ],
    [
      'let s = "x".repeat(268435444)\nlet answers = askForm fields: { a: { value: true, description: s }, b: { value: true, description: s } }\nexit',
      2,
      `Text too long: askForm would make about 536,870,895 characters, ${limit}`,
    ],
  ] as const)
    assert.deepEqual(ending(source), ["TSR084", line, message], source);
  // These operations read the whole text to measure it, which takes seconds at the real limit, so they play at a small
  // one. The host makes a longer text there, so what its methods gave shows a text made before it was measured: whole,
  // or in parts that `+=` puts together, which is what they gave for the row's own ß, - or line breaks in all.
  const small = 2 ** 14 - 24;
  const makers = [
    context.mock.method(String.prototype, "toUpperCase"),
    context.mock.method(String.prototype, "replace"),
    context.mock.method(String.prototype, "replaceAll"),
  ];
  // (`mock.method` takes no array)
  const { join } = Array.prototype;
  context.after(() => (Array.prototype.join = join));
  let joined = 0;
  Array.prototype.join = function (this: unknown[], separator?: string) {
    const text = join.call(this, separator);
    joined = Math.max(joined, text.length);
    return text;
  };
  for (const [source, line, message] of [
    [
      'let s = "ß".repeat(8181).uppercase()\nexit',
      1,
      `Text too long: uppercase would make about 16,362 characters, ${limit}`,
    ],
    [
      'let s = escapeMarkup("-".repeat(8181))\nexit',
      1,
      `Text too long: escapeMarkup would make about 16,362 characters, ${limit}`,
    ],
    // Quoting doubles each line break, so the notation of one text is too long.
    [
      `${doubled(13, "\\n")}\nsay [s], instant\nexit`,
      5,
      `Text too long: say would make a text longer than a text can hold, which is about 536 million characters.`,
    ],
    [
      `${doubled(13, "\\n")}\nlet t = "\${script(s)}"\nexit`,
      5,
      `Text too long: script(…) would make about 16,394 characters, ${limit}`,
    ],
    [
      `${doubled(13, "\\n")}\nlet t = timer(duration: 1 s, async: true, label: s)\nsay t, instant\nexit`,
      6,
      `Text too long: say would make about 16,409 characters, ${limit}`,
    ],
  ] as const) {
    assert.deepEqual(
      withTextLengthLimit(small, () => ending(source)),
      ["TSR084", line, message],
      source,
    );
    for (const { mock } of makers) {
      let parts = 0;
      for (const { this: text, result } of mock.calls) {
        const length = result?.length ?? 0;
        assert.ok(length <= small, `made before it was measured: ${source}`);
        if (/^(?:ß+|-+|\n+)$/u.test(String(text))) parts += length;
      }
      assert.ok(parts <= small, `made in parts before it was measured: ${source}`);
      mock.resetCalls();
    }
    assert.ok(joined <= small, `joined before it was measured: ${source}`);
  }
});

test("an error message cuts the script's text it quotes, and a text no check foresaw still fails with TSR084", (context) => {
  const key = "k".repeat(2_000);
  // (a key the compiler does not know, so that the run tells of the missing one)
  const stock = 'let stock = dict{ "a": 1 }\nstock[["a"].random()] = 1\n';
  const missing = playValid(`let key = "${key}"\n${stock}let count = stock[key]\nexit`).failure;
  assert.deepEqual(
    [missing?.code, missing?.message],
    [
      "TSR061",
      `Dictionary has no key "${"k".repeat(1_024)}…". Check stock.contains(key) first, or give it a value for when it is missing, with stock.get(key, default: …).`,
    ],
  );
  const literal = playValid(`${stock}let count = stock["${key}"]\nexit`).failure;
  const cut = `"${"k".repeat(1_024)}…"`;
  assert.equal(
    literal?.message,
    `Dictionary has no key ${cut}. Check stock.contains(${cut}) first, or give it a value for when it is missing, with stock.get(${cut}, default: …).`,
  );
  const path = `${"d".repeat(2_000)}.tease`;
  const project = compileProject([
    { path: "main.tease", source: `let target = "${path}"\ncall script(target)\nexit` },
  ]);
  assert.ok(project.plan !== null);
  const noFile = firstStop(project.plan).session.view().failure;
  assert.equal(
    noFile?.message,
    `This call names the file '${"d".repeat(1_024)}…', but the project has no such file. Paths start at the package root, such as "rooms/hall.tease".`,
  );
  // V8 says that a text is too long with this error.
  context.mock.method(String.prototype, "toUpperCase", () => {
    throw new RangeError("Invalid string length");
  });
  const failure = playValid('let s = "a"\nlet shout = s.uppercase()\nexit').failure;
  assert.deepEqual(
    [failure?.code, failure === null ? null : failure.span.start.line + 1, failure?.message],
    [
      "TSR084",
      2,
      "Text too long: this line would make a text longer than a text can hold, which is about 536 million characters.",
    ],
  );
});
