import assert from "node:assert/strict";
import baseTest from "node:test";

import { compileSource } from "../../src/compiler.js";
import { skipping } from "../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

// #7879: the option such a value was meant for is described, whatever the value and the place of the call, since neither
// is known to take the option.
test("a call with too many arguments says what else the function takes", () => {
  const decimals =
    "The named argument 'decimals:' takes the number of decimals to keep, a whole number of at least 0, and round() then gives a number that can have decimals.";
  const files =
    "The named argument 'files:' takes true or false (boolean): whether stored files are converted to or from data URLs.";
  for (const [source, message] of [
    ["let x = round(2.567, 2)", `round() takes 1 argument (value), received 2. ${decimals}`],
    [
      "repeat round(3.14, [1]) { say 1 }",
      `round() takes 1 argument (value), received 2. ${decimals}`,
    ],
    [
      'let x = toInteger("5", 0)',
      "toInteger() takes 1 argument (value), received 2. The named argument 'default:' takes the result for a value that does not convert.",
    ],
    [
      'let x = fromJson("[1]", null)',
      `fromJson() takes 1 argument (text) and a 'default:', received 2. The named argument 'default:' takes the result for text that is not valid JSON. ${files}`,
    ],
    ["let x = toJson([1], 2)", `toJson() takes 1 argument (value), received 2. ${files}`],
    [
      "let x = random(1, 6)",
      "random() takes no arguments, received 2. 'random()' gives a number from 0 up to, but not including, 1. 'randomInteger(1..=6)' gives a whole number from 1 through 6. '.random()' after a non-empty list gives one of its elements.",
    ],
    [
      "let x = randomInteger(1, 6)",
      "randomInteger() takes 1 argument (range), received 2. 'randomInteger(1..=6)' gives a whole number from 1 through 6.",
    ],
    // Without a value, an option is no help.
    ["let x = round()", "round() takes 1 argument (value), received 0."],
    ["let x = toInteger()", "toInteger() takes 1 argument (value), received 0."],
    ["let x = randomInteger()", "randomInteger() takes 1 argument (range), received 0."],
    ['let x = hashText("a", 1)', "hashText() takes 1 argument (text), received 2."],
    ['let x = escapeMarkup("a", "b")', "escapeMarkup() takes 1 argument (text), received 2."],
    // A date and a time are combined, not converted.
    [
      'let x = toDateTime("2026-01-01", "10:00", null)',
      "toDateTime() takes 1 argument (value) or 2 (date, time), received 3.",
    ],
  ])
    assert.deepEqual(
      compileSource(`${source}\nexit`).diagnostics.map((one) => [one.code, one.message]),
      [["TSV020", message]],
      source,
    );
});
