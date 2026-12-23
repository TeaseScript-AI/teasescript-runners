import type { Expression, TypeAnnotation } from "../../../ast.js";
import { dictMethod } from "../../../dict-operations.js";
import { unwrap } from "../../../expression-children.js";
import { listMethod } from "../../../list-methods.js";
import { typeTerm } from "../../collector.js";
import type { PlaceId } from "../../graph.js";
import type { Definition, DefinitionIndex } from "../definitions.js";
import type { Callable, CallSite as FlowSite, FlowNode, Jump } from "../flow-graph/model.js";
import { type Stop, stopsOf } from "../flow-graph/stops.js";
import type { CallSite } from "../invocations/call-site.js";
import { NULL } from "../narrowing/kind-bits.js";
import { type CoreProgram, placeAt } from "../program.js";
import { propertyStep } from "../projection-steps.js";
import type { Tree } from "./maps.js";
import type { Step } from "./steps.js";
import { typeValue } from "./types.js";
import type { Value, Values } from "./values.js";

/*
 * What stands at each node of a script, for the walk to ask: the values read there, the changes made, the tests decided,
 * the calls; and what each callable and the blocks name and write. Made once, from the program and its definitions.
 */

/** A variable, or a part of one by its steps. */
export interface Path {
  readonly root: PlaceId;
  readonly steps: readonly Step[];
}

/** What a node does to a path. */
export interface Change extends Path {
  /** `give`: a return, or a default its call leaves in place. */
  readonly does: "put" | "give" | "add" | "addAll" | "clear" | "unplace" | "null" | "text";
  readonly value?: PlaceId;
}

/** A test of a path for a type, `null` among them. */
export interface Test extends Path {
  readonly type: Value;
  readonly negated: boolean;
  /** Which element it tests a key says when the script runs: it shows nothing of the others. */
  readonly keyed: boolean;
}

/** A call or a transfer that enters `callees`; `call` binds the arguments of a function's. */
export interface Entering {
  readonly site: FlowSite;
  readonly call: CallSite | null;
}

type Names = Tree<Value> | null;

/** What a callable's code may touch, its calls' code included. */
export interface Reach {
  /** The variables it names. */
  readonly names: Names;
  /** The variables it may change that its caller sees. */
  readonly writes: Names;
  readonly stops: boolean;
}

interface Growing {
  names: Names;
  writes: Names;
  stops: boolean;
}

export class Script {
  readonly #valuesAt = new Map<FlowNode, PlaceId[]>();
  readonly #stopsAt: ReturnType<typeof stopsOf>;
  readonly #nodeOf = new Map<PlaceId, FlowNode>();
  readonly #changesAt = new Map<FlowNode, Change[]>();
  /** The variables that something in the script gives a value. */
  readonly defined = new Set<PlaceId>();
  readonly #testsAt = new Map<FlowNode, Test>();
  /** The elements a test names by a key, as the source writes them. */
  readonly #keyed = new Set<string>();
  readonly #enteringAt = new Map<FlowNode, Entering>();
  readonly #returningAt = new Map<FlowNode, Entering>();
  readonly #jumpAt = new Map<FlowNode, Jump>();
  readonly #reach = new Map<Callable, Growing>();
  readonly #declared = new Map<Callable, Names>();
  readonly #relayed = new Map<PlaceId, readonly PlaceId[]>();
  /** How many nodes up to each one run code that may change what was read before it. */
  readonly #changesBefore: Uint32Array;
  readonly #rank = new Map<Callable, number>();
  /** The host's variables that a test names. */
  hosts: Names = null;
  /**
   * The variables that code a block may run names, and changes; and those a call makes anew, of which a block set in an
   * earlier call has its own.
   */
  blockNames: Names = null;
  kept: Names = null;
  blockWrites: Names = null;

  public constructor(
    readonly program: CoreProgram,
    private readonly definitions: DefinitionIndex,
    private readonly values: Values,
  ) {
    this.#changesBefore = new Uint32Array(program.flow.nodes.length + 1);
    this.#stopsAt = stopsOf(program.flow);
    this.#placeValues();
    this.#placeChanges();
    this.#placeCalls();
    this.#placeTests();
    this.#placeRelays();
    this.#countChanges();
    this.#own();
    this.#close();
  }

