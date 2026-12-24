// What a creator reads about which value is wrong, which line decided its type, and where an ask ends: a sentence true
// of the value it names, and advice that the next compile takes (#8079).

import assert from "node:assert/strict";
import test from "node:test";
import { compileProject } from "../../../src/compiler.js";
import { main, reported } from "../../helpers/type-core/type-core-messages-setup.js";

/** Checks that the first diagnostic of each script holds its sentences. */
function check(rows: readonly (readonly [source: string, ...sentences: string[]])[]): void {
  for (const [source, ...sentences] of rows) {
    const message = reported(main(`${source}\nexit`))[0]?.message ?? "no diagnostic";
    for (const sentence of sentences)
      assert.ok(message.includes(sentence), `${source}\n${message}\nlacks: ${sentence}`);
  }
}

test("a fallback at a range's bound has its parentheses, and one for a draw leaves it a number (#7877)", () => {
  const last = 'let last: integer? = load("last", default: null)\n';
  const drawn =
    "or give a fallback with which the range still holds a number, as in 'randomInteger(1..=(sides otherwise 6))'.";
  check([
    [`${last}for n in 1..last { say n }`, "or give a fallback, as in '(last otherwise 0)'."],
    [`${last}for n in last..=3 { say n }`, "or give a fallback, as in '(last otherwise 0)'."],
    // (0 would leave the range without numbers, where the draw stops the script)
    [`${last}say randomInteger(1..=last)`, drawn],
    // (beside text, whose check the message shows, the fallback is in words)
    [
      'function go(last) { for n in 1..last { say n } }\ngo(3)\ngo(null)\ngo("x")',
      "or give a fallback of the same type with 'otherwise', in parentheses.",
    ],
    [`${last}repeat last { say "x" }`, "or give a fallback, as in 'last otherwise 0'."],
  ]);
});

test("a place that started without a type is named with its declaration's line (V30 §12, #6410)", () => {
  check([
    [
      'let winner = null\nwinner = "Ada"\nwinner = 7',
      "'winner', declared on line 1, holds text (string) or null since line 2, so",
    ],
    [
      'function add(names) {\nnames.add("Ada")\nnames.add(7)\n}\nadd([])',
      "'names', declared on line 1, holds texts (string[]) since line 2, so",
    ],
    // (also where a typed value decided the type)
    [
      'let first: string = "Ada"\nlet winner = null\nwinner = first\nwinner = 7',
      "'winner', declared on line 2, holds text (string) or null since line 3, so",
    ],
    // (its declaration decided the type, or is a property's object's)
    ['let winner = "Ada"\nwinner = 7', "'winner' holds text (string) since line 1, so"],
    [
      'let box = {name: null}\nbox.name = "Ada"\nbox.name = 7',
      "'box.name' holds text (string) or null since line 2, so",
    ],
  ]);
});

test("a line of another file is named with its file (V30 §12, #6410)", () => {
  const first = (globals: string, ...others: readonly string[]): string =>
    compileProject([
      {
        path: "main.tease",
        source: `${globals}\n${others.map((_, at) => `call "${at + 1}.tease"\n`).join("")}exit`,
      },
      ...others.map((source, at) => ({ path: `${at + 1}.tease`, source: `${source}\nend` })),
    ]).diagnostics[0]!.message;
  const starts = (message: string, start: string): void =>
    assert.ok(message.startsWith(start), message);
  starts(
    first("global score = null", "score = 1", 'say "b"\nscore = "many"'),
    "'score', declared on line 1 of main.tease, holds a whole number (integer) or null since line 1 of 1.tease, so",
  );
  starts(
    first('global name: string = "Ada"', "let winner = name\nwinner = 7"),
    "'winner' holds text (string) because it is a copy of 'name', declared 'string' on line 1 of main.tease, so",
  );
  starts(
    first("global state = { a: 1 }", 'say "b"\nstate.m = 1'),
    "This object has no property 'm', so 'state.m' on line 2 of 1.tease cannot set 'm'.",
  );
});

test("an ask without parentheses in a condition is said to end only with its expression (V30 §20, #3907)", () => {
  const took = (part: string, example: string | null): string =>
    `An ask without parentheses takes the rest of the expression, so '${part}' is part of it. ` +
    `Put the ask in parentheses${example === null ? "" : `, as in '${example}'`}.`;
  const compared = `(askText "Name?") == "Ada"`;
  const chosen = `(askChoice "Yes", "No") == "Yes"`;
  const plain = "Compare it instead, with the ask in parentheses.";
  const alone = (example: string): string =>
    `Compare it instead, with the ask in parentheses, as in '${example}'.`;
  check([
    [`if askText "Word?" == "x" { say "y" }`, took(`"Word?" == "x"`, compared)],
    [
      `if askChoice yes: "Yes", no: "No" == "yes" { say "y" }`,
      took(`"No" == "yes"`, `(askChoice yes: "Yes", no: "No") == "yes"`),
    ],
    [
      `if askBoolean "A?" or askBoolean "B?" { say "y" }`,
      took(`"A?" or askBoolean "B?"`, `(askBoolean "Ready?") or (askBoolean "Sure?")`),
    ],
    // (no example where none fits: an answer no `and` takes, and one that is no text)
    [`let r = askText "A?" and true`, took(`"A?" and true`, null)],
    [`if askDate "When?" == "x" { say "y" }`, took(`"When?" == "x"`, null)],
    [`if askText "Word?" == "x", hint: "h" { say "y" }`, took(`"Word?" == "x"`, compared)],
    // (a join makes the question itself, and only the comparison is missing)
    [`if askText "Your " + "name?" { say "y" }`, `is text (string). ${alone(compared)}`],
    // (a comparison written after it would become a part of it)
    [`if askText "Word?" { say "y" }`, alone(compared)],
    [`if askInteger "How many?" { say "y" }`, alone(`(askInteger "How many?") > 0`)],
    // (by the ask, not by its answer's type: the text of a button, or a hash)
    [`if askChoice "Yes", "No" { say "y" }`, alone(chosen)],
    // (a button of a variable, or one without a name beside others, can have another value than it shows, and a number is
    // equal to no text)
    [`let toys = [{value: "yes", text: "Yes"}]\nif askChoice toys { say "y" }`, plain],
    [`if askChoice "Yes", no: "No" { say "y" }`, plain],
    ['let who = "Ada"\nif askChoice "Yes ${who}", "No" { say "y" }', plain],
    [`if askChoice 5, 10 { say "y" }`, plain],
    [`if askChoice 1: "One", 2: "Two" { say "y" }`, plain],
    [`if askPassword "Code?" { say "y" }`, alone(`(askPassword "Code?") == hashText("rose")`)],
    // (a `)` ends the ask, so what follows it compares the answer)
    [`if askText("Word?") { say "y" }`, "is text (string). Compare it instead."],
  ]);
});
