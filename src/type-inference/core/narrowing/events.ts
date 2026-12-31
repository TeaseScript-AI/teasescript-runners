import type { CorePass } from "../answers.js";
import { CapReached, joinParts, keep, keepText, keptParts, WorkLedger } from "../budget.js";
import {
  keyPlace,
  keptPath,
  type CallEvents,
  type Definition,
  type Key,
  type PositionRange,
} from "../definitions.js";
import type { Callable, FlowLoop, FlowNode } from "../flow-graph.js";
import {
  corridorScratch,
  liveCorridor,
  type Corridor,
  type CorridorScratch,
} from "../flow-graph/live-paths.js";
import { makeItem, type ContextWord, type Item, type ItemTag } from "../items.js";
import {
  locationOf,
  stablePath,
  type Narrowing,
  type NarrowingIndex,
  type NarrowingMeet,
  type PathStep,
  type StablePath,
} from "./narrowings.js";
import {
  copied,
  each,
  every,
  holds,
  mapped,
  passing,
  some,
  sorted,
  steps,
} from "../charged-iteration.js";
import { countIn, lowerBound } from "./statement-tree.js";
import { propertyStep } from "../projection-steps.js";
import type { Work } from "../solver.js";

/*
 * Whether a narrowing definition G still answers a read at n (r4-403): `README.md` gives its events. Each is counted in
 * intervals of the dominator walk by binary search in the lists the stores have, never in a copy per (key × node); a
 * location's stores carry one tree of union demands, so a query over a range checks O(log c) nodes, and a lost fact
 * re-runs only the nodes above its store and their readers.
 */

/** An event list of G with the word a first event in it gives. */
interface EventList {
  readonly positions: readonly number[];
  readonly word: ContextWord;
  /** The location key's own list, whose candidates the preserving test decides. */
  readonly own: boolean;
  /** The key whose definitions the list's positions are (with its descendants' where `own`), or `null`. */
  readonly key: Key | null;
}

/**
 * What G's lists answer in a range set before the preserving test (`NarrowingEvents.#static`): the first event's
 * position and word, the own list's events no candidate is counted in, and the own list's ranges that hold candidates.
 */
interface StaticEvents {
  readonly ranges: readonly PositionRange[];
  readonly candidates: boolean;
  readonly at: number;
  readonly word: ContextWord | null;
  readonly owned: readonly PositionRange[];
}

/** A refined location's stores (the preserving test's candidates), by dominator position, with their positions. */
interface Candidates {
  readonly positions: readonly number[];
  readonly stores: readonly Definition[];
}

/**
 * One part of the events between G and a read along their corridor (`NarrowingEvents.#along`): the first event no
 * candidate is, by position, with its list's word, and the candidates (their indexes in G's location's array), which
 * the preserving test decides.
 */
interface AlongPart {
  at: number;
  word: ContextWord | null;
  readonly owned: number[];
}

/**
 * #4251's bound: a proof is judged by the live ways (`#along`) only where its establishment's dominator subtree spans
 * at most `PROOF_TICKS` ticks of the dominator walk (two per node) and, for a join, at most `JOIN_PARTS` proofs, itself
 * included, and `JOIN_LINKS` links, each part so sized; one structural query (`#slot`) at most `SLOT_STEPS` steps.
 */
const PROOF_TICKS = 96;
const JOIN_PARTS = 96;
const JOIN_LINKS = 192;
const SLOT_STEPS = 1_024;

/** A part of a structural query's answer: its first event's word, and its asked candidates' union nodes. */
interface SlotPart {
  readonly word: ContextWord | null;
  readonly ranges: readonly (readonly [number, number])[];
}

/** A structural query's answer, `unknown` where its corridor is, or `base` where its share ran out. */
type Slot = { readonly loop: SlotPart; readonly main: SlotPart } | "unknown" | "base";

/** Definitions by position, each one's target's stable path where it is a whole assignment, else `null`. */
type Targets = ReadonlyMap<number, readonly (StablePath | null)[]>;

/** The shared indexes a structural query reads (`#slot`), looked up before its share. */
interface Prepared {
  readonly nodes: readonly FlowNode[];
  readonly events: readonly EventList[];
  readonly stores: Candidates;
  /** Per event list, its key's definitions (`#definitionsAt`), or `null` for a list without one. */
  readonly targets: readonly (Targets | null)[];
}

/**
 * Whether `target`, a store's path, leaves every cell `path` goes through as it was: one root, equal steps up to the
 * first that differs, and there two fixed indexes, each a whole number at least 0, distinct as their texts are value
 * keys (a list is copied on assignment, V30, so no other path reaches those cells). A step held in a variable, an
 * element read or a key differs as no such index.
 */
function otherIndex(target: StablePath, path: StablePath, work: WorkLedger): boolean {
  work.charge("eventSteps");
  if (target.root !== path.root) return false;
  const index = (step: PathStep): number | null => {
    work.charge("eventSteps");
    if (step.kind !== "fixed" || !step.text.startsWith("number:")) return null;
    const value = Number(step.text.replace("number:", ""));
    return Number.isInteger(value) && value >= 0 && value <= Number.MAX_SAFE_INTEGER ? value : null;
  };
  const same = (step: PathStep, other: PathStep): boolean => {
    work.charge("eventSteps");
    if (step.kind === "property") return other.kind === "property" && other.name === step.name;
    if (step.kind === "fixed") return other.kind === "fixed" && other.text === step.text;
    if (step.kind === "variable") return other.kind === "variable" && other.place === step.place;
    return false;
  };
  const length = target.steps.length < path.steps.length ? target.steps.length : path.steps.length;
  let at = 0;
  for (const _ of steps(
    work,
    "eventSteps",
    () => at < length && same(target.steps[at]!, path.steps[at]!),
  ))
    at += 1;
  if (at === length) return false;
  return index(target.steps[at]!) !== null && index(path.steps[at]!) !== null;
}

/**
 * Whether the `count` events of one of G's lists at `position`, by their definitions `targets`, each leave G's cells
 * as they were (`otherIndex`), and no invalidation of G's collections (its `member` lists) stands there. Any other
 * effect at that node, or one this cannot place, keeps the event.
 */
function otherCell(
  g: Narrowing,
  position: number,
  count: number,
  targets: Targets,
  prepared: Prepared,
  work: WorkLedger,
): boolean {
  work.charge("eventSteps");
  const there = targets.get(position) ?? [];
  if (there.length !== count) return false;
  const invalidated = some(work, "eventSteps", prepared.events, (list) => {
    work.charge("eventSteps");
    return list.word === "member" && countIn(work, list.positions, position, position + 1) > 0;
  });
  if (invalidated) return false;
  return every(work, "eventSteps", there, (target) => {
    work.charge("eventSteps");
    return target !== null && otherIndex(target, g.path, work);
  });
}

/**
 * The union tree's canonical nodes [lo, hi) over `size` candidates that cover each run [from, to) of candidate indexes,
 * in order: O(log size) per run, with an explicit stack.
 */
function canonical(
  work: WorkLedger,
  runs: readonly (readonly [number, number])[],
  size: number,
): (readonly [number, number])[] {
  work.charge("eventSteps");
  const nodes: (readonly [number, number])[] = [];
  for (const [from, to] of each(work, "eventSteps", runs)) {
    const pending: (readonly [number, number])[] = [[0, size]];
    for (const _ of steps(work, "eventSteps", () => from < to && pending.length > 0)) {
      const [lo, hi] = pending.pop()!;
      if (hi <= from || lo >= to) continue;
      if (from <= lo && hi <= to) {
        nodes.push([lo, hi]);
        continue;
      }
      const middle = (lo + hi) >> 1;
      pending.push([middle, hi], [lo, middle]);
    }
  }
  return nodes;
}

/**
 * Whether every kind of `items` lies within `kinds` (an integer within a number; anything within `unknown`): each item
 * compared with each kind, charged.
 */
