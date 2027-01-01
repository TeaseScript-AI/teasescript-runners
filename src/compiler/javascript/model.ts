import type { GeneratedTable } from "../../plan/generated-table.js";
import type { ExpressionPlan, PlanSourceLocation } from "../../plan/model.js";

/** The generator's version: it moves when a form's output changes for a plan that form generated before (#4485). */
export const GENERATOR_VERSION = 107; // #9788

/**
 * What the stage gives for a compilation's plan: for one form and generator version, byte-equal for two with the same
 * JSON text, the debug form's when their compilations also recorded equal statements (`generateJavaScript`).
 */
export interface GeneratedProgram {
  /**
   * One ES module, whose default export is `program(rt)`, `rt` being one session's runtime library; the counted form's
   * is `program(rt, m)` and needs its host's `Meter`.
   */
  readonly module: string;
  readonly table: GeneratedTable;
  /** The counted form's: the expressions whose values the module tells its meter, each by its index (`Meter.value`). */
  readonly looks?: readonly Look[];
}

/** An expression of the plan as it stands in an instruction; `temporary`: the one it reads, if it is a read of one. */
export interface Look {
  readonly instruction: number;
  readonly kind: ExpressionPlan["kind"];
  readonly span: PlanSourceLocation;
  readonly temporary?: number;
}

/** An index into the table's `places`. */
export type PlaceId = number;
