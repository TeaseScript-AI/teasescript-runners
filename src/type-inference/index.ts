import type { TypeAnalysisBackend, TypeAnalysisOutcome, TypeAnalysisRequest } from "./backend.js";
import { CORE_BACKEND } from "./core/backend.js";

/** Analyzes the types of a project with `backend`: the type core unless another is given. */
export function analyzeTypes(
  request: TypeAnalysisRequest,
  backend: TypeAnalysisBackend = CORE_BACKEND,
): TypeAnalysisOutcome {
  return backend.analyze(request);
}
