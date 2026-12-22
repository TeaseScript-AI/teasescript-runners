import assert from "node:assert/strict";
import { test } from "node:test";
import { minuteStepFits } from "./timer-ring.mjs";

test("the minute ring's step fails at two pixels (two steps at once) and at a fraction of one", () => {
  assert.deepEqual([1.053, 2, 0.5].map(minuteStepFits), [true, false, false]);
});
