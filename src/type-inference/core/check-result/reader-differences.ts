import type { TypePlan } from "../../../plan/model.js";
import { joinSteps } from "../budget.js";
import { propertyStep } from "../projection-steps.js";
import type { ReaderDifference, ReaderPart } from "../result.js";
import { provesAtLeastAsStrict } from "./kept-checks.js";
import { ANY_VALUE } from "./store-contracts.js";

/**
 * The properties in which two disagreeing readers of a storage key differ (ADR 0021 rule 6.3): the first that keeps each
 * from accepting every value of the other. None where one of the two fails at no property, as a number against text.
 */
export function readerDifferences(earlier: TypePlan, loaded: TypePlan): ReaderDifference[] {
  const there = firstDifference(earlier, loaded);
  const here = firstDifference(loaded, earlier);
  if (there === null || here === null) return [];
  const first = { path: here.path, earlier: here.wide, loaded: here.narrow };
  if (there.path.join("\n") === here.path.join("\n")) return [first];
  return [first, { path: there.path, earlier: there.narrow, loaded: there.wide }];
}

interface Difference {
  readonly path: readonly string[];
  readonly narrow: ReaderPart;
  readonly wide: ReaderPart;
}

/** The innermost property at which `wide` is not proved to accept every value of `narrow`, which it is not. */
function firstDifference(narrow: TypePlan, wide: TypePlan): Difference | null {
  let path: readonly string[] = [];
  let found: Difference | null = null;
  let [from, to] = [narrow, wide];
  for (;;) {
    if (from.kind === "union") {
      const refused = from.members.find((member) => !provesAtLeastAsStrict(member, to));
      if (refused === undefined) return found;
      from = refused;
    } else if (to.kind === "union") {
      const { kind } = from;
      const same = to.members.find((member) => member.kind === kind);
      if (same === undefined) return found;
      to = same;
    } else if (from.kind === "object" && to.kind === "object") {
      const own = new Map(from.properties.map(({ name, type }) => [name, type]));
      const refused = to.properties.find(
        (property) => !provesAtLeastAsStrict(from, { kind: "object", properties: [property] }),
      );
      if (refused === undefined) return found;
      path = joinSteps(path, [propertyStep(refused.name)]);
      const type = own.get(refused.name);
      if (type === undefined) return { path, narrow: "absent", wide: partOf(refused.type) };
      found = { path, narrow: partOf(type), wide: partOf(refused.type) };
      [from, to] = [type, refused.type];
    } else if (
      (from.kind === "list" || from.kind === "set" || from.kind === "dict") &&
      from.kind === to.kind
    ) {
      if (from.element === null || to.element === null) return found;
      path = joinSteps(path, [from.kind === "dict" ? "entry" : "element"]);
      [from, to] = [from.element, to.element];
    } else return found;
  }
}

function partOf(type: TypePlan): ReaderPart {
  return provesAtLeastAsStrict(ANY_VALUE, type) ? "any" : type;
}
