import { compileChild, runCompileTask, type CompileTask } from "../../../compile-continuation.js";
import type { TypePlan } from "../../../plan/model.js";
import { UNKNOWN_TYPE, union, type StaticType } from "../../../static-types.js";
import { PropertyTable } from "../../../static-types/property-tables.js";
import type { PlainKind, ScalarKind } from "../../../values/value-kinds.js";
import { closedType } from "../contract-descriptors.js";

// A load's published reader as the type the storage rules compare (ADR 0021 rules 6.2 and 6.3), which the language's
// relation (`isAssignable`) and its words (`describeValue`) read.

/**
 * The type of the values a check of `plan` passes: its inverse is `typePlan` (`src/type-plans.ts`). A part the plan
 * leaves out (a collection's `null` element) is `unknown`, so the type takes at least every value the check does; an
 * object's `keepExtra` is no part of a type. A compile task: a plan nests as deep as its value.
 */
export function staticTypeOfPlan(plan: TypePlan): StaticType {
  return runCompileTask(planTask(plan));
}

function* planTask(plan: TypePlan): CompileTask<StaticType> {
  switch (plan.kind) {
    case "union": {
      const types: StaticType[] = [];
      for (const member of plan.members) types.push(yield* compileChild(planTask(member)));
      return union(types);
    }
    case "list":
    case "set":
    case "dict":
      return {
        kind: plan.kind,
        element: plan.element === null ? UNKNOWN_TYPE : yield* compileChild(planTask(plan.element)),
      };
    case "object": {
      const properties = new PropertyTable();
      for (const property of plan.properties)
        properties.set(property.name, yield* compileChild(planTask(property.type)));
      return { kind: "object", properties };
    }
    case "never":
      return { kind: "never" };
    default: {
      // (every other plan names a kind without parts; a new form of plan fails here at compile time)
      const named: ScalarKind | PlainKind = plan.kind;
      return closedType(named) ?? UNKNOWN_TYPE;
    }
  }
}
