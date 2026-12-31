import type { TypeTestExpression } from "../../ast.js";
import { compileChild, type CompileTask } from "../../compile-continuation.js";
import type { SourceSpan } from "../../source.js";
import type { ExpressionPlan, JumpIfFalseInstruction, TypePlan } from "../../plan/model.js";
import { answerForNothing, mayFindNothing } from "../../plan/tested-paths.js";
import { typeFromAnnotation } from "../../static-types/annotations.js";
import { typePlan } from "../../type-plans.js";
import type { InstructionCompiler, LoweredExpression } from "./compiler.js";
import { planSpan, typeTestPlan } from "./expression-plans.js";

/**
 * The tested path of an `is` whose keys run instructions, such as `rows[3][next()] is integer`. V30 §5 checks a step
 * before a later key runs, so where the steps before such a key lead to nothing, the key does not run and the test has
 * its answer, which these steps write: a jump past the rest of the test.
 */
export class TestedPath {
  readonly #compiler: InstructionCompiler;
  readonly #test: TypeTestExpression;
  readonly #type: TypePlan | null;
  /** The jumps past the rest of the test, each to have the test's end as its target. */
  readonly #jumps: { readonly at: number; readonly instruction: JumpIfFalseInstruction }[] = [];
  #answer: { readonly temporaryId: number; readonly nothing: boolean } | null = null;

  public constructor(compiler: InstructionCompiler, test: TypeTestExpression) {
    this.#compiler = compiler;
    this.#test = test;
    this.#type = typePlan(typeFromAnnotation(test.type));
  }

  /** `path`, the steps before a key that runs instructions, as a prepared reference, which the test may leave there. */
  public prepare(path: LoweredExpression, span: SourceSpan): LoweredExpression {
    const compiler = this.#compiler;
    if (!mayFindNothing(path.plan)) return compiler.prepareReferenceExpression(path, span);
    if (this.#answer === null) {
      const nothing = answerForNothing(this.#type, this.#test.negated);
      this.#answer = { temporaryId: compiler.allocateTemporary(), nothing };
    }
    const { temporaryId, nothing } = this.#answer;
    const prepared = compiler.prepareReferenceExpression(path, span, this.#answer);
    const answer: ExpressionPlan = { kind: "temporary", temporaryId, span: planSpan(span) };
    const instruction: JumpIfFalseInstruction = {
      kind: "jumpIfFalse",
      condition: nothing
        ? { kind: "unary", operator: "not", operand: answer, span: planSpan(span) }
        : answer,
      target: -1,
      span: planSpan(this.#test.span),
    };
    this.#jumps.push({ at: compiler.instructions.length, instruction });
    compiler.instructions.push(instruction);
    return prepared;
  }

  /** The test of `value`, its whole path, which ends the jumps. */
  public finish(value: LoweredExpression): LoweredExpression {
    const plan = typeTestPlan(this.#test, value.plan, this.#type);
    if (this.#answer === null) return { plan, temporaryIds: value.temporaryIds };
    const { temporaryId } = this.#answer;
    const { instructions } = this.#compiler;
    const span = planSpan(this.#test.span);
    instructions.push({
      kind: "storeTemporary",
      temporaryId,
      value: plan,
      expectBoolean: false,
      span,
    });
    for (const { at, instruction } of this.#jumps)
      instructions[at] = { ...instruction, target: instructions.length };
    return {
      plan: { kind: "temporary", temporaryId, span },
      temporaryIds: [...value.temporaryIds, temporaryId],
    };
  }
}

export function* lowerTypeTestTask(
  compiler: InstructionCompiler,
  test: TypeTestExpression,
): CompileTask<LoweredExpression> {
  const path = new TestedPath(compiler, test);
  return path.finish(yield* compileChild(compiler.lowerExpressionTask(test.value, path)));
}