  /** The values whose expressions stand at a node, an owner before its part. */
  public valuesAt(node: FlowNode): readonly PlaceId[] {
    return this.#valuesAt.get(node) ?? [];
  }

  /** The node a value is read at, `undefined` for one no node stands for. */
  public nodeOf(value: PlaceId): FlowNode | undefined {
    return this.#nodeOf.get(value);
  }

  /** What a node changes, after the values that stand at it. */
  public changesAt(node: FlowNode): readonly Change[] {
    return this.#changesAt.get(node) ?? [];
  }

  public testAt(node: FlowNode): Test | undefined {
    return this.#testsAt.get(node);
  }

  public enteringAt(node: FlowNode): Entering | undefined {
    return this.#enteringAt.get(node);
  }

  public returningAt(node: FlowNode): Entering | undefined {
    return this.#returningAt.get(node);
  }

  public jumpAt(node: FlowNode): Jump | undefined {
    return this.#jumpAt.get(node);
  }

  public reachOf(callable: Callable): Reach {
    return this.#reach.get(callable)!;
  }

  /** The variables that each run of a callable has of its own. */
  public declaredIn(callable: Callable): Names {
    return this.#declared.get(callable) ?? null;
  }

  /** The parameters and results of the identity functions whose calls the program's view reads as `value`. */
  public relayedBy(value: PlaceId): readonly PlaceId[] {
    return this.#relayed.get(value) ?? [];
  }

  /** A callable's place in an order that puts callees first, for the walk to settle a call before it goes on. */
  public rankOf(callable: Callable | null): number {
    return callable === null ? this.#rank.size : this.#rank.get(callable)!;
  }

  /** Whether code that may change a variable runs after `from` and before `to`, in the order the source evaluates. */
  public changedBetween(from: FlowNode, to: FlowNode): boolean {
    return this.#changesBefore[to.id]! > this.#changesBefore[from.id + 1]!;
  }

  /** Whether a test names the element at `value` by the same key, so that what it showed is not followed. */
  public testedByKey(value: PlaceId): boolean {
    if (this.#keyed.size === 0) return false;
    const { site } = this.program.places[value]!;
    return site !== null && this.#keyed.has(this.program.textAt(site));
  }

  /** The variable a value is read from or stored in, with the steps to it; `null` for a part of no variable. */
  public pathOf(value: PlaceId): Path {
    const { program } = this;
    const steps: Step[] = [];
    let at = value;
    for (let step = program.projOf.get(at); step !== undefined; step = program.projOf.get(at)) {
      program.work.charge("momentSteps");
      steps.push(this.stepOf(at));
      at = step.owner;
    }
    return { root: program.occurrenceOf.get(at) ?? at, steps: steps.reverse() };
  }

  public stepOf(value: PlaceId): Step {
    const { op, stored } = this.program.projOf.get(value)!.step;
    return { op, name: stored, position: op === "index" ? this.#position(value) : -1 };
  }

  /** The position an index names by a literal, else -1. */
  #position(step: PlaceId): number {
    const index = this.program.indexOf.get(step);
    const site = index === undefined ? null : this.program.places[index]!.site;
    return site === null ? -1 : literalPosition(this.program.syntaxAt(site));
  }

  // Where things stand

  #placeValues(): void {
    const { program } = this;
    program.work.charge("momentSteps", program.places.length);
    for (const { id, site, kind } of program.places) {
      if (site === null || (kind.kind !== "value" && !program.projOf.has(id))) continue;
      const node = program.occNode.has(id) ? program.occNode.get(id) : program.exprAt(site);
      if (node !== null && node !== undefined) this.#placeValue(id, node);
    }
  }

  #placeValue(value: PlaceId, node: FlowNode): void {
    append(this.#valuesAt, node, value);
    this.#nodeOf.set(value, node);
  }

