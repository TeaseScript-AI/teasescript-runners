import type { CallExpression, Expression, Program, Statement } from "../../../ast.js";
import {
  argumentShapeProblem,
  type ArgumentShape,
  FIXED_PARAMETERS,
  positionalShape,
  SCRIPT_PARAMETERS,
  scriptArgumentCountMessage,
  unknownNamedArgumentMessage,
} from "../../../argument-rules.js";
import { builtinCallProblems } from "../../../builtin-call-checks.js";
import { LOCK_CALLS } from "../../../capture-call.js";
import { FILE_TEXT_FUNCTIONS, isConversion } from "../../../conversions.js";
import { type Diagnostic, createDiagnostic, DiagnosticSeverity } from "../../../diagnostics.js";
import { dictMethod } from "../../../dict-operations.js";
import {
  expressionParts,
  handlerBlocks,
  nestedStatements,
  statementExpressions,
  staticText,
} from "../../../expression-children.js";
import { isAnyHandleMethod } from "../../../handle-members.js";
import {
  LIST_METHODS,
  listMethod,
  listMethodNames,
  type ListMethod,
  type ListMethodName,
} from "../../../list-methods.js";
import {
  isListFunction,
  listFunctionShape,
  minMaxValuesProblem,
  takesValues,
} from "../../../list-function-rules.js";
import { isNumericFunction } from "../../../numeric-functions.js";
import {
  isRandomFunction,
  RANDOM_CONTRACTS,
  type RandomFunction,
} from "../../../random-functions.js";
import { createSourceSpan, type SourceSpan } from "../../../source.js";
import { UNKNOWN_TYPE } from "../../../static-types.js";
import {
  isClockFunction,
  isTemporalMethod,
  temporalArgumentsProblem,
  type TemporalMethodName,
} from "../../../temporal-builtins.js";
import {
  isListOnlyMethod,
  isTextMethod,
  methodArgumentCountMessage,
  takesArgumentCount,
} from "../../../text-operations.js";
import type { TypeCheckResult } from "../../backend.js";
import { ungroupedCall } from "../program-syntax.js";
import type { CoreAnalysisRequest } from "../program.js";

// Before the screen, report only built-in errors the shared rules prove from syntax (#5697).
// Leave authored functions, method names of several kinds and min/max with arguments to the screen.
// An undeclared label of a function defers the whole call (#6566, #6562), even beside another error, unless the callee
// takes no arguments at all; a method that only lists and sets have reports it (`listMethodErrors`).

/** The rule that judges a language built-in's shape from its call alone. */
interface Shape {
  readonly rule:
    | "clock"
    | "shaped"
    | "min or max"
    | "script"
    | "numeric"
    | "random"
    | "conversion"
    | "file text"
    | "lock";
  /** A `shaped` callee's count and names, as the runtime checks them (`argumentShapeProblem`). */
  readonly shape?: ArgumentShape;
  /** It takes no argument, with a name or without (`random()`): a name given it is certainly wrong. */
  readonly takesNone?: true;
}

/** The shape rule of a call of `name`, or `null` for one the screen keeps. */
function shapeOf(name: string): Shape | null {
  if (isClockFunction(name)) return { rule: "clock" };
  const fixed = FIXED_PARAMETERS.get(name);
  if (fixed !== undefined) return { rule: "shaped", shape: positionalShape(fixed) };
  if (name === "script") return { rule: "script" };
  // (a list function's count and names, which no argument's type changes; `min` and `max` without any argument)
  if (isListFunction(name))
    return takesValues(name)
      ? { rule: "min or max" }
      : { rule: "shaped", shape: listFunctionShape(name) };
  if (isNumericFunction(name)) return { rule: "numeric" };
  if (isRandomFunction(name)) {
    const random: RandomFunction = RANDOM_CONTRACTS[name];
    // (`randomWeighted`'s count and names; whether a dict or a list may take `weight:` reads its argument's type)
    if (random.takes === "choices") return { rule: "shaped", shape: random.shape };
    return random.takes === "numbers" &&
      random.parameters.length === 0 &&
      (random.named ?? []).length === 0
      ? { rule: "random", takesNone: true }
      : { rule: "random" };
  }
  if (isConversion(name)) return { rule: "conversion" };
  if (FILE_TEXT_FUNCTIONS.has(name)) return { rule: "file text" };
  if (LOCK_CALLS.has(name)) return { rule: "lock" };
  return null;
}

