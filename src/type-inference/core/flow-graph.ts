import type {
  BinaryExpression,
  Block,
  CallExpression,
  Expression,
  Identifier,
  Program,
  Statement,
} from "../../ast.js";
import { compileChild, runCompileTask, type CompileTask } from "../../compile-continuation.js";
import { sessionDeclarations } from "../../project-globals.js";
import { createSourceSpan, type SourceSpan } from "../../source.js";
import { unwrapParentheses } from "../../static-number.js";
import type { SpeakerPath } from "../graph.js";
import { blockReach, entrancesOf, recursion } from "./flow-graph/callables.js";
import { resolveCalls, resolveTransfers } from "./flow-graph/calls.js";
import { fileEndings } from "./flow-graph/endings.js";
import { expressionTask } from "./flow-graph/expressions.js";
import { edgeKey, NODE_ID_BOUND, siteKey } from "./flow-graph/keys.js";
import {
  decideDefaults,
  decideLiveness,
  decideReturns,
  joinUnentered,
} from "./flow-graph/liveness.js";
import {
  admittedSource,
  decideMayRun,
  listedTruth,
  type ListedWord,
  type SourceOf,
} from "./flow-graph/may-run.js";
import type {
  Callable,
  CallSite,
  FileRegion,
  FlowGraph,
  FlowGraphFile,
  FlowLoop,
  FlowNode,
  FlowNodeKind,
  FlowRegion,
  FunctionRegion,
  GuardUse,
  HandlerRegion,
  Jump,
  OperandUse,
  StartupRegion,
} from "./flow-graph/model.js";
import { blockTask, statementNode } from "./flow-graph/statements.js";
export type {
  Callable,
  CallSite,
  FileRegion,
  FlowGraph,
  FlowGraphFile,
  FlowLoop,
  FlowNode,
  FlowNodeKind,
  NamingNode,
  FlowRegion,
  FunctionRegion,
  GuardUse,
  HandlerRegion,
  Jump,
  OperandUse,
  StartupRegion,
} from "./flow-graph/model.js";
import { conditionShape } from "../narrowing-shapes.js";
import { Retained } from "./retained/retained.js";
export {
  literalCollectionRounds,
  literalRounds,
  type LiteralRounds,
} from "./flow-graph/literals.js";

/*
 * The control-flow graph of the type core, built from the ASTs, not from the plan: `plan/control-flow.ts` has no node
 * per expression, and the core's exact path answers a read at the expression that makes it. Every expression is a node,
 * in evaluation order, so a definition and a read can be compared by dominance.
 *
 * Calls are summarized: a call's `call-in` node enters the callee's entry, and a summary edge from it to its `call-out`
 * node stands for the return; no edge leads from a callee's exit back. The session starts at the program's entry, runs
 * the session-start values of every global and speaker (the startup region, which dominates every file), and enters the
 * first file. What the graph proves from literals is a dead edge, as a call that cannot return has a dead summary edge.
 * Dead code keeps its nodes, joined to the live code before it by dead edges, so every node has a dominator.
 */

/**
 * The graph of a project's files, in project order: `main.tease` first, where the session starts, each with the name
 * pass's picks for its glob targets.
 */
export function buildFlowGraph(
  files: readonly FlowGraphFile[],
  switchReads: ReadonlyMap<Identifier, Expression> = new Map(),
  sourceOf: SourceOf = (node) => node,
): FlowGraph {
  return new FlowGraphBuilder(files, switchReads, sourceOf).build();
}

/** A node while the graph is built: its edge lists grow and its liveness is decided at the end. */
export interface BuildNode extends FlowNode {
  readonly loops: readonly BuildNode[];
  readonly successors: BuildNode[];
  readonly predecessors: BuildNode[];
  dead: boolean;
  mayRun: boolean;
  enclosing?: BuildNode;
}

