import type { Expression, Statement } from "../../../ast.js";
import { createDiagnostic, type Diagnostic, DiagnosticSeverity } from "../../../diagnostics.js";
import type { SourceSpan } from "../../../source.js";
import type { SourceSite } from "../../graph.js";
import type { Answers } from "../answers.js";
import type { CheckedDiagnostic, StaticErrorRule } from "../result.js";
import { isStatement } from "../slice-syntax/union-reads.js";
import { flowNodeAt, statementPlace, type SliceIndex } from "./slice-index.js";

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

/** Whether the code a diagnostic is about cannot run (`siteCannotRun`), a known value's error at the code it names. */
function cannotRun(answers: Answers, index: SliceIndex, diagnostic: CheckedDiagnostic): boolean {
  const named =
    diagnostic.kind === "static" && diagnostic.class === "compile-error"
      ? diagnostic.at
      : undefined;
  return siteCannotRun(answers, index, diagnostic.site, named);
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
  if (answers.program().regional || !siteCannotRun(answers, index, site)) return false;
  for (let at = index.findExpressionAt(site); at !== undefined; at = index.parentOf(at))
    if (at.kind === "loadExpression") return false;
  const rule = diagnostic !== undefined && "rule" in diagnostic ? diagnostic.rule : undefined;
  const cause = rule?.rule === "store" ? rule.brought : rule?.rule === "absent" ? rule.store : null;
  return cause === null || siteCannotRun(answers, index, cause);
}

/**
 * Whether the code at `site` cannot run by rule 1.11's list, outside a parameter's default: by the flow graph's node
 * there, else at the nearest expression around it that has one, else by its statement's place (a store's target has no
 * node of its own). `at` is the code itself where the caller holds it. `false` too where `site` holds no code.
 */
function siteCannotRun(
  answers: Answers,
  index: SliceIndex,
  site: SourceSite,
  at: Expression | Statement | undefined = index.findExpressionAt(site) ??
    index.findStatementAt(site),
): boolean {
  if (at !== undefined && !isStatement(at) && index.inDefault(at)) return false;
  if (answers.graph.expressionAt(site) ?? answers.graph.statementAt(site))
    return answers.cannotRunAt(site);
  let around = at;
  while (around !== undefined && !isStatement(around)) {
    const node = flowNodeAt(answers, index, around);
    if (node !== undefined) return !answers.program().mayRun(node);
    around = index.parentOf(around) ?? index.statementOf(around);
  }
  if (around === undefined) return false;
  const place = statementPlace(answers, index, around);
  return place === null || !answers.program().mayRun(place);
}
