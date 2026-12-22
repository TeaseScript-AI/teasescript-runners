import type { AssignmentStatement, LetStatement, Statement } from "../../../ast.js";
import type { Declaration, Store } from "../check-result/slice-index.js";

/*
 * The declaration gates (`Contracts.untypedFunctionPlace`) read the destination's written type.
 * `carriesPartChecks` reads the store kind to decide where lowering can attach checks of parts.
 */

/** A transfer (an argument, a default, a `return`): gated where its destination has no declaration or no written type. */
export function bindingGate(declaration: Declaration | undefined): boolean {
  return declaration === undefined || declaration.typeAnnotation === null;
}

/**
 * An assignment in a function's body: gated where it stores into a parameter of no written type, or into its property.
 * That refuses no store by itself: its readers leave out a check there, or refuse a finding (`untypedFunctionPlace`).
 */
export function bodyGate(declaration: Declaration | undefined): boolean {
  return declaration?.kind === "functionParameter" && declaration.typeAnnotation === null;
}

/** Where lowering can attach part checks once the destination passes the function-place gate. */
export function carriesPartChecks(
  store: Statement | Store | undefined,
): store is LetStatement | AssignmentStatement {
  return store?.kind === "letStatement" || store?.kind === "assignmentStatement";
}
