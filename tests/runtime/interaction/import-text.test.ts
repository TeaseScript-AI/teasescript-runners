import assert from "node:assert/strict";
import baseTest from "node:test";

import { compileSource } from "../../../src/compiler.js";
import { generateJavaScript } from "../../../src/compiler/javascript/generate.js";
import type { InstructionPlan } from "../../../src/plan/model.js";
import { validateInstructionPlan } from "../../../src/plan/validation.js";
import {
  createFreshGeneratedSession,
  type GeneratedEvent,
  type GeneratedRuntimeSession,
  restoreGeneratedSession,
} from "../../../src/runtime/chain/session.js";
import type { FreshRuntimeOptions } from "../../../src/runtime/snapshot/state.js";
import { compileValidPlan } from "../../helpers/compile-valid-plan.js";
import { loadPlay } from "../../helpers/expected-play/trace.js";
import { eventsOf } from "../entries/hand-written.js";
import { answer as answered, played, RUN, said as saidIn } from "./interaction-play.js";
import { skipping } from "../../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

/*
 * importText (V30 §31, owner decision of 2026-11-29 on #1129): the mirror of exportText, a dialog with a title and an
 * editable field whose Import gives the field's text and whose Cancel gives null (string?). Nothing enters the
 * transcript; the answer is recorded, so a restore and a replay give it again. The owner's decisions of 2026-12-01: the
 * title defaults to "Paste or load", `prefill:` is askText's, and the text not yet imported is kept for a reload.
 */

const NOTES = [
  'let notes = importText(title: "Paste your saved notes")',
  'say notes otherwise "nothing", instant',
  "exit",
].join("\n");

const said = (events: readonly GeneratedEvent[]) =>
  events.flatMap((event) => (event.kind === "say" ? [event.text] : []));

/** A fresh session of `source`'s generated build, seed 7, with `options`, not yet run; and the build, to restore on. */
async function fresh(source: string, options: FreshRuntimeOptions = {}) {
  const plan = compileValidPlan(source);
  const build = await loadPlay(plan, generateJavaScript(plan));
  const session = createFreshGeneratedSession(build, { seed: 7, ...options });
  return { session, restore: (text: string) => restoreGeneratedSession(build, text) };
}

function waiting(session: GeneratedRuntimeSession) {
  const action = session.view().foregroundAction;
  assert.ok(action?.kind === "interaction" && action.interactionKind === "import");
  return action;
}

function answer(session: GeneratedRuntimeSession, payload: Readonly<Record<string, unknown>>) {
  return session.completeAction({
    actionId: waiting(session).actionId,
    actionKind: "interaction",
    interactionKind: "import",
    payload,
  });
}

function draft(session: GeneratedRuntimeSession, update: unknown, interactionKind = "import") {
  return session.updateInteraction({
    actionId: waiting(session).actionId,
    actionKind: "interaction",
    interactionKind,
    update,
  }).outcome.kind;
}

test("importText gives its text or its null, also restored from its save at each stop", async () => {
  for (const [payload, expected] of [
    [{ kind: "import", text: "test" }, ["test"]],
    [{ kind: "cancel" }, ["nothing"]],
  ] as const) {
    const trace = await played(NOTES, [RUN, answered("import", payload), RUN]);
    assert.equal(trace.ending, "halted", payload.kind);
    assert.deepEqual(saidIn(trace), expected, payload.kind);
    assert.equal(
      eventsOf(trace).some((event) => event.kind === "playerTranscript"),
      false,
      payload.kind,
    );
  }
});

