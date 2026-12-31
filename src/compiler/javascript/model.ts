import type { GeneratedTable } from "../../plan/generated-table.js";

/** The generator's version: it moves when a form's output changes for a plan that form generated before (#4485). */
export const GENERATOR_VERSION = 103;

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
}

/** An index into the table's `places`. */
export type PlaceId = number;
