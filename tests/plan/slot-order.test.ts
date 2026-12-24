import assert from "node:assert/strict";
import baseTest from "node:test";

import { compileProject } from "../../src/compiler.js";
import type { InstructionPlan } from "../../src/plan/model.js";
import { planNames } from "../../src/plan/names.js";
import { regionSlots, type RegionSlot } from "../../src/plan/slot-order.js";
import {
  instructionKilledTemporaries,
  requiredInstructionTemporaries,
} from "../../src/plan/temporary-uses.js";
import { validateInstructionPlan } from "../../src/plan/validation.js";
import { skipping } from "../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

function compiled(source: string): InstructionPlan {
  const result = compileProject([{ path: "main.tease", source }], { images: [] });
  assert.deepEqual(
    result.diagnostics.filter((diagnostic) => diagnostic.severity === "error"),
    [],
  );
  return result.plan!;
}

const describe = (slot: RegionSlot): string =>
  slot.kind === "variable"
    ? `${slot.variable.kind} ${slot.variable.name}`
    : slot.kind === "temporary"
      ? "temporary"
      : slot.kind === "loop"
        ? `loop ${slot.part}`
        : slot.kind === "callNumber"
          ? `call number of ${slot.count}`
          : `record ${slot.scope.kind} ${slot.scope.at}: ${slot.fields.map((field) => field.name).join(", ")}`;

/**
 * The plan with its first `if`'s test taken out: the `jumpIfFalse` and the `enterScope` after it trade places, the
 * jump becoming an `evaluate`, so that the root region's first instruction opens a scope block. The grammar puts a test before every scope
 * block; this plan is valid all the same, which plan validation checks.
 */
function scopeFirst(plan: InstructionPlan): InstructionPlan {
  const [jump, enter] = [plan.instructions[0]!, plan.instructions[1]!];
  assert.equal(jump.kind, "jumpIfFalse");
  assert.equal(enter.kind, "enterScope");
  const evaluate = {
    kind: "evaluate",
    expression: { kind: "literal", value: true, span: jump.span },
    span: jump.span,
  } as const;
  const changed = {
    ...plan,
    instructions: plan.instructions.map((instruction, index) =>
      index === 0 ? enter : index === 1 ? evaluate : instruction,
    ),
  };
  assert.deepEqual(validateInstructionPlan(changed).errors, []);
  return changed;
}

test("a region's slots: its variables where declared, its temporaries once, its loops' state; no top-level variable", () => {
  const plan = compiled(
    [
      "let top = 1",
      "function f(a, b = 2) {",
      "  let total = a + b",
      "  for x in [1, 2] { total += x }",
      "  repeat 2 { total += 1 }",
      "  return total",
      "}",
      "let r = f(top)",
      "exit",
    ].join("\n"),
  );
  const names = planNames(plan);
  const f = plan.functions.find((definition) => definition.name === "f")!;
  const slots = regionSlots(plan, names, { kind: "function", functionId: f.id });
  const variables = slots.filter((slot) => slot.kind === "variable").map(describe);
  assert.deepEqual(variables, ["parameter a", "parameter b", "local total", "loop x"]);
  assert.deepEqual(slots.filter((slot) => slot.kind === "loop").map(describe), [
    "loop source",
    "loop position",
    "loop remaining",
  ]);
  const temporaries = slots.flatMap((slot) => (slot.kind === "temporary" ? [slot.id] : []));
  assert.equal(new Set(temporaries).size, temporaries.length, "each temporary once");
  // The root region keeps its temporaries; its top-level variables are fields of its activation record.
  const root = regionSlots(plan, names, { kind: "root", file: 0 });
  assert.deepEqual(
    root.filter((slot) => slot.kind === "variable"),
    [],
  );
  assert.ok(root.some((slot) => slot.kind === "temporary"));
  // The same plan gives the same order.
  assert.deepEqual(regionSlots(plan, names, { kind: "function", functionId: f.id }), slots);
});

