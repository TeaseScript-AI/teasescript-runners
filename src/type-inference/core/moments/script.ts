import type { Expression, TypeAnnotation } from "../../../ast.js";
import { dictMethod } from "../../../dict-operations.js";
import { staticText, unwrap } from "../../../expression-children.js";
import { listMethod } from "../../../list-methods.js";
import { scalarKey } from "../../../switch-cases.js";
import { typeTerm } from "../../collector.js";
import type { PlaceId } from "../../graph.js";
import type { Definition, DefinitionIndex } from "../definitions.js";
import type { Callable, CallSite as FlowSite, FlowNode, Jump } from "../flow-graph/model.js";
import { type Stop, stopsOf } from "../flow-graph/stops.js";
import { components, type Edge } from "../indexes/nesting/components.js";
import type { CallSite } from "../invocations/call-site.js";
import { NULL } from "../narrowing/kind-bits.js";
import {
  type PathStep,
  readsElement,
  stablePath,
  type StablePath,
} from "../narrowing/narrowings.js";
import { type CoreProgram, placeAt } from "../program.js";
import { propertyStep } from "../projection-steps.js";
import { find, type Fold, folded, type Tree } from "./maps.js";
import type { Step } from "./steps.js";
import { typeValue } from "./types.js";
import { DEEPEST, type Value, type Values } from "./values.js";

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
  /** The part a store or an `add` changes, as its target names it. */
  readonly into?: PlaceId;
  /** A literal stored in a variable that selects a list position. */
  readonly position?: number;
  /** Where the store stands among those that may decide its place's type: a start first, then as the source has them (TRIAL). */
  readonly order?: number;
}

/** A test of a path for a type, `null` among them. */
export interface Test extends Path {
  readonly type: Value;
  readonly negated: boolean;
  /** Which element it tests a key says when the script runs: it shows nothing of the others. */
  readonly keyed: boolean;
  /** The value it reads, and the element's number where its path goes through one. */
  readonly tested: PlaceId | undefined;
  readonly element: Element | undefined;
}

/** A path through an element that a test names, by its number; not stable where a key is computed. */
export interface Element {
  readonly root: PlaceId;
  readonly id: number;
  readonly stable: boolean;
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
  readonly #valuesAt = new Map<FlowNode, PlaceId[]>();
  readonly #stopsAt: ReturnType<typeof stopsOf>;
  readonly #nodeOf = new Map<PlaceId, FlowNode>();
  readonly #changesAt = new Map<FlowNode, Change[]>();
  /** The variables that something in the script gives a value. */
  readonly defined = new Set<PlaceId>();
  readonly #testsAt = new Map<FlowNode, Test>();
  /** The tests of the cases before a branch of a `switch`, which all failed where it runs. */
  readonly #failedAt = new Map<FlowNode, Test[]>();
  /** A path's number within its owner, shared by every copy. */
  readonly #elements = new Map<string, number>();
  readonly #elementAt = new Map<PlaceId, Element | undefined>();
  /** Relative paths selected by each key variable, and suffixes reached by copying a property or an element. */
  readonly #naming = new Map<PlaceId, Names>();
  readonly #keyedBy = new Map<number, Names>();
  readonly #rest = new Map<number, { first: string; suffix: number }>();
  readonly #steps = new Map<number, readonly PathStep[]>();
  readonly #indices = new Set<PlaceId>();
  readonly #above = new Map<string, Fold<Value, Value, Names>>();
  readonly #needed = new Map<string, Names>();
  readonly #below = new Map<string, Fold<Value, Value, Names>>();
  readonly #copies = new Map<PlaceId, StablePath | null>();
  readonly #enteringAt = new Map<FlowNode, Entering>();
  readonly #jumpAt = new Map<FlowNode, Jump>();
  readonly #reach = new Map<Callable, Growing>();
  readonly #relayed = new Map<PlaceId, readonly PlaceId[]>();
  /** The parameters and results of the identity functions that `relayedBy` gives for some call. */
  public readonly relaying = new Set<PlaceId>();
  /** How many nodes up to each one run code that may change what was read before it. */
  readonly #changesBefore: Uint32Array;
  readonly #rank = new Map<Callable, number>();
  /**
   * The variables that code a block may run names; and those of them a call makes anew, of which a block set in an
   * earlier call has its own.
   */
  blockNames: Names = null;
  kept: Names = null;
  /** The variables of a call or of an entry into a file: every other is a global. */
  own: Names = null;
  /** Of `kept`, those of a function: each call has its own, and any other is one for all calls. */
  ofCalls: Names = null;
  /** What the code a block may run changes. */
  blockWrites: Names = null;
  /** What each `for` loop's body changes, by the loop's exit: which round was the last only a run knows. */
  readonly roundWrites = new Map<FlowNode, Names>();
  /** The tests in statements that store something, which may keep their answers; and the numbers of each answer's own. */
  readonly saved: Test[] = [];
  readonly answersOf = new Map<PlaceId, Names>();

