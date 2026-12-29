import type { InstructionPlan } from "./model.js";
import { preparedPart } from "./prepared-parts.js";

const speakerTemporaryIds = new WeakMap<InstructionPlan, ReadonlySet<number>>();

/** The temporaries that hold the speaker of a prepared message for its `speaker` reads, collected once per plan. */
export function speakerTemporaries(plan: InstructionPlan): ReadonlySet<number> {
  let ids = speakerTemporaryIds.get(plan);
  if (ids === undefined) {
    ids = new Set(
      plan.instructions.flatMap((instruction) => {
        const prepared = preparedPart(instruction);
        return prepared?.part === "textSpeaker" || prepared?.part === "questionSpeaker"
          ? [prepared.temporary]
          : [];
      }),
    );
    speakerTemporaryIds.set(plan, ids);
  }
  return ids;
}
