// Stores of long operator chains and many steps generate, and run where they can: split from growth.test.ts for its
// time (#7283).

import assert from "node:assert/strict";
import baseTest from "node:test";

import { compileProject } from "../../src/compiler.js";
import { speaker } from "../helpers/expected-play/expected-state.js";
import { closing, says } from "./played.js";
import { childTest } from "../helpers/child-bound.js";
import { skipping } from "../helpers/core-refusals.js";
import { wrongPlay, inSmallStack } from "./growth-helpers.js";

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

childTest(
  "a store whose root, key and value are chains of 8,000 operators or more generates in a small stack",
  async () => {
    // Each operand's statements are appended one by one: spread into one `push`, they overflow that stack. A speaker's
    // property keeps the computed root a store, where a list's copy would not. An `otherwise` gives half the statements
    // an `and` does, which a root or a key cannot be.
    assert.equal(
      await inSmallStack(`
      const root = operatorChain("otherwise", "r", 16_000);
      const key = operatorChain("otherwise", "h", 16_000);
      const value = operatorChain("and", "g", 8_000);
      const store = "(" + root + " otherwise dom).items[" + key + "].a = " + value;
      const plan = compiledPlan("speaker dom { items: [{ a: 1 }] }\\n" + store + "\\nexit");
      const { module } = generateJavaScript(plan);
      answer([module.includes("rt.prepareValue("), module.includes("rt.storeProperty(")]);`),
      "[true,true]",
    );
  },
);
