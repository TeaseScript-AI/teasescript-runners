import type {
  Expression,
  Statement,
  Program,
  FunctionDeclaration,
  FunctionParameter,
  LetStatement,
  GlobalStatement,
  ForStatement,
  ShowPermanentButtonStatement,
  Identifier,
} from "../../ast.js";
import { unwrap } from "../../expression-children.js";
import { syntaxNodes } from "../../parser/syntax-nodes.js";
import { sessionDeclarations } from "../../project-globals.js";
import { KnownValues } from "../../static-evaluation.js";
import { TypeAnalysisRefused, type TypeAnalysisRequest } from "../backend.js";
import { expression, form, NotTaken, statement, written, type Form } from "./forms.js";
import { alternatives } from "./runs.js";
import { NONE, type Value } from "./values.js";

type Declaration = LetStatement | GlobalStatement | ForStatement | FunctionParameter;
type Node = Program | Statement | Expression | FunctionParameter;
export interface Binding {
  readonly site: Declaration;
  readonly body: Body;
  readonly name: string;
  readonly type: Value | undefined;
  readonly stores: Step[];
  readonly parameter: number | undefined;
}
export interface Path {
  readonly binding: Binding;
  readonly keys: readonly (number | Binding)[];
}
export interface Test extends Path {
  readonly subject: Step;
  readonly keep: "only" | "without";
}
/** The meeting points surrounding a change, shared by every call of a body. */
export interface Region {
  readonly edges: Step[];
  readonly outer: Region | undefined;
}
export interface Step {
  readonly body: Body;
  readonly id: number;
  readonly node: Node;
  readonly op: Form;
  readonly inputs: Step[];
  readonly before: Step[];
  readonly omission: number | undefined;
  readonly stage: "entry" | "end" | "expression" | "statement" | "parameter" | "join" | "branch";
  expression?: Expression;
  statement?: Statement;
  read?: Binding;
  readAt?: Step;
  region?: Region;
  path?: Path;
  write?: Binding;
  call?: Body;
  button?: Body;
  test?: Test;
  projections?: number;
  side?: "then" | "else";
  excluded?: boolean;
}

export class Body {
  readonly steps: Step[] = [];
  readonly names: Binding[] = [];
  readonly returns: Step[] = [];
  readonly calls: Step[] = [];
  readonly result: Value | undefined;
  work = 0;
  kinds = 0;
  constructor(
    readonly source: Program | FunctionDeclaration | ShowPermanentButtonStatement,
    readonly registration?: Step,
  ) {
    if (source.kind === "functionDeclaration" && source.returnTypeAnnotation)
      this.result = written(source.returnTypeAnnotation);
  }
  get end() {
    return this.steps[this.steps.length - 1]!;
  }
}

