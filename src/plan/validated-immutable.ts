import { isDeeplyFrozen } from "./freeze.js";
import type { InstructionPlan } from "./model.js";

const validatedImmutablePlans = new WeakSet<object>();

/** Records that complete validation accepted an immutable instruction-plan graph. */
export function markValidatedImmutableInstructionPlan(plan: InstructionPlan): InstructionPlan {
  if (isDeeplyFrozen(plan)) validatedImmutablePlans.add(plan);
  return plan;
}

/** Returns whether this exact immutable plan graph already passed complete validation. */
export function isValidatedImmutableInstructionPlan(plan: InstructionPlan): boolean {
  return validatedImmutablePlans.has(plan);
}
