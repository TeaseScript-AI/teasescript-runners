// Operands and members: what an operator, a condition, a property or a method takes, a message handle's text, and an
// unknown function's TSV018 for say unskippable(...).

import assert from "node:assert/strict";
import baseTest from "node:test";

import { compileSource } from "../../../src/compiler.js";
import {
  mismatches,
  codes,
  sayTexts,
  worded,
} from "../../helpers/type-core/type-enforcement-setup.js";
import { skipping } from "../../helpers/core-refusals.js";
import { playValid } from "../../helpers/runtime/emitted-play.js";

const test = skipping(baseTest, import.meta.url);

test("an optional text operand cannot be added to an integer", () => {
  assert.deepEqual(
    mismatches(
      'function maybeText: string? {\n    return "x"\n}\nlet count = 1\nlet text = maybeText()\ncount += text\nexit',
    ),
    [
      [
        "TSV041",
        "'count' holds a whole number (integer), so text (string) or null cannot be added to it. Use a number instead.",
        "text",
      ],
    ],
  );
});

test("a parenthesized list add checks its argument", () => {
  // (as `items.add("x")`, V30 §5: parentheses group without making a value, so its twin's error and words, r4-519)
  assert.deepEqual(mismatches('let items = [1]\n(items.add)("x")\nexit'), [
    [
      "TSV041",
      "'items' holds whole numbers (list[integer]) since line 1, so it cannot contain text (string). To allow both, put the type before '=' in the declaration, as in ': list[integer | string]'.",
      '"x"',
    ],
  ]);
});

test("a parenthesized set add checks its argument", () => {
  assert.deepEqual(mismatches('let tags = set["a"]\n(tags.add)(1)\nexit')[0]?.[0], "TSV041");
});

// (V30 §5: parentheses group without making a value, so a grouped method's call gives its twin's diagnostics, r4-519:
// a date method's shape errors, a value's null cause and a fix's example, the parentheses aside)
test("a grouped method's call gives its twin's diagnostics, their words and the source they mark", () => {
  const plain = (text: string): string => text.replaceAll(/[()]/gu, "");
  for (const [grouped, twin] of [
    ["say ((getDate().toISO))(1)\nexit", "say getDate().toISO(1)\nexit"],
    ["say (getDate().toISO)(bad: 2)\nexit", "say getDate().toISO(bad: 2)\nexit"],
    [
      'let names = ["a"]\nlet n = (names.get)(5, default: null)\nrepeat n {}\nexit',
      'let names = ["a"]\nlet n = names.get(5, default: null)\nrepeat n {}\nexit',
    ],
    [
      'let a = [1, null]\nlet n = a[0]\nsay ("ab".trim)().length + n\nexit',
      'let a = [1, null]\nlet n = a[0]\nsay "ab".trim().length + n\nexit',
    ],
  ] as const) {
    const seen = worded(grouped).map((diagnostic) => diagnostic.map(plain));
    assert.notDeepEqual(seen, [], grouped);
    assert.deepEqual(
      seen,
      worded(twin).map((diagnostic) => diagnostic.map(plain)),
      grouped,
    );
  }
});

// (its check is the view's, read back onto the call the plan holds, r4-519: TSV041's warning, then TSR058 for text)
test("a grouped add of an outside value is checked when it runs, as its twin is", () => {
  for (const source of [
    "let items = [1]\n(items.add)(hostValue)\nsay items\nexit",
    "let items = [1]\nitems.add(hostValue)\nsay items\nexit",
  ]) {
    const fits = playValid(source, { globals: { hostValue: 2 }, warnings: ["TSV041"] });
    assert.deepEqual([fits.failure, fits.said], [null, ["[1, 2]"]], source);
    const text = playValid(source, { globals: { hostValue: "x" }, warnings: ["TSV041"] });
    assert.deepEqual([text.failure?.code, text.said], ["TSR058", []], source);
  }
});

test("an optional integer with a known value can be added", () => {
  assert.deepEqual(mismatches("let count = 1\nlet extra: integer? = 2\ncount += extra\nexit"), []);
});

test("a set compares its members with ==", () => {
  assert.deepEqual(
    sayTexts(
      'let s = set[1, null]\ns.add(2)\nsay "${s.contains("x")}"\ns.remove(null)\nsay s\nexit',
    ),
    ["false", "[1, 2]"],
  );
});