/** Whether a method of this name is a date or time value's alone (V30 §35), so a call's shape decides every receiver. */
function temporalOnlyMethod(name: string): name is TemporalMethodName {
  return (
    isTemporalMethod(name) &&
    !isTextMethod(name) &&
    listMethod(name) === undefined &&
    dictMethod(name) === undefined &&
    !isAnyHandleMethod(name)
  );
}

interface ShapeError {
  readonly code: "TSV020" | "TSV022" | "TSV043";
  readonly message: string;
  readonly span: SourceSpan;
}

/**
 * The shape errors of a call of a method that only lists and sets have (V30 §16), whatever its receiver: the first name
 * it does not take, else its number of positional arguments, else an option that names a property and is not a text
 * written in the call, whose misspelling the analysis could not tell.
 */
function listMethodErrors(name: ListMethodName, call: CallExpression): readonly ShapeError[] {
  const method: ListMethod = LIST_METHODS[name];
  const names = listMethodNames(method);
  const positional = call.arguments.filter((argument) => argument.kind === "positionalArgument");
  const named = call.arguments.filter((argument) => argument.kind === "namedArgument");
  const unknown = named.find((argument) => !names.includes(argument.name.name));
  if (unknown !== undefined)
    return [
      {
        code: "TSV022",
        message: unknownNamedArgumentMessage(
          name,
          unknown.name.name,
          names,
          method.parameters.length > 0,
        ),
        span: unknown.name.span,
      },
    ];
  if (!takesArgumentCount(method, positional.length))
    return [
      {
        code: "TSV020",
        message: methodArgumentCountMessage(method, positional.length),
        span: call.span,
      },
    ];
  return named.flatMap(({ name: option, value }): ShapeError[] =>
    method.options?.find((each) => each.name === option.name)?.kind === "property" &&
    staticText(value) === undefined
      ? [
          {
            code: "TSV043",
            message: `${name}(...) needs the name of a property as its ${option.name}:, written in the call as text, as in '${option.name}: "level"'.`,
            span: value.span,
          },
        ]
      : [],
  );
}

/**
 * A call's shape errors, in its rule's order; none for a call this file leaves to the screen. `min` and `max` with any
 * argument, and `script` with any name, are left; every other rule reports a name it does not take
 * (`unknownNamedArgument`) even beside a count's problem, and that report decides the cut.
 */
function shapeErrors(call: CallExpression, authored: ReadonlySet<string>): readonly ShapeError[] {
  const positional = call.arguments.flatMap((argument) =>
    argument.kind === "positionalArgument" ? [argument.value] : [],
  );
  const named = call.arguments.flatMap((argument) =>
    argument.kind === "namedArgument" ? [argument.name] : [],
  );
  const nameSpan = (name: string): SourceSpan => named.find((given) => given.name === name)!.span;
  const names = named.map((given) => given.name);
  if (call.callee.kind === "propertyAccessExpression") {
    const method = call.callee.property;
    if (isListOnlyMethod(method.name)) return listMethodErrors(method.name, call);
    if (call.arguments.length === 0 || !temporalOnlyMethod(method.name)) return [];
    const problem = temporalArgumentsProblem(method.name, positional.length, names)!;
    return problem.kind === "unknownNamedArgument"
      ? [{ code: "TSV022", message: problem.message, span: nameSpan(problem.name) }]
      : [{ code: "TSV020", message: problem.message, span: method.span }];
  }
  if (call.callee.kind !== "identifier" || authored.has(call.callee.name)) return [];
  const name = call.callee.name;
  const shape = shapeOf(name);
  if (shape === null) return [];
  const { rule } = shape;
  switch (rule) {
    case "clock": {
      if (!isClockFunction(name)) return [];
      const problem = temporalArgumentsProblem(name, positional.length, names);
      if (problem === undefined) return [];
      return problem.kind === "unknownNamedArgument"
        ? [{ code: "TSV022", message: problem.message, span: nameSpan(problem.name) }]
        : [
            {
              code: "TSV020",
              message: problem.message,
              span: createSourceSpan(positional[0]!.span.start, positional.at(-1)!.span.end),
            },
          ];
    }
    case "shaped": {
      const problem = argumentShapeProblem(name, shape.shape!, positional.length, names);
      if (problem === undefined) return [];
      if (problem.kind !== "unknownNamedArgument")
        return [{ code: "TSV020", message: problem.message, span: call.span }];
      const takesNone = shape.shape!.count === 0 && shape.shape!.names.length === 0;
      return takesNone
        ? [{ code: "TSV022", message: problem.message, span: nameSpan(problem.name) }]
        : [];
    }
    case "min or max": {
      if (call.arguments.length > 0) return [];
      const problem = minMaxValuesProblem(name, 0, [])!;
      return [{ code: "TSV020", message: problem.message, span: call.span }];
    }
    case "script":
      // (a `script` call with any label stays with the screen, #6566, #6562)
      return named.length === 0 && positional.length !== SCRIPT_PARAMETERS.length
        ? [
            {
              code: "TSV020",
              message: scriptArgumentCountMessage(positional.length),
              span: call.span,
            },
          ]
        : [];
    default: {
      // (with no type known, a problem of a value's kind is none; only malformed written public keys and all-false
      // literal openers give TSV043 here without types)
      const problems = builtinCallProblems(
        name,
        call,
        () => UNKNOWN_TYPE,
        () => undefined,
      );
      if (
        shape.takesNone !== true &&
        problems.some((problem) => problem.kind === "unknownNamedArgument")
      )
        return [];
      return problems.flatMap((problem): ShapeError[] =>
        problem.kind === "argumentCount"
          ? [{ code: "TSV020", message: problem.message, span: problem.span }]
          : problem.kind === "unknownNamedArgument"
            ? [{ code: "TSV022", message: problem.message, span: problem.span }]
            : rule === "lock" && problem.kind === "invalidOperand"
              ? [
                  {
                    code: "TSV043",
                    message: `${problem.message}${problem.fix ?? ""}`,
                    span: problem.span,
                  },
                ]
              : [],
      );
    }
  }
}

