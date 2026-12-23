import assert from "node:assert/strict";
import baseTest from "node:test";
import { wholeDuration } from "../../../src/duration.js";
import { compileSource } from "../../../src/compiler.js";
import { generateJavaScript } from "../../../src/compiler/javascript/generate.js";
import {
  createFreshGeneratedSession,
  type GeneratedRuntimeSession,
} from "../../../src/runtime/chain/session.js";
import type { FreshRuntimeOptions } from "../../../src/runtime/snapshot/state.js";
import type { SerializableRuntimeValue } from "../../../src/values/value-shapes.js";
import { compileValidPlan as plan } from "../../helpers/compile-valid-plan.js";
import { loadPlay } from "../../helpers/expected-play/trace.js";
import { freshPlay, playContinued, playValid } from "../../helpers/runtime/emitted-play.js";
import { skipping } from "../../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

const unstorableMessage = (kind: string, nested: boolean) =>
  `save cannot store ${nested ? `this object: it holds ${kind}, which exists` : `${kind}: it exists`} only in the current session. ${kind === "a message handle" ? "Save a message's text with its text property, as in 'save line.text as \"status\"'." : "Save values such as text, numbers, or lists instead."}`;

/**
 * The compact and the bounded spelling of `load`, which behave the same. Without a fallback, the default is `null` and
 * the key is computed, so the load reads stored data of any type.
 */
const loadSpellings = [
  (key: string, fallback?: string) =>
    fallback === undefined
      ? `load ${key} + "", default: null`
      : `load ${key}, default: ${fallback}`,
  (key: string, fallback?: string) =>
    fallback === undefined
      ? `load(${key} + "", default: null)`
      : `load(${key}, default: ${fallback})`,
] as const;

function binding(session: GeneratedRuntimeSession, name: string): SerializableRuntimeValue {
  const found = session.inspectState().chain[0]?.bindings.find((item) => item.name === name);
  assert.ok(found !== undefined, `binding ${name} exists`);
  return found.value;
}

function storageWrite(session: GeneratedRuntimeSession) {
  const action = session.view().foregroundAction;
  assert.ok(action?.kind === "storageWrite");
  return action;
}

const stateOf = (session: GeneratedRuntimeSession) => session.inspectState().state;

/**
 * `source`'s fresh session at no reading time with `fresh`, run to its first stop: its events, and its restore;
 * `source` gives `warnings`.
 */
async function started(
  source: string,
  fresh: FreshRuntimeOptions = {},
  warnings: readonly string[] = [],
) {
  const { session, restore } = await freshPlay(source, { ...fresh, warnings });
  return { session, restore, events: [...session.run().events] };
}

/** `source`'s fresh session at its default reading times, run to its first stop, and its events. */
async function startedPaced(source: string, fresh: FreshRuntimeOptions = {}) {
  const compiled = plan(source);
  const session = createFreshGeneratedSession(
    await loadPlay(compiled, generateJavaScript(compiled)),
    fresh,
  );
  return { session, events: [...session.run().events] };
}

/** The storage write `session` waits at, answered `kind`. */
const acknowledge = (session: GeneratedRuntimeSession, kind = "stored") =>
  session.completeAction({
    actionId: storageWrite(session).actionId,
    actionKind: "storageWrite",
    payload: { kind },
  });

test("host-acknowledged saves seed a new session without losing stored value types", async () => {
  const expected: { key: string; value: SerializableRuntimeValue }[] = [
    { key: "name", value: "Ada" },
    { key: "score", value: 2.5 },
    { key: "enabled", value: false },
    { key: "list", value: { kind: "list", items: [1, null, "two"] } },
    {
      key: "object",
      value: {
        kind: "object",
        properties: [{ name: "nested", value: { kind: "list", items: [true, null] } }],
      },
    },
    { key: "set", value: { kind: "set", items: ["a", "b"] } },
    { key: "range", value: { kind: "range", start: 2, end: 5, inclusive: true } },
    { key: "duration", value: wholeDuration(1_500) },
    { key: "angle", value: { kind: "angle", degrees: 180 } },
  ];
  const recorded: { key: string; value: SerializableRuntimeValue }[] = [];
  const { session: writer } = await started(
    [
      'save "Ada" as "name"',
      'save 2.5 as "score"',
      'save false as "enabled"',
      'let savedList: (integer | string | null)[] = [1, null, "two"]',
      'save savedList as "list"',
      'save { nested: [true, null] } as "object"',
      'save set["a", "b"] as "set"',
      'save 2..=5 as "range"',
      'save 1.5 s as "duration"',
      'save pi rad as "angle"',
      "exit",
    ].join("\n"),
    { persistentScriptStorage: true },
  );
  for (const entry of expected) {
    const action = storageWrite(writer);
    assert.deepEqual({ key: action.key, value: action.value }, entry);
    assert.equal(acknowledge(writer).outcome.kind, "completed");
    recorded.push({ key: action.key, value: action.value });
    writer.run();
  }
  assert.equal(writer.view().status, "halted");
  assert.deepEqual(recorded, expected);
  assert.deepEqual(
    stateOf(writer).scriptStorage,
    [...expected].sort((a, b) => a.key.localeCompare(b.key)),
  );

  const read = playValid(
    [
      ...expected.map(({ key }, index) => `let loaded${index} = load "${key}" + "", default: null`),
      "exit",
    ].join("\n"),
    { scriptStorage: recorded },
  );
  assert.equal(read.status, "halted");
  for (const [index, entry] of expected.entries()) {
    assert.deepEqual(binding(read.session, `loaded${index}`), entry.value, entry.key);
  }
  assert.deepEqual(stateOf(read.session).scriptStorage, stateOf(writer).scriptStorage);
});

