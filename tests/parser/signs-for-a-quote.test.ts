import assert from "node:assert/strict";
import test from "node:test";

import { compileSource } from "../../src/compiler.js";

/** The sentence at the first `TSL003` of `line`, with `n` declared above it and a right line below. */
function saidOf(line: string): string {
  const { diagnostics } = compileSource(`let n = "Bo"\n${line}\nsay "b"\nexit`);
  return diagnostics.find(({ code }) => code === "TSL003")?.message ?? "";
}

const CURLY = `A '”' does not close a text. If one was meant to close this text, write one '"' in place of all that was to close it, and keep what the text shows. If not, write '"' where the text ends, or put a text of several lines between '"""' and '"""'.`;
const NO_SIGN = `A text between '"' and '"' stands on one line. Put a text of several lines between '"""' and '"""', or write its closing '"' on the line where it begins.`;

test("a sign that may stand for the closing quote is named wherever it stands, with what to write if it does not", () => {
  const cases = [
    ['say "Kneel”, 2 s', CURLY],
    ['say "She said “yes” to you', CURLY],
    ['say "She said “yes”', CURLY],
    ['say "Hi ${n}”, 2 s', CURLY],
    [
      'showImage "images\\" + n',
      `A '\\"' does not close a text. If one was meant to close this text, write one '"' in place of all that was to close it, and keep what the text shows, each backslash as '\\\\'. If not, write '"' where the text ends, or put a text of several lines between '"""' and '"""'.`,
    ],
  ] as const;
  for (const [line, sentence] of cases) assert.equal(saidOf(line), sentence, line);
  assert.match(saidOf('say "She said \\"yes\\", kneel”, 2 s'), /^A '\\"' or '”' does not close/u);
  assert.match(saidOf("say \"Kneel', 2 s"), /^A ''' does not close/u);
});

test("a sign that cannot stand for the closing quote is not named", () => {
  for (const line of [
    "say \"Don't stop, 2 s",
    "say \"${n}'s bowl, 2 s",
    'say "She said “yes to you',
    'say "One\\nTwo\\\\three',
    // The sign stands in the value, whose own text is closed.
    'say "Hi ${n + "a\\"b"}, 2 s',
    // A text in backticks goes on to the end of the file, over the signs of every line.
    "say `Kneel”, 2 s",
  ])
    assert.equal(saidOf(line), NO_SIGN, line);
});

test("a quote that may not be the wrong one names the sign in a text before it", () => {
  const rest = `the '"' that is missing earlier on the line, where a text begins or ends, or leave this one out. A '"' inside a text is written '\\"'.`;
  const cases = [
    [
      'let xs = ["hall”, "cellar"]',
      `This '"' has no partner on its line. A '”' does not close a text. If one was meant to close a text, write one '"' in place of all that was to close it, and keep what the text shows. If not, write ${rest}`,
    ],
    ['let xs = ["hall, "cellar"]', `This '"' has no partner on its line. Write ${rest}`],
    [
      'let xs = ["hall”, ""]',
      `Check the quotes on this line. A '”' does not close a text. If one was meant to close a text, write one '"' in place of all that was to close it, and keep what the text shows. A text begins and ends with one '"' or with '"""', and '\\"' shows a '"' inside a text.`,
    ],
  ] as const;
  for (const [line, sentence] of cases) assert.equal(saidOf(line), sentence, line);
});