function keptWithin(items: readonly Item[], kinds: readonly ItemTag[], work: WorkLedger): boolean {
  work.charge("exactValues");
  if (holds(work, "exactValues", kinds, "unknown")) return true;
  return every(
    work,
    "exactValues",
    items,
    (item) =>
      item.tag === "empty" ||
      holds(work, "exactValues", kinds, item.tag) ||
      (item.tag === "integer" && holds(work, "exactValues", kinds, "number")),
  );
}

/** `ranges` without the positions `cuts` cover, each range compared with each cut charged. */
function without(
  ranges: readonly PositionRange[],
  cuts: readonly PositionRange[],
  work: WorkLedger,
): PositionRange[] {
  work.charge("eventSteps");
  let left = copied(work, "eventSteps", ranges);
  for (const [cut, end] of each(work, "eventSteps", cuts)) {
    const next: PositionRange[] = [];
    for (const [low, high] of each(work, "eventSteps", left)) {
      if (high < cut || low > end) {
        next.push([low, high]);
        continue;
      }
      if (low < cut) next.push([low, cut - 1]);
      if (high > end) next.push([end + 1, high]);
    }
    left = next;
  }
  return left;
}

export class NarrowingEvents {
  /** Per collection key, the callables ordinary code may run outside its activation that hold an invalidation of it. */
  readonly #outside = new Map<Key, readonly Callable[]>();
  /** Per narrowing, the call sites that may store one of its dependency keys (`#callEvents`). */
  readonly #callsOf = new Map<Narrowing, CallEvents>();
  /**
   * Per key, its assignments by the refined location they store, made on the key's first question (the preserving
   * test's candidates).
   */
  readonly #stored = new Map<Key, ReadonlyMap<string, readonly Definition[]>>();
  /** #4545, #4006: per store or flow node and location, the narrowing `holds` judges a path from there (`#storePart`). */
  readonly #storeParts = new Map<string, Narrowing>();
  /** Per refined location, its candidates by dominator position, sorted. */
  readonly #candidates = new Map<string, Candidates>();
  /** Per key (and per key with its descendants), its definitions' text offsets by file (an operand region's events). */
  readonly #text = new Map<string, ReadonlyMap<number, readonly number[]>>();
  /** Per narrowing, the word of its condition's window (`#inWindow`), and its lists' static answers per range set. */
  readonly #windowWords = new Map<Narrowing, ContextWord | null>();
  /**
   * #4440: per join's proof, the word of its parts on their ways where no kinds are asked (`#ways`): then no store is
   * preserving and the walk reads no answer, so it is the same at every read and kept from the first.
   */
  readonly #staticWays = new Map<Narrowing, ContextWord | null>();
  /** The same, for a join outside #4251's bound, which the base policy judges (`#exact`). */
  readonly #baseWays = new Map<Narrowing, ContextWord | null>();
  readonly #statics = new Map<Narrowing, Map<number, Map<number, StaticEvents[]>>>();
  /** Per narrowing, its event lists (by position) and its fields' keys; per key, its prefixes' keys with definitions. */
  readonly #eventsOf = new Map<Narrowing, readonly EventList[]>();
  readonly #fieldsOf = new Map<Narrowing, readonly Key[]>();
  readonly #prefixesOf = new Map<Key, readonly Key[]>();
  /** Per loop head, its loop. */
  readonly #loops = new Map<FlowNode, FlowLoop>();
  /**
   * Every loop's head, body and exit, and the positions of the reached heads and bodies, sorted: made for the first proof
   * inside #4251's bound (`#loopIndex`), so a program with none pays the base's work.
   */
  #loopNodes: Set<FlowNode> | null = null;
  readonly #loopEntries: number[] = [];
  /** The reached nodes by position, made on the first structural query (`#slot`); the corridor walks' marks. */
  #atPosition: FlowNode[] | null = null;
  #scratch: CorridorScratch | null = null;
  /** Per key and `below`, its definitions' targets by position (`#definitionsAt`). */
  readonly #defsAt = new Map<string, Targets>();
  /** Per proof, whether it lies inside #4251's bound (`#exact`), and its structural queries by endpoint (`#slot`). */
  readonly #eligible = new Map<Narrowing, boolean>();
  readonly #slots = new Map<Narrowing, Map<FlowNode, (Slot | undefined)[]>>();
  /** The program's ledger. */
  readonly #work: WorkLedger;

  public constructor(
    readonly pass: CorePass,
    readonly index: NarrowingIndex,
  ) {
    pass.program.work.charge("indexSteps");
    this.#work = pass.program.work;
    for (const loop of each(pass.program.work, "indexSteps", pass.program.flow.loops))
      this.#loops.set(loop.head, loop);
  }

