import type { Block, Expression, Statement, SwitchCase, SwitchStatement } from "../../ast.js";
import { createSourceSpan, type SourceSpan } from "../../source.js";
import type {
  ExpressionPlan,
  JumpIfFalseInstruction,
  JumpInstruction,
  LoopControlInstruction,
  LoopStartInstruction,
  TemporaryExpressionPlan,
} from "../../plan/model.js";
import { compileChild, type CompileTask } from "../../compile-continuation.js";
import type { InstructionCompiler, LoopStatement, LoweredExpression } from "./compiler.js";
import { planSpan, typeTestPlan, withFallbackCheck } from "./expression-plans.js";
import { unwrap } from "../../expression-children.js";

export function* compileIf(
  compiler: InstructionCompiler,
  statement: Extract<Statement, { kind: "ifStatement" }>,
): CompileTask<number> {
  const lowered = compiler.lowerExpression(statement.condition);
  const conditional = compiler.instructions.length;
  const conditionalInstruction: JumpIfFalseInstruction = {
    kind: "jumpIfFalse",
    condition: lowered.plan,
    target: -1,
    span: planSpan(statement.condition.span),
  };
  compiler.instructions.push(conditionalInstruction);
  compiler.originate(conditional, { kind: "if", statement });
  compiler.emitTemporaryCleanup(lowered.temporaryIds, statement.condition.span);
  compiler.emitStop(statement, compiler.edgeStop(statement, "then"));
  yield* compileChild(compileBlock(compiler, statement.thenBlock));
  const otherwise = compiler.edgeStop(statement, "else");
  if (statement.elseBlock === null && otherwise === undefined) {
    const falseCleanup = compiler.instructions.length;
    compiler.instructions[conditional] = { ...conditionalInstruction, target: falseCleanup };
    compiler.emitTemporaryCleanup(lowered.temporaryIds, statement.condition.span);
    return conditional;
  }

  const jump = compiler.instructions.length;
  const jumpInstruction: JumpInstruction = {
    kind: "jump",
    target: -1,
    span: planSpan(statement.span),
  };
  compiler.instructions.push(jumpInstruction);
  const falseCleanup = compiler.instructions.length;
  compiler.instructions[conditional] = { ...conditionalInstruction, target: falseCleanup };
  compiler.emitTemporaryCleanup(lowered.temporaryIds, statement.condition.span);
  compiler.emitStop(statement, otherwise);
  if (statement.elseBlock?.kind === "ifStatement") {
    yield* compileChild(compiler.compileStatement(statement.elseBlock));
  } else if (statement.elseBlock !== null) {
    yield* compileChild(compileBlock(compiler, statement.elseBlock));
  }
  compiler.instructions[jump] = { ...jumpInstruction, target: compiler.instructions.length };
  return conditional;
}

/**
 * Evaluates the switched value once into a temporary, then tests the cases in order. The temporary is cleared before
 * any case block runs, so it never stays live across a pause, `return`, `break`, or `continue` in a block.
 */
export function* compileSwitch(
  compiler: InstructionCompiler,
  statement: SwitchStatement,
): CompileTask<void> {
  const subject = compiler.lowerExpression(statement.subject);
  const subjectTemporary = compiler.allocateTemporary();
  compiler.instructions.push({
    kind: "storeTemporary",
    temporaryId: subjectTemporary,
    value: subject.plan,
    expectBoolean: false,
    span: planSpan(statement.subject.span),
  });
  compiler.emitTemporaryCleanup(subject.temporaryIds, statement.subject.span);
  const jumpsToEnd: { readonly index: number; readonly instruction: JumpInstruction }[] = [];
  for (const [index, switchCase] of statement.cases.entries()) {
    const valuesSpan =
      switchCase.typeTest?.span ??
      createSourceSpan(switchCase.values[0]!.span.start, switchCase.values.at(-1)!.span.end);
    const conditional = compiler.instructions.length;
    const conditionalInstruction: JumpIfFalseInstruction = {
      kind: "jumpIfFalse",
      condition: caseCondition(compiler, switchCase, subjectTemporary, valuesSpan),
      target: -1,
      span: planSpan(valuesSpan),
    };
    compiler.instructions.push(conditionalInstruction);
    compiler.originate(conditional, { kind: "case", statement, index });
    compiler.emitTemporaryCleanup([subjectTemporary], valuesSpan);
    yield* compileChild(compileBlock(compiler, switchCase.body));
    const jump: JumpInstruction = { kind: "jump", target: -1, span: planSpan(switchCase.span) };
    jumpsToEnd.push({ index: compiler.instructions.length, instruction: jump });
    compiler.instructions.push(jump);
    compiler.instructions[conditional] = {
      ...conditionalInstruction,
      target: compiler.instructions.length,
    };
  }
  compiler.emitTemporaryCleanup([subjectTemporary], statement.subject.span);
  if (statement.defaultBlock !== null) {
    yield* compileChild(compileBlock(compiler, statement.defaultBlock));
  }
  const end = compiler.instructions.length;
  for (const { index, instruction } of jumpsToEnd) {
    compiler.instructions[index] = { ...instruction, target: end };
  }
}

