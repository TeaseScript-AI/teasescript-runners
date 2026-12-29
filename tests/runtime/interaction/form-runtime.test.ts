import assert from "node:assert/strict";
import baseTest from "node:test";

import { normalizeOpaqueColor } from "../../../src/color.js";
import { generateJavaScript } from "../../../src/compiler/javascript/generate.js";
import type { FormUi } from "../../../src/plan/model.js";
import { formSummaryOf } from "../../../src/runtime/actions/form/submission.js";
import { isFormUi } from "../../../src/runtime/actions/form/ui-state.js";
import type { RuntimeFormStateSnapshot } from "../../../src/runtime/actions/model.js";
import {
  createFreshGeneratedSession,
  type GeneratedRuntimeSession,
  restoreGeneratedSession,
} from "../../../src/runtime/chain/session.js";
import { DEFAULT_TEMPORAL_CONTEXT } from "../../../src/temporal.js";
import { compileValidPlan } from "../../helpers/compile-valid-plan.js";
import { loadPlay } from "../../helpers/expected-play/trace.js";
import { onFork } from "./interaction-play.js";
import { skipping } from "../../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

// Forms on generated code. Each operation below runs on a fork of the session it is given (`onFork`), so a test may
// take several ways from one stop, and compares sessions by their saves.

/** A form's generated build: a fresh session of it, and the restore of a save on it. */
type Form = {
  readonly fresh: () => GeneratedRuntimeSession;
  readonly restore: (text: string) => GeneratedRuntimeSession;
};

/**
 * The build of a script that asks `request`'s form, its named options written as an object, after `prefix`, and binds
 * the form's result to `result`: an `askBooleans` request for one with `texts`, else an `askForm` request.
 */
async function formPlan(request: string, prefix = ""): Promise<Form> {
  const options = request.trim().slice(1, -1);
  const ask = options.trimStart().startsWith("texts:")
    ? `askBooleans(${options.replace("defaults:", "prefill:")})`
    : `askForm(${options})`;
  const plan = compileValidPlan(`${prefix}let result = ${ask}\nexit`);
  const build = await loadPlay(plan, generateJavaScript(plan));
  return {
    fresh: () => createFreshGeneratedSession(build, {}),
    restore: (text) => restoreGeneratedSession(build, text),
  };
}

const SETTINGS = `{
  hint: "Change values, then continue",
  submit: { text: "Continue", background: "seagreen" },
  fields: {
    enabled: false,
    access: { value: true, text: "Access", options: [{ value: false, text: "Off", background: "firebrick" }, { value: true, text: "On", background: "seagreen" }] },
    intensity: [{ text: "Low", background: "seagreen" }, { text: "Medium", background: "orange" }, { text: "High", background: "red" }],
    level: { type: "cycle", options: ["Low", "Medium", "High"], value: "Medium", text: "Level" },
    impact: { value: 5, min: 1, max: 10, text: "Impact" },
    weight: 2.5,
    name: "Ada",
    day: toDate("2026-10-05"),
    note: { type: "text", optional: true, hint: "Anything else?" },
    count: { type: "integer" }
  }
}`;

/** A function whose result the compiler does not know, so a form built from it is checked when it opens. */
const DYNAMIC = "function dynamic(value) {\n    return value\n}\n";

/** A fresh session of `plan` run to its first stop. */
function opened(plan: Form): GeneratedRuntimeSession {
  const session = plan.fresh();
  session.run();
  return session;
}

/** A fresh session of `plan` run to its form, which it must open. */
function started(plan: Form): GeneratedRuntimeSession {
  const session = opened(plan);
  assert.equal(session.view().status, "waiting", session.view().failure?.message);
  return session;
}

function stateOf(session: GeneratedRuntimeSession) {
  return session.inspectState().state;
}

function pendingForm(session: GeneratedRuntimeSession): {
  actionId: number;
  ui: FormUi;
  form: RuntimeFormStateSnapshot;
} {
  const action = stateOf(session).foregroundAction;
  assert.ok(
    action?.kind === "interaction" && action.ui.kind === "form" && action.form !== undefined,
  );
  return { actionId: action.actionId, ui: action.ui, form: action.form };
}

