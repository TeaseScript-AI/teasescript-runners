/*
 * Two errors whose advice says how to get to what was meant (#8079): a `$` where no group can be meant, and a date and
 * time moved by calendar units and hours together.
 */

import assert from "node:assert/strict";
import baseTest from "node:test";

import { compileSource } from "../../src/compiler.js";
import { skipping } from "../helpers/core-refusals.js";
import { playValid } from "../helpers/runtime/emitted-play.js";

const test = skipping(baseTest, import.meta.url);

/** The messages of `source` and an `exit`. */
function messages(source: string): string[] {
  return compileSource(`${source}\nexit`).diagnostics.map(({ message }) => message);
}

test("a replacement that names what no group can be called is told only to write '$$'", () => {
  const message = (name: string) =>
    `'$<${name}>' in the replacement refers to a group named '${name}', but the name of a group has only unaccented letters, digits, and '_'. Write '$$' for each '$' that is text.`;
  for (const name of ["5 euro", "save $1", "a-b", "é", ""])
    assert.deepEqual(messages(`say "ab".replace(/a/, "$<${name}>")`), [message(name)], name);
  assert.deepEqual(playValid('say "ab".replace(/(a)/, "$$<save $$1>")\nexit').said, [
    "$<save $1>b",
  ]);
});

test("a date and time moved by calendar units and hours together is told a way that works, also at runtime", () => {
  const message =
    "A date and time moves only by calendar units, not by 1 calendar day 2 hours. Apply 1 calendar day first, call .toAbsoluteDateTime() on the result, and apply 2 hours to that. To get a date and time back, call .toDateTime() on the end result.";
  const start = 'let t = toDateTime("2026-10-04T12:00")\n';
  assert.deepEqual(messages(`${start}let u = t + (1 calendar day + 2 h)`), [message]);
  const stopped = playValid(
    `${start}for d in [1 calendar day, 1 calendar day + 2 h] { say (t + d).toISO() }\nexit`,
    { warnings: ["TSV043"] },
  );
  assert.deepEqual(stopped.said, ["2026-10-05T12:00"]);
  assert.equal(stopped.failure?.code, "TSR009");
  assert.equal(stopped.failure.message, message);
  assert.deepEqual(
    playValid(
      `${start}say ((t + 1 calendar day).toAbsoluteDateTime() + 2 h).toDateTime().toISO()\nexit`,
      { warnings: ["TSV043"] }, // #6425
    ).said,
    ["2026-10-05T14:00"],
  );
});
