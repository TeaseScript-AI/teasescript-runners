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

test("a write of a reference's root is found while the reference is still to be read, not after its last read", () => {
  // `x = 3` in place of the store's validate, which the store reads after, then in place of the clear after the store.
  const store = compiled("let x = { a: 1 }\nx.a = 2\nexit");
  const kinds = store.instructions.map((instruction) => instruction.kind);
  assert.deepEqual(kinds.slice(1, 5), [
    "prepareReference",
    "validateAssignmentTarget",
    "assign",
    "clearTemporary",
  ]);
  const writing = (index: number): InstructionPlan => {
    const span = store.instructions[index]!.span;
    return {
      ...store,
      instructions: store.instructions.map((instruction, each) =>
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
  };
  assert.deepEqual(heldRootWrites(writing(2)), [2]);
  assert.deepEqual(heldRootWrites(writing(4)), []);
});