/** Where a statement or expression stands while the graph is built. */
export interface WalkContext {
  readonly region: number;
  readonly file: number;
  /** The file region of the code, or `null` in the startup region. */
  readonly fileRegion: FileRegion | null;
  readonly loops: readonly BuildNode[];
  readonly loop: { readonly head: BuildNode; readonly exit: BuildNode } | null;
  readonly function: FunctionRegion | null;
  readonly handler: HandlerRegion | null;
  /** The nodes of the current statement's own expressions, which its statement node encloses. */
  readonly own: BuildNode[];
}

/** A function call whose callee is resolved once every file's functions are known. */
interface PendingCall {
  readonly callIn: FlowNode;
  readonly callOut: FlowNode;
  readonly name: string;
  readonly file: number;
  readonly caller: number;
  readonly call: CallExpression;
}

/** A `goto` or `call` whose target is resolved once every file and label is known. */
interface PendingTransfer {
  readonly node: FlowNode;
  readonly callOut: FlowNode | null;
  readonly file: number;
  readonly caller: number;
  readonly target: Extract<Statement, { kind: "gotoStatement" }>["target"];
}

/** The parameter binding nodes whose default an always-supplied or never-supplied argument decides. */
interface DefaultChoice {
  readonly function: FunctionRegion;
  readonly name: string;
  /** The node before the default, which leads to its first node and, skipping it, to the binding. */
  readonly before: FlowNode;
  readonly binding: FlowNode;
}

/** Its public members serve `buildFlowGraph` and the modules in `flow-graph/`, and are internal to the flow graph. */
export class FlowGraphBuilder {
  public readonly nodes: BuildNode[] = [];
  public readonly joins: BuildNode[] = [];
  public readonly regions: FlowRegion[] = [];
  public readonly regionSites: CallSite[][] = [];
  public readonly callableOf: (Callable | null)[] = [];
  public readonly sites: CallSite[] = [];
  public readonly jumps: Jump[] = [];
  readonly #edges = new Set<number>();
  public readonly deadEdges = new Set<number>();
  /** The dead edges that rule 1.11's list keeps (see `decideMayRun`). */
  public readonly passedEdges = new Set<number>();
  /** The live edges that a condition rule 1.11 decides leaves out (see `decideMayRun`). */
  public readonly parkedEdges = new Set<number>();
  /** The edges taken on one value of a condition (`FlowGraph.outcomeOf`), with that value. */
  readonly #outcomes = new Map<number, boolean>();
  /** Each condition's value by rule 1.11's list, as `listedTruth` folds it. */
  readonly #listedTruths = new Map<Expression, boolean | null>();
  /** Whether the source writes each part asked with literals and switch names alone (`admittedSource`). */
  readonly #admitted = new Map<Expression, boolean>();
  public readonly expressionNodes = new Map<string, BuildNode>();
  public readonly expressionSyntax = new Map<string, Expression>();
  public readonly statementNodes = new Map<string, BuildNode>();
  readonly #startupNodes = new Map<string, BuildNode>();
  /** Where each statement of a statement list stands in its region's flow (see `FlowGraph.placeOf`). */
  public readonly places = new Map<string, FlowNode | null>();
  public readonly loopBindings = new Map<string, BuildNode>();
  public readonly targetNodes = new Map<string, BuildNode>();
  readonly #messageStarts = new Map<string, FlowNode>();
  public readonly labels = new Map<string, BuildNode>();
  public readonly functions = new Map<string, FunctionRegion>();
  public readonly globalFunctions = new Map<string, FunctionRegion>();
  public readonly fileRegions: FileRegion[] = [];
  public readonly handlers: HandlerRegion[] = [];
  public readonly pendingCalls: PendingCall[] = [];
  public readonly pendingTransfers: PendingTransfer[] = [];
  public readonly defaultChoices: DefaultChoice[] = [];
  /** Each typed parse's or load's default: its nodes' range and the node whose state they read (`snapshotFrom`). */
  readonly #defaults: { readonly first: number; readonly end: number; readonly call: FlowNode }[] =
    [];
  /** The typed calls whose default reads a variable or computes, which the value side answers (`snapshotNeedsValue`). */
  readonly #valueDefaults = new Set<FlowNode>();
  /** The `end` statements of functions and blocks, which end whichever file is running. */
  public readonly ends: BuildNode[] = [];
  /** The nodes of the names written in the source, where a path starts (`pathRoot`). */
  readonly #roots = new Set<FlowNode>();
  /** Each expression a longer path, a method call or a store goes on from: the node where that takes its step. */
  readonly #onward = new Map<FlowNode, FlowNode>();
  public readonly countUses: OperandUse[] = [];
  public readonly rangeUses: OperandUse[] = [];
  public readonly indexUses: OperandUse[] = [];
  public readonly keyUses: OperandUse[] = [];
  public readonly conditionUses: GuardUse[] = [];
  public readonly switchUses: GuardUse[] = [];
  public readonly loops: FlowLoop[] = [];
  public readonly leftBy = new Set<FlowNode>();
  public readonly skippedInto = new Map<FlowNode, FlowNode>();
  public readonly logicals: { readonly file: number; readonly expression: BinaryExpression }[] = [];
  public readonly labelled = new Set<FileRegion>();
  /** The nodes made since the last join of dead code that may have no predecessor (see `joinDead`). */
  readonly #orphans: number[] = [];
  /** The literal value of each condition asked so far (see `literalTruth`). */
  public readonly truths = new Map<Expression, boolean | null>();
  public readonly program: { readonly entry: BuildNode; readonly end: BuildNode };
  public readonly startup: StartupRegion;

