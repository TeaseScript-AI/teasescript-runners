// 30,000 sibling statements compile and run to their exit: split from growth.test.ts for its time (#7283).

import assert from "node:assert/strict";
import baseTest from "node:test";

import { compileProject } from "../../src/compiler.js";
import { solveBackward, solveForward } from "../../src/plan/dataflow.js";
import { closing } from "./played.js";
import { skipping } from "../helpers/core-refusals.js";
import { downTheStack } from "../helpers/down-the-stack.js";
import { wrongPlay } from "./growth-helpers.js";

const test = skipping(baseTest, import.meta.url);

test("a dataflow over a line of more nodes than its queue keeps reaches the far end, both ways", () => {
  // (past 65,536 nodes the solvers drop what their queue has handed out, `src/plan/dataflow.ts`)
  const nodeCount = 70_000;
  const line = { nodeCount, join: () => true as const, equals: () => true };
  const forward = solveForward<true, null>(
    {
      ...line,
      successors: (node) => (node + 1 < nodeCount ? [{ node: node + 1, edge: null }] : []),
      transfer: () => true,
    },
    [[0, true]],
  );
  assert.equal(forward.at(-1), true);
  const backward = solveBackward<true, null>({
    ...line,
    successors: (node) => [{ node: node + 1 < nodeCount ? node + 1 : null, edge: null }],
    transfer: (node, _edge, state) => (node + 1 < nodeCount ? state : true),
  });
  assert.equal(backward[0], true);
});

test("30,000 sibling statements run to their exit, compiled where the stack takes no two arguments a statement", async () => {
  // Each assignment holds two expression slots, declared once for the whole function (`frame-slots.test.ts`).
  const source = `let x = 1\n${"x = x + x - x\n".repeat(30_000)}exit`;
  // (the list down the stack: two entries a statement)
  const plan = downTheStack(60_000, () => compileProject([{ path: "main.tease", source }]).plan!);
  // Each assignment leaves `x` 1 (V30 §18).
  assert.equal(await wrongPlay(plan, source, [closing()], { variables: { x: 1 } }), null);
});