function updateInteraction(
  _plan: Form,
  session: GeneratedRuntimeSession,
  request: Parameters<GeneratedRuntimeSession["updateInteraction"]>[0],
) {
  return onFork(session, (fork) => fork.updateInteraction(request));
}

function completeAction(
  _plan: Form,
  session: GeneratedRuntimeSession,
  request: Parameters<GeneratedRuntimeSession["completeAction"]>[0],
) {
  return onFork(session, (fork) => fork.completeAction(request));
}

function update(plan: Form, session: GeneratedRuntimeSession, edit: Record<string, unknown>) {
  return updateInteraction(plan, session, {
    actionId: pendingForm(session).actionId,
    actionKind: "interaction",
    interactionKind: "form",
    update: edit,
  });
}

/** Applies edits that must each be accepted, and returns the session after the last. */
function edited(plan: Form, session: GeneratedRuntimeSession, edits: Record<string, unknown>[]) {
  let current = session;
  for (const edit of edits) {
    const result = update(plan, current, edit);
    assert.ok(
      result.outcome.kind === "updated" || result.outcome.kind === "unchanged",
      `${JSON.stringify(edit)}: ${JSON.stringify(result.outcome)}`,
    );
    assert.deepEqual(result.events, []);
    current = result.session;
  }
  return current;
}

function submit(plan: Form, session: GeneratedRuntimeSession) {
  return completeAction(plan, session, {
    actionId: pendingForm(session).actionId,
    actionKind: "interaction",
    interactionKind: "form",
    payload: { kind: "submit" },
  });
}

/** A fork of `session` run to its next stop. */
function run(_plan: Form, session: GeneratedRuntimeSession) {
  return onFork(session, (fork) => ({ outcome: null, events: fork.run().events }));
}

/** A fork of `session` run to its end, which must be its `exit`. */
function runUntilExit(plan: Form, session: GeneratedRuntimeSession) {
  const ended = run(plan, session);
  assert.equal(ended.session.view().status, "halted");
  return ended;
}

/** A fork of `session` that observed the scene time `nowMs`. */
function observeTime(_plan: Form, session: GeneratedRuntimeSession, nowMs: number) {
  return onFork(session, (fork) => fork.observeTime(nowMs, []));
}

function binding(session: GeneratedRuntimeSession, name: string) {
  return session.inspectState().chain[0]?.bindings.find((candidate) => candidate.name === name)
    ?.value;
}

/** Asserts that the two sessions save alike. */
function sameSave(
  actual: GeneratedRuntimeSession,
  expected: GeneratedRuntimeSession,
  label = "",
): void {
  assert.equal(actual.exportSave(), expected.exportSave(), label);
}

/** `session`'s save, read back on `plan`'s build, which must save as the original. */
function roundTrip(plan: Form, session: GeneratedRuntimeSession): GeneratedRuntimeSession {
  const restored = plan.restore(session.exportSave());
  sameSave(restored, session);
  return restored;
}

test("a form opens with each field's kind, label, colours, and start, and its save reads back", async () => {
  const plan = await formPlan(SETTINGS);
  const snapshot = started(plan);
  const { ui, form } = pendingForm(snapshot);
  assert.equal(ui.hint, "Change values, then continue");
  assert.deepEqual(ui.submit, { text: "Continue", background: normalizeOpaqueColor("seagreen") });
  assert.deepEqual(
    ui.fields.map((field) => [field.id, field.kind, field.text]),
    [
      ["enabled", "boolean", "enabled"],
      ["access", "boolean", "Access"],
      ["intensity", "cycle", "intensity"],
      ["level", "cycle", "Level"],
      ["impact", "integer", "Impact"],
      ["weight", "number", "weight"],
      ["name", "text", "name"],
      ["day", "date", "day"],
      ["note", "text", "note"],
      ["count", "integer", "count"],
    ],
  );
  const access = ui.fields[1]!;
  assert.ok(access.kind === "boolean");
  assert.deepEqual(
    access.options?.map((option) => [option.value, option.background]),
    [
      [false, normalizeOpaqueColor("firebrick")],
      [true, normalizeOpaqueColor("seagreen")],
    ],
  );
  assert.deepEqual(ui.fields[4], {
    id: "impact",
    text: "Impact",
    kind: "integer",
    optional: false,
    min: 1,
    max: 10,
    hint: null,
  });
  // Toggles hold their state, cycles their option index, and typed fields their value or null while unset.
  assert.deepEqual(form, {
    values: [
      false,
      true,
      0,
      1,
      5,
      2.5,
      "Ada",
      { kind: "date", year: 2026, month: 10, day: 5 },
      null,
      null,
    ],
    editor: null,
  });
  roundTrip(plan, snapshot);
});

