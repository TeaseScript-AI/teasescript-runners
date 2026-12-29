import assert from "node:assert/strict";
import baseTest from "node:test";

import { compileProject } from "../../src/compiler.js";
import type { Instruction, InstructionPlan } from "../../src/plan/model.js";
import { planNames } from "../../src/plan/names.js";
import { slotLifetimes } from "../../src/plan/variable-initialization.js";
import { skipping } from "../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

function compiled(source: string): InstructionPlan {
  const result = compileProject([{ path: "main.tease", source }], { globals: [] });
  assert.deepEqual(
    result.diagnostics.filter((diagnostic) => diagnostic.severity === "error"),
    [],
  );
  return result.plan!;
}

/** A plan, its variables by name, and the indexes of its instructions of `kind`, in plan order. */
function analysed(source: string) {
  const plan = compiled(source);
  const names = planNames(plan);
  const id = (name: string): number =>
    names.variables.find((variable) => variable.name === name)!.id;
  const all = (kind: Instruction["kind"]): number[] =>
    plan.instructions.flatMap((instruction, index) => (instruction.kind === kind ? [index] : []));
  return { plan, names, id, all };
}

test("a slot's lifetime ends on the ways out of its scope: a round's end, the loop's exit and a break", () => {
  const { plan, names, id, all } = analysed(
    [
      "let stop = 3",
      "for item in [1, 2, 3] {",
      "    let twice = item * 2",
      "    if twice > stop {",
      "        break",
      "    }",
      "}",
      "exit",
    ].join("\n"),
  );
  const lifetimes = slotLifetimes(plan, names);
  const loopStart = all("loopStart")[0]!;
  const loop = plan.instructions[loopStart]!;
  assert.ok(loop.kind === "loopStart");
  const continueAt = all("loopControl").find(
    (index) => plan.instructions[index]!.kind === "loopControl" && index === loop.target - 1,
  )!;
  const breakAt = all("loopControl").find((index) => index !== continueAt)!;
  // The round's end: its variable and its local end, the loop's state stays.
  assert.deepEqual(lifetimes.endedOnWay(continueAt, loopStart), {
    variables: [id("item"), id("twice")].sort((a, b) => a - b),
    loops: [],
  });
  // A break leaves the round and the loop.
  assert.deepEqual(lifetimes.endedOnWay(breakAt, loop.target), {
    variables: [id("item"), id("twice")].sort((a, b) => a - b),
    loops: [loop.loopId],
  });
  // The loop's exit ends its state; its round's variables ended at the round's end already.
  assert.deepEqual(lifetimes.endedOnWay(loopStart, loop.target), {
    variables: [],
    loops: [loop.loopId],
  });
  // Inside the body nothing ends.
  assert.deepEqual(lifetimes.endedOnWay(loopStart, loopStart + 1), { variables: [], loops: [] });
  assert.equal(lifetimes.lives(id("item"), loopStart), false);
  assert.equal(lifetimes.lives(id("item"), loopStart + 1), true);
  assert.equal(lifetimes.lives(id("item"), loop.target), false);
});

test("a goto of a label ends the slots of the scopes it leaves; a call into its callee and a transfer end none", () => {
  const { plan, names, id, all } = analysed(
    [
      "function f {",
      "    return 1",
      "}",
      "let on = true",
      "if on {",
      "    let a = f()",
      "    if a > 0 {",
      "        let b = 2",
      "        goto done",
      "    }",
      "    if a > 1 {",
      "        let c = 3",
      '        goto "main.tease"',
      "    }",
      "}",
      "label done",
      "exit",
    ].join("\n"),
  );
  const lifetimes = slotLifetimes(plan, names);
  const label = plan.files[0]!.labels[0]!.instruction;
  assert.deepEqual(lifetimes.endedOnWay(all("goto")[0]!, label), {
    variables: [id("a"), id("b")].sort((x, y) => x - y),
    loops: [],
  });
  const none = { variables: [], loops: [] };
  assert.deepEqual(
    lifetimes.endedOnWay(all("callFunction")[0]!, plan.functions[0]!.entryInstruction),
    none,
  );
  assert.deepEqual(
    lifetimes.endedOnWay(all("transfer")[0]!, plan.files[0]!.entryInstruction),
    none,
  );
});