test("a variable a block shares is not a slot of the region that declares it", () => {
  const plan = compiled(
    "function f {\n  let kept = 1\n  let own = 2\n  let t = timer async hidden 1 s { kept += 1 }\n  wait 2 s\n}\nf()\nexit",
  );
  const names = planNames(plan);
  const f = plan.functions.find((definition) => definition.name === "f")!;
  const variables = regionSlots(plan, names, { kind: "function", functionId: f.id })
    .filter((slot) => slot.kind === "variable")
    .map(describe);
  assert.deepEqual(variables, ["local own", "local t"]);
});

test("a variable a block shares is a field of its scope's record, one slot at the record's opener", () => {
  const plan = compiled(
    [
      "function f {",
      "  let kept = 1",
      "  let own = 2",
      "  for x in [1, 2] {",
      "    let step = x",
      "    let t = timer async hidden 1 s { kept += x + step }",
      "    wait 2 s",
      "  }",
      "}",
      "f()",
      "exit",
    ].join("\n"),
  );
  const names = planNames(plan);
  const f = plan.functions.find((definition) => definition.name === "f")!;
  const loop = plan.instructions.findIndex((instruction) => instruction.kind === "loopStart");
  const slots = regionSlots(plan, names, { kind: "function", functionId: f.id });
  assert.deepEqual(slots.filter((slot) => slot.kind !== "temporary").map(describe), [
    `record region ${f.entryInstruction}: kept`,
    "local own",
    `record loop ${loop}: x, step`,
    "loop source",
    "loop position",
    "local t",
  ]);
});

test("a region's record and a scope block's at the region's first instruction are two records", () => {
  const plan = scopeFirst(
    compiled(
      [
        "if true {",
        "  let inner = 5",
        "  let t = timer async hidden 1 s { inner += 1 }",
        "  wait 2 s",
        "}",
        "let outside = 9",
        "exit",
      ].join("\n"),
    ),
  );
  const names = planNames(plan);
  assert.deepEqual(names.variables.find((variable) => variable.name === "outside")!.scope, {
    kind: "region",
    at: 0,
  });
  // `inner`'s record is the scope block's, not the region's opened at the same instruction; `outside`, at the file's
  // top level, is a field of the activation record, which is no slot of the frame.
  assert.deepEqual(
    regionSlots(plan, names, { kind: "root", file: 0 })
      .filter((slot) => slot.kind !== "temporary")
      .map(describe),
    ["record scope 0: inner", "local t"],
  );
});

test("an interaction's destination is no slot; a statement ask and a call keep every temporary a slot", () => {
  // Every temporary the region's instructions set, clear or read, independently of the slot order's own walk.
  const touched = (plan: InstructionPlan): Set<number> => {
    const main = plan.files[0]!;
    const ids = new Set<number>();
    for (let index = main.startInstruction; index < main.rootEndInstruction; index += 1) {
      const instruction = plan.instructions[index]!;
      for (const id of instructionKilledTemporaries(instruction)) ids.add(id);
      for (const id of requiredInstructionTemporaries(instruction, null)) ids.add(id);
    }
    return ids;
  };
  const slotted = (plan: InstructionPlan): Set<number> =>
    new Set(
      regionSlots(plan, planNames(plan), { kind: "root", file: 0 }).flatMap((slot) =>
        slot.kind === "temporary" ? [slot.id] : [],
      ),
    );
  const cases: Readonly<Record<string, string>> = {
    "a value ask": 'let name = askText "Name?"\nsay name\nexit',
    "a static statement ask": 'showButton "Go"\nexit',
    "a statement ask": 'let g = "Go"\nshowButton "${g}!"\nexit',
    "a call": "function f { return 1 }\nlet r = f()\nexit",
  };
  for (const [name, source] of Object.entries(cases)) {
    const plan = compiled(source);
    const expected = touched(plan);
    assert.ok(expected.size > 0 || name === "a static statement ask", name);
    // Only the value ask has a destination to leave out, and it is one the region touches: no empty claim.
    let dropped = 0;
    for (const instruction of plan.instructions)
      if (instruction.kind === "interaction" && instruction.destinationTemporary !== null)
        if (expected.delete(instruction.destinationTemporary)) dropped += 1;
    assert.equal(dropped, name === "a value ask" ? 1 : 0, name);
    assert.deepEqual([...slotted(plan)].sort(), [...expected].sort(), name);
  }
});
