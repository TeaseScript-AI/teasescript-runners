// Stores of long operator chains and many steps generate, and run where they can: split from growth.test.ts for its
// time (#7283).

import assert from "node:assert/strict";
import baseTest from "node:test";

import { compileProject } from "../../src/compiler.js";
import { generateJavaScript } from "../../src/compiler/javascript/generate.js";
import { speaker } from "../helpers/expected-play/expected-state.js";
import { closing, says } from "./played.js";
import { recordProgram } from "./recording-runtime.js";
import { skipping } from "../helpers/core-refusals.js";
import { wrongPlay, compiledPlan, chain50k, STEPS } from "./growth-helpers.js";

const test = skipping(baseTest, import.meta.url);

test("a store of a sum of 5,000 operators into a speaker's property generates and runs to its say", async () => {
  // The join check walks the value, which overflowed the stack where it recursed.
  const source = `speaker dom {}\ndom.title = ${"1 + ".repeat(5_000)}1\nsay dom.title, instant\nexit`;
  const plan = compileProject([{ path: "main.tease", source }]).plan!;
  assert.equal(
    await wrongPlay(plan, source, [...says("5001"), closing()], {
      globals: { dom: speaker("dom") },
      speakers: { dom: { title: 5001 } },
    }),
    null,
  );
});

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

test("a store whose root, key and value are chains of 50,000 operators or more generates", () => {
  // Each operand's statements are appended one by one: spread into one `push`, they overflowed the stack. A speaker's
  // property keeps the computed root a store, where a list's copy would not. An `otherwise` gives half the statements
  // an `and` does, which a root or a key cannot be.
  const plan = compiledPlan(
    `speaker dom { items: [{ a: 1 }] }\n(${chain50k("otherwise", "r", 100_000)} otherwise dom).items[${chain50k("otherwise", "h", 100_000)}].a = ${chain50k("and", "g")}\nexit`,
  );
  const { module } = generateJavaScript(plan);
  assert.ok(module.includes("rt.prepareValue("));
  assert.ok(module.includes("rt.storeProperty("));
});
