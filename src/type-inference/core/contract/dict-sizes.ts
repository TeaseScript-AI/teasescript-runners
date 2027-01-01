import type { PlaceId, TypeTerm } from "../../graph.js";
import type { CorePass } from "../answers.js";
import { joinParts, joinSteps, keep, keptSlice, textUnits, type WorkLedger } from "../budget.js";
import { keyComponents } from "../components.js";
import {
  keyOf,
  lowerBound,
  orderAtNode,
  prefixesOf,
  type Definition,
  type DefinitionIndex,
  type PositionRange,
} from "../definitions.js";
import type { CallSite as EnteredSite, FlowNode } from "../flow-graph.js";
import type { CallSite } from "../invocations/call-site.js";
import { propertyStep } from "../projection-steps.js";
import { Retained, retainedModule } from "../retained/retained.js";

/*
 * long-comment -- invariant: what each step of the walk may assume, which no single function shows
 * The most keys a dict may have where it is read: 0 proves that it is empty there. The items of a value cannot say so,
 * as a removal leaves every entry possible. The bound starts at the entries a literal writes and goes through copies,
 * arguments, results and the stores that reach the read: one more for a store under a key, which may be new; one less
 * for a removal, which stops the run where the key is missing (V30 §40); 0 after a clear; the largest where ways meet;
 * and no bound where the walk cannot follow what happens. No set of keys is kept: a store under a key that the dict
 * has counts as one more, which is safe.
 */

/** What a dict has where it is read: no entry, one at least, or what only the run knows. */
export type DictEntries = "none" | "some" | "maybe";

/** Where the walk asks for the keys: at the steps below a value, or below a place after its first stores at a node. */
type Question = {
  readonly path: readonly string[];
  /** The call by which the walk came into the function it stands in, whose arguments alone then count; else `null`. */
  readonly call: EnteredSite | null;
} & (
  | { readonly kind: "value"; readonly value: PlaceId }
  | {
      readonly kind: "place";
      readonly place: PlaceId;
      readonly node: FlowNode;
      readonly stores: number;
    }
);

/** What a question rests on: a bound of its own, and other questions, whose bounds change by `change` on the way. */
interface Ways {
  readonly own: number;
  readonly to: readonly string[];
  readonly change: -1 | 0 | 1;
}

interface SizeMemos {
  readonly questions: Map<string, Question>;
  readonly ways: Map<string, Ways>;
  readonly most: Map<string, number>;
  /** Per place and path, the stores that may change how many keys stand there, by node, in the order they land. */
  readonly stores: Map<string, ReadonlyMap<FlowNode, readonly Definition[]>>;
  /** Per node, by its id, a dominator of it far up, so that a search up the tree takes few steps (`#belowMeeting`). */
  far: readonly number[] | null;
  /** Each call by the node its caller goes on at, where its result is read: how it enters, and what it passes. */
  readonly entered: ReadonlyMap<FlowNode, EnteredSite>;
  readonly passed: ReadonlyMap<FlowNode, CallSite>;
  /** Each loop, by its `head`, by the node that its first and its later rounds both begin at (the head or the body). */
  readonly rounds: ReadonlyMap<FlowNode, FlowNode>;
}

/** Each pass's memos, by its definitions. */
const SIZES = retainedModule<DefinitionIndex, SizeMemos>("dict-sizes.SIZES", "weakMap");

const UNBOUNDED: Ways = { own: Infinity, to: [], change: 0 };
const NO_KEY: Ways = { own: 0, to: [], change: 0 };
const over = (to: readonly string[], change: Ways["change"] = 0): Ways => ({ own: 0, to, change });

/** What the dict that `value` may be has where it is read; one written in place shows its own entries. */
export function dictEntries(pass: CorePass, value: PlaceId): DictEntries {
  const written = writtenType(pass, value);
  if (written?.kind === "dict" && cellStores(pass, written.element).length > 0) return "some";
  return new SizeWalk(pass).most(value) === 0 ? "none" : "maybe";
}

/** The type a literal has as written, which names its cells. */
function writtenType({ program }: CorePass, value: PlaceId): TypeTerm | undefined {
  return program.hasOf.get(value)?.[0]?.type;
}

