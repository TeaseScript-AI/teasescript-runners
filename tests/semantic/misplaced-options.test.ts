import assert from "node:assert/strict";
import baseTest from "node:test";

import { compileSource } from "../../src/compiler.js";
import { skipping } from "../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

/** The messages of `source` and an `exit`, each with its code. */
function messages(source: string): string[] {
  return compileSource(`${source}\nexit`).diagnostics.map((one) => `${one.code} ${one.message}`);
}

// #7879: advice that led to a second error when it was followed.
test("toDateTime names default: only for a null written as its second value", () => {
  const first = "TSV043 toDateTime(date, time) needs a date first, not text (string).";
  const second = "TSV043 toDateTime(date, time) needs a time second, not";
  assert.deepEqual(messages('let d = toDateTime("2026-01-01T10:00", null)'), [
    first,
    `${second} null. toDateTime(value) converts one value, and its named argument 'default:' takes the result for a value that does not convert.`,
  ]);
  // The first error does not know that the variable holds null, so neither speaks of a default.
  assert.deepEqual(messages('let t: time? = null\nlet d = toDateTime("2026-01-01", t)'), [
    `${first} Convert the text first with toDate(...).`,
    `${second} null.`,
  ]);
  assert.deepEqual(messages('let d = toDateTime("2026-01-01", "10:00")'), [
    `${first} Convert the text first with toDate(...).`,
    `${second} text (string). Convert the text first with toTime(...).`,
  ]);
});

test("random with names says once what else gives a random value", () => {
  const more =
    "'random()' gives a number from 0 up to, but not including, 1. 'randomInteger(1..=6)' gives a whole number from 1 through 6. '.random()' after a non-empty list gives one of its elements.";
  assert.deepEqual(messages("let x = random(min: 1, max: 6)"), [
    `TSV022 random() takes no arguments. Remove 'min:'. ${more}`,
    "TSV022 random() takes no arguments. Remove 'max:'.",
  ]);
  assert.deepEqual(messages("let x = random(1, max: 6)"), [
    "TSV022 random() takes no arguments. Remove 'max:'.",
    `TSV020 random() takes no arguments, received 1. ${more}`,
  ]);
});

test("toRegex with flags as a second value says where a flag goes", () => {
  assert.deepEqual(messages('let r = toRegex("yes", "i")'), [
    `TSV020 toRegex() takes 1 argument (text) and a 'default:', received 2. The named argument 'default:' takes the result for text that is not a valid regex. A flag, 'i', 'm', or 's', goes at the start of the text, as in 'toRegex("(?i)yes", default: null)'.`,
  ]);
});
