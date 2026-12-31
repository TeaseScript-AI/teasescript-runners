import assert from "node:assert/strict";
import test from "node:test";

import { compileSource } from "../../src/compiler.js";

// What a wrong option of an ask is told (#7815, #7863, #7878), and that the script it is told to write compiles.

function errors(source: string): readonly string[] {
  return compileSource(`${source}\nexit`).diagnostics.map(
    ({ code, message, span }) =>
      `${code} ${span.start.line + 1}:${span.start.column + 1} ${message}`,
  );
}

/** Each wrong script, the errors its author must read, and the script they then write. */
function assertTold(
  cases: readonly (readonly [wrong: string, told: readonly string[], right: string])[],
): void {
  for (const [wrong, told, right] of cases) {
    assert.deepEqual(errors(wrong), told, wrong);
    assert.deepEqual(errors(right), [], right);
  }
}

test("a word of the language as a button's value gets one error, which gives the button object", () => {
  assertTold([
    [
      'let a = askChoice stop: "Stop", continue: "Go on", back: "Back"',
      [
        `TSP030 1:33 'continue' is a word of the language, so it cannot be a button's value before ':'. Use another name, or write this button as an object, as in '{ value: "continue", text: "Button text" }'.`,
      ],
      'let a = askChoice stop: "Stop", { value: "continue", text: "Go on" }, back: "Back"',
    ],
    // `as` starts no speaker clause here, and `null` is a value elsewhere.
    ...["as", "null"].map(
      (word) =>
        [
          `let a = askChoice ${word}: "One", b: "Two"`,
          [
            `TSP030 1:19 '${word}' is a word of the language, so it cannot be a button's value before ':'. Use another name, or write this button as an object, as in '{ value: "${word}", text: "Button text" }'.`,
          ],
          `let a = askChoice { value: "${word}", text: "One" }, b: "Two"`,
        ] as const,
    ),
    [
      'switch (askChoice stop: "Stop", exit: "Leave") { case "stop" { say "Stopped" } }',
      [
        `TSP030 1:33 'exit' is a word of the language, so it cannot be a button's value before ':'. Use another name, or write this button as an object, as in '{ value: "exit", text: "Button text" }'.`,
      ],
      'switch (askChoice stop: "Stop", { value: "exit", text: "Leave" }) { case "stop" { say "Stopped" } }',
    ],
    // A list gives several buttons, so no example of one button is shown.
    [
      'let a = askChoice continue: ["Next", "Again"], back: "Back"',
      [
        "TSP030 1:19 'continue' is a word of the language, so it cannot be a button's value before ':'. Use another name, or write each button that has this value as an object with its own 'value:' and 'text:'.",
      ],
      'let a = askChoice { value: "continue", text: "Next" }, { value: "continue", text: "Again" }, back: "Back"',
    ],
  ]);
  // After an option, the name may be a property of the object around the ask or an option of the media command, so
  // nothing is said about buttons.
  for (const source of [
    'let o = { pick: askChoice "A", "B", exit: 1 }',
    'playAudio askChoice "a.mp3", "b.mp3", repeat: 3',
  ])
    assert.match(errors(source)[0]!, /^TSP030 .* Expected a choice option after ','\.$/u, source);
});

test("a button's value in quotes is told to go without them only where that gives the same value", () => {
  const object = (value: string) =>
    `Text in quotes cannot be a button's value before ':'. Write this button as an object, as in '{ value: "${value}", text: "Button text" }'.`;
  assertTold([
    [
      'let a = askChoice "yes": "Yes", "no": "No"',
      [
        `TSP031 1:24 A button's value stands before ':' without quotes. Write 'yes:' instead of '"yes":'.`,
      ],
      'let a = askChoice yes: "Yes", no: "No"',
    ],
    ...["go on", "5", "continue", "prefill"].map(
      (value) =>
        [
          `let a = askChoice "${value}": "One", b: "Two"`,
          [`TSP031 1:${21 + value.length} ${object(value)}`],
          `let a = askChoice { value: "${value}", text: "One" }, b: "Two"`,
        ] as const,
    ),
  ]);
  // The entry belongs to the dict.
  assert.equal(
    errors('let d = dict{ "a": askChoice "A", "b": 1 }')[0],
    "TSP031 1:38 Expected ',' or the end of the statement after a choice option.",
  );
});

test("the first option that a compact ask does not have is named as in the form with parentheses", () => {
  const unknown = (ask: string, name: string, names: string) =>
    `Unknown ${ask} option '${name}'. Use ${names}.`;
  const basic = "'prefill:' or 'hint:'";
  assertTold([
    [
      'let a = askInteger "How many?", min: 1, max: 5',
      [`TSP032 1:33 ${unknown("askInteger", "min", basic)}`],
      'let a = askInteger "How many?"',
    ],
    // What is written as the value of an option that does not exist gets no error of its own.
    [
      'let a = askInteger "How long?", timeout: 10 s { say "Late" }, max: 5',
      [`TSP032 1:33 ${unknown("askInteger", "timeout", basic)}`],
      'let a = askInteger "How long?"',
    ],
    [
      'let a = askText prefil: "Bo"',
      [`TSP032 1:17 ${unknown("askText", "prefil", basic)}`],
      'let a = askText prefill: "Bo"',
    ],
    // The ask on the line after the `=` is the whole value, too.
    [
      'let a =\n    askInteger "How many?", min: 1',
      [`TSP032 2:29 ${unknown("askInteger", "min", basic)}`],
      'let a =\n    askInteger "How many?"',
    ],
    ...['askPassword "Code?", default: "x"', 'askPassword("Code?", default: "x")'].map(
      (ask) =>
        [
          `let a = ${ask}`,
          [`TSP032 1:30 ${unknown("askPassword", "default", "'hint:'")}`],
          `let a = ${ask.replace("default", "hint")}`,
        ] as const,
    ),
    [
      'let a = askText message: "Name?", hint: "First name"',
      [
        "TSP032 1:17 askText has no 'message:'. Write the question first, without 'message:'. Keep the other options and any parentheses.",
      ],
      'let a = askText "Name?", hint: "First name"',
    ],
    // The question has its name already.
    [
      'let a = askForm message: "Ready?", fields: { rope: false }, title: "Go"',
      [
        `TSP032 1:61 ${unknown("askForm", "title", "'fields:' or 'hint:' or 'submit:' or 'cancel:' or 'outro:' or 'timeout:' or 'onTimeout:' or 'message:'")}`,
      ],
      'let a = askForm message: "Ready?", fields: { rope: false }',
    ],
  ]);
  // The ask that starts the value's parentheses is told so, too.
  assert.equal(
    errors('let a = (askInteger "How many?", min: 1) + 3')[0],
    `TSP032 1:34 ${unknown("askInteger", "min", basic)}`,
  );
});