/** `subject == value` for each literal or declared speaker and `subject in range` for each range, or-ed. */
function caseCondition(
  compiler: InstructionCompiler,
  switchCase: SwitchCase,
  subjectTemporary: number,
  valuesSpan: SourceSpan,
): ExpressionPlan {
  if (switchCase.typeTest !== null)
    return typeTestPlan(switchCase.typeTest, {
      kind: "temporary",
      temporaryId: subjectTemporary,
      span: planSpan(valuesSpan),
    });
  const tests = switchCase.values.map((expression): ExpressionPlan => {
    const value = unwrap(expression);
    const before = compiler.instructions.length;
    const { plan } = compiler.lowerExpression(value);
    if (compiler.instructions.length !== before)
      throw new Error("A case value has instructions, which its one condition cannot run.");
    return {
      kind: "binary",
      operator: value.kind === "rangeExpression" ? "in" : "==",
      left: { kind: "temporary", temporaryId: subjectTemporary, span: planSpan(expression.span) },
      right: plan,
      span: planSpan(expression.span),
    };
  });
  return tests.reduce((left, right): ExpressionPlan => ({
    kind: "binary",
    operator: "or",
    left,
    right,
    span: planSpan(valuesSpan),
  }));
}

function* compileBlock(compiler: InstructionCompiler, block: Block): CompileTask<void> {
  compiler.instructions.push({ kind: "enterScope", span: planSpan(block.span) });
  yield* compileChild(compiler.compileStatementsTask(block.statements));
  compiler.instructions.push({ kind: "leaveScope", span: planSpan(block.span) });
}

export function* compileLoop(
  compiler: InstructionCompiler,
  statement: LoopStatement,
  statementStart: number,
): CompileTask<number> {
  const { body, span } = statement;
  const expression =
    statement.kind === "forStatement"
      ? statement.iterable
      : statement.kind === "repeatStatement"
        ? statement.count
        : statement.condition;
  const loopId = compiler.counters.nextLoopId;
  compiler.counters.nextLoopId += 1;
  const lowered = compiler.lowerExpression(expression);
  const start = compiler.instructions.length;
  const instruction: LoopStartInstruction =
    statement.kind === "forStatement"
      ? {
          kind: "loopStart",
          loopKind: "for",
          loopId,
          variable: statement.variable.name,
          ...(statement.valueVariable === null
            ? {}
            : { valueVariable: statement.valueVariable.name }),
          expression: lowered.plan,
          continueTarget: start,
          target: -1,
          span: planSpan(span),
        }
      : {
          kind: "loopStart",
          loopKind: statement.kind === "whileStatement" ? "while" : "repeat",
          loopId,
          expression: lowered.plan,
          continueTarget: statement.kind === "whileStatement" ? statementStart : start,
          target: -1,
          span: planSpan(span),
        };
  compiler.instructions.push(instruction);
  compiler.originate(start, { kind: "loop", statement });
  compiler.emitTemporaryCleanup(lowered.temporaryIds, expression.span);
  const breaks: number[] = [];
  const context = { loopId, continueTarget: instruction.continueTarget, breaks };
  compiler.loops.push(context);
  yield* compileChild(compiler.compileStatementsTask(body.statements));
  compiler.instructions.push({
    kind: "loopControl",
    action: "continue",
    loopId,
    target: context.continueTarget,
    span: planSpan(body.span),
  });
  compiler.loops.pop();
  const falseCleanup = compiler.instructions.length;
  compiler.instructions[start] = { ...instruction, target: falseCleanup };
  compiler.emitTemporaryCleanup(lowered.temporaryIds, expression.span);
  const exit = compiler.instructions.length;
  for (const index of context.breaks) {
    // EVIDENCE: break indices are recorded only when emitting loopControl instructions above.
    compiler.instructions[index] = {
      ...(compiler.instructions[index] as LoopControlInstruction),
      target: exit,
    };
  }
  return start;
}

