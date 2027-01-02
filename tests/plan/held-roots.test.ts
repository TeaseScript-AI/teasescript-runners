import assert from "node:assert/strict";
import test from "node:test";

import { compileProject } from "../../src/compiler.js";
import { heldRootWrites } from "../../src/plan/held-roots.js";
import type { InstructionPlan } from "../../src/plan/model.js";

function compiled(source: string): InstructionPlan {
  const result = compileProject([{ path: "main.tease", source }]);
  assert.deepEqual(
    result.diagnostics.filter((diagnostic) => diagnostic.severity === "error"),
    [],
  );
  return result.plan!;
}

/** `plan` with `x = 3` in place of instruction `index`. */
function writing(plan: InstructionPlan, index: number): InstructionPlan {
  const span = plan.instructions[index]!.span;
  return {
    ...plan,
    instructions: plan.instructions.map((instruction, each) =>
      each === index
        ? {
            kind: "assign",
            target: { kind: "identifier", name: "x", span },
            value: { kind: "literal", value: 3, span },
            span,
          }
        : instruction,
    ),
  };
}

test("a write of a reference's root is found while the reference is still to be read, not after its last read", () => {
  // In place of the store's validate, which the store reads after, then in place of the clear after the store.
  const store = compiled("let x = { a: 1 }\nx.a = 2\nexit");
  const kinds = store.instructions.map((instruction) => instruction.kind);
  assert.deepEqual(kinds.slice(1, 5), [
    "prepareReference",
    "validateAssignmentTarget",
    "assign",
    "clearTemporary",
  ]);
  assert.deepEqual(heldRootWrites(writing(store, 2)), [2]);
  assert.deepEqual(heldRootWrites(writing(store, 4)), []);
});

test("a write of a picked element's root is found before the loop's start or the return that reads the element", () => {
  const pick = "function pick {\n  return 0\n}\n";
  for (const [source, reader] of [
    ["let x = [[1], [2]]\nfor y in x[pick()] {\n  x = [[4]]\n}\nexit", "loopStart"],
    ["function first(x: list[integer]) {\n  return x[pick()]\n}\nfirst([1])\nexit", "returnValue"],
  ] as const) {
    const plan = compiled(pick + source);
    const prepared = plan.instructions.findIndex(({ kind }) => kind === "prepareReference");
    assert.deepEqual(
      plan.instructions.slice(prepared, prepared + 3).map(({ kind }) => kind),
      ["prepareReference", "callFunction", reader],
    );
    assert.deepEqual(heldRootWrites(plan), []);
    assert.deepEqual(heldRootWrites(writing(plan, prepared + 1)), [prepared + 1]);
  }
});
