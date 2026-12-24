import assert from "node:assert/strict";
import test from "node:test";

import { intervalsOf } from "./limits.mjs";

test("each border between two answers is exact, and an answer between them, as wide as a step, is found", () => {
  const answers = (limit) => (limit < 11 ? "none" : limit < 19 ? "poorer" : "whole");
  const asked = new Set();
  const found = intervalsOf(
    (limit) => {
      asked.add(limit);
      return answers(limit);
    },
    32,
    4,
  );
  assert.deepEqual(found, [
    { from: 1, to: 10, answer: "none" },
    { from: 11, to: 18, answer: "poorer" },
    { from: 19, to: 32, answer: "whole" },
  ]);
  assert.ok(asked.size < 32, `${asked.size} limits asked`);
  assert.deepEqual(intervalsOf(answers, 1), [{ from: 1, to: 1, answer: "none" }]);
});