test("persistent writes wait with the old view until stored acknowledges the evaluated operands", async () => {
  for (const [command, value, initial] of [
    ['save 2 + 1 as "${key}"', 3, [{ key: "k", value: 1 }]],
    ['delete "${key}"', null, [{ key: "k", value: 1 }]],
    ['save null as "${key}"', null, [{ key: "k", value: 1 }]],
    ['delete "${key}"', null, []],
  ] as const) {
    const { session, events } = await started(
      `let key = "k"\n${command}\nlet loaded = load "k" + "", default: null\nexit`,
      { persistentScriptStorage: true, scriptStorage: initial },
    );
    assert.equal(session.view().status, "waiting", command);
    assert.deepEqual(stateOf(session).scriptStorage, initial, command);
    const action = storageWrite(session);
    assert.deepEqual({ key: action.key, value: action.value }, { key: "k", value });
    assert.deepEqual(session.view().backgroundActions, []);
    assert.equal(events.length, 1);
    const requested = events[0]!;
    assert.ok(requested.kind === "actionRequested");
    assert.deepEqual(requested.action, action);
    assert.equal(action.requestEventSequence, requested.sequence);

    const acknowledged = acknowledge(session);
    assert.ok(acknowledged.outcome.kind === "completed");
    assert.equal(acknowledged.events.length, 1);
    const completed = acknowledged.events[0]!;
    assert.ok(completed.kind === "actionCompleted");
    const settlement = {
      actionId: action.actionId,
      actionKind: "storageWrite",
      settlementKind: "completed",
      outcome: "stored",
      key: "k",
      place: action.place,
      requestEventSequence: requested.sequence,
      completionEventSequence: completed.sequence,
      completedAtMs: 0,
    };
    assert.deepEqual(completed.settlement, settlement);
    assert.deepEqual(acknowledged.outcome.settlement, settlement);
    assert.deepEqual(stateOf(session).lastSettlement, settlement);
    const committed = value === null ? [] : [{ key: "k", value }];
    assert.deepEqual(stateOf(session).scriptStorage, committed);
    session.run();
    assert.equal(session.view().status, "halted");
    assert.equal(binding(session, "loaded"), value);
    assert.deepEqual(stateOf(session).scriptStorage, committed);
  }
});

test("failed persistent saves and deletes keep the old value or absence and allow lazy fallback", async () => {
  for (const command of ['save 2 as "k"', 'delete "k"']) {
    for (const previous of [7, null]) {
      const initial = previous === null ? [] : [{ key: "k", value: previous }];
      const { session } = await started(
        [
          "let calls = 0",
          "function backup { calls += 1\nreturn 9 }",
          command,
          'let plain = load "k" + "", default: null',
          'let withDefault = load "k", default: backup()',
          'let stillMissing = load "k" + "", default: null',
          "exit",
        ].join("\n"),
        { persistentScriptStorage: true, scriptStorage: initial },
      );
      const action = storageWrite(session);
      const failed = acknowledge(session, "failed");
      assert.ok(failed.outcome.kind === "completed");
      assert.deepEqual(stateOf(session).scriptStorage, initial);
      const completed = failed.events.find((event) => event.kind === "actionCompleted");
      assert.ok(completed?.kind === "actionCompleted");
      const { lastSettlement } = stateOf(session);
      assert.deepEqual(lastSettlement, {
        actionId: action.actionId,
        actionKind: "storageWrite",
        settlementKind: "completed",
        outcome: "failed",
        key: "k",
        place: action.place,
        requestEventSequence: action.requestEventSequence,
        completionEventSequence: completed.sequence,
        completedAtMs: 0,
      });
      assert.deepEqual(completed.settlement, lastSettlement);
      assert.deepEqual(failed.outcome.settlement, lastSettlement);
      const finished = session.run();
      assert.equal(session.view().status, "halted");
      assert.equal(binding(session, "plain"), previous);
      assert.equal(binding(session, "withDefault"), previous ?? 9);
      assert.equal(binding(session, "calls"), previous === null ? 1 : 0);
      assert.equal(binding(session, "stillMissing"), previous);
      assert.deepEqual(stateOf(session).scriptStorage, initial);
      assert.deepEqual(
        failed.events
          .filter((event) => event.kind === "developerWarning")
          .map(({ code, message }) => ({ code, message })),
        [
          {
            code: "TSW014",
            message: `${command.startsWith("save") ? "save" : "delete"} could not persist "k", so the previous value is kept.`,
          },
        ],
      );
      assert.deepEqual(
        finished.events.filter((event) => event.kind === "developerWarning"),
        [],
      );
    }
  }
});

