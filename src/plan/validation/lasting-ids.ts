import { isLastingId } from "../../lasting-id.js";
import { planError, type PlanValidationError } from "../validation-support.js";

/** Checks the optional `lastingId` of an owner with a name. */
export function validateOptionalLastingId(
  owner: Record<string, unknown>,
  path: string,
  errors: PlanValidationError[],
): void {
  if ("lastingId" in owner && !isLastingId(owner.lastingId))
    errors.push(planError("TSC002", "A lasting ID is malformed.", `${path}.lastingId`));
}