test("importText opens its dialog with the title, gives the field's text with LF line breaks, and records it for a repeat and a replay", async () => {
  const { session, restore } = await fresh(NOTES);
  session.run();
  const action = waiting(session);
  assert.deepEqual(action.ui, {
    kind: "import",
    title: "Paste your saved notes",
    accessibleName: { kind: "localizedDefault", key: "continue" },
  });
  assert.equal(action.importDraft, null);
  assert.equal(action.expectedResult, "string");
  const saved = session.exportSave();
  const payload = { kind: "import", text: "line one\r\nline two" };
  const completed = answer(session, payload);
  assert.deepEqual(
    completed.events.map((event) => event.kind),
    ["actionCompleted"],
  );
  // Saved after the answer and before the script reads it, the restored session reads the same text.
  const restored = restore(session.exportSave());
  assert.deepEqual(said(restored.run().events), ["line one\nline two"]);
  assert.deepEqual(said(session.run().events), ["line one\nline two"]);
  const repeated = session.completeAction({
    actionId: action.actionId,
    actionKind: "interaction",
    interactionKind: "import",
    payload,
  });
  const settled = repeated.outcome.kind === "alreadySettled" ? repeated.outcome.settlement : null;
  assert.ok(settled?.actionKind === "interaction", repeated.outcome.kind);
  assert.equal(settled.result, "line one\nline two");
  // A replay: the save taken while it waited, restored, still waits for the same action, and the same answer
  // reaches the same state.
  const replayed = restore(saved);
  assert.equal(waiting(replayed).actionId, action.actionId);
  answer(replayed, payload);
  replayed.run();
  assert.equal(replayed.exportSave(), session.exportSave());
});

test("importText without a title shows 'Paste or load'; its title and prefill are evaluated once, in written order, and a prefill starts the field as askText's", async () => {
  const { session } = await fresh(
    'let order: list[string] = []\nfunction part(value: string): string {\n  order.add(value)\n  return value\n}\nlet notes = importText(prefill: part("Day 1"), title: part("Notes"))\nlet more = importText()\nexit',
  );
  session.run();
  assert.deepEqual(waiting(session).ui, {
    kind: "import",
    title: "Notes",
    prefill: "Day 1",
    accessibleName: { kind: "localizedDefault", key: "continue" },
  });
  answer(session, { kind: "cancel" });
  session.run();
  assert.deepEqual(waiting(session).ui, {
    kind: "import",
    title: "Paste or load",
    accessibleName: { kind: "localizedDefault", key: "continue" },
  });
  const order = session
    .inspectState()
    .chain[0]?.bindings.find((each) => each.name === "order")?.value;
  assert.deepEqual(order, { kind: "list", items: ["Day 1", "Notes"] });
  // A prefill that is null or blank when the dialog opens starts the field empty; saved text starts it with that text.
  const loads =
    'let saved: string? = load("notes", default: null)\nlet notes = importText(prefill: saved)\nexit';
  for (const [stored, text] of [
    [undefined, null],
    [" \n", null],
    ["Day 1\nDay 2", "Day 1\nDay 2"],
  ] as const) {
    const { session: opened } = await fresh(
      loads,
      stored === undefined ? {} : { scriptStorage: [{ key: "notes", value: stored }] },
    );
    opened.run();
    // EVIDENCE: invariant: an import's UI holds its default text when it has one.
    const ui = waiting(opened).ui as { prefill?: string };
    assert.equal(ui.prefill ?? null, text, JSON.stringify(stored));
  }
});

test("the field's text the Playroom stores as the import's draft is kept in a save, and a reload's restore shows it", async () => {
  const { session, restore } = await fresh(
    'let notes = importText(prefill: "Day 1")\nsay notes, instant\nexit',
  );
  session.run();
  const before = session.exportSave();
  // A malformed draft, or one an import does not take, is refused and changes nothing.
  for (const [update, kind, outcome] of [
    [{ kind: "draft", text: 5 }, "import", "invalidPayload"],
    [{ kind: "draft", text: "a", extra: 1 }, "import", "invalidPayload"],
    [{ kind: "select", fieldId: "a", optionIndex: 0 }, "import", "invalidPayload"],
    [{ kind: "draft", text: "a" }, "form", "wrongActionKind"],
  ] as const) {
    assert.equal(draft(session, update, kind), outcome, JSON.stringify(update));
    assert.equal(session.exportSave(), before, JSON.stringify(update));
  }
  // A cleared field is a draft too: it replaces the prefill.
  assert.equal(draft(session, { kind: "draft", text: "" }), "updated");
  assert.equal(waiting(session).importDraft, "");
  assert.equal(draft(session, { kind: "draft", text: "Day 1\r\nDay 2" }), "updated");
  assert.equal(draft(session, { kind: "draft", text: "Day 1\nDay 2" }), "unchanged");
  const restored = restore(session.exportSave());
  assert.equal(waiting(restored).importDraft, "Day 1\nDay 2");
  assert.deepEqual(waiting(restored).ui, waiting(session).ui);
  answer(restored, { kind: "import", text: "Day 1\nDay 2\nDay 3" });
  assert.deepEqual(said(restored.run().events), ["Day 1\nDay 2\nDay 3"]);
});

