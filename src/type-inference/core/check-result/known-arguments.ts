import type { CallExpression, Expression } from "../../../ast.js";
import { unwrap } from "../../../expression-children.js";
import {
  isListFunction,
  LIST_FUNCTION_CONTRACTS,
  type ListFunction,
} from "../../../list-function-rules.js";
import {
  isNumericFunction,
  isNumericFailure,
  NUMERIC_CONTRACTS,
  numericResult,
  parameterArgument,
  type NumberSignature,
  type NumberDomain,
} from "../../../numeric-functions.js";
import { isRandomFunction, RANDOM_CONTRACTS } from "../../../random-functions.js";
import type { KnownValues } from "../../../static-evaluation.js";
import type { SourceSite } from "../../graph.js";
import type { StaticDiagnostic } from "../result.js";
import { NUMBER_FUNCTIONS } from "../slice-builtins.js";
import type { SliceIndex } from "./slice-index.js";

/**
 * A built-in's signature and the domains of its numbers (`NumberDomain`): a slice function's of numbers, numeric or
 * random, or a list function's of values, such as `percentile`'s percentage; for a list function the signature is only
 * an adapter for `parameterArgument`'s positional lookup, its list's slot included. `null` for any other.
 */
function domainsOf(
  name: string,
): { readonly signature: NumberSignature; readonly domains: readonly NumberDomain[] } | null {
  if (isListFunction(name)) {
    const contract: ListFunction = LIST_FUNCTION_CONTRACTS[name];
    return contract.takes === "values"
      ? {
          signature: { takes: "numbers", parameters: contract.parameters },
          domains: contract.domains,
        }
      : null;
  }
  if (!Object.hasOwn(NUMBER_FUNCTIONS, name)) return null;
  const signature = NUMBER_FUNCTIONS[name]!;
  if (isNumericFunction(name)) return { signature, domains: NUMERIC_CONTRACTS[name].domains };
  const random = isRandomFunction(name) ? RANDOM_CONTRACTS[name] : undefined;
  return { signature, domains: random?.takes === "numbers" ? random.domains : [] };
}

/** A call's positional arguments and its named ones, as `parameterArgument` reads them. */
function argumentsOf(call: CallExpression): {
  readonly positional: readonly Expression[];
  readonly named: Readonly<Record<string, Expression>>;
} {
  return {
    positional: call.arguments.flatMap((argument) =>
      argument.kind === "positionalArgument" ? [argument.value] : [],
    ),
    named: Object.fromEntries(
      call.arguments.flatMap((argument) =>
        argument.kind === "namedArgument" ? [[argument.name.name, argument.value] as const] : [],
      ),
    ),
  };
}

/**
 * V30 §4, §13: each call of a slice built-in whose known values its contract refuses, where the run faults (TSR036,
 * TSR039), as TSV043 with the runtime's sentence: the call's first such domain, at the one argument it reads, else at
 * the call; else a `pow` without a result, at the call. A draw from an empty range is not one: V30 §6 plans it, with
 * TSV046 where both bounds are written as numbers, and the draw stops the run (TSR041, #5691).
 */
export function knownArgumentErrors(
  index: SliceIndex,
  values: KnownValues,
): { readonly errors: StaticDiagnostic[]; readonly atArguments: SourceSite[] } {
  const found: StaticDiagnostic[] = [];
  // (an argument's site, and its site past the parentheses that group it, where another check reads it)
  const atArguments: SourceSite[] = [];
  const error = (at: Expression, message: string, argument: boolean): void => {
    const diagnostic: StaticDiagnostic = {
      class: "compile-error",
      kind: "static",
      code: "TSV043",
      site: index.site(at),
      rule: { rule: "operand", code: "TSV043", message },
    };
    found.push(diagnostic);
    if (argument) atArguments.push(diagnostic.site, index.site(unwrap(at)));
  };
  for (const call of index.calls) {
    if (call.callee.kind !== "identifier") continue;
    const name = call.callee.name;
    const { positional, named } = argumentsOf(call);
    const numbered = domainsOf(name);
    if (numbered === null) continue;
    const failed = numbered.domains.some((domain) => {
      const read = domain.reads.map((parameter) =>
        parameterArgument(numbered.signature, parameter, positional, named),
      );
      const numbers = read.flatMap((argument) => {
        const value = argument === undefined ? undefined : values.known(argument);
        return typeof value === "number" ? [value] : [];
      });
      const problem = numbers.length < read.length ? undefined : domain.problem(numbers);
      if (problem !== undefined)
        error(read.length === 1 ? read[0]! : call, problem, read.length === 1);
      return problem !== undefined;
    });
    // (only `pow` needs a known result checked past its domains: a draw's result needs its draw; asking another's
    // arguments again would spend the known values' work, `compiler.known-value-work`)
    if (failed || name !== "pow") continue;
    const [base, exponent] = positional.map((argument) => values.known(argument));
    if (typeof base !== "number" || typeof exponent !== "number") continue;
    const result = numericResult(NUMERIC_CONTRACTS.pow, [base, exponent], {});
    if (isNumericFailure(result)) error(call, result.failure, false);
  }
  return { errors: found, atArguments };
}