  public constructor(
    public readonly files: readonly FlowGraphFile[],
    /** Each read of a switch with its declaration's start (`ConstraintGraph.switchReads`). */
    private readonly switchReads: ReadonlyMap<Identifier, Expression> = new Map(),
    /** The source's node of each node of the analysis's view (`IdentityView.sourceOf`). */
    private readonly sourceOf: SourceOf = (node) => node,
  ) {
    this.program = {
      entry: this.node("program-entry", -1, -1, null, []),
      end: this.node("program-end", -1, -1, null, []),
    };
    const id = this.regions.length;
    const sites: CallSite[] = [];
    this.startup = {
      kind: "startup",
      id,
      file: 0,
      entry: this.node("startup-entry", id, 0, null, []),
      exit: this.node("startup-exit", id, 0, null, []),
      parent: null,
    };
    this.addRegion(this.startup, sites);
  }

  public build(): FlowGraph {
    const program = this.program;
    const startup = this.startup;
    this.link(program.entry, startup.entry);
    let current: FlowNode = startup.entry;
    for (const { file, declaration } of sessionDeclarations(this.files.map((f) => f.program))) {
      const context = this.context(startup.id, file, null, null, null);
      const values =
        declaration.kind === "globalStatement"
          ? [declaration.initial]
          : declaration.properties.map((property) => property.value);
      for (const value of values)
        current = runCompileTask(expressionTask(this, value, context, current));
      current = statementNode(this, declaration, context, current, {}, this.#startupNodes);
    }
    this.link(current, startup.exit);
    this.files.forEach((file, index) => {
      const region = this.#fileRegion(index, file.path, file.program);
      const context = this.context(region.id, index, region, null, null);
      const last = runCompileTask(blockTask(this, file.program.statements, context, region.entry));
      this.link(last, region.exit);
    });
    const main = this.fileRegions[0];
    if (main !== undefined) {
      this.link(startup.exit, main.entry);
      this.link(main.exit, program.end);
    }
    resolveCalls(this);
    decideDefaults(this);
    resolveTransfers(this);
    decideReturns(this);
    joinUnentered(this);
    decideLiveness(this);
    decideMayRun(this);
    const callables = this.regions.filter(
      (region): region is Callable => region.kind === "file" || region.kind === "function",
    );
    const entrances = entrancesOf(this);
    const recursive = recursion(entrances, callables);
    const { blockCalled, blockReached } = blockReach(this, entrances);
    const expressionNodes = this.expressionNodes;
    const expressionSyntax = this.expressionSyntax;
    const statementNodes = this.statementNodes;
    const startupNodes = this.#startupNodes;
    const places = this.places;
    const loopBindings = this.loopBindings;
    const targetNodes = this.targetNodes;
    const messageStarts = this.#messageStarts;
    const snapshots = this.#snapshotsOf();
    const valueDefaults = this.#valueDefaults;
    const deadEdges = this.deadEdges;
    const outcomes = this.#outcomes;
    const endings = fileEndings(this);
    const sourceOf = this.sourceOf;
    const callableOf = this.callableOf;
    const nodes = this.nodes;
    const regionSites = this.regionSites;
    // (#1072 R61: the builder, whose collections the graph's functions read, given to the program's walk with its
    // private fields and the snapshots those functions capture)
    Retained.programPart(this, (builder) => ({
      edges: builder.#edges,
      startupNodes: builder.#startupNodes,
      defaults: builder.#defaults,
      valueDefaults: builder.#valueDefaults,
      orphans: builder.#orphans,
      listedTruths: builder.#listedTruths,
      admitted: builder.#admitted,
      messageStarts: builder.#messageStarts,
      roots: builder.#roots,
      onward: builder.#onward,
      snapshots,
      outcomes: builder.#outcomes,
      endings,
    }));
    const timed = (paths: readonly SpeakerPath[]) => {
      const pathMoments = this.#moments(snapshots, paths);
      const { used, stepped } = pathMoments;
      return {
        pathMoments,
        usedAt: (node: FlowNode) => used.get(node) ?? node,
        steppedAt: (node: FlowNode) => stepped.get(node) ?? node,
      };
    };
    const graph: FlowGraph = {
      files: this.files,
      nodes: this.nodes,
      joins: this.joins,
      regions: this.regions,
      sites: this.sites,
      jumps: this.jumps,
      entrances,
      program,
      startup,
      callables,
      countUses: this.countUses,
      rangeUses: this.rangeUses,
      indexUses: this.indexUses,
      keyUses: this.keyUses,
      conditionUses: this.conditionUses,
      switchUses: this.switchUses,
      loops: this.loops,
      leftBy: this.leftBy,
      skippedInto: this.skippedInto,
      logicals: this.logicals,
      recursive,
      blockCalled,
      blockReached,
      labelled: this.labelled,
      endingsOf: (region) => endings[region.id]!,
      testAt: ({ expression }) => {
        // (`conditionShape` reads through parentheses, whose own node decides nothing more)
        if (expression === undefined || expression.kind === "parenthesizedExpression") return null;
        const shape = conditionShape(sourceOf(expression));
        return shape.kind === "null" || shape.kind === "type" ? shape : null;
      },
      outcomeOf: (from, to) => outcomes.get(edgeKey(from, to)) ?? null,
      isDeadEdge: (from, to) => deadEdges.has(edgeKey(from, to)),
      successors: (node) => nodes[node.id]!.successors,
      predecessors: (node) => nodes[node.id]!.predecessors,
      sitesOf: (region) => regionSites[region.id]!,
      callableOf: (region) => callableOf[region] ?? null,
      expressionAt: (site) => expressionNodes.get(siteKey(site.file, site.start, site.end)),
      syntaxAt: (site) => expressionSyntax.get(siteKey(site.file, site.start, site.end)),
      statementAt: (site) => statementNodes.get(siteKey(site.file, site.start, site.end)),
      startupAt: (site) => startupNodes.get(siteKey(site.file, site.start, site.end)),
      placeOf: (site) => places.get(siteKey(site.file, site.start, site.end)),
      loopBindingAt: (site) => loopBindings.get(siteKey(site.file, site.start, site.end)),
      listedTruth: (condition) => this.listedTruth(condition),
      targetAt: (site) => targetNodes.get(siteKey(site.file, site.start, site.end)),
      messageAt: (site) => messageStarts.get(siteKey(site.file, site.start, site.end)),
      snapshotOf: (node) => snapshots.get(node) ?? node,
      snapshotNeedsValue: (node) => valueDefaults.has(snapshots.get(node) ?? node),
      ...timed([]),
      withSpeakerPaths: (paths) => (paths.length === 0 ? graph : { ...graph, ...timed(paths) }),
    };
    return graph;
  }

  /** The message at `span` starts at `first`, the first node its operands made. */
  public messageFrom(first: number, file: number, span: SourceSpan): void {
    this.#messageStarts.set(siteKey(file, span.start.offset, span.end.offset), this.nodes[first]!);
  }

  /** `node` is a name's own read, where a path may start. */
  public pathRoot(node: FlowNode): void {
    this.#roots.add(node);
  }

  /**
   * `whole` goes on from `part`, whatever that starts at (`#moments` keeps the paths): a longer path at its own node,
   * after its key, a method's call after its arguments, or a store's prepared target (V30 §5). An identity call, which
   * the view reads as parentheses, calculates its value: none goes on through it.
   */
  public pathGoesOn(part: FlowNode | null, whole: FlowNode): void {
    if (part === null) return;
    if (whole.expression !== undefined && this.sourceOf(whole.expression).kind === "callExpression")
      return;
    this.#onward.set(part, whole);
  }

  /**
   * Each part of a path by where the whole path is used, and by where the step on it is taken, which parentheses are
   * not. A path starts at a name or at a speaker's field, which ends the path that gave the speaker. A longer path is
   * recorded after its parts, so what is a path is settled first to last and the nodes last to first. A typed
   * call's default keeps its own dates (`snapshotFrom`).
   */
  #moments(
    snapshots: ReadonlyMap<FlowNode, FlowNode>,
    speakerPaths: readonly SpeakerPath[],
  ): FlowGraph["pathMoments"] {
    const paths = new Set(this.#roots);
    const given = new Set<FlowNode>();
    for (const { site, named } of speakerPaths) {
      const { file, start, end } = site;
      const node = this.expressionNodes.get(siteKey(file, start, end));
      if (node === undefined) continue;
      paths.add(node);
      if (!named) given.add(node);
    }
    const steps = [...this.#onward].filter(([part, whole]) => {
      if (!paths.has(part)) return false;
      paths.add(whole);
      return !snapshots.has(part);
    });
    const used = new Map<FlowNode, FlowNode>();
    const stepped = new Map<FlowNode, FlowNode>();
    for (const [part, whole] of steps.reverse()) {
      const around = whole.expression?.kind === "parenthesizedExpression";
      const step = around ? stepped.get(whole) : whole;
      if (step === undefined) continue;
      stepped.set(part, step);
      const use = used.get(whole) ?? (around ? undefined : whole);
      if (use !== undefined && !given.has(whole)) used.set(part, use);
    }
    return { used, stepped };
  }

