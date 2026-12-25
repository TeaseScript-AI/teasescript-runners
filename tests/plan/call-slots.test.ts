import assert from "node:assert/strict";
import baseTest from "node:test";

import { callSlots } from "../../src/plan/call-slots.js";
import { PlanControlFlow } from "../../src/plan/control-flow.js";
import type { InstructionPlan } from "../../src/plan/model.js";
import { planNames } from "../../src/plan/names.js";
import { type PlanRegion, resumeRows } from "../../src/plan/resume-rows.js";
import { type RegionSlot, regionSlots } from "../../src/plan/slot-order.js";
import { planWaits } from "../../src/plan/waits.js";
import { compileValidPlan } from "../helpers/compile-valid-plan.js";
import { skipping } from "../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

// `callSlots`: an author call's callee, supplied parameters and destination slot, and each function's parameter slots,
// from the resume rows and `regionSlots`.

function slotsOf(
  plan: InstructionPlan,
  edit: (slots: readonly RegionSlot[]) => readonly RegionSlot[] = (slots) => slots,
) {
  const flow = new PlanControlFlow(plan);
  const names = planNames(plan, flow);
  return callSlots(plan, resumeRows(plan, planWaits(plan, flow)), (region: PlanRegion) =>
    edit(regionSlots(plan, names, region)),
  );
}

test("a call gives its callee, the parameters it supplies and its destination's slot; each parameter its slot", () => {
  const plan = compileValidPlan(
    'function greet(name, mark = "!") {\n  return name + mark\n}\nlet x = greet("hi")\nexit\n',
  );
  const slots = slotsOf(plan);
  assert.deepEqual(
    [...slots.calls],
    [[0, { place: 0, functionId: 1, supplied: [0], destination: 0 }]],
  );
  assert.deepEqual([...slots.parameters], [[1, [0, 1]]]);
});

test("a parameter a block shares has no slot of its own; any other parameter without a slot is a defect", () => {
  const plan = compileValidPlan(
    "function f(a) {\n  let t = timer async hidden 1 s {\n    say a, instant\n  }\n  return a\n}\nf(9)\nwait 1 s\nexit\n",
  );
  assert.deepEqual(slotsOf(plan).parameters.get(1), [null]);
  const greet = compileValidPlan("function f(a) {\n  return a\n}\nlet x = f(1)\nexit\n");
  assert.throws(
    () => slotsOf(greet, (slots) => slots.filter((slot) => slot.kind !== "variable")),
    /no slot or record for parameter 'a'/,
  );
  assert.throws(
    () => slotsOf(greet, (slots) => slots.filter((slot) => slot.kind !== "temporary")),
    /no slot for the destination/,
  );
});