  public constructor(
    readonly program: CoreProgram,
    private readonly definitions: DefinitionIndex,
    private readonly values: Values,
  ) {
    this.#changesBefore = new Uint32Array(program.flow.nodes.length + 1);
    this.#stopsAt = stopsOf(program.flow);
    this.#placeValues();
    for (const index of program.indexOf.values()) {
      program.work.charge("momentSteps");
      const place = program.occurrenceOf.get(index);
      if (place !== undefined) this.#indices.add(place);
    }
    this.#placeChanges();
    this.#placeCalls();
    this.#placeTests();
    this.#placeReads();
    this.#placeRelays();
    this.#countChanges();
    this.#own();
    this.#close();
  }

  /** The values whose expressions stand at a node, in no order: one may be made of a later one. */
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

  public failedAt(node: FlowNode): readonly Test[] {
    return this.#failedAt.get(node) ?? [];
  }

  public enteringAt(node: FlowNode): Entering | undefined {
    return this.#enteringAt.get(node);
  }

  public jumpAt(node: FlowNode): Jump | undefined {
    return this.#jumpAt.get(node);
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

  /** The element that `value` reads, where a test somewhere names it by the same path. */
  #elementOf(value: PlaceId): Element | undefined {
    if (this.#elements.size === 0 || !this.program.projOf.has(value)) return undefined;
    if (!this.#elementAt.has(value)) {
      const { site } = this.program.places[value]!;
      const expression = site === null ? null : this.program.syntaxAt(site);
      const element =
        expression == null || this.#isDeep(value)
          ? undefined
          : this.#elementPath(site!.file, expression, this.pathOf(value).root, false);
      this.#elementAt.set(value, element);
    }
    return this.#elementAt.get(value);
  }

  /** Whether a value is a part further down than the table keeps. */
  #isDeep(value: PlaceId): boolean {
    const { projOf } = this.program;
    let at = projOf.get(value);
    for (let level = 0; at !== undefined && level < DEEPEST; level += 1) at = projOf.get(at.owner);
    return at !== undefined;
  }

  /** A change of an index or key can undo a test even when no message names the index. */
  public namesElement(place: PlaceId): boolean {
    return this.#naming.has(place);
  }

  /** The groups of tested elements, one per variable. */
  public elementsOf(variables: Names): Names {
    return this.#elements.size === 0 ? null : variables;
  }

