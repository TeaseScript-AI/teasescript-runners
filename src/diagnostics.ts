import type { DiagnosticCode, DiagnosticCodeSeverity } from "./diagnostic-codes.js";
import { createSourcePosition, createSourceSpan, type SourceSpan } from "./source.js";

/**
 * How strongly a diagnostic speaks: an error stops the compile; a warning and an information compile, the information
 * a note the editor shows at its information level (the new checker's "not checked (budget)").
 */
export const DiagnosticSeverity = { Error: "error", Warning: "warning", Info: "info" } as const;

export type DiagnosticSeverity = (typeof DiagnosticSeverity)[keyof typeof DiagnosticSeverity];

export interface Diagnostic {
  readonly severity: DiagnosticSeverity;
  readonly code: string;
  readonly message: string;
  readonly span: SourceSpan;
  /** Where the type checker plans past a gate and the value is checked only when the script runs (#5691). */
  readonly runCheck?: RunCheckRecord;
}

/**
 * Why a value is checked only when the script runs (ruling 76394 on #5691): `creator can act` where V30 keeps the check
 * there and the message says how to let the compiler check it now; `checker lacks a rule` where only a rule the checker
 * does not have yet leaves it there, or where it cannot tell. `gate` is the refusal's sentence it planned past.
 */
export interface RunCheckRecord {
  readonly kind: "creator can act" | "checker lacks a rule";
  readonly gate: string;
}

/** A diagnostic with a registered code, at one of the severities that the code is registered with. */
export function createDiagnostic<C extends DiagnosticCode>(
  severity: DiagnosticCodeSeverity<C>,
  code: C,
  message: string,
  span: SourceSpan,
): Diagnostic {
  return Object.freeze({ severity, code, message, span: createSourceSpan(span.start, span.end) });
}

/** A diagnostic of a package file or folder as a whole, at its start: of the host's path `given`, called `name`. */
export function packageFileDiagnostic<C extends DiagnosticCode>(
  { given, name }: { readonly given: string; readonly name: string },
  severity: DiagnosticCodeSeverity<C>,
  code: C,
  message: string,
): Diagnostic & { readonly path: string; readonly name: string } {
  const start = createSourcePosition(0, 0, 0);
  return Object.freeze({
    ...createDiagnostic(severity, code, message, createSourceSpan(start, start)),
    path: given,
    name,
  });
}
