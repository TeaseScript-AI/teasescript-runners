import assert from "node:assert/strict";
import test from "node:test";

import { compileSource } from "../../src/index.js";

// What a wrong sign after an option of an ask, a button's value, a media command or `wait` is told (#8114, step 2f).

/** The errors of `source`, each as its code with its line and column from 1, and its message. */
function errors(source: string): string[] {
  return compileSource(`${source}\nexit`)
    .diagnostics.filter(({ severity }) => severity === "error")
    .map(
      ({ code, message, span }) =>
        `${code} ${span.start.line + 1}:${span.start.column + 1} ${message}`,
    );
}

/** Each wrong script, the error that names its slip, and the script that its author then writes. */
function assertTold(cases: readonly (readonly [string, string, string])[]): void {
  for (const [wrong, told, right] of cases) {
    const found = errors(wrong);
    assert.ok(found.includes(told), `${wrong}\n${found.join("\n")}`);
    assert.deepEqual(errors(right), [], right);
  }
}

const option = (example: string) =>
  `In the options of a question, ':' stands between a name and its value, not '=', as in '${example}'.`;
const TEXT = option('askText "Name?", prefill: "Bo"');
const BOOLEAN = option('askBoolean "Ready?", yesText: "Sure!", noText: "No, thanks"');
const COMPARE = "To compare two values, write '=='.";

test("a '=' after an option of an ask without parentheses is named wherever the ask ends", () => {
  assertTold(
    (
      [
        ['let a = askText "Name?", prefill = "Bo"', `TSP002 1:24 ${TEXT}`],
        // The option was read as the question, which may be compared.
        ['let a = askText hint = "First"', `TSP002 1:22 ${TEXT} ${COMPARE}`],
        [
          'let a = askPassword "Code?", hint = "Digits"',
          `TSP002 1:28 ${option('askPassword "Code?", hint: "Four digits"')}`,
        ],
        [
          'let a = askForm "You", fields = { age: 3 }',
          `TSP002 1:22 ${option('askForm "About you", fields: { age: 30 }')}`,
        ],
        [
          'let a = askBooleans "Which?", texts = ["A"], prefill: [true]',
          `TSP002 1:29 ${option('askBooleans "Choose", texts: ["A", "B"], prefill: [true, false]')}`,
        ],
        // The option belongs to the ask inside.
        ['let a = askText askBoolean "First?", yesText = "Yes"', `TSP002 1:36 ${BOOLEAN}`],
        ['let a = askText askBoolean "First?", prefill = true', `TSP002 1:36 ${BOOLEAN}`],
        ['let a = (askText "Name?", prefill = "Bo")', `TSP017 1:25 ${TEXT}`],
        // The list and the `say` took the comma, so what follows may be a value of its own, which is compared.
        ['let a = [askText "Name?", prefill = "Bo"]', `TSP017 1:35 ${TEXT} ${COMPARE}`],
        ['let a = [4, 5][askInteger "Which?", prefill = 1]', `TSP017 1:35 ${TEXT}`],
        ['say askText "Name?", prefill = "Bo"', `TSP002 1:30 ${TEXT} ${COMPARE}`],
        ['say "Hi ${askText "Name?", prefill = "Bo"}"', `TSP009 1:26 ${TEXT}`],
        ['save askText "Name?", prefill = "Bo" as "name"', `TSP036 1:21 ${TEXT}`],
        ['if askBoolean "Ready?", yesText = "Go" {\n  say "x"\n}', `TSP018 1:23 ${BOOLEAN}`],
      ] as const
    ).map(([wrong, told]) => [wrong, told, wrong.replace(/(?<!let a) = /u, ": ")]),
  );
  // The error in the button inside is enough.
  assert.deepEqual(errors('let a = askBoolean showButton("Go", time: 3 s), yesText = "Go"'), [
    "TSP032 1:37 Unknown showButton option 'time'. Use 'background:' or 'timeout:'.",
  ]);
});

test("a '=' after a word that is no option of the ask names the options, and leaves room for a variable", () => {
  assertTold([
    [
      'let a = askBoolean "Ready?", yes = "Yes"',
      `TSP002 1:28 Besides its question, askBoolean takes only 'yesText:', 'noText:' and 'prefill:', with ':' and not '=' before the value, as in 'askBoolean "Ready?", yesText: "Sure!", noText: "No, thanks"'. If this should be another variable, it stands on a line of its own.`,
      'let a = askBoolean "Ready?", yesText: "Yes"',
    ],
    [
      'let a = askPassword "Code?", b = 2',
      `TSP002 1:28 Besides its question, askPassword takes only 'hint:', with ':' and not '=' before the value, as in 'askPassword "Code?", hint: "Four digits"'. If this should be another variable, it stands on a line of its own.`,
      'let a = askPassword "Code?"\nlet b = 2',
    ],
  ]);
});

