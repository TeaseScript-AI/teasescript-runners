import type { Expression } from "../../../ast.js";
import { writeJson } from "../../../compiler/javascript/json.js";
import { compileChild, type CompileTask } from "../../../compile-continuation.js";
import { unwrap } from "../../../expression-children.js";
import { typeTerm } from "../../collector.js";
import type { PlaceId } from "../../graph.js";
import { conditionShape } from "../../narrowing-shapes.js";
import type { Definition, DefinitionIndex } from "../definitions.js";
import type { FlowNode } from "../flow-graph.js";
import { FRACTION, kindBits, NULL, WHOLE } from "../narrowing/kind-bits.js";
import { type CoreProgram, placeAt } from "../program.js";
import { find, type Fold, folded, type Tree } from "./maps.js";
import { pathOf } from "./paths.js";
import {
  HAS_SPEAKER,
  type Value,
  namedKinds,
  namedBare,
} from "./values.js";
import type { Found } from "./walk.js";

/*
 * TRIAL (`pj-switch`). Two tests of one flag: after `if hasKey { pack = ["key"] }`, no play has a text in `pack` inside
 * `if not hasKey { … }`. The walk joins both ways, so what copies `pack` there would take its type from a value that never
 * comes. That is no proof of a fault (V30 §13, the backpack), so such a value decides nothing there. It keeps its check.
 */

/** What a node inherits of the tests of flags: by the number of each test, which of two values it had. */
type Outcomes = Tree<Value> | null;

/** What a store brings to the part of its variable at `path`. */
interface Brought {
  readonly path: readonly string[];
  readonly value: Value;
}

const NONE: readonly number[] = [];
/** Each read asks every store of its variable. Past this many a value stays as the walk has it, which is never less. */
const MOST_STORES = 64;
/** Where code begins that inherits no test. (A block does: a flag keeps its value.) */
const isBegin = ({ kind }: FlowNode): boolean => kind.endsWith("-entry") && kind !== "handler-entry";

export class Branches {
  readonly #outcomes = new Map<FlowNode, Outcomes>();
  /** The number of each test, and the flag it reads. */
  readonly #tests = new Map<string, number>();
  readonly #flags: PlaceId[] = [];
  readonly #beside = new Map<PlaceId, readonly Brought[] | null>();

  public constructor(
    private readonly program: CoreProgram,
    private readonly definitions: DefinitionIndex,
    private readonly found: Found,
    /** The stores into each place without its arguments. */
    private readonly into: ReadonlyMap<PlaceId, readonly Definition[]>,
  ) {}

  /**
   * `value`, which the expression `read` gives where it stands, without the kinds that only stores bring behind the other
   * outcome of a test around it. A `null` stays: what may be one needs its check there too.
   */
  public *left(read: PlaceId, value: Value): CompileTask<Value> {
    const beside = this.#asksTwice ? yield* this.#besideOf(read) : null;
    return beside === null ? value : this.#pruned(value, beside);
  }

  /** Whether no flag is tested twice, so that no test rules out anything. */
  public get isIdle(): boolean {
    return !this.#asksTwice;
  }

  /** Whether a test around `read` rules out any store that the walk joins there. */
  public *rulesOut(read: PlaceId): CompileTask<boolean> {
    return this.#asksTwice && (yield* this.#besideOf(read)) !== null;
  }

