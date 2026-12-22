import type { PlaceId } from "../../graph.js";
import type { CorePass } from "../answers.js";
import { unknownItem } from "../contract/kinds.js";
import { keyOf, keyPlace, sortCost } from "../definitions.js";
import type { FlowNode } from "../flow-graph.js";
import {
  firstWriter,
  joinedItems,
  makeItem,
  mergeItems,
  REASON,
  type Item,
  type Writer,
} from "../items.js";
import type { ValueConstraint } from "../program.js";
import type { AnalysisInput } from "../region/input.js";
import { Retained } from "../retained/retained.js";
import { sharing } from "../sharing.js";
import type { Work } from "../solver.js";

/** A closed term's objects (`shapeOf`): their first properties, borrowed, and the earliest of them. */
interface Shape {
  readonly names: readonly string[];
  readonly writer: Writer | null;
}

/** A binding's closed initializer (`bindingProof`): where it is stored, its literal's shape and that one's names. */
interface Proof {
  readonly node: FlowNode;
  readonly shape: Shape;
  readonly names: ReadonlySet<string>;
}

/** A closed term (`termOf`): its shape, and for a read the proof every read of its binding shares, else `null`. */
interface Term {
  readonly shape: Shape;
  readonly read: Proof | null;
}

/** A run's reads of one binding: the first one's position and their number. Each answers as the others (`termOf`). */
interface Reads {
  readonly proof: Proof;
  readonly first: number;
  count: number;
}

/**
 * A root's indexed run: its terms in source order; per first property the positions of the literals holding it (a
 * literal stands once, in one run); per binding read its reads (`reads` by their first position, `byWriter` by their
 * earliest object, `groupOf` by proof), whose properties are never posted, so a binding of k properties read k times is
 * k positions, not k² postings (#1384); per property asked, the bindings holding it in first-read order
 * (`holding`, found once: `holdersOf`); and per position the first literal at or after it and a literal's earliest
 * object (a read's `null`). A run's literals are list literals among its `+` operands, which only binary expressions
 * (left before right) and compound assignments (whose current value is a read) make, so in its order their texts are
 * disjoint and ascending: the earliest object of a range's literals is its first literal's (`firstWriter`).
 */
interface Run {
  readonly terms: readonly PlaceId[];
  readonly holders: ReadonlyMap<string, readonly number[]>;
  readonly reads: readonly Reads[];
  readonly byWriter: readonly Reads[];
  readonly groupOf: ReadonlyMap<Proof, Reads>;
  readonly holding: Map<string, ReadonlySet<Reads>>;
  readonly nextLiteral: readonly number[];
  readonly writers: readonly (Writer | null)[];
}

/** What an index shares in its pass once made: proofs per literal, binding and term, and every root's run. */
interface Indexed {
  /** The roots a store or an add below them changes. */
  readonly below: ReadonlySet<PlaceId>;
  readonly shapes: Map<PlaceId, Shape | null>;
  readonly bindings: Map<PlaceId, Proof | null>;
  readonly terms: Map<PlaceId, Term | null>;
  /** Per first property, the closed bindings holding it, each once in the pass (`bindingProof`). */
  readonly bindingsHolding: Map<string, Proof[]>;
  /** Per root, its run; `null` for a run that is not indexed. */
  readonly runs: Map<PlaceId, Run | null>;
}

/**
 * A pass's state of the index (`Contract.plusIndex`): the first property any `+` was asked at, per root the first other
 * one, and the index once a root is asked at a second other one (`plusRun`).
 */
export interface PlusIndex {
  readonly seed: string;
  readonly seen: Map<PlaceId, string>;
  indexed: Indexed | null;
}

/** The steps the index's queries took so far in this process (`visit`), each charged before it is taken (#1562). */
let visits = 0;

export function plusIndexVisits(): number {
  return visits;
}

/** Steps of a query, charged before they run (the holder bound): every query step is one. */
function visit(program: AnalysisInput, steps = 1): void {
  visits += steps;
  program.work.charge("indexSteps", steps);
}

/** Whether a value is a `+` of two operands, which a run may hold (`plusRun`). */
export function isPlusValue(pass: CorePass, value: PlaceId): boolean {
  return isPlus(pass.program.opOf.get(value));
}