/**
 * `a otherwise b` whose fallback runs as instructions, such as an ask: the value waits in a temporary, and the fallback
 * runs only when it is null and then takes its place, as a `load` default does (V30 §18).
 */
export function* lowerFallbackTask(
  compiler: InstructionCompiler,
  expression: Extract<Expression, { kind: "binaryExpression" }>,
): CompileTask<LoweredExpression> {
  const left = yield* compileChild(compiler.lowerExpressionTask(expression.left));
  const resultTemporary = compiler.allocateTemporary();
  compiler.instructions.push({
    kind: "storeTemporary",
    temporaryId: resultTemporary,
    value: left.plan,
    expectBoolean: false,
    span: planSpan(expression.left.span),
  });
  const result: TemporaryExpressionPlan = {
    kind: "temporary",
    temporaryId: resultTemporary,
    span: planSpan(expression.span),
  };
  const conditional = compiler.instructions.length;
  const conditionalInstruction: JumpIfFalseInstruction = {
    kind: "jumpIfFalse",
    condition: {
      kind: "binary",
      operator: "==",
      left: result,
      right: { kind: "literal", value: null, span: planSpan(expression.span) },
      span: planSpan(expression.span),
    },
    target: -1,
    span: planSpan(expression.span),
  };
  compiler.instructions.push(conditionalInstruction);
  compiler.originate(conditional, { kind: "operand", expression });
  const right = yield* compileChild(compiler.lowerExpressionTask(expression.right));
  compiler.instructions.push({
    kind: "storeTemporary",
    temporaryId: resultTemporary,
    value: right.plan,
    expectBoolean: false,
    ...withFallbackCheck(compiler.coreChecks.fallbackChecks.get(expression)),
    span: planSpan(expression.right.span),
  });
  compiler.instructions[conditional] = {
    ...conditionalInstruction,
    target: compiler.instructions.length,
  };
  return {
    plan: result,
    temporaryIds: [...left.temporaryIds, ...right.temporaryIds, resultTemporary],
  };
}

export function* lowerLogicalExpressionTask(
  compiler: InstructionCompiler,
  expression: Extract<Expression, { kind: "binaryExpression" }>,
): CompileTask<LoweredExpression> {
  const left = yield* compileChild(compiler.lowerExpressionTask(expression.left));
  const resultTemporary = compiler.allocateTemporary();
  compiler.instructions.push({
    kind: "storeTemporary",
    temporaryId: resultTemporary,
    value: left.plan,
    expectBoolean: true,
    span: planSpan(expression.left.span),
  });
  const condition: TemporaryExpressionPlan = {
    kind: "temporary",
    temporaryId: resultTemporary,
    span: planSpan(expression.left.span),
  };
  const conditional = compiler.instructions.length;
  const conditionalInstruction: JumpIfFalseInstruction = {
    kind: "jumpIfFalse",
    condition,
    target: -1,
    span: planSpan(expression.span),
  };
  compiler.instructions.push(conditionalInstruction);
  compiler.originate(conditional, { kind: "operand", expression });
  const skipRight = compiler.instructions.length;
  const skipRightInstruction: JumpInstruction = {
    kind: "jump",
    target: -1,
    span: planSpan(expression.span),
  };
  if (expression.operator === "or") {
    compiler.instructions.push(skipRightInstruction);
    compiler.instructions[conditional] = {
      ...conditionalInstruction,
      target: compiler.instructions.length,
    };
  }
  const right = yield* compileChild(compiler.lowerExpressionTask(expression.right));
  compiler.instructions.push({
    kind: "storeTemporary",
    temporaryId: resultTemporary,
    value: right.plan,
    expectBoolean: true,
    span: planSpan(expression.right.span),
  });
  if (expression.operator === "or")
    compiler.instructions[skipRight] = {
      ...skipRightInstruction,
      target: compiler.instructions.length,
    };
  else
    compiler.instructions[conditional] = {
      ...conditionalInstruction,
      target: compiler.instructions.length,
    };
  return {
    plan: { ...condition, span: planSpan(expression.span) },
    temporaryIds: [...left.temporaryIds, ...right.temporaryIds, resultTemporary],
  };
}