test("storage write completion rejects invalid payloads and wrong action kinds, then settles only once", async () => {
  const { session } = await started('save 2 as "k"\nexit', { persistentScriptStorage: true });
  const action = storageWrite(session);
  const request = { actionId: action.actionId, actionKind: "storageWrite" };
  const before = session.inspectState();
  for (const payload of [null, {}, { kind: "unknown" }]) {
    const invalid = session.completeAction({ ...request, payload });
    assert.equal(invalid.outcome.kind, "invalidPayload");
    assert.deepEqual(session.inspectState(), before);
    assert.deepEqual(invalid.events, []);
  }
  const wrong = session.completeAction({
    ...request,
    actionKind: "interaction",
    payload: { kind: "stored" },
  });
  assert.equal(wrong.outcome.kind, "wrongActionKind");
  assert.deepEqual(session.inspectState(), before);
  assert.deepEqual(wrong.events, []);
  const completion = { ...request, payload: { kind: "stored" } };
  assert.equal(session.completeAction(completion).outcome.kind, "completed");
  const settled = session.inspectState();
  const repeated = session.completeAction(completion);
  assert.deepEqual(repeated.outcome, {
    kind: "alreadySettled",
    settlement: settled.state.lastSettlement,
  });
  assert.deepEqual(session.inspectState(), settled);
  assert.deepEqual(repeated.events, []);
});

test("default session-local storage changes immediately without actions, events, or warnings", () => {
  const result = playValid(
    'save 1 as "z"\nsave 2 as "a"\nlet saved = load "z" + "", default: null\ndelete "z"\nlet deleted = load "z" + "", default: null\nexit',
  );
  assert.equal(result.status, "halted");
  const state = stateOf(result.session);
  assert.equal(state.scriptStoragePersistent, false);
  assert.equal(binding(result.session, "saved"), 1);
  assert.equal(binding(result.session, "deleted"), null);
  assert.deepEqual(state.scriptStorage, [{ key: "a", value: 2 }]);
  assert.equal(state.foregroundAction, null);
  assert.deepEqual(state.backgroundActions, []);
  assert.deepEqual(
    result.events.map(({ kind }) => kind),
    ["exit"],
  );
});

test("pending persistent writes complete identically after a save", async () => {
  for (const kind of ["stored", "failed"]) {
    const { session, restore, events } = await started(
      'save [1, null] as "list"\nlet loaded = load "list" + "", default: null\nexit',
      { persistentScriptStorage: true },
    );
    const restored = restore(session.exportSave());
    assert.deepEqual(restored.inspectState(), session.inspectState());
    const directCompletion = acknowledge(session, kind);
    const restoredCompletion = acknowledge(restored, kind);
    assert.equal(directCompletion.outcome.kind, "completed");
    assert.deepEqual(restoredCompletion, directCompletion);
    const direct = session.run();
    const resumed = restored.run();
    assert.equal(restored.view().status, "halted");
    assert.deepEqual(restored.inspectState(), session.inspectState());
    assert.deepEqual(
      [...events, ...restoredCompletion.events, ...resumed.events],
      [...events, ...directCompletion.events, ...direct.events],
    );
  }
});

test("a due timer block waits for the write and reads the acknowledged value at its due scene time", async () => {
  const { session } = await started(
    [
      "let seen = null",
      "let elapsed = null",
      "let clock = timer async 20 s",
      'timer async 1 s { seen = load "k" + "", default: null\nelapsed = clock.elapsed }',
      'save 2 as "k"',
      "wait 10 s",
      "exit",
    ].join("\n"),
    { persistentScriptStorage: true, scriptStorage: [{ key: "k", value: 1 }] },
    [],
  );
  const action = storageWrite(session);
  assert.equal(session.observeTime(5_000, []).outcome.kind, "observed");
  session.run();
  assert.equal(session.view().status, "waiting");
  assert.deepEqual(storageWrite(session), action);
  assert.equal(stateOf(session).currentSessionTimeMs, 1_000);
  assert.equal(stateOf(session).observedSessionTimeMs, 5_000);
  assert.equal(binding(session, "seen"), null);
  assert.deepEqual(stateOf(session).scriptStorage, [{ key: "k", value: 1 }]);
  assert.equal(session.observeTime(6_000, []).outcome.kind, "observed");
  assert.equal(stateOf(session).currentSessionTimeMs, 1_000);
  assert.equal(stateOf(session).observedSessionTimeMs, 6_000);
  assert.equal(acknowledge(session).outcome.kind, "completed");
  const { lastSettlement } = stateOf(session);
  assert.ok(lastSettlement?.actionKind === "storageWrite");
  assert.equal(lastSettlement.completedAtMs, 1_000);
  assert.equal(binding(session, "seen"), null);
  session.run();
  assert.equal(binding(session, "seen"), 2);
  assert.deepEqual(binding(session, "elapsed"), { kind: "duration", milliseconds: 1_000 });
  assert.equal(stateOf(session).currentSessionTimeMs, 6_000);
  assert.equal(stateOf(session).observedSessionTimeMs, 6_000);
});