  /**
   * The nodes made from `first` on, a typed parse's or load's default, read the state at `call`, the node before its
   * default runs.
   */
  public snapshotFrom(first: number, call: FlowNode): void {
    this.#defaults.push({ first, end: this.nodes.length, call });
  }

  /**
   * The node whose state each default's node reads: its outermost typed call's, since a nested typed call's default
   * runs at its call, which no event separates from the outer call. The ranges nest and each is recorded after those
   * inside it, so taken last first an outer range comes before its own: an inner one, whose first node the outer has
   * set, is skipped, and each node is set once.
   */
  #snapshotsOf(): Map<FlowNode, FlowNode> {
    const snapshots = new Map<FlowNode, FlowNode>();
    for (let at = this.#defaults.length - 1; at >= 0; at -= 1) {
      const { first, end, call } = this.#defaults[at]!;
      if (first === end || snapshots.has(this.nodes[first]!)) continue;
      for (let index = first; index < end; index += 1) {
        const node = this.nodes[index]!;
        snapshots.set(node, call);
        // (literal data, a typed call's own result among it, keeps the contract's walk; a read or a computation needs
        // the value side's, which reads the snapshot)
        switch (node.expression?.kind) {
          case undefined:
          case "numberLiteral":
          case "booleanLiteral":
          case "nullLiteral":
          case "stringLiteral":
          case "listLiteral":
          case "setLiteral":
          case "objectLiteral":
          case "parenthesizedExpression":
          case "loadExpression":
            break;
          case "callExpression":
            if (
              node.expression.callee.kind === "identifier" &&
              node.expression.callee.name === "fromJson"
            )
              break;
            this.#valueDefaults.add(call);
            break;
          default:
            this.#valueDefaults.add(call);
        }
      }
    }
    return snapshots;
  }

  public node(
    kind: FlowNodeKind,
    region: number,
    file: number,
    span: SourceSpan | null,
    loops: readonly BuildNode[],
    extra: Partial<Pick<BuildNode, "expression" | "statement" | "prepared" | "fallthrough">> = {},
  ): BuildNode {
    if (this.nodes.length >= NODE_ID_BOUND)
      throw new RangeError("The flow graph has too many nodes.");
    const node: BuildNode = {
      id: this.nodes.length,
      kind,
      region,
      file,
      span,
      loops,
      successors: [],
      predecessors: [],
      dead: false,
      mayRun: false,
      ...extra,
    };
    this.nodes.push(node);
    if (kind === "join") this.joins.push(node);
    this.#orphans.push(node.id);
    return node;
  }

  /** A node of the current statement's own expressions, which its statement node will enclose. */
  public own(
    kind: FlowNodeKind,
    context: WalkContext,
    span: SourceSpan | null,
    extra: Partial<Pick<BuildNode, "expression">> = {},
  ): BuildNode {
    const node = this.node(kind, context.region, context.file, span, context.loops, extra);
    context.own.push(node);
    return node;
  }

  /** An edge, once; one with a word of rule 1.11's list is dead: never taken. */
  public link(from: FlowNode | null, to: FlowNode | null, dead: ListedWord | null = null): void {
    if (from === null || to === null) return;
    const key = edgeKey(from, to);
    if (this.#edges.has(key)) return;
    this.#edges.add(key);
    const source = this.built(from);
    const target = this.built(to);
    source.successors.push(target);
    target.predecessors.push(source);
    if (dead !== null) this.deadEdges.add(key);
    if (dead === "may-run") this.passedEdges.add(key);
  }

  /**
   * Joins the code built from node `first` on that nothing leads to, such as the statements after a `return`, to `from`
   * with dead edges, so that it has dominators; `listed` is what rule 1.11's list says of that code.
   */
  public joinDead(first: number, from: FlowNode | null, listed: ListedWord): void {
    if (from === null) return;
    // Each node is looked at by the innermost join after it is made, never again by the joins around it.
    while (this.#orphans.length > 0 && this.#orphans.at(-1)! >= first) {
      const node = this.nodes[this.#orphans.pop()!]!;
      if (node.predecessors.length === 0) this.link(from, node, listed);
    }
  }

  /** The value rule 1.11's list gives a condition (`listedTruth`), or `null`. */
  public listedTruth(condition: Expression): boolean | null {
    return listedTruth(
      condition,
      (expression) => this.admitted(expression),
      this.#listedTruths,
      (name) => this.#switchValue(name),
    );
  }

  /** Whether the source writes `expression` with literals and switch names alone (`admittedSource`). */
  public admitted(expression: Expression): boolean {
    return admittedSource(
      expression,
      this.sourceOf,
      this.#admitted,
      (name) => this.#switchValue(name) !== null,
    );
  }

  /** A switch's written start where `name` reads one (`switchReads`) and the source writes it `true` or `false`. */
  #switchValue(name: Identifier): boolean | null {
    const start = this.switchReads.get(name);
    if (start === undefined) return null;
    const value = unwrapParentheses(start);
    return value.kind === "booleanLiteral" && this.admitted(start) ? value.value : null;
  }

  /**
   * Rule 1.11's word on an edge liveness has decided: passed where only liveness drops it, parked where only the list
   * does (see `decideMayRun`).
   */
  public settle(from: FlowNode | null, to: FlowNode | null, dead: boolean, listed: boolean): void {
    if (from === null || to === null || dead === listed) return;
    (dead ? this.passedEdges : this.parkedEdges).add(edgeKey(from, to));
  }

  /** Marks the edge as taken where the condition that ends at `from` is `value` (`FlowGraph.outcomeOf`). */
  public decide(from: FlowNode, to: FlowNode, value: boolean): void {
    this.#outcomes.set(edgeKey(from, to), value);
  }

  /** An edge of a choice with both its decisions: liveness's (`dead`) and rule 1.11's list's (`listed`, see `settle`). */
  public choose(from: FlowNode | null, to: FlowNode | null, dead: boolean, listed: boolean): void {
    this.link(from, to, dead ? (listed ? "cannot-run" : "may-run") : null);
    this.settle(from, to, dead, listed);
  }

  /**
   * Adds a region, whose parent was added before it. A function stands only at a file's top level, so a region inside a
   * block is a block itself.
   */
  public addRegion(region: FlowRegion, sites: CallSite[]): void {
    this.regions.push(region);
    this.regionSites.push(sites);
    const own = region.kind === "file" || region.kind === "function" ? region : null;
    this.callableOf.push(own ?? (region.parent === null ? null : this.callableOf[region.parent]!));
  }

  /** The node with the id of `node`, as the builder holds it. */
  public built(node: FlowNode): BuildNode {
    return this.nodes[node.id]!;
  }

  #fileRegion(file: number, path: string, program: Program): FileRegion {
    const id = this.regions.length;
    const sites: CallSite[] = [];
    const span = program.span;
    const region: FileRegion = {
      kind: "file",
      id,
      file,
      path,
      statements: program.statements,
      entry: this.node("file-entry", id, file, null, []),
      exit: this.node("file-exit", id, file, createSourceSpan(span.end, span.end), []),
      parent: null,
    };
    this.addRegion(region, sites);
    this.fileRegions.push(region);
    return region;
  }

  public context(
    region: number,
    file: number,
    fileRegion: FileRegion | null,
    fn: FunctionRegion | null,
    handler: HandlerRegion | null,
  ): WalkContext {
    return { region, file, fileRegion, loops: [], loop: null, function: fn, handler, own: [] };
  }

  /** The context of a statement within `context`'s code: its own expressions are collected afresh. */
  public withOwn(context: WalkContext): WalkContext {
    return { ...context, own: [] };
  }

  /** A timer, media, or button block registered at `creation`. */
  public *handlerRegion(
    block: Block,
    creation: FlowNode,
    context: WalkContext,
    registeredBy: Statement["kind"] | Expression["kind"],
  ): CompileTask<void> {
    const id = this.regions.length;
    const sites: CallSite[] = [];
    const region: HandlerRegion = {
      kind: "handler",
      id,
      file: context.file,
      block,
      creation,
      handler: registeredBy.startsWith("timer")
        ? "timer"
        : registeredBy.startsWith("playMedia")
          ? "media"
          : "button",
      entry: this.node("handler-entry", id, context.file, null, []),
      exit: this.node(
        "handler-exit",
        id,
        context.file,
        createSourceSpan(block.span.end, block.span.end),
        [],
      ),
      parent: context.region,
    };
    this.addRegion(region, sites);
    this.handlers.push(region);
    this.link(creation, region.entry);
    const inner = this.context(id, context.file, context.fileRegion, null, region);
    const last = yield* compileChild(blockTask(this, block.statements, inner, region.entry));
    this.link(last, region.exit);
  }
}
