import type { FunctionId, PlaceId } from "../../graph.js";
import { operatorOf } from "../contract.js";
import { kindedCallOf } from "../contract/operations.js";
import { type Definition, type DefinitionIndex, keyOf } from "../definitions.js";
import type { FlowNode } from "../flow-graph.js";
import { FRACTION, kindBits, NULL, WHOLE } from "../narrowing/kind-bits.js";
import type { CoreProgram } from "../program.js";
import { propertyStep } from "../projection-steps.js";
import { Retained } from "../retained/retained.js";
import { find } from "./maps.js";
import {
  BORROWED,
  COPIES,
  DEEPEST,
  DICT,
  EACH,
  OUTSIDE,
  SUMMED,
  UNASKED,
  UNCHECKED,
  UNKNOWN,
  kindsIn,
  type Value,
} from "./values.js";
import type { Found } from "./walk.js";

/*
 * TRIAL (`pj-switch`). What a value of the finished walk is in one call: the walk joins the calls of a function, and says
 * of each value which part of which parameter it is an unchanged copy of. Nothing of this goes back into the walk.
 */

/** What a parameter holds in the call that is asked about; `undefined` for one that it does not say. */
export type Given = (parameter: PlaceId) => Value | undefined;
/** What an operand is where it stands, from what the walk says of it. */
export type Leaf = (place: PlaceId, raw: Value) => Value;

/** The step in what a place takes of each step to a part, `""` for a property's own name; other members are no part. */
export const STEPS: ReadonlyMap<string, string> = new Map([
  ["property", ""],
  ["index", "element"],
  ["entry", "element"],
  ["element", "element"],
  ["selection", "element"],
  ["iteration", EACH],
]);

/** The variable or part of one that a value is read from; `null` for any other value. */
export function pathOf(
  program: CoreProgram,
  value: PlaceId,
): { readonly root: PlaceId; readonly path: readonly string[] } | null {
  const path: string[] = [];
  let at = value;
  for (let step = program.projOf.get(at); step !== undefined; step = program.projOf.get(at)) {
    const down = STEPS.get(step.step.op);
    if (down === undefined) return null;
    path.unshift(down === "" ? step.step.stored : down);
    at = step.owner;
  }
  const root = program.occurrenceOf.get(at);
  return root === undefined ? null : { root, path };
}

export class InCall {
  readonly #returns = Retained.map<FunctionId, Definition[]>("InCall.returns");
  readonly #refined = Retained.map<PlaceId, Value>("InCall.refined");
  readonly #open = new Set<PlaceId>();

  public constructor(
    private readonly program: CoreProgram,
    private readonly definitions: DefinitionIndex,
    private readonly found: Found,
  ) {
    const functions = new Map(program.functions.map(({ id, result }) => [result, id]));
    for (const d of definitions.transferDefs) {
      const fn = functions.get(d.place);
      if (fn === undefined || !d.node.mayRun) continue;
      const own = this.#returns.get(fn);
      if (own === undefined) this.#returns.set(fn, [d]);
      else own.push(d);
    }
  }