test("Import takes any text a text may be, as exportText's, and refuses blank text or another payload, which leave it waiting", async () => {
  const long = "a".repeat(100_000);
  const { session, restore } = await fresh(NOTES);
  session.run();
  const before = session.exportSave();
  for (const payload of [
    { kind: "import", text: " \n\t " },
    { kind: "import" },
    { kind: "import", text: "a", extra: 1 },
    { kind: "submittedText", submittedText: "a" },
    { kind: "close" },
  ]) {
    assert.equal(answer(session, payload).outcome.kind, "invalidPayload", JSON.stringify(payload));
    assert.equal(session.exportSave(), before, JSON.stringify(payload));
  }
  assert.equal(answer(session, { kind: "import", text: long }).outcome.kind, "completed");
  const restored = restore(session.exportSave());
  assert.deepEqual(said(restored.run().events), [long]);
  assert.deepEqual(said(session.run().events), [long]);
});

test("today's checker gives importText's value as string?, and a loop around it forgets what a block may change", () => {
  const codes = (source: string) => compileSource(source).diagnostics.map((each) => each.code);
  assert.deepEqual(codes('let n: string = importText(title: "t")\nexit'), ["TSV041"]);
  // ADR 0021 rule 5.5: while importText waits, the timer's block may set `x` to null before the next round reads it.
  const loop = [
    'let x: string? = "a"',
    'timer async 1 s "clock" {',
    "  x = null",
    "}",
    "if x != null {",
    "  repeat 2 {",
    "    let n = x.length",
    '    let t = importText(title: "t")',
    "  }",
    "}",
    "exit",
  ].join("\n");
  assert.deepEqual(codes(loop), ["TSV043"]);
});

test("plan validation admits importText's instruction only prepared, with a destination and its key", () => {
  const plan = compileValidPlan(NOTES);
  const at = plan.instructions.findIndex((each) => each.kind === "interaction");
  const instruction = plan.instructions[at]!;
  assert.ok("preparedUi" in instruction && instruction.preparedUi.kind === "import");
  const { preparedUi, speakerTemporary: _speaker, ...rest } = instruction;
  const changed = (replacement: Record<string, unknown>): InstructionPlan => {
    const instructions = [...plan.instructions];
    // EVIDENCE: fixture: a replacement is plan data that validation reads as outside data and must refuse.
    instructions[at] = replacement as never;
    return { ...plan, instructions };
  };
  assert.equal(validateInstructionPlan(plan).valid, true);
  for (const [name, replacement] of [
    [
      "static",
      {
        ...rest,
        speaker: null,
        ui: { kind: "import", title: "t", accessibleName: preparedUi.accessibleName },
      },
    ],
    ["no destination", { ...instruction, destinationTemporary: null }],
    ["an extra field", { ...instruction, preparedUi: { ...preparedUi, fileNameTemporary: 4 } }],
    [
      "another key",
      {
        ...instruction,
        preparedUi: { ...preparedUi, accessibleName: { kind: "localizedDefault", key: "answer" } },
      },
    ],
    ["another result", { ...instruction, expectedResult: "none" }],
  ] as const)
    assert.equal(validateInstructionPlan(changed(replacement)).valid, false, name);
});
