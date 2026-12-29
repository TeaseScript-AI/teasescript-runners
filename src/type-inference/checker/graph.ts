import type {
  Expression,
  FunctionDeclaration,
  FunctionParameter,
  GlobalStatement,
  Identifier,
  LetStatement,
  ForStatement,
  Program,
  ShowPermanentButtonStatement,
  Statement,
  TypeAnnotation,
} from "../../ast.js";
import { compareCodePoints } from "../../code-points.js";
import { expressionParts, statementExpressions, unwrap } from "../../expression-children.js";
import { syntaxNodes } from "../../parser/syntax-nodes.js";
import { sessionDeclarations } from "../../project-globals.js";
import type { SourceSpan } from "../../source.js";
import { KnownValues } from "../../static-evaluation.js";
import {
  TypeAnalysisRefused,
  type RuntimeCheckSite,
  type TypeAnalysisRequest,
} from "../backend.js";

export class NotTaken extends Error {
  constructor(
    readonly span: SourceSpan,
    form: string,
    readonly file = 0,
  ) {
    super("The checker does not yet take " + form + ".");
  }
}

type Declaration =
  LetStatement | GlobalStatement | ForStatement | FunctionParameter | FunctionDeclaration;
export interface Binding {
  readonly body: Body;
  readonly declaration: Declaration;
  readonly name: string;
  readonly written: TypeAnnotation | null;
  readonly stores: Step[];
}

export class Body {
  readonly steps: Step[] = [];
  readonly returns: Step[] = [];
  readonly demands = new Set<Expression | RuntimeCheckSite>();
  readonly bindings: Binding[] = [];
  readonly callers: Step[] = [];
  readonly writes = new Set<Binding>();
  waits = false;
  live = false;
  kinds = 0;
  work = 0;
  readonly owner: Body;
  constructor(
    readonly source: Program | FunctionDeclaration | ShowPermanentButtonStatement,
    readonly registration?: Step,
  ) {
    this.owner = registration?.body.owner ?? this;
  }
  get entry(): Step {
    return this.steps[0]!;
  }
  get end(): Step {
    return this.steps[this.steps.length - 1]!;
  }
}

export interface Step {
  readonly id: number;
  readonly body: Body;
  readonly node: Program | Statement | Expression | FunctionParameter;
  readonly action:
    "entry" | "end" | "head" | "branch" | "value" | "statement" | "parameter" | "item";
  readonly before: Step[];
  readonly operands: Step[];
  readonly active: boolean;
  readonly omitted: number | undefined;
  read?: Binding;
  expression?: Expression;
  duration?: Expression;
  statement?: Statement;
  write?: Binding;
  filter?: "only" | "without";
  testedItem?: Step;
  itemTests?: { readonly branches: Step[]; readonly interrupted: boolean };
  call?: Body;
  registers?: Body;
  waits?: boolean;
  repeats?: boolean;
}

// The same paths feed both a particular call and the union of possible calls.
// With no arguments specified, every default is a possible source.
export function runs(step: Step, supplied = 0): boolean {
  return step.active && (step.omitted === undefined || step.omitted >= supplied);
}

