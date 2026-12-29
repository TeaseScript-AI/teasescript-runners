import type { CallExpression, Expression, FunctionDeclaration } from "../../../ast.js";
import { boundParameterName } from "../../../function-arguments.js";
import type { WorkLedger } from "../budget.js";
import { each, joined, mapped, passing } from "../charged-iteration.js";
import type { Fact } from "./producers.js";
import { namesRead } from "./syntax-walks.js";

/** The counter the region's walks charge. */
const STEPS = "regionSteps";

/** One relevant formal of an application: the fact its actual proves, or omitted (its default runs). */
export type Slot = { readonly formal: string } & (
  { readonly supplied: Fact } | { readonly omitted: true }
);

/** An application's vector (#2768): a slot for each relevant formal, in parameter order. */
export type Vector = readonly Slot[];

/**
 * The formals a regional answer is keyed by: each without a written type that the body or a default reads by name.
 * A written formal is typed by its declaration and owes no regional fact.
 */
export function relevantFormals(
  work: WorkLedger,
  declaration: FunctionDeclaration,
): readonly string[] {
  work.charge(STEPS);
  const roots: unknown[] = [declaration.body];
  for (const parameter of each(work, STEPS, declaration.parameters))
    roots.push(parameter.defaultValue);
  const read = namesRead(roots, () => {
    work.charge(STEPS);
  });
  return mapped(
    work,
    STEPS,
    passing(
      work,
      STEPS,
      declaration.parameters,
      (parameter) => parameter.typeAnnotation === null && read.has(parameter.name.name),
    ),
    (parameter) => parameter.name.name,
  );
}

/**
 * One call's binding (design report §1): each supplied formal's actual, by the formal it binds (a named argument's own
 * name, a positional one's parameter, `boundParameterName`), never by position after a left-out slot; a formal it
 * leaves out is omitted, apart from a supplied `null`. `null` where an argument binds no formal or one twice.
 */
export function bindingOf(
  work: WorkLedger,
  declaration: FunctionDeclaration,
  call: CallExpression,
): ReadonlyMap<string, Expression> | null {
  work.charge(STEPS);
  const actuals = new Map<string, Expression>();
  for (const [index, argument] of each(work, STEPS, call.arguments.entries())) {
    const formal = boundParameterName(declaration.parameters, argument, index);
    if (formal === undefined || actuals.has(formal)) return null;
    actuals.set(formal, argument.value);
  }
  return actuals;
}

/**
 * A binding's vector: each relevant formal's fact, what `prove` proves of its actual, or its omission; else the first
 * actual `prove` proves nothing of.
 */
export function vectorFrom(
  work: WorkLedger,
  binding: ReadonlyMap<string, Expression>,
  relevant: readonly string[],
  prove: (actual: Expression) => Fact | null,
): Vector | Expression {
  work.charge(STEPS);
  const slots: Slot[] = [];
  for (const formal of each(work, STEPS, relevant)) {
    const actual = binding.get(formal);
    if (actual === undefined) {
      slots.push({ formal, omitted: true });
      continue;
    }
    const fact = prove(actual);
    if (fact === null) return actual;
    slots.push({ formal, supplied: fact });
  }
  return slots;
}

/** Whether a vector was made: neither a text nor `null`, nor an expression, which has a `kind`. */
export function isVector(
  work: WorkLedger,
  made: Vector | Expression | string | null,
): made is Vector {
  work.charge(STEPS);
  return made !== null && typeof made !== "string" && !("kind" in made);
}

/** Whether a call's vectors were made (`specialize.ts`, `vectorsOfCall`): neither `null` nor the actual proved nothing of. */
export function isVectors(
  work: WorkLedger,
  made: readonly Vector[] | Expression | null,
): made is readonly Vector[] {
  work.charge(STEPS);
  return made !== null && !("kind" in made);
}

/**
 * A vector's key among one function's vectors, whose slots are its relevant formals in order: equal for two of them
 * exactly when every slot's kind, or its omission, is equal. It holds no formal's name, so its length is bounded by
 * the slots' count, a kind's name a slot, whatever their spelling. No rule of the core reads a formal's value
 * (`region/README.md`), so the values a key leaves out cannot change a request's answer.
 */
export function vectorKey(work: WorkLedger, vector: Vector): string {
  work.charge(STEPS);
  return joined(
    work,
    STEPS,
    mapped(work, STEPS, vector, (slot) => ("omitted" in slot ? "-" : slot.supplied.kind)),
    ",",
  );
}
