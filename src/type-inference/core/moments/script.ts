import type { Expression, TypeAnnotation } from "../../../ast.js";
import { dictMethod } from "../../../dict-operations.js";
import { unwrap } from "../../../expression-children.js";
import { listMethod } from "../../../list-methods.js";
import { typeTerm } from "../../collector.js";
import type { PlaceId } from "../../graph.js";
import type { Definition, DefinitionIndex } from "../definitions.js";
import type { Callable, CallSite as FlowSite, FlowNode, Jump } from "../flow-graph/model.js";
import { type Stop, stopsOf } from "../flow-graph/stops.js";
import { components, type Edge } from "../indexes/nesting/components.js";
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
  /** Where its variable was named, before any key of it ran; none where no node stands for that. */
  readonly start?: FlowNode | undefined;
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
  /** The variables it names, those of its own that only a block names among them. */
  readonly names: Names;
  /** The variables it may change that its caller sees. */
  readonly writes: Names;
  /** The variables a call of it makes anew that code a block may run names. */
  readonly keeps: Names;
  readonly stops: boolean;
}

interface Growing {
  names: Names;
  writes: Names;
  keeps: Names;
  stops: boolean;
}

export class Script {
  readonly #valuesAt: Numbered<PlaceId[]>;
  readonly #stopsAt: Numbered<Stop>;
  readonly #nodeOf: Numbered<FlowNode>;
  readonly #changesAt: Numbered<Change[]>;
  /** The variables that something in the script gives a value. */
  readonly defined = new Set<PlaceId>();
  readonly #testsAt: Numbered<Test>;
  /** The elements a test names by a key, as the source writes them. */
  readonly #keyed = new Set<string>();
  readonly #testedByKey: Numbered<boolean>;
  readonly #enteringAt: Numbered<Entering>;
  readonly #jumpAt: Numbered<Jump>;
  readonly #reach = new Map<Callable, Growing>();
  readonly #relayed = new Map<PlaceId, readonly PlaceId[]>();
  /** The parameters and results of the identity functions that `relayedBy` gives for some call. */
  public readonly relaying = new Set<PlaceId>();
  /** How many nodes up to each one run code that may change what was read before it. */
  readonly #changesBefore: Uint32Array;
  readonly #rank = new Map<Callable, number>();
  /** The host's variables that a test names. */
  hosts: Names = null;
  /**
   * The variables that code a block may run names; and those of them a call makes anew, of which a block set in an
   * earlier call has its own.
   */
  blockNames: Names = null;
  kept: Names = null;
  /** The variables of a call or of an entry into a file. */
  own: Names = null;
  /** The script's own variables outside functions that a function's code names or changes. */
  outer: Names = null;

  public constructor(
    readonly program: CoreProgram,
    private readonly definitions: DefinitionIndex,
    private readonly values: Values,
  ) {
    const nodes = program.flow.nodes.length;
    this.#changesBefore = new Uint32Array(nodes + 1);
    this.#valuesAt = numbered(nodes);
    this.#stopsAt = numbered(nodes);
    this.#nodeOf = numbered(program.places.length);
    this.#testedByKey = numbered(program.places.length);
    this.#changesAt = numbered(nodes);
    this.#testsAt = numbered(nodes);
    this.#enteringAt = numbered(nodes);
    this.#jumpAt = numbered(nodes);
    for (const [node, stop] of stopsOf(program.flow)) this.#stopsAt[node.id] = stop;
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
    return this.#valuesAt[node.id] ?? NONE;
  }

  /** The node a value is read at, `undefined` for one no node stands for. */
  public nodeOf(value: PlaceId): FlowNode | undefined {
    return this.#nodeOf[value];
  }

  /** What a node changes, after the values that stand at it. */
  public changesAt(node: FlowNode): readonly Change[] {
    return this.#changesAt[node.id] ?? NONE;
  }

  public testAt(node: FlowNode): Test | undefined {
    return this.#testsAt[node.id];
  }

  public enteringAt(node: FlowNode): Entering | undefined {
    return this.#enteringAt[node.id];
  }

  public jumpAt(node: FlowNode): Jump | undefined {
    return this.#jumpAt[node.id];
  }

  public reachOf(callable: Callable): Reach {
    return this.#reach.get(callable)!;
  }

  /** Whether a node is where a variable is made, by its `let` or its loop. */
  public makes(node: FlowNode, place: PlaceId): boolean {
    return this.definitions.declOf.get(place)?.node === node;
  }

  /** The parameters and results of the identity functions whose calls the program's view reads as `value`. */
  public relayedBy(value: PlaceId): readonly PlaceId[] {
    return this.#relayed.get(value) ?? [];
  }

  /** A callable's place in an order that puts callees first, for the walk to settle a call before it goes on. */
  public rankOf(callable: Callable | null): number {
    return callable === null ? this.#rank.size : this.#rank.get(callable)!;
  }