test("a final save runs on into exit after acknowledgement, also after a reading time", async () => {
  for (const [source, scriptStorage] of [
    // The jump past a present load's default lands on the write of the value it read.
    ['save load "k", default: askInteger "Key?" as "k"\nexit', [{ key: "k", value: 2 }]],
    ['say "Before"\nsave 2 as "k"\nexit', []],
  ] as const) {
    const paced = await startedPaced(source, { persistentScriptStorage: true, scriptStorage });
    const { session } = paced;
    let { events } = paced;
    assert.equal(session.view().status, "waiting");
    if (source.startsWith("say")) {
      // The save starts only when the message's reading time ends.
      const gate = session.view().foregroundAction;
      assert.equal(gate?.kind, "chatPacingGate");
      events = [...session.observeTime(gate!.deadlineMs, []).events, ...session.run().events];
    }
    const action = storageWrite(session);
    assert.deepEqual({ key: action.key, value: action.value }, { key: "k", value: 2 });
    assert.deepEqual(
      events.flatMap((event) => (event.kind === "actionRequested" ? [event.action] : [])),
      [action],
    );
    const completed = acknowledge(session);
    assert.equal(completed.outcome.kind, "completed");
    const finished = session.run();
    assert.equal(session.view().status, "halted");
    assert.deepEqual(stateOf(session).scriptStorage, [{ key: "k", value: 2 }]);
    assert.deepEqual(
      [...completed.events, ...finished.events]
        .filter((event) => event.kind === "exit")
        .map(({ kind }) => kind),
      ["exit"],
    );
  }
});

test("absent loads return null or the default without storing it", () => {
  for (const load of loadSpellings) {
    const { session, status } = playValid(
      `let missing = ${load('"k"')}\nlet backup = ${load('"k"', "7")}\nlet stillMissing = ${load('"k"')}\nexit`,
    );
    assert.equal(status, "halted");
    assert.equal(binding(session, "missing"), null);
    assert.equal(binding(session, "backup"), 7);
    assert.equal(binding(session, "stillMissing"), null);
    assert.deepEqual(stateOf(session).scriptStorage, []);
  }
});

test("present loads skip side effects and blocking interactions in defaults", async () => {
  for (const load of loadSpellings) {
    const { session } = await freshPlay(
      [
        'save "Ada" as "name"',
        "let calls = 0",
        'function backup { calls = calls + 1\nreturn "backup" }',
        `let fromFunction = ${load('"name"', "backup()")}`,
        `let fromPrompt = ${load('"name"', 'askText "Your name?"')}`,
        `let fromRandom = ${load('"name"', '["a", "b"].random')}`,
        "exit",
      ].join("\n"),
    );
    const before = stateOf(session).rng;
    const { events } = session.run();
    assert.equal(session.view().status, "halted");
    assert.equal(binding(session, "calls"), 0);
    assert.equal(binding(session, "fromFunction"), "Ada");
    assert.equal(binding(session, "fromPrompt"), "Ada");
    assert.equal(binding(session, "fromRandom"), "Ada");
    // The unused random default draws nothing.
    assert.deepEqual(stateOf(session).rng, before);
    assert.deepEqual(
      events.filter((event) => event.kind === "actionRequested"),
      [],
    );
  }
});

test("an absent load resumes its blocking function default at its wait", async () => {
  for (const load of loadSpellings) {
    const { session } = await playContinued(
      [
        "let calls = 0",
        'function backup { calls = calls + 1\nwait 1 ms\nreturn "Ada" }',
        `let name = ${load('"name"', "backup()")}`,
        `let missing = ${load('"name"')}`,
        "exit",
      ].join("\n"),
    );
    assert.equal(binding(session, "calls"), 1);
    assert.equal(binding(session, "name"), "Ada");
    assert.equal(binding(session, "missing"), null);
    assert.deepEqual(stateOf(session).scriptStorage, []);
  }
});