  /** What `value` gives where it stands: the result of a call as that call's own arguments make it. */
  public seen(value: PlaceId): Value | undefined {
    const raw = this.#handedOn(value, this.found.seen.get(value));
    const site = this.program.callSites.get(value);
    if (raw !== undefined && (raw.marks & (UNASKED | UNCHECKED)) !== 0) return this.#unasked(value, raw);
    if (raw === undefined) return raw;
    if (this.program.projOf.has(value)) return this.#partRead(value, raw);
    if (site === undefined && !this.program.hasOf.has(value)) return raw;
    let made = this.#refined.get(value);
    if (made !== undefined) return made;
    if (this.#open.has(value)) return raw;
    this.#open.add(value);
    made =
      site === undefined
        ? this.literal(value, raw, (cell) => this.seen(cell))
        : this.#called(site, raw);
    this.#open.delete(value);
    // (inside a circle of calls the answer depends on where it was asked first)
    if (this.#open.size === 0 || made === raw) this.#refined.set(value, made);
    return made;
  }

  /** A part read straight off a call: of what that call gives. */
  // DEPTH: the reads of one expression, one within the other
  #partRead(value: PlaceId, raw: Value): Value {
    const { owner, step } = this.program.projOf.get(value)!;
    const down = STEPS.get(step.op);
    if (down === undefined || this.program.occurrenceOf.has(owner)) return raw;
    this.program.work.charge("momentSteps");
    const whole = this.seen(owner);
    if (whole === undefined || whole === this.found.seen.get(owner)) return raw;
    const part = this.part(whole, down === "" ? step.stored : down);
    return part === null ? raw : this.#within(part, raw);
  }

  /** A read in a body of data from outside that only a test around the body names a kind of: not known there (V30 §13). */
  #unasked(value: PlaceId, raw: Value): Value {
    const source = pathOf(this.program, value);
    let took: Value | null | undefined = source === null ? null : this.found.took.get(source.root);
    for (const step of source?.path ?? []) took = took == null ? null : this.part(took, step);
    return took == null || (took.marks & OUTSIDE) === 0 || (raw.marks & OUTSIDE) !== 0
      ? raw
      : this.found.values.unasked(raw, took);
  }