test("edits change only the form's answers, absolutely, and refused ones change nothing", async () => {
  const plan = await formPlan(SETTINGS);
  const first = started(plan);
  const before = first.exportSave();
  let snapshot = edited(plan, first, [
    { kind: "select", fieldId: "enabled", optionIndex: 1 },
    { kind: "select", fieldId: "access", optionIndex: 0 },
    { kind: "select", fieldId: "intensity", optionIndex: 2 },
  ]);
  assert.equal(first.exportSave(), before, "an update does not mutate its input");
  assert.deepEqual(pendingForm(snapshot).form.values.slice(0, 3), [true, false, 2]);
  // A repeated selection is harmless.
  const repeated = update(plan, snapshot, { kind: "select", fieldId: "enabled", optionIndex: 1 });
  assert.equal(repeated.outcome.kind, "unchanged");
  assert.equal(stateOf(snapshot).nextEventSequence, stateOf(first).nextEventSequence);
  assert.equal(snapshot.view().status, "waiting");

  // The composer opens with the field's value, keeps any draft text, and commits only a valid answer.
  snapshot = edited(plan, snapshot, [{ kind: "edit", fieldId: "impact" }]);
  assert.deepEqual(pendingForm(snapshot).form.editor, { fieldId: "impact", text: "5" });
  for (const [text, message] of [
    ["2.5", "That is wrong. I asked for a whole number."],
    ["11", "That is wrong. Impact must be from 1 to 10."],
    ["", "That is wrong. Impact needs a value."],
  ] as const) {
    const drafted = edited(plan, snapshot, [{ kind: "draft", fieldId: "impact", text }]);
    const refused = update(plan, drafted, { kind: "commit", fieldId: "impact" });
    assert.deepEqual(refused.outcome, { kind: "invalidPayload", message }, text);
    sameSave(refused.session, drafted, text);
  }
  // Switching to another field or submitting first commits the draft; an invalid draft, also a blank one for a
  // required field, refuses both, so a cleared value is never submitted unnoticed.
  let drafted = snapshot;
  for (const text of ["-", "", "  "]) {
    drafted = edited(plan, snapshot, [{ kind: "draft", fieldId: "impact", text }]);
    const blocked = update(plan, drafted, { kind: "select", fieldId: "enabled", optionIndex: 0 });
    assert.equal(blocked.outcome.kind, "invalidPayload", text);
    sameSave(blocked.session, drafted, text);
    const unsent = submit(plan, drafted);
    assert.equal(unsent.outcome.kind, "invalidPayload", text);
    sameSave(unsent.session, drafted, text);
  }
  drafted = edited(plan, snapshot, [
    { kind: "draft", fieldId: "impact", text: " 7 " },
    { kind: "edit", fieldId: "weight" },
  ]);
  assert.equal(pendingForm(drafted).form.values[4], 7);
  assert.deepEqual(pendingForm(drafted).form.editor, { fieldId: "weight", text: "2.5" });
  // Dismissing drops the draft and keeps the last value; blank text unsets an optional field.
  drafted = edited(plan, drafted, [
    { kind: "draft", fieldId: "weight", text: "9" },
    { kind: "dismiss", fieldId: "weight" },
    { kind: "edit", fieldId: "note" },
    { kind: "draft", fieldId: "note", text: "Later" },
    { kind: "commit", fieldId: "note" },
    { kind: "commit", fieldId: "note" },
  ]);
  assert.deepEqual(pendingForm(drafted).form, {
    values: [
      true,
      false,
      2,
      1,
      7,
      2.5,
      "Ada",
      { kind: "date", year: 2026, month: 10, day: 5 },
      "Later",
      null,
    ],
    editor: null,
  });
  drafted = edited(plan, drafted, [{ kind: "clear", fieldId: "note" }]);
  assert.equal(pendingForm(drafted).form.values[8], null);
  assert.deepEqual(update(plan, drafted, { kind: "clear", fieldId: "name" }).outcome, {
    kind: "invalidPayload",
    message: "That is wrong. name needs a value.",
  });
  for (const malformed of [
    { kind: "select", fieldId: "missing", optionIndex: 0 },
    { kind: "select", fieldId: "level", optionIndex: 3 },
    { kind: "select", fieldId: "impact", optionIndex: 0 },
    { kind: "edit", fieldId: "enabled" },
    { kind: "draft", fieldId: "name", text: "Bo" },
    { kind: "select", fieldId: "enabled", optionIndex: 1, extra: true },
    { kind: "reset", fieldId: "enabled" },
  ]) {
    const result = update(plan, drafted, malformed);
    assert.equal(result.outcome.kind, "invalidPayload", JSON.stringify(malformed));
    sameSave(result.session, drafted);
  }
});