test("what is no option of the ask is not called one", () => {
  for (const [source, codes] of [
    // The `:` ends the line of a block's head.
    ['let question = "Ready?"\nif askText question:\n    say "Go"', ["TSP018 2:20"]],
    ['if askChoice "Yes", "No":\n    say "Go"', ["TSP031 1:25", "TSP018 2:5"]],
    // The error is in the fields, which leaves the next one unread.
    ['let s = askForm "Settings", fields: { rope: false gag: false }', ["TSP017 1:51"]],
  ] as const) {
    const told = errors(source);
    assert.deepEqual(
      told.map((error) => error.split(" ").slice(0, 2).join(" ")),
      codes,
      source,
    );
    assert.doesNotMatch(told.join("\n"), /option '|value stands|after 'question:'/u, source);
  }
});

test("the block after a wrong option in its head is read as far as before", () => {
  for (const [source, places] of [
    ['if askForm "Q", fields: x, yes: { word: "Sure" }.word\n{ say "Done" }', ["TSP032 1:28"]],
    [
      'if askForm "Q", fields: x, yes: { word: "Sure" }.word\n{ let broken = }',
      ["TSP032 1:28", "TSP012 2:16"],
    ],
    ['if askInteger "Q", min: 1 {\n  let broken =\n}', ["TSP018 1:18", "TSP012 3:1"]],
    ['if (askInteger "Q", min: 1) > 3 {\n  let broken =\n}', ["TSP017 1:19", "TSP012 3:1"]],
  ] as const)
    assert.deepEqual(
      errors(source).map((error) => error.split(" ").slice(0, 2).join(" ")),
      places,
      source,
    );
});

test("a name after a compact ask that belongs to what surrounds the ask is left to it", () => {
  for (const source of [
    'let o = { count: askInteger "How many?", min: 1 }',
    'let a = [askChoice "A", askText "Name?", other: "Other"]',
    'let a = askChoice a: askText "Name?", b: "B"',
    'let a = load askPassword "Key?", default: "none"',
    'global code: string = askPassword "Code?", default: "none"',
  ])
    assert.deepEqual(errors(source), [], source);
});

test("a `default:` that an ask took from what stands around it hears where it is written", () => {
  const around = `Use 'prefill:'. If the default is for what stands around the question, such as a conversion, a 'load' or a 'global', write it after the question's own parentheses, as in 'toInteger(askText("Age?"), default: 18)'. A 'load' or another question in between needs parentheses of its own too.`;
  assertTold([
    [
      'let a = toInteger(askText "Age?", hint: "In years", default: 18)',
      [`TSP032 1:53 askText has no 'default:'. ${around}`],
      'let a = toInteger(askText("Age?", hint: "In years"), default: 18)',
    ],
    [
      'let a = toInteger(askText("Age?", default: 18))',
      [`TSP032 1:35 askText has no 'default:'. ${around}`],
      'let a = toInteger(askText("Age?"), default: 18)',
    ],
    [
      'let a = load askText "Key?", default: "x"',
      [`TSP032 1:30 askText has no 'default:'. ${around}`],
      'let a = load askText("Key?"), default: "x"',
    ],
    [
      'let a = load(askText "Key?", default: "x")',
      [`TSP032 1:30 askText has no 'default:'. ${around}`],
      'let a = load(askText("Key?"), default: "x")',
    ],
    [
      'global a = askText "Name?", default: "Bo"',
      [`TSP032 1:29 askText has no 'default:'. ${around}`],
      'global a = askText("Name?"), default: "Bo"',
    ],
    // Nothing around the ask takes a default.
    [
      'let a = ""\na = askText "Name?", default: "Bo"',
      ["TSP032 2:22 askText has no 'default:'. Use 'prefill:'."],
      'let a = ""\na = askText "Name?", prefill: "Bo"',
    ],
  ]);
});

test("a `load` whose askChoice took the `default:` as a button is told to group the askChoice", () => {
  assertTold([
    [
      'let v = load(askChoice a: "x", b: "y", default: "z")',
      [
        `TSV020 1:9 'load(key, default: value)' needs a 'default:' for a key that has not been saved. The askChoice took 'default:' as one more button. Inside 'load(...)', put parentheses around the askChoice, as in '(askChoice a: "One", b: "Two")', and write ', default:' after them.`,
      ],
      'let v = load((askChoice a: "x", b: "y"), default: "z")',
    ],
  ]);
});
