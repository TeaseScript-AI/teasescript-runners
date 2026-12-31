import type { InstructionPlan } from "../../plan/model.js";
import type { ConstantPool } from "./entries.js";
import { expressionCode, slotDeclarations } from "./expressions.js";
import type { ProgramTable } from "./places.js";
import { REGION_DEPTH } from "./structure-depth.js";

const NOTHING = new Map<never, never>();

/**
 * The code of the plan's fixed values (`InstructionPlan.fixed`), a function of each by its index, which a use calls
 * (`rt.fixed`). Its places are a list of their own (`GeneratedTable.fixed`), since a value belongs to no instruction.
 */
export function fixedValuesCode(
  plan: InstructionPlan,
  constant: ConstantPool,
  table: Pick<ProgramTable, "fixedPlace">,
): readonly string[] {
  return plan.fixed.map(({ value }, index) => {
    let labels = 0;
    const code = expressionCode(value, {
      plan,
      instruction: index,
      reads: NOTHING,
      inFunction: false,
      frameSlots: NOTHING,
      contextualTemporaries: new Set(),
      variableSlots: NOTHING,
      handoffs: NOTHING,
      handles: NOTHING,
      depth: REGION_DEPTH,
      label: () => {
        labels += 1;
        return `B${labels}`;
      },
      constant,
      place: (span) => table.fixedPlace(index, span),
    });
    return [
      "() => {",
      ...slotDeclarations(code.slots),
      ...code.statements,
      `return ${code.value};`,
      "},",
    ].join("\n");
  });
}
