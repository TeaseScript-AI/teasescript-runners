import assert from "node:assert/strict";
import test from "node:test";

// The code targets ES2025 (docs/DEVELOPMENT-WORKFLOW.md "Verification"): each ES2025 library member below, one the
// repository uses, type-checks only under that `lib`, and this checks that the Node CI runs implements it too.
test("the ES2025 members the repository uses exist at runtime", () => {
  assert.deepEqual([...new Set([1, 2]).union(new Set([2, 3]))], [1, 2, 3]);
  assert.equal(RegExp.escape("a.b"), "\\x61\\.b");
});
