import type { Expression } from "../../../ast.js";
import { expressionChildren, unwrap } from "../../../expression-children.js";
import type { PlaceId } from "../../graph.js";
import { conditionShape } from "../../narrowing-shapes.js";
import { keepText, keptText } from "../budget.js";
import {
  isCursor,
  keptKey,
  keptPrefixes,
  keyBelowText,
  keyOf,
  keyPath,
  keyPlace,
  KeyTrie,
  recordKey,
  sortCost,
  type Key,
} from "../definitions.js";
import type { Callable, FlowNode } from "../flow-graph.js";
import type { Item } from "../items.js";
import type { CorePass } from "../answers.js";
import { NarrowingIndex, provedTypeTests, switchForms } from "../narrowing/narrowings.js";
import { NarrowingEvents } from "../narrowing/events.js";
import { NarrowingRoutes } from "../narrowing/routes.js";
import { ProofTransport } from "../narrowing/transport.js";
import { placeAt } from "../program.js";
import type { AnalysisInput } from "../region/input.js";
import { amend, Retained } from "../retained/retained.js";

/*
 * The guard index of the type core: a read of key k is guarded inside a branch of its own callable whose condition
 * tests k or a path holding k (a null comparison, a type test or a comparison `<`, `<=`, `>`, `>=`, at a truth
 * position: through `and`, `or` and `not`; a `switch` on it), in the code after a branch that tests it and always
 * leaves (the way past the test is a branch entry of its own), and in the right operand of an `and` or `or` whose left
 * operand tests it. Guards are indexed per tested key: a read asks its key and each prefix, a binary search each, never
 * a root's other keys and never an `and` chain's other tests.
 */

/** A list of guard regions sorted by where they start, with the running maximum of where they end. */
interface Regions<T> {
  readonly list: readonly T[];
  readonly ends: readonly number[];
}

/** A region of an `and`/`or`'s right operands, from a test's end to the end of the outermost logical: text offsets. */
export interface OperandRegion {
  readonly start: number;
  readonly end: number;
}

/**
 * Guard regions of several tested keys, each labelled by its key's path below a common key, sorted by where they start:
 * laminar (two regions nest or lie apart: dominator subtrees, logical operands), so each has the nearest region holding
 * it and a skew-binary jump up that chain, along which the ends only grow (`#holding`). `laminar` is false where two
 * regions overlap without nesting; each label's own regions are then asked.
 */
interface Nest {
  readonly starts: readonly number[];
  readonly ends: readonly number[];
  readonly labels: readonly string[];
  readonly parents: readonly number[];
  readonly jumps: readonly number[];
  readonly laminar: boolean;
}

const COMPARISONS: ReadonlySet<string> = new Set(["<", "<=", ">", ">="]);
const NO_PLACES: ReadonlySet<PlaceId> = new Set();

/**
 * The operands a test at a truth position tests: a null comparison's, a type test's, a comparison's. An ordering
 * (`COMPARISONS`) only marks its operands as guarded; it narrows nothing (`testForm`, `narrowing/narrowings.ts`).
 */
function testedOperands(expression: Expression): readonly Expression[] {
  const shape = conditionShape(expression);
  if (shape.kind === "null") return [shape.node.left, shape.node.right];
  if (shape.kind === "type") return [shape.tested];
  const node = unwrap(expression);
  return node.kind === "binaryExpression" && COMPARISONS.has(node.operator)
    ? [node.left, node.right]
    : [];
}

