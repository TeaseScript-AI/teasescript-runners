import assert from "node:assert/strict";
import baseTest from "node:test";

import {
  closePlayerRuntimeExport,
  closePlayerRuntimePopup,
  createPlayerRuntimeRestorePoint,
  type PlayerRuntimeSession,
} from "../../player/runtime/runtime-adapter.js";
import { debugNow } from "../helpers/debug-readers.js";
import { playerRuntimeForeground } from "../../player/runtime/runtime-view.js";
import { compileSource } from "../../src/compiler.js";
import { MAX_INTERACTION_AGGREGATE_UTF8_BYTES } from "../../src/interaction-limits.js";
import { validateInstructionPlan } from "../../src/plan/validation.js";
import type { GeneratedBuild } from "../../src/runtime/chain/build.js";
import {
  createFreshGeneratedSession,
  type GeneratedRuntimeSession,
  restoreGeneratedSession,
} from "../../src/runtime/chain/session.js";
import type { GeneratedLibrary } from "../../src/runtime/entries/library.js";
import { compileValidPlan } from "../helpers/compile-valid-plan.js";
import { generatedStart, restoredFrom } from "../helpers/player/generated-builds.js";
import { emittedBuild } from "../helpers/type-core/emitted-build.js";
import { skipping } from "../helpers/player-refusals.js";

const test = skipping(baseTest, import.meta.url);

/** A session of `source`'s generated code, run to its first stop. */
function started(source: string) {
  const plan = compileValidPlan(source);
  assert.equal(validateInstructionPlan(plan).valid, true);
  const build = emittedBuild(plan);
  const session = createFreshGeneratedSession(build, {});
  session.run();
  return { plan, build, session };
}

function pendingExport(session: GeneratedRuntimeSession) {
  const action = session.view().foregroundAction;
  assert.ok(
    action?.kind === "interaction" && action.ui.kind === "export",
    `expected an exportText dialog, got ${action?.kind}`,
  );
  return { ...action, ui: action.ui };
}

function closed(session: GeneratedRuntimeSession, actionId?: number) {
  return session.completeAction({
    actionId: actionId ?? pendingExport(session).actionId,
    actionKind: "interaction",
    interactionKind: "export",
    payload: { kind: "close" },
  });
}

function binding(session: GeneratedRuntimeSession, name: string) {
  return session.inspectState().chain[0]?.bindings.find((candidate) => candidate.name === name)
    ?.value;
}

/** `session`'s save, read back on `build`, which must save as the original. */
function readBack(
  build: GeneratedBuild<GeneratedLibrary>,
  session: GeneratedRuntimeSession,
): GeneratedRuntimeSession {
  const restored = restoreGeneratedSession(build, session.exportSave());
  assert.equal(restored.exportSave(), session.exportSave());
  return restored;
}

function transcript(session: PlayerRuntimeSession): string[] {
  return session.transcriptEntries.flatMap((entry) =>
    entry.kind === "message" ? [`${entry.speakerId}: ${entry.text}`] : [],
  );
}

test("exportText shows its text until the player closes it, with default title and file name, and nothing enters the transcript", async () => {
  let { session } = await generatedStart(
    'say "Before", instant\nlet report = toJson({ rounds: 3 })\nexportText(report, title: "Your report", fileName: "report.json")\nexportText("Plain")\nsay "After", instant\nexit',
  );
  assert.equal(session.state.status, "waiting");
  assert.deepEqual(playerRuntimeForeground(session), {
    kind: "export-text",
    accessibleName: "Continue",
    title: "Your report",
    text: '{"rounds":3}',
    fileName: "report.json",
  });
  assert.equal(debugNow(session, 0).waitingAt?.kind, "export");
  // Only its own close continues it.
  assert.equal(closePlayerRuntimePopup(session), null);
  const first = closePlayerRuntimeExport(session);
  assert.equal(first?.outcome.kind, "completed");
  session = first.session;
  assert.deepEqual(playerRuntimeForeground(session), {
    kind: "export-text",
    accessibleName: "Continue",
    title: "Copy or download",
    text: "Plain",
    fileName: "text.txt",
  });
  const second = closePlayerRuntimeExport(session);
  assert.equal(second?.outcome.kind, "completed");
  session = second.session;
  assert.equal(session.state.status, "halted");
  // Neither the text, its title, nor closing it is a chat message.
  assert.deepEqual(transcript(session), ["narrator: Before", "narrator: After"]);
  assert.equal(closePlayerRuntimeExport(session), null);
});

