import assert from "node:assert/strict";
import test from "node:test";

import { started } from "./interaction-play.js";

// What a creator reads when a form is wrong as it opens (#8114). Each `type:` is in a variable, since the compiler does
// not play a descriptor with a type it does not know, nor a start that does not fit one it does.

/** Why the form of `fields` and the options after them stops the script, with `prefix` before it. */
async function stopped(form: string, prefix = ""): Promise<string | undefined> {
  const { session } = await started(`${prefix}\nlet answers = askForm fields: ${form}\nexit`);
  return session.view().failure?.message;
}

test("a field's type that is none names the one that was meant, and them all where none is clearly meant", async () => {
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
    [
      '{ n: { type: "integer", options: [1, 2] } }',
      "askForm field 'n': options: is for a toggle or a cycle, not an integer field.",
    ],
    [
      '{ on: false }, submit: { text: "Go", colour: "red" }',
      "askForm submit: takes text or a button object { text, background? }, which has no property 'colour'.",
    ],
  ] as const)
    assert.equal(await stopped(form, prefix), message, form);
});
