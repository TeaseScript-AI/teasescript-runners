import { serializeValidatedRuntimeJson } from "../canonical-json.js";
import { textSha256 } from "../text-hash.js";
import type { InstructionPlan } from "./model.js";

const planDigests = new WeakMap<InstructionPlan, string>();

/**
 * The SHA-256 of the JSON of a validated plan, once per plan: what a build, its saves and its source sidecar name it by.
 * It reads no `Array.prototype` or `Object.prototype` method, iterator, index setter or `toJSON`, so a replaced one
 * cannot change the digest kept for the plan.
 */
export function validatedPlanSha256(plan: InstructionPlan): string {
  let digest = planDigests.get(plan);
  if (digest === undefined) {
    digest = textSha256(serializeValidatedRuntimeJson(plan));
    planDigests.set(plan, digest);
  }
  return digest;
}
