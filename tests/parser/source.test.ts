import assert from "node:assert/strict";
import test from "node:test";

import { createSourcePosition, createSourceSpan } from "../../src/source.js";

test("allows a zero-length span at a boundary", () => {
  const position = createSourcePosition(0, 0, 0);

  assert.deepEqual(createSourceSpan(position, position), { start: position, end: position });
});

test("rejects invalid positions and reversed spans", () => {
  assert.throws(() => createSourcePosition(-1, 0, 0), RangeError);
  assert.throws(() => createSourcePosition(0, 0.5, 0), RangeError);
  assert.throws(() => createSourcePosition(Number.MAX_SAFE_INTEGER + 1, 0, 0), RangeError);
  assert.throws(() => createSourcePosition(0, Number.MAX_SAFE_INTEGER + 1, 0), RangeError);
  assert.throws(() => createSourcePosition(0, 0, Number.MAX_SAFE_INTEGER + 1), RangeError);
  assert.throws(
    () => createSourceSpan(createSourcePosition(2, 0, 2), createSourcePosition(1, 0, 1)),
    RangeError,
  );
});