function isPlus(
  c: ValueConstraint | undefined,
): c is Extract<ValueConstraint, { readonly kind: "operation" }> {
  return (
    c?.kind === "operation" &&
    c.contract.family === "operator" &&
    c.contract.name === "+" &&
    c.arguments.length === 2
  );
}

/**
 * A root's indexed run, asked below its elements at the property `step` on one side (`exact`: the value side). A run
 * is a `+` no `+` takes as an operand, its root, with every `+` below it through their operands; only its root answers
 * from the index, every `+` below it keeps its walk. It keeps its root's walk until its root is asked at a third
 * property: the pass's first one, asked of any `+`, and a first other one per root cost a walk each, which stays
 * linear; a second other one indexes the run, which from then on answers each property its root is asked at, the
 * first included. `null` where the walk answers: before that, below a root, for a run whose walk on that side the
 * collapse already answers (`collapsed`), or for a run admission rejected an operand of (`joinElements`) or with a
 * term that is not closed (`termOf`), which is found once.
 */
export function plusRun(pass: CorePass, value: PlaceId, step: string, exact: boolean): Run | null {
  const { program, contract } = pass;
  if (!isPlus(program.opOf.get(value)) || step.includes("#")) return null;
  let state = contract.plusIndex;
  if (state === null) {
    contract.keep(3);
    state = Retained.record<PlusIndex>("PlusIndex", {
      seed: step,
      seen: Retained.map<PlaceId, string>("PlusIndex.seen"),
      indexed: null,
    });
    contract.plusIndex = Retained.held(contract, state);
  }
  const known = state.indexed?.runs.get(value);
  if (known !== undefined) return known;
  if (step === state.seed || !isRoot(program, value)) return null;
  const first = state.seen.get(value);
  if (first === undefined) {
    contract.keep(2);
    state.seen.set(value, step);
    return null;
  }
  return first === step || collapsed(pass, value, exact)
    ? null
    : runOf(pass, state.indexed ?? indexed(pass, state), value);
}

/** Whether no `+` takes a value as an operand: a run's root (`plusRun`). */
function isRoot(program: AnalysisInput, value: PlaceId): boolean {
  for (const use of program.consumersOf.get(value) ?? [])
    if (use.kind === "operand" && isPlus(use.operation)) return false;
  return true;
}

/**
 * Whether a run is one class along its left operands down to its terms on one side, the sharing on: its root answers
 * below its elements as its third, whose walk reads three `+` and four terms, so each property its root is asked at
 * costs a few steps, and an index would only add its own work.
 */
function collapsed(pass: CorePass, root: PlaceId, exact: boolean): boolean {
  if (!sharing()) return false;
  const { program, contract } = pass;
  const operands = (value: PlaceId): readonly PlaceId[] | null => {
    const c = program.opOf.get(value);
    return isPlus(c) ? c.arguments : null;
  };
  const third = contract.plusRepeatOf(root, exact);
  if (third === root) return false;
  const own = operands(third)!;
  const second = operands(own[0]!);
  const first = second === null ? null : operands(second[0]!);
  return (
    first !== null &&
    [first[0]!, first[1]!, second![1]!, own[1]!].every((operand) => operands(operand) === null)
  );
}

/** The index's shared parts, made at its first run. */
function indexed(pass: CorePass, state: PlusIndex): Indexed {
  const { program, contract } = pass;
  const below = Retained.set<PlaceId>("PlusIndex.below");
  contract.keep(5);
  for (const key of pass.definitions.byKey.keys()) {
    program.work.charge("indexSteps");
    if (!key.endsWith("|")) below.add(keyPlace(key));
  }
  contract.keep(below.size);
  state.indexed = {
    below,
    shapes: Retained.map("PlusIndex.shapes"),
    bindings: Retained.map("PlusIndex.bindings"),
    terms: Retained.map("PlusIndex.terms"),
    bindingsHolding: Retained.map("PlusIndex.bindingsHolding"),
    runs: Retained.map("PlusIndex.runs"),
  };
  return state.indexed;
}

/**
 * The run of a root (`plusRun`) indexed: published once its positions, groups and tables are complete and kept, so a
 * stop while it is made leaves no run; a run that is not indexed is found once.
 */
