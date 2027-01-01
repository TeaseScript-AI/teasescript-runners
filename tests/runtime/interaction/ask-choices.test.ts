import assert from "node:assert/strict";
import baseTest from "node:test";

import { normalizeColor } from "../../../src/color.js";
import { compileSource } from "../../../src/compiler.js";
import { interpreterEventProblem } from "../../../src/runtime/event-validation.js";
import type { PlayStep, PlayTrace } from "../../helpers/expected-play/trace.js";
import { eventsOf } from "../entries/hand-written.js";
import {
  answer,
  complete,
  played,
  RUN,
  said,
  started,
  stateAt,
  uiAt,
  variable,
} from "./interaction-play.js";
import { skipping } from "../../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

// `askChoices` on generated code (V30 §20): each play below is required equal when restored at every stop (`played`).

const SUBMIT = answer("form", { kind: "submit" });

/** Presses the toggle at `index`, which is `on` after it. */
const press =
  (index: number, on = true): PlayStep =>
  (before) => ({
    kind: "updateInteraction",
    request: {
      actionId: stateAt({ operations: before }).foregroundAction!.actionId,
      actionKind: "interaction",
      interactionKind: "form",
      update: { kind: "select", fieldId: String(index), optionIndex: on ? 1 : 0 },
    },
  });

/** The toggles open after `trace`'s operation `index`, each as its text, its value, and its colour where it has one. */
function toggles(trace: PlayTrace, index: number) {
  // EVIDENCE: invariant: an open askChoices is projected as its form UI, whose fields are its buttons.
  const ui = uiAt(trace, index) as {
    kind: string;
    shape: string;
    cancel: null;
    fields: { kind: string; text: string; value: string; background?: string }[];
    submit: unknown;
  };
  assert.deepEqual(
    [ui.kind, ui.shape, ui.submit, ui.cancel],
    ["form", "choices", { text: "Continue" }, null],
  );
  return ui.fields.map((field) => {
    assert.equal(field.kind, "boolean");
    return [field.text, field.value, ...(field.background === undefined ? [] : [field.background])];
  });
}

/** What the player's line says after each answer: every button, checked (`✓`) or not (`✗`). */
function answers(trace: PlayTrace): readonly unknown[] {
  return eventsOf(trace).flatMap((event) =>
    event.kind === "playerTranscript" ? [event.text] : [],
  );
}

/** What `source` says after it asks, `presses` are made and the answer is sent, with the player's line. */
async function asked(
  source: string,
  presses: readonly PlayStep[] = [],
  warnings: readonly string[] = [],
) {
  const trace = await played(`${source}\nexit`, [RUN, ...presses, SUBMIT, RUN], { warnings });
  assert.equal(trace.ending, "halted", source);
  return { trace, line: answers(trace).join(" | "), given: variable(trace, "picked") };
}

const listOf = (...items: readonly unknown[]) => ({ kind: "list", items });

test("askChoices says its question, shows every button as a toggle, and gives the checked values in the buttons' order", async () => {
  const { trace, line, given } = await asked(
    'let more = ["X"]\n' +
      'let picked = askChoices message: "Which?", rope: "Rope", { value: "cane", text: "Cane", background: "gold" }, more, { text: "Y" }',
    [press(2), press(0), press(3), press(3, false)],
  );
  assert.deepEqual(said(trace), ["Which?"]);
  assert.deepEqual(toggles(trace, 0), [
    ["Rope", "rope"],
    ["Cane", "cane", normalizeColor("gold")],
    ["X", "X"],
    ["Y", "Y"],
  ]);
  assert.equal(line, "✓ Rope, ✗ Cane, ✓ X, ✗ Y");
  assert.deepEqual(given, listOf("rope", "X"));
  // No question says nothing, and none checked gives an empty list, so a misfit of its elements warns (V30 §13).
  const none = await asked(
    'let picked = askChoices "A", "B"\npicked.sort(by: "length")',
    [],
    ["TSV043"],
  );
  assert.deepEqual([said(none.trace), none.line, none.given], [[], "✗ A, ✗ B", listOf()]);
});

