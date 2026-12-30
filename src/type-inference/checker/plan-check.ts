import type {
  AssignmentStatement,
  Block,
  Expression,
  ForStatement,
  FunctionDeclaration,
  Program,
  Statement,
  TypeAnnotation,
} from "../../ast.js";
import { durationLiteralValue } from "../../duration.js";
import {
  expressionChildren,
  nestedStatements,
  staticText,
  unwrap,
} from "../../expression-children.js";
import { expressionPlanChildren } from "../../plan/expression-children.js";
import type {
  ExpressionPlan,
  Instruction,
  InstructionPlan,
  PlanSourceLocation,
  TypeCheckPlan,
} from "../../plan/model.js";
import { samePlanValue } from "../../plan/validation-support.js";
import { sessionDeclarations } from "../../project-globals.js";
import type { SourceSpan } from "../../source.js";
import type { BodyChecks, CheckerPlan, PlannedCheck } from "../backend.js";
import { contract } from "./contracts.js";
import { written } from "./forms.js";
import { NONE, part, type Value } from "./values.js";

export type CheckSite = {
  [K in PlannedCheck["on"]]: Omit<Extract<PlannedCheck, { on: K }>, "check">;
}[PlannedCheck["on"]];
type Demand = (body: number, site: CheckSite, actual: TypeCheckPlan | undefined) => void;
type Assignments = ReadonlyMap<
  AssignmentStatement,
  { readonly typeAnnotation: TypeAnnotation | null } | ForStatement
>;

function annotation(type: TypeAnnotation | null): Value {
  return type ? written(type) : NONE;
}

function matches({ span }: { span: PlanSourceLocation }, node: { span: SourceSpan }) {
  return span.so === node.span.start.offset && span.eo === node.span.end.offset;
}

function wrong(node: { span: SourceSpan }): never {
  throw new Error("Wrong input at " + node.span.start.offset);
}

// An emitted check must belong here. Whether a check is required comes independently
// from the destination or consumer, even when neither judge nor plan supplied one.
class Checks {
  readonly #expected = new Map<CheckSite["site"], PlannedCheck[]>();
  readonly calls: Map<Extract<Expression, { kind: "callExpression" }>, number>;
  constructor(
    readonly id: number,
    body: BodyChecks,
    readonly demand: Demand,
  ) {
    this.calls = new Map(body.targets);
    for (const item of body.checks) {
      const key = item.on === "operand" ? unwrap(item.site) : item.site;
      const list = this.#expected.get(key) ?? [];
      list.push(item);
      this.#expected.set(key, list);
    }
  }

  at(site: CheckSite, actual?: TypeCheckPlan, required: Value = NONE) {
    const list = this.#expected.get(site.site);
    const index =
      list?.findIndex(
        (x) =>
          x.on === site.on && (x.on !== "edge" || (site.on === "edge" && site.side === x.side)),
      ) ?? -1;
    const expected = index < 0 ? undefined : list!.splice(index, 1)[0]!.check;
    if (list?.length === 0) this.#expected.delete(site.site);
    if (expected && !actual) {
      if (site.on === "stop" || site.on === "edge")
        throw new Error("Late stop at " + site.site.span.start.offset);
      throw new Error("Missing type check at " + site.site.span.start.offset);
    }
    if (required.length) {
      if (!actual)
        throw new Error("Missing " + site.on + " check at " + site.site.span.start.offset);
      // ADR 0033 §7 allows a checked list to be copied without visiting its cells again.
      if (
        !samePlanValue(actual.type, contract(required)) &&
        !samePlanValue(actual.type, contract(required, true))
      )
        throw new Error("Unexpected type check at " + site.site.span.start.offset);
    }
    if (actual !== expected && !samePlanValue(actual, expected))
      throw new Error("Unexpected type check at " + site.site.span.start.offset);
    this.demand(this.id, site, actual);
  }