test("closing exportText publishes its completion without a player transcript event, and nothing else completes it", () => {
  const { build, session } = started('exportText("Done")\nsay "Next", instant\nexit');
  const waiting = session.fork();
  const actionId = pendingExport(session).actionId;
  const close = closed(session);
  assert.equal(close.outcome.kind, "completed");
  assert.deepEqual(
    close.events.map((event) => event.kind),
    ["actionCompleted"],
  );
  const settlement = session.inspectState().state.lastSettlement;
  assert.ok(settlement?.actionKind === "interaction");
  assert.equal(settlement.interactionKind, "export");
  assert.equal(settlement.transcriptText, null);
  assert.equal(settlement.transcriptEventSequence, null);
  assert.equal(settlement.result, null);
  readBack(build, session);
  // Copying and downloading are the Playroom's; only closing completes it.
  for (const payload of [
    { kind: "activate" },
    { kind: "close", copied: true },
    { kind: "submittedText", submittedText: "Done" },
  ]) {
    const before = waiting.exportSave();
    const refused = waiting.completeAction({
      actionId,
      actionKind: "interaction",
      interactionKind: "export",
      payload,
    });
    assert.equal(refused.outcome.kind, "invalidPayload", JSON.stringify(payload));
    assert.equal(waiting.exportSave(), before);
  }
  assert.equal(closed(session, actionId).outcome.kind, "alreadySettled");
});

test("the text, title, and file name are evaluated once, in written order, and the text may be longer than an interaction's text", async () => {
  const long = "x".repeat(MAX_INTERACTION_AGGREGATE_UTF8_BYTES + 1);
  const { build, session } = started(
    `let order: list[string] = []\nfunction part(value: string): string {\n  order.add(value)\n  return value\n}\nlet count = 3\nexportText(part("data"), fileName: part("data.txt"), title: part("Title"))\nexportText("${long}", title: count)\nlet after = order\nexit`,
  );
  assert.deepEqual(pendingExport(session).ui, {
    kind: "export",
    text: "data",
    title: "Title",
    fileName: "data.txt",
    accessibleName: { kind: "localizedDefault", key: "continue" },
  });
  readBack(build, session);
  closed(session);
  session.run();
  // A title is shown text, as in `say`.
  assert.equal(pendingExport(session).ui.title, "3");
  assert.equal(pendingExport(session).ui.text, long);
  readBack(build, session);
  closed(session);
  session.run();
  assert.equal(session.view().status, "halted");
  assert.deepEqual(binding(session, "after"), {
    kind: "list",
    items: ["data", "data.txt", "Title"],
  });

  // The title and file name share the limit of an interaction's text.
  const { session: titled } = await generatedStart(
    `let title = "${long}"\nexportText("short", title: title)\nexit`,
  );
  assert.equal(titled.state.failure?.code, "TSR052");
});

test("a text or file name that is not text fails as the dialog opens", async () => {
  for (const [call, message] of [
    ["exportText(value)", "exportText needs its text as text (string), but this is 42."],
    [
      'exportText("text", fileName: value)',
      "'fileName:' of exportText takes text (string), but this is 42.",
    ],
  ] as const) {
    const { session } = await generatedStart(
      `function show(value) {\n  ${call}\n}\nshow(42)\nexit`,
    );
    assert.equal(session.state.failure?.code, "TSR050", call);
    assert.equal(session.state.failure?.message, message, call);
  }
});

test("a waiting exportText survives a JSON checkpoint and a reload, and closing it continues once", async () => {
  const source =
    'let data = toBase64("ü 😀")\nexportText(data, title: "Your code", fileName: "code.txt")\nsay "After", instant\nexit';
  const { build, session } = started(source);
  const restored = readBack(build, session);
  const original = closed(session);
  const resumed = closed(restored);
  assert.equal(resumed.outcome.kind, "completed");
  assert.deepEqual(resumed.events, original.events);
  assert.deepEqual(restored.run().events, session.run().events);
  assert.deepEqual(restored.inspectState(), session.inspectState());

  // A reload shows it again; the Playroom copies or downloads nothing by itself.
  const { held, session: playing } = await generatedStart(source);
  const reloaded = restoredFrom(held, createPlayerRuntimeRestorePoint(playing));
  assert.deepEqual(playerRuntimeForeground(reloaded), {
    kind: "export-text",
    accessibleName: "Continue",
    title: "Your code",
    text: "w7wg8J+YgA==",
    fileName: "code.txt",
  });
  const after = closePlayerRuntimeExport(reloaded);
  assert.equal(after?.outcome.kind, "completed");
  assert.equal(after.session.state.status, "halted");
  assert.deepEqual(transcript(after.session), ["narrator: After"]);
});

