import { KeyTrie, keptPrefixes, sortCost, type DefinitionIndex, type Key } from "../definitions.js";
import type { Callable, FlowNode } from "../flow-graph.js";
import type { AnalysisInput } from "../region/input.js";
import { Retained } from "../retained/retained.js";

/*
 * The handler index of the type core: which keys a timer, media or button block may store (its own code and every
 * callable it may run), and for each callable whether a block may have been registered before a node runs. Two
 * worklists over the call sites and file transfers, each edge once.
 */

/** A callable's registration facts. */
interface Registrations {
  /** It registers a block, itself or through a callable it calls or goes to. */
  registers: boolean;
  /** The count of its live registrations and of its live edges from outside block code into registering callables. */
  events: number;
  /** The loops around those events. */
  readonly loops: Set<FlowNode>;
  /** It may run after a registration elsewhere: entered where a block may have run. */
  mayRunAfter: boolean;
  /** The earliest text offset of its events, or `Infinity` when there is none. */
  first: number;
}

/** Where a node completes: a call, a path and a registration stand in the order they end (V30 §5). */
const offsetOf = (node: FlowNode): number => node.span?.end.offset ?? -1;

export class HandlerIndex {
  /** The keys with a live definition in block code. */
  readonly #handlerKeys = Retained.set<Key>("HandlerIndex.#handlerKeys");
  /** The keys above one: a prefix of a handler store's key. */
  readonly #handlerAbove = Retained.set<Key>("HandlerIndex.#handlerAbove");
  /** Each callable's registration facts. */
  readonly #facts = Retained.map<Callable, Registrations>("HandlerIndex.#facts");
  /** `#handlerKeys` as a trie (`handlerTouches`). */
  readonly #handled: KeyTrie;

  public constructor(
    readonly program: AnalysisInput,
    readonly definitions: DefinitionIndex,
  ) {
    Retained.owner(this, "HandlerIndex", (index) => ({ handled: index.#handled }));
    const work = program.work;
    const flow = program.flow;
    this.#handled = new KeyTrie(
      work,
      "eventSteps",
      // (#1072 R26: captures `this`, an owner)
      Retained.closure("HandlerIndex.handled", () => this.#handlerKeys),
    );
    for (const [key, list] of definitions.byKey)
      for (const d of list) {
        work.charge("indexSteps");
        if (!d.node.dead && program.inBlockCode(d.node)) this.#handlerKeys.add(key);
      }
    for (const key of this.#handlerKeys)
      for (const prefix of keptPrefixes(work, key)) {
        work.charge("indexSteps");
        this.#handlerAbove.add(prefix);
      }
    const handlers = flow.regions.filter((region) => region.kind === "handler");
    work.charge("eventSteps", 2 * handlers.length + 3 * flow.callables.length + flow.sites.length);
    for (const callable of flow.callables)
      this.#facts.set(callable, {
        registers: false,
        events: 0,
        loops: Retained.set("HandlerIndex.#facts.loops"),
        mayRunAfter: false,
        first: Infinity,
      });
    for (const handler of handlers) {
      if (handler.creation.dead) continue;
      const callable = flow.callableOf(handler.creation.region);
      const facts = callable === null ? undefined : this.#facts.get(callable);
      if (facts === undefined) continue;
      facts.registers = true;
      facts.events += 1;
      facts.first = Math.min(facts.first, offsetOf(handler.creation));
      for (const loop of handler.creation.loops) facts.loops.add(loop);
    }
    const edges = new Map<Callable, [FlowNode, Callable][]>();
    const callers = new Map<Callable, [Callable, FlowNode][]>();
    const edge = (from: Callable, at: FlowNode, to: Callable): void => {
      const list = edges.get(from);
      if (list === undefined) edges.set(from, [[at, to]]);
      else list.push([at, to]);
      const into = callers.get(to);
      if (into === undefined) callers.set(to, [[from, at]]);
      else into.push([from, at]);
    };
    // only a call that can run registers, as only a transfer that can run does
    for (const { node, from, into } of flow.entrances)
      if (!node.dead && from !== null) for (const callee of into) edge(from, node, callee);
    const queue = flow.callables.filter((callable) => this.#facts.get(callable)!.registers);
    while (queue.length > 0) {
      const callee = queue.pop()!;
      for (const [caller, at] of callers.get(callee) ?? []) {
        work.charge("eventSteps");
        const facts = this.#facts.get(caller)!;
        if (program.handlerOf(at) === null) {
          facts.events += 1;
          facts.first = Math.min(facts.first, offsetOf(at));
          for (const loop of at.loops) facts.loops.add(loop);
        }
        if (!facts.registers) {
          facts.registers = true;
          queue.push(caller);
        }
      }
    }
    // (charged as ordering each callable's events, whose least offset `first` keeps)
    for (const facts of this.#facts.values()) work.charge("eventSteps", sortCost(facts.events));
    const pending: Callable[] = [];
    const mark = (callable: Callable): void => {
      const facts = this.#facts.get(callable)!;
      if (facts.mayRunAfter) return;
      facts.mayRunAfter = true;
      pending.push(callable);
    };
    for (const [, list] of edges)
      for (const [at, to] of list) {
        work.charge("eventSteps");
        if (program.handlerOf(at) !== null || this.afterSomeCreation(at)) mark(to);
      }
    while (pending.length > 0)
      for (const [, to] of edges.get(pending.pop()!) ?? []) {
        work.charge("eventSteps");
        mark(to);
      }
  }

  /** Whether the key, a prefix or a key below it has a store in block code: a lookup per step of its path. */
  public handlerTouches(key: Key): boolean {
    this.program.work.charge("eventSteps");
    return this.#handlerKeys.has(key) || this.#handlerAbove.has(key) || this.#handled.any(key);
  }

  /**
   * Whether a block may have been registered before `node` runs: its callable may run after a registration, has a
   * label (a file) or is block code, `node` is a block's own code, a loop around the node holds a registration, or a
   * registration event is complete at the node: a store's right side that sets a timer ends where the store does. Only a
   * call about to enter its callee does not count what that callee registers.
   */
  public afterSomeCreation(node: FlowNode): boolean {
    const callable = this.program.flow.callableOf(node.region);
    if (callable === null) return true;
    const facts = this.#facts.get(callable)!;
    if (
      facts.mayRunAfter ||
      (callable.kind === "file" && this.program.flow.labelled.has(callable)) ||
      this.program.flow.blockCalled.has(callable)
    )
      return true;
    if (node.loops.some((loop) => facts.loops.has(loop))) return true;
    if (this.program.handlerOf(node) !== null) return true;
    const at = offsetOf(node);
    return node.kind === "call-in" ? facts.first < at : facts.first <= at;
  }
}
