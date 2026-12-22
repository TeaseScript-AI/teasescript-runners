// Sibling statements of more expression slots than one native frame holds run to their exit: split from growth.test.ts
// for its time (#7283).

import assert from "node:assert/strict";
import baseTest from "node:test";

import { compileProject } from "../../src/compiler.js";
import { closing } from "./played.js";
import { skipping } from "../helpers/core-refusals.js";
import { wrongPlay } from "./growth-helpers.js";

const test = skipping(baseTest, import.meta.url);

test("sibling statements of more expression slots than one native frame holds run to their exit", async () => {
  // 80,000 assignments each holding two expression slots: declared in each instruction's block, they were 160,000
  // locals of the region's function, and generated code overflowed Node 26's stack on entering it.
  // Declared once, they are two.
  const source = `let x = 1\n${"x = x + x - x\n".repeat(80_000)}exit`;
  const plan = compileProject([{ path: "main.tease", source }]).plan!;
  // Each assignment leaves `x` 1 (V30 §18).
  assert.equal(await wrongPlay(plan, source, [closing()], { variables: { x: 1 } }), null);
});