test("an absent load suspends for askText and resumes after a save", async () => {
  for (const load of loadSpellings) {
    const { session, restore, events } = await started(
      `let name = ${load('"name"', 'askText "Your name?"')}\nlet stillMissing = ${load('"name"')}\nsave name as "name"\nexit`,
    );
    assert.equal(session.view().status, "waiting");
    const action = session.view().foregroundAction;
    assert.ok(action?.kind === "interaction");
    assert.equal(action.interactionKind, "text");
    assert.deepEqual(stateOf(session).scriptStorage, []);
    const restored = restore(session.exportSave());
    assert.deepEqual(restored.inspectState(), session.inspectState());

    const completion = {
      actionId: action.actionId,
      actionKind: "interaction",
      interactionKind: "text",
      payload: { kind: "submittedText", submittedText: "Ada" },
    } as const;
    const directCompletion = session.completeAction(completion);
    const restoredCompletion = restored.completeAction(completion);
    assert.equal(directCompletion.outcome.kind, "completed");
    assert.equal(restoredCompletion.outcome.kind, "completed");
    const direct = session.run();
    const resumed = restored.run();
    assert.equal(restored.view().status, "halted");
    assert.deepEqual(restored.inspectState(), session.inspectState());
    assert.deepEqual(
      [...events, ...restoredCompletion.events, ...resumed.events],
      [...events, ...directCompletion.events, ...direct.events],
    );
    assert.equal(binding(restored, "name"), "Ada");
    assert.equal(binding(restored, "stillMissing"), null);
    assert.deepEqual(stateOf(restored).scriptStorage, [{ key: "name", value: "Ada" }]);
  }
});

test("a chosen default is read when it is evaluated", () => {
  const cases = [
    ['let x = [7, 8]\nsay load("k", default: x) + [x.removeFirst()]', ["[7, 8, 7]"]],
    ['let x = dict { a: 7, b: 8 }\nsay (load("k", default: x))[["a"][x.remove("a") - 7]]', ["7"]],
    // A changing method on the chosen default changes a copy: the calculated receiver's, or generated code's accepted
    // default's.
    ['let x = [7, 8]\nsay load("k", default: x).removeFirst()\nsay x', ["7", "[7, 8]"]],
  ] as const;
  for (const [source, expected] of cases) {
    const result = playValid(`${source}\nexit`);
    assert.equal(result.failure, null, source);
    assert.deepEqual(result.said, expected, source);
  }
});

test("same-session loads see saves and copy nested collections in both directions", () => {
  const { session, status } = playValid(
    [
      "let original = [{ items: [1] }]",
      'save original as "k"',
      "original[0].items.add(2)",
      'let loaded = load "k" + "", default: null',
      "loaded[0].items.add(3)",
      'let reloaded = load("k" + "", default: null)',
      "exit",
    ].join("\n"),
  );
  assert.equal(status, "halted");
  const stored: SerializableRuntimeValue = {
    kind: "list",
    items: [
      { kind: "object", properties: [{ name: "items", value: { kind: "list", items: [1] } }] },
    ],
  };
  assert.deepEqual(binding(session, "reloaded"), stored);
  assert.deepEqual(stateOf(session).scriptStorage, [{ key: "k", value: stored }]);
  assert.deepEqual(binding(session, "original"), {
    kind: "list",
    items: [
      { kind: "object", properties: [{ name: "items", value: { kind: "list", items: [1, 2] } }] },
    ],
  });
  assert.deepEqual(binding(session, "loaded"), {
    kind: "list",
    items: [
      { kind: "object", properties: [{ name: "items", value: { kind: "list", items: [1, 3] } }] },
    ],
  });
});

test("session-local save null and delete remove keys, including an absent key", () => {
  const { session, status } = playValid(
    'save 1 as "k"\nsave null as "k"\nlet afterNull = load "k" + "", default: null\nsave 2 as "k"\nlet replaced = load "k" + "", default: null\ndelete "k"\ndelete "absent"\nlet missing = load "k" + "", default: null\nexit',
  );
  assert.equal(status, "halted");
  assert.equal(binding(session, "afterNull"), null);
  assert.equal(binding(session, "replaced"), 2);
  assert.equal(binding(session, "missing"), null);
  assert.deepEqual(stateOf(session).scriptStorage, []);
});

test("storage operands evaluate in source order, and what a present load or an and does not need is skipped", () => {
  const { session, status } = playValid(
    [
      "let order = []",
      "function mark(value) { order.add(value)\nreturn value }",
      'save mark("value") as mark("key")',
      'let present = load mark("key"), default: mark("unused")',
      'delete mark("key")',
      'let absent = load(mark("missing"), default: mark("default"))',
      // The jump past the unneeded right operand lands on the save's write.
      'save mark("left") == "" and mark("unused") == "" as "both"',
      "exit",
    ].join("\n"),
    // The compiler cannot check here yet the types `mark`'s list receives, nor those of its answers at the storage.
    { warnings: ["TSV078", "TSV078", "TSV078", "TSV078", "TSV078"] },
  );
  assert.equal(status, "halted");
  assert.deepEqual(binding(session, "order"), {
    kind: "list",
    items: ["value", "key", "key", "key", "missing", "default", "left"],
  });
  assert.equal(binding(session, "present"), "value");
  assert.equal(binding(session, "absent"), "default");
  assert.deepEqual(stateOf(session).scriptStorage, [{ key: "both", value: false }]);
});

