import type { CollectionType, TypeAnnotation } from "../ast.js";

// The one place that spells a collection's type (V30 §13): the parser, the type checker's messages, the types the
// compiler infers and the runtime's own type plans all print theirs here.

/** What stands before the type of what a collection holds; a `]` closes each. */
const OPENING: Readonly<Record<CollectionType["kind"], string>> = {
  listType: "list[",
  setType: "set[",
  dictType: "dict[string, ",
};

/** A collection's type whose values are of the type `element` writes: `list[integer]`, `dict[string, integer]`. */
export function collectionTypeText(kind: "list" | "set" | "dict", element: string): string {
  return `${OPENING[`${kind}Type`]}${element}]`;
}

/** A written type as code: `list[list[integer]?]`, `(integer | string)?`. Built without native recursion. */
export function annotationText(type: TypeAnnotation): string {
  let text = "";
  const pending: (string | TypeAnnotation)[] = [type];
  for (let at = pending.pop(); at !== undefined; at = pending.pop()) {
    if (typeof at === "string") {
      text += at;
      continue;
    }
    switch (at.kind) {
      case "namedType":
        text += at.name;
        break;
      case "optionalType":
        if (at.value.kind === "unionType") pending.push(")?", at.value, "(");
        else pending.push("?", at.value);
        break;
      case "listType":
      case "setType":
      case "dictType":
        pending.push("]", at.element, OPENING[at.kind]);
        break;
      case "unionType":
        for (let index = at.members.length - 1; index >= 0; index -= 1) {
          pending.push(at.members[index]!);
          if (index > 0) pending.push(" | ");
        }
    }
  }
  return text;
}
