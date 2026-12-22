import assert from "node:assert/strict";
import baseTest from "node:test";

import { compileSource } from "../../src/compiler.js";
import { skipping } from "../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

// TSV077 (V30 §5, #3845): `a and b` runs `b` only when `a` is true, and `a or b` only when `a` is false, so the compiler
// warns when `b` holds, at any depth, something the player sees or answers. The source still compiles.

const OK = 'let ok = askBoolean("Ready?")\n';

/** The TSV077 warnings of `source`, which must compile, as their text and the text of the source they mark. */
function warnings(source: string): { readonly message: string; readonly marked: string }[] {
  const result = compileSource(`${source}\nexit`);
  assert.notEqual(result.plan, null, source);
  assert.deepEqual(
    result.diagnostics.filter((diagnostic) => diagnostic.severity === "error"),
    [],
    source,
  );
  return result.diagnostics
    .filter((diagnostic) => diagnostic.code === "TSV077")
    .map((diagnostic) => {
      assert.equal(diagnostic.severity, "warning", source);
      return {
        message: diagnostic.message,
        marked: source.slice(diagnostic.span.start.offset, diagnostic.span.end.offset),
      };
    });
}

test("TSV077 says what runs only when, and how to run both or keep the skip", () => {
  assert.deepEqual(warnings('if askBoolean("A?") and askBoolean("B?") {\n    say "both"\n}'), [
    {
      message:
        "'askBoolean' on the right of 'and' runs only when the left side is true, so whatever it would show or ask " +
        "happens only then. If both sides should always run and the right side does not rely on the left one being " +
        "true, put each side's value in its own variable first and join the variables with 'and'. To keep the " +
        "skip, write the right side inside an 'if' on the left side.",
      marked: 'askBoolean("B?")',
    },
  ]);
  assert.deepEqual(warnings('if askBoolean("A?") or askBoolean("B?") {\n    say "one"\n}'), [
    {
      message:
        "'askBoolean' on the right of 'or' runs only when the left side is false, so whatever it would show or ask " +
        "happens only then. If both sides should always run and the right side does not rely on the left one being " +
        "false, put each side's value in its own variable first and join the variables with 'or'. To keep the " +
        "skip, write the right side in the 'else' of an 'if' on the left side.",
      marked: 'askBoolean("B?")',
    },
  ]);
});

test("each form the player sees or answers warns at any depth of the right side, naming its first word", () => {
  for (const [source, expected] of [
    // Depth: a comparison, `not` with parentheses, an interpolation.
    [
      `${OK}let a = ok or askText("Name?") == "Bob"`,
      [["askText", "or", 'askText("Name?") == "Bob"']],
    ],
    [
      `${OK}let a = ok and not (askInteger("N?") > 3)`,
      [["askInteger", "and", 'not (askInteger("N?") > 3)']],
    ],
    [
      `${OK}let a = ok and "\${askText("Who?")}" == "me"`,
      [["askText", "and", '"${askText("Who?")}" == "me"']],
    ],
    [
      `${OK}let a = ok and say("Hi", instant).text == "Hi"`,
      [["say", "and", 'say("Hi", instant).text == "Hi"']],
    ],
    [
      `${OK}let a = ok and (showButton "Go") > 2 s`,
      [["showButton", "and", '(showButton "Go") > 2 s']],
    ],
    [
      `${OK}let a = ok and (showPopup "Done") > 1 s`,
      [["showPopup", "and", '(showPopup "Done") > 1 s']],
    ],
    [`${OK}let a = ok and takePhoto() != null`, [["takePhoto", "and", "takePhoto() != null"]]],
    [
      `${OK}let a = ok and askImage("Photo?") == ""`,
      [["askImage", "and", 'askImage("Photo?") == ""']],
    ],
    [
      `${OK}let a = ok and decryptText("abc", password: "x", default: null) != null`,
      [["decryptText", "and", 'decryptText("abc", password: "x", default: null) != null']],
    ],
    [
      `${OK}let a = ok and (showPermanentButton "Stop" {\n    say "S"\n}) == "x"`,
      [["showPermanentButton", "and", '(showPermanentButton "Stop" {\n    say "S"\n}) == "x"']],
    ],
    [
      `${OK}let a = ok and (showCamera).placement == "stage"`,
      [["showCamera", "and", '(showCamera).placement == "stage"']],
    ],
    [
      `${OK}let a = ok and (playAudio async "a.mp3").state == "playing"`,
      [["playAudio", "and", '(playAudio async "a.mp3").state == "playing"']],
    ],
    [
      `${OK}let a = ok and (timer async hidden 5 s {\n    say "Late"\n}).state == "running"`,
      [["timer", "and", '(timer async hidden 5 s {\n    say "Late"\n}).state == "running"']],
    ],
    // In a function's body, a timer's block and a media cue's block.
    [
      'function f(flag) {\n    return flag and askBoolean "In?"\n}',
      [["askBoolean", "and", 'askBoolean "In?"']],
    ],
    [
      `${OK}timer async 5 s {\n    let a = ok and askBoolean("Inside?")\n}`,
      [["askBoolean", "and", 'askBoolean("Inside?")']],
    ],
    [
      `${OK}playVideo async "b.mp4" {\n    at 1 s {\n        let v = ok or askBoolean("Media block?")\n    }\n}`,
      [["askBoolean", "or", 'askBoolean("Media block?")']],
    ],
    // A form in a nested operator's right side is that operator's; one in its left side counts for the outer one.
    [`${OK}let a = ok and (ok or askBoolean "C?")`, [["askBoolean", "or", 'askBoolean "C?"']]],
    [
      'let a = false and (askBoolean("Outer?") or askBoolean("Inner?"))',
      [
        ["askBoolean", "and", '(askBoolean("Outer?") or askBoolean("Inner?"))'],
        ["askBoolean", "or", 'askBoolean("Inner?")'],
      ],
    ],
    // One warning for an operator however many forms its right side holds, naming the first.
    [
      'let a = false and (askBoolean("A?") == (askText("B?") == "yes"))',
      [["askBoolean", "and", '(askBoolean("A?") == (askText("B?") == "yes"))']],
    ],
    // Warnings come in source order, also across statements.
    [
      `${OK}let a = ok and askBoolean("A?")\nlet b = ok or askBoolean("B?")`,
      [
        ["askBoolean", "and", 'askBoolean("A?")'],
        ["askBoolean", "or", 'askBoolean("B?")'],
      ],
    ],
    // The rule reads forms, not values: a left side that is always true still warns.
    ['let a = true and askBoolean("B?")', [["askBoolean", "and", 'askBoolean("B?")']]],
  ] as const) {
    assert.deepEqual(
      warnings(source).map(({ message, marked }) => [
        /^'(\w+)' on the right of '(and|or)' runs only when/u.exec(message)?.slice(1),
        marked,
      ]),
      expected.map(([word, operator, marked]) => [[word, operator], marked]),
      source,
    );
  }
});

test("a nested if, a calculation, a form on the left, a call of a function that asks, and otherwise give no TSV077", () => {
  for (const source of [
    'if askBoolean("A?") {\n    if askBoolean("B?") {\n        say "both"\n    }\n}',
    "let x = [1, 2]\nlet a = x != null and x.length > 3",
    `${OK}let a = askBoolean("L?") and ok`,
    `function confirm {\n    return askBoolean("Sure?")\n}\n${OK}let a = ok and confirm()`,
    'let a = "present" otherwise askText("Unreachable?")',
  ])
    assert.deepEqual(warnings(source), [], source);
});
