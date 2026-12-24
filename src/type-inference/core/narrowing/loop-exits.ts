import { solveForward } from "../../../plan/dataflow.js";
import type { CorePass } from "../answers.js";
import type { Definition, Key } from "../definitions.js";
import type { FlowLoop, FlowNode } from "../flow-graph.js";
import { each, some, steps } from "../charged-iteration.js";
import { pureCondition } from "./loop-exit-admission.js";
import { removes, type NarrowingIndex } from "./narrowings.js";

type Step = { readonly node: number; readonly edge: FlowNode };

interface Walk {
  readonly nodes: readonly FlowNode[];
  readonly ids: ReadonlyMap<FlowNode, number>;
  readonly edges: readonly (readonly Step[])[];
  readonly exit: number | undefined;
  /** Per inner `while` head: its one step goes to its exit, and only where that loop's own walk reaches the exit. */
  readonly nested: ReadonlyMap<number, Exit>;
  readonly inner: readonly Exit[];
}

/** A walk being made (`LoopExits.#advance`): its next node is the first without its edges. */
interface Frame {
  readonly exit: Exit;
  readonly nodes: FlowNode[];
  readonly ids: Map<FlowNode, number>;
  readonly edges: Step[][];
  readonly nested: Map<number, Exit>;
  readonly inner: Exit[];
}

interface Exit {
  readonly loop: FlowLoop;
  readonly falseEdge: FlowNode;
}

interface Indexed {
  readonly pure: ReadonlyMap<FlowNode, boolean>;
  readonly exits: ReadonlyMap<FlowNode, Exit>;
  readonly heads: ReadonlyMap<FlowNode, Exit>;
  /** The regions a live label's or file's jump stands in or reaches. */
  readonly jumped: ReadonlySet<number>;
}

/**
 * The route rule's loop-exit proof (r4-473): a forward must-analysis over a `while`'s own nodes, a false edge holding
 * its condition's falsity as a branch holds its test; an inner `while` is one step, its effect on each proof bit solved
 * once per name.
 */
export class LoopExits {
  #indexed: Indexed | null = null;
  readonly #walks = new Map<FlowLoop, Walk>();
  readonly #leaving = new Map<FlowLoop, boolean>();
  readonly #proofs = new Map<FlowLoop, Map<Key, boolean>>();
  /** Per inner loop and key, the exit's bit for a head bit of `false`, then of `true`. */
  readonly #summaries = new Map<FlowLoop, Map<Key, readonly [boolean, boolean]>>();
  readonly #stores = new Map<Key, ReadonlyMap<FlowNode, boolean>>();

  public constructor(
    private readonly pass: CorePass,
    private readonly index: NarrowingIndex,
    /** Whether a definition stores a literal that is not `null`. */
    private readonly fits: (d: Definition) => boolean,
  ) {
    pass.program.work.charge("indexSteps");
  }

  /** The `while` whose body a narrowing defined at `node` guards, or `undefined`. */
  public loopAt(node: FlowNode): FlowLoop | undefined {
    this.pass.program.work.charge("indexSteps");
    return this.#index().exits.get(node)?.loop;
  }

  /** Whether every live way into the exit of the `while` whose body `node` enters holds `key` not `null`. */
  public excludesNull(node: FlowNode, key: Key, location: string): boolean {
    this.pass.program.work.charge("indexSteps");
    const exit = this.#index().exits.get(node);
    if (exit === undefined) return false;
    let byKey = this.#proofs.get(exit.loop);
    if (byKey === undefined) {
      byKey = new Map();
      this.#proofs.set(exit.loop, byKey);
    }
    const known = byKey.get(key);
    if (known !== undefined) return known;
    let proved = false;
    if (this.#leaves(exit)) {
      this.#summarize(exit, key, location);
      proved = this.#solve(exit, key, location, false);
    }
    byKey.set(key, proved);
    return proved;
  }

