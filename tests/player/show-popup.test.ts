import assert from "node:assert/strict";
import baseTest from "node:test";

import {
  closePlayerRuntimePopup,
  createPlayerRuntimeRestorePoint,
  observePlayerRuntimeTime,
  playerRuntimeKeptStateJson,
  type PlayerRuntimeSession,
} from "../../player/runtime/runtime-adapter.js";
import type { GeneratedPlayerRunner } from "../../player/runtime/generated-runner.js";
import { debugNow } from "../helpers/debug-readers.js";
import { playerRuntimeForeground } from "../../player/runtime/runtime-view.js";
import { compileSource } from "../../src/compiler.js";
import {
  generatedRunner as started,
  generatedStart,
  restoredFrom,
  saveOf,
} from "../helpers/player/generated-builds.js";
import { keptStateOf } from "../helpers/player/state-values.js";
import { skipping } from "../helpers/player-refusals.js";

const test = skipping(baseTest, import.meta.url);

function pendingPopup(runner: GeneratedPlayerRunner) {
  const action = runner.view().foregroundAction;
  assert.ok(
    action?.kind === "interaction" && action.ui.kind === "popup",
    `expected a popup, got ${action?.kind}`,
  );
  return { ...action, ui: action.ui };
}

function closed(runner: GeneratedPlayerRunner, actionId?: number) {
  return runner.completeAction({
    actionId: actionId ?? pendingPopup(runner).actionId,
    actionKind: "interaction",
    interactionKind: "popup",
    payload: { kind: "activate" },
  });
}

/** The root's value `name` in `save`. */
function binding(save: string, name: string) {
  return keptStateOf(save).values[name];
}

/** The root's value `name` after `runner` runs on to its end. */
function bindingAtEnd(runner: GeneratedPlayerRunner, name: string) {
  runner.run();
  assert.equal(runner.view().status, "halted");
  return binding(saveOf(runner), name);
}

/** A popup's settlement as `save` holds it, and the fields of its UI the tests edit. */
type Saved = {
  lastSettlement: Record<string, unknown>;
  foregroundAction: { ui: Record<string, unknown> };
};

function savedState(save: string): Saved {
  // EVIDENCE: fixture: a save the session just wrote, at a popup or its settlement.
  return (JSON.parse(save) as { state: Saved }).state;
}

function transcript(session: PlayerRuntimeSession): string[] {
  return session.transcriptEntries.flatMap((entry) =>
    entry.kind === "message" ? [`${entry.speakerId}: ${entry.text}`] : [],
  );
}

function observe(session: PlayerRuntimeSession, atMs: number): PlayerRuntimeSession {
  const observed = observePlayerRuntimeTime(session, atMs);
  assert.equal(observed.outcome.kind, "observed");
  return observed.session;
}

function close(session: PlayerRuntimeSession): PlayerRuntimeSession {
  const result = closePlayerRuntimePopup(session);
  assert.equal(result?.outcome.kind, "completed");
  return result.session;
}

function seconds(value: number) {
  return { kind: "duration", milliseconds: value * 1000 };
}

test("showPopup waits until the player closes it with its one button, and nothing enters the transcript", async () => {
  for (const [form, buttonText] of [
    ['showPopup "Task completed"', "OK"],
    ['showPopup("Task completed")', "OK"],
    ['showPopup(message: "Task completed")', "OK"],
    ['showPopup(message: "Task completed", buttonText: "Continue")', "Continue"],
    ['showPopup(buttonText: "Continue", message: "Task completed")', "Continue"],
    ['showPopup("Task completed", buttonText: "Continue")', "Continue"],
  ] as const) {
    let { session } = await generatedStart(
      `say "Before", instant\n${form}\nsay "After", instant\nexit`,
    );
    assert.equal(session.state.status, "waiting", form);
    assert.deepEqual(
      playerRuntimeForeground(session),
      { kind: "popup", accessibleName: "Continue", message: "Task completed", buttonText },
      form,
    );
    assert.equal(debugNow(session, 0).waitingAt?.kind, "popup");
    assert.deepEqual(transcript(session), ["narrator: Before"], form);
    const result = closePlayerRuntimePopup(session);
    assert.equal(result?.outcome.kind, "completed", form);
    session = result.session;
    assert.equal(session.state.status, "halted", form);
    // Neither the message nor the button's text is a chat message.
    assert.deepEqual(transcript(session), ["narrator: Before", "narrator: After"], form);
  }
});