function refuse(body: Body, limit: "nesting" | "work"): never {
  while (body.registration) body = body.registration.body;
  const source = body.source;
  if (source.kind === "functionDeclaration")
    throw new TypeAnalysisRefused(limit, 0, source.name.span, "function", body.kinds);
  throw new TypeAnalysisRefused(limit, 0, source.span, "file");
}
class Work {
  total = 0;
  #largest: Body | undefined;
  #finished = false;
  finish() {
    this.#finished = true;
  }
  readonly #max: number;
  constructor(request: TypeAnalysisRequest) {
    let size = 0;
    if (request.options.typeAnalysisWorkLimit === undefined)
      for (const _ of syntaxNodes(request.files[0]!.program)) size++;
    this.#max = request.options.typeAnalysisWorkLimit ?? Math.max(30_000_000, 256 * size);
  }
  charge(body: Body, cost = 1) {
    if (this.#finished) throw new Error("Work after publication");
    this.total += cost;
    while (body.registration) body = body.registration.body;
    body.work += cost;
    if (!this.#largest || this.#largest.work < body.work) this.#largest = body;
    if (this.total > this.#max) refuse(this.#largest, "work");
  }
}

class Scope {
  readonly names = new Map<string, Binding>();
  constructor(readonly parent?: Scope) {}
  find(name: string) {
    const local = this.names.get(name);
    if (local) return local;
    for (let scope = this.parent; scope; scope = scope.parent) {
      const found = scope.names.get(name);
      if (found) return found;
    }
    return undefined;
  }
  add(body: Body, site: Declaration, parameter?: number) {
    const type = site.kind === "forStatement" ? null : site.typeAnnotation;
    const name = site.kind === "forStatement" ? site.variable.name : site.name.name;
    const binding: Binding = {
      site,
      name,
      type: type ? written(type) : undefined,
      stores: [],
      body,
      parameter,
    };
    this.names.set(name, binding);
    body.names.push(binding);
    return binding;
  }
}

function pathOf(step: Step, constants: KnownValues): Path | undefined {
  const keys: (number | Binding)[] = [];
  while (step.node.kind === "indexExpression") {
    const key = step.inputs[1]!;
    const number = constants.known(step.node.index);
    if (typeof number === "number") keys.push(number);
    else if (key.read) keys.push(key.read);
    else return;
    step = step.inputs[0]!;
  }
  if (step.read) return { binding: step.read, keys: keys.reverse() };
}

// This is only the origin of the question. Whether its answer still applies
// is a comparison of the two reaching versions in the dependency table.
function question(condition: Step, truth: boolean): Test | undefined {
  const saved = condition.read?.stores.length === 1 ? condition.read.stores[0] : undefined;
  if (saved?.body === condition.body && saved.op.give === "copy" && saved.inputs[0])
    condition = saved.inputs[0];
  const cmp = condition.node;
  if (cmp.kind !== "binaryExpression" || (cmp.operator !== "==" && cmp.operator !== "!=")) return;
  const subject = condition.inputs.find((s) => s.node.kind !== "nullLiteral");
  const path = subject?.read ? { binding: subject.read, keys: [] } : subject?.path;
  if (path && subject)
    return { ...path, subject, keep: (cmp.operator === "==") === truth ? "only" : "without" };
}

const noAction = form([], NONE, "none");
export class Reach {
  readonly work: Work;
  readonly bodies: Body[] = [];
  readonly functions = new Map<string, Body>();
  readonly variables = new Map<Identifier, Binding>();
  readonly paths = new Map<Statement, readonly boolean[]>();
  readonly known: KnownValues;
  readonly switches: KnownValues;
  constructor(request: TypeAnalysisRequest) {
    if (request.files.length > 1)
      throw new NotTaken(request.files[1]!.program.span, "a second file", 1);
    const program = request.files[0]!.program;
    this.work = new Work(request);
    const start = (id: Identifier) => {
      const site = this.variables.get(id)?.site;
      const writes = request.options.written;
      if (site?.kind === "letStatement" && (site.constant || (writes && !writes.lets.has(site))))
        return site.initializer;
      if (site?.kind === "globalStatement" && writes && !writes.globals.has(site.name.name))
        return site.initial;
      return undefined;
    };
    this.known = new KnownValues(start);
    this.switches = new KnownValues((id) => {
      const value = start(id);
      return value && unwrap(value).kind === "booleanLiteral" ? value : undefined;
    });
    const main = new Body(program);
    const names = new Scope();
    this.bodies.push(main);
    const globals: GlobalStatement[] = [];
    for (const { declaration } of sessionDeclarations([program])) {
      if (declaration.kind !== "globalStatement")
        throw new NotTaken(declaration.span, declaration.kind);
      names.add(main, declaration);
      globals.push(declaration);
    }
    for (const line of program.statements) {
      if (line.kind === "letStatement") names.add(main, line);
      if (line.kind === "functionDeclaration") {
        if (line.global) throw new NotTaken(line.span, "a global function");
        const body = new Body(line);
        this.bodies.push(body);
        this.functions.set(line.name.name, body);
      }
    }
    let first: NotTaken | undefined;
    for (const body of [main, ...this.functions.values()]) {
      try {
        new Builder(this, body).build(
          body === main ? names : new Scope(names),
          body === main ? globals : [],
          0,
        );
      } catch (error) {
        if (!(error instanceof NotTaken)) throw error;
        if (!first || error.span.start.offset < first.span.start.offset) first = error;
      }
    }
    if (first) throw first;
    // All stores, including loop back edges and stores in blocks, are now known.
    for (const body of this.bodies)
      for (const step of body.steps) {
        if (step.node.kind === "indexExpression") {
          const path = pathOf(step, this.switches);
          if (path) step.path = path;
        }
        // A variable used as a receiver is read once its key has run.
        // Compound assignments likewise use the target after the RHS.
        const receiver = step.inputs[0];
        if (
          receiver?.read &&
          (step.node.kind === "indexExpression" ||
            (step.node.kind === "assignmentStatement" && step.node.operator !== "="))
        )
          receiver.readAt = step;
        if (!step.side) continue;
        const test = question(step.before[0]!.inputs[0]!, step.side === "then");
        if (test) step.test = test;
      }
  }
}

class Builder {
  #tail: Step[] = [];
  #omission: number | undefined;
  #region: Region | undefined;
  #enter() {
    this.#region = { outer: this.#region, edges: [] };
  }
  #leave(end: Step) {
    this.#region!.edges.push(end);
    this.#region = this.#region!.outer;
  }
  constructor(
    readonly graph: Reach,
    readonly body: Body,
  ) {}
  #step(node: Node, stage: Step["stage"], inputs: Step[] = [], op = noAction) {
    const { body } = this;
    this.graph.work.charge(body);
    const step: Step = {
      node,
      stage,
      op,
      inputs,
      body,
      before: this.#tail,
      id: body.steps.length,
      omission: this.#omission,
    };
    if (this.#region) step.region = this.#region;
    body.steps.push(step);
    this.#tail = [step];
    return step;
  }

  #values(expressions: readonly Expression[], scope: Scope) {
    const stack: { source: Expression; row?: Form }[] = expressions
      .map((source) => ({ source }))
      .reverse();
    const results: Step[] = [];
    while (stack.length) {
      const task = stack.pop()!;
      const node = unwrap(task.source);
      if (!task.row) {
        task.row = expression(node);
        stack.push(task);
        for (let i = task.row.inputs.length - 1; i >= 0; i--)
          stack.push({ source: task.row.inputs[i]! });
        continue;
      }
      const step = this.#step(
        node,
        "expression",
        results.splice(results.length - task.row.inputs.length),
        task.row,
      );
      step.expression = task.source;
      if (node.kind === "indexExpression") {
        step.projections = (step.inputs[0]!.projections ?? 0) + 1;
        if (step.projections > 1_024)
          throw new TypeAnalysisRefused("read-depth", 0, node.span, "file");
      }
      if (node.kind === "identifier") {
        const binding = scope.find(node.name);
        if (binding) {
          step.read = binding;
          this.graph.variables.set(node, binding);
        }
      }
      if (node.kind === "callExpression" && node.callee.kind === "identifier") {
        const callee = this.graph.functions.get(node.callee.name);
        if (!callee) throw new NotTaken(node.span, "the call of " + node.callee.name);
        step.call = callee;
        this.body.calls.push(step);
      }
      results.push(step);
    }
    return results;
  }
  #store(step: Step, binding: Binding) {
    step.write = binding;
    binding.stores.push(step);
  }

  // A handler adds a level.
  build(scope: Scope, globals: GlobalStatement[], depth: number) {
    const node = this.body.source;
    this.#step(node, "entry");
    if (node.kind === "program") {
      for (const global of globals) this.#instruction(global, scope);
      this.#block(node.statements, scope, depth);
    } else if (node.kind === "functionDeclaration") {
      for (const [index, param] of node.parameters.entries()) {
        const before = this.#tail;
        const inputs = param.defaultValue ? [param.defaultValue] : [];
        if (inputs.length) this.#enter();
        this.#omission = index;
        const values = this.#values(inputs, scope);
        this.#omission = undefined;
        if (inputs.length) this.#tail = [...before, ...this.#tail];
        const parameter = this.#step(param, "parameter", values, form(inputs, "copy", "none"));
        if (inputs.length) this.#leave(parameter);
        this.#store(parameter, scope.add(this.body, param, index));
      }
      this.#block(node.body.statements, scope, depth);
    } else this.#block(node.handler.statements, scope, depth);
    this.#step(node, "end");
  }

  #instruction(node: Statement, scope: Scope) {
    const op = statement(node);
    const step = this.#step(node, "statement", this.#values(op.inputs, scope), op);
    step.statement = node;
    if (node.kind === "letStatement" || node.kind === "globalStatement") {
      const prior = scope.names.get(node.name.name);
      this.#store(step, prior?.site === node ? prior : scope.add(this.body, node));
    }
    if (node.kind === "assignmentStatement" && node.target.kind === "identifier") {
      const binding = scope.find(node.target.name);
      if (!binding) throw new NotTaken(node.target.span, "assignment to " + node.target.name);
      this.#store(step, binding);
    }
    if (node.kind === "returnStatement") {
      if (this.body.registration) throw new NotTaken(node.span, "return from a button");
      this.body.returns.push(step);
    }
    if (node.kind === "exitStatement" || node.kind === "returnStatement")
      this.#step(node, "join").excluded = true;
    return step;
  }

  #branch(step: Step, truth: boolean) {
    const node = step.statement!;
    let ways = this.graph.paths.get(node);
    if (!ways) {
      ways = alternatives(node, this.graph.switches);
      this.graph.paths.set(node, ways);
    }
    this.#tail = [step];
    const branch = this.#step(node, "branch");
    branch.side = truth ? "then" : "else";
    branch.excluded = !ways[truth ? 0 : 1];
    this.#region!.edges.push(branch);
    return branch;
  }

  // An else-if chain is one level.
  #conditional(node: Extract<Statement, { kind: "ifStatement" }>, scope: Scope, depth: number) {
    this.#enter();
    const ends: Step[] = [];
    for (;;) {
      const step = this.#instruction(node, scope);
      this.#branch(step, true);
      this.#block(node.thenBlock.statements, new Scope(scope), depth);
      ends.push(...this.#tail);
      this.#branch(step, false);
      if (node.elseBlock?.kind === "ifStatement") {
        node = node.elseBlock;
        continue;
      }
      if (node.elseBlock) this.#block(node.elseBlock.statements, new Scope(scope), depth);
      this.#tail = [...ends, ...this.#tail];
      this.#leave(this.#step(node, "join"));
      return;
    }
  }

  // The count or iterable runs once.
  #loop(
    node: Extract<Statement, { kind: "whileStatement" | "repeatStatement" | "forStatement" }>,
    scope: Scope,
    depth: number,
  ) {
    this.#enter();
    const head = node.kind === "whileStatement" ? this.#step(node, "join") : undefined;
    if (head) this.#region!.edges.push(head);
    const step = this.#instruction(node, scope);
    const first = this.#branch(step, true);
    const body = new Scope(scope);
    if (node.kind === "forStatement") this.#store(first, body.add(this.body, node));
    this.#block(node.body.statements, body, depth);
    const ends = this.#tail;
    (head ?? first).before.push(...ends);
    const other = this.#branch(step, false);
    if (!head) {
      this.#tail.push(...ends);
      this.#leave(this.#step(node, "join"));
    } else this.#region = other.region!.outer;
  }

  // Siblings and expressions use loops.
  #block(lines: readonly Statement[], scope: Scope, depth: number) {
    if (depth > 256) refuse(this.body, "nesting");
    for (const node of lines) {
      switch (node.kind) {
        case "functionDeclaration":
        case "globalStatement":
          break;
        case "ifStatement":
          this.#conditional(node, scope, depth + 1);
          break;
        case "whileStatement":
        case "forStatement":
        case "repeatStatement":
          this.#loop(node, scope, depth + 1);
          break;
        case "showPermanentButtonStatement": {
          const registration = this.#instruction(node, scope);
          const child = new Body(node, registration);
          registration.button = child;
          this.graph.bodies.push(child);
          new Builder(this.graph, child).build(new Scope(scope), [], depth + 1);
          break;
        }
        default:
          this.#instruction(node, scope);
      }
    }
  }
}

export const reach = (request: TypeAnalysisRequest) => new Reach(request);
