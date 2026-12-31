// What a creator reads about a written range that contains no numbers, once, where it is written (V30 §6, #7875), and
// about three dots, which are the two dots of a range and a number such as `.3` (V30 §3).

import assert from "node:assert/strict";
import test from "node:test";
import { compileSource } from "../../../src/index.js";

const COUNTS_DOWN =
  "This range contains no numbers: a range never counts down. Write '1..5' to count up.";
const TWO_DOTS =
  "Three dots are read as the two dots of a range and a decimal point, so this range ends at 0.3. " +
  "Write two dots, as in '1..3', which ends before 3, or '1..=3', which includes 3.";

/** Each diagnostic's code, the source it marks and its message. */
const read = (script: string): string[][] => {
  const source = `${script}\nexit`;
  return compileSource(source).diagnostics.map(({ code, span, message }) => [
    code,
    source.slice(span.start.offset, span.end.offset),
    message,
  ]);
};

test("a written range that contains no numbers warns once, where it is written", () => {
  for (const script of [
    "let r = (5..1)\nfor i in r { say i }",
    "let r = 1..5\nr = 5..1",
    "let ranges = [1..5, 5..1]",
    "function show(r) { say r.toList() }\nshow(5..1)",
    "function show(r = 5..1) { say r.toList() }\nshow()",
    // (a function that gives back what it takes is read as parentheses, r4-452)
    "function same(r) { return r }\nsay randomInteger(same(5..1))",
  ])
    assert.deepEqual(read(script), [["TSV046", "5..1", COUNTS_DOWN]], script);
});

test("the range to write compiles, also where a bound starts or ends with its decimal point (V30 §3)", () => {
  for (const [range, advice] of [
    ["3..3", "'3..3' excludes its end. Write '3..=3' for"],
    ["(5.)..5", "'5.0..5' excludes its end. Write '5.0..=5' for"],
    [".5..0.2", "a range never counts down. Write '0.2..0.5' to"],
    ["5..2.", "a range never counts down. Write '2.0..5' to"],
    ["5..=2.", "a range never counts down. Write '2.0..=5' to"],
    // (two dots, and an end that starts with its point)
    ["1 .. -.2", "a range never counts down. Write '-0.2..1' to"],
    ["1 .. .2", "a range never counts down. Write '0.2..1' to"],
  ]) {
    const [[code, at, message] = [], ...rest] = read(`let r = ${range}`);
    assert.deepEqual([code, at, rest], ["TSV046", range, []]);
    assert.ok(message!.startsWith(`This range contains no numbers: ${advice} `), message);
    assert.deepEqual(read(`let r = ${/Write '(.+)'/.exec(message!)![1]!}`), [], range);
  }
});

test("no warning where a range holds a number, a bound is not written, or an error speaks of the range", () => {
  for (const script of [
    "let r = 0...5",
    "let r = 3..=3",
    "let n = 1\nlet r = 5..n",
    "function same(n) { return n }\nlet r = same(5)..1",
  ])
    assert.deepEqual(read(script), [], script);
  for (const [script, code] of [
    ["wait (5..1) s", "TSV010"],
    ["wait (5..(1.5)) s", "TSV010"],
    ["let r: integer = (5..1)", "TSV041"],
    ["switch randomInteger(1..=6) { case 5..1 {} default {} }", "TSV047"],
  ])
    assert.deepEqual(
      read(script!).map(([found]) => found),
      [code],
      script,
    );
});

test("three dots are told as what they are read as, and never to be rounded", () => {
  for (const [script, start] of [
    ["let r = 1...3", "This range contains no numbers. "],
    ["for i in 1...3 { say i }", "A 'for' loop needs a range of whole numbers, but "],
    ["let n = 1\nfor i in n...3 { say i }", "A 'for' loop needs a range of whole numbers, but "],
    ["say randomInteger(1...3)", "randomInteger(range) needs a range of whole numbers, but "],
    ["wait (1...3) s", "A wait needs a range of whole numbers, but "],
    ["wait (1 ...3) s", "A wait needs a range of whole numbers, but "],
    [
      "switch randomInteger(1..=6) { case 1...3 {} default {} }",
      "This range contains no numbers. ",
    ],
  ]) {
    const found = read(script!);
    assert.equal(found.length, 1, script);
    const message = found[0]![2]!;
    assert.ok(message.startsWith(start!) && message.endsWith(` ${TWO_DOTS}`), message);
  }
  // (a calculation after the third dot, which gives no end to name)
  const calculated = read("let n = 2\nfor i in 1...3 * n { say i }")[0]![2]!;
  assert.ok(calculated.endsWith(TWO_DOTS.replace(", so this range ends at 0.3", "")), calculated);
  // (a `case` cannot tell `1 ...3` from `1.. .3`, so it says both)
  for (const range of ["1 ...3", "1.. .3"])
    assert.match(
      read(`switch randomInteger(1..=6) { case ${range} {} default {} }`)[0]![2]!,
      /If you wrote three dots, the third is read as a decimal point: write two, .* as in 0\.3\.\.1 or 0\.3\.\.=1\.$/,
    );
  // (two dots before a fraction, or a start such as `.3`, keep the advice to round)
  for (const range of ["1..2.5", "1..=.3", ".3..5"])
    assert.match(read(`for i in ${range} { say i }`)[0]![2]!, /Round the number with the floor/);
});

test("the warning takes no code from another message's advice", () => {
  const messages = read("let r = 0..0\nr = 5").map(([, , message]) => message!);
  assert.ok(
    messages.some((message) =>
      message.endsWith("put the type before '=' in the declaration, as in ': range | integer'."),
    ),
    messages.join("\n"),
  );
});

test("the warning starts no function analysis: at each work limit the script goes as with 1..9 (#7875)", () => {
  // (a returned range; and a default, before a function whose checks the analysis reaches last)
  for (const script of [
    "function span { return 9..1 }\nsay span()\nexit",
    "function show(r, s = 9..1) {\nsay r.toList()\nsay s.toList()\n}\nshow(1..2)\nshow(1..3)\n" +
      'function put(x, y) {\nlet v = x\nv = y\nsay v\n}\nput(1, 2)\nput("p", "q")\nexit',
  ]) {
    const at = (source: string, typeAnalysisWorkLimit: number): [boolean, string[]] => {
      const { plan, diagnostics } = compileSource(source, { typeAnalysisWorkLimit });
      return [plan !== null, diagnostics.map(({ code, span }) => `${code}:${span.start.offset}`)];
    };
    const warning = `TSV046:${script.indexOf("9..1")}`;
    let warned = 0;
    for (let limit = 300; limit <= 6000; limit += 100) {
      const [planned, found] = at(script, limit);
      assert.deepEqual(
        [planned, found.filter((one) => one !== warning)],
        at(script.replace("9..1", "1..9"), limit),
        `${limit}: ${script}`,
      );
      assert.equal(found.includes(warning), planned, `${limit}: ${script}`);
      if (planned) warned += 1;
    }
    assert.ok(warned > 0 && warned < 58, "the limits hold both an answer and none");
  }
});
