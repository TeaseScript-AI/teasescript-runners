// Conditions, timer labels and repeat counts of 50,000 operators generate and run: split from growth.test.ts for its
// time (#7283).

import assert from "node:assert/strict";
import baseTest from "node:test";
import { generateJavaScript } from "../../src/compiler/javascript/generate.js";
import { closing, says } from "./played.js";
import { recordProgram } from "./recording-runtime.js";
import { skipping } from "../helpers/core-refusals.js";
import { wrongPlay, compiledPlan, chain50k } from "./growth-helpers.js";

const test = skipping(baseTest, import.meta.url);

test("a condition of 50,000 operators generates in an if and in a while, and its module runs", async () => {
  // A left-nested `and` chain over a literal: one flat block of statements that grows with the chain. Its 50,000
  // operators give more lines than one `push` takes as spread arguments, which overflowed the stack.
  const condition = chain50k("and", "true");
  for (const source of [
    `if ${condition} {\n  exit\n}\nexit`,
    `while ${condition} {\n  break\n}\nexit`,
  ]) {
    const { calls } = await recordProgram(generateJavaScript(compiledPlan(source)));
    assert.deepEqual(
      calls.map((call) => call.entry),
      ["exit"],
      source.slice(0, 20),
    );
  }
});

test("a timer's label of 50,000 operators generates, its statements more than one push takes as spread arguments", () => {
  const plan = compiledPlan(`timer 1 s "\${${chain50k("and", "true")}}"\nexit`);
  assert.match(generateJavaScript(plan).module, /rt\.timerLabel\(/u);
});

test("a repeat's count of 50,000 operators generates, and its module runs its one round", async () => {
  // A left-nested `otherwise` chain over a literal, generated as one flat block; its value is its first `1` (V30 §18),
  // the count of one round (V30 §23).
  const source = `repeat ${chain50k("otherwise", "1")} {\n  say "r", instant\n}\nexit`;
  assert.equal(await wrongPlay(compiledPlan(source), source, [...says("r"), closing()]), null);
});
