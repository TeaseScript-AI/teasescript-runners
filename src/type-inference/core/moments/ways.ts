import type { Expression } from "../../../ast.js";
import { compileChild, type CompileTask, runCompileTask } from "../../../compile-continuation.js";
import { unwrap } from "../../../expression-children.js";
import { typeTerm } from "../../collector.js";
import type { FunctionId, PlaceId } from "../../graph.js";
import { conditionShape } from "../../narrowing-shapes.js";
import type { DefinitionIndex } from "../definitions.js";
import type { FlowNode, FunctionRegion } from "../flow-graph.js";
import { stopsOf } from "../flow-graph/stops.js";
import { NULL } from "../narrowing/kind-bits.js";
import { type CoreProgram, placeAt } from "../program.js";
import { propertyStep } from "../projection-steps.js";
import { Retained } from "../retained/retained.js";
import { pathOf } from "./paths.js";
import { typeValue } from "./types.js";
import {
  EITHER,
  LIST,
  SUMMED,
  UNMET,
  type Value,
} from "./values.js";
import type { Found } from "./walk.js";

/*
 * TRIAL (`pj-switch`). Who comes where: the ways through a function's body for one kind of call. A way is closed only by a
 * condition that what this call brings surely fails, asked where the condition stands: so a parameter that has no value
 * yet, one that the body changed, or a condition that hangs on anything else closes none.
 *
 * `comes` says of a node that such a call may come there. `surely` says that it does whatever happens: no way leads around
 * the node to an end of the call or to something that may leave it, be it an `exit` or `goto` in a function that is called
 * on the way, or in a block that may run where the script waits (V30 §§11, 27).
 */

/** What an expression gives where it stands, in the call that is asked about. */
export type Reads = (value: PlaceId) => CompileTask<Value | undefined>;

type Condition =
  | { readonly kind: "test"; readonly tested: PlaceId; readonly type: Value; readonly negated: boolean }
  | { readonly kind: "not"; readonly operand: Condition }
  | { readonly kind: "and" | "or"; readonly left: Condition; readonly right: Condition }
  | { readonly kind: "literal"; readonly truth: boolean }
  | { readonly kind: "other" };
const OTHER: Condition = { kind: "other" };

/**
 * A node at which a condition ends, on whose value the ways part; or one where the block of a `case` or `default` begins,
 * with what has to hold for it.
 */
interface Branch {
  readonly node: FlowNode;
  readonly condition: Condition;
  /** The parameters of its function on which it hangs. */
  readonly parameters: ReadonlySet<PlaceId>;
}

interface Body {
  readonly region: FunctionRegion;
  /** All nodes to which a way leads, in the blocks that it sets too. */
  readonly nodes: ReadonlySet<FlowNode>;
  /** The branches that hang on a parameter. */
  readonly byCall: readonly Branch[];
  readonly others: readonly Branch[];
  /** The answers for its calls, by which of its branches they close: most calls go alike. */
  readonly passes: Map<string, Pass>;
}

export class Ways {
  readonly #bodies = Retained.map<FunctionId, Body | null>("Ways.bodies");
  readonly #conditions = new Map<Expression, Condition>();

  public constructor(
    private readonly program: CoreProgram,
    private readonly definitions: DefinitionIndex,
    private readonly found: Found,
    /** The parameters of which a value is an unchanged copy, or holds one. */
    private readonly copied: (value: PlaceId) => ReadonlySet<PlaceId>,
  ) {}