test("a checked button gives its value with its own type, and two buttons with one value give it twice", async () => {
  for (const [buttons, given] of [
    ["5, 10", listOf(5, 10)],
    ['true: "On", false: "Off"', listOf(true, false)],
    ['["Only"]', listOf("Only")],
    ['{ value: 1, text: "First" }, { value: 1, text: "Second" }', listOf(1, 1)],
    // (a dict's buttons give their keys)
    ['dict{ "a": 5, "b": 10 }', listOf("a", "b")],
  ] as const) {
    const presses = given.items.map((_item, index) => press(index));
    assert.deepEqual((await asked(`let picked = askChoices ${buttons}`, presses)).given, given);
  }
});

test("prefill: checks the first free button of each value it holds, and no button for null", async () => {
  const twice = '{ value: 1, text: "First" }, { value: 1, text: "Second" }, 2';
  for (const [buttons, prefill, line] of [
    ["5, 10, 15", "[10, 5]", "✓ 5, ✓ 10, ✗ 15"],
    [twice, "[1]", "✓ First, ✗ Second, ✗ 2"],
    [twice, "[1, 2, 1]", "✓ First, ✓ Second, ✓ 2"],
    ["5, 10", "[]", "✗ 5, ✗ 10"],
  ])
    assert.equal(
      (await asked(`let picked = askChoices ${buttons}, prefill: ${prefill}`)).line,
      line,
    );
  const start = 'let last: string[]? = null\nlet picked = askChoices "A", "B", prefill: last';
  assert.equal((await asked(start)).line, "✗ A, ✗ B");
  // A start can be taken back, and the last answer is the next start.
  const again = await played(
    'let first = askChoices "A", "B", prefill: ["A"]\nlet picked = askChoices "A", "B", prefill: first\nexit',
    [RUN, press(0, false), press(1), SUBMIT, RUN, SUBMIT, RUN],
  );
  assert.deepEqual(answers(again), ["✗ A, ✓ B", "✗ A, ✓ B"]);
});

test("a prefill value that no button has checks nothing, and Debug says so in one warning", async () => {
  const warned = async (prefill: string) => {
    const { trace, line } = await asked(
      `let picked = askChoices "Go", stay: "Stay", prefill: ${prefill}`,
    );
    return [
      line,
      ...eventsOf(trace).flatMap((event) =>
        event.kind === "developerWarning" ? [event.message] : [],
      ),
    ];
  };
  assert.deepEqual(await warned('["stay", "Back"]'), [
    "✗ Go, ✓ Stay",
    'No button has the prefill value ("Back"), so it checks nothing.',
  ]);
  assert.deepEqual(await warned('["Stay", "Back"]'), [
    "✗ Go, ✗ Stay",
    'No button has these prefill values ("Stay", "Back"), so they check nothing. \'prefill:\' gives a button\'s value, not its text.',
  ]);
  // (a value more often than buttons have it)
  assert.deepEqual(await warned('["Go", "Go"]'), ["✓ Go, ✗ Stay"]);
});

test("the operands of askChoices run once, in written order, and a function may return the ask", async () => {
  const trace = await played(
    'function step(text, value) {\n  say text, instant\n  return value\n}\nfunction pick {\n  return askChoices step("one", "A"), step("two", "B"), message: step("three", "Which?"), prefill: [step("four", "B")]\n}\nlet picked = pick()\nexit',
    [RUN, SUBMIT, RUN],
  );
  assert.deepEqual(said(trace), ["one", "two", "three", "four", "Which?"]);
  assert.deepEqual(variable(trace, "picked"), listOf("B"));
});

