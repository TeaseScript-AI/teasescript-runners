/**
 * The written type that a value lands in directly (V30 §18, "Defaults follow the same rule"): a typed variable, an item
 * or an entry of it, a typed parameter, a typed result. It reaches the items of a literal that is written there.
 */
import type { Expression, Statement, TypeAnnotation } from "../../../../src/ast.js";
import type { Names, Routine } from "./names.js";
import { elementOf } from "./written.js";

export type Landings = ReadonlyMap<Expression, TypeAnnotation>;

export function landingsOf(names: Names): Landings {
  const landings = new Map<Expression, TypeAnnotation>();
  const land = (value: Expression | null, type: TypeAnnotation | null): void => {
    if (value === null || type === null) return;
    landings.set(value, type);
    // (a bare `list` leaves open what is in it, which its own type then says of each item)
    const inner = elementOf(type) ?? type;
    switch (value.kind) {
      case "parenthesizedExpression":
        land(value.expression, type);
        return;
      case "binaryExpression":
        if (value.operator === "otherwise") {
          land(value.left, type);
          land(value.right, type);
        }
        return;
      case "listLiteral":
      case "setLiteral":
        for (const element of value.elements) land(element, inner);
        return;
      case "dictLiteral":
        for (const entry of value.entries) land(entry.value, inner);
        return;
      default:
    }
  };
  const placeType = (place: Expression): TypeAnnotation | null => {
    switch (place.kind) {
      case "identifier":
        return names.uses.get(place)?.written ?? null;
      case "parenthesizedExpression":
        return placeType(place.expression);
      case "indexExpression":
        return elementOf(placeType(place.object));
      default:
        return null;
    }
  };
  const walk = (part: unknown, file: number, routine: Routine | null): void => {
    if (Array.isArray(part)) {
      for (const each of part) walk(each, file, routine);
      return;
    }
    if (typeof part !== "object" || part === null || "offset" in part) return;
    let inner = routine;
    if ("kind" in part && typeof part.kind === "string") {
      // EVIDENCE: invariant: every object of the tree with a `kind` is a node of the parser's own types.
      const node = part as Statement | Expression;
      switch (node.kind) {
        case "letStatement":
          land(node.initializer, node.typeAnnotation);
          break;
        case "globalStatement":
          land(node.initial, node.typeAnnotation);
          break;
        case "assignmentStatement":
          land(node.value, placeType(node.target));
          break;
        case "functionDeclaration":
          inner = names.routineOf(node.name.name, file) ?? null;
          for (const { defaultValue, typeAnnotation } of node.parameters)
            land(defaultValue, typeAnnotation);
          break;
        case "returnStatement":
          land(node.value, routine?.declaration.returnTypeAnnotation ?? null);
          break;
        case "callExpression": {
          const { callee } = node;
          if (callee.kind === "propertyAccessExpression" && callee.property.name === "add")
            land(node.arguments[0]?.value ?? null, elementOf(placeType(callee.object)));
          const own = callee.kind === "identifier" ? names.routineOf(callee.name, file) : undefined;
          for (const [i, argument] of node.arguments.entries())
            land(
              argument.value,
              (argument.kind === "namedArgument"
                ? own?.parameters.find(({ name }) => name === argument.name.name)
                : own?.parameters[i]
              )?.written ?? null,
            );
          break;
        }
        default:
      }
    }
    for (const each of Object.values(part)) walk(each, file, inner);
  };
  for (const { program, number } of names.files) walk(program.statements, number, null);
  return landings;
}