  /** The ways of a call of `fn` in which the expressions of its body give what `reads` says; `null` without a body. */
  public *of(fn: FunctionId, reads: Reads): CompileTask<Pass | null> {
    const body = this.#bodyOf(fn);
    if (body === null) return null;
    const known = new Map<Condition, boolean | null>();
    const only = Retained.map<FlowNode, boolean>("Pass.only");
    let key = "";
    for (const { node, condition } of body.byCall) {
      const truth = yield* compileChild(this.#truth(condition, reads, known));
      if (truth !== null) only.set(node, truth);
      key += truth === null ? "?" : truth ? "+" : "-";
    }
    let pass = body.passes.get(key);
    if (pass === undefined) body.passes.set(key, (pass = new Pass(this.program, body, only)));
    return pass;
  }

  /** What the conditions of a body that hang on no parameter are, in every call. */
  public always(body: Body): ReadonlyMap<FlowNode, boolean> {
    let made = this.#always.get(body);
    if (made === undefined) {
      const own = new Map<FlowNode, boolean>();
      const known = new Map<Condition, boolean | null>();
      const { seen } = this.found;
      const reads = function* (value: PlaceId): CompileTask<Value | undefined> {
        return seen.get(value);
      };
      for (const { node, condition } of body.others) {
        const truth = runCompileTask(this.#truth(condition, reads, known));
        if (truth !== null) own.set(node, truth);
      }
      this.#always.set(body, (made = own));
    }
    return made;
  }
  readonly #always = new Map<Body, ReadonlyMap<FlowNode, boolean>>();

  readonly #tested = new Map<FlowNode, ReadonlySet<PlaceId>>();

  /** The parameters on which it hangs whether a call comes to a node: those of each condition with one outcome that leads there. */
  public testedBefore(node: FlowNode): ReadonlySet<PlaceId> {
    const { flow, dom, work } = this.program;
    const chain: FlowNode[] = [];
    let made: ReadonlySet<PlaceId> | undefined;
    for (let at: FlowNode | null = node; at !== null; at = dom.idom(at)) {
      made = this.#tested.get(at);
      if (made !== undefined) break;
      work.charge("momentSteps");
      chain.push(at);
      if (at.kind === "function-entry") break;
    }
    made ??= NONE;
    for (let next = chain.pop(); next !== undefined; next = chain.pop()) {
      const at = next;
      const from = at.kind === "function-entry" ? null : dom.idom(at);
      let condition = this.#cases.get(at);
      if (condition === undefined && from !== null && flow.outcomeOf(from, at) !== null) {
        const isOnly = flow.predecessors(at).every(
          (each) => each === from || dom.dominates(at, each) || flow.isDeadEdge(each, at),
        );
        if (isOnly) condition = this.#conditionAt(from);
      }
      const own = condition === undefined ? NONE : this.#parametersOf(condition);
      if ([...own].some((each) => !made!.has(each))) made = new Set([...made, ...own]);
      this.#tested.set(at, made);
    }
    return made;
  }

  // The bodies

  #bodyOf(fn: FunctionId): Body | null {
    let body = this.#bodies.get(fn);
    if (body === undefined) this.#bodies.set(fn, (body = this.#makeBody(fn)));
    return body;
  }

  #makeBody(fn: FunctionId): Body | null {
    const { program } = this;
    const { flow } = program;
    const region = program.functionRegion(fn);
    if (region === undefined) return null;
    const own = new Set(program.functionOf(fn).parameters);
    const nodes = Retained.set<FlowNode>("Ways.nodes", [region.entry]);
    const byCall: Branch[] = [];
    const others: Branch[] = [];
    // (a set gives what is added while it is gone through)
    for (const node of nodes) {
      program.work.charge("momentSteps");
      let condition = this.#cases.get(node);
      for (const next of flow.successors(node)) {
        if (flow.isDeadEdge(node, next)) continue;
        if (flow.outcomeOf(node, next) !== null) condition ??= this.#conditionAt(node);
        if (next.region === node.region || next.kind === "handler-entry") nodes.add(next);
      }
      if (condition === undefined || condition === OTHER) continue;
      const parameters = Retained.set(
        "Ways.parameters",
        [...this.#parametersOf(condition)].filter((each) => own.has(each)),
      );
      (parameters.size > 0 ? byCall : others).push({ node, condition, parameters });
    }
    return { region, nodes, byCall, others, passes: Retained.map("Ways.passes") };
  }

  // The conditions

  #placed: ReadonlyMap<FlowNode, Condition> | undefined;
  /** What has to hold where the block of a `case` or `default` begins: its own test, and that those before it failed. */
  get #cases(): ReadonlyMap<FlowNode, Condition> {
    if (this.#placed !== undefined) return this.#placed;
    const { program } = this;
    const { values } = this.found;
    const placed = new Map<FlowNode, Condition>();
    for (const { condition: subject, file, cases, branches } of program.flow.switchUses) {
      const tested = placeAt(program, file, unwrap(subject).span);
      let before: Condition = { kind: "literal", truth: true };
      for (const [at, node] of branches.entries()) {
        program.work.charge("momentSteps");
        const own = cases?.[at];
        const [only, ...more] = own?.values ?? [];
        const type =
          own?.typeTest != null
            ? typeValue(values, typeTerm(own.typeTest.type))
            : more.length === 0 && only !== undefined && unwrap(only).kind === "nullLiteral"
              ? values.of(NULL)
              : null;
        const test: Condition =
          own === undefined
            ? { kind: "literal", truth: true }
            : this.#testOf(tested, type, own.typeTest?.negated === true);
        placed.set(node, { kind: "and", left: before, right: test });
        before = { kind: "and", left: before, right: { kind: "not", operand: test } };
      }
    }
    return (this.#placed = placed);
  }

  #testOf(tested: PlaceId | undefined, type: Value | null, negated: boolean): Condition {
    const isKnown = tested !== undefined && type !== null && type.known;
    return isKnown ? { kind: "test", tested, type, negated } : OTHER;
  }

  #conditionAt(node: FlowNode): Condition {
    return node.expression === undefined ? OTHER : runCompileTask(this.#conditionOf(node.expression, node));
  }

  *#conditionOf(expression: Expression, node: FlowNode): CompileTask<Condition> {
    const own = unwrap(expression);
    const known = this.#conditions.get(own);
    if (known !== undefined) return known;
    this.program.work.charge("momentSteps");
    // (one that comes round to itself says nothing)
    this.#conditions.set(own, OTHER);
    const made = yield* this.#shapeOf(own, node);
    this.#conditions.set(own, made);
    return made;
  }

