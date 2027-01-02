/** A type that somebody wrote: as the plan has it, and as the kinds that it names. The only place that reads one. */
import type { TypeAnnotation } from "../../ast.js";
import type { TypePlan } from "../../plan/model.js";
import { typeFromAnnotation } from "../../static-types/annotations.js";
import { typePlan } from "../../type-plans.js";
import type { Kinds, KindTable } from "./kinds.js";

export interface WrittenType {
  /** Null where it takes every value. */
  readonly plan: TypePlan | null;
  readonly kinds: Kinds;
}

export function writtenType(table: KindTable, annotation: TypeAnnotation): WrittenType {
  const plan = typePlan(typeFromAnnotation(annotation));
  return { plan, kinds: kindsOf(table, plan) };
}

// DEPTH: the nesting of a written type, which the parser bounds.
function kindsOf(table: KindTable, plan: TypePlan | null): Kinds {
  if (plan === null) return table.of("unknown");
  switch (plan.kind) {
    case "union":
      return plan.members.reduce((all, member) => all.or(kindsOf(table, member)), table.none);
    case "list":
    case "set":
    case "dict":
      return kindsOf(table, plan.element).in(plan.kind);
    case "number":
      return table.of("integer", "fraction", "calculated");
    case "never":
      return table.none;
    case "null":
    case "integer":
    case "string":
    case "boolean":
    case "duration":
    case "calendarDuration":
    case "angle":
    case "date":
    case "time":
    case "datetime":
    case "absoluteDateTime":
    case "script":
    case "regex":
    case "range":
    case "object":
    case "speaker":
    case "timer":
    case "media":
    case "camera":
    case "permanentButton":
    case "messageHandle":
      return table.of(plan.kind);
  }
}
