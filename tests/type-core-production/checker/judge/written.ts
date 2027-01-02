/** A type that the creator wrote, and whether a value fits it. */
import type { TypeAnnotation } from "../../../../src/ast.js";
import { kindOf, type Value } from "./values.js";

/** Whether `value is TYPE` holds, which is also whether a place of that type takes the value. */
export function fits(value: Value, type: TypeAnnotation): boolean {
  switch (type.kind) {
    case "namedType": {
      const kind = kindOf(value);
      return kind === type.name || (type.name === "number" && kind === "integer");
    }
    case "optionalType":
      return value === null || fits(value, type.value);
    case "unionType":
      return type.members.some((member) => fits(value, member));
    case "listType":
    case "setType":
      return (
        value !== null &&
        typeof value === "object" &&
        value.kind === (type.kind === "listType" ? "list" : "set") &&
        value.items.every((item) => fits(item, type.element))
      );
    case "dictType":
      return (
        value !== null &&
        typeof value === "object" &&
        value.kind === "dict" &&
        [...value.entries.values()].every((item) => fits(item, type.element))
      );
  }
}

/** The type of what a list, a set or a dict of this type holds, where the creator wrote one. */
export function elementOf(type: TypeAnnotation | null): TypeAnnotation | null {
  if (type === null) return null;
  switch (type.kind) {
    case "listType":
    case "setType":
    case "dictType":
      return type.element;
    case "optionalType":
      return elementOf(type.value);
    case "unionType": {
      const members = type.members.map(elementOf).filter((member) => member !== null);
      const [first] = members;
      return first === undefined
        ? null
        : members.length === 1
          ? first
          : { kind: "unionType", members, span: type.span };
    }
    case "namedType":
      return null;
  }
}