test("showPopup used as a value returns how long the popup was open as a duration, in both forms", async () => {
  for (const form of [
    'let t = showPopup "Stand in the corner. Click when you\'re done."',
    'let t = showPopup "Stand in corner ${n}."',
    'let t = showPopup(message: "Stand in the corner.", buttonText: "Done")',
    'let t = showPopup("Stand in corner ${n}.", buttonText: "Done ${n}")',
  ]) {
    // The popup appears at 1 s and closes at 4 s.
    let { session } = await generatedStart(
      `let n = 2\nwait 1 s\n${form}\nif t < 5 min {\n  say "Back already? Again.", instant\n}\nsay "\${t}", instant\nexit`,
    );
    session = observe(session, 4_000);
    assert.equal(playerRuntimeForeground(session)?.kind, "popup", form);
    session = close(session);
    assert.equal(session.state.status, "halted", form);
    assert.deepEqual(binding(playerRuntimeKeptStateJson(session), "t"), seconds(3), form);
    assert.deepEqual(
      transcript(session),
      ["narrator: Back already? Again.", "narrator: 3 seconds"],
      form,
    );
  }
});

test("a popup whose value is ignored gives none, and the script goes on as before", async () => {
  let { session } = await generatedStart(
    'wait 1 s\nshowPopup "First"\nlet t = showPopup "Second"\nsay "${t}", instant\nexit',
  );
  session = close(observe(session, 2_000));
  const ignored = savedState(playerRuntimeKeptStateJson(session)).lastSettlement;
  assert.equal(ignored.actionKind, "interaction");
  assert.equal(ignored.result, null);
  // The second popup counts from when it appeared, at 2 s.
  session = close(observe(session, 5_000));
  assert.deepEqual(transcript(session), ["narrator: 3 seconds"]);
});

test("a popup's value leaves out the time a block interrupted it, also across a restore while the block runs", async () => {
  // The block runs from 1 s to 3 s while the popup, shown at 0 s, waits; it closes at 4 s.
  const start = await generatedStart(
    'timer async 1 s {\n  wait 2 s\n}\nlet t = showPopup "Wait for me"\nsay "${t}", instant\nexit',
  );
  const session = observe(start.session, 2_000);
  assert.equal(closePlayerRuntimePopup(session), null, "the block's wait is in front");
  const restored = restoredFrom(start.held, createPlayerRuntimeRestorePoint(session));
  for (const current of [session, restored]) {
    const back = observe(current, 3_000);
    assert.equal(playerRuntimeForeground(back)?.kind, "popup");
    assert.deepEqual(transcript(close(observe(back, 4_000))), ["narrator: 2 seconds"]);
  }
});

test("a popup restored while it waits returns the time since it appeared once closed", async () => {
  const source = 'wait 1 s\nlet t = showPopup "Wait"\nsay "${t}", instant\nexit';
  const start = await generatedStart(source);
  const restorePoint = createPlayerRuntimeRestorePoint(observe(start.session, 2_200));
  const restored = restoredFrom(start.held, restorePoint);
  start.held.readSave(playerRuntimeKeptStateJson(restored));
  assert.deepEqual(transcript(close(observe(restored, 3_500))), ["narrator: 2.5 seconds"]);

  // A save between the close and the script reading the value keeps it.
  const { held, runner } = await started('let t = showPopup "Wait"\nexit');
  runner.observeTime(1_500);
  closed(runner);
  const settled = saveOf(runner);
  const again = held.restore(settled);
  assert.equal(saveOf(again), settled);
  assert.deepEqual(bindingAtEnd(again, "t"), seconds(1.5));
});

