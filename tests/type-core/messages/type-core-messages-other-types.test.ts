// What a creator reads where text or a number stands beside a value of another type, or where a 'for' loop expects a
// collection: the way to what was meant, true of every value the types admit (#8114).

import assert from "node:assert/strict";
import test from "node:test";
import { main, reported } from "../../helpers/type-core/type-core-messages-setup.js";

/** Checks the end of each script's one message, after its first sentence. */
function check(rows: readonly (readonly [source: string, code: string, fix: string])[]): void {
  for (const [source, code, fix] of rows) {
    const found = reported(main(`${source}\nexit`));
    assert.deepEqual(
      found.map((each) => [each.error, each.code, each.message.replace(/^.*?\.(?= |$) ?/, "")]),
      [[true, code, fix]],
      source,
    );
  }
}

const CONVERTED =
  "ask with askInteger or askNumber if the text is an answer, or convert the text, with a default for text that is not " +
  "a number, as in 'let amount = toNumber(text, default: 0)', or with toInteger for a whole number.";

test("a sum of a text and a number names the way to a sum, and a text written in place only the join", () => {
  const joined = "ut the value in the text as '${1}' instead.";
  check([
    [
      'say askText("How many?") + 1',
      "TSV043",
      "The answer of askText is text. To add numbers, ask with askInteger or askNumber instead. To join text, p" +
        joined,
    ],
    [
      'let n = askText("How many?")\nsay n + 1',
      "TSV043",
      `To add numbers, ${CONVERTED} To join text, p${joined}`,
    ],
    [
      'say askPassword("Pin?") + 1',
      "TSV043",
      "The answer of askPassword is text. To add numbers, ask with askInteger or askNumber instead. To join text, p" +
        joined,
    ],
    [
      'say (askChoice "1", "2") + 1',
      "TSV043",
      "To add numbers, convert the text, with a default for text that is not a number, as in " +
        "'let amount = toNumber(text, default: 0)', or with toInteger for a whole number. " +
        `To join text, p${joined}`,
    ],
    ['say "Score: " + 1', "TSV043", `P${joined}`],
    [
      'let n = askText "How many?" + 1',
      "TSV043",
      "An ask without parentheses takes the '+' into its question. To add to the answer, put the ask in parentheses, " +
        "as in '(askInteger \"How many?\") + 1'. To join text, put the value in the text, as in 'askText \"Round ${turn}\"'.",
    ],
    ['let n = askText("Name?")\nsay n + ": " + 1', "TSV043", `P${joined}`],
    ['let n = askBoolean "Round " + 1', "TSV043", "Put the value in the text instead."],
    [
      'let n = askInteger "How many?", hint: "At most " + 5',
      "TSV043",
      "Put the value in the text instead.",
    ],
    [
      'let question = "How many?"\nlet n = askInteger question + 1, prefill: 3',
      "TSV043",
      "Put the value in the text instead.",
    ],
    [
      'let n = askText("Name?")\nsay n + 5 s',
      "TSV043",
      "Put the value in the text as '${5 s}' instead.",
    ],
  ]);
});

test("a comparison of two types names the ask, the conversion or the unit that makes them one", () => {
  const time = "Write a time with the toTime function, as in 'toTime(\"18:30\")'";
  check([
    [
      'if askText("Age?") > 18 { say "old" }',
      "TSV043",
      "The answer of askText is text. To compare numbers, ask with askInteger or askNumber instead.",
    ],
    [
      'if askText("Age?", prefill: "18") > 17 { say "old" }',
      "TSV043",
      "The answer of askText is text. To compare numbers, ask with askInteger or askNumber instead, with a prefill that " +
        "the new ask accepts as an answer.",
    ],
    [
      'let n = askText("Age?")\nif 18 <= n { say "old" }',
      "TSV043",
      `To compare numbers, ${CONVERTED}`,
    ],
    [
      'let n = askInteger("Age?")\nif n > "-5" { say "old" }',
      "TSV043",
      "To compare numbers, write the number without quotes, as in 'count > 18'.",
    ],
    ['let n = askInteger("Age?")\nif n > "old" { say "old" }', "TSV043", ""],
    ['if getTime() > "22:00" { say "late" }', "TSV043", `${time}.`],
    ['if getTime() > 22 { say "late" }', "TSV043", `${time}.`],
    [
      'if getDate() > 2026 { say "late" }',
      "TSV043",
      "Write a date with the toDate function, as in 'toDate(\"2026-12-31\")', or compare the 'year', 'month' or 'day' " +
        "property of a date.",
    ],
    [
      'if getTime() > askText("When?") { say "late" }',
      "TSV043",
      "The answer of askText is text. To compare times, ask with askTime instead.",
    ],
    [
      'let when = askText("When?")\nif getAbsoluteDateTime() > when { say "late" }',
      "TSV043",
      "To compare absolute dates and times, convert the text, with a default for text that is not an absolute date and " +
        "time, as in 'let moment = toAbsoluteDateTime(text, default: toAbsoluteDateTime(\"2026-12-31T18:30:00Z\"))'.",
    ],
    [
      'if getDate() - toDate("2026-12-01") > 3 { say "long" }',
      "TSV043",
      "A whole number counts as calendar time only with a unit after it, as in '3 calendar days' or " +
        "'(3 + 4) calendar days'. Compare days with days, and months with months.",
    ],
    [
      'let a = 90 deg\nif a > 45 { say "wide" }',
      "TSV043",
      "A number counts as an angle only with a unit after it, as in '90 deg' or '(45 + 45) deg'.",
    ],
  ]);
});

