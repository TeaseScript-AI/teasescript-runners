// Conditions, timer labels and repeat counts of long operator chains generate in a small stack, and the modules of the
// conditions and the counts run: split from growth.test.ts for its time (#7283).

import assert from "node:assert/strict";
import { childTest as test } from "../helpers/child-bound.js";
import { inSmallStack } from "./growth-helpers.js";

test("a condition of 8,000 operators generates in a small stack, in an if and in a while, and its module runs", async () => {
  // A left-nested `and` chain over a literal: one flat block of statements that grows with the chain. Its operators give
  // more lines than one `push` takes as spread arguments in that stack.
  assert.equal(
    await inSmallStack(`
      const condition = operatorChain("and", "true", 8_000);
      const entries = [];
      for (const source of ["if " + condition + " { exit }\\nexit", "while " + condition + " { break }\\nexit"])
        entries.push((await recordProgram(generateJavaScript(compiledPlan(source)))).calls.map((call) => call.entry));
      answer(entries);`),
    '[["exit"],["exit"]]',
  );
});

test("a timer's label of 8,000 operators generates in a small stack, its statements more than one push takes there as spread arguments", async () => {
  assert.equal(
    await inSmallStack(`
      const plan = compiledPlan('timer 1 s "$' + "{" + operatorChain("and", "true", 8_000) + '}"\\nexit');
      answer(generateJavaScript(plan).module.includes("rt.timerLabel("));`),
    "true",
  );
});

test("a repeat's count of 16,000 operators generates in a small stack, and its module runs its one round", async () => {
  // A left-nested `otherwise` chain over a literal, generated as one flat block; its value is its first `1` (V30 §18),
  // the count of one round (V30 §23).
  assert.equal(
    await inSmallStack(`
      const source = "repeat " + operatorChain("otherwise", "1", 16_000) + ' {\\n  say "r", instant\\n}\\nexit';
      answer(await wrongPlay(compiledPlan(source), source, [...says("r"), closing()]));`),
    "null",
  );
});