test("askChoices without a button stops the script when it opens, where only the run shows it", async () => {
  const { session } = await started("let none = []\nlet picked = askChoices none, none\nexit");
  const { failure } = session.view();
  assert.deepEqual(
    [failure?.code, failure?.message],
    [
      "TSR052",
      "A choice needs at least one button, but every list, set or dict given to it is empty.",
    ],
  );
});

type Changes = Readonly<Record<string, unknown>>;

test("a kept answer of askChoices is the values of its checked buttons, in the form its script opened", async () => {
  const { session } = await started("let picked = askChoices 5, 10, prefill: [10]\nexit");
  const completed = complete(session, "form", { kind: "submit" }).find(
    ({ kind }) => kind === "actionCompleted",
  );
  assert.ok(completed?.kind === "actionCompleted");
  const { settlement } = completed;
  assert.ok(settlement.actionKind === "interaction" && settlement.ui.kind === "form");
  const { ui, result, shownOptions } = settlement;
  assert.deepEqual([result, shownOptions], [listOf(10), [null, 0]]);
  const kept = (answer: Changes, form: Changes = {}) =>
    interpreterEventProblem({
      ...completed,
      settlement: { ...settlement, ...answer, ui: { ...ui, ...form } },
    }) === null;
  assert.equal(kept({}), true);
  const none = { result: null, shownOptions: null, temporalPresentation: null };
  const unsaid = {
    settlementKind: "timedOut",
    transcriptText: null,
    transcriptEventSequence: null,
  };
  const [first, ...others] = ui.fields;
  const button = (changed: Changes) => ({ fields: [{ ...first, ...changed }, ...others] });
  for (const [answer, form] of [
    [{ result: listOf(5) }],
    [{ result: listOf(5, 10) }],
    [{ shownOptions: [0, 0] }],
    [{ shownOptions: [null, 1] }],
    [{ shownOptions: [0] }],
    [{}, { hint: "Tip" }],
    [{}, { submit: { text: "OK" } }],
    [{ ...none, transcriptText: "Stop" }, { cancel: { text: "Stop" } }],
    [{ ...none, ...unsaid }, { timeout: { milliseconds: 1, onTimeout: "cancel" } }],
    [{}, button({ value: listOf(5) })],
    [{}, button({ id: "7" })],
    [{}, button({ options: ["Off", "On"] })],
  ] as const)
    assert.equal(kept(answer, form), false, JSON.stringify([answer, form]));
});

test("a question of toggles alone is refused as it opens where no answer to it could be sent", async () => {
  // (the line `✗ …, ✗ B, ✗ C` has 18 bytes beside the first label)
  const fits = 65_536 - 18;
  for (const ask of [
    (label: string) => `askChoices "${label}", "B", "C"`,
    (label: string) =>
      `askForm fields: { A: { value: false, text: "${label}" }, B: false, C: false }`,
  ]) {
    const open = async (length: number) =>
      (await started(`let picked = ${ask("x".repeat(length))}\nexit`)).session;
    complete(await open(fits), "form", { kind: "submit" });
    const { failure } = (await open(fits + 1)).view();
    assert.deepEqual(
      [failure?.code, failure?.message],
      [
        "TSR052",
        "The answer to this question would show every label in one line of more than 65,536 bytes of UTF-8, which cannot be sent. Shorten the labels, or split the question.",
      ],
    );
  }
});