export class Work {
  total = 0;
  #finished = false;
  readonly #limit: number;
  #largest: Body | undefined;
  constructor(request: TypeAnalysisRequest) {
    let size = 0;
    if (request.options.typeAnalysisWorkLimit === undefined)
      for (const file of request.files) for (const _node of syntaxNodes(file.program)) size++;
    this.#limit = request.options.typeAnalysisWorkLimit ?? Math.max(30_000_000, 256 * size);
  }
  finish(): void {
    this.#finished = true;
  }
  charge(body: Body, units = 1): void {
    if (this.#finished) throw new Error("The checker did more work after issuing its answer.");
    const owner = body.owner;
    owner.work += units;
    if (!this.#largest || owner.work > this.#largest.work) this.#largest = owner;
    this.total += units;
    if (this.total > this.#limit) refuse(this.#largest, "work");
  }
}

function refuse(body: Body, reason: "work" | "nesting"): never {
  const owner = body.owner.source;
  if (owner.kind === "functionDeclaration")
    throw new TypeAnalysisRefused(reason, 0, owner.name.span, "function", body.owner.kinds);
  throw new TypeAnalysisRefused(reason, 0, owner.span, "file");
}

class Scope {
  readonly names = new Map<string, Binding>();
  constructor(readonly parent?: Scope) {}
  find(name: string): Binding | undefined {
    const own = this.names.get(name);
    if (own) return own;
    let scope = this.parent;
    while (scope) {
      const binding = scope.names.get(name);
      if (binding) return binding;
      scope = scope.parent;
    }
    return undefined;
  }
}

function declare(body: Body, scope: Scope, declaration: Declaration): Binding {
  const name =
    declaration.kind === "forStatement" ? declaration.variable.name : declaration.name.name;
  const written =
    declaration.kind === "forStatement"
      ? null
      : declaration.kind === "functionDeclaration"
        ? declaration.returnTypeAnnotation
        : declaration.typeAnnotation;
  const binding = { body, declaration, name, written, stores: [] };
  body.bindings.push(binding);
  scope.names.set(name, binding);
  return binding;
}

function operands(node: Expression): readonly Expression[] {
  switch (node.kind) {
    case "callExpression":
      if (node.callee.kind !== "identifier")
        throw new NotTaken(node.span, "a method or indirect call");
      if (node.arguments.some((arg) => arg.kind === "namedArgument"))
        throw new NotTaken(node.span, "a named argument");
      if (node.presentation || node.speaker)
        throw new NotTaken(node.span, "a call with presentation options");
      return node.arguments.map((arg) => arg.value);
    case "interactionExpression":
      if (
        node.interactionKind !== "boolean" ||
        node.speaker ||
        node.presentation ||
        node.formArguments.length ||
        !node.question
      )
        throw new NotTaken(node.span, "ask" + node.interactionKind + " with these arguments");
      return expressionParts(node);
    case "binaryExpression":
      if (node.operator === "==" || node.operator === "!=") {
        if (unwrap(node.left).kind !== "nullLiteral" && unwrap(node.right).kind !== "nullLiteral")
          throw new NotTaken(node.span, "a comparison between two values");
      } else if (!["+", "-", "<", ">", "<=", ">="].includes(node.operator))
        throw new NotTaken(node.span, node.operator);
      return expressionParts(node);
    case "numberLiteral":
    case "stringLiteral":
    case "booleanLiteral":
    case "nullLiteral":
    case "identifier":
    case "listLiteral":
    case "indexExpression":
      return expressionParts(node);
    default:
      throw new NotTaken(node.span, node.kind);
  }
}

function expressions(node: Statement): readonly Expression[] {
  switch (node.kind) {
    case "sayStatement":
      if (
        node.speaker ||
        node.presentation ||
        node.skipPolicy ||
        (node.pacing !== null && node.pacing !== "instant")
      )
        throw new NotTaken(node.span, "say with options");
      break;
    case "showPermanentButtonStatement":
      if (node.persist) throw new NotTaken(node.span, "a persistent button");
      break;
    case "assignmentStatement":
      if (node.operator !== "=") return [node.target, node.value];
      break;
    case "forStatement":
      if (node.valueVariable) throw new NotTaken(node.span, "a pair of loop variables");
      break;
    case "waitStatement": {
      const length = unwrap(node.duration);
      if (length.kind === "durationLiteral" && !length.calendar) return [length.amount];
      if (length.kind === "unitExpression" && !length.calendar) return [length.operand];
      if (node.unit === null) throw new NotTaken(node.span, "wait without a unit");
      break;
    }
    case "returnStatement":
    case "expressionStatement":
    case "exitStatement":
    case "letStatement":
    case "ifStatement":
    case "whileStatement":
    case "repeatStatement":
      break;
    default:
      throw new NotTaken(node.span, node.kind);
  }
  return statementExpressions(node);
}

// Inventory the places that ask a type, independently of what fits there.
function demands(step: Step): void {
  const { body, node, operands: inputs } = step;
  const operands = () => {
    for (const input of inputs) body.demands.add(input.expression!);
  };
  switch (node.kind) {
    case "assignmentStatement":
      if (node.operator !== "=") operands();
      body.demands.add(node);
      break;
    case "letStatement":
    case "globalStatement":
      body.demands.add(node);
      break;
    case "returnStatement":
      if (node.value) body.demands.add(node);
      break;
    case "functionParameter":
      if (node.defaultValue && node.typeAnnotation) body.demands.add(node);
      break;
    case "callExpression":
      for (const arg of node.arguments) body.demands.add(arg);
      break;
    case "binaryExpression":
      if (node.operator !== "==" && node.operator !== "!=") operands();
      break;
    case "ifStatement":
    case "whileStatement":
    case "repeatStatement":
    case "forStatement":
    case "listLiteral":
    case "indexExpression":
      operands();
      break;
    case "waitStatement": {
      const duration = unwrap(node.duration);
      if (duration.kind === "durationLiteral") {
        step.duration = duration;
        body.demands.add(duration);
      } else operands();
    }
  }
}

function narrow(check: Step, test: Step, truth: boolean): void {
  if (
    test.node.kind === "binaryExpression" &&
    (test.node.operator === "==" || test.node.operator === "!=")
  ) {
    const subject = test.operands[test.operands[0]!.node.kind === "nullLiteral" ? 1 : 0]!;
    const keep = (test.node.operator === "==") === truth ? "only" : "without";
    if (subject.read) {
      check.read = subject.read;
      check.filter = keep;
    } else if (subject.node.kind === "indexExpression") {
      check.testedItem = subject;
      check.filter = keep;
      check.operands.push(subject);
    }
  }
}

// Only literal expressions and switch names can close a path (ADR 0021 rule 1.11).
function ways(node: Statement, switches: KnownValues): [boolean, boolean] {
  if (node.kind === "forStatement") {
    const value = unwrap(node.iterable);
    if (value.kind === "listLiteral" && switches.known(value) !== undefined)
      return [value.elements.length > 0, !value.elements.length];
  }
  if (node.kind === "repeatStatement") {
    const n = switches.known(node.count);
    if (typeof n === "number") return [n !== 0, n <= 0];
  }
  if (node.kind === "ifStatement" || node.kind === "whileStatement") {
    const expr = unwrap(node.condition);
    let known = switches.known(expr);
    if (expr.kind === "binaryExpression") {
      const a = switches.known(expr.left),
        b = switches.known(expr.right);
      if (a !== undefined && b !== undefined) {
        if (expr.operator === "==") known = a === b;
        if (expr.operator === "!=") known = a !== b;
        const order =
          typeof a === "number" && typeof b === "number"
            ? a - b
            : typeof a === "string" && typeof b === "string"
              ? compareCodePoints(a, b)
              : undefined;
        if (order !== undefined) {
          if (expr.operator === "<") known = order < 0;
          if (expr.operator === ">") known = order > 0;
          if (expr.operator === "<=") known = order <= 0;
          if (expr.operator === ">=") known = order >= 0;
        }
      }
    }
    return [known !== false, known !== true];
  }
  return [true, true];
}

export class Graph {
  readonly bodies: Body[] = [];
  readonly paths = new Map<Statement, readonly boolean[]>();
  readonly variables = new Map<Identifier, Binding>();
  readonly work: Work;
  readonly constants: KnownValues;
  readonly #switches: KnownValues;

  constructor(request: TypeAnalysisRequest) {
    if (request.files.length > 1)
      throw new NotTaken(request.files[1]!.program.span, "a second file", 1);
    const program = request.files[0]!.program;
    this.work = new Work(request);
    const start = (id: Identifier) => {
      const site = this.variables.get(id)?.declaration;
      const written = request.options.written;
      if (site?.kind === "letStatement" && (site.constant || (written && !written.lets.has(site))))
        return site.initializer;
      if (site?.kind === "globalStatement" && written && !written.globals.has(site.name.name))
        return site.initial;
      return undefined;
    };
    this.constants = new KnownValues(start);
    this.#switches = new KnownValues((id) => {
      const value = start(id);
      return value && unwrap(value).kind === "booleanLiteral" ? value : undefined;
    });
    const main = new Body(program);
    const names = new Scope();
    this.bodies.push(main);
    const globals: GlobalStatement[] = [];
    for (const { declaration } of sessionDeclarations([program])) {
      if (declaration.kind !== "globalStatement" || declaration.assignment || declaration.constant)
        throw new NotTaken(declaration.span, declaration.kind);
      globals.push(declaration);
      declare(main, names, declaration);
    }
    for (const node of program.statements) {
      if (node.kind === "letStatement") declare(main, names, node);
      if (node.kind === "functionDeclaration") {
        if (node.global) throw new NotTaken(node.span, "a global function");
        this.bodies.push(new Body(node));
      }
    }
    for (const body of this.bodies) {
      if (body.registration) continue;
      this.#build(body, body === main ? names : new Scope(names), globals, 0);
    }
  }

  // DEPTH: compiler.core-statement-nesting. Branches and registered blocks share the depth limit.
  #build(body: Body, scope: Scope, globals: GlobalStatement[], depth: number): void {
    if (depth > 256) refuse(body, "nesting");
    const { source, steps } = body;
    let active = true;
    let before: Step[] = [];
    let omitted: number | undefined;
    const emit = (node: Step["node"], action: Step["action"], args: Step[] = []): Step => {
      this.work.charge(body);
      const step: Step = {
        node,
        body,
        id: steps.length,
        before,
        operands: args,
        active,
        action,
        omitted,
      };
      if (action === "statement" || action === "parameter" || action === "value") demands(step);
      steps.push(step);
      before = [step];
      return step;
    };
    const store = (step: Step, binding: Binding) => {
      step.write = binding;
      binding.stores.push(step);
    };
    const expression = (node: Expression, names: Scope): Step => {
      const input = (source: Expression) => {
        const node = unwrap(source);
        return { node, parts: operands(node), args: new Array<Step>() };
      };
      const pending = [input(node)];
      for (;;) {
        const top = pending[pending.length - 1]!;
        const child = top.parts[top.args.length];
        if (child) {
          pending.push(input(child));
          continue;
        }
        pending.pop();
        const value = emit(top.node, "value", top.args);
        value.expression = top.node;
        if (top.node.kind === "identifier") {
          const binding = names.find(top.node.name);
          if (binding) {
            value.read = binding;
            this.variables.set(top.node, binding);
          }
        }
        if (top.node.kind === "interactionExpression") value.waits = true;
        if (pending.length === 0) return value;
        pending[pending.length - 1]!.args.push(value);
      }
    };
    const branch = (control: Step, truth: boolean) => {
      narrow(emit(control.node, "branch"), control.operands[0]!, truth);
    };
    // DEPTH: compiler.core-statement-nesting. Each nested block is one level.
    const block = (nodes: readonly Statement[], names: Scope, level: number): void => {
      if (level > 256) refuse(body, "nesting");
      for (const node of nodes) {
        if (node.kind === "functionDeclaration" || node.kind === "globalStatement") continue;
        let target: Binding | undefined;
        if (node.kind === "assignmentStatement") {
          if (node.target.kind !== "identifier")
            throw new NotTaken(node.span, "a store into a part");
          target = names.find(node.target.name);
          if (!target) throw new NotTaken(node.span, "assignment to " + node.target.name);
        }
        const head = node.kind === "whileStatement" ? emit(node, "head") : undefined;
        const args = expressions(node).map((arg) => expression(arg, names));
        const op = emit(node, "statement", args);
        op.statement = node;
        if (target) store(op, target);
        switch (node.kind) {
          case "letStatement":
            store(op, names.names.get(node.name.name) ?? declare(body, names, node));
            break;
          case "sayStatement":
            op.waits = node.pacing !== "instant";
            break;
          case "waitStatement":
            op.waits = true;
            break;
          case "showPermanentButtonStatement": {
            const handler = new Body(node, op);
            op.registers = handler;
            this.bodies.push(handler);
            this.#build(handler, new Scope(names), [], level + 1);
            break;
          }
          case "returnStatement":
            if (body.registration) throw new NotTaken(node.span, "return in a button");
            if (active) body.returns.push(op);
            active = false;
            break;
          case "exitStatement":
            active = false;
            break;
          case "ifStatement":
          case "whileStatement":
          case "repeatStatement":
          case "forStatement": {
            const paths = ways(node, this.#switches);
            this.paths.set(node, paths);
            active = op.active && paths[0];
            const inner = new Scope(names);
            if (node.kind === "ifStatement" || node.kind === "whileStatement") branch(op, true);
            const each = node.kind === "ifStatement" ? node.thenBlock : node.body;
            const start =
              node.kind === "forStatement" || node.kind === "repeatStatement"
                ? emit(node, "head")
                : undefined;
            if (node.kind === "forStatement")
              store(emit(node, "item", args), declare(body, inner, node));
            block(each.statements, inner, level + 1);
            const then = active ? before : [];
            if (head || start)
              for (let i = (head ?? start)!.id; i < steps.length; i++) steps[i]!.repeats = true;
            if (head) head.before.push(...then);
            if (start) start.before.push(...then);
            active = op.active && paths[1];
            before = [op];
            if (node.kind === "ifStatement" || node.kind === "whileStatement") branch(op, false);
            if (node.kind === "ifStatement" && node.elseBlock)
              block(
                node.elseBlock.kind === "ifStatement"
                  ? [node.elseBlock]
                  : node.elseBlock.statements,
                new Scope(names),
                level + 1,
              );
            if (!head && then.length) {
              before = active ? then.concat(before) : then;
              active = true;
            }
            break;
          }
        }
      }
    };
    emit(source, "entry");
    if (source.kind === "program") {
      for (const global of globals)
        store(
          emit(global, "statement", [expression(global.initial, scope)]),
          scope.find(global.name.name)!,
        );
      block(source.statements, scope, depth);
    } else if (source.kind === "functionDeclaration") {
      for (const [index, parameter] of source.parameters.entries()) {
        omitted = index;
        const args = parameter.defaultValue ? [expression(parameter.defaultValue, scope)] : [];
        omitted = undefined;
        store(emit(parameter, "parameter", args), declare(body, scope, parameter));
      }
      block(source.body.statements, scope, depth + 1);
    } else block(source.handler.statements, scope, depth);
    if (source.kind === "functionDeclaration" && active) body.returns.push(emit(source, "end"));
    else emit(source, "end");
  }
}
