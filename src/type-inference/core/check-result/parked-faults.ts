import type { Expression, Statement } from "../../../ast.js";
import { createDiagnostic, type Diagnostic, DiagnosticSeverity } from "../../../diagnostics.js";
import type { SourceSpan } from "../../../source.js";
import type { SourceSite } from "../../graph.js";
import type { Answers } from "../answers.js";
import type { CheckedDiagnostic, StaticErrorRule } from "../result.js";
import { isStatement } from "../slice-syntax/union-reads.js";
import { mayRunAt, type SliceIndex } from "./slice-index.js";

/*
 * ADR 0021 rule 1.11: a fault where code cannot run is a warning. Here alone is decided which: every error but the kept
 * ones, a written type's, those `STATIC_FAULTS` says stay, and any fault inside a parameter's default, which its
 * function checks (rule 1.5); and at which place a refusal may be one (`refusalCannotRun`), its stage being `meet`'s to
 * judge (`../backend.ts`).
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
  "constant-write": "parks",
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

/**
 * The warning of a refusal in code that cannot run (rule 1.11): `what` as the refusal's own error names it. It predicts
 * no refusal, since some forms are refused only where no call or value reaches them.
 */
export function parkedRefusal(what: string, span: SourceSpan): Diagnostic {
  return createDiagnostic(
    DiagnosticSeverity.Warning,
    "TSC014",
    `The type checker does not cover ${what} yet. This code cannot run yet, so this is a warning; once it can run, it may stop this script from playing.`,
    span,
  );
}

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

/** `mayRunAt` for a fault: one in a parameter's default stays an error, since its function checks the default (rule 1.5). */
function faultMayRunAt(
  answers: Answers,
  index: SliceIndex,
  site: SourceSite,
  named?: Expression | Statement,
): boolean | null {
  const at = named ?? index.findExpressionAt(site);
  if (at !== undefined && !isStatement(at) && index.inDefault(at)) return true;
  return mayRunAt(answers, index, site, named);
}

/** `parkedFault` of the error at `site` of `operand` (`operandErrors`), asked before its diagnostic is made. */
export function parkedOperandError(
  answers: Answers,
  index: SliceIndex,
  operand: Expression,
  site: SourceSite,
): boolean {
  return (
    STATIC_FAULTS.operand === "parks" && faultMayRunAt(answers, index, site, operand) === false
  );
}

/** Whether the code a diagnostic is about cannot run, a known value's error at the code it names. */
function cannotRun(answers: Answers, index: SliceIndex, diagnostic: CheckedDiagnostic): boolean {
  const named =
    diagnostic.kind === "static" && diagnostic.class === "compile-error"
      ? diagnostic.at
      : undefined;
  return faultMayRunAt(answers, index, diagnostic.site, named) === false;
}

/**
 * Whether a refusal at `site` stands in code that cannot run, outside a `load`, which declares its key's type there too
 * (rule 1.11); one of a diagnostic shown away from the store that causes it, at a first read or at the literal that
 * lacks a property, only where that store cannot run either. A function's own analysis says it of none: it does not
 * know what runs.
 */
export function refusalCannotRun(
  answers: Answers,
  index: SliceIndex,
  site: SourceSite,
  diagnostic: CheckedDiagnostic | undefined,
): boolean {
  if (answers.program().regional || faultMayRunAt(answers, index, site) !== false) return false;
  for (let at = index.findExpressionAt(site); at !== undefined; at = index.parentOf(at))
    if (at.kind === "loadExpression") return false;
  const rule = diagnostic !== undefined && "rule" in diagnostic ? diagnostic.rule : undefined;
  const cause = rule?.rule === "store" ? rule.brought : rule?.rule === "absent" ? rule.store : null;
  return cause === null || faultMayRunAt(answers, index, cause) === false;
}