  /**
   * What a call that hands its argument on as it is gives: that argument, where an operation makes it. The walk has it as
   * wide as what all calls of that function hand on.
   */
  #handedOn(value: PlaceId, raw: Value | undefined): Value | undefined {
    if (raw === undefined || !this.found.isRelayed(value)) return raw;
    let made = this.#handed.get(value);
    if (made === undefined) {
      const { unknown } = this.found.values;
      made = this.found.again(value, (each) => this.seen(each) ?? unknown);
      if (made === unknown) made = raw;
      this.#handed.set(value, made);
    }
    return made;
  }
  readonly #handed = Retained.map<PlaceId, Value>("InCall.handed");

  #called(site: NonNullable<ReturnType<CoreProgram["callSites"]["get"]>>, raw: Value): Value {
    const { values } = this.found;
    const { fn } = site.call;
    const returns = this.#returns.get(fn);
    const { parameters, result } = this.program.functionOf(fn);
    const bindings = returns === undefined ? null : site.bindings();
    // (a written type that says all is the contract)
    const type = this.found.asWritten(result, values.unknown);
    if (bindings === null || (type !== values.unknown && !values.leavesOpen(type))) return raw;
    const bound = new Map(bindings.map(({ formal, value }) => [formal, value]));
    const given: Given = (parameter) => {
      const value = bound.get(parameter);
      if (value !== undefined) return this.seen(value) ?? values.unknown;
      const own = this.program.parameterDefaults.get(parameter);
      return own === undefined ? undefined : (this.found.stood.get(own) ?? values.unknown);
    };
    let made = values.nothing;
    const reached: FlowNode[] = [];
    for (const { value, node } of returns!) {
      this.program.work.charge("momentSteps");
      const own = value === undefined ? undefined : this.found.seen.get(value);
      if (own === undefined) continue;
      if ((own.marks & (UNKNOWN | SUMMED)) !== 0) return raw;
      if (!this.reaches(node, parameters, given)) continue;
      reached.push(node);
      made = values.join(made, this.of(this.seen(value!)!, given));
    }
    if (made === values.nothing || made === values.unknown) return raw;
    // (a body may end without a value, whatever the `return`s of it and other calls give)
    const ends = (this.definitions.byKey.get(keyOf(result, [])) ?? []).some(
      ({ how, node }) => how === "no-value" && this.reaches(node, parameters, given),
    );
    if (ends && (raw.kinds & NULL) !== 0) made = values.join(made, values.of(NULL));
    // (an argument of an unknown kind chooses between returns of different kinds: V30 §17)
    if (kindsIn(made.kinds & ~NULL).length > 1 && this.#choosesAmong(reached, parameters))
      made = values.join(made, values.outside);
    made = values.loose(made);
    if (raw.bare === 0 || returns!.length > 1) made = values.doubted(made);
    // (what the written type itself says is as certain as before, whatever this call returns)
    return this.found.asWritten(result, made);
  }

  /**
   * What the tests before `node` leave of a parameter that the body has not changed, which may be nothing of what any call
   * brings; `undefined` for any other.
   */
  #leftAt(node: FlowNode, parameter: PlaceId): Value | undefined {
    this.program.work.charge("momentSteps");
    const at = this.found.heldAt(node, parameter);
    return at?.from === parameter || at === this.found.values.nothing ? at : undefined;
  }

  /** Whether a call may come to `node`, by the tests of its arguments' kinds before it (V30 §17). */
  public reaches(node: FlowNode, parameters: readonly PlaceId[], given: Given): boolean {
    return parameters.every((parameter) => {
      const left = this.#leftAt(node, parameter);
      const brought = left === undefined ? undefined : given(parameter);
      return brought === undefined || this.#within(brought, left!) !== this.found.values.nothing;
    });
  }

  /** Whether one call may come to both nodes: no test of an argument's kind parts them (V30 §17). */
  public meet(a: FlowNode, b: FlowNode, parameters: readonly PlaceId[]): boolean {
    return this.reaches(a, parameters, (parameter) => this.#leftAt(b, parameter));
  }

  #choosesAmong(nodes: readonly FlowNode[], parameters: readonly PlaceId[]): boolean {
    const [first, ...others] = nodes;
    return others.some((each) => !this.meet(first!, each, parameters));
  }

  /** The same text for nodes before which the tests leave the same of every parameter. */
  public testedBefore(node: FlowNode, parameters: readonly PlaceId[]): string {
    return parameters.map((parameter) => this.#leftAt(node, parameter)?.id ?? 0).join(" ");
  }

  /** The operands of an operator, or of a built-in whose result their kinds decide; `null` for any other expression. */
  #operands(place: PlaceId): readonly PlaceId[] | null {
    const c = this.program.opOf.get(place);
    if (c === undefined) return null;
    if (c.kind === "fallback") return [c.left, c.right];
    if (c.kind !== "operation" || (operatorOf(c) === null && kindedCallOf(c, this.program) === null))
      return null;
    return c.arguments;
  }

  /** The expressions that are no operation of others, from which `place` is worked out: itself where it is none. */
  // DEPTH: the operators of one expression, one within the other
  public leaves(place: PlaceId, into: PlaceId[] = []): readonly PlaceId[] {
    this.program.work.charge("momentSteps");
    const operands = this.#operands(place);
    if (operands === null) into.push(place);
    else for (const each of operands) this.leaves(each, into);
    return into;
  }

  /** What `place` gives where its leaves are what `leaf` says; the walk's own answer where that says nothing new. */
  // DEPTH: the operators of one expression, one within the other
  public after(
    place: PlaceId,
    leaf: Leaf,
    known?: Map<PlaceId, Value | undefined>,
  ): Value | undefined {
    this.program.work.charge("momentSteps");
    const raw = this.seen(place);
    const operands = raw === undefined ? null : this.#operands(place);
    if (raw === undefined || operands === null) return raw === undefined ? raw : leaf(place, raw);
    if (known?.has(place) === true) return known.get(place);
    const { values } = this.found;
    const own = new Map<PlaceId, Value>();
    let same = true;
    for (const each of operands) {
      const value = this.after(each, leaf, known) ?? values.unknown;
      own.set(each, value);
      same &&= value === this.found.seen.get(each);
    }
    const made = same ? raw : this.found.again(place, (each) => own.get(each) ?? values.unknown);
    known?.set(place, made);
    return made;
  }

  /** The parameters on which `place` hangs. */
  public hangsOn(place: PlaceId, into = new Set<PlaceId>()): Set<PlaceId> {
    for (const leaf of this.leaves(place)) this.copied(this.seen(leaf), into);
    return into;
  }

  /** The parameters that `value` or a part of it copies. */
  /** The values of a literal's cells, those of the literals in it too. */
  // DEPTH: the literals of one expression, one within the other
  public cellsOf(literal: PlaceId, into: PlaceId[] = []): readonly PlaceId[] {
    const type = this.program.hasOf.get(literal)?.[0]?.type;
    const refs =
      type?.kind === "object"
        ? (type.properties ?? []).map((each) => each.type)
        : type !== undefined && "element" in type
          ? [type.element]
          : [];
    for (const ref of refs)
      if (ref.kind === "ref")
        for (const { value, how } of this.definitions.cellDefs.get(ref.place) ?? [])
          if (value !== undefined && how !== "elements") {
            into.push(value);
            this.cellsOf(value, into);
          }
    return into;
  }

  /** A literal with each cell as `seen` has it. */
  public literal(
    literal: PlaceId,
    raw: Value,
    seen: (cell: PlaceId) => Value | undefined,
  ): Value {
    const { values } = this.found;
    const [first, ...more] = this.program.hasOf.get(literal)!;
    if (more.length > 0 || raw === values.unknown) return raw;
    const { type } = first!;
    const cell = (place: PlaceId): Value | null => {
      const [d, ...others] = this.definitions.cellDefs.get(place) ?? [];
      if (d?.value === undefined || others.length > 0 || d.how === "elements") return null;
      const own = seen(d.value);
      return own === undefined || own === this.found.seen.get(d.value)
        ? null
        : values.stored(values.copied(own));
    };
    if (type.kind === "object" && type.properties !== null) {
      let { parts } = raw;
      for (const { name, type: part } of type.properties) {
        const own = part.kind === "ref" ? cell(part.place) : null;
        if (own !== null) parts = values.trees.set(parts, values.name(propertyStep(name)), own);
      }
      return parts === raw.parts ? raw : values.with(raw, { parts });
    }
    if (type.kind !== "list" || type.element.kind !== "ref") return raw;
    const cells = this.definitions.cellDefs.get(type.element.place) ?? [];
    if (cells.length !== raw.length || cells.some((d) => d.how !== "element")) return raw;
    this.program.work.charge("momentSteps", cells.length);
    // (each cell asked once: it may be a literal itself)
    const given = cells.map(({ value }) => (value === undefined ? undefined : seen(value)));
    if (
      cells.every(
        ({ value }, at) => value !== undefined && given[at] === this.found.seen.get(value),
      )
    )
      return raw;
    const held = given.map((own) => values.stored(values.copied(own ?? values.unknown)));
    return values.with(raw, {
      element: held.reduce((sum, one) => values.join(sum, one), values.nothing),
      cells: held.reduce<Value["cells"]>((tree, one, at) => values.trees.set(tree, at, one), null),
    });
  }

  /** An element of a collection, as a part of the parameter that the collection copies. */
  public elementOf(value: Value): Value {
    const { values } = this.found;
    // (what an empty collection comes to hold later is not in it)
    if (((value.element?.marks ?? 0) & BORROWED) !== 0) return values.nothing;
    const element = values.element(value);
    return value.from < 0 || element === values.unknown || element === values.nothing || element.from >= 0
      ? element
      : values.with(element, { from: values.partFrom(value.from, "element") });
  }

  // DEPTH: `DEEPEST`: each call reads one level down
  public copied(value: Value | "none" | undefined, into = new Set<PlaceId>(), depth = 0): Set<PlaceId> {
    if (value === undefined || value === "none" || depth > DEEPEST) return into;
    const { values } = this.found;
    if ((value.has & COPIES) === 0) return into;
    this.program.work.charge("momentSteps");
    if (value.from >= 0) into.add(values.originOf(value.from).parameter);
    for (const [from] of values.waysIn(value)) if (from >= 0) into.add(values.originOf(from).parameter);
    if (value.element !== null) this.copied(value.element, into, depth + 1);
    for (const [, cell] of values.trees.entries(value.cells)) this.copied(cell, into, depth + 1);
    for (const [, part] of values.trees.entries(value.parts)) this.copied(part, into, depth + 1);
    return into;
  }

  /** `value` where the parameters it copies hold what one call brings; a number stays as wide as its place made it. */
  // DEPTH: `DEEPEST`: each call reads one level down
  public of(whole: Value, given: Given): Value {
    const { values } = this.found;
    if ((whole.has & COPIES) === 0) return whole;
    const value = values.opened(whole);
    if (value.from >= 0) {
      const part = this.#copiedIn(value.from, given);
      if (part !== undefined) return part === null ? value : this.#within(part, value);
    }
    if (value.ways !== null) {
      let made = values.nothing;
      for (const [from, own] of values.waysIn(value)) {
        const part = from < 0 ? undefined : this.#copiedIn(from, given);
        made = values.join(made, part == null ? this.of(own, given) : this.#within(part, own));
      }
      return this.#within(made, values.with(value, { ways: null }));
    }
    // (what a call brings there says itself whose it is)
    const each = (part: Value): Value =>
      value.refs === null ? this.of(part, given) : values.unchecked(this.of(part, given));
    let element = value.element === null ? null : each(value.element);
    const cells = value.length > 0 ? values.trees.each(value.cells, each, new Map()) : value.cells;
    if (cells !== value.cells) {
      const held = [...values.trees.entries(cells)].map(([, cell]) => cell);
      if (held.length === value.length)
        element = held.reduce((a, b) => values.join(a, b), values.nothing);
    }
    if (element === value.element && value.parts === null) return value;
    return values.with(value, {
      element,
      parts: values.trees.each(value.parts, each, new Map()),
      cells,
    });
  }

  /** What one call brings the part of a parameter that `from` names; `undefined` where it does not say. */
  #copiedIn(from: number, given: Given): Value | null | undefined {
    const { parameter, path } = this.found.values.originOf(from);
    const brought = given(parameter);
    return path.reduce<Value | null | undefined>(
      (at, step) => (at == null ? at : this.part(at, step)),
      brought === undefined ? undefined : this.found.asWritten(parameter, brought),
    );
  }

  public part(whole: Value, step: string): Value | null {
    const { values, names } = this.found;
    const value = values.opened(whole);
    if ((value.marks & UNKNOWN) !== 0) return value;
    if ((value.marks & OUTSIDE) !== 0) {
      // (what the script itself holds there stands beside it)
      const outside = values.outsideOf(value, step);
      const own = this.part(values.with(value, { marks: value.marks & ~OUTSIDE }), step);
      return own === null ? outside : values.join(own, outside);
    }
    if (step === EACH && (value.kinds & ~NULL) === DICT) return values.of(kindBits("string"));
    if (step === "element" || step === EACH) {
      const { element } = value;
      // (an empty collection has none)
      return element === null || (element.marks & BORROWED) !== 0 ? values.nothing : element;
    }
    const name = names.get(step);
    return name === undefined ? null : find(value.parts, name);
  }

  /** What one call brings, of the kinds that the tests before it leave. */
  // DEPTH: `DEEPEST`: each call reads one level down
  #within(brought: Value, whole: Value): Value {
    const { values } = this.found;
    const [given, value] = [values.opened(brought), values.opened(whole)];
    if ((given.marks & UNKNOWN) !== 0 || (value.marks & UNKNOWN) !== 0) return given;
    // (where the walk joins data from outside and does not say so of the value, a test left what it is)
    if ((given.marks & OUTSIDE) !== 0 && (value.marks & OUTSIDE) === 0)
      return values.with(value, { from: given.from, ways: given.ways });
    const kinds =
      (given.kinds & value.kinds) | ((given.kinds & WHOLE) !== 0 ? value.kinds & FRACTION : 0);
    if (kinds === 0 && (given.marks & OUTSIDE) === 0) return values.nothing;
    let { element } = given;
    const open = UNKNOWN | OUTSIDE | SUMMED;
    if (
      element !== null &&
      value.element !== null &&
      ((element.marks | value.element.marks) & open) === 0 &&
      element.kinds !== 0
    ) {
      element = this.#within(element, value.element);
      if (element === values.nothing && given.length > 0) return values.nothing;
    }
    return values.with(given, {
      kinds,
      element,
      ...(element === given.element ? {} : { cells: null }),
    });
  }
}
