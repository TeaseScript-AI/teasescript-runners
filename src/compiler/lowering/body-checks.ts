// The checks of a body that are instructions of their own, beside the line they belong to.

import type { Statement } from "../../ast.js";
import type { ExpressionPlan, TypeCheckPlan, TypePlan } from "../../plan/model.js";
import type { SourceSpan } from "../../source.js";
import type { ByValueCheck } from "../../type-inference/backend.js";
import type { InstructionCompiler, LoweredExpression } from "./compiler.js";
import { planSpan } from "./expression-plans.js";

/** Holds the `null` that the code gives there, or that stands for coming there, against `check`. */
export function emitNullCheck(
  compiler: InstructionCompiler,
  cellCheck: TypeCheckPlan | null | undefined,
  at: SourceSpan,
): void {
  if (cellCheck === null || cellCheck === undefined) return;
  const span = planSpan(at);
  const expression: ExpressionPlan = { kind: "literal", value: null, span, cellCheck };
  compiler.instructions.push({ kind: "evaluate", expression, span });
}

/** Looks at each variable that `statement` changed and that the checks name, whole. */
export function emitLooks(compiler: InstructionCompiler, statement: Statement): void {
  const span = planSpan(statement.span);
  for (const { name, check } of compiler.checks.after.get(statement) ?? [])
    compiler.instructions.push({
      kind: "evaluate",
      expression: { kind: "identifier", name, span, cellCheck: check },
      span,
    });
}

/** `plan`, the value of a store, worked out once and held against the type that the variable's own value chooses. */
export function checkByStanding(
  compiler: InstructionCompiler,
  { by, otherwise, name, place }: ByValueCheck,
  plan: ExpressionPlan,
  at: SourceSpan,
): LoweredExpression {
  const value = compiler.materializeExpression({ plan, temporaryIds: [] }, at);
  const held = (type: TypePlan): ExpressionPlan => ({ ...value.plan, cellCheck: { type, place } });
  emitChoice(
    compiler,
    { kind: "identifier", name, span: planSpan(at) },
    by.map(({ when, type }) => ({ when, held: held(type) })),
    otherwise === null ? null : held(otherwise),
    at,
  );
  return value;
}

/** Evaluates the first of `ways` whose type `chooser` has, else `otherwise`. */
export function emitChoice(
  { instructions }: InstructionCompiler,
  chooser: ExpressionPlan,
  ways: readonly { readonly when: TypePlan; readonly held: ExpressionPlan }[],
  otherwise: ExpressionPlan | null,
  at: SourceSpan,
): void {
  const span = planSpan(at);
  const end = instructions.length + 3 * ways.length + (otherwise === null ? 0 : 1);
  for (const { when, held } of ways)
    instructions.push(
      {
        kind: "jumpIfFalse",
        condition: { kind: "typeTest", value: chooser, type: when, negated: false, span },
        target: instructions.length + 3,
        span,
      },
      { kind: "evaluate", expression: held, span },
      { kind: "jump", target: end, span },
    );
  if (otherwise !== null) instructions.push({ kind: "evaluate", expression: otherwise, span });
}