  /** Which relative paths a change to a key in `variables` invalidates, in every copy. */
  public keyedBy(variables: Names): Names {
    if (variables === null || this.#naming.size === 0) return null;
    let elements = this.#keyedBy.get(variables.id);
    if (elements === undefined) {
      const { trees } = this.values;
      elements = null;
      // (a change is mostly of one variable, which a map of one key names itself)
      if (variables.value !== null) elements = this.#naming.get(variables.key as PlaceId) ?? null;
      else
        for (const [place, named] of this.#naming) {
          this.values.charge();
          if (find(variables, place) !== null) elements = trees.merge(elements, named, trees.over);
        }
      this.#keyedBy.set(variables.id, elements);
    }
    return elements;
  }

  /** A stable test names a path relative to the value copied. A computed key only identifies its own source text. */
  #elementPath(
    file: number,
    expression: Expression,
    root: PlaceId,
    tested: boolean,
  ): Element | undefined {
    const { program } = this;
    this.values.charge();
    const path = stablePath(program, file, expression);
    if (path === null) {
      if (!throughIndex(expression)) return undefined;
      const key = textOf(program, file, expression);
      if (tested && !this.#elements.has(key)) this.#elements.set(key, this.#elements.size);
      const id = this.#elements.get(key);
      return id === undefined ? undefined : { root, id, stable: false };
    }
    if (path.steps.length > DEEPEST) return undefined;
    if (tested && !path.steps.some((step) => readsElement(step, program.work))) return undefined;
    if (path.steps.length === 0) return undefined;
    return { root: path.root, id: this.#number(path.steps), stable: true };
  }

  /** Register each suffix once, so copying `a.xs` carries a test of `a.xs[k]` as one of `[k]`. */
  // DEPTH: DEEPEST, each call leaves out another step
  #number(steps: readonly PathStep[]): number {
    const key = JSON.stringify(steps);
    const known = this.#elements.get(key);
    if (known !== undefined) return known;
    const id = this.#elements.size;
    this.#elements.set(key, id);
    this.#steps.set(id, steps);
    const { trees } = this.values;
    for (const step of steps)
      if (step.kind === "variable") {
        this.#keyedBy.clear();
        this.#naming.set(step.place, trees.set(this.#naming.get(step.place) ?? null, id, this.values.none("only the key counts")));
      }
    if (steps.length > 1)
      this.#rest.set(id, { first: JSON.stringify(steps[0]), suffix: this.#number(steps.slice(1)) });
    return id;
  }

  /** Wrap only paths that a read names. Writing [a, a] repeatedly would double them at each step. */
  #placeReads(): void {
    const { program, values } = this;
    if (this.#elements.size === 0 || program.hasOf.size === 0) return;
    for (const [value, { owner }] of program.projOf) {
      program.work.charge("momentSteps");
      if (!program.projOf.has(owner)) continue;
      const element = this.#elementOf(value);
      if (!element?.stable) continue;
      let id = element.id;
      for (let rest = this.#rest.get(id); rest !== undefined; rest = this.#rest.get(id)) {
        program.work.charge("momentSteps");
        const first = this.#steps.get(id)![0]!.kind === "variable" ? "*" : rest.first;
        id = rest.suffix;
        const wanted = this.#needed.get(first) ?? null;
        this.#needed.set(first, values.trees.set(wanted, id, values.none("only the key counts")));
      }
    }
  }

  /** Look up the tested path first as written, then with held positions resolved at this read. */
  public shownAt(value: PlaceId, shown: Names, variables: Names): Value | null {
    if (shown === null) return null;
    const element = this.#elementOf(value);
    if (element === undefined) return null;
    const parts = find(shown, element.root)?.parts ?? null;
    if (parts === null) return null;
    const own = find(parts, element.id);
    const steps = this.#steps.get(element.id);
    if (own !== null || steps === undefined || this.#indices.size === 0) return own;
    const path = [...steps];
    for (const [at, step] of steps.entries()) {
      this.values.charge();
      if (step.kind !== "variable") continue;
      const position = find(variables, step.place)?.position ?? -1;
      if (position < 0) continue;
      path[at] = { kind: "fixed", text: scalarKey(position).key };
      const id = this.#elements.get(JSON.stringify(path));
      const held = id === undefined ? null : find(parts, id);
      if (held !== null) return held;
    }
    return null;
  }

  /** A whole copy shares the path map. A literal adds a step, a projection removes one. */
  public copied(value: PlaceId, shown: Names, node: FlowNode): Names {
    const { program } = this;
    if (!program.hasOf.has(value)) return this.#projected(value, shown);
    if (this.#needed.size === 0) return null;
    const site = program.place(value).site;
    if (site === null) return null;
    const expression = program.syntaxAt(site);
    if (expression === null) return null;
    const literal = unwrap(expression);
    const { trees } = this.values;
    let parts: Names = null;
    const wrap = (step: PathStep, source: Expression): void => {
      this.values.charge();
      const key = JSON.stringify(step);
      const wanted = trees.merge(
        this.#needed.get(key) ?? null,
        step.kind === "fixed" ? (this.#needed.get("*") ?? null) : null,
        trees.over,
      );
      if (wanted === null) return;
      const child = placeAt(program, site.file, unwrap(source).span);
      if (child === undefined || this.changedBetween(this.nodeOf(child), node)) return;
      const below = trees.merge(this.#projected(child, shown), wanted, trees.within);
      if (below === null) return;
      let by = this.#above.get(key);
      if (by === undefined) {
        by = {
          none: null,
          each: (own, _, id) => {
            const tail = this.#steps.get(id);
            if (tail === undefined || tail.length >= DEEPEST) return null;
            return trees.set(null, this.#number([step, ...tail]), own);
          },
          join: (a, b) => trees.merge(a, b, trees.over),
          known: new Map(),
        };
        this.#above.set(key, by);
      }
      parts = trees.merge(parts, folded(below, null, by), trees.over);
    };
    if (literal.kind === "listLiteral")
      for (const [position, item] of literal.elements.entries())
        wrap({ kind: "fixed", text: scalarKey(position).key }, item);
    if (literal.kind === "objectLiteral")
      for (const { name, value } of literal.properties)
        wrap({ kind: "property", name: name.name, selects: false }, value);
    return parts;
  }

  #projected(value: PlaceId, shown: Names): Names {
    const { program } = this;
    const root = program.occurrenceOf.get(value);
    if (root !== undefined) return find(shown, root)?.parts ?? null;
    const op = program.projOf.get(value)?.step.op;
    if (this.#rest.size === 0 || (op !== "index" && op !== "property" && op !== "selection"))
      return null;
    let path = this.#copies.get(value);
    if (path === undefined) {
      const { site } = program.place(value);
      const expression = site === null ? null : program.syntaxAt(site);
      path =
        expression == null || this.#isDeep(value)
          ? null
          : stablePath(program, site!.file, expression);
      this.#copies.set(value, path);
    }
    if (path === null) return null;
    let parts = find(shown, path.root)?.parts ?? null;
    for (const step of path.steps) {
      if (parts === null) break;
      parts = folded(parts, null, this.#relativeTo(JSON.stringify(step)));
    }
    return parts;
  }

  /** Only tested paths that begin with this step travel into its copy. Reuse the result for shared subtrees. */
  #relativeTo(first: string): Fold<Value, Value, Names> {
    let by = this.#below.get(first);
    if (by === undefined) {
      const { trees } = this.values;
      by = {
        none: null,
        each: (own, _, key) => {
          const path = this.#rest.get(key);
          return path?.first === first ? trees.set(null, path.suffix, own) : null;
        },
        join: (a, b) => trees.merge(a, b, trees.over),
        known: new Map(),
      };
      this.#below.set(first, by);
    }
    return by;
  }

  /** The variable a value is read from or stored in, with the steps to it; for a part of no variable, the value it is of. */
  public pathOf(value: PlaceId): Path {
    const { program } = this;
    const steps: Step[] = [];
    let at = value;
    for (let step = program.projOf.get(at); step !== undefined; step = program.projOf.get(at)) {
      this.values.charge();
      steps.push(this.stepOf(at));
      at = step.owner;
    }
    const root = program.occurrenceOf.get(at) ?? at;
    return { root, steps: steps.reverse(), start: this.#nodeOf.get(at) };
  }

  public stepOf(value: PlaceId, operand?: (index: PlaceId) => Value): Step {
    const { op, stored } = this.program.projOf.get(value)!.step;
    const position = op === "index" ? this.positionOf(this.program.indexOf.get(value), operand) : -1;
    return { op, name: stored, position };
  }

  /** Indexing and removing a cell select the same position in the receiver. */
  public positionOf(index: PlaceId | undefined, operand?: (index: PlaceId) => Value): number {
    if (index === undefined) return -1;
    if (operand !== undefined && this.program.occurrenceOf.has(index))
      return operand(index).position;
    const site = this.program.places[index]!.site;
    const expression = site === null ? null : this.program.syntaxAt(site);
    const text = expression === null ? undefined : staticText(expression);
    return text === undefined ? literalPosition(expression) : this.values.entryPosition(text);
  }

  // Where things stand

  #placeValues(): void {
    const { program } = this;
    program.work.charge("momentSteps", program.places.length);
    for (const { id, site, kind } of program.places) {
      if (site === null || (kind.kind !== "value" && !program.projOf.has(id) && !program.speakerPlaces.has(id))) continue;
      // (where it stands: what a load's default runs may change what the default reads after it, V30 §5)
      const node = program.exprAt(site);
      if (node !== null && node !== undefined) this.#placeValue(id, node);
    }
  }

  #placeValue(value: PlaceId, node: FlowNode): void {
    append(this.#valuesAt, node, value);
    this.#nodeOf.set(value, node);
  }

  #placeChanges(): void {
    const { program, definitions } = this;
    for (const [value, c] of program.opOf) {
      program.work.charge("momentSteps");
      if (c.kind !== "operation" || c.contract.family !== "method" || c.receiver === null) continue;
      const { name } = c.contract;
      const does = (listMethod(name) ?? dictMethod(name))?.changes;
      if (does === undefined || does === "adds") continue;
      const node = this.#nodeOf.get(value);
      const change = {
        ...this.pathOf(c.receiver),
        does: does === "clears" ? "clear" : "unplace",
      } as const;
      if (node !== undefined) append(this.#changesAt, node, change);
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
    const order = orderOf(d);
    if (d.into === undefined) return { ...variable, does: "give", value: d.value, order };
    const path = { ...this.pathOf(d.into), root: d.place, into: d.into };
    if (d.kind !== "add") {
      const into = { ...path, does: "put", value: d.value, order } as const;
      if (d.how === "compound" || path.steps.length > 0 || !this.#indices.has(d.place)) return into;
      const site = this.program.place(d.value).site;
      const position = site === null ? -1 : literalPosition(this.program.syntaxAt(site));
      return position < 0 ? into : { ...into, position };
    }
    const does = d.how === "elements" ? "addAll" : "add";
    return { ...path, steps: path.steps.slice(0, -1), does, value: d.value, order };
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
    }
    for (const jump of program.flow.jumps) this.#jumpAt.set(jump.node, jump);
  }

  #placeTests(): void {
    const { program, values } = this;
    const { flow } = program;
    const ofNull = values.of(NULL);
    const stores = new Set<unknown>();
    for (const { kind, node } of this.definitions.storeDefs)
      if (kind === "whole") stores.add(node.statement ?? node.enclosing?.statement);
    program.work.charge("momentSteps", this.definitions.storeDefs.length);
    for (const node of flow.nodes) {
      const test = flow.testAt(node);
      if (test === null) continue;
      const type = test.kind === "null" ? ofNull : this.#asked(test.node.type);
      this.#test(node, node, test.tested, type, test.negated);
      const own = this.#testsAt.get(node);
      const statement = node.enclosing?.statement;
      if (own === undefined || statement === undefined || !stores.has(statement)) continue;
      const number = this.saved.push(own) - 1;
      for (const value of this.valuesAt(node))
        if (program.opOf.has(value))
          this.answersOf.set(value, values.trees.of([number], values.none("only the key counts")));
    }
    for (const { condition, file, cases, branches } of flow.switchUses) {
      const subject = placeAt(program, file, condition.span);
      const from = subject === undefined ? undefined : this.#nodeOf.get(subject);
      for (const [at, branch] of branches.entries()) {
        for (const { typeTest: before, values: own } of cases?.slice(0, at) ?? []) {
          const failing = before
            ? this.#asked(before.type)
            : own.some((each) => unwrap(each).kind === "nullLiteral")
              ? ofNull
              : null;
          if (failing === null || from === undefined) continue;
          const failed = program.identity.sourceOf(condition);
          this.#test(branch, from, failed, failing, !(before?.negated ?? false), branches[0]);
          const test = this.#testsAt.get(branch);
          if (test === undefined) continue;
          append(this.#failedAt, branch, test);
          this.#testsAt.delete(branch);
        }
        const typeTest = cases?.[at]?.typeTest;
        // (what a `case` of values shows is not followed)
        const [only, ...others] = cases?.[at]?.values ?? [];
        const isNull = others.length === 0 && only !== undefined && unwrap(only).kind === "nullLiteral";
        const type = typeTest ? this.#asked(typeTest.type) : isNull ? ofNull : values.unknown;
        if (from !== undefined)
          this.#test(
            branch,
            from,
            program.identity.sourceOf(condition),
            type,
            typeTest?.negated ?? false,
            branches[0],
          );
      }
    }
  }

  #asked(type: TypeAnnotation): Value {
    return typeValue(this.values, typeTerm(type));
  }

  /** The test at `node` of `tested`, which was read at `from`, where it is a path. */
  #test(
    node: FlowNode,
    from: FlowNode,
    tested: Expression,
    type: Value,
    negated: boolean,
    first = node,
  ): void {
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
        this.#testsAt.set(node, {
          root,
          steps: steps.reverse(),
          type,
          negated,
          keyed,
          tested: placeAt(program, node.file, unwrap(tested).span),
          element:
            type.unknown
              ? undefined
              : this.#elementPath(node.file, tested, root, true),
        });
        if (node !== from && !type.unknown) this.#switched.push([node, from, first]);
        return;
      }
    }
  }

