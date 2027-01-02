/** Which conditions are tests on a kind (rule 6): only such a test keeps a call from what stands behind it. */
import type { Expression } from "../../../../src/ast.js";
import { type Names, statementsIn, type Variable } from "./names.js";

export type IsKindTest = (condition: Expression, file: number) => boolean;

export function kindTests(names: Names): IsKindTest {
  // (a test that a variable keeps counts as that test where nothing else is stored into it: ADR 0021, rule 5.1)
  const kept = new Map<Variable, Expression>();
  const changed = new Set<Variable>();
  for (const { program } of names.files)
    for (const statement of statementsIn(program.statements)) {
      if (statement.kind === "letStatement")
        kept.set(names.made.get(statement.name)!, statement.initializer);
      if (statement.kind === "assignmentStatement" && statement.target.kind === "identifier") {
        const own = names.uses.get(statement.target);
        if (own !== undefined) changed.add(own);
      }
    }
  const isTest = (condition: Expression, file: number, depth: number): boolean => {
    if (depth > 6) return false;
    switch (condition.kind) {
      case "parenthesizedExpression":
        return isTest(condition.expression, file, depth + 1);
      case "typeTestExpression":
        return true;
      case "unaryExpression":
        return condition.operator === "not" && isTest(condition.operand, file, depth + 1);
      case "binaryExpression":
        if (condition.operator === "and" || condition.operator === "or")
          return (
            isTest(condition.left, file, depth + 1) && isTest(condition.right, file, depth + 1)
          );
        return (
          (condition.operator === "==" || condition.operator === "!=") &&
          [condition.left, condition.right].some((side) => side.kind === "nullLiteral")
        );
      case "identifier": {
        const own = names.uses.get(condition);
        const test = own === undefined || changed.has(own) ? undefined : kept.get(own);
        return test !== undefined && isTest(test, file, depth + 1);
      }
      case "callExpression": {
        if (condition.callee.kind !== "identifier") return false;
        const own = names.routineOf(condition.callee.name, file);
        const [only, ...others] = own?.declaration.body.statements ?? [];
        return (
          own !== undefined &&
          others.length === 0 &&
          only?.kind === "returnStatement" &&
          only.value !== null &&
          isTest(only.value, own.file, depth + 1)
        );
      }
      default:
        return false;
    }
  };
  return (condition, file) => isTest(condition, file, 0);
}
