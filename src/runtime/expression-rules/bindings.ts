import type { PlanSourceLocation } from "../../plan/model.js";
import { copySpan } from "../../plan/source-location.js";
import type { SourceSpan } from "../../source.js";
import { fault, internalFault, RuntimeFault } from "../errors.js";

/** `TSR070`: the top-level variable `name` is read or set before its `let` has run in this activation (ADR 0022 §3.4). */
export function noValueYet(name: string, span: SourceSpan | PlanSourceLocation): RuntimeFault {
  return new RuntimeFault(
    "TSR070",
    `'${name}' has no value yet: its 'let ${name}' has not run. Give ${name} a value before it is used.`,
    copySpan(span),
  );
}

/** `TSR001`: a global's declaration of a name a binding the declaration sees already has. */
export function globalSetUpTwice(name: string, span: PlanSourceLocation): RuntimeFault {
  return fault("TSR001", internalFault(`The plan sets up global '${name}' twice.`), span);
}

/** `TSR001`: a `let` of a name a binding the declaration sees already has. */
export function declaredTwice(name: string, span: PlanSourceLocation): RuntimeFault {
  return fault(
    "TSR001",
    internalFault(`The plan declares variable '${name}' twice in the same scope.`),
    span,
  );
}

/** `TSR001`: a parameter's name is a visible variable's, which the compiler refuses unless the host gives it (`TSV001`). */
export function parameterNameVisible(
  name: string,
  span: SourceSpan | PlanSourceLocation,
): RuntimeFault {
  return fault(
    "TSR001",
    internalFault(
      `The plan gives parameter '${name}' the name of a variable that is already visible.`,
    ),
    span,
  );
}

/**
 * `TSR006`: a name the running code cannot find that is no top-level variable whose `let` has not run, such as a
 * configured global the host did not supply.
 */
export function undeclaredName(name: string, span: SourceSpan | PlanSourceLocation): RuntimeFault {
  return fault(
    "TSR006",
    internalFault(`The plan uses the name '${name}' but does not declare it.`),
    span,
  );
}
