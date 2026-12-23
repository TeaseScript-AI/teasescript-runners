// Paths of 20 steps generate one call per step: apart from the growth tests of thousands of operators, so that a run of
// the held tests alone (`tools/test-runner/main-listing.mjs`) does not play those, which take up to 4 GiB (#8435).

import assert from "node:assert/strict";
import baseTest from "node:test";

import { generateJavaScript } from "../../src/compiler/javascript/generate.js";
import { recordProgram } from "./recording-runtime.js";
import { skipping } from "../helpers/core-refusals.js";
import { compiledPlan, STEPS } from "./growth-helpers.js";

const test = skipping(baseTest, import.meta.url);

test("a store through 20 mixed steps, or 20 property steps, generates and makes one call per step", async () => {
  // The path is collected by a loop, where a recursing walk overflowed the stack. Each property step's constant labels
  // its whole prefix, so an all-property path's pool grows with its square.
  for (const mixed of [true, false]) {
    const depth = STEPS;
    const path = mixed ? ".a[0]".repeat(depth / 2) : ".a".repeat(depth);
    const plan = compiledPlan(`global x = h\nx${path}.a = 2\nexit`);
    const { calls } = await recordProgram(generateJavaScript(plan));
    const prepared = calls.map((call) => call.entry).filter((entry) => entry.startsWith("prepare"));
    const steps = mixed
      ? ["prepareProperty", "prepareReceiver", "prepareIndex"]
      : ["prepareProperty"];
    assert.deepEqual(prepared, [
      "prepareGlobal",
      ...Array.from({ length: mixed ? depth / 2 : depth }, () => steps).flat(),
    ]);
  }
});

test("a changing method's receiver of 20 steps generates one call per step, in order", () => {
  // The method step selects the receiver one part per stage of the walk's own stack, so nothing recurses on its length.
  const plan = compiledPlan(`global x = h\nx${".a[0]".repeat(STEPS / 2)}.add(2)\nexit`);
  const { module } = generateJavaScript(plan);
  const entries = Array.from(module.matchAll(/\brt\.(\w+)\(/gu), (match) => match[1]!);
  const start = entries.indexOf("prepareGlobal");
  assert.deepEqual(entries.slice(start, entries.indexOf("release", start) + 1), [
    "prepareGlobal",
    ...Array.from({ length: STEPS / 2 }, () => [
      "prepareProperty",
      "prepareReceiver",
      "prepareIndex",
    ]).flat(),
    "referenceValue",
    "method",
    "release",
  ]);
});