test("only objects and handles take properties, and lists and sets convert to one another", () => {
  for (const source of [
    "let n = 1\nn.value = true\nexit",
    "let xs = [1]\nxs.length = 2\nexit",
    "let xs = [1]\nxs.first = 2\nexit",
  ])
    assert.deepEqual(
      codes(source).map(([code]) => code),
      ["TSV043"],
      source,
    );
  assert.deepEqual(sayTexts("let o = { value: 1 }\no.value = 2\nsay o\nexit"), ["{ value: 2 }"]);
  assert.deepEqual(sayTexts("let xs = [1, 1, 2]\nsay xs.toSet().toList()\nexit"), ["[1, 2]"]);
  assert.deepEqual(sayTexts("let o = null\no = { value: 1 }\no.value = 2\nsay o\nexit"), [
    "{ value: 2 }",
  ]);
});

test("a list length assignment names the list", () => {
  assert.deepEqual(mismatches("let xs = [1]\nxs.length = 2\nexit"), [
    [
      "TSV043",
      "A list has no property 'length' that can be set, so 'xs.length' cannot be set. The length follows the elements: add or remove elements instead, or call the clear method to remove all of them.",
      "xs.length",
    ],
  ]);
});

for (const [form, source, text] of [
  [
    "assignment on a null result",
    "function nothing {\n    return null\n}\nnothing().value = true\nexit",
    "nothing()",
  ],
  ["assignment on an add result", "let s = set[]\ns.add(1).value = true\nexit", "s.add(1)"],
  [
    "read on a null result",
    "function nothing {\n    return null\n}\nsay nothing().value\nexit",
    "nothing().value",
  ],
  [
    "clear on a null result",
    "function nothing {\n    return null\n}\nnothing().clear()\nexit",
    "nothing().clear()",
  ],
  ["toSet on a set", "let s = set[1]\nlet converted = s.toSet()\nexit", "s.toSet()"],
  ["toList on a list", "let xs = [1]\nlet converted = xs.toList()\nexit", "xs.toList()"],
] as const)
  test(`a member check identifies the ${form}`, () => {
    assert.deepEqual(codes(source), [["TSV043", text]], source);
  });

test("conditions and logical operands are true or false, and operators get values they support", () => {
  assert.deepEqual(mismatches("let count = 3\nwhile count {\n    count -= 1\n}\nexit"), [
    [
      "TSV043",
      "A condition must be true or false (boolean), but 'count' is a whole number (integer). Compare it instead, as in 'count > 0'.",
      "count",
    ],
  ]);
  assert.deepEqual(
    codes(
      'let names = ["a"]\nif names {\n    say "x"\n}\nlet ok = not 1\nlet both = true and "x"\nexit',
    ),
    [
      ["TSV043", "names"],
      ["TSV043", "1"],
      ["TSV043", '"x"'],
    ],
  );
  assert.deepEqual(codes('let t = timer async 5 s\nsave t as "k"\nlet c = chance("x")\nexit'), [
    ["TSV043", "t"],
    ["TSV043", '"x"'],
  ]);
});

test("operators, properties, methods and indexes reject unsupported values", () => {
  assert.deepEqual(
    codes(
      'let r = 1..3\nlet q = r + 1\nlet less = "a" < 1\nlet x = 5\nsay x.length\nlet items = [1]\nitems.noSuchMethod()\nsay items[1.5]\nexit',
    ),
    [
      ["TSV043", "r + 1"],
      ["TSV043", '"a" < 1'],
      ["TSV043", "length"],
      ["TSV043", "noSuchMethod"],
      ["TSV043", "1.5"],
    ],
  );
});

test("equality between different kinds warns", () => {
  // ADR 0021 rule 4.5 permits equality across kinds. The result is always false.
  assert.deepEqual(
    codes('let same = 1 == "1"\nlet before = "a" < "b"\nlet longer = 2 s > 1 s\nexit'),
    [["TSV046", '1 == "1"']],
  );
});

test("a timer accepts a range of whole numbers", () => {
  assert.deepEqual(codes("let span = 1..=3\nlet t = timer async span s\nexit"), []);
});

test("a timer returned by a function checks its methods and properties", () => {
  assert.deepEqual(
    mismatches(
      "function make {\n    return timer async 1 s\n}\nlet t = make()\nt.nope()\nt.elapsed = 1 s\nsay t.colour\nexit",
    ).map(([code, message, text]) => [code, text, message]),
    [
      ["TSV034", "nope", "Timer handles have no method 'nope'. Use pause(), resume(), or stop()."],
      [
        "TSV034",
        "elapsed",
        "Timer handle property 'elapsed' cannot be assigned. You can assign remaining, display, or repeatDuration.",
      ],
      ["TSV034", "colour", "Timer handles have no property 'colour'."],
    ],
  );
});

const messageCodes = (source: string) =>
  mismatches(`let line = say "Waiting", instant\n${source}\nexit`).map(([code, message]) => [
    code,
    message,
  ]);

