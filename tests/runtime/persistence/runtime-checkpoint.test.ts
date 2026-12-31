import assert from "node:assert/strict";
import baseTest from "node:test";

import { validateInstructionPlan } from "../../../src/plan/validation.js";
import type { GeneratedRuntimeSession } from "../../../src/runtime/chain/session.js";
import type {
  SerializableRuntimeObject,
  SerializableRuntimeSet,
  SerializableRuntimeValue,
} from "../../../src/values/value-shapes.js";
import { compileValidPlan as plan } from "../../helpers/compile-valid-plan.js";
import { freshPlay, playContinued } from "../../helpers/runtime/emitted-play.js";
import { skipping } from "../../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

// A generated session continued from its save at each stop plays as the uninterrupted one, its values copied whole.

test("uninterrupted and save-resumed plays are identical, the warning shown once", async () => {
  const { events, session } = await playContinued(
    [
      // Without a display-name property, both says use the identifier fallback, so each stop also saves the warning
      // deduplication state.
      'speaker vera { color: "#b784ff" }',
      "speaker vera",
      'let values = set["first", "second", "third"]',
      "let chosen = values.random()",
      'say "Choice: ${chosen}"',
      "wait 1 ms",
      'values.add("fourth")',
      'say "Again: ${values.random()}"',
      "exit",
    ].join("\n"),
    { scenarioName: "general runtime save equivalence", seed: 12345 },
  );
  assert.equal(session.view().status, "halted");
  assert.equal(events.filter((event) => event.kind === "developerWarning").length, 1);
});

function rootValue(session: GeneratedRuntimeSession, name: string): SerializableRuntimeValue {
  const binding = session.inspectState().chain[0]?.bindings.find((item) => item.name === name);
  assert.ok(binding !== undefined);
  return binding.value;
}

function objectProperty(object: SerializableRuntimeObject, name: string): SerializableRuntimeValue {
  const property = object.properties.find((item) => item.name === name);
  assert.ok(property !== undefined);
  return property.value;
}

test("preserves nested deep-copy independence and ordered sets after restore", async () => {
  const { session, restore } = await freshPlay(
    [
      "let original = { nested: [[1]], values: set[3, 1, 2] }",
      "let copied = original",
      "wait 1 ms",
      "copied.nested[0][0] = 9",
      "copied.values.add(4)",
      "wait 1 ms",
      "exit",
    ].join("\n"),
  );
  session.run();
  const completed = restore(session.exportSave());
  completed.observeTime(1, []);
  completed.run();
  // EVIDENCE: the compiled declarations initialize both bindings with object literals before the save.
  const original = rootValue(completed, "original") as SerializableRuntimeObject;
  // EVIDENCE: copied is assigned from the object-valued original binding in the compiled source.
  const copied = rootValue(completed, "copied") as SerializableRuntimeObject;

  assert.deepEqual(objectProperty(original, "nested"), {
    kind: "list",
    items: [{ kind: "list", items: [1] }],
  });
  assert.deepEqual(objectProperty(copied, "nested"), {
    kind: "list",
    items: [{ kind: "list", items: [9] }],
  });
  // EVIDENCE: both `values` properties originate from the `set[3, 1, 2]` literal in the compiled source.
  assert.deepEqual((objectProperty(original, "values") as SerializableRuntimeSet).items, [3, 1, 2]);
  // EVIDENCE: the copied `values` property retains the set kind after the source adds one item.
  assert.deepEqual(
    (objectProperty(copied, "values") as SerializableRuntimeSet).items,
    [3, 1, 2, 4],
  );
});

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

test("plan validation never coerces non-string enumerated fields to text", () => {
  const source = 'let n = 1\ntimer n s\nshowButton "Go"\nexit';
  const compiled = plan(source);
  const index = compiled.instructions.findIndex((instruction) => instruction.kind === "wait");
  const forged: unknown = structuredClone(compiled);
  assert.ok(isRecord(forged) && Array.isArray(forged.instructions));
  const wait: unknown = forged.instructions[index];
  assert.ok(isRecord(wait) && wait.unit === "s");
  assert.equal(validateInstructionPlan(forged).valid, true);
  wait.unit = ["s"];
  assert.equal(validateInstructionPlan(forged).valid, false);

  const sum = plan("let n = 1 + 2\nexit");
  const forgedSum: unknown = structuredClone(sum);
  assert.ok(isRecord(forgedSum) && Array.isArray(forgedSum.instructions));
  const binding: unknown = forgedSum.instructions[0];
  assert.ok(isRecord(binding) && isRecord(binding.value) && binding.value.operator === "+");
  assert.equal(validateInstructionPlan(forgedSum).valid, true);
  binding.value.operator = ["+"];
  assert.equal(validateInstructionPlan(forgedSum).valid, false);
});