test("submitting requires every required field and returns the answers once, with every field's state", async () => {
  const plan = await formPlan(SETTINGS);
  let snapshot = started(plan);
  const missing = submit(plan, snapshot);
  assert.deepEqual(missing.outcome, {
    kind: "invalidPayload",
    message: "That is wrong. count needs a value.",
  });
  sameSave(missing.session, snapshot);
  snapshot = edited(plan, snapshot, [
    { kind: "select", fieldId: "level", optionIndex: 2 },
    { kind: "edit", fieldId: "count" },
    { kind: "draft", fieldId: "count", text: "3" },
  ]);
  // The draft being edited is part of the submission.
  const submitted = submit(plan, snapshot);
  assert.equal(submitted.outcome.kind, "completed");
  assert.deepEqual(
    submitted.events.map((event) => (event.kind === "playerTranscript" ? event.text : event.kind)),
    [
      "✗ enabled, Access: On, intensity: Low, Level: High, Impact: 5, weight: 2.5, name: Ada, day: 2026-10-05, note: Not set, count: 3",
      "actionCompleted",
    ],
  );
  // The Playroom rebuilds the same summary, one line per field, from the settlement, and none from a foreign result.
  const completion = submitted.events.find((event) => event.kind === "actionCompleted");
  assert.ok(
    completion?.kind === "actionCompleted" &&
      completion.settlement.actionKind === "interaction" &&
      completion.settlement.ui.kind === "form",
  );
  const { ui, result, shownOptions, temporalPresentation } = completion.settlement;
  // The settlement records the option each cycle showed and the presentation of the answers.
  assert.deepEqual(shownOptions, [null, null, 0, 2, null, null, null, null, null, null]);
  const presentation = DEFAULT_TEMPORAL_CONTEXT.presentation;
  assert.deepEqual(temporalPresentation, presentation);
  assert.deepEqual(
    formSummaryOf(ui, result, shownOptions, presentation)?.map((line) =>
      line.kind === "toggle" ? `${line.label} ${line.on}` : `${line.label}: ${line.value}`,
    ),
    [
      "enabled false",
      "Access: On",
      "intensity: Low",
      "Level: High",
      "Impact: 5",
      "weight: 2.5",
      "name: Ada",
      "day: 2026-10-05",
      "note: Not set",
      "count: 3",
    ],
  );
  assert.equal(formSummaryOf(ui, { kind: "list", items: [] }, shownOptions, presentation), null);
  // A shown option must be an option of its cycle with its answer as value, and only a cycle shows one.
  for (const shown of [
    [null, null, 0, 1, null, null, null, null, null, null],
    [null, null, 0, 9, null, null, null, null, null, null],
    [0, null, 0, 2, null, null, null, null, null, null],
    [null, null, 0, 2],
    null,
  ])
    assert.equal(formSummaryOf(ui, result, shown, presentation), null, JSON.stringify(shown));
  const actionId = pendingForm(snapshot).actionId;
  const repeated = completeAction(plan, submitted.session, {
    actionId,
    actionKind: "interaction",
    interactionKind: "form",
    payload: { kind: "submit" },
  });
  assert.equal(repeated.outcome.kind, "alreadySettled");
  const late = updateInteraction(plan, submitted.session, {
    actionId,
    actionKind: "interaction",
    interactionKind: "form",
    update: { kind: "select", fieldId: "enabled", optionIndex: 1 },
  });
  assert.deepEqual(late.outcome, { kind: "staleAction", actionId });
  // The handoff survives a save before the script consumes it.
  const finished = runUntilExit(plan, roundTrip(plan, submitted.session)).session;
  assert.deepEqual(binding(finished, "result"), {
    kind: "object",
    properties: [
      { name: "enabled", value: false },
      { name: "access", value: true },
      { name: "intensity", value: "Low" },
      { name: "level", value: "High" },
      { name: "impact", value: 5 },
      { name: "weight", value: 2.5 },
      { name: "name", value: "Ada" },
      { name: "day", value: { kind: "date", year: 2026, month: 10, day: 5 } },
      { name: "note", value: null },
      { name: "count", value: 3 },
    ],
  });
});

