import type { DurationLiteral, NumberLiteral, Program } from "./ast.js";
import { createDiagnostic, DiagnosticSeverity, type Diagnostic } from "./diagnostics.js";
import { createCapturedArray } from "./external-data-capture.js";
import { DURATION_UNIT_MILLISECONDS } from "./duration.js";

/** How much one unit counts in its own part: milliseconds for exact units, days or months for calendar units. */
const UNIT_MILLISECONDS: ReadonlyMap<string, number> = new Map([
  ...Object.entries(DURATION_UNIT_MILLISECONDS),
  ["d", 1],
  ["w", 7],
  ["mo", 1],
  ["y", 12],
]);

/** Internal traversal for parser-owned AST data. */
export function findNonFiniteNumericLiteralDiagnosticsInStableProgram(
  program: Program,
): readonly Diagnostic[] {
  const diagnostics: Diagnostic[] = [];
  const work = createCapturedArray(0);
  work.push(program);
  while (work.length > 0) {
    const value = work.pop();
    if (value === null || typeof value !== "object") continue;
    if (Array.isArray(value)) {
      for (let index = value.length - 1; index >= 0; index -= 1) {
        work.push(value[index]);
      }
      continue;
    }
    // EVIDENCE: invariant: the parser gives the kinds read below to its number and duration literals alone.
    const literal = value as NumberLiteral | DurationLiteral;
    if (literal.kind === "numberLiteral" && !Number.isFinite(literal.value)) {
      diagnostics.push(
        createDiagnostic(
          DiagnosticSeverity.Error,
          "TSC001",
          "Numeric literal must evaluate to a finite number.",
          literal.span,
        ),
      );
      continue;
    }
    if (
      literal.kind === "durationLiteral" &&
      Number.isFinite(literal.amount.value) &&
      !Number.isFinite(literal.amount.value * (UNIT_MILLISECONDS.get(literal.unit) ?? 1))
    ) {
      diagnostics.push(
        createDiagnostic(
          DiagnosticSeverity.Error,
          "TSC001",
          "Duration literal must evaluate to a finite number of milliseconds, days, or months.",
          literal.span,
        ),
      );
      continue;
    }
    for (const nested of Object.values(value)) work.push(nested);
  }
  return Object.freeze(diagnostics);
}