  #isTwice: boolean | undefined;
  /** Whether two conditions of the script test one flag; most scripts have none that do. */
  get #asksTwice(): boolean {
    if (this.#isTwice !== undefined) return this.#isTwice;
    const met = new Set<number>();
    this.#isTwice = false;
    for (const { condition, file } of this.program.flow.conditionUses) {
      const own = new Set([true, false].flatMap((holds) => this.#said(condition, holds, file).map(([test]) => test)));
      if ([...own].some((test) => met.has(test))) return (this.#isTwice = true);
      for (const test of own) met.add(test);
    }
    return false;
  }

  /** What the stores bring that may have run before `read`, by the path below it; `null` where a test rules out none. */
  *#besideOf(read: PlaceId): CompileTask<readonly Brought[] | null> {
    let made = this.#beside.get(read);
    if (made === undefined) {
      // (one that comes round to itself rules out nothing)
      this.#beside.set(read, null);
      this.#beside.set(read, (made = yield* this.#broughtTo(read)));
    }
    return made;
  }

  *#broughtTo(read: PlaceId): CompileTask<readonly Brought[] | null> {
    const { program, definitions } = this;
    const source = pathOf(program, read);
    const stores = source === null ? [] : (this.into.get(source.root) ?? []);
    const { site } = program.place(read);
    const node = site === null ? null : program.exprAt(site);
    if (source === null || stores.length === 0 || stores.length > MOST_STORES) return null;
    if (node === null || !definitions.declOf.has(source.root)) return null;
    const around = this.#outcomesBefore(node);
    if (around === null) return null;
    const left = stores.filter(
      (each) =>
        !this.#comesAfter(each.node, node, source.root) &&
        !this.#excludes(this.#outcomesBefore(each.node), around, source.root),
    );
    const brought: Brought[] = [];
    let isSame = left.length === stores.length;
    for (const { value, path, kind, how } of left) {
      program.work.charge("momentSteps");
      const given = value === undefined || how === "elements" ? undefined : this.found.seen.get(value);
      // (a speaker's fields change by its other names too)
      if (given === undefined || !this.found.values.closed(given) || (given.has & HAS_SPEAKER) !== 0) return null;
      const at = kind === "add" ? [...path, "element"] : path;
      // (what it copies may be less there already)
      const own = yield* compileChild(this.left(value!, given));
      isSame &&= own === given;
      brought.push({ path: at, value: own });
    }
    return isSame ? null : source.path.reduce<readonly Brought[]>((all, step) => this.#below(all, step), brought);
  }

  #excludes(a: Outcomes, b: Outcomes, variable: PlaceId): boolean {
    this.program.work.charge("momentSteps");
    return folded(a, b, this.#differing).some((test) => this.#livesAs(this.#flags[test]!, variable));
  }

  /** Whether a store runs only once the read has: `copy = copy.union(more)` reads what `copy` was before. */
  #comesAfter(store: FlowNode, read: FlowNode, variable: PlaceId): boolean {
    const begin = this.definitions.declOf.get(variable)!.node;
    const isAlone = store.region === read.region && begin.region === read.region && store.loops.length === 0;
    return isAlone && this.program.dom.dominates(read, store);
  }

  /** The tests that had one outcome before the one node and the other before another. */
  readonly #differing: Fold<Value, Value, readonly number[]> = {
    none: NONE,
    each: (own, other, test) => (other === null || other === own ? NONE : [test]),
    join: (low, high) => (low.length === 0 ? high : high.length === 0 ? low : [...low, ...high]),
    known: new Map(),
  };

