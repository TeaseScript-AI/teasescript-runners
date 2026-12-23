import type { TypeTerm } from "../../graph.js";
import { kindBits, NULL } from "../narrowing/kind-bits.js";
import { propertyStep } from "../projection-steps.js";
import { DEEPEST, kindsIn, UNION, type Value, type Values } from "./values.js";

/**
 * What a value of the type `term` may be; `cell` gives what a literal's own cell holds. At most `DEEPEST` calls deep:
 * `single` asks it again for the types one level down, and a union's members are read at their own level.
 */
export function typeValue(
  values: Values,
  term: TypeTerm,
  cell: (place: number) => Value = () => values.unknown,
  level = 1,
): Value {
  if (level > DEEPEST) return values.unknown;
  let joined = values.nothing;
  const members = [term];
  for (let member = members.pop(); member !== undefined; member = members.pop())
    if (member.kind === "union") for (const each of member.members) members.push(each);
    else joined = values.join(joined, single(values, member, cell, level));
  const kinds = kindsIn(joined.kinds & ~NULL).length;
  return term.kind === "union" && kinds > 1
    ? values.with(joined, { marks: joined.marks | UNION })
    : joined;
}

function single(
  values: Values,
  term: Exclude<TypeTerm, { readonly kind: "union" }>,
  cell: (place: number) => Value,
  level: number,
): Value {
  switch (term.kind) {
    case "atom":
    case "restricted":
      return values.of(kindBits(term.name));
    case "never":
      return values.nothing;
    case "dynamic":
      return term.why === "unwritten parts" || term.why === "unknown member"
        ? values.unknown
        : values.outside;
    case "list":
    case "set":
    case "dict": {
      const element = typeValue(values, term.element, cell, level + 1);
      return values.of(kindBits(term.kind), {
        element: element === values.nothing ? null : element,
      });
    }
    case "object": {
      if (term.properties === null) return values.of(kindBits("object"));
      let object = values.of(kindBits("object"), { parts: null });
      for (const { name, type } of term.properties)
        object = values.property(
          object,
          values.name(propertyStep(name)),
          typeValue(values, type, cell, level + 1),
        );
      return object;
    }
    case "ref":
      return cell(term.place);
  }
}
