import assert from "node:assert/strict";
import { testPlace } from "../../helpers/resume-place.js";
import test from "node:test";

import { generateJavaScript } from "../../../src/compiler/javascript/generate.js";
import type { FreshRuntimeOptions } from "../../../src/runtime/snapshot/state.js";
import {
  createFreshGeneratedSession,
  type GeneratedRuntimeSession,
} from "../../../src/runtime/chain/session.js";
import { compileValidPlan as compiled } from "../../helpers/compile-valid-plan.js";
import { loadPlay } from "../../helpers/expected-play/trace.js";

/** `source`'s generated build and a fresh session of it with `fresh`, run to its first stop. */
async function started(source: string, fresh: FreshRuntimeOptions = {}) {
  const plan = compiled(source);
  const build = await loadPlay(plan, generateJavaScript(plan));
  const session = createFreshGeneratedSession(build, fresh);
  session.run();
  /** The start and end offsets of the statement `session` waits at. */
  const waitingAt = (waiting: GeneratedRuntimeSession) => {
    const { place } = waiting.view();
    const span = place === null ? undefined : build.awaits.get(testPlace(place))?.span;
    assert.ok(span !== undefined, "the session waits at an await of the plan");
    return [span.start.offset, span.end.offset];
  };
  return { session, waitingAt };
}

/** Where `text` stands in `source`: its start and end offsets. */
const offsets = (source: string, text: string) => [
  source.indexOf(text),
  source.indexOf(text) + text.length,
];

test("a session's view shows the waiting interaction's provenance, and writing to the view changes nothing", async () => {
  const source =
    'speaker mistress { name: "Mistress" }\nlet answer = askText as mistress hint: "Type here"\nexit';
  const { session, waitingAt } = await started(source);
  assert.equal(session.view().status, "waiting");
  const before = session.exportSave();
  const mistress = session
    .inspectState()
    .state.speakers.find((speaker) => speaker.identifier === "mistress");
  assert.notEqual(mistress, undefined);
  const action = session.view().foregroundAction;
  assert.ok(action?.kind === "interaction");
  assert.equal(action.interactionKind, "text");
  assert.equal(action.target, "standardChat");
  assert.equal(action.speakerId, mistress?.id);
  assert.ok(action.ui.kind === "text");
  assert.equal(action.ui.hint, "Type here");
  assert.deepEqual(waitingAt(session), offsets(source, 'askText as mistress hint: "Type here"'));

  // Writing to a view, whether or not the view accepts the write, cannot change the session.
  Reflect.set(action.ui, "hint", "changed in view");
  const again = session.view().foregroundAction;
  assert.ok(again?.kind === "interaction" && again.ui.kind === "text");
  assert.equal(again.ui.hint, "Type here");
  assert.equal(session.exportSave(), before);
});

test("a session shows its pacing settings, a reading time's deadline and skip policy, and the waiting say", async () => {
  const source =
    'speaker guide { displayName: "Guide" }\nsay unskippable "hello there"\nsay as guide "one two three"\nexit';
  const settings = { baseDelayMs: 1000, delayPerWordMs: 200, delayPerCharacterMs: 10 };
  const { session, waitingAt } = await started(source, { initialSessionTimeMs: 100, ...settings });
  assert.equal(session.view().status, "waiting");
  assert.deepEqual(session.inspectState().state.chatPacingSettings, settings);
  assert.deepEqual(session.view().backgroundActions, []);
  const gate = session.view().foregroundAction;
  assert.ok(gate?.kind === "chatPacingGate");
  // First say: 100 + 1000 + max(2 words * 200, 11 characters * 10).
  assert.equal(gate.deadlineMs, 1500);
  assert.equal(gate.skippable, false);
  assert.deepEqual(waitingAt(session), offsets(source, 'say unskippable "hello there"'));

  // After the reading time, the second say waits for its own: 1000 + max(3 words * 200, 13 characters * 10).
  session.observeTime(gate.deadlineMs, []);
  session.run();
  const second = session.view().foregroundAction;
  assert.ok(second?.kind === "chatPacingGate");
  assert.equal(second.deadlineMs - second.createdAtMs, 1600);
  // The platform default is skippable.
  assert.equal(second.skippable, true);
  assert.deepEqual(waitingAt(session), offsets(source, 'say as guide "one two three"'));
});
