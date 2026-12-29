import assert from "node:assert/strict";
import test from "node:test";

import { compileSource } from "../../src/compiler.js";

// What a creator reads at a `*/` outside a comment (#7875 box 7) and at a range with three dots that compiles in no
// reading (box 9). Each error is given as its place, as `line:column` of its start, its code and its message.

const commentEnd = (place: string) =>
  `${place} TSL009 No comment is open here: a comment starts with '/*' outside a text and ends at the first '*/' after ` +
  "it. If one '*/' is too many, remove it: an earlier one if the comment goes on up to here, otherwise this one.";
const rangeDots = (place: string) =>
  `${place} TSP012 A range has exactly two dots, as in '1..3', which ends before 3, or '1..=3', which includes 3. Dots ` +
  `that belong to a text stand between its double quotes and outside any '\${name}', as in ` +
  `'say "Well... hello \${name}..."'.`;

function errors(source: string): string[] {
  return compileSource(source).diagnostics.map(
    ({ code, message, span: { start } }) =>
      `${start.line + 1}:${start.column + 1} ${code} ${message}`,
  );
}

test("a comment's end where no comment is open is one error", () => {
  for (const [source, place] of [
    ['/* old part\n/* note */\nsay "x"\n*/\nsay "y"\nexit', "4:2"],
    ["/* a /* b */ c */\nexit", "1:17"],
    ['say "x" */ say "y"\nexit', "1:10"],
    ['if true {\n  say "x"\n} */\nexit', "3:4"],
    // The '/' stands on the line above, in a text of several lines.
    ['say """${4 / 2}\n""" */\nexit', "2:6"],
  ] as const)
    assert.deepEqual(errors(source), [commentEnd(place)], source);
  // This script is read once more with each text ended at its line, and both readings have the sign.
  assert.ok(errors('say "x\n*/\nexit').includes(commentEnd("2:2")));
});

test("other mistakes beside a comment's end are still reported", () => {
  const [first, ...others] = errors("let x = */\nlet = 5\nexit");
  assert.equal(first, commentEnd("1:10"));
  assert.deepEqual(
    others.map((error) => error.split(" ", 2).join(" ")),
    ["1:9 TSP012", "2:5 TSP013"],
  );
});

test("either sign behind a '/' on its line may belong to a regex, and keeps its message", () => {
  const [commentEndError] = errors('let s = replace("aab" /ab*/, "c")\nexit');
  assert.match(commentEndError!, /^1:27 TSL009 This regex has no closing '\/'/u);
  const [dotsError] = errors('let s = replace("aab" /a...b/, "c")\nexit');
  assert.equal(dotsError, "1:27 TSP012 Expected an expression after the range operator.");
});

test("three dots or more name the two forms of a range, also in a text without quotes", () => {
  for (const [source, place] of [
    ["for i in 2...=4 { say i }\nexit", "1:13"],
    ["let a = 1\nlet b = 3\nfor i in a...b { say i }\nexit", "3:13"],
    ["for i in 1 .... 3 { say i }\nexit", "1:14"],
    ["say Well...you know\nexit", "1:11"],
    ['say "Hm"...\nexit', "1:11"],
    ['let name = "Bo"\nsay "Well ${name...}"\nexit', "2:19"],
  ] as const)
    assert.deepEqual(errors(source), [rangeDots(place)], source);
  const [first] = errors("let a = 1\nlet r = a.. .b\nexit");
  assert.equal(first, "2:13 TSP012 Expected an expression after the range operator.");
  // A word touches the text behind it, so this script is read once more, and the reading before gives the answer.
  assert.ok(errors('say b"a"\nlet r = 1...=3\nexit').includes(rangeDots("2:12")));
});

test("a regex that only a second reading finds may hold both signs", () => {
  for (const regex of ["/ab*/", "/a...b/i"])
    assert.notEqual(compileSource(`say prose ${regex}\nexit`).plan, null, regex);
});
