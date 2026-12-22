// A built-in call in a shape V30 calls wrong gets V30's error from the call's syntax alone, ahead of the type checker's
// screen (#5697, `call-shapes.ts`): one row per rule that judges a callee, and the places a call stands in. A call the
// screen keeps gets none of these errors. Each answer is stated before it runs, by V30 §13, §29 and §35.

import assert from "node:assert/strict";
import test from "node:test";

import { compileProject, compileSource } from "../../../src/compiler.js";

/** The codes and spans' texts of a source's diagnostics, in order. */
function errors(source: string): readonly (readonly [string, string])[] {
  return compileSource(source).diagnostics.map((diagnostic) => [
    diagnostic.code,
    source.slice(diagnostic.span.start.offset, diagnostic.span.end.offset),
  ]);
}

const ROWS: readonly (readonly [
  rule: string,
  source: string,
  expected: readonly (readonly [string, string])[],
])[] = [
  ["numeric", "say sqrt()\nexit", [["TSV020", "sqrt()"]]],
  ["random", "say randomNormal(1)\nexit", [["TSV020", "randomNormal(1)"]]],
  ["a name given a callee that takes no argument", "say random(x: 1)\nexit", [["TSV022", "x"]]],
  ["conversion", 'say toNumber("1", "2")\nexit', [["TSV020", 'toNumber("1", "2")']]],
  ["file text", 'say hashText("a", "b")\nexit', [["TSV020", 'hashText("a", "b")']]],
  [
    "lock",
    'say decryptText("x", password: "p")\nexit',
    [["TSV020", 'decryptText("x", password: "p")']],
  ],
  [
    "lock, a written key",
    'say encryptText("x", password: false, publicKey: "age1nothing", timeLock: false)\nexit',
    [["TSV043", '"age1nothing"']],
  ],
  ["fixed", 'say escapeMarkup("a", "b")\nexit', [["TSV020", 'escapeMarkup("a", "b")']]],
  ["clock", "say getTime(x: 1)\nexit", [["TSV022", "x"]]],
  ["date method", 'say toDate("2026-10-04").toISO(1)\nexit', [["TSV020", "toISO"]]],
  ["list function", "say sum([1], [2])\nexit", [["TSV020", "sum([1], [2])"]]],
  ["min without any argument", "say min()\nexit", [["TSV020", "min()"]]],
  ["a global's start value", "global g = script()\nexit", [["TSV020", "script()"]]],
  ["a function never called", "function f {\n    say getDate(1)\n}\nexit", [["TSV020", "1"]]],
];

for (const [rule, source, expected] of ROWS)
  test(`a call V30 calls wrong by its shape is its error ahead of the screen: ${rule}`, () => {
    assert.deepEqual(errors(source), expected);
  });

test("a call in a second file gets its error in that file", () => {
  const result = compileProject([
    { path: "main.tease", source: 'goto "next.tease"\n' },
    { path: "next.tease", source: "say getDate(1)\nexit\n" },
  ]);
  assert.deepEqual(
    result.diagnostics.map((diagnostic) => [diagnostic.code, diagnostic.path]),
    [["TSV020", "next.tease"]],
  );
});

// (a name a callee that takes arguments does not take is the screen's, whatever the name: a positional parameter's,
// #6566, V30's `p` beside the table's `percentage`, or another, #6562; `min` and `max` of one list are a valid call
// whose shape needs the argument's type)
for (const source of [
  "say toDateTime(getDate(), time: getTime())\nexit",
  "say randomInteger(range: 1..=3)\nexit",
  "say percentile([10, 20, 30], p: 50)\nexit",
  "say round(2.5, places: 1)\nexit",
  "let xs = [3, 1]\nsay min(xs)\nexit",
])
  test(`a call the screen keeps gets no shape error: ${source.split("\n").at(-2)}`, () => {
    assert.deepEqual(
      errors(source).filter(([code]) => code === "TSV020" || code === "TSV022"),
      [],
    );
  });
