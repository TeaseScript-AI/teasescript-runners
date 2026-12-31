import assert from "node:assert/strict";
import baseTest from "node:test";

import { compileSource } from "../../../src/compiler.js";
import { compileValidPlan } from "../../helpers/compile-valid-plan.js";
import type { PlayTrace } from "../../helpers/expected-play/trace.js";
import { eventsOf } from "../entries/hand-written.js";
import {
  answer,
  outcomeAt,
  played,
  RUN,
  said,
  selected,
  submitted,
  uiAt,
} from "./interaction-play.js";
import { skipping } from "../../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

const PRELUDE = 'speaker mistress {\n  name: "M"\n}\nfunction question { return "Dynamic?" }\n';
const SUBMIT = answer("form", { kind: "submit" });

/** The texts of the buttons of the choice pending after `trace`'s operation `index`. */
function buttons(trace: PlayTrace, index: number): readonly string[] {
  // EVIDENCE: invariant: a pending choice's projected UI lists its options with their texts.
  const ui = uiAt(trace, index) as { kind: string; options: { text: string }[] };
  assert.equal(ui.kind, "choice");
  return ui.options.map((option) => option.text);
}

/** What `trace`'s operation `index` said, each as `speaker: text`. */
function saidBy(trace: PlayTrace, index: number): readonly string[] {
  // EVIDENCE: invariant: a trace's events are projected event records, a say event with its speaker record.
  const events = trace.operations[index]!.events as {
    kind: string;
    text: string;
    speaker: { identifier: string } | null;
  }[];
  return events.flatMap((event) =>
    event.kind === "say" ? [`${event.speaker?.identifier ?? "narrator"}: ${event.text}`] : [],
  );
}

/** What `trace` said, and each answer it put in the transcript as `player: text`, in their order. */
function dialogue(trace: PlayTrace): readonly unknown[] {
  return eventsOf(trace).flatMap((event) =>
    event.kind === "say"
      ? [event.text]
      : event.kind === "playerTranscript"
        ? [`player: ${event.text}`]
        : [],
  );
}

test("askBoolean says its question, shows Yes and No or its own texts, and returns the chosen boolean", async () => {
  const trace = await played(
    [
      PRELUDE,
      'let ready = askBoolean as mistress "Ready?"',
      'if askBoolean "Again?" {\n    say "again", instant\n}',
      'let sure = askBoolean("Sure?", yesText: "Sure!", noText: "No, thanks")',
      'say "${ready} ${sure}", instant',
      "exit",
    ].join("\n"),
    [RUN, ...[0, 1, 1].flatMap((option) => [answer("choice", selected(option)), RUN])],
  );
  assert.deepEqual([saidBy(trace, 0), buttons(trace, 0)], [["mistress: Ready?"], ["Yes", "No"]]);
  assert.deepEqual([saidBy(trace, 2), buttons(trace, 2)], [["narrator: Again?"], ["Yes", "No"]]);
  assert.deepEqual(buttons(trace, 4), ["Sure!", "No, thanks"]);
  assert.equal(trace.ending, "halted");
  // Each answer is the chosen button's text; `if` skipped its block for No.
  assert.deepEqual(dialogue(trace), [
    "Ready?",
    "player: Yes",
    "Again?",
    "player: No",
    "Sure?",
    "player: No, thanks",
    "true false",
  ]);
});

test("compact and parenthesized askBoolean and askBooleans compile to the same plan", () => {
  const program = (source: string) =>
    JSON.stringify(compileValidPlan(`${PRELUDE}${source}\nexit`), (key: string, value: unknown) =>
      key === "span" || key === "sourceSpan" ? undefined : value,
    );
  const plan = (expression: string) => program(`let result = ${expression}`);
  for (const [bounded, compact] of [
    ["askBoolean()", "askBoolean"],
    ['askBoolean("Ready?")', 'askBoolean "Ready?"'],
    [
      'askBoolean as mistress (\n    "Ready?",\n    yesText: "Sure!", noText: "No"\n)',
      'askBoolean as mistress "Ready?",\n    yesText: "Sure!", noText: "No"',
    ],
    ['askBoolean(question(), noText: "Nope")', 'askBoolean question(), noText: "Nope"'],
    [
      'askBooleans("Which?", texts: ["A", "B"], prefill: [true, false], cancel: "Back")',
      'askBooleans "Which?", texts: ["A", "B"], prefill: [true, false], cancel: "Back"',
    ],
    [
      'askBooleans as mistress (message: question(), texts: ["A"], prefill: [true])',
      'askBooleans as mistress message: question(), texts: ["A"], prefill: [true]',
    ],
  ])
    assert.equal(plan(bounded!), plan(compact!), bounded);
  // The block's `{` ends a compact ask without a question in the head of a block statement.
  for (const head of ["if askBoolean", "while askBoolean", "repeat askInteger"]) {
    const block = (ask: string) => program(`${ask} {\n    say "Again", instant\n}`);
    assert.equal(block(`${head}()`), block(head), head);
  }

  const errors = (source: string) =>
    compileSource(`${source}\nexit`).diagnostics.map((diagnostic) => diagnostic.message);
  assert.deepEqual(errors('let a = askBoolean "Q", message: "M"'), [
    "askBoolean has a question and 'message:'. Keep one.",
  ]);
  assert.deepEqual(errors('let a = askBoolean "Q", yes: "Sure"'), [
    "Unknown askBoolean option 'yes'. Use 'yesText:' or 'noText:' or 'prefill:' or 'message:'.",
  ]);
  assert.deepEqual(errors('let a = askBoolean "Q", yesText: ["Sure"]'), [
    'A list cannot be a button text. Select one element with "${list}" or list.random().',
  ]);
  assert.deepEqual(errors('let a = askBooleans "Q", texts: ["A"]'), [
    `askBooleans needs prefill:, as in 'askBooleans "Choose", texts: ["A", "B"], prefill: [true, false]'.`,
  ]);
});

test("askBoolean evaluates runtime operands once, in written order, and keeps its buttons across a save", async () => {
  const trace = await played(
    [
      'let a = askBoolean(noText: askText("No text?"), message: askText("Question?"))',
      'say "${a}", instant',
      "exit",
    ].join("\n"),
    [
      RUN,
      answer("text", submitted("Nope")),
      RUN,
      answer("text", submitted("Ready?")),
      RUN,
      answer("choice", selected(1)),
      RUN,
    ],
  );
  assert.deepEqual([saidBy(trace, 4), buttons(trace, 4)], [["narrator: Ready?"], ["Yes", "Nope"]]);
  assert.equal(trace.ending, "halted");
  assert.deepEqual(said(trace), ["No text?", "Question?", "Ready?", "false"]);
});

test("a for loop goes through the answers of askBooleans, which may also stand alone as a statement, in both forms", async () => {
  for (const ask of [
    'askBooleans("Choose", texts: ["A", "B"], prefill: [true, false])',
    'askBooleans "Choose", texts: ["A", "B"], prefill: [true, false]',
  ]) {
    // The statement's answers are dropped.
    const trace = await played(
      `for value in ${ask} {\n    say "\${value}", instant\n}\n${ask}\nsay "done", instant\nexit`,
      [RUN, SUBMIT, RUN, SUBMIT, RUN],
    );
    assert.deepEqual([outcomeAt(trace, 1), outcomeAt(trace, 3)], ["completed", "completed"], ask);
    assert.equal(trace.ending, "halted", ask);
    assert.deepEqual(
      dialogue(trace),
      ["Choose", "player: ✓ A, ✗ B", "true", "false", "Choose", "player: ✓ A, ✗ B", "done"],
      ask,
    );
  }
});