export class GuardIndex {
  /** Per tested key and callable, the entries of the branches its tests guard. */
  readonly #branches = Retained.map<Key, Map<Callable | null, Regions<FlowNode>>>(
    "GuardIndex.#branches",
  );
  /** `#branches` without a `while`'s ways out, per key that guards one (`narrowed`). */
  readonly #arms = Retained.map<Key, Map<Callable | null, Regions<FlowNode>>>("GuardIndex.#arms");
  /** Per tested key and file, the right-operand regions its tests guard. */
  readonly #operands = Retained.map<Key, Map<number, Regions<OperandRegion>>>(
    "GuardIndex.#operands",
  );
  /** Per tested key, the callables its operand regions stand in. */
  readonly #operandCallables = Retained.map<Key, Set<Callable | null>>(
    "GuardIndex.#operandCallables",
  );
  /** The tested keys, as a trie. */
  readonly #tested: KeyTrie;
  /** The keys with a tested key strictly below them: a copy of one carries its read as a mark. */
  readonly belowTested = Retained.set<Key>("GuardIndex.belowTested");
  /** Per key, the tested keys strictly below it, and the guard regions of those keys once asked (`guardedBelow`). */
  readonly #testedUnder = Retained.map<Key, Key[]>("GuardIndex.#testedUnder");
  /** Per read, the tested paths below it whose regions hold it (`guardedBelowRead`). */
  readonly #belowReads = Retained.map<PlaceId, readonly string[]>("GuardIndex.#belowReads");
  readonly #nests = Retained.map<
    Key,
    { readonly branches: Map<Callable | null, Nest>; readonly operands: Map<number, Nest> }
  >("GuardIndex.#nests");
  /**
   * The tested keys q below each key, per relative path q, and the longest such path; by place, the operand regions;
   * and the nests' count: what it fills on its first question, in a record (#1072 1b).
   */
  readonly #lazy = Retained.record<{
    testedRelative: Map<string, Set<Key>> | null;
    byPlace: ReadonlyMap<PlaceId, ReadonlyMap<number, Regions<OperandRegion>>> | null;
    testedLength: number;
    nestCount: number;
    plainTests: Map<Callable | null, Set<PlaceId> | null> | null;
  }>("GuardIndex.lazy", {
    testedRelative: null,
    byPlace: null,
    testedLength: 0,
    nestCount: 0,
    plainTests: null,
  });
  /** Every step of a tested key's path (`testedSteps`). */
  readonly #testedSteps = Retained.set<string>("GuardIndex.#testedSteps");
  #narrowing: NarrowingIndex | null = null;
  #queries: {
    readonly events: NarrowingEvents;
    readonly routes: NarrowingRoutes;
    readonly transport: ProofTransport;
  } | null = null;

  public constructor(readonly program: AnalysisInput) {
    // (its narrowing indexes, `#narrowing` and `#queries`, are not exposed: outside the recorder's domain in #1072 1b)
    Retained.owner(this, "GuardIndex", (index) => ({ tested: index.#tested }));
    const work = program.work;
    const flow = program.flow;
    this.#tested = new KeyTrie(
      work,
      "eventSteps",
      // (#1072 R26: captures `this`, an owner)
      Retained.closure(
        "GuardIndex.tested",
        () => new Set([...this.#branches.keys(), ...this.#operands.keys()]),
      ),
    );
    const branches = new Map<Key, Map<Callable | null, FlowNode[]>>();
    const waysOut = new Map<Key, Set<FlowNode>>();
    for (const [uses, conditions] of [
      [flow.conditionUses, true],
      [flow.switchUses, false],
    ] as const)
      for (const use of uses) {
        const node = program.exprAt({
          file: use.file,
          start: use.operand.span.start.offset,
          end: use.operand.span.end.offset,
        });
        if (node === null || !program.reached(node)) continue;
        // (its tests read from the source, where an identity call is a call: no path, r4-520)
        work.charge("indexSteps");
        const test = program.identity.sourceOf(use.condition);
        const tested = conditions
          ? this.#testedIn(use.file, test)
          : new Set([this.#testedKey(use.file, test)].filter((key) => key !== undefined));
        // (a `switch` guards the branches its conjunctions' tests would: `SwitchForms.guards`; a `while`'s way out past
        // its false condition, only the keys of the type tests that falsity proves: `GuardUse.falseExit`)
        const guarded = use.cases === undefined ? null : switchForms(use.cases, work).guards;
        const past =
          use.falseExit === true
            ? new Set(
                provedTypeTests(test, false, work).map((proved) =>
                  this.#testedKey(use.file, proved),
                ),
              )
            : null;
        const guards = (index: number, key: Key): boolean =>
          (past === null || index === 0 || past.has(key)) &&
          (guarded === null || guarded[Math.min(index, guarded.length - 1)]!);
        for (const key of tested)
          for (const [index, branch] of use.branches.entries())
            if (program.reached(branch) && guards(index, key)) {
              if (past !== null && index > 0) {
                const ways = waysOut.get(key);
                if (ways === undefined) waysOut.set(key, new Set([branch]));
                else ways.add(branch);
              }
              let byCallable = branches.get(key);
              if (byCallable === undefined) branches.set(key, (byCallable = new Map()));
              const callable = program.callableAt(branch);
              const list = byCallable.get(callable);
              if (list === undefined) byCallable.set(callable, [branch]);
              else list.push(branch);
            }
      }
    const regionsOf = (list: readonly FlowNode[]): Regions<FlowNode> => {
      let last = -1;
      return { list, ends: list.map((node) => (last = Math.max(last, program.positionEnd(node)))) };
    };
    for (const [key, byCallable] of branches) {
      const sorted = Retained.map<Callable | null, Regions<FlowNode>>("GuardIndex.#branches[]");
      const ways = waysOut.get(key);
      const arms = Retained.map<Callable | null, Regions<FlowNode>>("GuardIndex.#arms[]");
      for (const [callable, list] of byCallable) {
        work.charge("indexSteps", sortCost(list.length));
        list.sort((a, b) => program.position(a) - program.position(b));
        sorted.set(callable, regionsOf(list));
        if (ways === undefined) continue;
        work.charge("indexSteps", list.length);
        arms.set(callable, regionsOf(list.filter((node) => !ways.has(node))));
      }
      this.#branches.set(key, sorted);
      if (ways !== undefined) this.#arms.set(key, arms);
    }
    this.#operandRegions();
    const listed = new Set<Key>();
    for (const key of [...this.#branches.keys(), ...this.#operands.keys()]) {
      const first = !listed.has(key);
      listed.add(key);
      for (const prefix of keptPrefixes(work, key)) {
        work.charge("indexSteps");
        this.belowTested.add(prefix);
        if (!first) continue;
        let keys = this.#testedUnder.get(prefix);
        if (keys === undefined) this.#testedUnder.set(prefix, (keys = []));
        keys.push(key);
      }
    }
  }

  /**
   * The narrowing definitions and invalidations, built on their first read and charged then: an analysis, or a
   * finishing pass after a stop, that reads none pays for none; the program's, shared by every later read, so no
   * demand's own work.
   */
  public get narrowing(): NarrowingIndex {
    return (this.#narrowing ??= this.program.work.shared(() => NarrowingIndex.of(this.program)));
  }

  /** The narrowing queries of the pass this index belongs to. */
  public narrowings(pass: CorePass): {
    readonly events: NarrowingEvents;
    readonly routes: NarrowingRoutes;
    readonly transport: ProofTransport;
  } {
    if (this.#queries === null) {
      const events = new NarrowingEvents(pass, this.narrowing);
      this.#queries = {
        events,
        routes: new NarrowingRoutes(pass, this.narrowing, this.narrowing.statements),
        transport: new ProofTransport(pass, this.narrowing, events),
      };
    }
    return this.#queries;
  }

  /**
   * At a read of `key` in `node`: the paths below `key`, relative to it, of the tested keys whose guard regions
   * hold the node, each only where no shorter one of them holds it (that one marks every path below it already). Per
   * key, the regions of every tested key below it, laminar: a binary search, a jump to the innermost region holding the
   * node, and the regions holding that one, never each tested key in turn.
   */
  public guardedBelow(key: Key, node: FlowNode): readonly string[] {
    return this.#below(key, node, null)!;
  }

  /**
   * `guardedBelow`, or `null` where `asked` holds this read's group already: the reads it answers alike, the key's
   * tested record and per laminar nest of it (a callable's branches, a file's operands) the innermost region holding
   * the node, whose chain is the answer. So a holder's compilation asks one answer once per group of its reads, n
   * copies under n tests n paths, not n²; a read in a nest that is not laminar is asked by itself.
   */
  public guardedBelowOnce(key: Key, node: FlowNode, asked: Set<string>): readonly string[] | null {
    return this.#below(key, node, asked);
  }

  #below(key: Key, node: FlowNode, asked: Set<string> | null): readonly string[] | null {
    const program = this.program;
    if (!program.reached(node)) return [];
    const record = recordKey(key);
    const nests = this.#nestsBelow(record);
    if (nests === null) return [];
    const held = new Set<string>();
    const branches = nests.branches.get(program.callableAt(node));
    const operands = node.span === null ? undefined : nests.operands.get(node.file);
    const regions: [Nest, number][] = [];
    if (branches !== undefined) regions.push([branches, program.position(node)]);
    if (operands !== undefined && node.span !== null)
      regions.push([operands, node.span.start.offset]);
    if (asked !== null && regions.every(([nest]) => nest.laminar)) {
      const innermost = regions.map(([nest, at]) =>
        this.#innermost(nest, at, this.#startsBy(nest, at)),
      );
      const group = [
        record,
        ...regions.map(([nest], at) => `${this.#nestId(nest)}:${innermost[at]}`),
      ].join(" ");
      if (asked.has(group)) return null;
      asked.add(group);
      regions.forEach(([nest], at) => {
        for (let index = innermost[at]!; index >= 0; index = nest.parents[index]!) {
          program.work.charge("eventSteps");
          held.add(nest.labels[index]!);
        }
      });
    } else for (const [nest, at] of regions) this.#holding(nest, at, held);
    const out: string[] = [];
    for (const path of held) {
      let shorter = false;
      for (let cut = path.indexOf("."); cut >= 0 && !shorter; cut = path.indexOf(".", cut + 1)) {
        program.work.charge("eventSteps");
        shorter = held.has(path.slice(0, cut));
      }
      if (!shorter) out.push(path);
    }
    program.work.charge("eventSteps", sortCost(out.length));
    return out.sort();
  }

  readonly #nestIds = Retained.weakMap<Nest, number>("GuardIndex.#nestIds");
  #nestId(nest: Nest): number {
    let id = this.#nestIds.get(nest);
    if (id === undefined) {
      amend(this);
      this.#nestIds.set(nest, (id = ++this.#lazy.nestCount));
    }
    return id;
  }

  /**
   * `guardedBelow` at a value's read below its property and element projections (as `guardedRead`), once per read and
   * pass: every caller asking of one read shares its answer.
   */
  public guardedBelowRead(value: PlaceId): readonly string[] {
    const known = this.#belowReads.get(value);
    if (known !== undefined) return known;
    const answer = this.#guardedBelowRead(value);
    this.#belowReads.set(value, answer);
    return answer;
  }

  #guardedBelowRead(value: PlaceId): readonly string[] {
    const read = this.#readOf(value);
    return read === null ? [] : this.guardedBelow(keyOf(read.binding, read.steps), read.node);
  }

  /** A value's read below its property and element projections. */
  #readOf(
    value: PlaceId,
  ): { readonly binding: PlaceId; readonly steps: string[]; readonly node: FlowNode } | null {
    const program = this.program;
    const steps: string[] = [];
    let current = value;
    for (let projection = program.projOf.get(current); projection !== undefined;) {
      steps.push(projection.step.op === "iteration" ? "element" : projection.step.key);
      current = projection.owner;
      projection = program.projOf.get(current);
    }
    const binding = program.occurrenceOf.get(current);
    const node = program.occNode.get(current);
    if (binding === undefined || node === undefined || node === null) return null;
    return { binding, steps: steps.reverse(), node };
  }

  /** The regions of the tested keys strictly below `key`, by callable and by file, built once per key asked. */
  #nestsBelow(
    key: Key,
  ): {
    readonly branches: Map<Callable | null, Nest>;
    readonly operands: Map<number, Nest>;
  } | null {
    const known = this.#nests.get(key);
    if (known !== undefined) return known;
    const under = this.#testedUnder.get(key);
    if (under === undefined) return null;
    const program = this.program;
    const depth = keyPath(key).length;
    type Entry = { readonly start: number; readonly end: number; readonly label: string };
    const branches = new Map<Callable | null, Entry[]>();
    const operands = new Map<number, Entry[]>();
    const add = <K>(into: Map<K, Entry[]>, at: K, entry: Entry): void => {
      program.work.charge("indexSteps");
      const list = into.get(at);
      if (list === undefined) into.set(at, [entry]);
      else list.push(entry);
    };
    for (const tested of under) {
      const label = keptText(program.work, keyPath(tested).slice(depth));
      for (const [callable, regions] of this.#branches.get(tested) ?? [])
        for (const entry of regions.list)
          add(branches, callable, {
            start: program.position(entry),
            end: program.positionEnd(entry),
            label,
          });
      for (const [file, regions] of this.#operands.get(tested) ?? [])
        for (const region of regions.list)
          add(operands, file, { start: region.start, end: region.end, label });
    }
    const nests = {
      branches: Retained.map(
        "GuardIndex.#nests.branches",
        [...branches].map(([at, list]) => [at, this.#nest(list)] as const),
      ),
      operands: Retained.map(
        "GuardIndex.#nests.operands",
        [...operands].map(([at, list]) => [at, this.#nest(list)] as const),
      ),
    };
    this.#nests.set(key, nests);
    return nests;
  }

  /** Sorts regions by where they start (the longer first) and links each to the nearest one holding it. */
  #nest(entries: { readonly start: number; readonly end: number; readonly label: string }[]): Nest {
    const work = this.program.work;
    work.charge("indexSteps", sortCost(entries.length));
    entries.sort((a, b) => a.start - b.start || b.end - a.end);
    const parents: number[] = [];
    const jumps: number[] = [];
    const depths: number[] = [];
    const open: number[] = [];
    let laminar = true;
    for (const [index, entry] of entries.entries()) {
      work.charge("indexSteps");
      while (open.length > 0 && entries[open.at(-1)!]!.end < entry.start) open.pop();
      const parent = open.at(-1) ?? -1;
      if (parent >= 0 && entries[parent]!.end < entry.end) laminar = false;
      parents.push(parent);
      depths.push(parent < 0 ? 0 : depths[parent]! + 1);
      // (Myers's skew-binary jumps: an ancestor search in logarithmic steps)
      const up = parent < 0 ? -1 : jumps[parent]!;
      const further = up < 0 ? -1 : jumps[up]!;
      jumps.push(
        further >= 0 && depths[parent]! - depths[up]! === depths[up]! - depths[further]!
          ? further
          : parent,
      );
      open.push(index);
    }
    return {
      starts: entries.map((entry) => entry.start),
      ends: entries.map((entry) => entry.end),
      labels: entries.map((entry) => entry.label),
      parents,
      jumps,
      laminar,
    };
  }

  /** Adds the labels of a nest's regions holding `at` to `held`: the last region starting by `at`, up to one holding it. */
  #holding(nest: Nest, at: number, held: Set<string>): void {
    const work = this.program.work;
    const low = this.#startsBy(nest, at);
    if (!nest.laminar) {
      for (let index = 0; index < low; index += 1) {
        work.charge("eventSteps");
        if (nest.ends[index]! >= at) held.add(nest.labels[index]!);
      }
      return;
    }
    for (let index = this.#innermost(nest, at, low); index >= 0; index = nest.parents[index]!) {
      work.charge("eventSteps");
      held.add(nest.labels[index]!);
    }
  }

  /** The count of a nest's regions starting by `at` (a binary search). */
  #startsBy(nest: Nest, at: number): number {
    const work = this.program.work;
    let low = 0;
    let high = nest.starts.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      work.charge("eventSteps");
      if (nest.starts[middle]! <= at) low = middle + 1;
      else high = middle;
    }
    return low;
  }

  /** A laminar nest's innermost region holding `at`, `-1` where none does; `low` its regions starting by `at`. */
  #innermost(nest: Nest, at: number, low: number): number {
    const work = this.program.work;
    // (up the chain the regions end no earlier: a jump whose region ends before `at` passes every region below it)
    let index = low - 1;
    while (index >= 0 && nest.ends[index]! < at) {
      work.charge("eventSteps");
      const jump = nest.jumps[index]!;
      index = jump >= 0 && nest.ends[jump]! < at ? nest.parents[jump]! : nest.parents[index]!;
    }
    return index;
  }

  /**
   * The key a tested operand is or holds (the header's "a path holding k"): an identifier, or a property or element
   * read below one (`box.left`: the key `box.left`; a path the places do not resolve: the whole variable); none where
   * the source's operand holds an identity call the view reads (r4-520).
   */
  #testedKey(file: number, expression: Expression): Key | undefined {
    const program = this.program;
    program.work.charge("indexSteps");
    if (program.identity.substitutes(expression)) return undefined;
    const top = unwrap(expression);
    let root = top;
    while (root.kind === "propertyAccessExpression" || root.kind === "indexExpression")
      root = unwrap(root.object);
    if (root.kind !== "identifier") return undefined;
    const occurrence = placeAt(program, file, root.span);
    const binding = occurrence === undefined ? undefined : program.occurrenceOf.get(occurrence);
    if (binding === undefined) return undefined;
    const value = root === top ? undefined : placeAt(program, file, top.span);
    const target =
      value !== undefined && program.projOf.has(value) ? program.targetRoot(value) : null;
    return keyOf(binding, target !== null && target.root === binding ? target.path : []);
  }

  #testedBy(file: number, expression: Expression): Key[] {
    return testedOperands(expression)
      .map((operand) => this.#testedKey(file, operand))
      .filter((key) => key !== undefined);
  }

  /** The keys a condition tests at its truth positions: through `and`, `or` and `not`. */
  #testedIn(file: number, condition: Expression): Set<Key> {
    const keys = new Set<Key>();
    const pending = [condition];
    while (pending.length > 0) {
      const expression = pending.pop()!;
      this.program.work.charge("indexSteps");
      const shape = conditionShape(expression);
      if (shape.kind === "and" || shape.kind === "or") pending.push(shape.left, shape.right);
      else if (shape.kind === "not") pending.push(shape.operand);
      else for (const key of this.#testedBy(file, expression)) keys.add(key);
    }
    return keys;
  }

  /**
   * A test at a truth position of an `and`/`or`'s left operand guards the code after it up to the end of the outermost
   * `and`/`or` in whose left operand it stands, one region per key it tests. One walk of each outermost logical tree,
   * read from the source (r4-520); a logical below any other expression it reaches, an identity call's argument among
   * them, is a tree of its own.
   */
  #operandRegions(): void {
    const program = this.program;
    const work = program.work;
    const logicals = [...program.flow.logicals].sort(
      (a, b) =>
        a.file - b.file ||
        a.expression.span.start.offset - b.expression.span.start.offset ||
        b.expression.span.end.offset - a.expression.span.end.offset,
    );
    work.charge("indexSteps", sortCost(logicals.length));
    const regions = new Map<Key, Map<number, OperandRegion[]>>();
    let outer: { readonly file: number; readonly end: number } | null = null;
    for (const logical of logicals) {
      work.charge("indexSteps");
      const root = program.identity.sourceOf(logical.expression);
      if (outer !== null && outer.file === logical.file && root.span.end.offset <= outer.end)
        continue;
      outer = { file: logical.file, end: root.span.end.offset };
      const file = logical.file;
      const node = program.exprAt({
        file,
        start: logical.expression.span.start.offset,
        end: logical.expression.span.end.offset,
      });
      const callable = node === null ? null : program.callableAt(node);
      const pending: { readonly expression: Expression; readonly reach: number | null }[] = [
        { expression: root, reach: null },
      ];
      while (pending.length > 0) {
        const { expression, reach } = pending.pop()!;
        work.charge("indexSteps");
        const shape = conditionShape(expression);
        if (shape.kind === "and" || shape.kind === "or") {
          pending.push({ expression: shape.right, reach });
          pending.push({ expression: shape.left, reach: reach ?? shape.node.span.end.offset });
          continue;
        }
        if (shape.kind === "not") {
          pending.push({ expression: shape.operand, reach });
          continue;
        }
        const top = unwrap(expression);
        if (reach !== null)
          for (const key of this.#testedBy(file, top)) {
            let byFile = regions.get(key);
            if (byFile === undefined) regions.set(key, (byFile = new Map()));
            const list = byFile.get(file);
            const region = { start: top.span.end.offset, end: reach };
            if (list === undefined) byFile.set(file, [region]);
            else list.push(region);
            let callables = this.#operandCallables.get(key);
            if (callables === undefined)
              this.#operandCallables.set(
                key,
                (callables = Retained.set("GuardIndex.#operandCallables[]")),
              );
            callables.add(callable);
          }
        for (const child of expressionChildren(top))
          pending.push({ expression: child, reach: null });
      }
    }
    for (const [key, byFile] of regions) {
      const sorted = Retained.map<number, Regions<OperandRegion>>("GuardIndex.#operands[]");
      for (const [file, list] of byFile) {
        work.charge("indexSteps", sortCost(list.length));
        list.sort((a, b) => a.start - b.start);
        let last = -1;
        sorted.set(file, { list, ends: list.map((region) => (last = Math.max(last, region.end))) });
      }
      this.#operands.set(key, sorted);
    }
  }

  /** Whether some region of a sorted list that starts by `at` reaches `at`. */
  public encloses<T>(regions: Regions<T>, start: (entry: T) => number, at: number): boolean {
    let low = 0;
    let high = regions.list.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      this.program.work.charge("eventSteps");
      if (start(regions.list[middle]!) <= at) low = middle + 1;
      else high = middle;
    }
    return low > 0 && regions.ends[low - 1]! >= at;
  }

  /** The branch entries a test of `key` guards in `callable`. */
  public branchesOf(key: Key, callable: Callable | null): Regions<FlowNode> | undefined {
    return this.#branches.get(key)?.get(callable);
  }

  /** The operand regions a test of `key` guards in `file`. */
  public operandsOf(key: Key, file: number): Regions<OperandRegion> | undefined {
    return this.#operands.get(key)?.get(file);
  }

  /** The callables in which a test of `key` guards a branch. */
  public branchCallables(key: Key): ReadonlyMap<Callable | null, unknown> | undefined {
    return this.#branches.get(key);
  }

  /** The callables in which a test of `key` guards an operand region. */
  public operandCallables(key: Key): ReadonlySet<Callable | null> | undefined {
    return this.#operandCallables.get(key);
  }

  /**
   * Whether a test's guard region of `key` or of a prefix holds the read at `node`: a branch the test guards in the
   * node's own callable, or an operand region (the right operands of the `and`/`or` whose left the test stands in), a
   * choice's selection step read as its record key. `false` for an unreached node or an untested binding's cursor, an
   * error for a tested binding's cursor. It reads no narrowing. `past`: whether a `while`'s way out counts.
   */
  public narrowed(key: Key, node: FlowNode, past = true): boolean {
    const program = this.program;
    if (!program.reached(node)) return false;
    // (a wrapper's key is its cursor, and no test names a key of a wrapper's binding: `wrapperShape`)
    if (isCursor(key)) {
      const place = keyPlace(key);
      if (this.untested(program.occurrenceOf.get(place) ?? place)) return false;
      throw new Error(`The key cursor '${key}' was asked of a tested binding's guards.`);
    }
    const asked = recordKey(key);
    for (const tested of this.#tested.above(asked, true)) {
      program.work.charge("eventSteps");
      const taken = (past ? undefined : this.#arms.get(tested)) ?? this.#branches.get(tested);
      const branches = taken?.get(program.callableAt(node));
      if (
        branches !== undefined &&
        this.encloses(branches, (entry) => program.position(entry), program.position(node))
      )
        return true;
      const regions = node.span === null ? undefined : this.#operands.get(tested)?.get(node.file);
      if (
        regions !== undefined &&
        node.span !== null &&
        this.encloses(regions, (region) => region.start, node.span.start.offset)
      )
        return true;
    }
    return false;
  }

  /**
   * Whether the program has no condition, no `switch` and no `and`/`or` (#1251): the only places a narrowing definition
   * is made, so its narrowing index lists none.
   */
  public get testless(): boolean {
    const flow = this.program.flow;
    return (
      flow.conditionUses.length === 0 && flow.switchUses.length === 0 && flow.logicals.length === 0
    );
  }

  /**
   * Whether no test whose outcome guards a region of this index names a key of `place`, at any path. A test that guards
   * none, as `(n is integer) == true`, is not among them, so `true` proves no absence of a test (`validity`, #7239).
   */
  public untested(place: PlaceId): boolean {
    const root = keyOf(place, []);
    return !this.belowTested.has(root) && !this.#branches.has(root) && !this.#operands.has(root);
  }

  /**
   * The variables and parameters a callable's branches and loops choose by, where each chooses by plain tests alone: a
   * name, a boolean or a number literal, at a truth position (through `and`, `or` and `not`), at a side of an ordering,
   * or as a loop's count or list. `null` where it holds any other test: a type test, an equality, a text, a `switch`, a
   * call, a member, whose outcome may follow a value's type.
   */
  public plainTests(callable: Callable): ReadonlySet<PlaceId> | null {
    const tests = this.#lazy.plainTests ?? this.#plainTests();
    const found = tests.get(callable);
    return found === undefined ? NO_PLACES : found;
  }

  #plainTests(): Map<Callable | null, Set<PlaceId> | null> {
    const { program } = this;
    const { work, flow } = program;
    const tests = Retained.map<Callable | null, Set<PlaceId> | null>("GuardIndex.#lazy.plainTests");
    const add = (callable: Callable | null, read: readonly PlaceId[] | null): void => {
      const before = tests.get(callable);
      if (before === null) return;
      if (read === null) {
        tests.set(callable, null);
        return;
      }
      const places = before ?? Retained.set<PlaceId>("GuardIndex.#lazy.plainTests[]");
      for (const place of read) places.add(place);
      if (before === undefined) tests.set(callable, places);
    };
    for (const use of flow.conditionUses)
      add(
        program.callableAt(use.branches[0]!),
        this.#plainlyRead(use.file, program.identity.sourceOf(use.condition), true),
      );
    work.charge("indexSteps", flow.switchUses.length);
    for (const use of flow.switchUses) add(program.callableAt(use.branches[0]!), null);
    for (const { statement, head } of flow.loops) {
      work.charge("indexSteps");
      if (statement.kind === "whileStatement") continue;
      const over = statement.kind === "forStatement" ? statement.iterable : statement.count;
      add(program.callableAt(head), this.#plainlyRead(head.file, over, false));
    }
    amend(this);
    this.#lazy.plainTests = tests;
    return tests;
  }

  /** The names `expression` reads where it is a plain test (`plainTests`) or, with `test` false, a plain operand. */
  #plainlyRead(file: number, expression: Expression, test: boolean): PlaceId[] | null {
    const { program } = this;
    const read: PlaceId[] = [];
    const pending: { readonly at: Expression; readonly test: boolean }[] = [
      { at: expression, test },
    ];
    while (pending.length > 0) {
      const next = pending.pop()!;
      program.work.charge("indexSteps");
      const at = unwrap(next.at);
      if (at.kind === "identifier") {
        const occurrence = placeAt(program, file, at.span);
        const binding = occurrence === undefined ? undefined : program.occurrenceOf.get(occurrence);
        if (binding === undefined) return null;
        read.push(binding);
        continue;
      }
      if (at.kind === "numberLiteral" || at.kind === "booleanLiteral") continue;
      if (!next.test) return null;
      const shape = conditionShape(at);
      if (shape.kind === "and" || shape.kind === "or")
        pending.push({ at: shape.left, test: true }, { at: shape.right, test: true });
      else if (shape.kind === "not") pending.push({ at: shape.operand, test: true });
      else if (at.kind === "binaryExpression" && COMPARISONS.has(at.operator))
        pending.push({ at: at.left, test: false }, { at: at.right, test: false });
      else return null;
    }
    return read;
  }

  /** Whether a branch a test of exactly `key` guards in a reached node's own callable holds it. */
  public branchHolds(key: Key, node: FlowNode): boolean {
    const program = this.program;
    if (!program.reached(node)) return false;
    const branches = this.#branches.get(key)?.get(program.callableAt(node));
    return (
      branches !== undefined &&
      this.encloses(branches, (entry) => program.position(entry), program.position(node))
    );
  }

  /** Every branch a test guards: its tested key, the callable it stands in, and its entry. */
  public *branchRegions(): Generator<{
    readonly key: Key;
    readonly callable: Callable | null;
    readonly entry: FlowNode;
  }> {
    for (const [key, byCallable] of this.#branches)
      for (const [callable, regions] of byCallable)
        for (const entry of regions.list) yield { key, callable, entry };
  }

  /** Every tested key's operand regions in each file, sorted by where they start. */
  public *operandRegions(): Generator<{
    readonly key: Key;
    readonly file: number;
    readonly regions: readonly OperandRegion[];
  }> {
    for (const [key, byFile] of this.#operands)
      for (const [file, regions] of byFile) yield { key, file, regions: regions.list };
  }

  /**
   * Whether an operand region of a test of some key of the place holds a node: a binary search in the place's regions,
   * merged once from the per-key ones, never a scan of the place's tested paths.
   */
  public operandAround(place: PlaceId, node: FlowNode): boolean {
    const program = this.program;
    if (!program.reached(node) || node.span === null) return false;
    const regions = this.#placeOperands().get(place)?.get(node.file);
    program.work.charge("eventSteps");
    return (
      regions !== undefined &&
      this.encloses(regions, (region) => region.start, node.span.start.offset)
    );
  }

  /** The operand regions of each place's tests per file, merged from the per-key ones and sorted, once. */
  #placeOperands(): ReadonlyMap<PlaceId, ReadonlyMap<number, Regions<OperandRegion>>> {
    if (this.#lazy.byPlace !== null) return this.#lazy.byPlace;
    const program = this.program;
    const lists = new Map<PlaceId, Map<number, OperandRegion[]>>();
    for (const [key, byFile] of this.#operands)
      for (const [file, regions] of byFile) {
        program.work.charge("indexSteps", regions.list.length);
        let byPlace = lists.get(keyPlace(key));
        if (byPlace === undefined) lists.set(keyPlace(key), (byPlace = new Map()));
        const list = byPlace.get(file);
        if (list === undefined) byPlace.set(file, [...regions.list]);
        // (one by one: a place's operand regions grow with the source, past one call's arguments)
        else for (const region of regions.list) list.push(region);
      }
    const merged = Retained.map<PlaceId, Map<number, Regions<OperandRegion>>>(
      "GuardIndex.#lazy.byPlace",
    );
    for (const [place, byFile] of lists) {
      const sorted = Retained.map<number, Regions<OperandRegion>>("GuardIndex.#lazy.byPlace[]");
      for (const [file, list] of byFile) {
        program.work.charge("indexSteps", sortCost(list.length));
        list.sort((x, y) => x.start - y.start);
        let last = -1;
        sorted.set(file, { list, ends: list.map((region) => (last = Math.max(last, region.end))) });
      }
      merged.set(place, sorted);
    }
    amend(this);
    this.#lazy.byPlace = merged;
    return merged;
  }

  /** Whether a value is read under a guard of its key: the read below its property and element projections. */
  public guardedRead(value: PlaceId): boolean {
    return this.guardedReadAt(value, "");
  }

  /** `guardedRead` at a path given by its text (a cursor's span's, spelled by its record: `PathRef.text`). */
  public guardedReadAt(value: PlaceId, restText: string): boolean {
    const read = this.#readOf(value);
    if (read === null) return false;
    // (a binding no test names guards no read of it, at whatever path: no key made)
    if (this.untested(read.binding)) return false;
    return this.narrowed(keyBelowText(keyOf(read.binding, read.steps), restText), read.node);
  }

  /** The tested keys `q` below each key, per relative path `q` (every split of every tested key's path). */
  public testedBelow(relative: string): ReadonlySet<Key> | undefined {
    return this.#relative().get(relative);
  }

  /** The longest path of a tested key below another key. */
  public testedLength(): number {
    this.#relative();
    return this.#lazy.testedLength;
  }

  /**
   * Every step of a tested key's path: a read at a path none of them is on is marked as one at any other such path
   * (#1278).
   */
  public testedSteps(): ReadonlySet<string> {
    this.#relative();
    return this.#testedSteps;
  }

  #relative(): Map<string, Set<Key>> {
    if (this.#lazy.testedRelative !== null) return this.#lazy.testedRelative;
    const relative = Retained.map<string, Set<Key>>("GuardIndex.#lazy.testedRelative");
    for (const tested of new Set([...this.#branches.keys(), ...this.#operands.keys()])) {
      const path = keyPath(tested);
      this.#lazy.testedLength = Math.max(this.#lazy.testedLength, path.length);
      for (let length = 0; length < path.length; length += 1) {
        this.program.work.charge("indexSteps");
        if (!this.#testedSteps.has(path[length]!)) {
          keepText(this.program.work, path[length]!.length);
          this.#testedSteps.add(path[length]!);
        }
        const below = keptText(this.program.work, path.slice(length));
        let keys = relative.get(below);
        if (keys === undefined)
          relative.set(below, (keys = Retained.set("GuardIndex.#lazy.testedRelative[]")));
        keys.add(keptKey(this.program.work, keyPlace(tested), path.slice(0, length)));
      }
    }
    amend(this);
    this.#lazy.testedRelative = relative;
    return relative;
  }
}

/**
 * The items of a guarded read (docs/specifications/type-inference-accepted-record/contract.md#section-3-2-guarded):
 * every kind possible and marked, so no consumer errs on it; a known kind the exact path answered without a word of its
 * own takes `branch`, the test's; the emptiness mark stays as it is.
 */
export function marked(items: readonly Item[]): Item[] {
  return items.map((item) =>
    item.tag === "empty" || item.proved === true
      ? item
      : {
          ...item,
          cert: "pos",
          guarded: true,
          context:
            item.context ?? (item.tag === "unknown" || item.word !== undefined ? null : "branch"),
        },
  );
}