  finish() {
    if (this.calls.size) throw new Error("Missing call in body " + this.id);
    if (this.#expected.size) throw new Error("Missing type check in body " + this.id);
  }
}

type Producer = Extract<
  Instruction,
  {
    kind: "storeTemporary" | "prepareReference" | "callFunction" | "prepareSayText" | "interaction";
  }
>;

type Input = [
  source: Expression,
  input: ExpressionPlan,
  target?: Value,
  before?: number,
  slot?: "value" | "cell" | "reference",
];

// Each authored temporary has one consumer. Visiting inputs from right to left
// must unwind their producers in reverse instruction order (V30 §5).
class Inputs {
  readonly #producers: [number, Producer][] = [];
  readonly #questions = new Map<number, ExpressionPlan>();
  constructor(
    readonly checks: Checks,
    readonly plan: InstructionPlan,
    readonly functions: CheckerPlan["functions"],
    readonly assignments: Assignments,
  ) {}

  #take(id: number) {
    const next = this.#producers.pop();
    if (!next || next[0] !== id) throw new Error("Wrong input for temporary " + id);
    return next[1];
  }

  prepare(i: Instruction, line?: Statement) {
    switch (i.kind) {
      case "storeTemporary": {
        if (i.typeCheck || i.fallbackCheck || i.expectBoolean)
          throw new Error("Unexpected type check on a temporary");
        // An ask passes its result through a transient temporary on resume.
        const v = i.value;
        const from = this.#producers.at(-1)?.[1];
        if (
          v.kind === "temporary" &&
          from?.kind === "interaction" &&
          from.destinationTemporary === v.temporaryId
        ) {
          if (v.cellCheck) throw new Error("Unexpected type check on an ask result");
          this.#producers.push([i.temporaryId, this.#take(v.temporaryId)]);
        } else this.#producers.push([i.temporaryId, i]);
        break;
      }
      case "prepareReference":
      case "callFunction":
      case "prepareSayText":
        this.#producers.push([i.destinationTemporary, i]);
        break;
      case "interaction":
        if (
          i.interactionKind !== "choice" ||
          i.destinationTemporary === null ||
          !this.#questions.has(i.span.so)
        )
          throw new Error("Wrong input at ask");
        if (
          !("preparedUi" in i) ||
          i.preparedUi.kind !== "choice" ||
          this.#take(i.preparedUi.optionsTemporary).kind !== "storeTemporary"
        )
          throw new Error("Wrong input for ask options");
        this.#producers.push([i.destinationTemporary, i]);
        break;
      case "say": {
        if (line && matches(i, line) && line.kind === "sayStatement") return false;
        // A question needs the field check even where a plain say could show the value.
        const question = i.value;
        const text = i.textTemporary === undefined ? undefined : this.#take(i.textTemporary);
        if (
          text?.kind !== "prepareSayText" ||
          !text.field ||
          !samePlanValue(text.value, question) ||
          question.kind !== "property" ||
          question.name !== "message" ||
          question.object.kind !== "temporary"
        )
          throw new Error("Wrong input for ask text");
        const request = this.#take(question.object.temporaryId);
        if (
          request.kind !== "storeTemporary" ||
          request.value.kind !== "object" ||
          request.value.properties[0]?.name !== "message"
        )
          throw new Error("Wrong input for ask message");
        this.#questions.set(i.span.so, request.value.properties[0].value);
        break;
      }
      case "prepareInteractionSpeaker":
      case "prepareSaySpeaker":
      case "prepareSayContextualSpeaker":
        break;
      default:
        return false;
    }
    return true;
  }