function runOf(pass: CorePass, ix: Indexed, root: PlaceId): Run | null {
  const { program, contract, lists } = pass;
  const work = program.work;
  const terms: PlaceId[] = [];
  const kinds: Term[] = [];
  const stack: PlaceId[] = [root];
  let closed = true;
  while (stack.length > 0) {
    const top = stack.pop()!;
    work.charge("indexSteps");
    const c = program.opOf.get(top);
    if (isPlus(c)) {
      if (!c.arguments.every((operand) => lists.joined(operand))) closed = false;
      stack.push(c.arguments[1]!, c.arguments[0]!);
      continue;
    }
    const term = termOf(pass, ix, top);
    if (term === null) closed = false;
    else {
      terms.push(top);
      kinds.push(term);
    }
  }
  contract.keep(2 + terms.length);
  if (!closed) {
    ix.runs.set(root, null);
    return null;
  }
  const holders = Retained.map<string, number[]>("PlusIndex.run.holders");
  const groupOf = Retained.map<Proof, Reads>("PlusIndex.run.groupOf");
  const reads: Reads[] = [];
  for (const [index, { shape, read }] of kinds.entries()) {
    work.charge("indexSteps");
    if (read !== null) {
      let group = groupOf.get(read);
      if (group === undefined) {
        contract.keep(3);
        groupOf.set(read, (group = { proof: read, first: index, count: 0 }));
        reads.push(group);
      }
      group.count += 1;
      contract.keep(1);
      continue;
    }
    for (const name of shape.names) {
      work.charge("indexSteps");
      let list = holders.get(name);
      if (list === undefined) holders.set(name, (list = []));
      list.push(index);
      contract.keep(1);
    }
  }
  work.charge("indexSteps", sortCost(reads.length));
  contract.keep(reads.length);
  const byWriter = [...reads].sort((a, b) =>
    a === b
      ? 0
      : firstWriter(a.proof.shape.writer, b.proof.shape.writer) === a.proof.shape.writer
        ? -1
        : 1,
  );
  contract.keep(holders.size + 2 * terms.length + 2);
  const writers: (Writer | null)[] = new Array<Writer | null>(terms.length).fill(null);
  const nextLiteral: number[] = new Array<number>(terms.length + 1);
  nextLiteral[terms.length] = terms.length;
  for (let index = terms.length - 1; index >= 0; index -= 1) {
    work.charge("indexSteps");
    const literal = kinds[index]!.read === null;
    if (literal) writers[index] = kinds[index]!.shape.writer;
    nextLiteral[index] = literal ? index : nextLiteral[index + 1]!;
  }
  const run: Run = {
    terms,
    holders,
    reads,
    byWriter,
    groupOf,
    holding: Retained.map("PlusIndex.run.holding"),
    nextLiteral,
    writers,
  };
  ix.runs.set(root, run);
  return run;
}

/**
 * The bindings a run reads that hold a property, in first-read order, found once per run and property: by the run's
 * own, or where the pass's bindings holding it (`bindingsHolding`) and a sort of those the run reads cost less, by
 * those; each step charged before it runs. The holder bound's one exception: at most the run's own bindings once per
 * run and property, the walk of the run that the index replaces costing as much.
 */
function holdersOf(pass: CorePass, ix: Indexed, run: Run, step: string): ReadonlySet<Reads> {
  const known = run.holding.get(step);
  if (known !== undefined) return known;
  const { program, contract } = pass;
  const found: Reads[] = [];
  const proofs = ix.bindingsHolding.get(step) ?? [];
  if (run.reads.length <= proofs.length + sortCost(proofs.length))
    for (const group of run.reads) {
      visit(program);
      if (group.proof.names.has(step)) found.push(group);
    }
  else {
    for (const proof of proofs) {
      visit(program);
      const group = run.groupOf.get(proof);
      if (group !== undefined) found.push(group);
    }
    visit(program, sortCost(found.length));
    found.sort((a, b) => a.first - b.first);
  }
  contract.keep(2 + found.length);
  const holding = Retained.set("PlusIndex.run.holding[]", found);
  run.holding.set(step, holding);
  return holding;
}

/**
 * A term of a run as a closed shape: a list literal's (`shapeOf`), or a read's whose binding's closed initializer
 * (`bindingProof`) dominates its node, so that initializer is its reaching definition: every such read of one
 * binding has its value, untested, so it answers as the others at every path. `null` for any other term.
 */
