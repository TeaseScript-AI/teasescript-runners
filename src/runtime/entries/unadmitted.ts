import type { PlaceId } from "./library.js";

/**
 * `rt.unadmitted`'s constant, and the outcome a test's session gives for it: the form the generator does not admit yet
 * (`GenerationRefused.form`), and the index of its instruction in the plan.
 */
export interface UnadmittedOutcome {
  readonly form: string;
  readonly instruction: number;
}

/**
 * Generated code reached a form the generator does not admit yet, in a module built for a test (`unadmitted:
 * "stop"`). It ends the session for good, with an outcome of its own. It is no `RuntimeFault`, so
 * no fault of the Tease: a region's catch (`rt.fault`) passes it through untouched, and no session records it as a
 * failure.
 */
export class UnadmittedForm extends Error {
  public readonly outcome: UnadmittedOutcome;

  public constructor(constant: UnadmittedOutcome) {
    super(
      `Generated code reached the form '${constant.form}' of instruction ${constant.instruction}, which the generator does not admit yet.`,
    );
    this.name = "UnadmittedForm";
    this.outcome = { form: constant.form, instruction: constant.instruction };
  }
}

/** What every later operation of a session that `rt.unadmitted` ended throws with. */
export function unadmittedEnd(outcome: UnadmittedOutcome): string {
  return `This session of generated code ended at the form '${outcome.form}' (instruction ${outcome.instruction}), which the generator does not admit yet.`;
}

/** The entry of a form the generator does not admit yet: a test instrument, which no build outside the tests holds. */
export interface UnadmittedEntries {
  /** Where generated code reaches a form the generator does not admit yet, at `P`: it never returns. */
  unadmitted(constant: UnadmittedOutcome, place: PlaceId): never;
}

export function unadmittedEntries(): UnadmittedEntries {
  return {
    unadmitted: (constant) => {
      throw new UnadmittedForm(constant);
    },
  };
}
