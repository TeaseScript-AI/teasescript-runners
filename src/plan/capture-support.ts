import type { ExternalDataFailure, ExternalDataFailureKind } from "../external-data-capture.js";
import type { PlanValidationError, PlanValidationResult } from "./validation.js";

export function captureFailureValidation(failure: ExternalDataFailure): PlanValidationResult {
  const error: PlanValidationError = Object.freeze({
    code: "TSC002",
    message: planExternalDataFailureMessage(failure.kind),
    path: failure.path,
  });
  return Object.freeze({ valid: false, errors: Object.freeze([error]) });
}

function planExternalDataFailureMessage(kind: ExternalDataFailureKind): string {
  switch (kind) {
    case "nonFiniteNumber":
      return "Plan contains a non-finite number.";
    case "nonJsonSafeValue":
      return "Plan contains a non-JSON-safe value.";
    case "cycle":
      return "Plan contains a cycle.";
    case "nonPlainObject":
      return "Plan contains a non-plain object.";
  }
}
