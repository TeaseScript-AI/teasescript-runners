import type { TypeTerm } from "../../graph.js";
import { kindBits, NULL } from "../narrowing/kind-bits.js";
import { propertyStep } from "../projection-steps.js";
import {
  DEEPEST,
  DICT,
  kindsIn,
  LIST,
  OPEN_ELEMENT,
  SET,
  SEVERAL,
  UNION,
  type Value,
  type Values,
} from "./values.js";

/**
 * What a value of the type `term` may be; `cell` gives what a literal's own cell holds. The part that stands at level
 * `DEEPEST` is not known where it has parts of its own, and all above it is. At most `DEEPEST` calls deep: `single` asks
 * it again for the types one level down, and a union's members are read at their own level.
 */
export function typeValue(
  values: Values,
  term: TypeTerm,
  cell: (place: number) => Value = () => values.unknown,
  level = 1,
): Value {
  let joined = values.nothing;
  const members = [term];
  let collections = 0;
  for (let member = members.pop(); member !== undefined; member = members.pop())
    if (member.kind === "union") for (const each of member.members) members.push(each);
    else {
      const one = single(values, member, cell, level);
      if (level === DEEPEST && one.depth > 1) return values.unknown;
      if ((one.kinds & (LIST | SET | DICT)) !== 0) collections += 1;
      joined = values.join(joined, one);
    }
  const kinds = kindsIn(joined.kinds & ~NULL).length;
  const union = term.kind === "union" && kinds > 1 ? UNION : 0;
  const marks = union | (collections > 1 ? SEVERAL : 0);
  return marks === 0 ? joined : values.with(joined, { marks: joined.marks | marks });
}

function single(
  values: Values,
  term: Exclude<TypeTerm, { readonly kind: "union" }>,
  cell: (place: number) => Value,
  level: number,
): Value {
  if (level > DEEPEST) return values.unknown;
  switch (term.kind) {
    case "atom":
    case "restricted":
      return values.of(kindBits(term.name));
    case "never":
      return values.nothing;
    case "dynamic":
      // (what a written `list` holds may be anything, as data from outside: V30 §12)
      return term.why === "unknown member"
        ? values.unknown
        : values.outside;
    case "list":
    case "set":
    case "dict": {
      const element = typeValue(values, term.element, cell, level + 1);
      return values.of(kindBits(term.kind), {
        marks: term.element.kind === "dynamic" && element === values.outside ? OPEN_ELEMENT : 0,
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
