import type { TypeAnalysisBackend } from "../../../src/type-inference/backend.js";

export interface Asked {
  /** `warnings`: an error is told as a warning, so that a wrong script has a plan to play. */
  readonly errors: "errors" | "warnings";
  /** Gives a number from 0 up to 1 wherever the order of the work is free; left out, the checker's own order. */
  readonly order?: () => number;
}
/** What the judge, the makers and the runner of the cases ask of a checker, and all that they know of it. */
export type Checker = (asked: Asked) => TypeAnalysisBackend;
