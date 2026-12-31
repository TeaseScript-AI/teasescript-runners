import type { EnumUse, Expression } from "./ast.js";

/**
 * How other code may change a variable: by assigning it, or only by changing the list, set, dict, or object it holds in
 * place, which keeps the variable on the same value, so never null.
 */
export type Sharing = "assigns" | "changes";

/** Records how `name` is changed, where an assignment says more than a change in place. */
export function noteSharing<K>(writes: Map<K, Sharing>, name: K, how: Sharing): void {
  if (writes.get(name) !== "assigns") writes.set(name, how);
}

/** The variable a place belongs to, such as `xs` for `xs[0].name`, or `null` for a place no variable holds. */
export function rootName(expression: Expression): string | null {
  let node = expression;
  while (
    node.kind === "parenthesizedExpression" ||
    node.kind === "propertyAccessExpression" ||
    node.kind === "indexExpression"
  )
    node = node.kind === "parenthesizedExpression" ? node.expression : node.object;
  return node.kind === "identifier" ? node.name : null;
}

/** The enum whose data, or whose `toObject()`, the place `expression` is or belongs to (`bindEnums`). */
export function enumUseOf(expression: Expression): EnumUse | undefined {
  for (let node = expression; ;) {
    if (node.kind === "parenthesizedExpression") node = node.expression;
    else if (node.kind === "identifier") return node.ofEnum;
    else if (node.kind === "propertyAccessExpression" && node.ofEnum !== undefined)
      return node.ofEnum;
    else if (node.kind === "propertyAccessExpression" || node.kind === "indexExpression")
      node = node.object;
    else return undefined;
  }
}
