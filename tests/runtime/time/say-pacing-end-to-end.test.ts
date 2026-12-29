import assert from "node:assert/strict";
import test from "node:test";

import {
  type GeneratedEvent,
  restoreGeneratedSession,
} from "../../../src/runtime/chain/session.js";
import { opened } from "./timer-play.js";

test("mixed wait, interaction, instant, and pacing composition keeps event ordering canonical", async () => {
  const { build, session } = await opened(
    [
      'say "one"',
      "wait 1 s",
      'say "two"',
      'showButton "Continue"',
      'say "now", instant',
      'say "four"',
      "exit",
    ].join("\n"),
  );
  const kinds = (result: { readonly events: readonly GeneratedEvent[] }) =>
    result.events.map((event) => (event.kind === "say" ? event.text : event.kind));
  assert.deepEqual(kinds(session.run()), ["one", "actionRequested"]);
  assert.equal(session.view().foregroundAction?.kind, "chatPacingGate");

  // The wait starts when the reading time ends, so it adds its whole second.
  session.observeTime(1_800, []);
  assert.deepEqual(kinds(session.run()), ["actionRequested"]);
  const delay = session.view().foregroundAction;
  assert.deepEqual(
    delay?.kind === "delay" ? [delay.createdAtMs, delay.deadlineMs] : null,
    [1_800, 2_800],
  );
  assert.deepEqual(kinds(session.observeTime(2_800, [])), ["actionCompleted"]);
  assert.deepEqual(kinds(session.run()), ["two", "actionRequested"]);
  const secondGate = session.view().foregroundAction;
  assert.ok(secondGate?.kind === "chatPacingGate");

  // The buttons appear only after the reading time, and the button's request is the only event then.
  session.observeTime(secondGate.deadlineMs, []);
  assert.deepEqual(kinds(session.run()), ["actionRequested"]);
  const interaction = session.view().foregroundAction;
  assert.ok(interaction?.kind === "interaction");
  assert.equal(interaction.createdAtMs, secondGate.deadlineMs);
  assert.deepEqual(
    kinds(
      session.completeAction({
        actionId: interaction.actionId,
        actionKind: "interaction",
        interactionKind: "button",
        payload: { kind: "activate" },
      }),
    ),
    ["playerTranscript", "actionCompleted"],
  );
  assert.deepEqual(kinds(session.run()), ["now", "four", "actionRequested"]);
  const lastGate = session.view().foregroundAction;
  assert.ok(lastGate?.kind === "chatPacingGate");
  session.observeTime(lastGate.deadlineMs, []);
  assert.deepEqual(kinds(session.run()), ["exit"]);
  assert.equal(session.view().backgroundActions.length, 0);
  restoreGeneratedSession(build, session.exportSave());
});