test("every interim edit, including a draft, survives a save and resumes as if uninterrupted", async () => {
  const plan = await formPlan(SETTINGS);
  const edits = [
    { kind: "select", fieldId: "enabled", optionIndex: 1 },
    { kind: "edit", fieldId: "impact" },
    { kind: "draft", fieldId: "impact", text: "1" },
    { kind: "draft", fieldId: "impact", text: "1e" },
    { kind: "draft", fieldId: "impact", text: "9" },
    { kind: "edit", fieldId: "count" },
    { kind: "draft", fieldId: "count", text: "-" },
    { kind: "draft", fieldId: "count", text: "-4" },
  ];
  let direct = started(plan);
  let restored = roundTrip(plan, direct);
  for (const edit of edits) {
    direct = edited(plan, direct, [edit]);
    restored = roundTrip(plan, edited(plan, restored, [edit]));
    sameSave(restored, direct, JSON.stringify(edit));
  }
  assert.deepEqual(pendingForm(restored).form.editor, { fieldId: "count", text: "-4" });
  const finishedDirect = runUntilExit(plan, submit(plan, direct).session);
  const finishedRestored = runUntilExit(plan, roundTrip(plan, submit(plan, restored).session));
  sameSave(finishedRestored.session, finishedDirect.session);
});

test("a submitted form lists toggles that are off, and answers too long for one line are refused", async () => {
  const listPlan = await formPlan(`{ texts: ["A", "B"], defaults: [false, false] }`);
  const nothing = submit(listPlan, started(listPlan));
  assert.deepEqual(
    nothing.events.flatMap((event) => (event.kind === "playerTranscript" ? [event.text] : [])),
    ["✗ A, ✗ B"],
  );
  const notesPlan = await formPlan(
    `{ fields: { first: { type: "text", text: "First" }, second: { type: "text", text: "Second" } } }`,
  );
  const long = "x".repeat(40_000);
  const drafted = edited(notesPlan, started(notesPlan), [
    { kind: "edit", fieldId: "first" },
    { kind: "draft", fieldId: "first", text: long },
    { kind: "edit", fieldId: "second" },
    { kind: "draft", fieldId: "second", text: long },
  ]);
  const refused = submit(notesPlan, drafted);
  assert.deepEqual(refused.outcome, {
    kind: "invalidPayload",
    message: "That is wrong. These answers are too long to send at once.",
  });
  sameSave(refused.session, drafted);
});