  /** Each test of a `switch`'s branch, with where its subject was read and the first of its branches. */
  readonly #switched: (readonly [FlowNode, FlowNode, FlowNode])[] = [];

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
        this.#enteringAt.has(node) ||
        this.#stopsAt.has(node) ||
        (node.kind === "expression" && this.#changesAt.has(node));
      this.#changesBefore[at + 1] = this.#changesBefore[at]! + (changes ? 1 : 0);
    }
    // (what ran between a subject and its case may have changed the subject)
    for (const [node, from, first] of this.#switched)
      if (this.changedBetween(from, first)) {
        this.#testsAt.delete(node);
        this.#failedAt.delete(node);
      }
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
    const rounds = new Map<FlowNode, PlaceId[]>();
    const exits = new Map<FlowNode, FlowNode>();
    for (const { statement, head, exit } of flow.loops)
      if (statement.kind === "forStatement") exits.set(head, exit);
    for (const node of flow.nodes) {
      const named: PlaceId[] = [];
      for (const value of this.valuesAt(node)) {
        const binding = program.occurrenceOf.get(value);
        // (what no definition gives a value is not carried: `Walk.#now`)
        if (binding !== undefined && this.defined.has(binding)) named.push(binding);
      }
      const changed = this.changesAt(node).map(({ root }) => root);
      if (node.region < 0) continue;
      const region = flow.regions[node.region]!;
      // (a block's code is no callable's own: its handler runs it)
      const own = region.kind === "function" || region.kind === "file" ? region : null;
      // (TRIAL: a function that nothing calls is walked by itself, so what it names is asked of it alone)
      if (!node.mayRun) {
        if (own === null || own.entry.mayRun) continue;
        for (const place of [...named, ...changed]) append(names, own, place);
        continue;
      }
      for (const head of changed.length === 0 ? [] : node.loops) {
        const exit = exits.get(head);
        if (exit !== undefined) for (const place of changed) append(rounds, exit, place);
      }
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
    const kept = new Map<Callable, PlaceId[]>();
    for (const [callable, own] of declared)
      for (const place of own)
        if (blockNames.has(place)) {
          append(kept, callable, place);
          append(names, callable, place);
        }
    const { trees } = this.values;
    const all = (places: Iterable<PlaceId> = []): Names => trees.of(places, this.values.none("only the key counts"));
    this.blockNames = all(blockNames);
    this.blockWrites = all(blockWrites);
    this.kept = all([...kept.values()].flat());
    this.ofCalls = all([...kept].flatMap(([{ kind }, own]) => (kind === "function" ? own : [])));
    this.own = all([...declared.values()].flat());
    for (const [exit, places] of rounds) this.roundWrites.set(exit, all(places));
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
    return this.#stopsAt.get(node) ?? null;
  }

  /** Whether each call of a function has a variable of its own by this name. */
  public isOfCall(place: PlaceId): boolean {
    return (
      this.program.place(place).kind.kind === "binding" &&
      this.definitions.declaringCallable(place)?.kind === "function"
    );
  }

  readonly #inBlocks = new Map<number, boolean>();
  /** `CoreProgram.blockReachable`, asked once for each region: whoever walks again asks another program's ledger else. */
  public blockReaches(node: FlowNode): boolean {
    const { region } = node;
    let made = this.#inBlocks.get(region);
    if (made === undefined) this.#inBlocks.set(region, (made = this.program.inBlockCode(node)));
    return made || this.program.flow.blockReached.has(node);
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

const STARTS: ReadonlySet<string> = new Set(["initializer", "loop variable"]);

/** Where a store stands among those that may decide what its place takes (TRIAL): what calls bring, a start, the rest. */
export const orderOf = (d: Pick<Definition, "how" | "site">): number =>
  (d.how === "parameter default" ? -(2 ** 48) : STARTS.has(d.how) ? 0 : 2 ** 48) +
  d.site.file * 2 ** 30 +
  d.site.start;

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

/** Whether an expression reads a part of an element that an index names. */
function throughIndex(expression: Expression): boolean {
  for (let at = expression; ;) {
    if (at.kind === "parenthesizedExpression") at = at.expression;
    else if (at.kind === "propertyAccessExpression") at = at.object;
    else return at.kind === "indexExpression";
  }
}

function literalPosition(index: Expression | null): number {
  const position = index === null ? null : unwrap(index);
  return position?.kind === "numberLiteral" && Number.isInteger(position.value)
    ? position.value
    : -1;
}
