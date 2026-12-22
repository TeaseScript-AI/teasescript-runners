import assert from "node:assert/strict";
import test from "node:test";

import { compileSource } from "../../../src/compiler.js";
import type {
  InstructionPlan,
  InteractionInstruction,
  InteractionUiPayload,
} from "../../../src/plan/model.js";
import { validateInstructionPlan } from "../../../src/plan/validation.js";

function interactionPlan(
  interactionKind: InteractionInstruction["interactionKind"],
  ui: InteractionUiPayload,
  options: { speaker?: string | null } = {},
): InstructionPlan {
  const source =
    options.speaker === undefined
      ? "wait 1 s\nexit"
      : `speaker ${options.speaker} {}\nspeaker ${options.speaker}\nwait 1 s\nexit`;
  const compiled = compileSource(source);
  assert.deepEqual(compiled.diagnostics, []);
  assert.notEqual(compiled.plan, null);
  const base = compiled.plan!;
  const waitIndex = base.instructions.findIndex((instruction) => instruction.kind === "wait");
  assert.notEqual(waitIndex, -1);
  const expectedResult =
    interactionKind === "button"
      ? "none"
      : interactionKind === "number"
        ? "number"
        : interactionKind === "choice"
          ? "choice"
          : "string";
  const interaction: InteractionInstruction = {
    kind: "interaction",
    interactionKind,
    target: "standardChat",
    speaker: options.speaker ?? null,
    destinationTemporary: interactionKind === "button" ? null : 1,
    expectedResult,
    ui,
    span: base.instructions[waitIndex]!.span,
  };
  const instructions = base.instructions.map((instruction, index) =>
    index === waitIndex ? interaction : instruction,
  );
  const plan = { ...base, temporaryCount: interactionKind === "button" ? 0 : 1, instructions };
  const validation = validateInstructionPlan(plan);
  assert.equal(validation.valid, true, JSON.stringify(validation.errors));
  return plan;
}

const defaults = {
  button: { kind: "localizedDefault", key: "continue" },
  text: { kind: "localizedDefault", key: "answer" },
  number: { kind: "localizedDefault", key: "number" },
  choice: { kind: "localizedDefault", key: "chooseOption" },
} as const;

test("an interaction's result destination is produced only by the interaction: a plan that fills it first is refused", () => {
  const base = interactionPlan("text", { kind: "text", hint: null, accessibleName: defaults.text });
  const span = base.instructions[0]!.span;
  const occupiedPlan: InstructionPlan = {
    ...base,
    files: [{ ...base.files[0]!, rootEndInstruction: 5, endInstruction: 5 }],
    instructions: [
      {
        kind: "storeTemporary",
        temporaryId: 1,
        value: { kind: "literal", value: "old", span },
        expectBoolean: false,
        span,
      },
      base.instructions[0]!,
      { kind: "clearTemporary", temporaryId: 1, span },
      base.instructions[1]!,
      base.instructions[2]!,
    ],
  };
  assert.deepEqual(
    validateInstructionPlan(occupiedPlan).errors.map((error) => [error.code, error.path]),
    [["TSC002", "$.instructions[1].destinationTemporary"]],
  );
});
