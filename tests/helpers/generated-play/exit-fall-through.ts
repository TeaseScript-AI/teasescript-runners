import type { InstructionPlan } from "../../../src/plan/model.js";
import { validateInstructionPlan } from "../../../src/plan/validation.js";

/**
 * `plan` with the `exit` just before `main.tease`'s closing `end` turned into an `evaluate` of `null` at its span, so
 * the script falls through to that `end`, which no plan from source reaches (`TSV052`, `TSV070`). Every other
 * instruction, index and span stays, and the plan still passes plan validation. Throws when no `exit` stands just
 * before that `end`, or the result is no valid plan.
 */
export function fallThroughLastExit(plan: InstructionPlan): InstructionPlan {
  const main = plan.files[0];
  const index = main === undefined ? -1 : main.rootEndInstruction - 2;
  const exit = plan.instructions[index];
  if (exit?.kind !== "exit" || plan.instructions[index + 1]?.kind !== "end")
    throw new Error("The plan's main.tease does not end with an 'exit' before its closing 'end'.");
  const changed: InstructionPlan = {
    ...plan,
    instructions: plan.instructions.map((instruction, at) =>
      at === index
        ? {
            kind: "evaluate",
            expression: { kind: "literal", value: null, span: exit.span },
            span: exit.span,
          }
        : instruction,
    ),
  };
  const validation = validateInstructionPlan(changed);
  if (!validation.valid)
    throw new Error(`The changed plan is not valid: ${JSON.stringify(validation.errors)}`);
  return changed;
}
