import type { AssignmentStatement, LetStatement, Statement } from "../../../ast.js";
import type { Declaration, Store } from "../check-result/slice-index.js";
import type { Definition } from "../definitions.js";
import type { AnalysisInput } from "../region/input.js";

/*
 * The declaration gates (`Contracts.untypedFunctionPlace`) read the destination's written type.
 * `carriesPartChecks` reads the store kind to decide where lowering can attach checks of parts;
 * `storeCarriesPartChecks` asks both of a definition.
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

/**
 * Whether a definition's own statement carries the checks of its value's parts: a variable's start or an assignment,
 * except into a parameter without a written type or its property. An `add`, an argument, a default and a return do not.
 */
export function storeCarriesPartChecks(program: AnalysisInput, d: Definition): boolean {
  const place = program.place(d.place).kind;
  return (
    d.kind === "whole" &&
    d.fn === undefined &&
    carriesPartChecks(d.node.statement) &&
    !bodyGate(
      place.kind === "parameter"
        ? program.functionRegion(place.fn)?.declaration.parameters[place.index]
        : undefined,
    )
  );
}
