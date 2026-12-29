import assert from "node:assert/strict";
import { test } from "node:test";
import { judgeSteps, minuteStepFits } from "./timer-ring.mjs";

test("the minute ring's step fails at two pixels (two steps at once) and at a fraction of one", () => {
  assert.deepEqual([1.053, 2, 0.5].map(minuteStepFits), [true, false, false]);
});

test("the five-second ring fails where frames come and it does not step, or steps in the next frame, and not where frames are few", () => {
  // Steps two frames on, then in the next frame (ahead), then none while frames come (three stalls).
  const ring = judgeSteps([0, 16, 33, 50, 67, 83, 100, 117], [0, 33, 50], 0, 120);
  assert.deepEqual([ring.stalls, ring.ahead], [[83, 100, 117], [50]]);
  // No step before the window: a first step two frames late, and none at all, stall from the window's start.
  assert.deepEqual(judgeSteps([0, 16, 33, 50, 67], [67], 0, 70).stalls, [33, 50]);
  assert.deepEqual(judgeSteps([0, 16, 33, 50], [], 0, 60).stalls, [33, 50]);
  const starved = judgeSteps([0, 300, 600, 900], [0, 300, 600, 900], 0, 1000);
  assert.deepEqual(
    [starved.stalls, starved.ahead, starved.judged],
    [[], [], 4],
    "a step at each frame that comes",
  );
});
