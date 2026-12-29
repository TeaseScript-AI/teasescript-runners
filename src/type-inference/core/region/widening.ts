import type { FunctionDeclaration } from "../../../ast.js";
import type { WorkLedger } from "../budget.js";
import { each, mapped } from "../charged-iteration.js";
import type { Vector } from "./binder.js";
import { WRITTEN_SCALARS } from "./eligible.js";
import { bareOf, type FactKind, factOf } from "./producers.js";

/** The counter the region's walks charge. */
const STEPS = "regionSteps";

/**
 * The formals widened to a number (V30 §12): one whose contributor, a slot of a source call's vectors
 * (`contributions`: a live call's in each application it is not `unreached` in, a dead one's or one's after `exit` by
 * its literals), or its default (a literal, or an earlier formal's written or widened type), is a number. `null` where
 * a default has no such type: the function keeps the base's answer (unresolved widening).
 */
export function widenedFormals(
  work: WorkLedger,
  declaration: FunctionDeclaration,
  contributions: readonly Vector[],
  relevant: readonly string[],
): ReadonlySet<string> | null {
  work.charge(STEPS);
  const kinds = new Map<string, Set<FactKind | "other">>();
  for (const name of each(work, STEPS, relevant)) kinds.set(name, new Set());
  for (const vector of each(work, STEPS, contributions))
    for (const slot of each(work, STEPS, vector))
      if ("supplied" in slot) kinds.get(slot.formal)!.add(slot.supplied.kind);
  const widened = new Set<string>();
  // (each formal's kinds as a later default reads it: its written type's, or its contributors' after its widening)
  const effective = new Map<string, ReadonlySet<FactKind | "other">>();
  for (const parameter of each(work, STEPS, declaration.parameters)) {
    const name = parameter.name.name;
    const written = parameter.typeAnnotation;
    if (written !== null) {
      const kind = written.kind === "namedType" ? WRITTEN_SCALARS.get(written.name) : undefined;
      effective.set(name, new Set([kind ?? "other"]));
      continue;
    }
    const contributors = kinds.get(name);
    if (contributors === undefined) continue;
    const value = parameter.defaultValue === null ? null : bareOf(work, parameter.defaultValue);
    if (value !== null) {
      const fact = factOf(work, value);
      const earlier = value.kind === "identifier" ? effective.get(value.name) : undefined;
      if (fact !== null) contributors.add(fact.kind);
      else if (earlier !== undefined)
        for (const kind of each(work, STEPS, earlier)) contributors.add(kind);
      else return null;
    }
    if (contributors.has("other")) return null;
    if (contributors.has("number")) {
      widened.add(name);
      contributors.delete("integer");
    }
    effective.set(name, contributors);
  }
  return widened;
}

/** A vector with the widened formals' `integer` facts made `number`, each value kept; other facts as they are. */
export function widen(work: WorkLedger, vector: Vector, widened: ReadonlySet<string>): Vector {
  work.charge(STEPS);
  return mapped(work, STEPS, vector, (slot) =>
    "supplied" in slot && slot.supplied.kind === "integer" && widened.has(slot.formal)
      ? { formal: slot.formal, supplied: { kind: "number", value: slot.supplied.value } }
      : slot,
  );
}