  #placeChanges(): void {
    const { program, definitions } = this;
    for (const c of program.constraints) {
      if (c.kind !== "operation" || c.contract.family !== "method" || c.receiver === null) continue;
      const { name } = c.contract;
      const does = (listMethod(name) ?? dictMethod(name))?.changes;
      if (does === undefined || does === "adds") continue;
      const node = program.exprAt(c.site);
      const change = {
        ...this.pathOf(c.receiver),
        does: does === "clears" ? "clear" : "unplace",
      } as const;
      if (node !== null) append(this.#changesAt, node, change);
    }
    for (const defs of definitions.byKey.values())
      for (const d of defs) {
        program.work.charge("momentSteps");
        this.defined.add(d.place);
        const change = this.#changeOf(d);
        this.#placeMade(d);
        if (change !== null) append(this.#changesAt, d.node, change);
      }
  }

  /** Places what a store makes itself where it does: a loop its variable's value, a `+=` its result. */
  #placeMade({ how, value, into, node }: Definition): void {
    if (value === undefined || (how !== "loop variable" && how !== "compound")) return;
    // (a `+=` reads the part it changes before the value it adds, and a variable at a node of its own)
    if (how === "compound" && into !== undefined && this.program.projOf.has(into))
      this.#placeValue(into, node.prepared ?? node);
    this.#placeValue(value, node);
  }