  /**
   * Whether code that may change a variable runs from `from` on and before `to`, in the order the source evaluates; so it
   * is where that order is not known.
   */
  public changedBetween(from: FlowNode | undefined, to: FlowNode): boolean {
    if (from === undefined || from.region !== to.region || from.id > to.id) return true;
    return this.#changesBefore[to.id]! > this.#changesBefore[from.id]!;
  }

  /** Whether a test names the element at `value` by the same key of its variable, so that what it showed is not followed. */
  public testedByKey(value: PlaceId): boolean {
    if (this.#keyed.size === 0) return false;
    return (this.#testedByKey[value] ??= this.#namedByKey(value));
  }

  #namedByKey(value: PlaceId): boolean {
    const { site } = this.program.places[value]!;
    return (
      site !== null && this.#keyed.has(keyedAs(this.pathOf(value).root, this.program.textAt(site)))
    );
  }

  /** The variable a value is read from or stored in, with the steps to it; for a part of no variable, the value it is of. */
  public pathOf(value: PlaceId): Path {
    const { program } = this;
    const steps: Step[] = [];
    let at = value;
    for (let step = program.projOf.get(at); step !== undefined; step = program.projOf.get(at)) {
      program.work.charge("momentSteps");
      steps.push(this.stepOf(at));
      at = step.owner;
    }
    const root = program.occurrenceOf.get(at) ?? at;
    return { root, steps: steps.reverse(), start: this.#nodeOf[at] };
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
      // (where it stands: what a load's default runs may change what the default reads after it, V30 §5)
      const node = program.exprAt(site);
      if (node !== null && node !== undefined) this.#placeValue(id, node);
    }
  }

  #placeValue(value: PlaceId, node: FlowNode): void {
    addAt(this.#valuesAt, node.id, value);
    this.#nodeOf[value] = node;
  }

  #placeChanges(): void {
    const { program, definitions } = this;
    for (const [value, c] of program.opOf) {
      program.work.charge("momentSteps");
      if (c.kind !== "operation" || c.contract.family !== "method" || c.receiver === null) continue;
      const { name } = c.contract;
      const does = (listMethod(name) ?? dictMethod(name))?.changes;
      if (does === undefined || does === "adds") continue;
      const node = this.#nodeOf[value];
      const change = {
        ...this.pathOf(c.receiver),
        does: does === "clears" ? "clear" : "unplace",
      } as const;
      if (node !== undefined) addAt(this.#changesAt, node.id, change);
    }
    for (const defs of definitions.byKey.values())
      for (const d of defs) {
        program.work.charge("momentSteps");
        this.defined.add(d.place);
        const change = this.#changeOf(d);
        this.#placeMade(d);
        if (change !== null) addAt(this.#changesAt, d.node.id, change);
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
    const path = { ...this.pathOf(d.into), root: d.place };
    if (d.kind !== "add") return { ...path, does: "put", value: d.value };
    const does = d.how === "elements" ? "addAll" : "add";
    return { ...path, steps: path.steps.slice(0, -1), does, value: d.value };
  }

  #placeCalls(): void {
    const { program } = this;
    const calls = new Map<FlowNode, CallSite>();
    for (const call of program.callSites.values())
      if (call.node !== null) calls.set(call.node, call);
    program.work.charge("momentSteps", program.flow.sites.length + program.flow.jumps.length);
    for (const site of program.flow.sites) {
      const entering = { site, call: calls.get(site.callOut) ?? null };
      this.#enteringAt[site.callIn.id] = entering;
    }
    for (const jump of program.flow.jumps) this.#jumpAt[jump.node.id] = jump;
  }

  #placeTests(): void {
    const { program, values } = this;
    const { flow } = program;
    const ofNull = values.of(NULL);
    for (const node of flow.nodes) {
      const test = flow.testAt(node);
      if (test === null || !node.mayRun) continue;
      const type = test.kind === "null" ? ofNull : this.asked(test.node.type);
      this.#test(node, node, test.tested, type, test.negated);
    }
    for (const { condition, file, cases, branches } of flow.switchUses) {
      const subject = placeAt(program, file, condition.span);
      const from = subject === undefined ? undefined : this.#nodeOf[subject];
      for (const [at, { typeTest }] of (cases ?? []).entries())
        if (typeTest !== null && from !== undefined && branches[at]!.mayRun)
          this.#test(
            branches[at]!,
            from,
            program.identity.sourceOf(condition),
            this.asked(typeTest.type),
            typeTest.negated,
          );
    }
  }