function termOf(pass: CorePass, ix: Indexed, value: PlaceId): Term | null {
  const known = ix.terms.get(value);
  if (known !== undefined) return known;
  const { program, contract } = pass;
  program.work.charge("indexSteps");
  const binding = program.occurrenceOf.get(value);
  let term: Term | null;
  if (binding === undefined) {
    const shape = shapeOf(pass, ix, value);
    term = shape === null ? null : { shape, read: null };
  } else {
    const proof = bindingProof(pass, ix, binding);
    const node = program.occNode.get(value) ?? null;
    term =
      proof !== null && node !== null && program.dom.dominates(proof.node, node)
        ? { shape: proof.shape, read: proof }
        : null;
  }
  contract.keep(2 + (term === null ? 0 : 2));
  ix.terms.set(value, term);
  return term;
}

/**
 * A binding whose reads may be closed terms: its one definition, the only one `definitionsOf` lists, a whole
 * initializer of a closed literal (`shapeOf`), no written type, no test of it and no store below it. `null` otherwise.
 */
function bindingProof(pass: CorePass, ix: Indexed, binding: PlaceId): Proof | null {
  const known = ix.bindings.get(binding);
  if (known !== undefined) return known;
  const { program, contract, definitions, lists, guards } = pass;
  const key = keyOf(binding, []);
  const own = definitions.byKey.get(key) ?? [];
  const live = lists.definitionsOf(key).list;
  const kind = program.place(binding).kind;
  let proof: Proof | null = null;
  if (
    guards.untested(binding) &&
    !ix.below.has(binding) &&
    own.length === 1 &&
    live.length === 1 &&
    live[0] === own[0] &&
    own[0]!.kind === "whole" &&
    own[0]!.how === "initializer" &&
    own[0]!.value !== undefined &&
    kind.kind === "binding" &&
    kind.written === null
  ) {
    const shape = shapeOf(pass, ix, own[0]!.value);
    if (shape !== null) {
      // (its names once per binding, whatever reads it: as a set, and posted in the pass)
      program.work.charge("indexSteps", 2 * shape.names.length);
      contract.keep(3 + 3 * shape.names.length);
      proof = {
        node: own[0]!.node,
        shape,
        names: Retained.set("PlusIndex.proof.names", shape.names),
      };
      for (const name of shape.names) {
        let list = ix.bindingsHolding.get(name);
        if (list === undefined)
          ix.bindingsHolding.set(name, (list = Retained.array("PlusIndex.bindingsHolding[]")));
        list.push(proof);
      }
    }
  }
  contract.keep(2);
  ix.bindings.set(binding, proof);
  return proof;
}

/**
 * A list literal whose elements answer from it alone at every property: at least one element, each an object, and
 * nothing below it but literals' own terms (no read, computed value, reference kind or element without a cell). `null`
 * for any other value.
 */
function shapeOf(pass: CorePass, ix: Indexed, literal: PlaceId): Shape | null {
  const known = ix.shapes.get(literal);
  if (known !== undefined) return known;
  const { program, contract } = pass;
  program.work.charge("indexSteps");
  const shape = closedShape(pass, literal);
  contract.keep(2);
  ix.shapes.set(literal, shape);
  return shape;
}

function closedShape(pass: CorePass, literal: PlaceId): Shape | null {
  const { program, contract } = pass;
  const kind = program.ownPlaces[literal]?.kind;
  if (kind?.kind !== "value" || kind.node !== "listLiteral") return null;
  const root = contract.literalIndex(literal).root;
  const element = root.children.get("element");
  if (
    root.terms.size !== 1 ||
    !root.terms.has("list") ||
    element === undefined ||
    element.terms.size !== 1 ||
    !element.terms.has("object") ||
    element.objects === null ||
    element.objects.list.length === 0 ||
    element.empty
  )
    return null;
  const pending = [root];
  while (pending.length > 0) {
    const node = pending.pop()!;
    program.work.charge("indexSteps");
    if (
      node.reads.length > 0 ||
      node.exact.length > 0 ||
      node.others.length > 0 ||
      node.reference ||
      node.empty
    )
      return null;
    for (const child of node.children.values()) pending.push(child);
  }
  const names = [...element.children.keys()];
  let writer: Writer | null = null;
  for (const object of element.objects.list) {
    program.work.charge("indexSteps");
    writer = firstWriter(writer, object.token);
  }
  contract.keep(2 + names.length);
  return { names, writer };
}

