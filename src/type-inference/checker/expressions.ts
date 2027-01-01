/** Reads an expression of the syntax into the steps that work it out, in the order of evaluation (V30 §5). */
import type { CallExpression, Expression } from "../../ast.js";
import { compileChild, type CompileTask, runCompileTask } from "../../compile-continuation.js";
import { unwrap } from "../../expression-children.js";
import type { SourceSpan } from "../../source.js";
import { staticVisibleText } from "../../static-evaluation.js";
import type {
  Ask,
  Call,
  Compare,
  Host,
  List,
  Literal,
  NullTest,
  Part,
  Read,
  Step,
  Sum,
  Text,
} from "./graph.js";
import type { Making, Scope } from "./making.js";

export class Expressions {
  readonly #making: Making;
  readonly #hostNames: ReadonlySet<string>;

  constructor(making: Making, hostNames: ReadonlySet<string>) {
    this.#making = making;
    this.#hostNames = hostNames;
  }

  /** The step that gives what an expression does, after those of its operands. */
  give(expression: Expression, scope: Scope): Step {
    return runCompileTask(this.#giving(expression, scope));
  }
  *#givingAll(expressions: readonly Expression[], scope: Scope): CompileTask<Step[]> {
    const steps: Step[] = [];
    for (const each of expressions) steps.push(yield* compileChild(this.#giving(each, scope)));
    return steps;
  }
  *#giving(whole: Expression, scope: Scope): CompileTask<Step> {
    const expression = unwrap(whole);
    const { span } = expression;
    switch (expression.kind) {
      case "booleanLiteral":
      case "nullLiteral":
      case "numberLiteral":
        return this.#making.add<Literal>(
          (base) => ({
            ...base,
            kind: "literal",
            value: expression.value,
            isDecimal: expression.kind === "numberLiteral" && expression.numericType !== "integer",
          }),
          span,
        );
      case "stringLiteral": {
        const parts: (string | Step)[] = [];
        for (const part of expression.parts)
          parts.push(
            part.kind === "stringText"
              ? part.value
              : yield* compileChild(this.#giving(part.expression, scope)),
          );
        return this.#text(parts, span);
      }
      case "listLiteral": {
        const cells = yield* this.#givingAll(expression.elements, scope);
        const nodes = expression.elements.map(unwrap);
        return this.#making.add<List>(
          (base) => ({ ...base, kind: "list", cells, nodes, goesInto: null }),
          span,
        );
      }
      case "identifier": {
        const own = this.#making.lookUp(expression.name, scope);
        if (own !== undefined)
          return "way" in own
            ? this.#making.refuse("a function as a value", span)
            : this.#making.add<Read>((base) => ({ ...base, kind: "read", variable: own }), span);
        return this.#hostNames.has(expression.name)
          ? this.#making.add<Host>(
              (base) => ({ ...base, kind: "host", name: expression.name }),
              span,
            )
          : this.#making.refuse(`\`${expression.ofEnum?.name ?? expression.name}\``, span);
      }
      case "indexExpression":
        return yield* this.#part(expression, scope);
      case "callExpression":
        return yield* this.#call(expression, scope);
      case "binaryExpression":
        return yield* this.#operation(expression, scope);
      case "interactionExpression": {
        if (expression.interactionKind !== "boolean" || expression.question === null)
          return this.#making.refuse(`\`ask${expression.interactionKind}\``, span);
        if (
          expression.speaker !== null ||
          expression.presentation !== null ||
          expression.prefill !== null ||
          expression.formArguments.length > 0
        )
          return this.#making.refuse("a question with more than its text", span);
        // (the plan holds a question that is written out as its words)
        const written = staticVisibleText(expression.question);
        const question =
          written === undefined
            ? yield* compileChild(this.#giving(expression.question, scope))
            : this.#text([written], expression.question.span);
        return this.#making.add<Ask>((base) => ({ ...base, kind: "ask", question }), span);
      }
      case "propertyAccessExpression":
        return this.#making.refuse("a property or a method", span);
      case "typeTestExpression":
        return this.#making.refuse("`is`", span);
      case "objectLiteral":
      case "setLiteral":
      case "dictLiteral":
      case "durationLiteral":
      case "unitExpression":
      case "angleExpression":
      case "regexLiteral":
      case "unaryExpression":
      case "rangeExpression":
      case "sayExpression":
      case "showButtonExpression":
      case "showPopupExpression":
      case "timerExpression":
      case "playMediaExpression":
      case "showCameraExpression":
      case "showPermanentButtonExpression":
      case "loadExpression":
      case "importTextExpression":
      case "tagQueryExpression":
        return this.#making.refuse(
          `\`${expression.kind.replace(/(Expression|Literal)$/, "")}\` as a value`,
          span,
        );
      case "parenthesizedExpression":
        throw new Error("Parentheses are taken off above.");
      default:
        expression satisfies never;
        throw new Error("An expression that is not listed.");
    }
  }
  #text(parts: readonly (string | Step)[], span: SourceSpan): Step {
    const shown = parts.filter((part) => typeof part !== "string");
    return this.#making.add<Text>((base) => ({ ...base, kind: "text", parts, shown }), span);
  }
  /** The number of a length: a unit that is written behind it asks nothing more of it. */
  lengthOf(expression: Expression, scope: Scope): Step | null {
    const own = unwrap(expression);
    if (own.kind === "durationLiteral" && !own.calendar) return null;
    return this.give(own.kind === "unitExpression" && !own.calendar ? own.operand : own, scope);
  }
  /** A path is read once its last key is evaluated; what is calculated, before its first (V30 §5). */
  *#part(
    expression: Extract<Expression, { kind: "indexExpression" }>,
    scope: Scope,
  ): CompileTask<Step> {
    const keys: Extract<Expression, { kind: "indexExpression" }>[] = [];
    let base: Expression = expression;
    for (; base.kind === "indexExpression"; base = unwrap(base.object)) keys.push(base);
    keys.reverse();
    const isPath = base.kind === "identifier" && !this.#hostNames.has(base.name);
    const early = isPath ? null : yield* compileChild(this.#giving(base, scope));
    const indexes = yield* this.#givingAll(
      keys.map(({ index }) => index),
      scope,
    );
    let of = early ?? (yield* compileChild(this.#giving(base, scope)));
    for (const [i, index] of indexes.entries())
      of = this.#making.add<Part>(
        (base) => ({ ...base, kind: "part", of, index, isTested: false }),
        keys[i]!.span,
      );
    return of;
  }
  *#call(expression: CallExpression, scope: Scope): CompileTask<Step> {
    const { callee, span } = expression;
    const own = callee.kind === "identifier" ? this.#making.lookUp(callee.name, scope) : undefined;
    if (own === undefined || !("way" in own)) {
      const name = callee.kind === "identifier" ? `\`${callee.name}\`` : "a method";
      return this.#making.refuse(`a call of ${name}`, span);
    }
    if (expression.argumentStyle === "named" || expression.argumentStyle === "mixed")
      return this.#making.refuse("a named argument", span);
    const args = yield* this.#givingAll(
      expression.arguments.map(({ value }) => value),
      scope,
    );
    return this.#making.add<Call>(
      (base) => ({ ...base, kind: "call", callee: own, args, node: expression }),
      span,
    );
  }
  *#operation(
    expression: Extract<Expression, { kind: "binaryExpression" }>,
    scope: Scope,
  ): CompileTask<Step> {
    const { operator, span } = expression;
    const isNull = (side: Expression): boolean => unwrap(side).kind === "nullLiteral";
    switch (operator) {
      case "+":
      case "-": {
        const [left, right] = yield* this.#sides(expression, scope);
        return this.#making.add<Sum>(
          (base) => ({ ...base, kind: "sum", operator, left, right }),
          span,
        );
      }
      case "<":
      case "<=":
      case ">":
      case ">=": {
        const [left, right] = yield* this.#sides(expression, scope);
        return this.#making.add<Compare>(
          (base) => ({ ...base, kind: "compare", operator, left, right }),
          span,
        );
      }
      case "==":
      case "!=": {
        if (!isNull(expression.left) && !isNull(expression.right))
          return this.#making.refuse(`\`${operator}\` between two values`, span);
        const isTurned = !isNull(expression.right);
        const other = isTurned ? expression.right : expression.left;
        const of = yield* compileChild(this.#giving(other, scope));
        const node = unwrap(other);
        return this.#making.add<NullTest>(
          (base) => ({ ...base, kind: "nullTest", operator, of, isTurned, node }),
          span,
        );
      }
      case "*":
      case "/":
      case "%":
      case "and":
      case "or":
      case "otherwise":
        return this.#making.refuse(`\`${operator}\``, expression.operatorSpan);
      default:
        operator satisfies never;
        throw new Error("An operator that is not listed.");
    }
  }
  *#sides(
    { left, right }: Extract<Expression, { kind: "binaryExpression" }>,
    scope: Scope,
  ): CompileTask<readonly [Step, Step]> {
    return [
      yield* compileChild(this.#giving(left, scope)),
      yield* compileChild(this.#giving(right, scope)),
    ];
  }
}