test("a message handle has one text property, takes text, and stays out of text, storage, and start values", () => {
  assert.deepEqual(
    messageCodes('let shown: string = line.text\nline.text = "Ready"\nline.text += "."'),
    [],
  );
  assert.deepEqual(messageCodes('save line.text as "status"'), []);
  assert.equal(messageCodes('let other: string = say "x"')[0]?.[0], "TSV041");
  // `message` stays an ordinary name; `messageHandle` is the type's.
  assert.deepEqual(mismatches("let message = 1\nsay message\nexit"), []);
  assert.equal(mismatches("let messageHandle = 1\nexit")[0]?.[0], "TSV001");
  // Showing a message is an effect that start values and parameter defaults cannot have.
  assert.equal(mismatches('global greeting = say "Hi"\nexit')[0]?.[0], "TSV055");
  assert.equal(mismatches('speaker vera {\n    displayName: say "Hi"\n}\nexit')[0]?.[0], "TSV055");
  assert.equal(mismatches('function f(m = say "Hi") {\n}\nexit')[0]?.[0], "TSV032");
  assert.deepEqual(
    mismatches(
      'global status: messageHandle? = null\nstatus = say "Ready", instant\nif status != null {\n    status.text = "Set"\n}\nexit',
    ),
    [],
  );
});

test("a message text store needs text", () => {
  assert.deepEqual(messageCodes("line.text = 5"), [
    [
      "TSV041",
      "'line.text' holds text (string), so it cannot be set to a whole number (integer). Use text, such as '\"Done\"'.",
    ],
  ]);
});

// (V30 §37, §4: the codes its twin `s -= "."` gets, each operand's)
test("a message text does not support subtraction", () => {
  assert.deepEqual(messageCodes('line.text -= "."'), [
    [
      "TSV043",
      "'-' needs a number, a duration, a calendar duration, an angle, a date, a date and time, or an absolute date and time, but 'line.text' is text (string).",
    ],
    [
      "TSV043",
      "'-' needs a number, a duration, a calendar duration, an angle, a date, or an absolute date and time, but '\".\"' is text (string).",
    ],
  ]);
});

test("a message handle cannot be interpolated", () => {
  assert.equal(messageCodes('say "${line}"')[0]?.[0], "TSV042");
});

test("a message handle cannot be converted to text", () => {
  assert.equal(messageCodes("say toString(line)")[0]?.[0], "TSV043");
});

test("a list holding a message handle cannot be saved (V30 §25, §37)", () => {
  assert.match(
    messageCodes('save [line] as "k"')[0]?.[1] ?? "",
    /This value cannot be saved: it holds a message handle\..*Save the message's text instead\./u,
  );
});

test("a nullable message handle needs a check before a text store", () => {
  // ADR 0021 rule 8: code that no run reaches gets the warning.
  assert.equal(
    mismatches('function f(m: messageHandle?) {\n    m.text = "z"\n}\nexit')[0]?.[1],
    "'m' may be null here. If it is, the Tease stops with an error at this line. Check 'm' first, as in 'if m != null { m.text = \"z\" }'. 'm' gets its value from a line that never runs.",
  );
});

for (const [member, source, message] of [
  [
    "line.color",
    'line.color = "red"',
    "Message handle property 'color' cannot be assigned. You can assign text.",
  ] as const,
  [
    "speaker",
    "say line.speaker",
    "Message handles have no property 'speaker'. Use the text property.",
  ],
  [
    "line.stop()",
    "line.stop()",
    "Message handles have no method 'stop'. Use remove(), or change the message with its text property.",
  ],
] as const)
  test(`a message handle checks ${member}`, () => {
    assert.deepEqual(messageCodes(source), [["TSV043", message]], source);
  });

test("a say statement that calls skippable or unskippable names the forms that show the text", () => {
  assert.deepEqual(mismatches('say unskippable("Hi")\nexit'), [
    [
      "TSV018",
      "Unknown function 'unskippable'. To say a message unskippable, write its text without parentheses, as in 'say unskippable \"Hi\"'. Only a say used as a value, as behind a '=', takes its text in parentheses, as in 'say unskippable (\"Hi\", instant)'.",
      "unskippable",
    ],
  ]);
  // A function of that name keeps being called, as before, also one the host provides.
  assert.deepEqual(
    mismatches('function unskippable(text) {\n    return text\n}\nsay unskippable("Hi")\nexit'),
    [],
  );
  for (const name of ["skippable", "unskippable"])
    assert.deepEqual(
      compileSource(`say ${name}("Hi"), instant\nexit`, { builtins: [name] }).diagnostics,
      [],
    );
  // The call is checked as any other.
  assert.deepEqual(
    mismatches("say unskippable(a: 1, a: 2)\nexit").map(([code]) => code),
    ["TSV023", "TSV018"],
  );
});