// A boolean list with repeated texts, one toggled, is asked from source in ask-form.test.ts ("askBooleans asks …").
test("a dict form keeps its keys and order", async () => {
  const dictPlan = await formPlan(
    `{ fields: dict { "12": { value: 5, min: 1, max: 10, text: "Rope" }, "3": { value: 2, text: "Cuffs" } } }`,
  );
  const dictForm = submit(dictPlan, started(dictPlan));
  assert.equal(dictForm.outcome.kind, "completed");
  assert.deepEqual(binding(runUntilExit(dictPlan, dictForm.session).session, "result"), {
    kind: "dict",
    entries: [
      { key: "12", value: 5 },
      { key: "3", value: 2 },
    ],
  });
});

test("a timer block suspends the form with its draft, which takes no edits until the block returns", async () => {
  // A field before the edited one, so the draft kept is not the first field's.
  const plan = await formPlan(
    `{ fields: { enabled: false, name: "Ada" } }`,
    "timer async 1 s {\n  wait 1 s\n}\n",
  );
  const snapshot = edited(plan, started(plan), [
    { kind: "edit", fieldId: "name" },
    { kind: "draft", fieldId: "name", text: "Bo" },
  ]);
  const { actionId } = pendingForm(snapshot);
  const interrupted = roundTrip(plan, run(plan, observeTime(plan, snapshot, 1500).session).session);
  assert.equal(stateOf(interrupted).foregroundAction?.kind, "delay");
  const inert = updateInteraction(plan, interrupted, {
    actionId,
    actionKind: "interaction",
    interactionKind: "form",
    update: { kind: "commit", fieldId: "name" },
  });
  assert.deepEqual(inert.outcome, { kind: "suspendedAction", actionId });
  const resumed = run(plan, observeTime(plan, interrupted, 2500).session).session;
  assert.equal(pendingForm(resumed).actionId, actionId);
  assert.deepEqual(pendingForm(resumed).form.editor, { fieldId: "name", text: "Bo" });
});

test("a form that cannot be built fails when it opens, with a message that names the field", async () => {
  const cases: readonly (readonly [string, string, string?])[] = [
    [
      `{ impact: { type: "intger" } }`,
      "askForm field 'impact': unknown type 'intger' (use 'integer').",
    ],
    [
      `{ impact: { type: "integer", min: 10, max: 1 } }`,
      "askForm field 'impact': min 10 exceeds max 1.",
    ],
    [
      `{ impact: { type: "integer", value: 12, min: 1, max: 10 } }`,
      "askForm field 'impact': its value 12 is outside from 1 to 10.",
    ],
    [
      `{ level: { type: "cycle", options: ["Low", "High"], value: "Mid" } }`,
      `askForm field 'level': its value is "Mid", which is not one of its options: "Low", "High".`,
    ],
    [
      `{ level: mixed }`,
      "askForm field 'level': the options of a cycle must all have the same type, but these hold text (string) and a whole number (integer).",
      'let mixed: (string | integer)[] = ["Low", 2]\n',
    ],
    [
      `{ on: { value: true, options: ["Yes", "No"] } }`,
      "askForm field 'on': a toggle's options are one with value: false and one with value: true.",
    ],
    [
      `{ on: { value: true, optional: true } }`,
      "askForm field 'on': optional: is for fields typed in the composer, not a toggle.",
    ],
    [
      `{ name: { type: "text", min: 1 } }`,
      "askForm field 'name': min: is for integer and number fields, not a text field.",
    ],
    [
      `{ name: { value: "Ada", label: "Name" } }`,
      "askForm field 'name': unknown property 'label'. A field has type, value, text, options, optional, min, max, hint, background, and description.",
    ],
    [
      `{ when: { type: "date", value: "2026-10-05" } }`,
      `askForm field 'when': a date field cannot start as text (string) "2026-10-05". Convert the text with the toDate function.`,
    ],
    // A failure inside a field's options also names the field.
    [
      `{ level: { type: "cycle", options: [{ text: "Low", background: "not-a-colour" }] } }`,
      `askForm field 'level': A button background must be an opaque CSS colour, such as "#336699", but this is text (string) "not-a-colour".`,
    ],
    // A text start longer than any answer would make a form that could not be saved.
    [
      `{ name: long + "x" }`,
      "askForm field 'name': its text is longer than an answer may be (65536 UTF-8 bytes).",
      'let long = "x".repeat(65536)\n',
    ],
  ];
  // A row's third entry is the setup only that row reads.
  for (const [fields, message, prefix = ""] of cases) {
    const plan = await formPlan(`{ fields: dynamic(${fields}) }`, `${DYNAMIC}${prefix}`);
    const snapshot = opened(plan);
    assert.equal(snapshot.view().status, "failed", fields);
    assert.equal(snapshot.view().failure?.message, message, fields);
    roundTrip(plan, snapshot);
  }
  // The longest text start opens, and the form can be saved.
  const longest = await formPlan(`{ fields: { name: "x".repeat(65536) } }`);
  roundTrip(longest, started(longest));
  const empty = await formPlan(`{ fields: dynamic(dict {}) }`, DYNAMIC);
  assert.equal(opened(empty).view().failure?.message, "A form needs at least one field.");
});