  read(...initial: Input) {
    const todo = [initial];
    while (todo.length) {
      const [expression, value, target = NONE, end = this.#producers.length, slot = "value"] =
        todo.pop()!;
      const node = unwrap(expression);
      // Earlier reads survive a later call or question by value. Index receivers and
      // the left of += hold a reference until the operation runs.
      if (end !== this.#producers.length) {
        if (value.kind !== (slot === "reference" ? "preparedReference" : "temporary")) wrong(node);
      } else if (value.kind === "preparedReference") wrong(node);
      if (value.kind === "temporary") {
        const producer = this.#take(value.temporaryId);
        switch (producer.kind) {
          case "storeTemporary":
            if (value.cellCheck) wrong(node);
            todo.push([node, producer.value, target, this.#producers.length, slot]);
            continue;
          case "interaction": {
            const question = this.#questions.get(producer.span.so);
            if (
              node.kind !== "interactionExpression" ||
              !node.question ||
              !matches(producer, node) ||
              !question
            )
              wrong(node);
            this.#questions.delete(producer.span.so);
            todo.push([node.question, question]);
            break;
          }
          case "callFunction": {
            if (
              node.kind !== "callExpression" ||
              !matches(producer, node) ||
              node.arguments.length !== producer.arguments.length
            )
              wrong(node);
            const callee = this.functions[producer.functionId - 1]?.declaration;
            if (
              producer.functionId !== this.checks.calls.get(node) ||
              !callee ||
              node.callee.kind !== "identifier" ||
              node.callee.name !== callee.name.name
            )
              throw new Error("Wrong call body at " + producer.span.so);
            this.checks.calls.delete(node);
            for (const [index, actual] of producer.arguments.entries()) {
              const site = node.arguments[index]!;
              const parameter = callee.parameters[index];
              if (
                !matches(actual, site) ||
                !parameter ||
                actual.parameterName !== parameter.name.name
              )
                wrong(site);
              const type = annotation(parameter.typeAnnotation);
              this.checks.at({ on: "store", site }, actual.typeCheck, type);
              todo.push([site.value, actual.value, type, this.#producers.length]);
            }
            break;
          }
          default:
            wrong(node);
        }
      } else if (value.kind === "preparedReference") {
        const producer = this.#take(value.temporaryId);
        if (producer.kind !== "prepareReference" || value.cellCheck) wrong(node);
        todo.push([node, producer.expression, target]);
        continue;
      }
      if (!matches(value, node) || !sameOperation(node, value)) wrong(node);
      // The operation itself checks its inputs, after evaluating them. Only a
      // literal cell takes an explicit check when it receives its value.
      if (slot === "cell") this.checks.at({ on: "operand", site: node }, value.cellCheck, target);
      else if (value.cellCheck) wrong(node);
      if (value.kind === "temporary" || node.kind === "durationLiteral") continue;
      const children = expressionChildren(node);
      const inputs = expressionPlanChildren(value);
      if (children.length !== inputs.length) wrong(node);
      const list = value.kind === "list";
      const item = list ? part(target) : NONE;
      for (const [index, child] of children.entries()) {
        const receiver = value.kind === "index" && index === 0;
        todo.push([
          child,
          inputs[index]!,
          item,
          this.#producers.length,
          list ? "cell" : receiver ? "reference" : "value",
        ]);
      }
    }
  }

  assignment(line: AssignmentStatement, i: Extract<Instruction, { kind: "assign" }>) {
    const holder = this.assignments.get(line);
    if (
      !holder ||
      line.target.kind !== "identifier" ||
      i.target.kind !== "identifier" ||
      line.target.name !== i.target.name ||
      !matches(i.target, line.target)
    )
      wrong(line);
    const type = "typeAnnotation" in holder ? annotation(holder.typeAnnotation) : NONE;
    if (line.operator === "=") this.read(line.value, i.value, type);
    else {
      if (i.value.kind !== "binary" || i.value.operator !== line.operator[0] || i.value.cellCheck)
        wrong(line);
      const end = this.#producers.length;
      this.read(line.value, i.value.right);
      this.read(
        line.target,
        i.value.left,
        NONE,
        end,
        line.operator === "+=" ? "reference" : "value",
      );
    }
    this.checks.at({ on: "store", site: line }, i.typeCheck, type);
  }

  finish() {
    if (this.#producers.length || this.#questions.size)
      throw new Error("Unused input in body " + this.checks.id);
  }
}

function sameOperation(node: Expression, plan: ExpressionPlan) {
  switch (plan.kind) {
    case "temporary":
      return node.kind === "callExpression" || node.kind === "interactionExpression";
    case "identifier":
      return node.kind === "identifier" && plan.name === node.name;
    case "debugMode":
      return node.kind === "identifier" && node.name === "debugMode";
    case "binary":
      return node.kind === "binaryExpression" && plan.operator === node.operator;
    case "index":
      return node.kind === "indexExpression";
    case "list":
      return node.kind === "listLiteral";
    case "template":
      return node.kind === "stringLiteral";
    case "duration": {
      if (node.kind !== "durationLiteral") return false;
      const duration = durationLiteralValue(node);
      return (
        typeof duration !== "string" &&
        duration.kind === "duration" &&
        duration.milliseconds === plan.milliseconds
      );
    }
    case "unit":
      return (
        node.kind === "durationLiteral" &&
        node.unit === plan.unit &&
        node.calendar === plan.calendar &&
        plan.operand.kind === "literal" &&
        !plan.operand.cellCheck &&
        matches(plan.operand, node.amount) &&
        node.amount.value === plan.operand.value
      );
    case "literal":
      if (node.kind === "stringLiteral") return staticText(node) === plan.value;
      return (
        (node.kind === "booleanLiteral" ||
          node.kind === "nullLiteral" ||
          node.kind === "numberLiteral") &&
        node.value === plan.value
      );
    default:
      return false;
  }
}

// Match the stream to source order within each region. Globals only occur in the
// session prefix. Registering a button schedules its own region after the functions.
function lines(source: Program | Block) {
  const globals = source.kind === "program" ? sessionDeclarations([source]) : [];
  let index = 0;
  const stack = [...source.statements].reverse();
  return (): Statement | undefined => {
    if (index < globals.length) return globals[index++]!.declaration;
    while (stack.length) {
      const line = stack.pop()!;
      if (line.kind === "globalStatement" || line.kind === "functionDeclaration") continue;
      const nested = nestedStatements(line);
      for (let i = nested.length - 1; i >= 0; i--) stack.push(nested[i]!);
      return line;
    }
    return undefined;
  };
}

function stopAt(i: Instruction | undefined, site: Statement) {
  if (i?.kind === "evaluate" && matches(i, site) && i.expression.cellCheck?.type.kind === "never") {
    if (
      i.expression.kind !== "literal" ||
      i.expression.value !== null ||
      !matches(i.expression, site)
    )
      wrong(site);
    return i.expression.cellCheck;
  }
  return undefined;
}

function prologue(inputs: Inputs, id: number, entry: number, fn?: FunctionDeclaration) {
  const { instructions } = inputs.plan;
  const { checks } = inputs;
  const params = fn?.parameters ?? [];
  const definition = inputs.plan.functions[id - 1]!;
  let pc = entry;
  for (const [index, site] of params.entries()) {
    const i = instructions[pc++]!;
    if (
      i.kind !== "bindSuppliedParameter" ||
      i.functionId !== id ||
      i.parameterIndex !== index ||
      definition.parameters[index]?.name !== site.name.name ||
      !matches(i, site)
    )
      wrong(site);
  }
  const begin = instructions[pc++]!;
  if (begin.kind !== "beginFunctionDefaults" || begin.functionId !== id)
    throw new Error("Wrong function defaults");
  for (const [index, site] of params.entries()) {
    const prepare = instructions[pc++]!;
    if (
      prepare.kind !== "prepareParameterDefault" ||
      prepare.functionId !== id ||
      prepare.parameterIndex !== index
    )
      wrong(site);
    if (site.defaultValue) {
      while (cleanup(instructions[pc]) || inputs.prepare(instructions[pc]!)) pc++;
      const i = instructions[pc++]!;
      if (
        i.kind !== "bindDefaultParameter" ||
        i.functionId !== id ||
        i.parameterIndex !== index ||
        !matches(i, site)
      )
        wrong(site);
      const type = annotation(site.typeAnnotation);
      inputs.read(site.defaultValue, i.value, type);
      inputs.finish();
      checks.at({ on: "store", site }, i.typeCheck, type);
      while (cleanup(instructions[pc])) pc++;
    }
    if (pc !== prepare.target) wrong(site);
  }
  const enter = instructions[pc++]!;
  if (
    enter.kind !== "enterFunctionBody" ||
    enter.functionId !== id ||
    pc !== definition.bodyEntryInstruction
  )
    throw new Error("Wrong function entry");
  for (const site of params) {
    const i = instructions[pc]!;
    const type = annotation(site.typeAnnotation);
    if (i.kind !== "evaluate" || !matches(i, site)) {
      checks.at({ on: "entry", site }, undefined, type);
      continue;
    }
    if (
      i.expression.kind !== "identifier" ||
      i.expression.name !== site.name.name ||
      !matches(i.expression, site)
    )
      wrong(site);
    checks.at({ on: "entry", site }, i.expression.cellCheck, type);
    pc++;
  }
  return pc;
}

function cleanup(i?: Instruction) {
  return i?.kind === "clearTemporary" || i?.kind === "clearTemporaries";
}

interface Region {
  source: Program | Block | FunctionDeclaration;
  checks: Checks;
}

export function verify(
  plan: InstructionPlan,
  root: BodyChecks,
  functions: CheckerPlan["functions"],
  program: Program,
  demand: Demand,
  assignments: Assignments,
) {
  const { instructions } = plan;
  const regions: Region[] = [{ source: program, checks: new Checks(0, root, demand) }];
  const declarations = program.statements.filter((s) => s.kind === "functionDeclaration");
  const primary = new Map(declarations.map((d, i) => [d, i + 1]));
  for (const [i, body] of functions.entries())
    regions.push({ source: body.declaration, checks: new Checks(i + 1, body, demand) });
  let pc = 0;
  for (const [id, { source, checks }] of regions.entries()) {
    const inputs = new Inputs(checks, plan, functions, assignments);
    const definition = plan.functions[id - 1];
    if (source.kind !== "program") {
      if (
        !definition ||
        definition.id !== id ||
        definition.entryInstruction !== pc ||
        !matches({ span: definition.declarationSpan }, source)
      )
        wrong(source);
      if (source.kind === "functionDeclaration") {
        const first = primary.get(source);
        if (
          !first ||
          (id <= declarations.length && first !== id) ||
          definition.handler !== null ||
          definition.name !== source.name.name ||
          definition.parameters.length !== source.parameters.length ||
          definition.specializationOf !== (first === id ? undefined : first)
        )
          wrong(source);
      } else if (definition.handler !== "button") wrong(source);
      pc = prologue(inputs, id, pc, source.kind === "functionDeclaration" ? source : undefined);
    }
    const end = definition?.implicitReturnInstruction ?? plan.files[0]!.rootEndInstruction - 1;
    const nextStatement = lines(source.kind === "functionDeclaration" ? source.body : source);
    const edges = new Set<number>();
    let line: Statement | undefined;
    let start = pc;
    for (; pc < end; pc++) {
      const i = instructions[pc]!;
      if (
        edges.delete(pc) ||
        cleanup(i) ||
        i.kind === "jump" ||
        i.kind === "loopControl" ||
        i.kind === "enterScope" ||
        i.kind === "leaveScope"
      )
        continue;
      if (!line) {
        line = nextStatement();
        if (!line) throw new Error("Unexpected instruction at " + pc);
        start = pc;
        const stop = stopAt(i, line);
        checks.at({ on: "stop", site: line }, stop);
        if (stop) continue;
      }
      if (inputs.prepare(i, line)) continue;
      consume(inputs, line, pc, start, edges, regions);
      inputs.finish();
      line = undefined;
    }
    if (
      line ||
      edges.size ||
      nextStatement() ||
      instructions[pc++]?.kind !== (id ? "returnVoid" : "end") ||
      (definition && pc !== definition.endInstruction)
    )
      wrong(source);
  }
  if (
    functions.length < declarations.length ||
    plan.functions.length + 1 !== regions.length ||
    pc !== instructions.length
  )
    throw new Error("Wrong function count");
  for (let id = 0; id <= functions.length; id++) regions[id]!.checks.finish();
}

/** Check the inputs consumed by the statement's final instruction. */
function consume(
  inputs: Inputs,
  line: Statement,
  pc: number,
  start: number,
  edges: Set<number>,
  regions: Region[],
) {
  const {
    checks,
    plan: { instructions },
  } = inputs;
  const i = instructions[pc]!;
  if (
    i.kind !== "showPermanentButton" &&
    !matches(i, line.kind === "ifStatement" ? line.condition : line)
  )
    wrong(line);
  switch (i.kind) {
    case "declareGlobal": {
      if (line.kind !== "globalStatement" || line.name.name !== i.name) wrong(line);
      const type = annotation(line.typeAnnotation);
      inputs.read(line.initial, i.value, type);
      checks.at({ on: "store", site: line }, i.typeCheck, type);
      break;
    }
    case "declareBinding": {
      if (line.kind !== "letStatement" || line.name.name !== i.name) wrong(line);
      const type = annotation(line.typeAnnotation);
      inputs.read(line.initializer, i.value, type);
      checks.at({ on: "store", site: line }, i.typeCheck, type);
      break;
    }
    case "assign":
      if (line.kind !== "assignmentStatement") wrong(line);
      inputs.assignment(line, i);
      break;
    case "returnValue": {
      if (line.kind !== "returnStatement" || !line.value) wrong(line);
      const type = annotation(inputs.functions[checks.id - 1]!.declaration.returnTypeAnnotation);
      inputs.read(line.value, i.value, type);
      checks.at({ on: "store", site: line }, i.typeCheck, type);
      break;
    }
    case "returnVoid":
      if (line.kind !== "returnStatement" || line.value) wrong(line);
      break;
    case "exit":
      if (line.kind !== "exitStatement") wrong(line);
      break;
    case "evaluate":
      if (line.kind !== "expressionStatement") wrong(line);
      inputs.read(line.expression, i.expression);
      break;
    case "say":
      if (line.kind !== "sayStatement" || i.textTemporary !== undefined) wrong(line);
      inputs.read(line.value, i.value);
      break;
    case "showPermanentButton":
      if (line.kind !== "showPermanentButtonStatement" || i.handlerFunctionId !== regions.length)
        wrong(line);
      inputs.read(line.text, i.text);
      regions.push({ source: line.handler, checks });
      break;
    case "wait": {
      if (line.kind !== "waitStatement" || i.unit !== line.unit) wrong(line);
      const duration = unwrap(line.duration);
      if (duration.kind === "unitExpression") {
        if (
          i.duration.kind !== "unit" ||
          i.duration.unit !== duration.unit ||
          i.duration.calendar !== duration.calendar ||
          i.duration.cellCheck
        )
          wrong(line);
        inputs.read(duration.operand, i.duration.operand);
      } else inputs.read(duration, i.duration);
      break;
    }
    case "loopStart":
      if (line.kind === "whileStatement" && i.loopKind === "while" && i.continueTarget === start)
        inputs.read(line.condition, i.expression);
      else if (line.kind === "repeatStatement" && i.loopKind === "repeat")
        inputs.read(line.count, i.expression);
      else if (
        line.kind === "forStatement" &&
        i.loopKind === "for" &&
        i.variable === line.variable.name
      )
        inputs.read(line.iterable, i.expression);
      else wrong(line);
      break;
    case "jumpIfFalse":
      if (line.kind !== "ifStatement") wrong(line);
      inputs.read(line.condition, i.condition);
      for (const side of ["then", "else"] as const) {
        let at = side === "then" ? pc + 1 : i.target;
        while (cleanup(instructions[at])) at++;
        const stop = stopAt(instructions[at], line);
        checks.at({ on: "edge", site: line, side }, stop);
        if (stop) edges.add(at++);
        const block = side === "then" ? line.thenBlock : line.elseBlock;
        if (
          block?.kind === "block" &&
          (instructions[at]?.kind !== "enterScope" || !matches(instructions[at]!, block))
        )
          wrong(line);
      }
      break;
    default:
      wrong(line);
  }
}