/** The stores into a literal's own cell or property: one for each element or entry it writes. */
function cellStores({ definitions }: CorePass, cell: TypeTerm): readonly Definition[] {
  return cell.kind === "ref" ? (definitions.cellDefs.get(cell.place) ?? []) : [];
}

function memosOf({ definitions, program }: CorePass): SizeMemos {
  const known = SIZES().get(definitions);
  if (known !== undefined) return known;
  const { flow, callSites, work } = program;
  work.charge("indexSteps", flow.sites.length + callSites.size + flow.loops.length);
  const made = Retained.record<SizeMemos>("SizeMemos", {
    questions: Retained.map("SizeMemos.questions"),
    ways: Retained.map("SizeMemos.ways"),
    most: Retained.map("SizeMemos.most"),
    stores: Retained.map("SizeMemos.stores"),
    far: null,
    entered: Retained.map(
      "SizeMemos.entered",
      flow.sites.map((site) => [site.callOut, site]),
    ),
    passed: Retained.map(
      "SizeMemos.passed",
      [...callSites.values()].flatMap((site) => (site.node === null ? [] : [[site.node, site]])),
    ),
    rounds: Retained.map(
      "SizeMemos.rounds",
      flow.loops.map(({ head, body }) => [head, program.dom.dominates(head, body) ? head : body]),
    ),
  });
  SIZES().set(definitions, made);
  return made;
}

class SizeWalk {
  readonly memos: SizeMemos;
  readonly work: WorkLedger;

  public constructor(readonly pass: CorePass) {
    this.memos = memosOf(pass);
    this.work = pass.program.work;
  }

  /** The most keys that the value may have where it is read. */
  public most(value: PlaceId): number {
    const { most } = this.memos;
    const asked = this.#ask({ kind: "value", value, path: [], call: null });
    const next = (question: string): readonly string[] =>
      most.has(question) ? [] : this.#waysOf(question).to;
    for (const component of keyComponents([asked], next, () => this.#step()))
      this.#settle(component);
    return most.get(asked)!;
  }

  #step(count = 1): void {
    this.work.charge("exactQueries", count);
  }

  /** Questions that rest on each other have the most that any rests on outside them, or no bound where one adds a key. */
  #settle(component: readonly string[]): void {
    const { ways, most } = this.memos;
    if (most.has(component[0]!)) return;
    const inside = new Set(component);
    let bound = 0;
    for (const question of component) {
      const { own, to, change } = ways.get(question)!;
      this.#step(to.length);
      bound = Math.max(bound, own);
      for (const other of to)
        if (!inside.has(other)) bound = Math.max(bound, most.get(other)! + change);
        else if (change > 0) bound = Infinity;
    }
    for (const question of component) most.set(question, bound);
  }

