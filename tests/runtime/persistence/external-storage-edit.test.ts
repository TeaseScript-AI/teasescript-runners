import assert from "node:assert/strict";
import baseTest from "node:test";

import type {
  GeneratedEvent,
  GeneratedRuntimeSession,
} from "../../../src/runtime/chain/session.js";
import type { SerializableRuntimeValue } from "../../../src/values/value-shapes.js";
import { freshPlay, type PlayOptions } from "../../helpers/runtime/emitted-play.js";
import { skipping } from "../../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

// A debugging tool edits the session's script-storage view between host operations (DEBUGGER.md "Playroom Debug"): the
// next `load` the script evaluates returns the edit, and values already loaded keep what they loaded.

function binding(session: GeneratedRuntimeSession, name: string) {
  return session.inspectState().chain[0]?.bindings.find((item) => item.name === name)?.value;
}

function said(events: readonly GeneratedEvent[]): string[] {
  return events.flatMap((event) => (event.kind === "say" ? [event.text] : []));
}

/** A session of `source`'s generated code run to its first stop, and the restore of a save on its build. */
async function start(
  source: string,
  scriptStorage: { key: string; value: SerializableRuntimeValue }[] = [],
  options: PlayOptions = {},
) {
  const { session, restore } = await freshPlay(source, { ...options, scriptStorage });
  session.run();
  return { session, restore };
}

/** What `session` says once it observes `nowMs` and runs on. */
function saidAt(session: GeneratedRuntimeSession, nowMs: number): string[] {
  const observed = session.observeTime(nowMs, []);
  return said([...observed.events, ...session.run().events]);
}

const twoLoads =
  'let first = load("k", default: 0)\nwait 5 s\nlet second = load("k", default: 0)\nsay "${first} ${second}", instant\nexit';

test("the next load returns an edited value, and a value loaded before keeps what it loaded", async () => {
  const { session } = await start(twoLoads, [{ key: "k", value: 1 }]);
  assert.equal(session.view().status, "waiting");
  const before = session.inspectState().state;
  const edited = session.applyExternalStorageEdit({ key: "k", value: 2 });
  assert.deepEqual(edited.outcome, { kind: "applied", key: "k", operation: "set" });
  assert.deepEqual(edited.events, [
    {
      kind: "scriptStorageEdited",
      sequence: before.nextEventSequence,
      key: "k",
      operation: "set",
      currentSessionTimeMs: 0,
      observedSessionTimeMs: 0,
    },
  ]);
  // Only the view and the event counter change; the waiting delay and the loaded value stay.
  const after = session.inspectState().state;
  assert.deepEqual(
    [after.scriptStorage, after.nextEventSequence],
    [[{ key: "k", value: 2 }], before.nextEventSequence + 1],
  );
  assert.deepEqual(
    { ...after, scriptStorage: [], nextEventSequence: 0 },
    { ...before, scriptStorage: [], nextEventSequence: 0 },
  );
  assert.equal(binding(session, "first"), 1);
  assert.deepEqual(saidAt(session, 5_000), ["1 2"]);
});

test("a null value deletes the key, so the next load uses its default", async () => {
  const { session } = await start(twoLoads, [{ key: "k", value: 1 }]);
  const edited = session.applyExternalStorageEdit({ key: "k", value: null });
  assert.deepEqual(edited.outcome, { kind: "applied", key: "k", operation: "delete" });
  assert.deepEqual(session.inspectState().state.scriptStorage, []);
  assert.deepEqual(saidAt(session, 5_000), ["1 0"]);
});

test("an edit stores its own copy, and a key is data, whatever its characters", async () => {
  const { session } = await start(twoLoads);
  const value = { kind: "list" as const, items: [1, "two"] };
  const key = "__proto__ ./ é";
  session.applyExternalStorageEdit({ key, value });
  value.items.push(3);
  assert.deepEqual(session.inspectState().state.scriptStorage, [
    { key, value: { kind: "list", items: [1, "two"] } },
  ]);
});

