import { compileChild, type CompileTask, runCompileTask } from "../../../compile-continuation.js";
import type { FunctionId, PlaceId } from "../../graph.js";
import { defaultOf, operatorOf } from "../contract.js";
import { writtenReader } from "../contract/value-kinds.js";
import { kindedCallOf } from "../contract/operations.js";
import { type Definition, type DefinitionIndex, keyOf } from "../definitions.js";
import type { FlowNode } from "../flow-graph.js";
import { FRACTION, kindBits, NULL, WHOLE } from "../narrowing/kind-bits.js";
import type { CoreProgram } from "../program.js";
import { propertyStep } from "../projection-steps.js";
import { Retained } from "../retained/retained.js";
import { find } from "./maps.js";
import { STEPS } from "./paths.js";
import { SpeakerFields } from "./speakers.js";
import {
  BORROWED,
  COPIES,
  HAS_SPEAKER,
  DEEPEST,
  DEFAULTED,
  DICT,
  EACH,
  LOOSE,
  MIXED,
  OUTSIDE,
  RAW,
  SUMMED,
  kindsIn,
  type Value,
  namedKinds,
  namedBare,
} from "./values.js";
import type { Found } from "./walk.js";
import { type Pass, Ways } from "./ways.js";

/*
 * TRIAL (`pj-switch`). What a value of the finished walk is in one call: the walk joins the calls of a function, and says
 * of each value which part of which parameter it is an unchanged copy of. Nothing of this goes back into the walk.
 */

/** What a parameter holds in the call that is asked about; `undefined` for one that it does not say. */
export type Given = (parameter: PlaceId) => Value | undefined;
type Argument = (parameter: PlaceId) => Value | undefined | CompileTask<Value>;
/** What an operand is where it stands, from what the walk says of it. */
type Leaf = (place: PlaceId) => CompileTask<Value>;

export class InCall {
  public readonly fields: SpeakerFields;
  readonly #returns = Retained.map<FunctionId, Definition[]>("InCall.returns");
  readonly #refined = Retained.map<PlaceId, Value>("InCall.refined");
  readonly #open = new Set<PlaceId>();
  /** The function of which each call has a place of its own, `null` for a place that all share (`Views`, once it is made). */
  public ownerOf: ((place: PlaceId) => FunctionId | null) | null = null;
  readonly #ways: Ways;

  public constructor(
    private readonly program: CoreProgram,
    private readonly definitions: DefinitionIndex,
    private readonly found: Found,
  ) {
    this.fields = new SpeakerFields(program, found, definitions);
    const functions = new Map(program.functions.map(({ id, result }) => [result, id]));
    for (const d of definitions.transferDefs) {
      const fn = functions.get(d.place);
      if (fn === undefined || !d.node.mayRun) continue;
      const own = this.#returns.get(fn);
      if (own === undefined) this.#returns.set(fn, [d]);
      else own.push(d);
    }
    this.#ways = new Ways(program, definitions, found, (value) => this.copied(found.seen.get(value)));
  }