  /** Whether a variable begins anew whenever a flag gets its value: else it may hold what came by an earlier one. */
  #livesAs(flag: PlaceId, variable: PlaceId): boolean {
    const { program, definitions } = this;
    const { kind } = program.place(flag);
    const own = kind.kind === "parameter" ? program.functionRegion(kind.fn)?.entry : definitions.declOf.get(flag)?.node;
    const other = definitions.declOf.get(variable)?.node;
    if (own === undefined || other === undefined || own.region !== other.region) return false;
    // (nor may a `goto` come back between the two)
    if (program.dom.edom(own) !== program.dom.edom(other)) return false;
    return own.loops.length === other.loops.length && own.loops.every((loop, at) => loop === other.loops[at]);
  }

  /** What is brought to a part one step down. */
  #below(all: readonly Brought[], step: string): readonly Brought[] {
    const { names } = this.found;
    return all.flatMap(({ path: [first, ...rest], value }) => {
      if (first !== undefined) return first === step ? [{ path: rest, value }] : [];
      const name = names.get(step);
      const part = step === "element" ? value.element : name === undefined ? null : find(value.parts, name);
      return part === null ? [] : [{ path: [], value: part }];
    });
  }

  // NOT KNOWN (value): it keeps its marks, and is never taken for none where data from outside may come
  // DEPTH: `DEEPEST`: each call reads a value one level down
  #pruned(value: Value, beside: readonly Brought[]): Value {
    const { values } = this.found;
    this.program.work.charge("momentSteps", beside.length + 1);
    let left = NULL;
    for (const { path, value: own } of beside) {
      if (path.length > 0) continue;
      if (!own.known) return value;
      left |= own.kinds;
    }
    if (value.unknown) return value;
    // (a variable is a `number` by any store of it: V30 §12)
    if ((left & (WHOLE | FRACTION)) !== 0) left |= WHOLE | FRACTION;
    const kinds = namedKinds(value) & left;
    if (kinds === 0) return value.outside ? value : values.none("no value passes the test");
    const element = value.element === null ? null : this.#pruned(value.element, this.#below(beside, "element"));
    let { parts } = value;
    for (const [name, part] of values.trees.entries(parts)) {
      const own = this.#pruned(part, this.#below(beside, values.nameOf(name)));
      if (own !== part) parts = values.trees.set(parts, name, own);
    }
    if (kinds === namedKinds(value) && element === value.element && parts === value.parts) return value;
    return values.with(value, { kinds, bare: namedBare(value) & kinds, element, parts, cells: null, length: null });
  }

  /** The tests of flags that every way to a node has passed, with what they gave. */
  #outcomesBefore(node: FlowNode): Outcomes {
    const { flow, dom, work } = this.program;
    const { trees } = this.found.values;
    const chain: FlowNode[] = [];
    let made: Outcomes | undefined;
    for (let at: FlowNode | null = node; at !== null; at = dom.idom(at)) {
      made = this.#outcomes.get(at);
      if (made !== undefined) break;
      work.charge("momentSteps");
      chain.push(at);
      if (isBegin(at)) break;
    }
    let known = made ?? null;
    for (let at = chain.pop(); at !== undefined; at = chain.pop()) {
      const own = at;
      const from = isBegin(own) ? null : dom.idom(own);
      const holds = from === null ? null : flow.outcomeOf(from, own);
      if (from?.expression !== undefined && holds !== null) {
        const isOnly = flow
          .predecessors(own)
          .every((each) => each === from || dom.dominates(own, each) || flow.isDeadEdge(each, own));
        for (const [test, value] of isOnly ? this.#said(from.expression, holds, from.file) : [])
          known = trees.set(known, test, value);
      }
      this.#outcomes.set(own, known);
    }
    return known;
  }

  #said(condition: Expression, holds: boolean, file: number): readonly (readonly [number, Value])[] {
    const { values } = this.found;
    const said: (readonly [number, Value])[] = [];
    const pending: (readonly [Expression, boolean])[] = [[condition, holds]];
    const say = (tested: Expression, test: string, isSo: boolean): void => {
      const flag = this.#flagIn(tested, file);
      if (flag === null) return;
      const name = `${flag} ${test}`;
      let id = this.#tests.get(name);
      if (id === undefined) this.#tests.set(name, (id = this.#flags.push(flag) - 1));
      said.push([id, isSo ? values.of(kindBits("boolean")) : values.none("only the key counts")]);
    };
    for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
      const [own, isSo] = next;
      this.program.work.charge("momentSteps");
      const shape = conditionShape(own);
      if (shape.kind === "not") pending.push([shape.operand, !isSo]);
      else if (shape.kind === "and" || shape.kind === "or") {
        if (isSo === (shape.kind === "and")) pending.push([shape.left, isSo], [shape.right, isSo]);
      } else if (shape.kind === "null") say(shape.tested, "null", isSo !== shape.negated);
      else if (shape.kind === "type") say(shape.tested, writeJson(typeTerm(shape.node.type)), isSo !== shape.negated);
      else if (shape.kind === "other") say(own, "", isSo);
    }
    return said;
  }

  /** The variable or parameter that an expression reads whole and that keeps the value it begins with. */
  #flagIn(tested: Expression, file: number): PlaceId | null {
    const place = placeAt(this.program, file, unwrap(tested).span);
    const read = place === undefined ? null : pathOf(this.program, place);
    if (read === null || read.path.length > 0 || this.program.writes.has(read.root)) return null;
    const isParameter = this.program.place(read.root).kind.kind === "parameter";
    return isParameter || this.definitions.declOf.get(read.root)?.how === "initializer" ? read.root : null;
  }
}