test("a popup closed in the Playroom gives its elapsed value, and a repeated close is its settlement", async () => {
  let { session } = await generatedStart(
    'wait 1 s\nlet t = showPopup "Wait"\nsay "${t}", instant\nexit',
  );
  session = observe(session, 2_000);
  const popup = pendingPopup(session.engine.runtimeAt(session));
  session = close(observe(session, 3_500));
  const settled = playerRuntimeKeptStateJson(session);
  assert.deepEqual(binding(settled, "t"), seconds(2.5));

  // The runner the Playroom's session holds takes the repeated close.
  const repeated = closed(session.engine.runtimeAt(session), popup.actionId);
  assert.ok(
    repeated.outcome.kind === "alreadySettled" &&
      repeated.outcome.settlement.actionKind === "interaction",
  );
  assert.deepEqual(repeated.outcome.settlement.result, seconds(2.5));
  assert.equal(playerRuntimeKeptStateJson(session), settled);
});

test("closing a popup publishes its completion without a player transcript event", async () => {
  const { held, runner } = await started('showPopup "Done"\nsay "Next", instant\nexit');
  const waiting = saveOf(runner);
  const id = pendingPopup(runner).actionId;
  const close = closed(runner);
  assert.equal(close.outcome.kind, "completed");
  assert.deepEqual(
    close.events.map((event) => event.kind),
    ["actionCompleted"],
  );
  const settled = saveOf(runner);
  const settlement = savedState(settled).lastSettlement;
  assert.equal(settlement.actionKind, "interaction");
  assert.equal(settlement.interactionKind, "popup");
  assert.equal(settlement.transcriptText, null);
  assert.equal(settlement.transcriptEventSequence, null);
  assert.equal(settlement.result, null);
  held.readSave(settled);
  // Only the button closes it; the popup takes no text and no other payload.
  for (const payload of [
    { kind: "submittedText", submittedText: "OK" },
    { kind: "activate", extra: true },
    { kind: "selectedOption", optionIndex: 0 },
  ]) {
    const open = held.restore(waiting);
    const refused = open.completeAction({
      actionId: id,
      actionKind: "interaction",
      interactionKind: "popup",
      payload,
    });
    assert.equal(refused.outcome.kind, "invalidPayload", JSON.stringify(payload));
    assert.equal(saveOf(open), waiting);
  }
  // A repeated close replays its settlement.
  assert.equal(closed(runner, id).outcome.kind, "alreadySettled");
});

test("a computed message and button text are evaluated once, in written order, and shown as text", async () => {
  const { held, runner } = await started(
    'let order: list[string] = []\nfunction part(value: string): string {\n  order.add(value)\n  return value\n}\nlet count = 3\nshowPopup(buttonText: part("Go"), message: part("Done ${count}"))\nshowPopup count\nlet after = order\nexit',
  );
  assert.deepEqual(pendingPopup(runner).ui, {
    kind: "popup",
    message: "Done 3",
    buttonText: "Go",
    accessibleName: { kind: "localizedDefault", key: "continue" },
  });
  held.readSave(saveOf(runner));
  closed(runner);
  runner.run();
  // A number is shown as text, as in `say`.
  assert.equal(pendingPopup(runner).ui.message, "3");
  assert.equal(pendingPopup(runner).ui.buttonText, "OK");
  closed(runner);
  assert.deepEqual(bindingAtEnd(runner, "after"), { kind: "list", items: ["Go", "Done 3"] });
});