/** A term's answer where it stands in its run. */
interface Part {
  readonly at: number;
  readonly items: readonly Item[];
}

/** Two lists of parts each in their terms' order merged in it, no two at one position: one step per part. */
function merged(a: readonly Part[], b: readonly Part[]): Part[] {
  const out: Part[] = [];
  for (let i = 0, j = 0; i < a.length || j < b.length;)
    out.push(j === b.length || (i < a.length && a[i]!.at < b[j]!.at) ? a[i++]! : b[j++]!);
  return out;
}

/**
 * long-comment -- an indexed run's answer and its charged steps: an invariant the work bound tests read
 * A run's root (`plusRun`) below its elements at a property, as its operands' walk answers there (`plusElements`):
 * each literal holding the property and the first read of each binding holding it by `read`, its side's own answer,
 * and the terms whose objects all lack it as their earliest object's missing property, at that property or below
 * it, with the side's context, where the first of them stands; merged in the terms' order (a kind keeps its first
 * item's place, so a read again and a missing property again add nothing), as a join merges them (`joinedItems`).
 * Its steps are the holder bound's: one per literal and binding holding the property and
 * per item of their answers, and one in each order of the run's bindings to the first lacking it, each charged before
 * it runs (`visit`), its fixed work on one more: a gap and a merged part each on the step of their holder, the last gap
 * and the missing item on the fixed one. `null` where the walk answers: a path not below an element's property, a `+`
 * that is no indexed root, or a term's answer with an element step's mark.
 */
export function* indexedPlus(
  pass: CorePass,
  value: PlaceId,
  rest: readonly string[],
  exact: boolean,
  read: (term: PlaceId) => Work<readonly Item[]>,
): Work<Item[] | null> {
  if (rest.length < 2 || rest[0] !== "element") return null;
  const step = rest[1]!;
  const run = plusRun(pass, value, step, exact);
  if (run === null) return null;
  const { program } = pass;
  visit(program);
  const length = run.terms.length;
  const literals: Part[] = [];
  const bindings: Part[] = [];
  let missingAt = length;
  let missingWriter: Writer | null = null;
  let empty = 0;
  const lacking = (at: number, writer: Writer | null): void => {
    missingAt = Math.min(missingAt, at);
    missingWriter = firstWriter(missingWriter, writer);
  };
  const holders = run.holders.get(step) ?? [];
  let at = 0;
  const gap = (to: number): void => {
    const first = run.nextLiteral[at]!;
    if (first < to) lacking(first, run.writers[first]!);
  };
  for (const holder of holders) {
    visit(program);
    gap(holder);
    const items = yield* read(run.terms[holder]!);
    visit(program, items.length);
    if (items.some((item) => item.tag === "empty")) return null;
    literals.push({ at: holder, items });
    if (items.length === 0) empty += 1;
    at = holder + 1;
  }
  gap(length);
  const holding = holdersOf(pass, pass.contract.plusIndex!.indexed!, run, step);
  for (const group of holding) {
    visit(program);
    const items = yield* read(run.terms[group.first]!);
    visit(program, items.length);
    if (items.some((item) => item.tag === "empty")) return null;
    bindings.push({ at: group.first, items });
    if (items.length === 0) empty += group.count;
  }
  for (const group of run.byWriter) {
    visit(program);
    if (!holding.has(group)) {
      lacking(group.first, group.proof.shape.writer);
      break;
    }
  }
  for (const group of run.reads) {
    visit(program);
    if (!holding.has(group)) {
      lacking(group.first, null);
      break;
    }
  }
  const missing: Part[] = [];
  if (missingAt < length) {
    const item = exact
      ? makeItem("unknown", missingWriter, { reasons: REASON.missing, context: "missing" })
      : unknownItem(REASON.missing, missingWriter);
    missing.push({ at: missingAt, items: [item] });
  }
  const items = mergeItems(
    merged(merged(literals, bindings), missing).flatMap((part) => part.items),
    program.scope,
  );
  return joinedItems(items, length - empty, rest, program.scope);
}
