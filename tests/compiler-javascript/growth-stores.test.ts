// Stores of long operator chains and many steps generate, and run where they can: split from growth.test.ts for its
// time (#7283).

import assert from "node:assert/strict";
import baseTest from "node:test";

import { compileProject } from "../../src/compiler.js";
import { generateJavaScript } from "../../src/compiler/javascript/generate.js";
import { speaker } from "../helpers/expected-play/expected-state.js";
import { closing, says } from "./played.js";
import { skipping } from "../helpers/core-refusals.js";
import { wrongPlay, compiledPlan, chain50k } from "./growth-helpers.js";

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