test("a waiting popup survives a save and a Playroom restore, and closing it continues once", async () => {
  const source =
    'let name = "Anna"\nshowPopup(message: "Well done, ${name}", buttonText: "Thanks")\nsay "After", instant\nexit';
  const { held, runner } = await started(source);
  const restored = held.restore(saveOf(runner));
  assert.equal(saveOf(restored), saveOf(runner));
  const original = closed(runner);
  const resumed = closed(restored);
  assert.equal(resumed.outcome.kind, "completed");
  assert.deepEqual(resumed.events, original.events);
  runner.run();
  restored.run();
  assert.equal(saveOf(restored), saveOf(runner));

  // A reload restores the Playroom's session with the popup open again.
  const start = await generatedStart(source);
  const reloaded = restoredFrom(start.held, createPlayerRuntimeRestorePoint(start.session));
  assert.deepEqual(playerRuntimeForeground(reloaded), {
    kind: "popup",
    accessibleName: "Continue",
    message: "Well done, Anna",
    buttonText: "Thanks",
  });
  const after = closePlayerRuntimePopup(reloaded);
  assert.equal(after?.outcome.kind, "completed");
  assert.equal(after.session.state.status, "halted");
  assert.deepEqual(transcript(after.session), ["narrator: After"]);
  assert.equal(closePlayerRuntimePopup(after.session), null);
});

test("a timer block interrupts a waiting popup, which returns with its identity when the block ends", async () => {
  const { held, runner } = await started(
    'let ticks = 0\ntimer async 1 s {\n  wait 1 s\n  ticks = ticks + 1\n}\nshowPopup "Wait for me"\nlet seen = ticks\nexit',
  );
  const id = pendingPopup(runner).actionId;
  runner.observeTime(1500);
  runner.run();
  // While the block waits, the popup is suspended: not presented and not closable.
  assert.equal(runner.view().foregroundAction?.kind, "delay");
  assert.equal(closed(runner, id).outcome.kind, "suspendedAction");
  const back = held.restore(saveOf(runner));
  assert.equal(saveOf(back), saveOf(runner));
  back.observeTime(2500);
  back.run();
  assert.equal(pendingPopup(back).actionId, id);
  held.readSave(saveOf(back));
  closed(back);
  assert.equal(bindingAtEnd(back, "seen"), 1);
});

test("the compiler checks showPopup's arguments and its value, and its name is reserved", () => {
  const diagnostics = (source: string) =>
    compileSource(`${source}\nexit`).diagnostics.map((diagnostic) => diagnostic.code);
  assert.deepEqual(diagnostics('showPopup("a", "b")'), ["TSV020"]);
  assert.deepEqual(diagnostics('showPopup("a", message: "b")'), ["TSV020"]);
  assert.deepEqual(diagnostics('showPopup(buttonText: "b")'), ["TSV024"]);
  assert.deepEqual(diagnostics('showPopup("a", title: "b")'), ["TSV022"]);
  assert.deepEqual(diagnostics('showPopup("a", buttonText: "b", buttonText: "c")'), ["TSV023"]);
  // The command form takes only the message.
  assert.deepEqual(diagnostics('showPopup "a", buttonText: "b"'), ["TSP032"]);
  assert.deepEqual(diagnostics("showPopup"), ["TSP012"]);
  // The message and the button's text are shown text.
  assert.deepEqual(diagnostics('showPopup ["a"]'), ["TSV040"]);
  assert.deepEqual(diagnostics('showPopup("a", buttonText: ["b"])'), ["TSV040"]);
  // Its value is a duration in both forms, which needs a message, and its name is reserved.
  assert.deepEqual(diagnostics('let shown: duration = showPopup("a")'), []);
  assert.deepEqual(diagnostics('let shown: string = showPopup "a"'), ["TSV041"]);
  assert.deepEqual(diagnostics('let shown = showPopup "a", buttonText: "b"'), ["TSP032"]);
  assert.deepEqual(diagnostics("let shown = showPopup"), ["TSP012"]);
  assert.deepEqual(diagnostics("let showPopup = 1"), ["TSV001"]);
});
