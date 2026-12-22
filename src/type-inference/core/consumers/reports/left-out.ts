import type { CoreDiagnostic } from "../../result.js";

// The warnings a run leaves out, for the tests (`withoutRecords`), with the checks they would have made.

/** The warnings a test leaves out (`withoutRecords`). */
export interface Omission {
  readonly diagnostic: (diagnostic: CoreDiagnostic) => boolean;
}

let leftOut: Omission | null = null;

/**
 * Test-only: runs `callback` with the warnings `omit` names left out of every discharge inside it, with what their
 * consumer forms only with them (`runtime-plan.ts`).
 */
export function withoutRecords<T>(omit: Omission, callback: () => T): T {
  if (leftOut !== null) throw new Error("Records are already left out.");
  leftOut = omit;
  try {
    return callback();
  } finally {
    leftOut = null;
  }
}

/** Whether `withoutRecords` leaves a warning out of the discharge. */
export function leftOutWarning(diagnostic: CoreDiagnostic): boolean {
  return leftOut?.diagnostic(diagnostic) === true;
}
