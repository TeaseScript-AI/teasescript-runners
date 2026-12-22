import type { AssignmentStatement, Expression } from "../../../ast.js";
import type { Answers } from "../answers.js";
import type { CheckedDiagnostic } from "../result.js";
import { statementPlace, type SliceIndex } from "./slice-index.js";

/*
 * ADR 0021 rule 1.11: a type fault where code cannot run is a warning. Only a consumer's type error is: a store, a member
 * or element selection, a whole-number use, an operator's operand, an argument whose kinds a built-in, an ask or an
 * import refuses (`typed`). Every other error stays one, as the rule's "what stays" has it: any fault inside a
 * parameter's default, which its function checks (rule 1.5), a written type's, storage's and the other static rules'.
 */

const FAULT_KINDS: ReadonlySet<CheckedDiagnostic["kind"]> = new Set([
  "written-target",
  "member-read",
  "integer-use",
  "operator",
]);

/** The sentence a parked fault's warning adds to its error's. */
export const PARKED_SENTENCE =
  "This code cannot run yet, so this is a warning; once it can run, it is an error.";

const DECIDED = new WeakMap<CheckedDiagnostic, boolean>();
const TARGETS = new WeakMap<SliceIndex, ReadonlyMap<Expression, AssignmentStatement>>();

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
    (FAULT_KINDS.has(diagnostic.kind) ||
      (diagnostic.kind === "static" &&
        diagnostic.rule.rule === "operand" &&
        diagnostic.rule.typed === true)) &&
    cannotRun(answers, index, diagnostic) &&
    !inDefault(index, diagnostic);
  DECIDED.set(diagnostic, parked);
  return parked;
}

/**
 * Whether the code at a diagnostic's site cannot run (`Answers.cannotRunAt`); a store's target, an element's or a
 * property's at any depth, or a receiver, which has no node of its own, by its store's place.
 */
function cannotRun(answers: Answers, index: SliceIndex, diagnostic: CheckedDiagnostic): boolean {
  const { site } = diagnostic;
  if (answers.graph.expressionAt(site) ?? answers.graph.statementAt(site))
    return answers.cannotRunAt(site);
  const expression = index.findExpressionAt(site);
  const store =
    expression === undefined
      ? undefined
      : (index.storeOfReceiver(expression) ?? targetsOf(index).get(expression));
  if (store === undefined) return false;
  const place = statementPlace(answers, index, store);
  return place === null || !answers.program().mayRun(place);
}

/** Each store's target and, below it, each element's or property's receiver it selects from, with its store. */
function targetsOf(index: SliceIndex): ReadonlyMap<Expression, AssignmentStatement> {
  let found = TARGETS.get(index);
  if (found === undefined) {
    const targets = new Map<Expression, AssignmentStatement>();
    for (const statement of index.statements) {
      if (statement.kind !== "assignmentStatement") continue;
      for (
        let target: Expression = statement.target;
        target.kind === "indexExpression" || target.kind === "propertyAccessExpression";
        target = target.object
      )
        targets.set(target, statement);
    }
    TARGETS.set(index, (found = targets));
  }
  return found;
}

/** Whether a diagnostic stands in a parameter's default, at any depth, which its function checks (rule 1.5). */
function inDefault(index: SliceIndex, diagnostic: CheckedDiagnostic): boolean {
  const expression = index.findExpressionAt(diagnostic.site);
  return expression !== undefined && index.inDefault(expression);
}