  /** The value of a type that a test names. */
  public asked(type: TypeAnnotation): Value {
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
        if (keyed) this.#keyed.add(keyedAs(root, textOf(program, node.file, tested)));
        if (program.isHost(root))
          this.hosts = this.values.trees.set(this.hosts, root, this.values.nothing);
        this.#testsAt[node.id] = { root, steps: steps.reverse(), type, negated, keyed };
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
      if (value === undefined || relays === undefined) continue;
      this.#relayed.set(value, [...this.relayedBy(value), ...relays]);
      for (const place of relays) this.relaying.add(place);
    }
  }

  #countChanges(): void {
    const { nodes } = this.program.flow;
    for (const [at, node] of nodes.entries()) {
      const changes =
        this.enteringAt(node) !== undefined ||
        this.stops(node) !== null ||
        (node.kind === "expression" && this.changesAt(node).length > 0);
      this.#changesBefore[at + 1] = this.#changesBefore[at]! + (changes ? 1 : 0);
    }
    // (what ran between a subject and its case may have changed the subject)
    for (const [node, from] of this.#switched)
      if (this.changedBetween(from, node)) this.#testsAt[node.id] = undefined;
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
    const outer = new Set<PlaceId>();
    for (const node of flow.nodes) {
      const named: PlaceId[] = [];
      for (const value of this.valuesAt(node)) {
        const binding = program.occurrenceOf.get(value);
        // (what no definition gives a value is not carried: `Walk.#now`)
        if (binding !== undefined && this.defined.has(binding)) named.push(binding);
      }
      const changed = this.changesAt(node).map(({ root }) => root);
      if (node.region < 0 || !node.mayRun) continue;
      const region = flow.regions[node.region]!;
      // (a block's code is no callable's own: its handler runs it)
      const own = region.kind === "function" || region.kind === "file" ? region : null;
      const inBlock = program.blockReachable(node);
      for (const place of [...named, ...changed]) {
        if (own !== null) append(names, own, place);
        if (inBlock) blockNames.add(place);
        const kind = program.place(place).kind.kind;
        const declaring = definitions.declaringCallable(place);
        const outside = kind === "binding" && declaring?.kind !== "function";
        if (own?.kind === "function" && outside && !program.isHost(place)) outer.add(place);
      }
      for (const place of changed) {
        const local = own?.kind === "function" && definitions.declaringCallable(place) === own;
        if (own !== null && !local) append(writes, own, place);
      }
      if (own !== null && this.stops(node) !== null) stopping.add(own);
    }
    const kept = new Map<Callable, PlaceId[]>();
    for (const [callable, own] of declared)
      for (const place of own)
        if (blockNames.has(place)) {
          append(kept, callable, place);
          append(names, callable, place);
        }
    const { trees, nothing } = this.values;
    const all = (places: Iterable<PlaceId> = []): Names => trees.of(places, nothing);
    this.blockNames = all(blockNames);
    this.kept = all([...kept.values()].flat());
    this.own = all([...declared.values()].flat());
    this.outer = all(outer);
    for (const callable of flow.callables) {
      this.#reach.set(callable, {
        names: all(names.get(callable)),
        writes: all(writes.get(callable)),
        keeps: all(kept.get(callable)),
        stops: stopping.has(callable),
      });
    }
  }

  /** What stops the script at a node. */
  public stops(node: FlowNode): Stop {
    return this.#stopsAt[node.id] ?? null;
  }

  /** Adds to each callable what the code it calls, starts or continues in does. */
  #close(): void {
    const { program } = this;
    const { trees } = this.values;
    const edges = new Map<Callable, Edge<Callable>[]>(
      program.flow.callables.map((callable) => [callable, []]),
    );
    for (const { node, from, inBlock, into } of program.flow.entrances)
      if (from !== null && !inBlock && node.mayRun)
        for (const callee of into) edges.get(from)!.push({ producer: callee, weight: 0 });
    // (callees come first, and those that call each other in a ring touch the same)
    for (const ring of components(program.work, edges)) {
      const all: Growing = { names: null, writes: null, keeps: null, stops: false };
      const take = ({ names, writes, keeps, stops }: Growing): void => {
        program.work.charge("momentSteps");
        all.names = trees.merge(all.names, names, trees.over);
        all.writes = trees.merge(all.writes, writes, trees.over);
        all.keeps = trees.merge(all.keeps, keeps, trees.over);
        all.stops ||= stops;
      };
      for (const callable of ring) {
        this.#rank.set(callable, this.#rank.size);
        take(this.#reach.get(callable)!);
        for (const { producer } of edges.get(callable)!) take(this.#reach.get(producer)!);
      }
      for (const callable of ring) this.#reach.set(callable, { ...all });
    }
    // (a callable that stops hands blocks what they name, whether its own code names it or not)
    for (const reach of this.#reach.values())
      if (reach.stops) reach.names = trees.merge(reach.names, this.blockNames, trees.over);
  }
}

/** What stands at each node, or what is known of each place, by its number: the walk asks it at each of its visits. */
type Numbered<T> = (T | undefined)[];
const numbered = <T>(length: number): Numbered<T> => new Array<T | undefined>(length);
const NONE: readonly never[] = [];

function addAt<T>(lists: Numbered<T[]>, at: number, value: T): void {
  (lists[at] ??= []).push(value);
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

/** A path as a test by a key names it: its variable, and how the source writes it. */
const keyedAs = (root: PlaceId, text: string): string => `${root} ${text}`;

function literalPosition(index: Expression | null): number {
  const position = index === null ? null : unwrap(index);
  return position?.kind === "numberLiteral" && Number.isInteger(position.value)
    ? position.value
    : -1;
}
