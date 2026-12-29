/** The generator met a plan form outside the set it admits so far. The plan is valid; this is not a defect of it. */
export class GenerationRefused extends Error {
  public constructor(
    /**
     * `instruction:<kind>` or `expression:<kind>`, with an optional `:<detail>`; `slot:variable:<kind>` (a kind not
     * `local`, `loop`, `parameter` or `self`); or `statementMarks`' `debug:facts`, `debug:instruction:<kind>`,
     * `debug:statements` and `debug:statement:<class>`.
     */
    readonly form: string,
    /** Index in `plan.instructions` of the instruction that holds the form. */
    readonly instruction: number,
  ) {
    super(`JavaScript generation does not admit ${form} yet (instruction ${instruction})`);
    this.name = "GenerationRefused";
  }
}

/**
 * The generator was given a plan no compilation marked (`isCompiledPlan`, #3552): a copy, however exact, or a returned
 * plan whose whole graph is not frozen.
 */
export class UncompiledPlan extends Error {
  public constructor() {
    super("JavaScript generation takes only a plan a compilation returned");
    this.name = "UncompiledPlan";
  }
}
