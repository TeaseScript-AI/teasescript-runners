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
 * The message of a failure that the plan, the engine's state, or the host causes rather than the script: what failed,
 * worded for a bug report, then that the script is not at fault.
 */
export function internalFault(what: string): string {
  return `${what} This is a fault in the Playroom, not in the script. Report it with a debug export.`;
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
