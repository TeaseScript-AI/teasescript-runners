// What a creator reads where a value lacks a member or an operator's side: a sentence true of every type it names, and
// the way to what was meant (#8079).

import assert from "node:assert/strict";
import test from "node:test";
import { main, reported } from "../../helpers/type-core/type-core-messages-setup.js";

/** Checks each script's one diagnostic: `E` or `W`, its code, the text it stands at, and its message. */
function check(rows: readonly (readonly [source: string, expected: string])[]): void {
  for (const [source, expected] of rows)
    assert.deepEqual(
      reported(main(`${source}\nexit`)).map(
        ({ error, code, site, message }) => `${error ? "E" : "W"} ${code} '${site}': ${message}`,
      ),
      [expected],
      source,
    );
}

test("a store into a property that can only be read says so, and names the way to a changed value (#4415, #6410)", () => {
  const row = (
    start: string,
    type: string,
    place: string,
    fix: string,
  ): readonly [string, string] => [
    `let x = ${start}\nx.${place} = 1`,
    `E TSV043 'x.${place}': ${type} has no property '${place}' that can be set, so 'x.${place}' cannot be set. ${fix}`,
  ];
  check([
    row(
      'set["a"]',
      "A set",
      "length",
      "The length follows the elements: add or remove elements instead, or call the clear method to remove all of them.",
    ),
    row('set["a"]', "A set", "first", "To change the set, use the add and remove methods."),
    row(
      'dict{ "a": 1 }',
      "A dict",
      "length",
      "To store a value by its key, write the key in brackets. To empty the dict, call the clear method.",
    ),
    row(
      'toDate("2026-10-04")',
      "A date",
      "year",
      "Make a new date instead: write it out, as in 'toDate(\"2026-12-31\")', or move a date by calendar units, as in " +
        "'getDate() + 1 calendar year'.",
    ),
    row('toTime("10:00")', "A time", "hour", "Make a new time instead, as in 'toTime(\"18:30\")'."),
    row(
      "getDateTime()",
      "A date and time",
      "hour",
      'Make a new date and time instead, as in \'toDateTime(toDate("2026-12-31"), toTime("18:30"))\'.',
    ),
    row(
      "2 calendar days",
      "A calendar duration",
      "days",
      "Make a new calendar duration instead, as in '2 calendar days'.",
    ),
    // (a property of the name of an internal step, which a list does not have)
    [
      "let x = [1]\nx.index = 1",
      "E TSV043 'x.index': A list has no property 'index', so 'x.index' cannot be used.",
    ],
  ]);
});

test("an index into a set does not say that the set has no elements (#7879)", () => {
  const none = "A set has no numbered elements, so 'x[0]' cannot be used.";
  check([
    [
      'let x = set["a"]\nlet y = x[0]',
      `E TSV043 'x[0]': ${none} To read an element by its number, copy 'x' into a list with the toList method first. ` +
        "To check whether the set holds a value, use the contains method.",
    ],
    [
      'let x = set["a"]\nx[0] = "b"',
      `E TSV043 'x[0]': ${none} To change the set, use the add and remove methods.`,
    ],
  ]);
});

test("a method a duration or a regex lacks points to the form that works", () => {
  check([
    [
      "let x = 90 s\nsay x.toMilliseconds()",
      "E TSV043 'x.toMilliseconds()': A duration has no method 'toMilliseconds', so 'x.toMilliseconds()' cannot be " +
        "used. Divide 'x' by a unit, as in 'x / 1 millisecond'.",
    ],
    // (a comment the division would drop)
    [
      "let x = 90 s\nsay x.toMilliseconds /* exact */ ()",
      "E TSV043 'x.toMilliseconds /* exact */ ()': A duration has no method 'toMilliseconds', so " +
        "'x.toMilliseconds /* exact */ ()' cannot be used. Divide the duration by a unit of time, such as '1 millisecond'.",
    ],
    [
      'let x = /a/\nsay x.contains("a")',
      "E TSV043 'x.contains(\"a\")': A regex has no method 'contains'. Call a method of the text with the regex " +
        "instead, such as text.contains(regex) or text.matches(regex).",
    ],
    // (a text method that takes no regex)
    [
      "let x = /a/\nsay x.uppercase()",
      "E TSV043 'x.uppercase()': A regex has no method 'uppercase', so 'x.uppercase()' cannot be used. Convert the " +
        "value to text first with the toString function.",
    ],
  ]);
});

test("a number beside a duration has the code TSV035 and says which number has a unit and what a unit does (#6850)", () => {
  const time = "A number counts as a time only with a unit after it, as in '5 s' or '(5 + 10) s'.";
  const after = "a duration and a whole number (integer)";
  const before = "a whole number (integer) and a duration";
  const row = (
    source: string,
    site: string,
    combined: string,
    owner = "",
  ): readonly [string, string] => [source, `E TSV035 '${site}': ${combined}. ${owner}${time}`];
  check([
    row(
      "let n = 5\nwait 15 + n s",
      "15 + n s",
      `'+' cannot combine ${before}`,
      "The unit 's' belongs to 'n' alone. ",
    ),
    row("let x = 10 s\nsay x > 5", "x > 5", `'>' cannot combine ${after}`),
    // (no sum here could be meant for the unit)
    row("let n = 5\nwait 1 min - n", "1 min - n", `'-' cannot combine ${after}`),
  ]);
  // (a warning keeps its code)
  const warned = reported(main("function f(n: number | duration) {\n  say 1 s + n\n}\nexit"));
  assert.deepEqual(
    warned.map(({ error, code }) => [error, code]),
    [[false, "TSV043"]],
  );
});

test("text joined with a list names the join of its elements, and a new list where the text fits in it (#7879)", () => {
  const row = (
    list: string,
    fix: string,
    line = 'say "a" + x',
    site = '"a" + x',
  ): readonly [string, string] => [
    `let x = ${list}\n${line}`,
    `E TSV043 '${site}': '+' cannot combine text (string) and a list. ${fix}`,
  ];
  const joined = "To put every element in the text, write 'x.join(\", \")' instead of 'x'.";
  check([
    row(
      '["b"]',
      `${joined} For a new list that starts with the text, write '["a"]' instead of '"a"'.`,
    ),
    row("[1]", joined),
    // (a list of texts and numbers: the join alone)
    [
      'let x: list[string | integer] = ["b", 1]\nsay "a" + x',
      `E TSV043 '"a" + x': '+' cannot combine text (string) and a list. ${joined}`,
    ],
    // (a selection that may give another list when it is read)
    row(
      '[["b"]]',
      "To put every element in the text, join the elements with the list's join method first. For a new list that " +
        "starts with the text, write '[\"a\"]' instead of '\"a\"'.",
      'say "a" + x.random()',
      '"a" + x.random()',
    ),
    row(
      "[[1]]",
      "The join method joins only elements that can be shown as text, so select an element or a property first.",
    ),
    [
      'function f(x: list) {\n  say "a" + x\n}\nf([[1]])',
      "E TSV043 '\"a\" + x': '+' cannot combine text (string) and a list. If every element can be shown as text, use " +
        "the list's join method. Otherwise, select an element or a property first.",
    ],
    row(
      '["b"]',
      "To put every element in the text, join the elements with the list's join method first.",
      'wait "a" + x',
    ),
  ]);
});