test("askChoices of texts and numbers needs a list declared with a union type, and outside data is checked as it is stored", async () => {
  const codes = (source: string) =>
    compileSource(`${source}\nexit`).diagnostics.map(({ code }) => code);
  const both = 'askChoices 1: "One", "two"';
  const typed = await asked(`let picked: (integer | string)[] = ${both}`, [press(0), press(1)]);
  assert.deepEqual(typed.given, listOf(1, "two"));
  assert.deepEqual(
    codes(
      `function count(items: (integer | string)[]) { return items.length }\nsay count(${both})`,
    ),
    [],
  );
  assert.deepEqual(
    compileSource(`let picked = ${both}\nexit`).diagnostics.map(({ code, message }) => [
      code,
      message,
    ]),
    [
      [
        "TSV044",
        "The buttons of this askChoices return a whole number (integer) or text (string). To keep both, put the type of the list 'picked' before '=' in the declaration, as in ': (integer | string)[]', or give every button a value of one type.",
      ],
    ],
  );
  assert.deepEqual(codes('let picked: integer[] = askChoices "A", "B"'), ["TSV041"]);
  // (a text that may differ each time is still one that surely comes)
  assert.deepEqual(
    codes('let last: string = load("last", default: "A")\nlet picked = askChoices last, 5: "Five"'),
    ["TSV044"],
  );
  assert.deepEqual(codes('let picked: string = askChoices "A", "B"'), ["TSV041"]);
  assert.deepEqual(codes('let picked = askChoices "A", "B"\nlet n: integer = picked[0]'), [
    "TSV041",
  ]);
  const outside = await played(
    'let names = fromJson("[1, 2]", default: null)\nlet picked: string[] = askChoices names, "B"\nexit',
    [RUN, press(0), SUBMIT, RUN],
    { warnings: ["TSV041", "TSV041", "TSV078"] },
  );
  assert.equal(stateAt(outside).failure?.code, "TSR058");
  // (so is the key of a dict that is not surely empty)
  const key = await played(
    'let d = dict{}\nd["a"] = "A"\nlet picked = askChoices d, 5: "Five"\nexit',
    [RUN, press(0), SUBMIT, RUN],
    { warnings: ["TSV041"] },
  );
  assert.equal(stateAt(key).failure?.code, "TSR058");
});

test("a wrong askChoices is a compile error that says what to write", () => {
  const errors = (source: string) =>
    compileSource(`${source}\nexit`).diagnostics.map(({ code, message }) => `${code} ${message}`);
  const needs = `TSP032 askChoices needs its buttons, as in 'askChoices "Rope", "Cane", message: "Which toys?"'.`;
  const only = (shown: string) =>
    `TSV029 The only option of askChoices must be a list, set or dict of buttons, but '${shown}' is text (string). For one button, write it in a list, as in 'askChoices ["Rope"]'. If it is the question, write it after the buttons, as in 'askChoices "Rope", "Cane", message: "Which toys?"'.`;
  for (const [source, message] of [
    ["let a = askChoices", needs],
    ['let a = askChoices message: "Which?"', needs],
    ['let a = askChoices "Which toys?"', only('"Which toys?"')],
    ['let a = askChoices rope: "Rope"', only('"Rope"')],
    [
      "let a = askChoices []",
      "TSV029 A choice needs at least one button, but every list, set or dict given to it is empty.",
    ],
    [
      'let a = askChoices "A", "B", prefill: "A"',
      "TSV043 'prefill:' takes a list of the values to check, such as [5, 10], but this is text (string).",
    ],
    [
      'let a = askChoices "A", "B", message: "One?", message: "Two?"',
      `TSP032 askChoices takes one 'message:', before or after all its options, as in 'askChoices "Soft", "Hard", message: "How?"'.`,
    ],
    // (the answer is what the ask is for, as at askChoice)
    [
      'askChoices "A", "B"',
      "TSP016 Only function or method calls may be used as expression statements.",
    ],
    [
      'if askChoices "A", "B" { say "x" }',
      `TSV043 A condition must be true or false (boolean), but 'askChoices "A", "B"' is a list. Check its length instead.`,
    ],
  ] as const)
    assert.deepEqual(errors(source), [message], source);
  // A host cannot configure the engine's name as its own.
  for (const option of ["builtins", "globals"] as const)
    assert.ok(
      compileSource('let a = askChoices "A", "B"\nexit', {
        [option]: ["askChoices"],
      }).diagnostics.some(({ code }) => code === "TSV001"),
      option,
    );
});