  *#shapeOf(own: Expression, node: FlowNode): CompileTask<Condition> {
    const shape = conditionShape(own);
    const { values } = this.found;
    switch (shape.kind) {
      case "literal":
        return { kind: "literal", truth: shape.node.value };
      case "not": {
        const operand = yield* compileChild(this.#conditionOf(shape.operand, node));
        return operand === OTHER ? OTHER : { kind: "not", operand };
      }
      case "and":
      case "or": {
        const left = yield* compileChild(this.#conditionOf(shape.left, node));
        const right = yield* compileChild(this.#conditionOf(shape.right, node));
        return left === OTHER && right === OTHER ? OTHER : { kind: shape.kind, left, right };
      }
      case "null":
      case "type":
        return this.#testOf(
          placeAt(this.program, node.file, unwrap(shape.tested).span),
          shape.kind === "null" ? values.of(NULL) : typeValue(values, typeTerm(shape.node.type)),
          shape.negated,
        );
      default: {
        const kept = this.#keptIn(placeAt(this.program, node.file, own.span), node);
        return kept === null ? OTHER : yield* compileChild(this.#conditionOf(kept.expression!, kept));
      }
    }
  }

  /** The condition whose answer a variable or a property holds that gets its one value where it is declared. */
  #keptIn(value: PlaceId | undefined, node: FlowNode): FlowNode | null {
    const { program, definitions } = this;
    const read = value === undefined ? null : pathOf(program, value);
    if (read === null || program.writes.has(read.root)) return null;
    const store = definitions.declOf.get(read.root);
    if (store?.how !== "initializer" || store.node.region !== node.region) return null;
    let at = store.value;
    for (const step of read.path) {
      const type = at === undefined ? undefined : program.hasOf.get(at)?.[0]?.type;
      const part =
        type?.kind === "object" ? type.properties?.find(({ name }) => propertyStep(name) === step)?.type : undefined;
      const [only, ...more] = part?.kind === "ref" ? (definitions.cellDefs.get(part.place) ?? []) : [];
      at = more.length > 0 ? undefined : only?.value;
    }
    const site = at === undefined ? null : program.place(at).site;
    const made = site === null ? null : program.exprAt(site);
    return made?.expression === undefined ? null : made;
  }

  readonly #hanging = new Map<Condition, ReadonlySet<PlaceId>>();

  #parametersOf(condition: Condition): ReadonlySet<PlaceId> {
    let made = this.#hanging.get(condition);
    if (made !== undefined) return made;
    const all = new Set<PlaceId>();
    const pending = [condition];
    for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
      this.program.work.charge("momentSteps");
      if (next.kind === "test") for (const each of this.copied(next.tested)) all.add(each);
      else if (next.kind === "not") pending.push(next.operand);
      else if (next.kind === "and" || next.kind === "or") pending.push(next.left, next.right);
    }
    this.#hanging.set(condition, (made = all));
    return made;
  }

  /** What a condition surely gives; `null` where that is not certain. */
  *#truth(
    condition: Condition,
    reads: Reads,
    known: Map<Condition, boolean | null>,
  ): CompileTask<boolean | null> {
    const before = known.get(condition);
    if (before !== undefined) return before;
    this.program.work.charge("momentSteps");
    let made: boolean | null = null;
    switch (condition.kind) {
      case "literal":
        made = condition.truth;
        break;
      case "not": {
        const operand = yield* compileChild(this.#truth(condition.operand, reads, known));
        made = operand === null ? null : !operand;
        break;
      }
      case "and":
      case "or": {
        // (the one value of a side that says it for both)
        const says = condition.kind === "or";
        const left = yield* compileChild(this.#truth(condition.left, reads, known));
        const right = left === says ? says : yield* compileChild(this.#truth(condition.right, reads, known));
        made = left === says || right === says ? says : left === null || right === null ? null : !says;
        break;
      }
      case "test":
        made = this.#holds(condition, yield* reads(condition.tested));
        break;
      case "other":
        break;
    }
    known.set(condition, made);
    return made;
  }

  #holds({ type, negated }: Extract<Condition, { kind: "test" }>, value: Value | undefined): boolean | null {
    const { values } = this.found;
    if (value === undefined || !value.known || value.kinds === 0) return null;
    if ((value.marks & (SUMMED | UNMET | EITHER)) !== 0) return null;
    if (values.failing(value, type) === values.nothing) return !negated;
    return this.#misses(value, type) ? negated : null;
  }

  /** Whether no value that `value` may be is of a type: another kind, or a list with an element that is none of it. */
  // DEPTH: `DEEPEST`: each call compares one level down
  #misses(value: Value, type: Value): boolean {
    // (a collection written without an element type says nothing of its elements)
    if (!value.known || !type.known || (value.marks & (SUMMED | UNMET | EITHER)) !== 0) return false;
    if ((value.kinds & type.kinds) === 0) return value.kinds !== 0;
    const { element, length, kinds } = value;
    // (what may be empty, or of another kind, passes)
    if (kinds !== LIST || length === null || length === 0 || element === null || type.element === null) return false;
    return this.#misses(element, type.element);
  }

  // What may leave

  #leaving: Leaving | undefined;
  public get leaving(): Leaving {
    return (this.#leaving ??= new Leaving(this.program));
  }
}
const NONE: ReadonlySet<PlaceId> = new Set();

/** The ways through one body where some of its conditions have one outcome. */
export class Pass {
  #reached: ReadonlySet<FlowNode> | undefined;
  readonly #certain = Retained.map<FlowNode, boolean>("Pass.certain");

  public constructor(
    private readonly program: CoreProgram,
    private readonly body: Body,
    /** The one outcome of each condition that surely has one in this call. */
    public readonly only: ReadonlyMap<FlowNode, boolean>,
  ) {
    Retained.owner(this, "Pass", (pass) => ({ reached: pass.#reached }));
  }

  /** Whether such a call may come to a node; also of one to which no call does. */
  public comes(node: FlowNode): boolean {
    if (this.only.size === 0 || !this.body.nodes.has(node)) return true;
    this.#reached ??= Retained.held(this, this.#from(this.body.region.entry));
    return this.#reached.has(node);
  }

  #from(entry: FlowNode): ReadonlySet<FlowNode> {
    const reached = Retained.set("Pass.reached", [entry]);
    // (a set gives what is added while it is gone through)
    for (const node of reached)
      for (const next of this.#next(node, this.only))
        if (next.region === node.region || next.kind === "handler-entry") reached.add(next);
    return reached;
  }

  /** Where the ways go on from a node, by the conditions that have one outcome. */
  #next(node: FlowNode, only: ReadonlyMap<FlowNode, boolean>): readonly FlowNode[] {
    const { flow, work } = this.program;
    work.charge("momentSteps");
    const own = only.get(node);
    return flow.successors(node).filter((next) => {
      // (where a `case` begins, the condition is of the way into it)
      if (flow.isDeadEdge(node, next) || (next.kind === "branch" && only.get(next) === false)) return false;
      const outcome = own === undefined ? null : flow.outcomeOf(node, next);
      return outcome === null || outcome === own;
    });
  }

  /** Whether each such call comes to a node of the body, whatever happens before it. */
  public surely(node: FlowNode, ways: Ways): boolean {
    if (node.region !== this.body.region.id || !this.body.nodes.has(node) || !this.comes(node)) return false;
    let made = this.#certain.get(node);
    if (made === undefined) this.#certain.set(node, (made = !this.#leadsAround(node, ways)));
    return made;
  }

  #leadsAround(node: FlowNode, ways: Ways): boolean {
    const { flow } = this.program;
    const { leaving } = ways;
    const only = new Map([...ways.always(this.body), ...this.only]);
    const met = new Set([this.body.region.entry]);
    for (const at of met) {
      if (at === node) continue;
      if (leaving.at(at)) return true;
      for (const next of this.#next(at, only))
        // (a way that a switch's written value closes is taken by no play: ADR 0021 rule 1.11)
        if (next.region === at.region && !flow.isListedOut(at, next)) met.add(next);
    }
    return false;
  }
}

/** Where a call may end other than by coming to its own end, and where it comes to that. */
class Leaving {
  /** The regions from which the script may end or go elsewhere for good. */
  readonly #regions = new Set<number>();
  readonly #callees = new Map<FlowNode, readonly number[]>();
  /** Where a block may run that may do so; `null` where none may. */
  readonly #stops: ReturnType<typeof stopsOf> | null = null;

  public constructor(private readonly program: CoreProgram) {
    const { flow, work } = program;
    work.charge("momentSteps", flow.nodes.length + flow.sites.length);
    const callers = new Map<number, number[]>();
    for (const { callIn, callees } of flow.sites) {
      this.#callees.set(callIn, callees.map(({ id }) => id));
      for (const { id } of callees) callers.set(id, [...(callers.get(id) ?? []), callIn.region]);
    }
    const close = (): void => {
      // (a set gives what is added while it is gone through)
      for (const region of this.#regions) for (const caller of callers.get(region) ?? []) this.#regions.add(caller);
    };
    for (const node of flow.nodes) if (!node.dead && node.region >= 0 && this.#isEnd(node)) this.#regions.add(node.region);
    close();
    const isLeft = flow.regions.some(
      ({ id, kind, entry }) => kind === "handler" && entry.mayRun && this.#regions.has(id),
    );
    if (!isLeft) return;
    this.#stops = stopsOf(flow);
    for (const node of this.#stops.keys()) if (!node.dead && node.region >= 0) this.#regions.add(node.region);
    close();
  }

  /** Whether a node ends its region without being the region's end. */
  #isEnd(node: FlowNode): boolean {
    const { flow } = this.program;
    if (flow.regions[node.region]!.exit === node) return false;
    return !flow.successors(node).some((next) => next.region === node.region && !flow.isDeadEdge(node, next));
  }

  public at(node: FlowNode): boolean {
    const { flow } = this.program;
    return (
      flow.regions[node.region]!.exit === node ||
      this.#stops?.has(node) === true ||
      this.#callees.get(node)?.some((region) => this.#regions.has(region)) === true ||
      this.#isEnd(node)
    );
  }
}
