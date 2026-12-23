import assert from "node:assert/strict";
import test from "node:test";

import type { Expression, FunctionDeclaration, Identifier, Statement } from "../../src/ast.js";
import { InstructionCompiler } from "../../src/compiler/lowering/compiler.js";
import { createSourcePosition, createSourceSpan } from "../../src/source.js";

const span = createSourceSpan(createSourcePosition(0, 0, 0), createSourcePosition(1, 0, 1));

test("avoids superlinear subtree scans while lowering nested expressions", () => {
  // A user call at the deepest leaf makes every enclosing level take the instruction-emitting
  // lowering path, which classifies each subtree (#381). The pure chain takes the direct path.
  for (const leafCallsUserFunction of [true, false]) {
    const reads32 = compileCountedBinaryChain(32, leafCallsUserFunction);
    const reads64 = compileCountedBinaryChain(64, leafCallsUserFunction);
    const reads128 = compileCountedBinaryChain(128, leafCallsUserFunction);

    // For reads = a * n + b, doubling n doubles the increment; rescanning every
    // subtree (a * n ** 2) quadruples it. Fixed overhead and the coefficient may change.
    const firstIncrement = reads64 - reads32;
    const secondIncrement = reads128 - reads64;
    const counts = `${String(leafCallsUserFunction)}: ${reads32}, ${reads64}, ${reads128}`;
    assert.ok(reads32 > 0 && firstIncrement > 0, counts);
    assert.ok(secondIncrement < firstIncrement * 3, counts);
  }
});

function compileCountedBinaryChain(binaryCount: number, leafCallsUserFunction: boolean): number {
  let childReads = 0;
  const callee: Identifier = { kind: "identifier", name: "leaf", span };
  const declaration: FunctionDeclaration = {
    kind: "functionDeclaration",
    global: false,
    name: callee,
    parameters: [],
    returnTypeAnnotation: null,
    body: { kind: "block", statements: [], span },
    span,
  };
  let expression: Expression = leafCallsUserFunction
    ? { kind: "callExpression", callee, arguments: [], argumentStyle: "none", span }
    : numberLiteral(0);
  for (let index = 1; index <= binaryCount; index += 1) {
    const left = expression;
    const right = numberLiteral(index);
    expression = {
      kind: "binaryExpression",
      operator: "+",
      get left() {
        childReads += 1;
        return left;
      },
      get right() {
        childReads += 1;
        return right;
      },
      operatorSpan: span,
      span,
    };
  }

  const statement: Statement = {
    kind: "letStatement",
    constant: false,
    name: { kind: "identifier", name: "result", span },
    typeAnnotation: null,
    initializer: expression,
    span,
  };
  new InstructionCompiler([declaration]).compileStatements([statement]);
  return childReads;
}

function numberLiteral(value: number): Expression {
  return { kind: "numberLiteral", raw: String(value), value, numericType: "integer", span };
}