test("a '=' after a name that may belong to something else keeps the words about the comma", () => {
  for (const source of [
    'let hint = "none"\nlet a = askText "Name?",\nhint = "help"',
    'let b = 1\nlet a = askText "Name?",\nb = 2',
    "let b = 1\nwait 5 s,\nb = 2",
    'say "Hi"\nglobal a = askText "Name?", default = "Bo"',
  ])
    assert.match(
      errors(source)[0]!,
      /^TSP002 2:\d+ The statement is already complete before ','\./u,
      source,
    );
  for (const name of ["b", "prefill"])
    assert.match(
      errors(`let ${name} = 1\nlet a = askChoice "A", "B",\n${name} = 2`)[0]!,
      /^TSP031 3:\d+ Expected ',' or the end of the statement after a choice option\.$/u,
    );
  for (const source of [
    'let a = askChoice "A", "B", b = 2',
    'let a = askChoice -6 = "Slower"',
    // With the variable before a ':', the button would give "city".
    'let city = "Utrecht"\nlet a = askChoice "Home" = city',
  ])
    assert.match(
      errors(source)[0]!,
      /^TSP031 \d:\d+ Expected ',' or the end of the statement after a choice option\.$/u,
    );
});

test("a wrong sign between a button's value and its text shows how the button is written", () => {
  const order = `as in 'askChoice 1: "Slow", 2: "Fast"'.`;
  const equals = `In an askChoice, the value of a button stands first, then ':' and not '=', and then its text, ${order}`;
  const compared = `${COMPARE} If the chosen value is one of them, put the askChoice in parentheses first.`;
  const first = `In an askChoice, the value of a button stands first, then ':' and then its text, ${order}`;
  assertTold([
    [
      'let a = askChoice "Slow" = 1, "Fast" = 2',
      `TSP031 1:26 ${equals} ${compared}`,
      'let a = askChoice 1: "Slow", 2: "Fast"',
    ],
    [
      'let a = askChoice slow = "Slow", fast = "Fast"',
      `TSP031 1:24 ${equals} A name there gives the name itself as text, not what a variable holds.`,
      'let a = askChoice slow: "Slow", fast: "Fast"',
    ],
    [
      'let a = askChoice "A", "B", prefill = "B"',
      `TSP031 1:37 ${option("askChoice 5, 10, prefill: 10")}`,
      'let a = askChoice "A", "B", prefill: "B"',
    ],
    [
      'let a = askChoice -6: "Slower", 6: "Faster"',
      `TSP031 1:21 In an askChoice, only a name or a number without a sign can stand before ':'. Write a button with another value as an object, as in 'askChoice { value: -6, text: "Slower" }, 6: "Faster"'.`,
      'let a = askChoice { value: -6, text: "Slower" }, 6: "Faster"',
    ],
    [
      'let a = askChoice "Slow down": 1',
      `TSP031 1:30 ${first} If the text in quotes is the value, it stands after 'value:' in an object, with the button's text after 'text:'.`,
      'let a = askChoice 1: "Slow down"',
    ],
    [
      'if askChoice "Yes", "No" = "Yes" {\n  say "x"\n}',
      `TSP031 1:26 ${equals} ${compared}`,
      'if (askChoice "Yes", "No") == "Yes" {\n  say "x"\n}',
    ],
    [
      'if askChoice a: "Yes", b: "No" = "a" {\n  say "x"\n}',
      `TSP031 1:32 ${compared}`,
      'if (askChoice a: "Yes", b: "No") == "a" {\n  say "x"\n}',
    ],
  ]);
  assert.deepEqual(errors('let a = askChoice "Slow": 1, "Fast": 2'), [
    `TSP031 1:25 ${first} If the text in quotes is the value, write 'Slow:' without the quotes.`,
  ]);
});

test("a '=' after a name that 'wait' or a media command read as its value says what stands there", () => {
  const wait = `Give 'wait' a duration directly, as in 'wait 5 s'. It takes no named options. Another statement stands on a line of its own.`;
  assertTold([
    ["wait duration = 5 s", `TSP002 1:15 ${wait}`, "wait 5 s"],
    ["wait 5 s, visible = true", `TSP002 1:9 ${wait}`, "timer visible 5 s"],
    [
      'playAudio file = "a.mp3"',
      `TSP002 1:16 'playAudio' takes named options only in parentheses. There, ':' stands between a name and its value, not '=', as in 'playAudio(file: "sounds/bell.mp3", volume: 0.5)'.`,
      'playAudio(file: "a.mp3")',
    ],
  ]);
});

test("a comparison in an ask is no slip", () => {
  for (const source of [
    'let hint = "Bo"\nlet a = askBoolean hint == "Bo"',
    'let n = 2\nlet a = askBoolean "Ready?", prefill: n == 2',
    "let n = 2\nlet a = askChoice yes: n == 2, no: n != 2",
    'let prefill = false\nlet a = [askBoolean "Ready?", prefill == true]',
    "let prefill = false\nlet a = askChoice true, prefill == true",
  ])
    assert.deepEqual(errors(source), [], source);
});