test("a timer block interrupts a waiting exportText, which returns with its identity when the block ends", () => {
  const { build, session } = started(
    'let ticks = 0\ntimer async 1 s {\n  wait 1 s\n  ticks = ticks + 1\n}\nexportText("Keep me")\nlet seen = ticks\nexit',
  );
  const id = pendingExport(session).actionId;
  session.observeTime(1500, []);
  session.run();
  assert.equal(session.view().foregroundAction?.kind, "delay");
  assert.equal(closed(session.fork(), id).outcome.kind, "suspendedAction");
  session.observeTime(2500, []);
  session.run();
  assert.equal(pendingExport(session).actionId, id);
  readBack(build, session);
  closed(session);
  session.run();
  assert.equal(session.view().status, "halted");
  assert.equal(binding(session, "seen"), 1);
});

test("plan validation refuses an exportText instruction that does not prepare its dialog or gives a value", () => {
  const { plan, session } = started(
    'let text = "data"\nexportText(text, title: "Mine")\nexportText("other")\nexit',
  );
  const request = pendingExport(session);

  // A plan always prepares the dialog, and it gives no value.
  const index = plan.instructions.findIndex(
    (instruction) => instruction.kind === "interaction" && instruction.interactionKind === "export",
  );
  const instruction = plan.instructions[index]!;
  assert.ok(instruction.kind === "interaction" && "preparedUi" in instruction);
  const { preparedUi, speakerTemporary, ...rest } = instruction;
  for (const changed of [
    { ...rest, speaker: null, ui: { ...request.ui } },
    { ...instruction, destinationTemporary: speakerTemporary + 100 },
    { ...instruction, preparedUi: { ...preparedUi, extra: 1 } },
  ]) {
    const instructions = plan.instructions.map((item, at) => (at === index ? changed : item));
    assert.equal(
      validateInstructionPlan({ ...plan, instructions }).valid,
      false,
      JSON.stringify(changed),
    );
  }
});

test("the compiler checks exportText's arguments, it gives no value, and its name is reserved", () => {
  const diagnostics = (source: string) =>
    compileSource(`${source}\nexit`).diagnostics.map((diagnostic) => diagnostic.code);
  assert.deepEqual(diagnostics('exportText("a", title: "T", fileName: "a.txt")'), []);
  assert.deepEqual(diagnostics("exportText()"), ["TSV020"]);
  assert.deepEqual(diagnostics('exportText("a", "b")'), ["TSV020"]);
  assert.deepEqual(diagnostics('exportText(title: "T")'), ["TSV020"]);
  assert.deepEqual(diagnostics('exportText(text: "a")'), ["TSV020"]);
  assert.deepEqual(diagnostics('exportText(title: "T", "a")'), ["TSP019"]);
  assert.deepEqual(diagnostics('exportText("a", name: "b")'), ["TSV022"]);
  assert.deepEqual(diagnostics('exportText("a", title: "b", title: "c")'), ["TSV023"]);
  assert.deepEqual(diagnostics('exportText "a"'), ["TSP017"]);
  // The text and file name are text; the title is shown text.
  assert.deepEqual(diagnostics("exportText(42)"), ["TSV043"]);
  assert.deepEqual(diagnostics('exportText(["a"])'), ["TSV043"]);
  assert.deepEqual(diagnostics('exportText("a", fileName: 5)'), ["TSV043"]);
  assert.deepEqual(diagnostics('exportText("a", title: 5)'), []);
  assert.deepEqual(diagnostics('exportText("a", title: ["b"])'), ["TSV040"]);
  // It gives no value, and its name is reserved.
  assert.deepEqual(diagnostics('let shown = exportText("a")'), ["TSV028"]);
  assert.deepEqual(diagnostics("let exportText = 1"), ["TSV001"]);
});