test("a malformed edit, or one an ended session cannot take, changes nothing", async () => {
  const { session } = await start(twoLoads, [{ key: "k", value: 1 }]);
  const before = session.inspectState();
  for (const request of [
    null,
    "k",
    { key: "k" },
    { key: "k", value: 1, extra: true },
    { key: 1, value: 1 },
    { key: "k", value: Number.NaN },
    { key: "k", value: { kind: "list" } },
    { key: "k", value: { kind: "timerHandle", timerId: 1 } },
  ]) {
    const refused = session.applyExternalStorageEdit(request);
    assert.equal(refused.outcome.kind, "invalidEdit", JSON.stringify(request));
    assert.deepEqual(refused.events, []);
    assert.deepEqual(session.inspectState(), before);
  }
  const ended = await start('say "done", instant\nexit');
  assert.deepEqual(ended.session.applyExternalStorageEdit({ key: "k", value: 1 }).outcome, {
    kind: "invalidState",
    status: "halted",
  });
  const failed = await start(
    "function dynamic(value) {\n    return value\n}\nlet zero = dynamic(0)\nlet broken = 1 / zero\nexit",
  );
  assert.equal(failed.session.view().status, "failed");
  assert.deepEqual(failed.session.applyExternalStorageEdit({ key: "k", value: 1 }).outcome, {
    kind: "invalidState",
    status: "failed",
  });
});

test("while the script's own write waits for the host, the edit waits too, and applies before the script goes on", async () => {
  const { session } = await start(
    'save 1 as "k"\nlet loaded: integer? = load("k", default: null)\nsay "${loaded}", instant\nexit',
    [],
    { persistentScriptStorage: true },
  );
  const write = session.view().foregroundAction;
  assert.equal(write?.kind, "storageWrite");
  assert.deepEqual(session.applyExternalStorageEdit({ key: "k", value: 2 }).outcome, {
    kind: "storageWritePending",
    actionId: write.actionId,
  });
  // The host acknowledges the write without running on, applies the edit, and only then runs the script.
  const stored = session.completeAction({
    actionId: write.actionId,
    actionKind: "storageWrite",
    payload: { kind: "stored" },
  });
  assert.equal(stored.outcome.kind, "completed");
  assert.equal(session.applyExternalStorageEdit({ key: "k", value: 2 }).outcome.kind, "applied");
  assert.deepEqual(said(session.run().events), ["2"]);
});

test("an edit applies at the stop, also while a due timer block has not run yet", async () => {
  const { session } = await start(
    'timer async 1 s {\n  let seen = load("k", default: 0)\n  say "block ${seen}", instant\n}\nwait 5 s\nexit',
  );
  // The observation queues the due block; before the Playroom runs it, the edit applies.
  session.observeTime(2_000, []);
  assert.equal(session.inspectState().state.pendingTimerHandlers.length, 1);
  const edited = session.applyExternalStorageEdit({ key: "k", value: 7 });
  assert.equal(edited.outcome.kind, "applied");
  const event = edited.events[0];
  assert.ok(event?.kind === "scriptStorageEdited");
  assert.equal(event.observedSessionTimeMs, 2_000);
  assert.deepEqual(said(session.run().events), ["block 7"]);
});

test("a save after an edit restores the edited view without applying it again", async () => {
  const { session, restore } = await start(twoLoads, [{ key: "k", value: 1 }]);
  session.applyExternalStorageEdit({ key: "k", value: 2 });
  const restored = restore(session.exportSave());
  assert.deepEqual(restored.inspectState(), session.inspectState());
  const direct = saidAt(session, 5_000);
  assert.deepEqual(saidAt(restored, 5_000), direct);
  assert.deepEqual(restored.inspectState(), session.inspectState());
  assert.deepEqual(direct, ["1 2"]);
});

test("an edit while a timer block waits reaches that block's next load", async () => {
  const { session } = await start(
    'timer async 1 s {\n  wait 5 s\n  let seen = load("k", default: 0)\n  say "block ${seen}", instant\n}\nlet go = showButton "Go"\nexit',
  );
  // At 1 s the block runs and waits inside itself, with the button suspended behind it.
  saidAt(session, 1_000);
  assert.equal(session.view().foregroundAction?.kind, "delay");
  assert.equal(session.applyExternalStorageEdit({ key: "k", value: 3 }).outcome.kind, "applied");
  assert.deepEqual(saidAt(session, 6_000), ["block 3"]);
});