  #ask(question: Question): string {
    const { path, call } = question;
    const of = question.kind === "value" ? [question.value] : [question.place, question.node.id];
    const stores = question.kind === "value" ? "v" : question.stores;
    const key = joinParts(...of, stores, call?.callIn.id ?? "-", path);
    const { questions } = this.memos;
    if (!questions.has(key)) {
      keep(this.work, textUnits(key.length) + path.length);
      questions.set(key, question);
    }
    return key;
  }

  #waysOf(key: string): Ways {
    const { questions, ways } = this.memos;
    const known = ways.get(key);
    if (known !== undefined) return known;
    const question = questions.get(key)!;
    const made = question.kind === "value" ? this.#valueWays(question) : this.#placeWays(question);
    ways.set(key, made);
    return made;
  }

  #value(value: PlaceId, path: readonly string[], call: EnteredSite | null): string {
    return this.#ask({ kind: "value", value, path, call });
  }

  /** A place once all its stores at `node` have landed. */
  #place(
    place: PlaceId,
    path: readonly string[],
    node: FlowNode,
    call: EnteredSite | null,
  ): string {
    const stores = this.#storesOf(place, path).get(node)?.length ?? 0;
    return this.#ask({ kind: "place", place, path, node, stores, call });
  }

  /** The stores of the place at the path, above it and under a key of the dict there; none further down adds a key. */
  #storesOf(place: PlaceId, path: readonly string[]): ReadonlyMap<FlowNode, readonly Definition[]> {
    const { program, definitions } = this.pass;
    const below = keyOf(place, joinSteps(path, ["element"]));
    const known = this.memos.stores.get(below);
    if (known !== undefined) return known;
    const stores = Retained.map<FlowNode, Definition[]>("SizeMemos.stores[]");
    for (const key of [below, ...prefixesOf(below)])
      for (const d of definitions.byKey.get(key) ?? []) {
        this.work.charge("defScan");
        if (!program.live(d.node)) continue;
        const here = stores.get(d.node);
        if (here === undefined) stores.set(d.node, [d]);
        else here.push(d);
      }
    for (const here of stores.values()) here.sort(orderAtNode);
    keep(this.work, textUnits(below.length));
    this.memos.stores.set(below, stores);
    return stores;
  }

  #valueWays({ value, path, call }: Extract<Question, { readonly kind: "value" }>): Ways {
    const { program, definitions } = this.pass;
    const binding = program.occurrenceOf.get(value);
    const { root, path: above } =
      binding === undefined ? program.targetRoot(value) : { root: binding, path: [] };
    const steps = joinSteps(above, path);
    const { kind } = program.place(root).kind;
    if (kind === "binding" || kind === "parameter") {
      const node = program.occNode.get(value) ?? program.projOf.get(value)?.node ?? null;
      return node === null ? UNBOUNDED : over([this.#place(root, steps, node, call)]);
    }
    if (root !== value) return over([this.#value(root, steps, call)]);
    const op = program.opOf.get(value);
    if (op?.kind === "fallback")
      return over([op.left, op.right].map((arm) => this.#value(arm, path, call)));
    if (op?.kind === "call") {
      const site = program.callSites.get(value);
      const result = site?.knownResult();
      const entered = site?.node == null ? undefined : this.memos.entered.get(site.node);
      if (result === undefined || entered === undefined) return UNBOUNDED;
      return over(
        (definitions.byKey.get(keyOf(result, [])) ?? []).flatMap((d) => {
          this.#step();
          // (a way that ends without a value gives `null`, which has no key)
          return d.value === undefined || !program.live(d.node)
            ? []
            : [this.#value(d.value, path, entered)];
        }),
      );
    }
    return op === undefined ? this.#literalWays(value, path, call) : UNBOUNDED;
  }

  /** What a literal writes at the path; a scalar and `null` have no key. */
  #literalWays(value: PlaceId, path: readonly string[], call: EnteredSite | null): Ways {
    const step = path[0];
    const rest = keptSlice(this.work, path, 1);
    const written = writtenType(this.pass, value);
    const cells = (cell: TypeTerm): Ways => {
      const stores = cellStores(this.pass, cell);
      this.#step(stores.length);
      return cell.kind !== "ref" || stores.some((d) => d.path.length > 0 || d.value === undefined)
        ? UNBOUNDED
        : over(stores.map((d) => this.#value(d.value!, rest, call)));
    };
    switch (written?.kind) {
      case "dict":
        if (step === undefined && written.element.kind === "ref")
          return { ...NO_KEY, own: cellStores(this.pass, written.element).length };
        return step === "element" ? cells(written.element) : UNBOUNDED;
      case "list":
      case "set":
        return step === undefined
          ? NO_KEY
          : step === "element"
            ? cells(written.element)
            : UNBOUNDED;
      case "object": {
        if (step === undefined) return NO_KEY;
        const property = written.properties?.find(({ name }) => propertyStep(name) === step);
        return property === undefined ? UNBOUNDED : cells(property.type);
      }
      case "atom":
        return step === undefined ? NO_KEY : UNBOUNDED;
      default:
        return UNBOUNDED;
    }
  }

  /** A place at a node: what its last store there leaves, else what every way to the node brings. */
  #placeWays(question: Extract<Question, { readonly kind: "place" }>): Ways {
    const { program, lists, handlers } = this.pass;
    const { place, path, node, call } = question;
    const below = keyOf(place, joinSteps(path, ["element"]));
    const stores = this.#storesOf(place, path);
    // (no way back from the program's entry, in no region; a block that stores here may have run on any way, the exact
    // path's X7)
    if (
      stores.size === 0 ||
      node.region < 0 ||
      !program.live(node) ||
      program.blockReachable(node) ||
      (handlers.handlerTouches(below) && handlers.afterSomeCreation(node))
    )
      return UNBOUNDED;
    if (question.stores > 0) {
      const before = this.#ask({ ...question, stores: question.stores - 1 });
      return this.#landed(stores.get(node)![question.stores - 1]!, path, call, before);
    }
    const at = (from: FlowNode, entered: EnteredSite | null): string =>
      this.#place(place, path, from, entered);
    // the nearest store on every way here, where nothing that stores here lies between (X4 to X6)
    const nearest = lists.reachingDef(below, node, true)?.def.node;
    if (
      nearest !== undefined &&
      program.dom.edom(nearest) === program.dom.edom(node) &&
      lists.eventIn(below, this.#span(nearest, node)) === null
    )
      return over([at(nearest, call)]);
    const site = this.memos.entered.get(node);
    const position = program.position(node);
    if (site !== undefined && lists.eventIn(below, [[position, position]]) === "call")
      return site.callees.some((callee) => callee.kind === "file")
        ? UNBOUNDED
        : over(site.callees.map((callee) => at(callee.exit, site)));
    // else back to where what stores comes in on another way
    const before = this.#lastChange(below, node, nearest ?? null);
    if (before !== node) return over([at(before, call)]);
    const region = program.flow.regions[node.region]!;
    const enters = node === region.entry;
    if (enters && region.kind === "function" && call !== null) return over([at(call.callIn, null)]);
    const ways = (site === undefined ? program.flow.predecessors(node) : [site.callIn]).filter(
      (from) => program.liveWay(from, node),
    );
    this.#step(1 + ways.length);
    return ways.length === 0 ? UNBOUNDED : over(ways.map((way) => at(way, enters ? null : call)));
  }

  /**
   * The nearest dominator of `node`, itself included, that what may store under `below` after `nearest` reaches on some
   * way: the call that stores, where its own way meets the node's, the head of a loop around the node, or the node's
   * boundary. From there on to the node nothing stores.
   */
  #lastChange(below: string, node: FlowNode, nearest: FlowNode | null): FlowNode {
    const { program, lists, definitions } = this.pass;
    const [start, end] = [program.position(node), program.positionEnd(node)];
    const first = nearest === null ? -1 : program.position(nearest);
    let found: FlowNode | null = null;
    const meets = (at: FlowNode | null | undefined): void => {
      if (at == null || program.position(at) <= first) return;
      if (found === null || program.position(at) > program.position(found)) found = at;
    };
    const boundary = program.dom.edom(node);
    if (nearest === null || boundary !== program.dom.edom(nearest)) meets(boundary);
    for (const round of this.#loopsSince(nearest, node)) meets(round);
    // (of all stores, those next to the node in the dominators' walk have a way that meets the node's last)
    for (const positions of [
      lists.eventList(below),
      ...definitions.stored
        .above(below, false)
        .map((key) => lists.definitionsOf(key).eventPositions),
      ...definitions.callEventsOf(below).map((calls) => calls.positions),
    ])
      for (const store of [
        positions[lowerBound(this.work, positions, start) - 1],
        positions[lowerBound(this.work, positions, end + 1)],
      ])
        if (store !== undefined && store > first) meets(this.#belowMeeting(node, store));
    return found ?? node;
  }

  /** The dominator of `node` at the position `store`, else the last one on the way up that does not dominate it. */
  #belowMeeting(node: FlowNode, store: number): FlowNode {
    const { program } = this.pass;
    const { nodes } = program.flow;
    const dominates = (at: FlowNode): boolean =>
      program.position(at) <= store && store <= program.positionEnd(at);
    const far = (this.memos.far ??= this.#farDominators());
    for (let at = node; ;) {
      this.#step();
      const up = program.dom.idom(at);
      if (up === null || up === at) return at;
      const jump = nodes[far[at.id]!]!;
      if (!dominates(jump)) at = jump;
      else if (dominates(up)) return program.position(up) === store ? up : at;
      else at = up;
    }
  }

  /** Each node's far dominator: its dominator's dominator's … by lengths that double, one for each node. */
  #farDominators(): readonly number[] {
    const { program } = this.pass;
    const { nodes } = program.flow;
    this.work.charge("indexSteps", 2 * nodes.length);
    const far = nodes.map(() => 0);
    const depth = nodes.map(() => 0);
    const inOrder = nodes.filter((node) => program.position(node) >= 0);
    inOrder.sort((a, b) => program.position(a) - program.position(b));
    for (const node of inOrder) {
      const up = program.dom.idom(node) ?? node;
      if (up === node) {
        far[node.id] = node.id;
        continue;
      }
      const next = far[up.id]!;
      const beyond = far[next]!;
      depth[node.id] = depth[up.id]! + 1;
      far[node.id] =
        depth[up.id]! - depth[next]! === depth[next]! - depth[beyond]! ? beyond : up.id;
    }
    return far;
  }

  /** The loops that bring control back to the node and that `from` stands outside of, by where their rounds begin. */
  #loopsSince(from: FlowNode | null, node: FlowNode): readonly FlowNode[] {
    const around = node.kind === "loop-head" ? [...node.loops, node] : node.loops;
    return around.flatMap((loop) =>
      from?.loops.includes(loop) === true ? [] : [this.memos.rounds.get(loop) ?? loop],
    );
  }

  /** Where a store may land after `from` and before `node`: anywhere below `from` where a loop leads back to `node`. */
  #span(from: FlowNode, node: FlowNode): readonly PositionRange[] {
    const { program, lists } = this.pass;
    return this.#loopsSince(from, node).length === 0
      ? lists.spanBetween(from, node)
      : [[program.position(from) + 1, program.positionEnd(from)]];
  }

  /** What a store leaves at the path, where `before` is what it found. */
  #landed(d: Definition, path: readonly string[], call: EnteredSite | null, before: string): Ways {
    if (d.fn !== undefined || d.how === "parameter") return this.#arguments(d, path, call);
    if (!this.pass.lists.certain(d)) return UNBOUNDED;
    const rest = path.slice(d.path.length);
    const own = d.path.length === path.length && !d.weak;
    const under = d.path.length > path.length;
    switch (d.kind) {
      case "clear":
        return own ? NO_KEY : over([before]);
      case "weaken":
        return over([before], own ? -1 : 0);
      case "whole":
        if (under) return over([before], 1);
        return d.value === undefined
          ? UNBOUNDED
          : over([this.#value(d.value, rest, call), ...(d.weak ? [before] : [])]);
      case "add":
        // (into a collection that an entry holds, or that holds the dict)
        if (under) return over([before]);
        return d.value === undefined || rest[0] !== "element" || d.how === "entry"
          ? UNBOUNDED
          : over([before, this.#value(d.value, d.how === "elements" ? rest : rest.slice(1), call)]);
      case "possible":
      case "const":
        return UNBOUNDED;
    }
  }

  /** What a parameter takes: the argument of the call the walk came by, else of each call, or its default. */
  #arguments({ place, node }: Definition, path: readonly string[], call: EnteredSite | null): Ways {
    const { program, definitions } = this.pass;
    const region = program.flow.regions[node.region]!;
    const sites = (call === null ? program.flow.sitesOf(region) : [call]).filter((site) =>
      program.live(site.callIn),
    );
    const given = sites.map((site) => {
      this.#step();
      const passed = this.memos.passed.get(site.callOut);
      if (passed === undefined) return null;
      const argument = passed.actuals().get(place);
      if (argument !== undefined) return this.#value(argument, path, null);
      const standing = definitions.defaultOf(place)?.value;
      return standing === undefined ? null : this.#value(standing, path, site);
    });
    return given.length === 0 || given.includes(null)
      ? UNBOUNDED
      : over(given.filter((question) => question !== null));
  }
}