test("string-producing keys compile and run for save, load, and delete", () => {
  const keys = ["keys[0]", "key", "keyFunction()", "record.key", '"${key}-interpolated"'];
  const { session, status } = playValid(
    [
      'let key = "variable"',
      'let keys = ["indexed"]',
      'let record = { key: "property" }',
      'function keyFunction { return "function" }',
      ...keys.flatMap((key, index) => [
        `save 7 as ${key}`,
        `let loaded${index} = load ${key}, default: null`,
        `delete ${key}`,
      ]),
      "exit",
    ].join("\n"),
  );
  assert.equal(status, "halted");
  for (const index of keys.keys()) assert.equal(binding(session, `loaded${index}`), 7);
  assert.deepEqual(stateOf(session).scriptStorage, []);
});

test("a key the script's own function gives as a number or true is a compile error at each storage command", () => {
  // V30 §25: "A key that the compiler can see is not a string … is a compile error (`TSV038`)"; V30 §11: each call
  // types an unwritten parameter from its argument, so `dynamic(1)` is the integer it returns.
  for (const [key, command] of [
    ["1", "let value = load key, default: null"],
    ["1", "save 7 as key"],
    ["1", "delete key"],
    ["true", "let value = load key, default: null"],
  ]) {
    const source = `function dynamic(input) {\n  return input\n}\nlet key = dynamic(${key})\n${command}\nexit`;
    const at = source.lastIndexOf("key");
    assert.deepEqual(
      compileSource(source).diagnostics.map(({ severity, code, span }) => [
        severity,
        code,
        span.start.offset,
        span.end.offset,
      ]),
      [["error", "TSV038", at, at + "key".length]],
      source,
    );
  }
});

test("a key from outside the script that is a number or true fails with TSR054 and the command's message", () => {
  // (V30 §13: outside data, checked when it runs, with its warning; nothing is stored)
  const number = (use: string) =>
    `Cannot ${use} with key 1: storage keys must be text (string). Use "1" as the key, or convert the number with the toString function.`;
  for (const [key, command, message] of [
    [1, "let value = load hostValue.x, default: null", number("load")],
    [1, "save 7 as hostValue.x", number("save")],
    [1, "delete hostValue.x", number("delete")],
    // A key that is true or false is most often a comparison that the load took as its key.
    [
      true,
      "let value = load hostValue.x, default: null",
      "Cannot load with key true: storage keys must be text (string). If you meant to compare the loaded value, load the value into a variable first and compare the variable.",
    ],
  ] as const) {
    const result = playValid(`${command}\nexit`, {
      globals: { hostValue: { kind: "object", properties: [{ name: "x", value: key }] } },
      warnings: ["TSV043"],
    });
    assert.equal(result.status, "failed", command);
    assert.equal(result.failure?.code, "TSR054", command);
    assert.equal(result.failure?.message, message, command);
    assert.deepEqual(stateOf(result.session).scriptStorage, [], command);
  }
});

// (each refused today where the outside value meets the script's own speaker or message handle; its run must reach the check)
async function savedFallback(declaration: string, value: string) {
  const source = `${declaration}\nsave ${value} as "k"\nexit`;
  const { session } = await started(source, { globals: { hostValue: null } });
  const { status, failure } = session.view();
  assert.equal(status, "failed", source);
  return { failure, storage: stateOf(session).scriptStorage };
}

test("save of a speaker an outside value falls back to fails when the script runs and stores nothing", async () => {
  const { failure, storage } = await savedFallback(
    "speaker vera {}\nlet handle = vera",
    "hostValue otherwise handle",
  );
  assert.equal(failure?.code, "TSV043");
  assert.equal(failure?.message, unstorableMessage("a speaker", false));
  assert.deepEqual(storage, []);
});

test("save of a message handle an outside value falls back to fails when the script runs and stores nothing", async () => {
  for (const value of ["hostValue otherwise handle", "{ nested: [hostValue otherwise handle] }"]) {
    const { failure, storage } = await savedFallback('let handle = say "Shown", instant', value);
    assert.equal(failure?.code, "TSV043", value);
    assert.equal(
      failure?.message,
      unstorableMessage("a message handle", value !== "hostValue otherwise handle"),
    );
    assert.deepEqual(storage, [], value);
  }
});

// V30 §25: a save of a value known to hold a session handle or a speaker is a compile error (TSV043). The script's own
// identity function hides no kind (V30 §11), and a host function's result holding one stops at the boundary (TSR013).
test("a save of a value known to hold a session handle or a speaker is a compile error", () => {
  const unsaveable = (kind: string) =>
    `This value cannot be saved: it holds ${kind}. Speakers, camera views, permanent buttons, and timer, media, or message handles exist only in this session. Save plain data, such as a number, a text, or a list or object of them.`;
  for (const [declaration, value, kind] of [
    ["let handle = timer async 1 s", "handle", "a timer handle"],
    ["let handle = timer async 1 s", "{ nested: [handle] }", "a timer handle"],
    ['let handle = playAudio async "a.mp3"', "handle", "a media handle"],
    ['let handle = playAudio async "a.mp3"', "{ nested: [handle] }", "a media handle"],
    ["speaker vera {}\nlet handle = vera", "{ nested: [handle] }", "a speaker"],
  ] as const) {
    const source = `function dynamic(value) {\n  return value\n}\n${declaration}\nsave dynamic(${value}) as "k"\nexit`;
    const result = compileSource(source);
    assert.equal(result.plan, null, source);
    assert.deepEqual(
      result.diagnostics.map(({ code, message }) => [code, message]),
      [["TSV043", unsaveable(kind)]],
      source,
    );
  }
});