  #changeOf(d: Definition): Change | null {
    const variable = { root: d.place, steps: [] };
    if (d.kind === "const")
      return d.how === "parameter"
        ? null
        : { ...variable, does: d.how === "no-value" ? "null" : "text" };
    // (an argument is given at its call, and a removal is placed with its receiver)
    if (d.value === undefined || d.how === "argument") return null;
    if (d.into === undefined) return { ...variable, does: "give", value: d.value };
    const { steps } = this.pathOf(d.into);
    if (d.kind !== "add") return { root: d.place, steps, does: "put", value: d.value };
    const does = d.how === "elements" ? "addAll" : "add";
    return { root: d.place, steps: steps.slice(0, -1), does, value: d.value };
  }

  #placeCalls(): void {
    const { program } = this;
    const calls = new Map<FlowNode, CallSite>();
    for (const call of program.callSites.values())
      if (call.node !== null) calls.set(call.node, call);
    program.work.charge("momentSteps", program.flow.sites.length + program.flow.jumps.length);
    for (const site of program.flow.sites) {
      const entering = { site, call: calls.get(site.callOut) ?? null };
      this.#enteringAt.set(site.callIn, entering);
      this.#returningAt.set(site.callOut, entering);
    }
    for (const jump of program.flow.jumps) this.#jumpAt.set(jump.node, jump);
  }

  #placeTests(): void {
    const { program, values } = this;
    const { flow } = program;
    const ofNull = values.of(NULL);
    for (const node of flow.nodes) {
      const test = flow.testAt(node);
      if (test === null || !node.mayRun) continue;
      const type = test.kind === "null" ? ofNull : this.#asked(test.node.type);
      this.#test(node, node, test.tested, type, test.negated);
    }
    for (const { condition, file, cases, branches } of flow.switchUses) {
      const subject = placeAt(program, file, condition.span);
      const from = subject === undefined ? undefined : this.#nodeOf.get(subject);
      for (const [at, { typeTest }] of (cases ?? []).entries())
        if (typeTest !== null && from !== undefined && branches[at]!.mayRun)
          this.#test(
            branches[at]!,
            from,
            program.identity.sourceOf(condition),
            this.#asked(typeTest.type),
            typeTest.negated,
          );
    }
  }

  #asked(type: TypeAnnotation): Value {
    return typeValue(this.values, typeTerm(type));
  }

  /** The test at `node` of `tested`, which was read at `from`, where it is a path. */
  #test(node: FlowNode, from: FlowNode, tested: Expression, type: Value, negated: boolean): void {
    const { program } = this;
    const steps: Step[] = [];
    let keyed = false;
    // (as its author wrote it: a test of a call's result shows nothing of what the call was given)
    for (let at = tested; ;) {
      program.work.charge("momentSteps");
      if (at.kind === "parenthesizedExpression") at = at.expression;
      else if (at.kind === "propertyAccessExpression") {
        const place = placeAt(program, node.file, at.span);
        steps.push(
          place !== undefined && program.projOf.has(place)
            ? this.stepOf(place)
            : { op: "property", name: propertyStep(at.property.name), position: -1 },
        );
        at = at.object;
      } else if (at.kind === "indexExpression") {
        const position = literalPosition(at.index);
        steps.push({ op: "index", name: "element", position });
        keyed ||= position < 0;
        at = at.object;
      } else {
        const place = at.kind === "identifier" ? placeAt(program, node.file, at.span) : undefined;
        const root = place === undefined ? undefined : program.occurrenceOf.get(place);
        if (root === undefined) return;
        if (keyed) this.#keyed.add(textOf(program, node.file, tested));
        if (program.isHost(root))
          this.hosts = this.values.trees.set(this.hosts, root, this.values.nothing);
        this.#testsAt.set(node, { root, steps: steps.reverse(), type, negated, keyed });
        if (node !== from) this.#switched.push([node, from]);
        return;
      }
    }
  }

  /** Each test of a `switch`'s branch, with where its subject was read. */
  readonly #switched: (readonly [FlowNode, FlowNode])[] = [];

  #placeRelays(): void {
    const { program } = this;
    if (program.identity.calls === 0) return;
    const places = new Map<string, readonly PlaceId[]>();
    for (const { name, site, global, parameters, result } of program.functions) {
      if (global && !places.has(name)) places.set(name, [...parameters, result]);
      places.set(`${site.file}:${name}`, [...parameters, result]);
    }
    for (const { expression, file } of program.flow.nodes) {
      program.work.charge("momentSteps");
      if (expression?.kind !== "parenthesizedExpression") continue;
      const call = program.identity.sourceOf(expression);
      if (call.kind !== "callExpression" || call.callee.kind !== "identifier") continue;
      const { name } = call.callee;
      const relays = places.get(`${file}:${name}`) ?? places.get(name);
      const value = placeAt(program, file, unwrap(expression).span);
      if (value !== undefined && relays !== undefined)
        this.#relayed.set(value, [...this.relayedBy(value), ...relays]);
    }
  }

  #countChanges(): void {
    const { nodes } = this.program.flow;
    for (const [at, node] of nodes.entries()) {
      const changes =
        this.#enteringAt.has(node) ||
        this.#stopsAt.has(node) ||
        (node.kind === "expression" && this.#changesAt.has(node));
      this.#changesBefore[at + 1] = this.#changesBefore[at]! + (changes ? 1 : 0);
    }
    // (what ran between a subject and its case may have changed the subject)
    for (const [node, from] of this.#switched)
      if (this.changedBetween(from, node)) this.#testsAt.delete(node);
  }

  // What code reaches

  /** What each callable's own code, and the blocks' code, names, changes and waits for. */
  #own(): void {
    const { program, definitions } = this;
    const { flow } = program;
    const places = [...definitions.declOf.keys(), ...parametersOf(program)];
    const declared = new Map<Callable, PlaceId[]>();
    for (const place of places) {
      const callable = definitions.declaringCallable(place);
      if (callable !== null) append(declared, callable, place);
    }
    const names = new Map<Callable, PlaceId[]>();
    const writes = new Map<Callable, PlaceId[]>();
    const stopping = new Set<Callable>();
    const blockNames = new Set<PlaceId>();
    const blockWrites: PlaceId[] = [];
    for (const node of flow.nodes) {
      const named: PlaceId[] = [];
      for (const value of this.valuesAt(node)) {
        const binding = program.occurrenceOf.get(value);
        // (what nothing gives a value never changes, so it is not carried: `Walk.#now`)
        if (binding !== undefined && this.defined.has(binding)) named.push(binding);
      }
      const changed = this.changesAt(node).map(({ root }) => root);
      if (node.region < 0 || !node.mayRun) continue;
      const own = flow.ownerOf(node.region);
      const inBlock = program.blockReachable(node);
      for (const place of [...named, ...changed]) {
        if (own !== null) append(names, own, place);
        if (inBlock) blockNames.add(place);
      }
      for (const place of changed) {
        const local = own?.kind === "function" && definitions.declaringCallable(place) === own;
        if (own !== null && !local) append(writes, own, place);
        if (inBlock) blockWrites.push(place);
      }
      if (own !== null && this.stops(node) !== null) stopping.add(own);
    }
    const kept: PlaceId[] = [];
    for (const [callable, own] of declared)
      for (const place of own)
        if (blockNames.has(place)) {
          kept.push(place);
          append(writes, callable, place);
        }
    const { trees, nothing } = this.values;
    const all = (places: Iterable<PlaceId> = []): Names => trees.of(places, nothing);
    this.blockNames = all(blockNames);
    this.blockWrites = all(blockWrites);
    this.kept = all(kept);
    for (const callable of flow.callables) {
      this.#declared.set(callable, all(declared.get(callable)));
      this.#reach.set(callable, {
        names: all(names.get(callable)),
        writes: all(writes.get(callable)),
        stops: stopping.has(callable),
      });
    }
  }

  /** What stops the script at a node: also where its first file ends, and blocks may still run (V30 §13). */
  public stops(node: FlowNode): Stop {
    return node.kind === "program-end" ? "wait" : (this.#stopsAt.get(node) ?? null);
  }

  /** Adds to each callable what the code it calls, starts or continues in does. */
  #close(): void {
    const { program } = this;
    const edges = new Map<Callable, Callable[]>();
    for (const { node, from, inBlock, into } of program.flow.entrances)
      if (from !== null && !inBlock && node.mayRun)
        for (const callee of into) append(edges, from, callee);
    this.#order(edges);
    const callers = [...edges.keys()].sort((a, b) => this.rankOf(a) - this.rankOf(b));
    // (callees come first, so more than one round is a ring's alone)
    for (let grew = true; grew;) {
      grew = false;
      for (const caller of callers)
        for (const callee of edges.get(caller)!) grew = this.#take(caller, callee) || grew;
    }
    const { trees } = this.values;
    // (a callable that stops hands blocks what they name, whether its own code names it or not)
    for (const reach of this.#reach.values())
      if (reach.stops) reach.names = trees.merge(reach.names, this.blockNames, trees.over);
  }

  #take(caller: Callable, callee: Callable): boolean {
    const { trees } = this.values;
    this.program.work.charge("momentSteps");
    const [into, from] = [this.#reach.get(caller)!, this.#reach.get(callee)!];
    const names = trees.merge(into.names, from.names, trees.over);
    const writes = trees.merge(into.writes, from.writes, trees.over);
    const stops = into.stops || from.stops;
    const grew = names !== into.names || writes !== into.writes || stops !== into.stops;
    Object.assign(into, { names, writes, stops });
    return grew;
  }

  #order(edges: ReadonlyMap<Callable, readonly Callable[]>): void {
    const met = new Set<Callable>();
    for (const root of this.program.flow.callables) {
      const open: { readonly callable: Callable; at: number }[] = [];
      const enter = (callable: Callable): void => {
        if (met.has(callable)) return;
        met.add(callable);
        open.push({ callable, at: 0 });
      };
      enter(root);
      for (let top = open.at(-1); top !== undefined; top = open.at(-1)) {
        this.program.work.charge("momentSteps");
        const callee = edges.get(top.callable)?.[top.at++];
        if (callee !== undefined) enter(callee);
        else {
          this.#rank.set(top.callable, this.#rank.size);
          open.pop();
        }
      }
    }
  }
}

function append<K, V>(map: Map<K, V[]>, key: K, value: V): void {
  const list = map.get(key);
  if (list === undefined) map.set(key, [value]);
  else list.push(value);
}

function* parametersOf(program: CoreProgram): Generator<PlaceId> {
  for (const { parameters } of program.functions) yield* parameters;
}

const textOf = (program: CoreProgram, file: number, { span }: Expression): string =>
  program.textAt({ file, start: span.start.offset, end: span.end.offset });

function literalPosition(index: Expression | null): number {
  const position = index === null ? null : unwrap(index);
  return position?.kind === "numberLiteral" && Number.isInteger(position.value)
    ? position.value
    : -1;
}
