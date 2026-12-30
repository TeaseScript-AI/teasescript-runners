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
        ['let a = askText "Name?", prefill = "Bo"', `TSP005 1:34 ${TEXT}`],
        [
          'let a = askPassword "Code?", hint = "Digits"',
          `TSP005 1:35 ${option('askPassword "Code?", hint: "Four digits"')}`,
        ],
        [
          'let a = askForm "You", fields = { age: 3 }',
          `TSP005 1:31 ${option('askForm "About you", fields: { age: 30 }')}`,
        ],
        [
          'let a = askBooleans "Which?", texts = ["A"], prefill: [true]',
          `TSP005 1:37 ${option('askBooleans "Choose", texts: ["A", "B"], prefill: [true, false]')}`,
        ],
        // The option belongs to the ask inside.
        ['let a = askText askBoolean "First?", yesText = "Yes"', `TSP005 1:46 ${BOOLEAN}`],
        ['let a = askText askBoolean "First?", prefill = true', `TSP005 1:46 ${BOOLEAN}`],
        ['let a = (askText "Name?", prefill = "Bo")', `TSP005 1:35 ${TEXT}`],
        // The list and the `say` took the comma, so what follows may be a value of its own, which is compared.
        ['let a = [askText "Name?", prefill = "Bo"]', `TSP005 1:35 ${TEXT}`, ` ${COMPARE}`],
        ['let a = [4, 5][askInteger "Which?", prefill = 1]', `TSP005 1:45 ${TEXT}`],
        ['say askText "Name?", prefill = "Bo"', `TSP005 1:30 ${TEXT}`, ` ${COMPARE}`],
        ['say "Hi ${askText "Name?", prefill = "Bo"}"', `TSP005 1:36 ${TEXT}`],
        ['save askText "Name?", prefill = "Bo" as "name"', `TSP005 1:31 ${TEXT}`],
        ['if askBoolean "Ready?", yesText = "Go" {\n  say "x"\n}', `TSP005 1:33 ${BOOLEAN}`],
      ] as const
    ).map(([wrong, told, rest = ""]) => {
      const right = wrong.replace(/(?<!let a) = /u, ": ");
      return [wrong, `${told} Write '${right.split("\n")[0]}'.${rest}`, right];
    }),
  );
  assertTold([
    // The option was read as the question, which may be compared.
    [
      'let a = askText hint = "First"',
      `TSP002 1:22 ${TEXT} ${COMPARE}`,
      'let a = askText hint: "First"',
    ],
  ]);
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
});

test("a ':' after what is no button's value shows how the button is written", () => {
  const first = `In an askChoice, the value of a button stands first, then ':' and then its text, as in 'askChoice 1: "Slow", 2: "Fast"'.`;
  assertTold([
    [
      'let a = askChoice -6: "Slower", 6: "Faster"',
      `TSP031 1:21 In an askChoice, only a name or a number without a sign can stand before ':'. Write a button with another value as an object, as in 'askChoice { value: -6, text: "Slower" }, 6: "Faster"'.`,
      'let a = askChoice { value: -6, text: "Slower" }, 6: "Faster"',
    ],
    [
      'let a = askChoice "Slow down": -1',
      `TSP031 1:30 ${first} If the text in quotes is the value, it stands after 'value:' in an object, with the button's text after 'text:'.`,
      'let a = askChoice { value: -1, text: "Slow down" }',
    ],
  ]);
  assert.deepEqual(errors('let a = askChoice "Slow": 1, "Fast": 2'), [
    `TSP031 1:25 ${first} If the text in quotes is the value, write 'Slow:' without the quotes.`,
  ]);
  // The value first, as `city: "Home"`, would give "city".
  assert.deepEqual(errors('let city = "Utrecht"\nlet a = askChoice "Home": city'), [
    `TSP031 2:25 A button's value stands before ':' without quotes. Write 'Home:' instead of '"Home":'.`,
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