test("save rejects a speaker reference at the top level with the compiler's TSV043", () => {
  const result = compileSource(
    'function dynamic(value) {\n  return value\n}\nspeaker vera {}\nlet handle = vera\nsave dynamic(handle) as "k"\nexit',
  );
  assert.deepEqual(
    result.diagnostics.map(({ severity, code }) => `${severity} ${code}`),
    ["error TSV043"],
  );
});

test("save rejects a message handle at the top level and nested with the compiler's TSV043", () => {
  for (const value of ["handle", "{ nested: [handle] }"]) {
    const source = `function dynamic(value) {\n  return value\n}\nlet handle = say "Shown", instant\nsave dynamic(${value}) as "k"\nexit`;
    assert.deepEqual(
      compileSource(source).diagnostics.map(({ severity, code }) => `${severity} ${code}`),
      ["error TSV043"],
      source,
    );
  }
});

test("a declared load ignores a stored value of another type and uses its default", () => {
  for (const [type, fallback, value, saved] of [
    ["number", "2.5", "stored", 'is text (string) "stored"'],
    ["integer", "7", 1.5, "is a number 1.5"],
    [
      "string[]",
      '["fallback"]',
      { kind: "list", items: ["a", 1] },
      "has a whole number (integer) 1 at [1]",
    ],
    ["integer set", "set[7]", { kind: "set", items: [1, 1.5] }, "has a number 1.5 at [1]"],
    ["date", 'toDate("2026-01-01")', "2026-10-02", 'is text (string) "2026-10-02"'],
    ["time", 'toTime("18:45")', "12:00", 'is text (string) "12:00"'],
    [
      "datetime",
      'toDateTime("2026-01-01T12:00")',
      "2026-10-02T12:00:00Z",
      'is text (string) "2026-10-02T12:00:00Z"',
    ],
  ] satisfies readonly (readonly [string, string, SerializableRuntimeValue, string])[]) {
    const result = playValid(`let value: ${type} = load "k", default: ${fallback}\nexit`, {
      scriptStorage: [{ key: "k", value }],
    });
    assert.equal(result.status, "halted", type);
    const warning = result.events.find((event) => event.kind === "developerWarning");
    assert.equal(warning?.kind === "developerWarning" && warning.code, "TSW016", type);
    assert.match(
      warning?.kind === "developerWarning" ? warning.message : "",
      new RegExp(`but the saved value ${saved.replace(/[()[\]]/gu, "\\$&")}\\.`, "u"),
      type,
    );
    assert.deepEqual(stateOf(result.session).scriptStorage, [{ key: "k", value }], type);
    // The binding is the default's own value, as the default alone gives it.
    assert.deepEqual(
      binding(result.session, "value"),
      binding(playValid(`let value: ${type} = ${fallback}\nexit`).session, "value"),
      type,
    );
  }
});

test("typed load initializers accept matching scalars, collections, integers, and optional types", () => {
  for (const [type, fallback, value] of [
    ["string", '""', "stored"],
    ["boolean", "true", false],
    ["number", "0", 1.5],
    ["integer", "0", 2],
    ["duration", "0 s", wholeDuration(1_500)],
    ["string[]", "[]", { kind: "list", items: ["a", "b"] }],
    ["integer set", "set[]", { kind: "set", items: [1, 2] }],
    ["number?", "null", 3],
  ] satisfies readonly (readonly [string, string, SerializableRuntimeValue])[]) {
    const result = playValid(`let value: ${type} = load "k", default: ${fallback}\nexit`, {
      scriptStorage: [{ key: "k", value }],
    });
    assert.equal(result.status, "halted", type);
    assert.deepEqual(binding(result.session, "value"), value, type);
  }
});

