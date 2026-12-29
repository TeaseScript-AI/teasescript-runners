import type { RuntimeErrorCode } from "../diagnostic-codes.js";
import type { PlanSourceLocation } from "../plan/model.js";
import { copySpan } from "../plan/source-location.js";
import { createSourceSpan, type SourceSpan } from "../source.js";

export interface RuntimeErrorInfo {
  readonly code: string;
  readonly message: string;
  readonly span: SourceSpan;
}

/**
 * The codes of failures that the plan, the engine's state or the host causes rather than the script, each marked a
 * defect in `docs/runtime/ERRORS.md`. No failure that a script causes has one of them.
 */
export const OWN_FAULT_CODES = [
  "TSR001",
  "TSR002",
  "TSR006",
  "TSR007",
  "TSR013",
  "TSR023",
  "TSR030",
  "TSR031",
  "TSR034",
  "TSR035",
  "TSR051",
  "TSR053",
  "TSR057",
  "TSR103",
] as const satisfies readonly RuntimeErrorCode[];

export type OwnFaultCode = (typeof OWN_FAULT_CODES)[number];

/** Whether a session failed by a fault of the Playroom, its engine or the compiler, not by one of the script. */
export function isOwnFault(failure: { readonly code: string }): boolean {
  return OWN_FAULT_CODES.some((code) => code === failure.code);
}

export class RuntimeFault extends Error {
  public readonly code: RuntimeErrorCode;
  public readonly span: SourceSpan;
  /**
   * The place in a generated program's table that the fault happened at, which gives its file; `null` until the entry
   * that raised it supplies its place (`faultsAt`). The driver treats a fault still without one as an internal error.
   */
  public readonly place: number | null;
  /** The project file of `span` where neither gives it: a resumed action's (#3449). */
  public readonly path: string | null;

  public constructor(
    code: RuntimeErrorCode,
    message: string,
    span: SourceSpan,
    place: number | null = null,
    path: string | null = null,
  ) {
    super(message);
    this.name = "RuntimeFault";
    this.code = code;
    this.span = createSourceSpan(span.start, span.end);
    this.place = place;
    this.path = path;
  }

  public at(place: number): RuntimeFault {
    return new RuntimeFault(this.code, this.message, this.span, place, this.path);
  }

  public toInfo(): RuntimeErrorInfo {
    return Object.freeze({
      code: this.code,
      message: this.message,
      span: createSourceSpan(this.span.start, this.span.end),
    });
  }
}

/** A session used while one of its operations runs, or after one of its operations threw. */
export class RuntimeSessionError extends Error {
  public constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "RuntimeSessionError";
  }
}

/** A fault with `code` and `message` at a copy of `span`, in either form a span has. */
export function fault(
  code: RuntimeErrorCode,
  message: string,
  span: SourceSpan | PlanSourceLocation,
): RuntimeFault {
  return new RuntimeFault(code, message, copySpan(span));
}

/** A fault that is not the script's, at a copy of `span`: `what` failed, worded for a bug report. */
export function ownFault(
  code: OwnFaultCode,
  what: string,
  span: SourceSpan | PlanSourceLocation,
): RuntimeFault {
  return fault(
    code,
    `${what} This is a fault in the Playroom, not in the script. Report it with a debug export.`,
    span,
  );
}
