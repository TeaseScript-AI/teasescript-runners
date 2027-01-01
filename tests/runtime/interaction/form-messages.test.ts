import assert from "node:assert/strict";
import test from "node:test";

import { started } from "./interaction-play.js";

// What a creator reads when a form is wrong as it opens (#8114). A `type:` is in a variable
// where the compiler would not play it written in place: one it does not know, or one that the start does not fit.

/** Why the form of `fields` and the options after them stops the script, with `prefix` before it. */
async function stopped(form: string, prefix = ""): Promise<string | undefined> {
  const { session } = await started(`${prefix}\nlet answers = askForm fields: ${form}\nexit`);
  return session.view().failure?.message;
}

test("a field's type that is none names the one its word is near, and them all where none is near or the field does not fit it", async () => {
  const all = "'boolean', 'cycle', 'integer', 'number', 'text', 'date', 'time', 'datetime'";
  for (const [written, use] of [
    ["int", "'integer'"],
    ["intger", "'integer'"],
    ["Bool", "'boolean'"],
    ["string", "'text'"],
    // The start of two types: one slip from one of them, and one of them but for its capital.
    ["dat", "'date'"],
    ["Date", "'date'"],
    ["boleen", "'boolean'"],
    // Two slips from 'time' in four letters: another word.
    ["line", all],
  ] as const)
    assert.equal(
      await stopped("{ on: false, n: { type: t } }", `let t = "${written}"`),
      `askForm field 'n': unknown type '${written}' (use ${use}).`,
    );
  // The near type would stop the form again: a list of options is a cycle's, and this start a datetime's.
  for (const [written, rest] of [
    ["int", "options: [1, 2], value: 1"],
    ["dat", 'value: toDateTime("2026-12-27T14:00")'],
  ])
    assert.equal(
      await stopped(`{ n: { type: t, ${rest} } }`, `let t = "${written}"`),
      `askForm field 'n': unknown type '${written}' (use ${all}).`,
    );
  assert.equal(
    await stopped("{ n: { type: t } }", 'let t = "x".repeat(3000)'),
    `askForm field 'n': unknown type '${"x".repeat(1024)}…' (use ${all}).`,
  );
});

test("a form that cannot open says what was written and what fits there", async () => {
  for (const [form, message, prefix] of [
    [
      '{ on: false }, timeout: 5 s, onTimeout: "cancle"',
      'askForm onTimeout: takes "submit" or "cancel", but this is text (string) "cancle".',
    ],
    [
      "{ on: false }, timeout: 5 s",
      'askForm onTimeout: takes "submit" or "cancel", and timeout: needs it.',
    ],
    [
      '{ level: { options: [{ text: "Low", value: 1 }, { text: "High", value: 2 }], value: "Low" } }',
      `askForm field 'level': its value is "Low", which is not one of its options: 1, 2. 'value:' gives an option's value, not its text.`,
    ],
    [
      "{ level: { options: many, value: 0 } }",
      "askForm field 'level': its value is 0, which is not one of its options: 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, and 2 more.",
      "let many = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]",
    ],
    [
      "{ level: { options: set[] } }",
      "askForm field 'level': options: must be a list or a set with at least one option, not an empty set.",
    ],
    [
      '{ share: { value: false, options: [{ text: "No", value: false }, { text: "Later", value: null }] } }',
      `askForm field 'share': a toggle's options are one with value: false and one with value: true. For a field that shows one of its options, write type: "cycle".`,
    ],
    [
      '{ n: { type: t, value: "5" } }',
      `askForm field 'n': an integer field cannot start as text (string) "5". Convert the text with the toInteger function.`,
      'let t = "integer"',
    ],
    [
      '{ n: { type: t, value: "five" } }',
      `askForm field 'n': an integer field cannot start as text (string) "five".`,
      'let t = "integer"',
    ],
    [
      "{ n: { type: t, value: 5.5 } }",
      "askForm field 'n': an integer field cannot start as 5.5. Round the number with the floor, round or ceil function.",
      'let t = "integer"',
    ],
    // `toDate` takes no spaces around its text, unlike a typed answer.
    [
      '{ day: { type: t, value: " 2026-10-05" } }',
      `askForm field 'day': a date field cannot start as text (string) " 2026-10-05".`,
      'let t = "date"',
    ],
    [
      '{ day: { options: [toDate("2026-10-05")], value: toDate("2026-10-07") } }',
      "askForm field 'day': its value is 2026-10-07, which is not one of its options: 2026-10-05.",
    ],
    [
      '{ day: { type: t, value: "2026-10-05" } }',
      `askForm field 'day': a date field cannot start as text (string) "2026-10-05". Convert the text with the toDate function.`,
      'let t = "date"',
    ],
    // Rounding or converting gives no number the bounds take, or not each way to round does.
    [
      '{ n: { type: t, value: "0.4", min: 1 } }',
      `askForm field 'n': an integer field cannot start as text (string) "0.4". It takes a whole number of at least 1.`,
      'let t = "integer"',
    ],
    [
      '{ n: { type: t, value: "11", min: 1, max: 10 } }',
      `askForm field 'n': a number field cannot start as text (string) "11". It takes a number from 1 to 10.`,
      'let t = "number"',
    ],
    [
      '{ n: { type: t, value: "5", min: 1, max: 10 } }',
      `askForm field 'n': an integer field cannot start as text (string) "5". Convert the text with the toInteger function.`,
      'let t = "integer"',
    ],
    // Within the bounds, but too large for a whole number.
    [
      "{ n: { type: t, value: big, min: 0 } }",
      "askForm field 'n': an integer field cannot start as 100000000000000000000. It takes a whole number from -9007199254740991 through 9007199254740991.",
      'let t = "integer"\nlet big = 100000000000000000000.0',
    ],
    [
      "{ lead: { options: [1 h], value: lead } }",
      "askForm field 'lead': its value is 1 hour (calendar duration), which is not one of its options: 1 hour.",
      "let lead = 0 calendar days + 1 h",
    ],
    [
      '{ n: { type: "integer", options: [1, 2] } }',
      "askForm field 'n': options: is for a toggle or a cycle, not an integer field.",
    ],
    [
      "{ on: false }, submit: go",
      "askForm submit: A button object can only have 'text' and 'background', but this one has 'colour'. Did you mean 'background'?",
      'let go = { text: "Go", colour: "red" }',
    ],
    [
      "{ on: false }, cancel: back",
      'askForm cancel: A button background must be an opaque CSS colour, such as "#336699", but this is text (string) "blu".',
      'let back = { text: "Back", background: "blu" }',
    ],
    [
      "{ speed: menu }",
      "askForm field 'speed' was checked to answer a whole number (integer), but it can answer null. Write its options in the form, or in a variable that the Tease does not change, so the compiler sees what they give.",
      'let menu = [{ text: "Slow", value: 1 }, { text: "You decide", value: null }]\nmenu[0].text = "Slowly"',
    ],
  ] as const)
    assert.equal(await stopped(form, prefix), message, form);
});