test("a load the compiler cannot type is checked where its value is stored", () => {
  const storage = [{ key: "k", value: "stored" }];
  const failure = (source: string, globals = {}) => {
    const { failure: failed } = playValid(
      `function identity(value) { return value }\n${source}\nexit`,
      { scriptStorage: storage, globals, warnings: ["TSV041"] },
    );
    return [failed?.code, failed?.message];
  };
  // A load checks a default it cannot know, the host's, against its own type before the variable takes it (V30 §25).
  assert.deepEqual(
    failure('let backup: number = load("missing", default: given)', { given: "backup" }),
    [
      "TSR058",
      'Storage key "missing" holds a number or null, so it cannot take text (string) "backup".',
    ],
  );
  assert.deepEqual(failure('let assigned: number = 0\nassigned = load "k" + "", default: 0'), [
    "TSR058",
    `'assigned' holds a number, so it cannot take text (string) "stored".`,
  ]);
  assert.deepEqual(failure('let indirect: number = identity(load "k" + "", default: null)'), [
    "TSR058",
    `'indirect' holds a number, so it cannot take text (string) "stored".`,
  ]);

  const result = playValid(
    'let missing: number? = load("missing" + "", default: null)\nlet text: string = load "k", default: ""\nexit',
    { scriptStorage: storage, warnings: ["TSV041"] },
  );
  assert.equal(result.status, "halted");
  assert.equal(binding(result.session, "missing"), null);
  assert.equal(binding(result.session, "text"), "stored");
  assert.deepEqual(stateOf(result.session).scriptStorage, storage);
});

test("deleting a key keeps every other stored key readable and writable", () => {
  const { session, status } = playValid(
    [
      'save 1 as "a"',
      'save 2 as "b"',
      'save 3 as "c"',
      'delete "a"',
      'save 4 as "d"',
      'save 20 as "b"',
      'let a = load "a" + "", default: null',
      'let b = load "b" + "", default: null',
      'let c = load "c" + "", default: null',
      'let d = load "d" + "", default: null',
      "exit",
    ].join("\n"),
  );
  assert.equal(status, "halted");
  assert.equal(binding(session, "a"), null);
  assert.equal(binding(session, "b"), 20);
  assert.equal(binding(session, "c"), 3);
  assert.equal(binding(session, "d"), 4);
  assert.deepEqual(stateOf(session).scriptStorage, [
    { key: "b", value: 20 },
    { key: "c", value: 3 },
    { key: "d", value: 4 },
  ]);
});

test("save keeps the value it evaluated before its key expression runs", () => {
  for (const source of [
    'let items = [1]\nsave items as "k${items.clear()}"\nlet stored = load "knull" + "", default: null\nexit',
    'let items = [1]\nfunction clearItems { items.clear()\nreturn "knull" }\nsave items as clearItems()\nlet stored = load "knull" + "", default: null\nexit',
  ]) {
    const { session, status } = playValid(source);
    assert.equal(status, "halted");
    const kept = { kind: "list", items: [1] };
    assert.deepEqual(binding(session, "stored"), kept, source);
    assert.deepEqual(stateOf(session).scriptStorage, [{ key: "knull", value: kept }], source);
  }
});

test("a write inside a timer block holds catch-up for the next due block", async () => {
  const { session, restore } = await started(
    [
      "let clock = timer async 20 s",
      "let seen = null",
      'timer async 1 s { save 2 as "k" }',
      "timer async 2 s { seen = clock.elapsed }",
      "wait 10 s",
      "exit",
    ].join("\n"),
    { persistentScriptStorage: true },
    [],
  );
  session.observeTime(5_000, []);
  session.run();
  storageWrite(session);
  assert.equal(stateOf(session).currentSessionTimeMs, 2_000);
  const text = session.exportSave();
  assert.equal(restore(text).exportSave(), text);
  const completed = acknowledge(session);
  assert.ok(
    completed.outcome.kind === "completed" &&
      completed.outcome.settlement.actionKind === "storageWrite",
  );
  assert.equal(completed.outcome.settlement.completedAtMs, 2_000);
  session.run();
  assert.deepEqual(binding(session, "seen"), { kind: "duration", milliseconds: 2_000 });
});

test("an acknowledged save stores its own copy, which later changes to the variable or a loaded value never reach", async () => {
  const nested = (items: number[]): SerializableRuntimeValue => ({
    kind: "list",
    items: [{ kind: "object", properties: [{ name: "items", value: { kind: "list", items } }] }],
  });
  const {
    session: fresh,
    restore,
    events: requested,
  } = await started(
    [
      "let original = [{ items: [1] }]",
      'save original as "k"',
      "original[0].items.add(2)",
      'let loaded = load "k" + "", default: null',
      "loaded[0].items.add(3)",
      'let reloaded = load("k" + "", default: null)',
      "exit",
    ].join("\n"),
    { persistentScriptStorage: true },
  );
  // Also a write restored while it waits: the restored action's value is the one storage takes.
  const restored = restore(fresh.exportSave());
  for (const session of [fresh, restored]) {
    acknowledge(session);
    session.run();
    assert.equal(session.view().status, "halted");
    assert.deepEqual(stateOf(session).scriptStorage, [{ key: "k", value: nested([1]) }]);
    assert.deepEqual(binding(session, "reloaded"), nested([1]));
    assert.deepEqual(binding(session, "original"), nested([1, 2]));
    assert.deepEqual(binding(session, "loaded"), nested([1, 3]));
  }
  // The request the host saw still shows the value as it was saved.
  const request = requested.find((event) => event.kind === "actionRequested");
  assert.ok(request?.kind === "actionRequested" && request.action.kind === "storageWrite");
  assert.deepEqual(request.action.value, nested([1]));
});