test("a comparison in an ask's question names the parentheses where the ask took it, else no way on", () => {
  const took = (operator: string): string =>
    `An ask without parentheses takes the '${operator}' into its question. To compare the answer, put the ask in ` +
    `parentheses, as in '(askInteger "Age?") ${operator} 18'.`;
  const named = 'let name = "Bo"\n';
  check([
    [`${named}let old = askInteger "Your age, \${name}?" > 18`, "TSV043", took(">")],
    ['let later = askDate "When?" >= getDate()', "TSV043", took(">=")],
    [`${named}let old = askInteger("Your age, \${name}?" > 18)`, "TSV043", ""],
    [`${named}let sure = askBoolean "Sure, \${name}?" > 1`, "TSV043", ""],
    [`${named}let old = askInteger "Age?", hint: name > 18`, "TSV043", ""],
  ]);
  // (an operation in another ask or a block within the question is no part of it, and a question may have its name)
  const holding = (inner: string): string =>
    `let n = askText("Level?")\nlet ok = askBoolean("Keep \${${inner}}?")`;
  const compared = `To compare numbers, ${CONVERTED}`;
  const added = `To add numbers, ${CONVERTED} To join text, put the value in the text as '\${1}' instead.`;
  const timer = "(timer async 5 s { if n > 1 { exit } }).remaining";
  const form = `askForm("Next?", fields: { a: 1 }, timeout: ${timer}, onTimeout: "submit").a`;
  const title = 'let title = "Round "\n';
  check([
    [holding(form), "TSV043", compared],
    [holding(timer), "TSV043", compared],
    [holding('askImage("Photo?", allowSkip: n > 1)'), "TSV043", compared],
    [holding('askText("Next?", hint: "${n + 1}")'), "TSV043", added],
    [
      `${title}let ok = askBoolean(message: title + 1)`,
      "TSV043",
      "Put the value in the text instead.",
    ],
    [`${title}let pic = askImage(title + 1)`, "TSV043", "Put the value in the text instead."],
  ]);
});

test("a 'for' loop over an ask, a joined text or a collection's positions names what it can go through", () => {
  const split = (text: string): string =>
    `To go through a text, split it: '${text}.split("")' gives its characters, and '${text}.split(",")' the parts between commas.`;
  const list = 'let names = ["Ada"]\n';
  check([
    ['for c in askText("Name?") { say c }', "TSV012", split("names")],
    ['for c in askText "Name?" { say c }', "TSV012", split('(askText "Names?")')],
    ['for c in "a" + "b" { say c }', "TSV012", split("(first + last)")],
    [
      `${list}for i, name in names { say name }`,
      "TSV012",
      "To go through a list with its positions, write a range, as in 'for i in 0..names.length', and read each " +
        "element as 'names[i]'. Keep the list unchanged during the loop.",
    ],
    [
      'for i, name in set["Ada"] { say name }',
      "TSV012",
      "A set has no positions, so go through a set with one variable, as in 'for name in names'.",
    ],
    [
      "for i, n in 1..5 { say n }",
      "TSV012",
      "Go through a range with one variable, as in 'for i in 1..5'.",
    ],
  ]);
});