  /** What `value` gives where it stands: the result of a call as that call's own arguments make it. */
  public seen(asked: PlaceId): Value | undefined {
    return runCompileTask(this.#seen(asked));
  }

  *#seen(value: PlaceId): CompileTask<Value | undefined> {
    const raw = (yield* this.#handedOn(value, this.found.seen.get(value))) ?? this.#skippedDefault(value);
    const site = this.program.callSites.get(value);
    if (this.program.speakerPlaces.has(value))
      return raw !== undefined && (raw.has & HAS_SPEAKER) !== 0 ? raw : this.fields.read(value);
    if (raw === undefined) return undefined;
    if (this.program.projOf.has(value)) return this.fields.read(value) ?? (yield* this.#partRead(value, raw));
    if (site === undefined && !this.program.hasOf.has(value)) return raw;
    let made = this.#refined.get(value);
    if (made !== undefined) return made;
    if (this.#open.has(value)) return raw;
    this.#open.add(value);
    made =
      site === undefined
        ? yield* this.literal(value, raw, (cell) => this.#seen(cell))
        : yield* this.#called(site, raw);
    this.#open.delete(value);
    // (inside a circle of calls the answer depends on where it was asked first)
    if (this.#open.size === 0 || made === raw) this.#refined.set(value, made);
    return made;
  }

  /** A literal hit skips evaluation, but its default must still fit (V30 §§16, 18). */
  #skippedDefault(value: PlaceId): Value | undefined {
    const { site } = this.program.place(value);
    const node = site === null ? null : this.program.exprAt(site);
    const accepted = node === null ? undefined : this.program.flow.skippedInto.get(node);
    if (accepted?.kind !== "default-accepted") return undefined;
    // Nothing runs between skipping a name and accepting the entry. Keep the call's own parameter.
    const variable = this.program.occurrenceOf.get(value);
    if (variable !== undefined && !this.program.isHost(variable)) {
      const held = this.found.heldAt(accepted, variable);
      if (held !== undefined) return held;
    }
    const { values, stood } = this.found;
    const draft = stood.get(value);
    if (draft === undefined) return undefined;
    const sum = values.with(draft, { marks: draft.marks & ~SUMMED });
    return values.closed(sum) ? sum : undefined;
  }

  /** A part read straight off a call: of what that call gives. */
  *#partRead(value: PlaceId, raw: Value): CompileTask<Value> {
    const { owner, step } = this.program.projOf.get(value)!;
    const down = STEPS.get(step.op);
    if (down === undefined || this.program.occurrenceOf.has(owner)) return raw;
    this.program.work.charge("momentSteps");
    const whole = yield* compileChild(this.#seen(owner));
    if (whole === undefined || whole === this.found.seen.get(owner)) return raw;
    const part = this.part(whole, down === "" ? step.stored : down);
    return part === null ? raw : this.#within(part, raw);
  }

  /**
   * What a call that hands its argument on as it is gives: that argument, where an operation makes it. The walk has it as
   * wide as what all calls of that function hand on.
   */
  *#handedOn(value: PlaceId, raw: Value | undefined): CompileTask<Value | undefined> {
    // (of anything else the walk itself says what it is there, by the tests before it)
    if (raw === undefined || !this.program.opOf.has(value)) return raw;
    const places = this.found.relayedBy(value);
    if (places.length === 0) return raw;
    let made = this.#handed.get(value);
    if (made === undefined) {
      const { values, took } = this.found;
      const { unknown } = values;
      made = yield* this.#again(value);
      made =
        made === unknown
          ? raw
          : places.reduce((own, place) => values.widened(own, took.get(place) ?? unknown), made);
      this.#handed.set(value, made);
    }
    return made;
  }
  readonly #handed = Retained.map<PlaceId, Value>("InCall.handed");

  *#again(value: PlaceId, operands?: ReadonlyMap<PlaceId, Value>): CompileTask<Value> {
    const task = this.found.again(value);
    let step = task.next();
    while (!step.done) {
      const each = typeof step.value === "number" ? step.value : step.value.receiver;
      const own = operands === undefined ? yield* compileChild(this.#seen(each)) : operands.get(each);
      step = task.next(own ?? this.found.values.unknown);
    }
    return step.value;
  }

  *#called(site: NonNullable<ReturnType<CoreProgram["callSites"]["get"]>>, raw: Value): CompileTask<Value> {
    const { values } = this.found;
    const bindings = this.#returns.has(site.call.fn) ? site.bindings() : null;
    if (bindings === null) return raw;
    const bound = new Map(bindings.map(({ formal, value }) => [formal, value]));
    const given: Argument = (parameter) => {
      const value = bound.get(parameter);
      if (value !== undefined) return this.#argument(value);
      const own = this.program.parameterDefaults.get(parameter);
      return own === undefined ? undefined : (this.found.stood.get(own) ?? values.unknown);
    };
    const result = (value: PlaceId) => this.#result(value, given);
    return yield* this.returned(site.call.fn, raw, given, result);
  }

  *#argument(value: PlaceId): CompileTask<Value> {
    return (yield* this.#seen(value)) ?? this.found.values.unknown;
  }

  *#result(value: PlaceId, given: Argument): CompileTask<Value | undefined> {
    const own = yield* this.#seen(value);
    return own === undefined ? own : yield* this.#of(own, given);
  }

  /**
   * What a call of `fn` gives that brings `given`, where `gives` says what the value of a `return` is in it; `raw` is what
   * the walk says of the call.
   */
  // NOT KNOWN (raw, made): only adds what may come: a `null`, or data from outside beside several kinds
  public *returned(
    fn: FunctionId,
    raw: Value,
    given: Argument,
    gives: (value: PlaceId) => CompileTask<Value | undefined>,
  ): CompileTask<Value> {
    const { values } = this.found;
    const { parameters, result } = this.program.functionOf(fn);
    const returns = this.#returns.get(fn) ?? [];
    // (a written type that says all is the contract)
    const type = this.found.asWritten(result, values.unknown);
    if (!type.unknown && !values.leavesOpen(type)) return raw;
    let made = values.none("a sum of no parts");
    const reached: FlowNode[] = [];
    const pass = yield* compileChild(this.waysOf(fn, given));
    for (const { value, node } of returns) {
      this.program.work.charge("momentSteps");
      const own = value === undefined ? undefined : this.found.seen.get(value);
      if (own === undefined) continue;
      if (own.unknown || (own.marks & SUMMED) !== 0) return raw;
      if (pass?.comes(node) === false) continue;
      reached.push(node);
      made = values.join(made, (yield* compileChild(gives(value!))) ?? values.unknown);
    }
    if (made === values.nothing || made.unknown) return raw;
    // (a body may end without a value, whatever the `return`s of it and other calls give)
    let ends = false;
    for (const { how, node } of this.definitions.byKey.get(keyOf(result, [])) ?? []) {
      if (how !== "no-value" || pass?.comes(node) === false) continue;
      ends = true;
      break;
    }
    if (ends && !raw.unknown && (namedKinds(raw) & NULL) !== 0) made = values.join(made, values.of(NULL));
    // (an argument of an unknown kind chooses between returns of different kinds: V30 §17)
    if (!made.unknown && kindsIn(namedKinds(made) & ~NULL).length > 1 && this.#choosesAmong(reached, parameters))
      made = values.join(made, values.fromOutside("made of other data from outside"));
    made = values.loose(made);
    // (a `null` that a way out may give is an error where none fits, whichever way this call takes: V30 §18)
    if (raw.unknown || namedBare(raw) === 0 || returns.length > 1) made = values.doubtedApart(made);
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

  /** Whether it hangs on what a parameter brings if a call comes to `node`. */
  public testedAt(node: FlowNode, parameter: PlaceId): boolean {
    if (this.#ways.testedBefore(node).has(parameter)) return true;
    const left = this.#leftAt(node, parameter);
    const took = this.found.took.get(parameter);
    if (left === undefined || left === this.found.values.nothing || took === undefined) return false;
    const own = (value: Value | null): string =>
      value === null ? "none" : value.unknown ? "not known" : `${namedKinds(value)} ${value.outside}`;
    const said = (value: Value): string => `${own(value)} ${own(value.element)}`;
    return said(left) !== said(took);
  }

  /** The ways of a call of `fn` that brings `given`. */
  public *waysOf(fn: FunctionId, given: Argument): CompileTask<Pass | null> {
    return yield* this.#ways.of(fn, (value) => this.#result(value, given));
  }

  /** Supply this call's calculator here so a cached pass need keep only the outcomes. */
  public surely(pass: Pass, node: FlowNode): boolean {
    return pass.surely(node, this.#ways);
  }

  /**
   * Whether one call may come to both nodes, whichever it is: what the tests before the one leave of each parameter is not
   * all taken by those before the other (V30 §17).
   */
  public meet(a: FlowNode, b: FlowNode, parameters: readonly PlaceId[]): boolean {
    return parameters.every((parameter) => {
      const [one, other] = [this.#leftAt(a, parameter), this.#leftAt(b, parameter)];
      if (one === undefined || other === undefined) return true;
      const took = this.found.took.get(parameter) ?? null;
      return this.#within(other, one, { took, fn: null }) !== this.found.values.nothing;
    });
  }

  #choosesAmong(nodes: readonly FlowNode[], parameters: readonly PlaceId[]): boolean {
    const [first, ...others] = nodes;
    return others.some((each) => !this.meet(first!, each, parameters));
  }

  /** The same text for nodes before which the tests leave the same of every parameter. */
  public testedBefore(node: FlowNode, parameters: readonly PlaceId[]): string {
    return parameters.map((parameter) => this.#leftAt(node, parameter)?.id ?? 0).join(" ");
  }

  /** An unannotated parse takes its type from its default, even as another parse's default. */
  public readerDefault(place: PlaceId): PlaceId | undefined {
    const c = this.program.opOf.get(place);
    return c?.kind === "operation" &&
      c.contract.family === "conversion" &&
      c.contract.name === "fromJson" &&
      writtenReader(this.definitions, c) === null
      ? defaultOf(c)
      : undefined;
  }

  /** The operands of an operator, or of a built-in whose result their kinds decide; `null` for any other expression. */
  #operands(place: PlaceId): readonly PlaceId[] | null {
    const c = this.program.opOf.get(place);
    if (c === undefined) return null;
    if (c.kind === "fallback") return [c.left, c.right];
    const reader = this.readerDefault(place);
    if (reader !== undefined) return [reader];
    if (c.kind !== "operation" || (operatorOf(c) === null && kindedCallOf(c, this.program) === null))
      return null;
    return c.arguments;
  }

  /** Whether `after` works a value out from its operands. */
  public isWorkedOut(place: PlaceId): boolean {
    return this.#operands(place) !== null;
  }

  /** The expressions that are no operation of others, from which `place` is worked out: itself where it is none. */
  public leaves(place: PlaceId, into: PlaceId[] = []): readonly PlaceId[] {
    const pending = [place];
    for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
      this.program.work.charge("momentSteps");
      const operands = this.#operands(next);
      if (operands === null) into.push(next);
      else for (let i = operands.length - 1; i >= 0; i -= 1) pending.push(operands[i]!);
    }
    return into;
  }

  /** What `place` gives where its leaves are what `leaf` says; the walk's own answer where that says nothing new. */
  public *after(
    place: PlaceId,
    leaf: Leaf,
    known?: Map<PlaceId, Value | undefined>,
  ): CompileTask<Value | undefined> {
    this.program.work.charge("momentSteps");
    const raw = this.seen(place);
    const operands = raw === undefined ? null : this.#operands(place);
    if (raw === undefined || operands === null) return raw === undefined ? raw : yield* compileChild(leaf(place));
    if (known?.has(place) === true) return known.get(place);
    const { values } = this.found;
    const own = new Map<PlaceId, Value>();
    let same = true;
    for (const each of operands) {
      // An unevaluated right side of `otherwise` is absent on both sides of this comparison.
      const value = yield* compileChild(this.after(each, leaf, known));
      own.set(each, value ?? values.unknown);
      same &&= value === this.found.seen.get(each);
    }
    const made = same ? raw : yield* this.#again(place, own);
    known?.set(place, made);
    return made;
  }

  /** The parameters on which `place` hangs. */
  public hangsOn(place: PlaceId, into = new Set<PlaceId>()): Set<PlaceId> {
    for (const leaf of this.leaves(place)) this.copied(this.seen(leaf), into);
    return into;
  }

  /** The values of a literal's cells, those of the literals in it too. */
  public cellsOf(literal: PlaceId, into: PlaceId[] = []): readonly PlaceId[] {
    const pending = [this.#cells(literal)];
    while (pending.length > 0) {
      const next = pending.at(-1)!.next();
      if (next.done) pending.pop();
      else {
        into.push(next.value);
        pending.push(this.#cells(next.value));
      }
    }
    return into;
  }

  *#cells(literal: PlaceId): Generator<PlaceId> {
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
          if (value !== undefined && how !== "elements") yield value;
  }

  /** A literal with each cell as `seen` has it. */
  public *literal(
    literal: PlaceId,
    raw: Value,
    seen: (cell: PlaceId) => CompileTask<Value | undefined>,
  ): CompileTask<Value> {
    const { values } = this.found;
    const [first, ...more] = this.program.hasOf.get(literal)!;
    if (more.length > 0 || raw.unknown) return raw;
    const { type } = first!;
    if (type.kind === "object" && type.properties !== null) {
      let { parts } = raw;
      for (const { name, type: part } of type.properties) {
        if (part.kind !== "ref") continue;
        const [d, ...others] = this.definitions.cellDefs.get(part.place) ?? [];
        if (d?.value === undefined || others.length > 0 || d.how === "elements") continue;
        const own = yield* compileChild(seen(d.value));
        if (own === undefined || own === this.found.seen.get(d.value)) continue;
        const stored = values.stored(values.copied(own));
        parts = values.trees.set(parts, values.name(propertyStep(name)), stored);
      }
      return parts === raw.parts ? raw : values.with(raw, { parts });
    }
    if (type.kind !== "list" || type.element.kind !== "ref") return raw;
    const cells = this.definitions.cellDefs.get(type.element.place) ?? [];
    if (cells.length !== raw.length || cells.some((d) => d.how !== "element")) return raw;
    this.program.work.charge("momentSteps", cells.length);
    // (each cell asked once: it may be a literal itself)
    const given: (Value | undefined)[] = [];
    for (const { value } of cells)
      given.push(value === undefined ? undefined : yield* compileChild(seen(value)));
    if (
      cells.every(
        ({ value }, at) => value !== undefined && given[at] === this.found.seen.get(value),
      )
    )
      return raw;
    const held = given.map((own) => values.stored(values.copied(own ?? values.unknown)));
    return values.with(raw, {
      element: held.reduce((sum, one) => values.join(sum, one), values.none("a sum of no parts")),
      cells: held.reduce<Value["cells"]>((tree, one, at) => values.trees.set(tree, at, one), null),
    });
  }

  /** An element of a collection, as a part of the parameter that the collection copies. */
  public elementOf(value: Value): Value {
    const { values } = this.found;
    // (what an empty collection comes to hold later is not in it)
    if (((value.element?.marks ?? 0) & BORROWED) !== 0) return values.none("the collection holds none");
    const element = values.element(value);
    return value.from < 0 || element.unknown || element === values.nothing || element.from >= 0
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
    return runCompileTask(this.#of(whole, given));
  }

  *#of(whole: Value, given: Argument): CompileTask<Value> {
    const { values } = this.found;
    if ((whole.has & COPIES) === 0) return whole;
    const value = values.opened(whole);
    if (value.from >= 0) {
      const part = yield* this.#copiedIn(value.from, given);
      if (part !== undefined) return part === null ? value : this.#within(part, value, this.#tookAt(value.from));
    }
    if (value.ways !== null) {
      let made = values.none("a sum of no parts");
      for (const [from, own] of values.waysIn(value)) {
        const part = from < 0 ? undefined : yield* this.#copiedIn(from, given);
        made = values.join(made, part == null ? yield* compileChild(this.#of(own, given)) : this.#within(part, own, this.#tookAt(from)));
      }
      const own = this.#within(made, values.with(value, { ways: null }));
      // Substitution keeps the expression's rule: a known fallback types the result, a computed key stays open.
      if ((value.marks & DEFAULTED) !== 0) return values.with(own, { marks: own.marks | DEFAULTED });
      return (value.marks & LOOSE) === 0 ? own : values.loose(own);
    }
    // (what a call brings there says itself whose it is)
    const each = (part: Value) => this.#partOf(part, given, value.refs !== null);
    let element = value.element === null ? null : yield* compileChild(each(value.element));
    const cells = value.length === null ? value.cells : yield* values.trees.eachTask(value.cells, each, new Map());
    if (cells !== value.cells) {
      const held = [...values.trees.entries(cells)].map(([, cell]) => cell);
      if (held.length === value.length)
        element = held.reduce((a, b) => values.join(a, b), values.none("a sum of no parts"));
    }
    if (element === value.element && value.parts === null) return value;
    return values.with(value, {
      element,
      parts: yield* values.trees.eachTask(value.parts, each, new Map()),
      cells,
    });
  }

  *#partOf(part: Value, given: Argument, unchecked: boolean): CompileTask<Value> {
    const own = yield* this.#of(part, given);
    return unchecked ? this.found.values.unchecked(own) : own;
  }

  /** What one call brings the part of a parameter that `from` names; `undefined` where it does not say. */
  *#copiedIn(from: number, given: Argument): CompileTask<Value | null | undefined> {
    const { parameter, path } = this.found.values.originOf(from);
    const brought = yield* argumentOf(given(parameter));
    return path.reduce<Value | null | undefined>(
      (at, step) => (at == null ? at : this.part(at, step)),
      brought === undefined ? undefined : this.found.asWritten(parameter, brought),
    );
  }

  /** What the part of a parameter that `from` names holds over all calls, and of which function it is. */
  #tookAt(from: number): Took {
    const { parameter, path } = this.found.values.originOf(from);
    const all = this.found.took.get(parameter) ?? null;
    const took = path.reduce<Value | null>((at, step) => (at === null ? at : this.part(at, step)), all);
    const { kind } = this.program.place(parameter);
    return { took, fn: kind.kind === "parameter" ? kind.fn : null };
  }

  public part(whole: Value, step: string): Value | null {
    const { values, names } = this.found;
    const value = values.opened(whole);
    if (value.unknown) return value;
    if (value.outside) {
      // (what the script itself holds there stands beside it)
      const outside = values.outsideOf(value, step);
      const own = this.part(values.with(value, { marks: value.marks & ~OUTSIDE }), step);
      return own === null ? outside : values.join(own, outside);
    }
    if (step === EACH && (value.kinds & ~NULL) === DICT) return values.of(kindBits("string"));
    if (step === "element" || step === EACH) {
      const { element } = value;
      // (an empty collection has none)
      return element === null || (element.marks & BORROWED) !== 0 ? values.none("the collection holds none") : element;
    }
    const name = names.get(step);
    return name === undefined ? null : find(value.parts, name);
  }

  /** What one call brings, of the kinds that the tests before it leave of what all calls bring. */
  // NOT KNOWN (took, given, value): asked above: `unnamed` lets through what the walk cannot name
  // DEPTH: `DEEPEST`: each call reads one level down
  #within(brought: Value, whole: Value, { took, fn }: Took = { took: null, fn: null }): Value {
    const { values } = this.found;
    const [given, value] = [values.opened(brought), values.opened(whole)];
    if (given.unknown || value.unknown) return given;
    // (where the walk joins data from outside and does not say so of the value, a test left what it is)
    if (given.outside && !value.outside)
      return values.with(value, { from: given.from, ways: given.ways });
    // (what came from outside in some call may be of a kind that this one brings and the walk does not name; one that it
    // names for the calls and not here, a test took)
    const unnamed = !value.outside ? 0 : ~(NULL | (took === null || took.unknown ? 0 : namedKinds(took)));
    const kinds =
      (namedKinds(given) & (namedKinds(value) | unnamed)) | ((namedKinds(given) & WHOLE) !== 0 ? namedKinds(value) & FRACTION : 0);
    if (kinds === 0 && !given.outside) return values.none("no value passes the test");
    let { element } = given;
    if (
      element !== null &&
      value.element !== null &&
      element.known &&
      value.element.known &&
      ((element.marks | value.element.marks) & SUMMED) === 0 &&
      element.kinds !== 0
    ) {
      element = this.#within(element, value.element, { took: took?.element ?? null, fn });
      if (element === values.nothing && given.length !== null && given.length > 0)
        return values.none("what it is made of never comes");
    }
    const made = values.with(given, {
      kinds,
      // (what the walk says may come and no more, a call does not bring for certain)
      bare: namedBare(given) & ~(namedKinds(value) & ~namedBare(value)),
      element,
      refs: this.#checkedSince(given, value, fn),
      ...(element === given.element ? {} : { cells: null }),
    });
    // (where the walk has no way that brings a whole one alone, there is none in a call either)
    return (made.marks & ~(given.marks | value.marks) & MIXED) === 0
      ? made
      : values.with(made, { marks: made.marks & ~MIXED });
  }

  /**
   * The places that checked what one call brings: those that the call names, and those that did since in the function
   * `fn`, which `value` names for all calls. Where all ways lead by one of these, what the call names is over.
   */
  #checkedSince({ refs }: Value, value: Value, fn: FunctionId | null): Value["refs"] {
    const { values } = this.found;
    if (value.refs === null || !value.outside || this.ownerOf === null) return refs;
    let since: Value["refs"] = null;
    let isOver = true;
    for (const [ref, one] of values.trees.entries(value.refs)) {
      const { place } = values.refs[ref]!;
      const owner = place < 0 ? undefined : this.ownerOf(place as PlaceId);
      if ((owner === null || (owner !== undefined && owner === fn)) && find(refs, ref) === null)
        since = values.trees.set(since, ref, one);
      else isOver = false;
    }
    if (since === null || isOver) return since ?? refs;
    if (refs === null) return values.trees.set(since, RAW, values.none("only the key counts"));
    for (const [ref, one] of values.trees.entries(refs)) since = values.trees.set(since, ref, one);
    return since;
  }
}

/** What the calls bring a parameter or a part of one, and the function of which it is. */
interface Took {
  readonly took: Value | null;
  readonly fn: FunctionId | null;
}

function* argumentOf(own: ReturnType<Argument>): CompileTask<Value | undefined> {
  return own === undefined || "id" in own ? own : yield* compileChild(own);
}