/** Every call of a program, a global's start value and a parameter's default included, in source order. */
function calls(program: Program): CallExpression[] {
  const found: CallExpression[] = [];
  const statements: Statement[] = [...program.statements];
  const expressions: Expression[] = [];
  // (item by item: a list's tens of thousands of elements spread into arguments would pass the engine's limit)
  const add = <T>(to: T[], items: readonly T[]): void => {
    for (const item of items) to.push(item);
  };
  for (;;) {
    const statement = statements.pop();
    if (statement !== undefined) {
      if (statement.kind === "globalStatement") expressions.push(statement.initial);
      else if (statement.kind === "functionDeclaration") {
        for (const parameter of statement.parameters)
          if (parameter.defaultValue !== null) expressions.push(parameter.defaultValue);
        add(statements, statement.body.statements);
      }
      add(expressions, statementExpressions(statement));
      add(statements, nestedStatements(statement));
      for (const block of handlerBlocks(statement)) add(statements, block.statements);
      continue;
    }
    const expression = expressions.pop();
    if (expression === undefined) break;
    if (expression.kind === "callExpression") found.push(expression);
    add(expressions, expressionParts(expression));
    for (const block of handlerBlocks(expression)) add(statements, block.statements);
  }
  return found.sort((a, b) => a.span.start.offset - b.span.start.offset);
}

/** The shape errors of a request's built-in calls by file, each call's in its rule's order; `null` where it has none. */
export function callShapeResult(request: CoreAnalysisRequest): TypeCheckResult | null {
  const authored = new Set(
    request.files.flatMap((file) =>
      file.program.statements.flatMap((statement) =>
        statement.kind === "functionDeclaration" ? [statement.name.name] : [],
      ),
    ),
  );
  let found = false;
  const diagnostics: Diagnostic[][] = request.files.map((file) =>
    calls(file.program).flatMap((call) =>
      // (a grouped method's call by its ungrouped twin's shape, its property's and names' spans its own: V30 §5)
      shapeErrors(ungroupedCall(call), authored).map((error) => {
        found = true;
        return createDiagnostic(DiagnosticSeverity.Error, error.code, error.message, error.span);
      }),
    ),
  );
  if (!found) return null;
  return {
    diagnostics,
    runtimeChecks: new Map(),
    formShapes: new Map(),
    ways: { paths: new Map(), operands: new Map(), cannotRun: new Set() },
    unreachable: new Set(),
    speakerFlow: { reads: new Map(), stores: new Map(), defaults: new Map() },
    storageTypes: [],
    known: () => undefined,
  };
}
