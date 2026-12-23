import type { Expression, Statement } from "../../../ast.js";
import { type Diagnostic, DiagnosticSeverity } from "../../../diagnostics.js";
import type { Answers } from "../answers.js";
import type { CheckedDiagnostic, StaticErrorRule } from "../result.js";
import { isStatement } from "../slice-syntax/union-reads.js";
import { flowNodeAt, statementPlace, type SliceIndex } from "./slice-index.js";

/*
 * ADR 0021 rule 1.11: a fault where code cannot run is a warning. Here alone is decided which: every error but the kept
 * ones, a written type's, those `STATIC_FAULTS` says stay, and any fault inside a parameter's default, which its
 * function checks (rule 1.5).
 */

/**
 * Whether a known-value error parks (rule 1.11). What stays an error: a declaration, whose value the session's start
 * reads (a start value) or whose type a storage key keeps (rules 6.2, 6.3); a transfer; and a pattern that is no path of
 * the package, which no plan holds.
 */
const STATIC_FAULTS: Readonly<Record<StaticErrorRule["rule"], "parks" | "stays">> = {
  operand: "parks",
  "text-argument": "parks",
  "element-read": "parks",
  "changed-copy": "parks",
  "repeat-count": "parks",
  "negative-index": "parks",
  length: "parks",
  media: "parks",
  "empty-pick": "parks",
  "dict-key": "parks",
  conversion: "parks",
  "calendar-offset": "parks",
  "from-list": "parks",
  "from-transfer": "stays",
  "from-path": "stays",
  "start-value": "stays",
  "storage-declared": "stays",
  "storage-null-default": "stays",
  "storage-agreement": "stays",
  "storage-save": "parks",
  "storage-session-default": "parks",
  "storage-session-save": "parks",
};

/** The sentence a parked fault's warning adds to its error's. */
export const PARKED_SENTENCE =
  "This code cannot run yet, so this is a warning; once it can run, it is an error.";

/** An error that rule 1.11 parks, as the warning the compiler reports. */
export function parkedOf(error: Diagnostic): Diagnostic {
  return {
    ...error,
    severity: DiagnosticSeverity.Warning,
    message: `${error.message} ${PARKED_SENTENCE}`,
  };
}

const DECIDED = new WeakMap<CheckedDiagnostic, boolean>();

/** Whether `diagnostic` is an error that rule 1.11 makes a warning, each diagnostic decided once. */
export function parkedFault(
  answers: Answers,
  index: SliceIndex,
  diagnostic: CheckedDiagnostic,
): boolean {
  const known = DECIDED.get(diagnostic);
  if (known !== undefined) return known;
  const parked =
    diagnostic.class === "compile-error" &&
    diagnostic.kind !== "written-type" &&
    (diagnostic.kind !== "static" || STATIC_FAULTS[diagnostic.rule.rule] === "parks") &&
    cannotRun(answers, index, diagnostic);
  DECIDED.set(diagnostic, parked);
  return parked;
}

/**
 * Whether the code a diagnostic is about cannot run, outside a parameter's default: by the flow graph's node at its
 * site, else at the nearest expression around it that has one, else by its statement's place (a store's target has no
 * node of its own).
 */
function cannotRun(answers: Answers, index: SliceIndex, diagnostic: CheckedDiagnostic): boolean {
  const { site } = diagnostic;
  const fault: Expression | Statement | undefined =
    diagnostic.kind === "static" && diagnostic.class === "compile-error"
      ? diagnostic.at
      : (index.findExpressionAt(site) ?? index.findStatementAt(site));
  if (fault !== undefined && !isStatement(fault) && index.inDefault(fault)) return false;
  if (answers.graph.expressionAt(site) ?? answers.graph.statementAt(site))
    return answers.cannotRunAt(site);
  let around = fault;
  while (around !== undefined && !isStatement(around)) {
    const node = flowNodeAt(answers, index, around);
    if (node !== undefined) return !answers.program().mayRun(node);
    around = index.parentOf(around) ?? index.statementOf(around);
  }
  if (around === undefined) return false;
  const place = statementPlace(answers, index, around);
  return place === null || !answers.program().mayRun(place);
}
