import assert from "node:assert/strict";
import baseTest from "node:test";

import type { GeneratedRuntimeSession } from "../../../src/runtime/chain/session.js";
import { runtimeTimedWork } from "../../../src/runtime/operations/timed-work.js";
import { freshPlay } from "../../helpers/runtime/emitted-play.js";
import { skipping } from "../../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

// Script data named like JavaScript object members stays data: in a generated save, each such name is a string, never
// a JavaScript object key.

const PROTOTYPE_NAMES = new Set(["__proto__", "constructor", "hasOwnProperty"]);

type JsonRecord = Record<string, unknown>;

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Every record of a JSON state, visited without recursion. */
function records(root: unknown): JsonRecord[] {
  const found: JsonRecord[] = [];
  const pending: unknown[] = [root];
  for (let value = pending.pop(); value !== undefined; value = pending.pop()) {
    if (Array.isArray(value)) pending.push(...value);
    else if (isRecord(value)) {
      found.push(value);
      pending.push(...Object.values(value));
    }
  }
  return found;
}

function prototypeNamedKeys(save: string): string[] {
  return records(JSON.parse(save)).flatMap((value) =>
    Object.keys(value).filter((key) => PROTOTYPE_NAMES.has(key)),
  );
}

/** What `played` says and saves once it observes its earliest due work and runs on. */
function finish(played: GeneratedRuntimeSession) {
  const observed = played.observeTime(runtimeTimedWork(played.view())[0]!.deadlineMs, []);
  return { events: [...observed.events, ...played.run().events], save: played.exportSave() };
}

test("script data named like JavaScript object members stays values through save and restore", async () => {
  // Speaker and record properties, dict keys written and computed from stored text, a parameter, a variable, a
  // function and storage keys: each name is a string in the state, never a JavaScript object key.
  const written = await freshPlay(
    [
      "speaker vera {",
      '    __proto__: "speaker proto"',
      '    constructor: "speaker maker"',
      "}",
      "global prototype = 1",
      "let constructor = 2",
      "function hasOwnProperty(__proto__) {",
      "    return __proto__ + 1",
      "}",
      'let record = { __proto__: "record proto", constructor: "record maker" }',
      'let table = dict{ __proto__: "dict proto", ["constructor"]: "dict maker" }',
      'let stored = load "__proto__", default: "none"',
      "table[stored] = stored",
      'save table as "constructor"',
      "wait 1 s",
      'say "${record.__proto__} ${table[stored]} ${hasOwnProperty(constructor)} ${vera.__proto__}"',
      "exit",
    ].join("\n"),
    {
      scriptStorage: [{ key: "__proto__", value: "constructor" }],
      // A speaker's property is known only when the script runs, so the text checks it then.
      warnings: ["TSV042", "TSV043"],
    },
  );
  written.session.run();
  const atWait = written.session.exportSave();
  assert.deepEqual(prototypeNamedKeys(atWait), []);
  const continued = finish(written.session);
  assert.equal(written.session.view().status, "halted");
  assert.deepEqual(finish(written.restore(atWait)), continued);
  assert.deepEqual(
    continued.events.flatMap((event) => (event.kind === "say" ? [event.text] : [])),
    ["record proto constructor 3 speaker proto"],
  );

  // The player's answer as a dict key and a property value.
  const { session, restore } = await freshPlay(
    [
      'let answer = askText "Name?"',
      "let table = dict{ seen: answer }",
      "table[answer] = answer",
      "let record = { name: answer }",
      "wait 1 s",
      'say "${table[answer]} ${record.name}"',
      "say table.keys",
      "exit",
    ].join("\n"),
    { seed: 5 },
  );
  session.run();
  const action = session.view().foregroundAction;
  assert.ok(action?.kind === "interaction");
  session.completeAction({
    actionId: action.actionId,
    actionKind: "interaction",
    interactionKind: action.interactionKind,
    payload: { kind: "submittedText", submittedText: "__proto__" },
  });
  session.run();
  const saved = session.exportSave();
  assert.deepEqual(prototypeNamedKeys(saved), []);
  const restored = restore(saved);
  const answered = finish(session);
  assert.deepEqual(finish(restored), answered);
  assert.deepEqual(
    answered.events.flatMap((event) => (event.kind === "say" ? [event.text] : [])),
    ["__proto__ __proto__", '["seen", "__proto__"]'],
  );
  assert.equal(session.view().status, "halted");
  assert.equal(restored.view().status, "halted");
});