  /**
   * Whether G answers a read at `node` (r4-403), or the first failing condition's word: both live (`dead-code`), G
   * dominating it (`branch`), one boundary (`label`, `call`), no event between (its word; `loop` in a loop around the
   * read only; `CoreProgram.effectNode` says where a method's stands), no block's interference (`handler`), no
   * reference (`unmodelled`). Without `kinds` no store preserves; for a loop at G, the read or between, see `#along`.
   */
  public *holds(
    g: Narrowing,
    node: FlowNode,
    kinds: readonly ItemTag[] | null,
  ): Work<ContextWord | null> {
    this.#work.charge("exactQueries");
    const { program } = this.pass;
    if (!program.live(node) || !program.live(g.node)) return "dead-code";
    if (yield* this.pass.contract.refReceiver(g.key)) return "unmodelled";
    // (#4440: a join's proof holds where each of its parts holds on its way, and from the join on as a branch's)
    if (g.meets !== undefined) {
      const word = yield* this.#ways(g, kinds);
      if (word !== null) return word;
    }
    if (g.region !== null) return this.#inOperand(g, node);
    if (!program.dom.dominates(g.node, node)) return "branch";
    const boundary = program.dom.edom(node);
    if (program.dom.edom(g.node) !== boundary)
      return boundary?.statement?.kind === "labelStatement" ? "label" : "call";
    const events = this.#events(g);
    const span = this.pass.lists.spanBetween(g.node, node);
    let word: ContextWord | null;
    // (a proof's own size first, as in `environment`: one past it pays the base's work)
    const slot =
      program.positionEnd(g.node) - program.position(g.node) <= PROOF_TICKS &&
      this.#queries(g, node)
        ? this.#slot(g, node, false, span, kinds !== null)
        : "base";
    if (slot !== "base") {
      if (slot === "unknown") return "loop";
      if ((yield* this.#judge(g, slot.loop, kinds)) !== null) return "loop";
      const before = this.#inWindow(g);
      if (before !== null) return before;
      word = yield* this.#judge(g, slot.main, kinds);
    } else {
      const passed = node.loops.length === 0 ? [] : yield* this.#passed(g, node, events, kinds);
      if (passed === null) return "loop";
      const before = this.#inWindow(g);
      if (before !== null) return before;
      word = yield* this.#first(g, events, without(span, passed, program.work), kinds);
    }
    if (word !== null) return word;
    if (program.blockReachable(node)) return "handler";
    if (this.#touched(g) && this.#registered(node)) return "handler";
    return null;
  }

  /**
   * #4545: the whole store of `path`'s location, or with `prefix` a prefix's (#4006), nearest dominating `node`
   * (`reachingDef`; `before`: not at `node`), with the path's steps below its target; `word`: `null` where `holds` finds
   * no event of the whole path between (a store to a held selector's binding is one), else the failing word (`branch`:
   * a store on one way). A value moving the target's selectors is the caller's to refuse (`provedThrough`).
   */
  public *reachingStore(
    path: StablePath,
    node: FlowNode,
    prefix = false,
    before = true,
  ): Work<{
    readonly def: Definition;
    readonly rest: number;
    readonly word: ContextWord | null;
  } | null> {
    this.#work.charge("eventSteps");
    const { program, lists } = this.pass;
    const dependencies = this.index.dependenciesOf(path);
    const reaching = lists.reachingDef(dependencies.key, node, before);
    const best = reaching?.def;
    if (
      best === undefined ||
      (!prefix && reaching!.rest.length > 0) ||
      best.kind !== "whole" ||
      best.value === undefined ||
      !lists.kept(best) ||
      !program.live(best.node) ||
      program.inBlockCode(best.node)
    )
      return null;
    const statement = best.node.statement;
    const location = locationOf(path, this.#work);
    let rest = path.steps.length;
    if (statement?.kind === "letStatement") {
      if (rest > 0 && !prefix) return null;
    } else {
      if (statement?.kind !== "assignmentStatement") return null;
      const target = stablePath(program, best.node.file, statement.target, false, best.place);
      rest -= target?.steps.length ?? 0;
      if (
        target === null ||
        rest < 0 ||
        (!prefix && rest > 0) ||
        locationOf(target, this.#work) !== (rest === 0 ? location : this.#locationAbove(path, rest))
      )
        return null;
    }
    const part = this.#storePart(path, location, "store", best.uid, best.node, dependencies);
    return { def: best, rest, word: yield* this.holds(part, node, null) };
  }

  /** The location of `path` without its last `rest` steps, each step charged. */
  #locationAbove(path: StablePath, rest: number): string {
    this.#work.charge("eventSteps");
    const steps: PathStep[] = [];
    for (const step of each(this.#work, "eventSteps", path.steps)) {
      if (steps.length === path.steps.length - rest) break;
      steps.push(step);
    }
    return locationOf({ root: path.root, steps }, this.#work);
  }

  /**
   * #4006: whether no event of `path`'s comes between `from`, a join every way to `node` passes, and `node`, judged by
   * `holds` as a test's definition at the join would be.
   */
  public *untouchedAfter(path: StablePath, from: FlowNode, node: FlowNode): Work<boolean> {
    this.#work.charge("eventSteps");
    const location = locationOf(path, this.#work);
    const dependencies = this.index.dependenciesOf(path);
    const part = this.#storePart(path, location, "node", from.id, from, dependencies);
    return (yield* this.holds(part, node, null)) === null;
  }

  /**
   * #4006: whether no event of `path`'s falls in `from`'s dominator subtree: the one way into a join that `from` begins
   * (`ProofTransport.supply`), whose other ways the subtree holds none of.
   */
  public *untouchedUnder(path: StablePath, from: FlowNode): Work<boolean> {
    this.#work.charge("eventSteps");
    const { program } = this.pass;
    const location = locationOf(path, this.#work);
    const dependencies = this.index.dependenciesOf(path);
    const part = this.#storePart(path, location, "node", from.id, from, dependencies);
    const range: PositionRange = [program.position(from), program.positionEnd(from)];
    return (yield* this.#first(part, this.#events(part), [range], null)) === null;
  }

  /**
   * The narrowing `holds` judges `path` from, at a store (`owner` `"store"`, its `uid`) or a flow node (`"node"`, its
   * `id`), made once per owner, number and location: the two kinds of number both count from 0.
   */
  #storePart(
    path: StablePath,
    location: string,
    owner: "store" | "node",
    id: number,
    node: FlowNode,
    dependencies: ReturnType<NarrowingIndex["dependenciesOf"]>,
  ): Narrowing {
    this.#work.charge("eventSteps");
    const partKey = keptParts(this.#work, owner, id, location);
    let part = this.#storeParts.get(partKey);
    if (part === undefined) {
      part = {
        location,
        path,
        elements: 0,
        key: dependencies.key,
        variables: dependencies.variables,
        collections: dependencies.collections,
        node,
        region: null,
        window: null,
        input: node,
        form: { kind: "non-null" },
      };
      this.#storeParts.set(partKey, part);
    }
    return part;
  }

  #loopy(node: FlowNode, work: WorkLedger = this.#work): boolean {
    work.charge("eventSteps");
    return node.loops.length > 0 || (this.#loopNodes ?? this.#loopIndex()).has(node);
  }

  /**
   * Whether `holds`, unless an earlier condition answers, makes its structural query (`#slot`) for G at `node`, and
   * `environment` gives the read its own cut: both live, no operand region, G dominating it with one boundary, G inside
   * #4251's bound, a loop at the read or under G. A failing join way or a reference receiver's `unmodelled` (the
   * solver's) answers first, so there the cut stands without a query.
   */
  #queries(g: Narrowing, node: FlowNode): boolean {
    this.#work.charge("eventSteps");
    const { program } = this.pass;
    return (
      g.region === null &&
      program.live(node) &&
      program.live(g.node) &&
      program.dom.dominates(g.node, node) &&
      program.dom.edom(g.node) === program.dom.edom(node) &&
      program.positionEnd(g.node) - program.position(g.node) <= PROOF_TICKS &&
      (this.#eligible.get(g) ?? this.#exact(g)) &&
      (this.#loopy(node) || this.#loopsUnder(g.node))
    );
  }

  /** Whether `node` lies in a loop, or a loop's head or body lies in its dominator subtree (a binary search). */
  #loopsUnder(node: FlowNode): boolean {
    this.#work.charge("eventSteps");
    if (this.#loopy(node)) return true;
    const { program } = this.pass;
    const index = lowerBound(this.#work, this.#loopEntries, program.position(node) + 1);
    return (
      index < this.#loopEntries.length && this.#loopEntries[index]! <= program.positionEnd(node)
    );
  }

  /** `#loopNodes` and `#loopEntries`, made once. */
  #loopIndex(): ReadonlySet<FlowNode> {
    this.#work.charge("indexSteps");
    if (this.#loopNodes !== null) return this.#loopNodes;
    const program = this.pass.program;
    const nodes = new Set<FlowNode>();
    for (const loop of each(program.work, "indexSteps", program.flow.loops))
      for (const node of each(program.work, "indexSteps", [loop.head, loop.body, loop.exit])) {
        nodes.add(node);
        if (node !== loop.exit && program.reached(node))
          this.#loopEntries.push(program.position(node));
      }
    sorted(program.work, "indexSteps", this.#loopEntries, (a, b) => a - b);
    this.#loopNodes = nodes;
    return nodes;
  }

  /**
   * The code of the loops NODE lies in and G's test does not, or `null` where one holds an event or a breaking store
   * of G's ("loop"): the one judge of those loops for a read (`holds`) and for the proof around a join (`#ways`), whose
   * events between ask their span without that code; asked only where NODE lies in a loop, a call's unit charged.
   */
  *#passed(
    g: Narrowing,
    node: FlowNode,
    events: readonly EventList[],
    kinds: readonly ItemTag[] | null,
  ): Work<PositionRange[] | null> {
    this.#work.charge("eventSteps");
    const work = this.#work;
    const passed: PositionRange[] = [];
    for (const head of each(work, "eventSteps", node.loops)) {
      if (holds(work, "eventSteps", g.node.loops, head)) continue;
      const loop = this.#loops.get(head);
      if (loop === undefined) return null;
      const inside = this.#inside(loop);
      if ((yield* this.#first(g, events, inside, kinds, loop)) !== null) return null;
      for (const range of each(work, "eventSteps", inside)) passed.push(range);
    }
    return passed;
  }
  /**
   * Whether G lies inside #4251's bound, once per proof: its establishment's subtree within `PROOF_TICKS`, and for a
   * join every part's, walked by an explicit stack that stops before reading a proof's links past `JOIN_LINKS`, and
   * at the first part past `JOIN_PARTS` before sizing it. Outside it, the base policy judges G at every read
   * (`#passed`, `#first`), and its environment is the base's.
   */
  #exact(g: Narrowing): boolean {
    this.#work.charge("eventSteps");
    const known = this.#eligible.get(g);
    if (known !== undefined) return known;
    const { program } = this.pass;
    const work = this.#work;
    const sized = (part: Narrowing): boolean => {
      work.charge("eventSteps");
      return program.positionEnd(part.node) - program.position(part.node) <= PROOF_TICKS;
    };
    let exact = sized(g);
    const pending = [g];
    const seen = new Set<Narrowing>([g]);
    let links = 0;
    for (const _ of steps(work, "eventSteps", () => exact && pending.length > 0)) {
      const meets = pending.pop()!.meets ?? [];
      links += meets.length;
      exact = links <= JOIN_LINKS;
      let index = 0;
      for (const _ of steps(work, "eventSteps", () => exact && index < meets.length)) {
        const part = meets[index]!.g;
        index += 1;
        if (seen.has(part)) continue;
        seen.add(part);
        exact = seen.size <= JOIN_PARTS && sized(part);
        if (exact) pending.push(part);
      }
    }
    this.#eligible.set(g, exact);
    return exact;
  }

  /**
   * G's structural query at `at` (`#along`, then its asked candidates' union nodes), once per (G, `at`, `after`,
   * `candidates`), within a share of `SLOT_STEPS` steps: a charge that would pass it is refused before it is made, the
   * partial answer dropped and `base` kept, so the base policy judges that query. The shared indexes it reads are
   * built and looked up before, charged to the program.
   */
  #slot(
    g: Narrowing,
    at: FlowNode,
    after: boolean,
    span: readonly PositionRange[],
    candidates: boolean,
  ): Slot {
    this.#work.charge("eventSteps");
    let byNode = this.#slots.get(g);
    if (byNode === undefined) {
      byNode = new Map();
      this.#slots.set(g, byNode);
    }
    let kept = byNode.get(at);
    if (kept === undefined) {
      kept = [];
      byNode.set(at, kept);
    }
    const index = (after ? 2 : 0) + (candidates ? 1 : 0);
    const known = kept[index];
    if (known !== undefined) return known;
    if (this.#loopNodes === null) this.#loopIndex();
    const events = this.#events(g);
    const targets: (Targets | null)[] = [];
    for (const list of each(this.#work, "eventSteps", events))
      targets.push(list.key === null ? null : this.#definitionsAt(list.key, list.own));
    const prepared: Prepared = {
      nodes: this.#nodesByPosition(),
      events,
      stores: this.#candidatesOf(g),
      targets,
    };
    this.#scratch ??= corridorScratch(this.#work);
    // (the query's own steps, charged to the program when it ends)
    const share = new WorkLedger(SLOT_STEPS);
    let slot: Slot;
    try {
      slot = share.capped(SLOT_STEPS, () => {
        share.charge("eventSteps");
        const along = this.#along(g, at, after, span, candidates, prepared, share);
        return along === null
          ? "unknown"
          : {
              loop: this.#slotPart(along.loop, prepared.stores, share),
              main: this.#slotPart(along.main, prepared.stores, share),
            };
      });
    } catch (error) {
      if (!(error instanceof CapReached)) throw error;
      slot = "base";
    }
    this.#work.charge("eventSteps", share.total);
    if (slot !== "unknown" && slot !== "base")
      keep(this.#work, slot.loop.ranges.length + slot.main.ranges.length);
    kept[index] = slot;
    return slot;
  }

  /**
   * A part of `#along`'s answer with the candidates the preserving test asks (before the first call site, where one
   * comes first) as the union tree's canonical nodes of their runs: a gap between two is a candidate left out.
   */
  #slotPart(part: AlongPart, stores: Candidates, work: WorkLedger): SlotPart {
    work.charge("eventSteps");
    if (part.word === "branch" || part.owned.length === 0) return { word: part.word, ranges: [] };
    const asked =
      part.word === "call"
        ? passing(work, "eventSteps", part.owned, (index) => stores.positions[index]! <= part.at)
        : part.owned;
    const runs: [number, number][] = [];
    for (const index of each(work, "eventSteps", asked)) {
      const last = runs[runs.length - 1];
      if (last !== undefined && last[1] === index) last[1] = index + 1;
      else runs.push([index, index + 1]);
    }
    return { word: part.word, ranges: canonical(work, runs, stores.stores.length) };
  }

  /**
   * G's events up to `at` where a loop lies at either or between (V30 §13, ADR 0021 rule 5.5), `null` where unknown: an
   * event, where G, `at` or it is in or at a loop, only on a live way from G (`liveCorridor`), `at`'s own if a way
   * returns to it or with `after`; others in `span`; calls by `#calls`; none `otherCell` excludes. Without `after`, those
   * in `at`'s loops that do not enclose G are the `loop` part, the rest `main`. One visit per event, one walk.
   */
  #along(
    g: Narrowing,
    at: FlowNode,
    after: boolean,
    span: readonly PositionRange[],
    candidates: boolean,
    prepared: Prepared,
    work: WorkLedger,
  ): { readonly loop: AlongPart; readonly main: AlongPart } | null {
    work.charge("eventSteps");
    const { program } = this.pass;
    const loop: AlongPart = { at: Infinity, word: null, owned: [] };
    const main: AlongPart = { at: Infinity, word: null, owned: [] };
    // (the outermost loop around `at` that does not enclose G: its depth in `at`'s loops, and its head)
    let depth = -1;
    if (!after)
      for (const [index, head] of each(work, "eventSteps", at.loops.entries()))
        if (depth < 0 && !holds(work, "eventSteps", g.node.loops, head)) depth = index;
    const around = depth < 0 ? null : at.loops[depth]!;
    const inAround = (node: FlowNode): boolean => {
      work.charge("eventSteps");
      return around !== null && (node === around || node.loops[depth] === around);
    };
    const ends = this.#loopy(g.node, work) || this.#loopy(at, work);
    let corridor: Corridor | null | undefined;
    const along = (node: FlowNode): boolean | null => {
      work.charge("eventSteps");
      if (corridor === undefined) corridor = this.#corridor(g.node, at, work);
      if (corridor === null) return null;
      if (node === at) return node !== g.node && (after || corridor.again);
      return corridor.passes(node);
    };
    const nodes = prepared.nodes;
    const stores = candidates ? prepared.stores.positions : [];
    const low = program.position(g.node) + 1;
    const high = program.positionEnd(g.node);
    for (const [which, list] of each(work, "eventSteps", prepared.events.entries())) {
      if (list.word === "call") {
        this.#calls(list.positions, span, around, loop, main, work);
        continue;
      }
      let index = lowerBound(work, list.positions, low);
      const end = lowerBound(work, list.positions, high + 1);
      for (const _ of steps(work, "eventSteps", () => index < end)) {
        const position = list.positions[index]!;
        let next = index + 1;
        for (const _ of steps(
          work,
          "eventSteps",
          () => next < end && list.positions[next] === position,
        ))
          next += 1;
        const count = next - index;
        index = next;
        const node = nodes[position]!;
        let counted: boolean | null;
        if (ends || this.#loopy(node, work)) {
          counted = along(node);
          if (counted === null) return null;
        } else
          counted = some(
            work,
            "eventSteps",
            span,
            ([from, to]) => from <= position && position <= to,
          );
        const targets = prepared.targets[which] ?? null;
        if (counted && targets !== null && otherCell(g, position, count, targets, prepared, work))
          counted = false;
        if (!counted) continue;
        const part = inAround(node) ? loop : main;
        let owned = 0;
        if (list.own && candidates) {
          const first = lowerBound(work, stores, position);
          owned = countIn(work, stores, position, position + 1);
          let taken = 0;
          for (const _ of steps(work, "eventSteps", () => taken < owned)) {
            part.owned.push(first + taken);
            taken += 1;
          }
        }
        if (count > owned && position < part.at) {
          part.at = position;
          part.word = list.word;
        }
      }
    }
    return { loop, main };
  }

  /**
   * The call sites of G's call list as without loops: the first in `span` outside the loop `around` (the `main`
   * part's), and any in that loop's code (the `loop` part's).
   */
  #calls(
    positions: readonly number[],
    span: readonly PositionRange[],
    around: FlowNode | null,
    loop: AlongPart,
    main: AlongPart,
    work: WorkLedger,
  ): void {
    work.charge("eventSteps");
    const inside = around === null ? [] : this.#inside(this.#loops.get(around)!, work);
    for (const [low, high] of each(work, "eventSteps", inside)) {
      const index = lowerBound(work, positions, low);
      if (index < positions.length && positions[index]! <= high && positions[index]! < loop.at) {
        loop.at = positions[index]!;
        loop.word = "call";
      }
    }
    for (const [low, high] of each(work, "eventSteps", without(span, inside, work))) {
      if (low > high) continue;
      const index = lowerBound(work, positions, low);
      if (index < positions.length && positions[index]! <= high && positions[index]! < main.at) {
        main.at = positions[index]!;
        main.word = "call";
      }
    }
  }

  /** The corridor between `from` and `to` (`liveCorridor`), on the program's graph with one set of marks. */
  #corridor(from: FlowNode, to: FlowNode, work: WorkLedger): Corridor | null {
    work.charge("eventSteps");
    const { program } = this.pass;
    this.#scratch ??= corridorScratch(work);
    return liveCorridor(program, work, this.#scratch, from, to);
  }

  /** The reached nodes by position, once. */
  #nodesByPosition(): readonly FlowNode[] {
    this.#work.charge("eventSteps");
    if (this.#atPosition !== null) return this.#atPosition;
    const { program } = this.pass;
    const nodes: FlowNode[] = [];
    for (const node of each(this.#work, "graphNodes", program.flow.nodes))
      if (program.reached(node)) nodes[program.position(node)] = node;
    this.#atPosition = nodes;
    return nodes;
  }

  /**
   * A key's definitions as its event list counts them (`below`: `eventList`, with its descendants'; else
   * `definitionsOf`'s `eventPositions`), as `Targets`; once per key and `below`.
   */
  #definitionsAt(key: Key, below: boolean): Targets {
    this.#work.charge("eventSteps");
    const memo = below ? joinParts(key, "*") : key;
    const known = this.#defsAt.get(memo);
    if (known !== undefined) return known;
    const { program, definitions, lists } = this.pass;
    const byPosition = new Map<number, (StablePath | null)[]>();
    const add = (d: Definition): void => {
      this.#work.charge("indexSteps");
      const position = program.position(d.node);
      const statement = d.node.statement;
      const target =
        d.kind === "whole" && statement?.kind === "assignmentStatement"
          ? stablePath(program, d.node.file, statement.target, false, d.place)
          : null;
      const list = byPosition.get(position);
      if (list === undefined) byPosition.set(position, [target]);
      else list.push(target);
    };
    if (below) {
      const keys = [key];
      for (const lower of each(this.#work, "indexSteps", definitions.keysBelow(key)))
        keys.push(lower);
      for (const at of each(this.#work, "indexSteps", keys))
        for (const d of each(this.#work, "indexSteps", definitions.byKey.get(at) ?? []))
          if (lists.kept(d) && program.live(d.node) && !program.inBlockCode(d.node)) add(d);
    } else
      for (const d of each(this.#work, "indexSteps", lists.definitionsOf(key).list))
        if (!program.inBlockCode(d.node) && d.orig === undefined) add(d);
    keepText(this.#work, memo.length);
    this.#defsAt.set(memo, byPosition);
    return byPosition;
  }

  /**
   * A part of G's structural query (`#slot`) as `#first` judges its events: the first event's word, or where only
   * candidates stand, whether the union of its asked candidates keeps `kinds`.
   */
  *#judge(
    g: Narrowing,
    part: SlotPart,
    kinds: readonly ItemTag[] | null,
  ): Work<ContextWord | null> {
    this.#work.charge("eventSteps");
    if (part.ranges.length === 0 || kinds === null) return part.word;
    const items = yield* this.#unionOver(g, this.#candidatesOf(g), part.ranges);
    return keptWithin(items, kinds, this.#work) ? part.word : "branch";
  }

  /**
   * `holds` in an operand region: the region is one expression's, which the read stands in, so the read has its test's
   * boundary and loops, no store stands between them, and the events between are its calls, adds, removals and
   * invalidations completed between the test's end and the read, left to right (a call after its arguments): each
   * list's text offsets in that range, a binary search each.
   */
  #inOperand(g: Narrowing, node: FlowNode): ContextWord | null {
    this.#work.charge("eventSteps");
    const { program } = this.pass;
    const region = g.region!;
    const at = node.span?.start.offset ?? -1;
    if (node.file !== region.file || at < region.start || at > region.end) return "branch";
    const boundary = program.dom.edom(node);
    if (program.dom.edom(g.node) !== boundary)
      return boundary?.statement?.kind === "labelStatement" ? "label" : "call";
    const word = this.#textEvent(g, region.file, region.start, at);
    if (word !== null) return word;
    if (program.blockReachable(node)) return "handler";
    if (this.#touched(g) && this.#registered(node)) return "handler";
    return null;
  }

  /** The events in G's condition after its test (`#textEvent`), once per G. */
  #inWindow(g: Narrowing): ContextWord | null {
    this.#work.charge("eventSteps");
    const known = this.#windowWords.get(g);
    if (known !== undefined) return known;
    const window = g.window;
    // (a call that ends the condition completes before the entry: the window holds its end)
    const word =
      window === null ? null : this.#textEvent(g, window.file, window.start, window.end + 1);
    this.#windowWords.set(g, word);
    return word;
  }

  /**
   * #4440: the first word failing a join's proof's parts, or `null`: each way's part (inner joins' too, walked once)
   * with no event under its entry, its own included; the proof around with none short of the join, at a loop only on a
   * live way (`#slot`), or for a join outside #4251's bound none in a loop it does not enclose (`#passed`); no block
   * code reachable, one callable (no handler-store veto, #3991). Kept per proof where no kinds are asked.
   */
  *#ways(g: Narrowing, kinds: readonly ItemTag[] | null): Work<ContextWord | null> {
    this.#work.charge("eventSteps");
    const exact =
      this.pass.program.positionEnd(g.node) - this.pass.program.position(g.node) <= PROOF_TICKS &&
      (this.#eligible.get(g) ?? this.#exact(g));
    const ways = exact ? this.#staticWays : this.#baseWays;
    const known = kinds === null ? ways.get(g) : undefined;
    if (known !== undefined) return known;
    const { program, lists } = this.pass;
    const work = this.#work;
    const keepWays = (word: ContextWord): ContextWord => {
      work.charge("eventSteps");
      if (kinds === null) ways.set(g, word);
      return word;
    };
    const pending: NarrowingMeet[] = copied(work, "eventSteps", g.meets!);
    const walked = new Set<Narrowing>([g]);
    for (const _ of steps(work, "eventSteps", () => pending.length > 0)) {
      const { g: met, at, above } = pending.pop()!;
      if (!program.live(met.node) || !program.live(at)) return keepWays("dead-code");
      if (met.region !== null) {
        const word = this.#inOperand(met, at);
        if (word !== null) return keepWays(word);
        continue;
      }
      if (!program.dom.dominates(met.node, at)) return keepWays("branch");
      if (program.dom.edom(met.node) !== program.dom.edom(at)) return keepWays("call");
      const before = this.#inWindow(met);
      if (before !== null) return keepWays(before);
      const events = this.#events(met);
      let under: readonly PositionRange[] = [
        [program.position(met.node) + 1, program.positionEnd(met.node)],
      ];
      if (above) under = lists.spanBetween(met.node, at);
      // (a way's part holds after `at`, the way's last node; the proof around, at the join `at`)
      const slot =
        exact && (this.#loopy(at) || this.#loopsUnder(met.node))
          ? this.#slot(met, at, !above, under, kinds !== null)
          : "base";
      let word: ContextWord | null;
      if (slot !== "base") {
        if (slot === "unknown") return keepWays("loop");
        if ((yield* this.#judge(met, slot.loop, kinds)) !== null) return keepWays("loop");
        word = yield* this.#judge(met, slot.main, kinds);
      } else {
        if (above) {
          const passed = at.loops.length === 0 ? [] : yield* this.#passed(met, at, events, kinds);
          if (passed === null) return keepWays("loop");
          under = without(under, passed, work);
        }
        word = yield* this.#first(met, events, under, kinds);
      }
      if (word !== null) return keepWays(word);
      if (program.blockReachable(at)) return keepWays("handler");
      if (met.meets === undefined || walked.has(met)) continue;
      const kept = kinds === null ? ways.get(met) : undefined;
      if (kept !== undefined) {
        if (kept !== null) return keepWays(kept);
        continue;
      }
      walked.add(met);
      for (const inner of each(work, "eventSteps", met.meets)) pending.push(inner);
    }
    if (kinds === null) for (const met of each(work, "eventSteps", walked)) ways.set(met, null);
    return null;
  }

  /**
   * The word of G's first event completed in [`from`, `to`) of one file's text, or `null`: inside one expression (an
   * operand region, or a branch's condition after its test) the events are calls, adds, removals and invalidations, in
   * the order the expression completes them (a call after its arguments); a binary search in each of G's text lists.
   */
  #textEvent(g: Narrowing, file: number, from: number, to: number): ContextWord | null {
    this.#work.charge("eventSteps");
    const work = this.#work;
    let first = Infinity;
    let word: ContextWord | null = null;
    for (const [byFile, found] of each(work, "eventSteps", this.#textLists(g))) {
      const offsets = byFile?.get(file);
      if (offsets === undefined) continue;
      const index = lowerBound(work, offsets, from);
      if (index < offsets.length && offsets[index]! < to && offsets[index]! < first) {
        first = offsets[index]!;
        word = found;
      }
    }
    return word;
  }

  /** G's text lists (`#textEvent`), each with the word its first event gives. */
  #textLists(
    g: Narrowing,
  ): (readonly [ReadonlyMap<number, readonly number[]> | undefined, ContextWord])[] {
    this.#work.charge("eventSteps");
    const work = this.#work;
    const lists: (readonly [ReadonlyMap<number, readonly number[]> | undefined, ContextWord])[] = [
      [this.#texts(g.key, true), "branch"],
    ];
    for (const prefix of each(work, "eventSteps", this.#prefixes(g)))
      lists.push([this.#texts(prefix, false), "branch"]);
    for (const field of each(work, "eventSteps", this.#fields(g)))
      lists.push([this.#texts(field, false), "branch"]);
    for (const variable of each(work, "eventSteps", g.variables))
      lists.push([this.#texts(variable, true), "branch"]);
    // (a collection's invalidation changes the element read, the `member` word, as its own store's word is `branch`)
    for (const collection of each(work, "eventSteps", g.collections))
      lists.push([this.index.invalidations(collection)?.texts, "member"]);
    for (const calls of each(work, "eventSteps", this.#callEvents(g)))
      lists.push([calls.texts, "call"]);
    return lists;
  }

  /**
   * What `holds` reads of G at `node` (the value classes' environment), as one text: G's items' makers (location, form,
   * element steps, `readSignature`), G's and the read's places in G's event lists, both nodes where `#queries` admits
   * a structural query (`#slot`) for the read, their loops, boundaries, liveness, G's window's word, the read's
   * block reach, handlers, an operand region's place in G's text lists. Two reads with one environment get one answer.
   */
  public environment(g: Narrowing, node: FlowNode): string {
    this.#work.charge("eventSteps");
    const work = this.#work;
    const { program, lists } = this.pass;
    const cuts: string[] = [];
    for (const [side, at] of each(work, "eventSteps", [
      ["g", g.node],
      ["r", node],
    ] as const)) {
      const begin = program.position(at);
      const end = program.positionEnd(at) + 1;
      cuts.push(`${side}${program.dom.edom(at)?.id ?? "-"}${program.live(at) ? "l" : ""}`);
      for (const loop of each(work, "eventSteps", at.loops)) cuts.push(`${side}l${loop.id}`);
      for (const list of each(work, "eventSteps", this.#events(g)))
        cuts.push(
          `${side}${lowerBound(work, list.positions, begin)},${lowerBound(work, list.positions, end)}`,
        );
    }
    if (g.region !== null && node.span !== null)
      for (const [byFile] of each(work, "eventSteps", this.#textLists(g)))
        cuts.push(`t${lowerBound(work, byFile?.get(node.file) ?? [], node.span.start.offset)}`);
    // (where `#queries` admits a structural query, the read's own: an event counts on the ways between the two
    // where G, the read or it is in or at a loop, another by the span, a call by its own policy; the size first)
    if (
      program.positionEnd(g.node) - program.position(g.node) <= PROOF_TICKS &&
      this.#queries(g, node)
    )
      cuts.push(`w${g.node.id},${node.id}`);
    const form = g.form;
    return keptParts(
      work,
      g.location,
      form.kind,
      form.kind === "is" || form.kind === "is-not" ? form.kinds : [],
      form.kind === "is" ? (form.except ?? []) : [],
      g.elements,
      g.region?.start ?? -1,
      this.#inWindow(g) ?? "",
      lists.readSignature(g.key, g.input),
      program.blockReachable(node) ? "b" : "",
      this.#registered(node) ? "h" : "",
      cuts,
    );
  }

  /**
   * A key's live definitions outside block code (with `below`, its descendants' too) by where their sites end, per
   * file, sorted: the order an expression completes them in (an operand region's events).
   */
  #texts(key: Key, below: boolean): ReadonlyMap<number, readonly number[]> {
    this.#work.charge("eventSteps");
    const memo = below ? joinParts(key, "*") : key;
    const known = this.#text.get(memo);
    if (known !== undefined) return known;
    const { program, definitions, lists } = this.pass;
    const byFile = new Map<number, number[]>();
    const keys = [key];
    if (below)
      for (const lower of each(program.work, "eventSteps", definitions.keysBelow(key)))
        keys.push(lower);
    for (const at of each(program.work, "eventSteps", keys))
      for (const d of each(program.work, "eventSteps", definitions.byKey.get(at) ?? [])) {
        if (!lists.kept(d) || !program.live(d.node) || program.inBlockCode(d.node)) continue;
        // (a call's effect follows its arguments: where its site ends)
        const list = byFile.get(d.site.file);
        if (list === undefined) byFile.set(d.site.file, [d.site.end]);
        else list.push(d.site.end);
      }
    for (const list of each(program.work, "eventSteps", byFile.values()))
      sorted(program.work, "eventSteps", list, (a, b) => a - b);
    keepText(program.work, memo.length);
    this.#text.set(memo, byFile);
    return byFile;
  }

  /** The dominator ranges of a loop's own code: its entry's interval without its exit's (the code after the loop). */
  #inside(loop: FlowLoop, work: WorkLedger = this.#work): readonly PositionRange[] {
    work.charge("eventSteps");
    const { program, lists } = this.pass;
    // (a loop entered at its head, or at its body where the graph runs the body before the head, by a literal count or
    // collection: whichever dominates)
    const entry =
      program.reached(loop.body) && program.dom.dominates(loop.body, loop.head)
        ? loop.body
        : loop.head;
    const ranges: PositionRange[] = [[program.position(entry), program.position(entry)]];
    if (!program.reached(loop.exit))
      ranges.push([program.position(entry) + 1, program.positionEnd(entry)]);
    // (the span between is at most two ranges)
    else
      for (const range of each(work, "eventSteps", lists.spanBetween(entry, loop.exit)))
        ranges.push(range);
    return ranges;
  }

  /**
   * G's prefixes' keys that hold a definition or a loop's add (the definitions' `stored` trie), the parent first: one
   * walk of G's key's steps down that trie, once per key, as the trie's own texts (#1640). A prefix with none has no
   * event and no text, so it adds nothing to G's lists.
   */
  #prefixes(g: Narrowing): readonly Key[] {
    this.#work.charge("eventSteps");
    const known = this.#prefixesOf.get(g.key);
    if (known !== undefined) return known;
    const made = this.pass.definitions.stored.above(g.key, false);
    this.#prefixesOf.set(g.key, made);
    return made;
  }

  /**
   * Where G's path reads a selection (`first`, `last`), which its key has as an element, the key of an object's own
   * field of the name, if a store writes that field (r4-581): it ends G as a prefix's own store does, once per G. A
   * store below the field stands at the element, or is of another receiver, and changes nothing here.
   */
  #fields(g: Narrowing): readonly Key[] {
    this.#work.charge("eventSteps");
    const known = this.#fieldsOf.get(g);
    if (known !== undefined) return known;
    const work = this.#work;
    const { stored, byKey } = this.pass.definitions;
    const names = mapped(work, "eventSteps", g.path.steps, (step) =>
      step.kind === "property" && step.selects ? propertyStep(step.name) : null,
    );
    const fields = some(work, "eventSteps", names, (name) => name !== null)
      ? passing(
          work,
          "eventSteps",
          stored.beside(g.path.root, keptPath(work, g.key), names),
          (key) => some(work, "eventSteps", byKey.get(key) ?? [], (d) => d.kind === "whole"),
        )
      : [];
    this.#fieldsOf.set(g, fields);
    return fields;
  }

  /**
   * G's event lists, once per G: its dependency keys' own events, the call sites that may store one of them
   * (`#callEvents`), the invalidations.
   */
  #events(g: Narrowing): readonly EventList[] {
    this.#work.charge("eventSteps");
    const known = this.#eventsOf.get(g);
    if (known !== undefined) return known;
    const { lists } = this.pass;
    const events: EventList[] = [
      { positions: this.pass.lists.eventList(g.key), word: "branch", own: true, key: g.key },
    ];
    for (const prefix of each(this.#work, "eventSteps", this.#prefixes(g)))
      events.push({
        positions: lists.definitionsOf(prefix).eventPositions,
        word: "branch",
        own: false,
        key: prefix,
      });
    for (const field of each(this.#work, "eventSteps", this.#fields(g)))
      events.push({
        positions: lists.definitionsOf(field).eventPositions,
        word: "branch",
        own: false,
        key: field,
      });
    for (const variable of each(this.#work, "eventSteps", g.variables))
      events.push({
        positions: this.pass.lists.eventList(variable),
        word: "branch",
        own: false,
        key: null,
      });
    for (const collection of each(this.#work, "eventSteps", g.collections)) {
      const invalidations = this.index.invalidations(collection);
      if (invalidations !== undefined)
        events.push({ positions: invalidations.positions, word: "member", own: false, key: null });
    }
    for (const calls of each(this.#work, "eventSteps", this.#callEvents(g)))
      events.push({ positions: calls.positions, word: "call", own: false, key: null });
    this.#eventsOf.set(g, events);
    return events;
  }

  /**
   * G's call events, once per G: the call sites that may run a callable that stores one of its dependency keys, a prefix
   * or a key below (other than its declaring one), an own field its path may lead through, or an index variable, or that
   * holds an invalidation of a collection of G's, ordinary code may run it and it is not the collection's activation.
   * The callables are handed to `DefinitionIndex.callEvents` one by one, not copied, so its bound stops the walk.
   */
  #callEvents(g: Narrowing): CallEvents {
    this.#work.charge("ownerSteps");
    const known = this.#callsOf.get(g);
    if (known !== undefined) return known;
    const { definitions } = this.pass;
    const work = this.#work;
    const fields = this.#fields(g);
    if (g.variables.length === 0 && g.collections.length === 0 && fields.length === 0) {
      const calls = definitions.callEventsOf(g.key);
      this.#callsOf.set(g, calls);
      return calls;
    }
    const found: (readonly Callable[])[] = [];
    const keys = [g.key];
    for (const variable of each(work, "ownerSteps", g.variables)) keys.push(variable);
    for (const field of each(work, "ownerSteps", fields)) keys.push(field);
    for (const key of each(work, "ownerSteps", keys)) {
      const storers = definitions.storersOf(key);
      if (storers === null) {
        const calls = definitions.callEvents(null);
        this.#callsOf.set(g, calls);
        return calls;
      }
      found.push(storers);
    }
    const calls = definitions.callEvents(this.#storers(found, g.collections));
    this.#callsOf.set(g, calls);
    return calls;
  }

  /** `found`'s callables, then those holding an outside invalidation of each of `collections`, a step each. */
  *#storers(
    found: readonly (readonly Callable[])[],
    collections: readonly Key[],
  ): Generator<Callable> {
    this.#work.charge("ownerSteps");
    const work = this.#work;
    for (const storers of each(work, "ownerSteps", found))
      for (const storer of each(work, "ownerSteps", storers)) yield storer;
    for (const collection of each(work, "ownerSteps", collections))
      for (const owner of each(work, "ownerSteps", this.#invalidatedOutside(collection)))
        yield owner;
  }

  /** The callables ordinary code may run, other than a collection's activation, that hold an invalidation of it, once. */
  #invalidatedOutside(collection: Key): readonly Callable[] {
    this.#work.charge("ownerSteps");
    const known = this.#outside.get(collection);
    if (known !== undefined) return known;
    const { definitions, program } = this.pass;
    const own = definitions.declaringCallable(keyPlace(collection));
    const owners = this.index.invalidations(collection)?.owners ?? [];
    const outside: Callable[] = [];
    for (const owner of each(program.work, "ownerSteps", owners))
      if (owner !== null && owner !== own && definitions.ordinary.has(owner)) outside.push(owner);
    keepText(program.work, collection.length);
    this.#outside.set(collection, outside);
    return outside;
  }

  /** The handler veto's registration-before-read predicate. */
  #registered(node: FlowNode): boolean {
    this.#work.charge("eventSteps");
    this.#work.charge("eventSteps", node.loops.length);
    return this.pass.handlers.afterSomeCreation(node);
  }

  /**
   * The handler veto's handler-store predicate over G's dependency keys, a block holding an invalidation of a
   * collection included.
   */
  #touched(g: Narrowing): boolean {
    this.#work.charge("eventSteps");
    const { handlers } = this.pass;
    const work = this.#work;
    return (
      handlers.handlerTouches(g.key) ||
      some(work, "eventSteps", g.variables, (variable) => handlers.handlerTouches(variable)) ||
      some(work, "eventSteps", this.#fields(g), (field) => handlers.handlerTouches(field)) ||
      some(
        work,
        "eventSteps",
        g.collections,
        (collection) => this.index.invalidations(collection)?.inBlock === true,
      )
    );
  }

  /**
   * The word of G's first event in `ranges` that is no preserving store, or `null`: the lists' events (`#static`), and
   * which candidates preserve `kinds`, which the preserving test alone decides and only where the other events leave
   * the word open: then one query of the candidates in the own list's ranges (before the first call site where one
   * comes first: the own list wins a tie), the same set of nodes whatever the values. For a loop (`loop`) any event
   * fails G, and the query is the loop's one union (`#inLoop`).
   */
  *#first(
    g: Narrowing,
    events: readonly EventList[],
    ranges: readonly PositionRange[],
    kinds: readonly ItemTag[] | null,
    loop: FlowLoop | null = null,
  ): Work<ContextWord | null> {
    this.#work.charge("eventSteps");
    const work = this.#work;
    const { at, word, owned } = this.#static(g, events, ranges, kinds !== null);
    if (word === "branch" || owned.length === 0 || kinds === null) return word;
    if (loop !== null)
      return word !== null || keptWithin(yield* this.#inLoop(g, loop, ranges), kinds, work)
        ? word
        : "branch";
    const asked =
      word === "call"
        ? mapped(
            work,
            "eventSteps",
            passing(work, "eventSteps", owned, ([low]) => low <= at),
            ([low, high]): PositionRange => [low, high < at ? high : at],
          )
        : owned;
    return keptWithin(yield* this.#unionIn(g, asked), kinds, work) ? word : "branch";
  }

  /**
   * `#first` before the preserving test: per list two binary searches per range, and for the own list (`candidates`:
   * where the preserving test decides its stores), where its count exceeds its candidates', a binary search over its
   * ranks for the first event no candidate is. Once per (G, range set): it rests on the program alone.
   */
  #static(
    g: Narrowing,
    events: readonly EventList[],
    ranges: readonly PositionRange[],
    candidates: boolean,
  ): StaticEvents {
    this.#work.charge("eventSteps");
    const work = this.#work;
    let byStart = this.#statics.get(g);
    if (byStart === undefined) this.#statics.set(g, (byStart = new Map()));
    const [start, end] = ranges.length === 0 ? [-1, -1] : ranges[0]!;
    let byEnd = byStart.get(start);
    if (byEnd === undefined) byStart.set(start, (byEnd = new Map()));
    let entries = byEnd.get(end);
    if (entries === undefined) byEnd.set(end, (entries = []));
    for (const entry of each(work, "eventSteps", entries))
      if (
        entry.candidates === candidates &&
        entry.ranges.length === ranges.length &&
        every(
          work,
          "eventSteps",
          entry.ranges.entries(),
          ([index, [low, high]]) => ranges[index]![0] === low && ranges[index]![1] === high,
        )
      )
        return entry;
    let at = Infinity;
    let word: ContextWord | null = null;
    const owned: PositionRange[] = [];
    for (const list of each(work, "eventSteps", events))
      for (const [low, high] of each(work, "eventSteps", ranges)) {
        if (low > high) continue;
        const from = lowerBound(work, list.positions, low);
        const to = lowerBound(work, list.positions, high + 1);
        if (from >= to || list.positions[from]! >= at) continue;
        let first = from;
        if (list.own && candidates) {
          const stores = this.#candidatesOf(g).positions;
          owned.push([low, high]);
          const base = lowerBound(work, stores, low);
          if (to - from <= countIn(work, stores, low, high + 1)) continue;
          let lo = from;
          let hi = to - 1;
          for (const _ of steps(work, "eventSteps", () => lo < hi)) {
            const middle = (lo + hi) >> 1;
            const below = lowerBound(work, stores, list.positions[middle]! + 1) - base;
            if (middle - from + 1 > below) hi = middle;
            else lo = middle + 1;
          }
          first = lo;
        }
        if (list.positions[first]! < at) {
          at = list.positions[first]!;
          word = list.word;
        }
      }
    const made: StaticEvents = { ranges, candidates, at, word, owned };
    entries.push(made);
    return made;
  }

  /**
   * The kinds of G's location's candidates inside a loop's code (the loop's preserving query), one demand per
   * (location, loop): the reads inside the loop ask one answer, which changes only when the loop's union does.
   */
  *#inLoop(g: Narrowing, loop: FlowLoop, ranges: readonly PositionRange[]): Work<readonly Item[]> {
    this.#work.charge("eventSteps");
    const head = loop.head;
    return yield {
      key: joinParts("n5-loop", head.id, g.location),
      kind: "value",
      file: head.file,
      offset: head.span?.start.offset ?? -1,
      make: () => {
        this.#work.charge("eventSteps");
        return this.#unionIn(g, ranges);
      },
    };
  }
  /**
   * Test-only: a tree demand of `location`, its first narrowing standing for it: the node over the candidates [lo, hi)
   * (`#union`), or with `head` the loop's union (`#inLoop`).
   */
  public *treeDemand(
    location: string,
    lo: number,
    hi: number,
    head: FlowNode | null,
  ): Work<readonly Item[]> {
    this.#work.charge("eventSteps");
    const g = passing(
      this.#work,
      "eventSteps",
      this.index.all,
      (each) => each.location === location,
    )[0]!;
    if (head === null) return yield* this.#union(g, this.#candidatesOf(g), lo, hi);
    const loop = this.#loops.get(head)!;
    return yield* this.#inLoop(g, loop, this.#inside(loop));
  }

  /** G's location's candidates: its stores (`#storesOf`) by dominator position, with their positions, once. */
  #candidatesOf(g: Narrowing): Candidates {
    this.#work.charge("indexSteps");
    const known = this.#candidates.get(g.location);
    if (known !== undefined) return known;
    const program = this.pass.program;
    const stores = sorted(
      program.work,
      "indexSteps",
      copied(program.work, "indexSteps", this.#storesOf(g.key).get(g.location) ?? []),
      (a, b) => program.position(a.node) - program.position(b.node),
    );
    const made: Candidates = {
      positions: mapped(program.work, "indexSteps", stores, (store) =>
        program.position(store.node),
      ),
      stores,
    };
    keepText(program.work, g.location.length);
    this.#candidates.set(g.location, made);
    return made;
  }

  /**
   * The kinds G's location's candidates in `ranges` hold: each range's candidates as the O(log c) canonical nodes
   * of the location's union tree, with an explicit stack.
   */
  *#unionIn(g: Narrowing, ranges: readonly PositionRange[]): Work<readonly Item[]> {
    this.#work.charge("eventSteps");
    const work = this.#work;
    const candidates = this.#candidatesOf(g);
    const out: Item[] = [];
    for (const [low, high] of each(work, "eventSteps", ranges)) {
      if (low > high) continue;
      const from = lowerBound(work, candidates.positions, low);
      const to = lowerBound(work, candidates.positions, high + 1);
      const pending: (readonly [number, number])[] = [[0, candidates.stores.length]];
      for (const _ of steps(work, "eventSteps", () => from < to && pending.length > 0)) {
        const [lo, hi] = pending.pop()!;
        if (hi <= from || lo >= to) continue;
        if (from <= lo && hi <= to) {
          for (const item of each(work, "exactValues", yield* this.#union(g, candidates, lo, hi)))
            out.push(item);
          continue;
        }
        const middle = (lo + hi) >> 1;
        pending.push([middle, hi], [lo, middle]);
      }
    }
    return out;
  }

  /** The kinds the union tree's nodes [lo, hi) of G's location's candidates hold, in order. */
  *#unionOver(
    g: Narrowing,
    candidates: Candidates,
    nodes: readonly (readonly [number, number])[],
  ): Work<readonly Item[]> {
    this.#work.charge("eventSteps");
    const work = this.#work;
    const out: Item[] = [];
    for (const [lo, hi] of each(work, "eventSteps", nodes))
      for (const item of each(work, "exactValues", yield* this.#union(g, candidates, lo, hi)))
        out.push(item);
    return out;
  }

  /**
   * The union tree's node over the candidates [lo, hi): the kinds their values hold, one demand per node, whatever kind
   * set asks, so it changes only when one of them grows, and only the nodes above that store run again.
   */
  *#union(g: Narrowing, candidates: Candidates, lo: number, hi: number): Work<readonly Item[]> {
    this.#work.charge("eventSteps");
    const site = candidates.stores[lo]!.site;
    return yield {
      key: joinParts("n5", lo, hi, g.location),
      kind: "value",
      file: site.file,
      offset: site.start,
      make: () => {
        this.#work.charge("eventSteps");
        return this.#unionOf(candidates, g, lo, hi);
      },
    };
  }

  /** The demand of `#union`: a leaf, its store's value (`ExactPath.defVal`); an inner node, its children's kinds. */
  *#unionOf(candidates: Candidates, g: Narrowing, lo: number, hi: number): Work<readonly Item[]> {
    this.#work.charge("eventSteps");
    const work = this.#work;
    const parts: (readonly Item[])[] = [];
    if (hi - lo === 1) parts.push(yield* this.pass.exact.defVal(candidates.stores[lo]!, []));
    else {
      const middle = (lo + hi) >> 1;
      parts.push(yield* this.#union(g, candidates, lo, middle));
      parts.push(yield* this.#union(g, candidates, middle, hi));
    }
    const tags = new Set<ItemTag>();
    for (const items of each(work, "eventSteps", parts))
      for (const item of each(work, "exactValues", items))
        if (item.tag !== "empty") tags.add(item.tag);
    return mapped(
      work,
      "exactValues",
      sorted(work, "exactValues", copied(work, "exactValues", tags), (a, b) =>
        a < b ? -1 : a > b ? 1 : 0,
      ),
      (tag) => makeItem(tag),
    );
  }

  /** A key's live assignments outside block code by the refined location their target's path text names, once. */
  #storesOf(key: Key): ReadonlyMap<string, readonly Definition[]> {
    this.#work.charge("indexSteps");
    const known = this.#stored.get(key);
    if (known !== undefined) return known;
    const { program, definitions, lists } = this.pass;
    const byLocation = new Map<string, Definition[]>();
    for (const d of each(program.work, "indexSteps", definitions.byKey.get(key) ?? [])) {
      const statement = d.node.statement;
      if (
        d.kind !== "whole" ||
        statement?.kind !== "assignmentStatement" ||
        !lists.kept(d) ||
        !program.live(d.node) ||
        program.inBlockCode(d.node)
      )
        continue;
      const path = stablePath(program, d.node.file, statement.target, false, d.place);
      if (path === null) continue;
      const location = locationOf(path, program.work, 0, true);
      const list = byLocation.get(location);
      if (list === undefined) byLocation.set(location, [d]);
      else list.push(d);
    }
    keepText(program.work, key.length);
    this.#stored.set(key, byLocation);
    return byLocation;
  }
}