  #solve(exit: Exit, key: Key, location: string, entry: boolean): boolean {
    this.pass.program.work.charge("indexSteps");
    const work = this.pass.program.work;
    const walk = this.#walk(exit);
    if (walk.exit === undefined) return false;
    const stores = this.#storesOf(key);
    const pure = this.#index().pure;
    const holds = (to: FlowNode): boolean => {
      work.charge("indexSteps");
      if (pure.get(to) !== true) return false;
      return some(work, "indexSteps", this.index.atEntry(to, location), (g) =>
        removes(g.form, "null", work),
      );
    };
    const states = solveForward<boolean, FlowNode>(
      {
        nodeCount: walk.nodes.length,
        successors: (at) => {
          work.charge("indexSteps");
          return walk.edges[at]!;
        },
        join: (a, b) => {
          work.charge("indexSteps");
          return a && b;
        },
        equals: (a, b) => {
          work.charge("indexSteps");
          return a === b;
        },
        transfer: (at, to, state) => {
          work.charge("indexSteps");
          const nested = walk.nested.get(at);
          if (nested !== undefined)
            return this.#summaries.get(nested.loop)?.get(key)?.[state ? 1 : 0] ?? false;
          return this.#transfer(walk.nodes[at]!, state, stores) || holds(to);
        },
      },
      [[0, entry]],
    );
    return states[walk.exit] === true;
  }

  /** Inner loops first, by a stack rather than recursion: a nesting's depth is the source's. */
  #summarize(exit: Exit, key: Key, location: string): void {
    this.pass.program.work.charge("indexSteps");
    const frames = [{ exit, next: 0 }];
    for (const _ of steps(this.pass.program.work, "indexSteps", () => frames.length > 0)) {
      const frame = frames[frames.length - 1]!;
      const inner = this.#walk(frame.exit).inner;
      const child = inner[frame.next];
      if (child !== undefined) {
        frame.next += 1;
        if (this.#summaries.get(child.loop)?.get(key) === undefined)
          frames.push({ exit: child, next: 0 });
        continue;
      }
      frames.pop();
      if (frame.exit === exit) continue;
      let byKey = this.#summaries.get(frame.exit.loop);
      if (byKey === undefined) {
        byKey = new Map();
        this.#summaries.set(frame.exit.loop, byKey);
      }
      byKey.set(key, [
        this.#solve(frame.exit, key, location, false),
        this.#solve(frame.exit, key, location, true),
      ]);
    }
  }

  /** Per node, whether every live strong whole store of `key` there fits: one storing anything else drops the proof. */
  #storesOf(key: Key): ReadonlyMap<FlowNode, boolean> {
    this.pass.program.work.charge("indexSteps");
    const known = this.#stores.get(key);
    if (known !== undefined) return known;
    const { definitions, lists } = this.pass;
    const stores = new Map<FlowNode, boolean>();
    for (const d of each(this.pass.program.work, "indexSteps", definitions.byKey.get(key) ?? [])) {
      if (d.kind !== "whole" || d.weak || !lists.live(d)) continue;
      stores.set(d.node, (stores.get(d.node) ?? true) && this.fits(d));
    }
    this.#stores.set(key, stores);
    return stores;
  }

  #transfer(node: FlowNode, state: boolean, stores: ReadonlyMap<FlowNode, boolean>): boolean {
    this.pass.program.work.charge("indexSteps");
    if (node.kind === "call-in" || node.kind === "call-out") return false;
    if (node.statement === undefined) return state;
    switch (node.statement.kind) {
      case "breakStatement":
      case "continueStatement":
      case "exitStatement":
      case "returnStatement":
      case "endStatement":
        return state;
      case "assignmentStatement":
      case "letStatement":
        return stores.get(node) ?? false;
      default:
        return false;
    }
  }

  #leaves(exit: Exit): boolean {
    this.pass.program.work.charge("indexSteps");
    const work = this.pass.program.work;
    const { loop } = exit;
    const known = this.#leaving.get(loop);
    if (known !== undefined) return known;
    const into = this.pass.program.flow.predecessors(loop.exit);
    // (the checks that need no walk come first: a loop they reject is not walked for its own proof)
    const leaves =
      !this.#index().jumped.has(loop.head.region) &&
      some(
        work,
        "indexSteps",
        into,
        (from) => from.statement?.kind === "breakStatement" && this.#open(from, loop.exit),
      ) &&
      this.#walk(exit).exit !== undefined &&
      // (a way into the exit the walk did not take would be missing from the must-join)
      !some(
        work,
        "indexSteps",
        into,
        (from) => this.#open(from, loop.exit) && this.#walk(exit).ids.get(from) === undefined,
      );
    this.#leaving.set(loop, leaves);
    return leaves;
  }

  /** With each inner loop's walk, by a stack rather than recursion: a nesting's depth is the source's. */
  #walk(exit: Exit): Walk {
    this.pass.program.work.charge("indexSteps");
    const known = this.#walks.get(exit.loop);
    if (known !== undefined) return known;
    const frames = [this.#frame(exit)];
    for (const _ of steps(this.pass.program.work, "indexSteps", () => frames.length > 0)) {
      const frame = frames[frames.length - 1]!;
      const waiting = this.#advance(frame);
      if (waiting !== null) {
        frames.push(this.#frame(waiting));
        continue;
      }
      frames.pop();
      const { nodes, ids, edges, nested, inner } = frame;
      this.#walks.set(frame.exit.loop, {
        nodes,
        ids,
        edges,
        exit: ids.get(frame.exit.loop.exit),
        nested,
        inner,
      });
    }
    return this.#walks.get(exit.loop)!;
  }

  #frame(exit: Exit): Frame {
    this.pass.program.work.charge("indexSteps");
    const { head } = exit.loop;
    return {
      exit,
      nodes: [head],
      ids: new Map([[head, 0]]),
      edges: [],
      nested: new Map(),
      inner: [],
    };
  }

  /** Returns an inner `while` not yet walked, the walk paused at its head, or `null` when the walk is made. */
  #advance(frame: Frame): Exit | null {
    this.pass.program.work.charge("indexSteps");
    const work = this.pass.program.work;
    const { loop, falseEdge } = frame.exit;
    const region = loop.head.region;
    // (a node inside the loop has its head at the head's own depth in its loops, outermost first)
    const depth = loop.head.loops.length;
    for (const _ of steps(work, "indexSteps", () => frame.edges.length < frame.nodes.length)) {
      const at = frame.edges.length;
      const from = frame.nodes[at]!;
      const out: Step[] = [];
      const nested = from === loop.head ? undefined : this.#index().heads.get(from);
      if (nested !== undefined) {
        const inner = this.#walks.get(nested.loop);
        if (inner === undefined) return nested;
        frame.nested.set(at, nested);
        frame.inner.push(nested);
        if (inner.exit !== undefined) out.push(this.#step(frame, nested.loop.exit));
      } else if (from !== loop.exit)
        for (const to of each(work, "indexSteps", this.pass.program.flow.successors(from))) {
          const inside =
            to === loop.exit ||
            to === loop.head ||
            to === falseEdge ||
            to.loops[depth] === loop.head;
          if (this.#open(from, to) && to.region === region && inside)
            out.push(this.#step(frame, to));
        }
      frame.edges.push(out);
    }
    return null;
  }

  #step(frame: Frame, to: FlowNode): Step {
    this.pass.program.work.charge("indexSteps");
    let id = frame.ids.get(to);
    if (id === undefined) {
      id = frame.nodes.length;
      frame.nodes.push(to);
      frame.ids.set(to, id);
    }
    return { node: id, edge: to };
  }

  #open(from: FlowNode, to: FlowNode): boolean {
    this.pass.program.work.charge("indexSteps");
    const { program } = this.pass;
    return program.live(from) && program.live(to) && !program.flow.isDeadEdge(from, to);
  }

  #index(): Indexed {
    this.pass.program.work.charge("indexSteps");
    const work = this.pass.program.work;
    if (this.#indexed !== null) return this.#indexed;
    const { program } = this.pass;
    const flow = program.flow;
    const pure = new Map<FlowNode, boolean>();
    const exits = new Map<FlowNode, Exit>();
    const heads = new Map<FlowNode, Exit>();
    const jumped = new Set<number>();
    for (const jump of each(work, "indexSteps", flow.jumps)) {
      if (!program.live(jump.node)) continue;
      jumped.add(jump.node.region);
      for (const target of each(work, "indexSteps", jump.targets)) jumped.add(target.region);
    }
    const bodies = new Map<FlowNode, FlowLoop>();
    for (const loop of each(work, "indexSteps", flow.loops)) bodies.set(loop.body, loop);
    for (const use of each(work, "indexSteps", flow.conditionUses)) {
      const clean = pureCondition(use.operand, work);
      for (const branch of each(work, "indexSteps", use.branches)) pure.set(branch, clean);
      const body = use.branches[0];
      const falseEdge = use.branches[1];
      const loop = body === undefined ? undefined : bodies.get(body);
      if (use.falseExit === true && loop !== undefined && falseEdge !== undefined) {
        const exit = { loop, falseEdge };
        exits.set(body!, exit);
        heads.set(loop.head, exit);
      }
    }
    this.#indexed = { pure, exits, heads, jumped };
    return this.#indexed;
  }
}
