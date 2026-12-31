import type { Expression } from "../../ast.js";
import { compileChild, type CompileTask } from "../../compile-continuation.js";
import type { SourceSpan } from "../../source.js";
import type { JumpIfFalseInstruction } from "../../plan/model.js";
import { mayFindNothing, testedPathPlan } from "../../plan/tested-paths.js";
import type { InstructionCompiler, LoweredExpression } from "./compiler.js";
import { planSpan } from "./expression-plans.js";

/**
 * A tested path whose keys run instructions, such as `rows[3][next()]` in `rows[3][next()] == 5`. V30 §5 checks a step
 * before a later key runs, so where the steps before such a key lead to nothing, the key does not run and the path has
 * its value, `null`, which these steps write: a jump past the rest of the path.
 */
export class TestedPath {
  readonly #compiler: InstructionCompiler;
  readonly #span: SourceSpan;
  /** The jumps past the rest of the path, each to have the path's end as its target. */
  readonly #jumps: { readonly at: number; readonly instruction: JumpIfFalseInstruction }[] = [];
  /** The temporary of the path's value, once a key runs instructions. */
  #value: number | null = null;

  public constructor(compiler: InstructionCompiler, span: SourceSpan) {
    this.#compiler = compiler;
    this.#span = span;
  }

  /** `steps`, those before a key that runs instructions, as a prepared reference, which the path may end at. */
  public prepare(steps: LoweredExpression, span: SourceSpan): LoweredExpression {
    const compiler = this.#compiler;
    if (!mayFindNothing(steps.plan)) return compiler.prepareReferenceExpression(steps, span);
    const temporaryId = (this.#value ??= compiler.allocateTemporary());
    const prepared = compiler.prepareReferenceExpression(steps, span, temporaryId);
    const at = planSpan(span);
    const instruction: JumpIfFalseInstruction = {
      kind: "jumpIfFalse",
      condition: {
        kind: "binary",
        operator: "!=",
        left: { kind: "temporary", temporaryId, span: at },
        right: { kind: "literal", value: null, span: at },
        span: at,
      },
      target: -1,
      span: planSpan(this.#span),
    };
    this.#jumps.push({ at: compiler.instructions.length, instruction });
    compiler.instructions.push(instruction);
    return prepared;
  }

  /** The value of `path`, all its steps, which ends the jumps. */
  public finish(path: LoweredExpression): LoweredExpression {
    const value = testedPathPlan(path.plan);
    if (this.#value === null) return { plan: value, temporaryIds: path.temporaryIds };
    const temporaryId = this.#value;
    const { instructions } = this.#compiler;
    const span = planSpan(this.#span);
    instructions.push({ kind: "storeTemporary", temporaryId, value, expectBoolean: false, span });
    for (const { at, instruction } of this.#jumps)
      instructions[at] = { ...instruction, target: instructions.length };
    return {
      plan: { kind: "temporary", temporaryId, span },
      temporaryIds: [...path.temporaryIds, temporaryId],
    };
  }
}

/** `expression`, the value of `is` or of a `switch`, or a side of `==` or `!=`, as its tested path's value (V30 §13). */
export function* lowerTestedTask(
  compiler: InstructionCompiler,
  expression: Expression,
): CompileTask<LoweredExpression> {
  const path = new TestedPath(compiler, expression.span);
  return path.finish(yield* compileChild(compiler.lowerExpressionTask(expression, path)));
}