test("isFormUi narrows only a form UI whose accessible name is a form's", async () => {
  const plan = await formPlan(SETTINGS);
  const action = stateOf(started(plan)).foregroundAction;
  assert.ok(action?.kind === "interaction" && action.ui.kind === "form");
  assert.equal(isFormUi(action.ui), true);
  for (const accessibleName of [
    null,
    42,
    { kind: "text" },
    { kind: "text", text: 1 },
    { kind: "text", text: " " },
    { kind: "localizedDefault", key: "password" },
    { kind: "other", text: "Form" },
  ])
    assert.equal(isFormUi({ ...action.ui, accessibleName }), false, JSON.stringify(accessibleName));
  assert.equal(
    isFormUi({ ...action.ui, accessibleName: { kind: "text", text: "Settings" } }),
    true,
  );
});

test("a form with a cancel button cancels as a whole, dropping its edits, and returns null once", async () => {
  const plan = await formPlan(
    `{ fields: { impact: { value: 5, min: 1, max: 10 }, on: false }, cancel: { text: "Back", background: "gray" } }`,
  );
  const opened = started(plan);
  assert.deepEqual(pendingForm(opened).ui.cancel, {
    text: "Back",
    background: normalizeOpaqueColor("gray"),
  });
  // Even text that is not an answer does not hold back the cancellation.
  const drafted = edited(plan, opened, [
    { kind: "select", fieldId: "on", optionIndex: 1 },
    { kind: "edit", fieldId: "impact" },
    { kind: "draft", fieldId: "impact", text: "x" },
  ]);
  const cancel = (snapshot: GeneratedRuntimeSession) =>
    completeAction(plan, snapshot, {
      actionId: pendingForm(opened).actionId,
      actionKind: "interaction",
      interactionKind: "form",
      payload: { kind: "cancel" },
    });
  const cancelled = cancel(drafted);
  assert.equal(cancelled.outcome.kind, "completed");
  assert.deepEqual(
    cancelled.events.map((event) => (event.kind === "playerTranscript" ? event.text : event.kind)),
    ["Back", "actionCompleted"],
  );
  assert.equal(cancel(cancelled.session).outcome.kind, "alreadySettled");
  // A cancelled form showed no options it returns.
  const settlement = stateOf(cancelled.session).lastSettlement;
  assert.equal(
    settlement?.actionKind === "interaction" ? settlement.shownOptions : undefined,
    null,
  );
  const finished = runUntilExit(plan, roundTrip(plan, cancelled.session)).session;
  assert.equal(binding(finished, "result"), null);
  // A settlement that claims a cancellation the form did not offer is rejected.
  const noCancel = await formPlan(`{ fields: { on: false } }`);
  const pending = started(noCancel);
  assert.deepEqual(
    completeAction(noCancel, pending, {
      actionId: pendingForm(pending).actionId,
      actionKind: "interaction",
      interactionKind: "form",
      payload: { kind: "cancel" },
    }).outcome,
    {
      kind: "invalidPayload",
      message: "This form has no cancel button, so it can only be submitted.",
    },
  );
});
