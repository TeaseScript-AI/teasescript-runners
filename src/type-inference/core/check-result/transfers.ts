// The values stored into a function's places (`Transfer`): the declaration a check of one reads, and the words the plan
// labels its place with.
import type { FunctionDeclaration, FunctionParameter } from "../../../ast.js";
import type { Answers } from "../answers.js";
import { type Declaration, type SliceIndex, type Transfer, transferAt } from "./slice-index.js";

/** A transfer's place as its check reads it: its declaration, and the place in the plan's words. */
export interface TransferTarget {
  /** A parameter, or the function's result as its name and written result type; `undefined` for an argument no parameter takes. */
  readonly declaration: Declaration | undefined;
  /** `parameter 'x' of 'f'`, or `the result of 'f'`, as today's checker labels the same place. */
  readonly label: string;
  /** A parameter's function and the parameter itself (#2768 step 3b, row 2). */
  readonly fn?: FunctionDeclaration | undefined;
  readonly parameter?: FunctionParameter | undefined;
}

/**
 * The place a transfer stores into: the parameter an argument fills (as the analysis bound it, a dead call's argument
 * for a written parameter included), a default's parameter, a `return`'s result.
 */
export function transferTarget(
  answers: Answers,
  index: SliceIndex,
  store: Transfer,
): TransferTarget {
  if (store.kind === "returnStatement") {
    const fn = index.functionOf(store);
    return {
      declaration:
        fn === undefined
          ? undefined
          : { kind: "functionResult", name: fn.name, typeAnnotation: fn.returnTypeAnnotation },
      label: `the result of '${fn?.name.name ?? ""}'`,
    };
  }
  const owner =
    store.kind === "functionParameter"
      ? { fn: index.functionOf(store), parameter: store }
      : argumentOwner(answers, index, store);
  return {
    fn: owner?.fn,
    parameter: owner?.parameter,
    declaration: owner?.parameter,
    label: `parameter '${owner?.parameter?.name.name ?? ""}' of '${owner?.fn?.name.name ?? ""}'`,
  };
}

/** The function an argument's call calls and the parameter the analysis bound the argument to, if any. */
function argumentOwner(
  answers: Answers,
  index: SliceIndex,
  argument: Exclude<Transfer, { kind: "returnStatement" | "functionParameter" }>,
): {
  readonly fn: FunctionDeclaration | undefined;
  readonly parameter: FunctionParameter | undefined;
} {
  const fn = index.calleeOf(argument);
  const bound =
    transferAt(answers, index, argument.value, "argument") ??
    transferAt(answers, index, argument.value, "dead argument");
  return { fn, parameter: bound?.index === undefined ? undefined : fn?.parameters[bound.index] };
}
