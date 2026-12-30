import type { Statement } from "../../ast.js";
import { compareCodePoints } from "../../code-points.js";
import { unwrap } from "../../expression-children.js";
import type { KnownValues } from "../../static-evaluation.js";

export type Reason = "live" | "declaration" | "unused";
export type Run =
  | { kind: "somebody"; reason: "live" | "declaration" }
  | { kind: "nobody"; reason: "unused" | "supplied" | "path" | "kind" }
  | { kind: "pending"; on: readonly number[] };
export function supplied(run: Run) {
  return run.kind === "nobody" && run.reason === "supplied";
}

// Only literals and switch names rule a way out for every call (ADR 0021 rule 1.11).
export function alternatives(node: Statement, constants: KnownValues): readonly [boolean, boolean] {
  switch (node.kind) {
    case "forStatement": {
      const list = unwrap(node.iterable);
      if (list.kind === "listLiteral" && constants.known(list) !== undefined)
        return [list.elements.length > 0, list.elements.length === 0];
      break;
    }
    case "repeatStatement": {
      const n = constants.known(node.count);
      if (typeof n === "number") return [n !== 0, n <= 0];
      break;
    }
    case "whileStatement":
    case "ifStatement": {
      const condition = unwrap(node.condition);
      let value = constants.known(condition);
      if (condition.kind === "binaryExpression") {
        const a = constants.known(condition.left),
          b = constants.known(condition.right);
        if (a !== undefined && b !== undefined) {
          if (condition.operator === "==") value = a === b;
          if (condition.operator === "!=") value = a !== b;
          const order =
            typeof a === "string" && typeof b === "string"
              ? compareCodePoints(a, b)
              : typeof a === "number" && typeof b === "number"
                ? a - b
                : undefined;
          if (order !== undefined) {
            if (condition.operator === "<") value = order < 0;
            if (condition.operator === ">") value = order > 0;
            if (condition.operator === "<=") value = order <= 0;
            if (condition.operator === ">=") value = order >= 0;
          }
        }
      }
      return [value !== false, node.kind === "whileStatement" || value !== true];
    }
  }
  return [true, true];
}
