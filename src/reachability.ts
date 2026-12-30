import type { Program, Statement } from "./ast.js";
import type { LoweringTrace } from "./compiler/compile-program.js";
import { createDiagnostic, DiagnosticSeverity, type Diagnostic } from "./diagnostics.js";
import { unwrap } from "./expression-children.js";
import type { FlowEdge, PlanControlFlow } from "./plan/control-flow.js";
import { solveBackward, solveForward } from "./plan/dataflow.js";
import { callsFunction } from "./plan/instruction-roles.js";
import type {
  ExpressionPlan,
  InstructionPlan,
  LiteralExpressionPlan,
  TransferInstruction,
} from "./plan/model.js";
import { planLocationToSourceSpan } from "./plan/source-location.js";
import { planWaits, positiveConstantDuration, type PlanWaits } from "./plan/waits.js";
import { runsOnItsOwn } from "./project-globals.js";
import { declarationsOnlyMessage, type UnreadablePackageFile } from "./project-paths.js";
import { runsNothing } from "./runtime/scopes/activation-validation.js";
import type { FileCallTarget } from "./semantic.js";
import type { SourceSpan } from "./source.js";
import type { DeadWays } from "./way-facts.js";
import { closedLoops, UnreachableCode } from "./reachability-warnings.js";

/*
 * Which code can run, from the compiled plan: the ways of `plan/control-flow.ts` that the type check does not rule out
 * (`DeadWays`), solved with `plan/dataflow.ts`. Code can run in a file's top level, from its start; in a function where
 * a call that can run reaches it; and in a timer, media, or button block where code that can run creates it (ADR 0022
 * §3.4). A call counts as returning, also of a function that never returns, so the ending after it is still written out
 * (ADR 0022 §4.3). The checks that follow it: the endings of files and of the session (TSV052, TSV053), an `end` with
 * no file call to return to (TSV070, TSV071), a `call` that can start the running file (TSV072, TSV073), a computed
 * `goto` that can lead to a file of declarations only (TSV057, TSV074), loops with no way out (TSV058), code that never
 * runs (TSV065, TSV066), also of a file that nothing starts, and the flow of statements that the check of variables at
 * labels follows (TSV054).
 */

/** The statements that never run, and the top-level statements that run and after which execution continues. */
export interface StatementFlow {
  readonly unreachable: ReadonlySet<Statement>;
  readonly continuing: ReadonlySet<Statement>;
}

/**
 * A `call` of a file, for the check of the running file (see {@link Reachability.runningFileDiagnostics}): how it names
 * its file, the files it may start by index or `null` for any file, and for one of them whether the call can start it:
 * `true` for certain, `false` when it cannot after all, or `null` where only the run decides. `written` says that the
 * source names the files, not a reference that a value holds, which may be the one file the project has references to.
 */
export interface FileCall {
  readonly form: FileCallTarget["form"];
  readonly files: readonly number[] | null;
  readonly written: boolean;
  readonly starts: (file: number) => boolean | null;
  readonly span: SourceSpan;
}

/** The edges that go on with what follows in the same code, rather than at another place. */
const ONWARD_EDGES: ReadonlySet<string> = new Set<FlowEdge["kind"]>([
  "next",
  "true",
  "false",
  "jump",
  "iterate",
  "exhausted",
  "break",
  "continue",
  "resume",
  "supplied",
  "omitted",
]);

/**
 * Where a computed target of a `goto` or `call` may lead (see `computedTargets` in `compiler/project-flow.ts`): the
 * files it may start, by index, `null` for any file; whether it may start each of them whenever it runs, as a tagged
 * pick whose tags decide its matches does, rather than possibly only some; and whether it is a tagged pick, rather than
 * a reference.
 */
export interface ComputedTarget {
  readonly files: readonly number[] | null;
  readonly certain: boolean;
  readonly tagged: boolean;
}

/** A computed target that nothing is known of: a reference that may name any file. */
const ANY_TARGET: ComputedTarget = { files: null, certain: false, tagged: false };

/**
 * The ways of computed targets (see `Reachability.#computedWays`): each target's way into its file or hub, a node after
 * the instructions, and each hub's ways into the entries of its files.
 */
interface ComputedWays {
  readonly targets: ReadonlyMap<number, { readonly node: number; readonly edge: string }>;
  readonly hubs: readonly (readonly number[])[];
}

/** Which instructions of a plan can run, and how that reads back as the source's statements. */
export class Reachability {
  private readonly plan: InstructionPlan;
  readonly #flow: PlanControlFlow;
  /** The code that can run: from the start of a file, with the functions and blocks it reaches. */
  readonly #reached: Uint8Array;
  /** For each instruction, how many before it {@link #reached} holds. */
  readonly #reachedBefore: Int32Array;
  /**
   * The code that can run once its function or block runs, whether or not one does: the view of the check of variables
   * at labels, which decides itself which functions and blocks run (ADR 0022 §3.4).
   */
  readonly #local: Uint8Array;
  readonly #localBefore: Int32Array;
  /** The functions that may return to their caller (see {@link #returningFunctions}), found once. */
  #returning: ReadonlySet<number> | undefined;
  #waits: PlanWaits | undefined;
  /** The ways of the computed targets, and where blocks stay, found once for the targets the checks share. */
  #transfers:
    | {
        readonly targets: ReadonlyMap<number, ComputedTarget>;
        readonly ways: ComputedWays;
        stays?: Staying;
        staying?: StayingBlocks;
        again?: Uint8Array;
        frames?: BlockFrames;
      }
    | undefined;

  public constructor(
    private readonly programs: readonly Program[],
    flow: PlanControlFlow,
    private readonly trace: LoweringTrace,
    private readonly ways: DeadWays,
  ) {
    const plan = flow.plan;
    this.plan = plan;
    this.#flow = flow;
    // A file starts at its top, so a label is reached only by the code before it or a goto (V30 §26, §29).
    const starts: number[] = [];
    for (const file of plan.files) starts.push(file.startInstruction, file.entryInstruction);
    this.#reached = this.#solve(starts);
    this.#local = this.#solve([
      ...starts,
      ...plan.functions.map((definition) => definition.entryInstruction),
    ]);
    this.#reachedBefore = countsBefore(this.#reached);
    this.#localBefore = countsBefore(this.#local);
  }

  /** The instructions that some way from `entries` reaches. */
  #solve(entries: readonly number[]): Uint8Array {
    const states = solveForward<true, string>(
      {
        nodeCount: this.plan.instructions.length,
        successors: (index) => this.#successors(index),
        join: () => true,
        equals: () => true,
        transfer: () => true,
      },
      entries.map((entry) => [entry, true] as const),
    );
    return Uint8Array.from(states, (state) => (state === null ? 0 : 1));
  }

  /**
   * The ways on from the instruction at `index` that can run (`DeadWays.successors`), and into the blocks it creates.
   */
  #successors(index: number): { readonly node: number; readonly edge: string }[] {
    const out: { node: number; edge: string }[] = [];
    for (const { node, edge } of this.#ways(index)) if (node !== null) out.push({ node, edge });
    for (const handler of this.#flow.handlersOf(index)) {
      const definition = this.#flow.functionById(handler);
      if (definition !== undefined)
        out.push({ node: definition.entryInstruction, edge: "handler" });
    }
    return out;
  }

  /**
   * The ways on from the instruction at `index` that can run (`DeadWays.successors`), also those that leave the plan's
   * code (`node: null`).
   */
  #ways(index: number): { readonly node: number | null; readonly edge: FlowEdge["kind"] }[] {
    return this.ways
      .successors(index)
      .map(({ edge, target }) => ({ node: target, edge: edge.kind }));
  }

  /** Whether some instruction of the statement can run, or `null` for a statement with none, such as a declaration. */
  #runs(statement: Statement, local = false): boolean | null {
    const range = this.trace.statements.get(statement);
    if (range === undefined || range.start === range.end) return null;
    const before = local ? this.#localBefore : this.#reachedBefore;
    return before[range.end]! > before[range.start]!;
  }

  /**
   * The flow of statements for the check of variables at labels (ADR 0022 §3.4): those that cannot run once their
   * function or block runs, and the top-level statements that run and continue after them. A declaration that runs
   * nothing where it stands lets the way through.
   */
  public statementFlow(): StatementFlow {
    const unreachable = new Set<Statement>();
    for (const statement of this.trace.statements.keys())
      if (this.#runs(statement, true) === false) unreachable.add(statement);
    const continuing = new Set<Statement>();
    for (const program of this.programs)
      for (const statement of program.statements) {
        if (statement.kind === "functionDeclaration") continue;
        const range = this.trace.statements.get(statement);
        if (range === undefined || range.start === range.end || this.#continues(range))
          continuing.add(statement);
      }
    return { unreachable, continuing };
  }

  /** Whether a way through the instructions from `start` up to `end` that can run goes on at `end`. */
  #continues(range: { readonly start: number; readonly end: number }): boolean {
    for (let index = range.start; index < range.end; index += 1) {
      if (this.#local[index] === 0) continue;
      for (const { node, edge } of this.#successors(index))
        if (node === range.end && ONWARD_EDGES.has(edge)) return true;
    }
    return false;
  }

  /**
   * A top-level way that runs past the end of a file is an error (TSV052). By the explicit-ending rule (ADR 0022 §4.3,
   * V30 §30), a call counts as returning, also of a function that always ends the session, so the ending after it is
   * still written out. A file of declarations only runs nothing on its own, so it has no way to its end.
   */
  public endingDiagnostics(): Diagnostic[][] {
    return this.plan.files.map((file, index) => {
      const program = this.programs[index]!;
      if (
        this.#reached[file.rootEndInstruction - 1] === 0 ||
        !program.statements.some(runsOnItsOwn)
      )
        return [];
      const last = program.statements
        .filter((statement) => statement.kind !== "functionDeclaration")
        .at(-1)!;
      const call = last.kind === "expressionStatement" ? unwrap(last.expression) : null;
      return [
        createDiagnostic(
          DiagnosticSeverity.Error,
          "TSV052",
          call?.kind === "callExpression" && call.callee.kind === "identifier"
            ? `This path reaches the end of the file after ${call.callee.name}(). Even if ${call.callee.name} ends the session, add exit (or end) here so the ending is explicit.`
            : "The script can run past the end of this file. Add exit where the session should finish, or end to return to the file that called this one.",
          last.span,
        ),
      ];
    });
  }

  /**
   * long-comment -- invariant: where an `end` certainly fails, and where only the run decides
   * An `end` returns to the file that called the running one (V30 §30), and fails without one. The ways from the start
   * of the session follow which file calls are waiting: a `call` makes one wait, and a `goto` keeps those that wait.
   * The `end` is an error (TSV070) only where it fails whenever some code runs (V30 §13): where every way to it has none
   * waiting, or where code that every way reaches with none waiting certainly goes on to it or to another `end` (see
   * {@link #provenEnds}), also when another way reaches it through a call. Where a way the compiler follows reaches it
   * with none waiting but neither holds, because code before it may leave first, it is a warning (TSV071), and so it is
   * where only a way the compiler cannot follow leads there with none waiting: a computed target whose files `targets`
   * does not decide (see {@link #computedWays}), and a timer, media, or button block that may run while none waits (see
   * {@link #blockRuns}). The runtime checks the `end` then (TSR066). The `end` that closes a file's top level is the
   * ending check's (TSV052).
   */
  public pendingCallDiagnostics(
    targets: () => ReadonlyMap<number, ComputedTarget>,
  ): Diagnostic[][] {
    const diagnostics = this.plan.files.map((): Diagnostic[] => []);
    const closing = new Set(this.plan.files.map((file) => file.rootEndInstruction - 1));
    if (
      !this.plan.instructions.some((_, index) => !closing.has(index) && this.#goesBy(index, "end"))
    )
      return diagnostics;
    const count = this.plan.instructions.length;
    const ways = this.#waysOf(targets());
    const states = this.#blockRuns(ways);
    let proven: ReadonlyMap<number, number> | undefined;
    for (let index = 0; index < count; index += 1) {
      const state = states[index];
      const instruction = this.plan.instructions[index]!;
      if (
        state === null ||
        state === undefined ||
        closing.has(index) ||
        !this.#goesBy(index, "end")
      )
        continue;
      if (state.none === null && state.hidden === null) continue;
      const file = this.#flow.fileOf(index);
      const fix = "use 'exit' or 'goto' here instead of 'end'";
      // The way that the message names: a `goto` that leads here, or the start of the session.
      const certain =
        state.none === null
          ? undefined
          : withoutCall(state)
            ? state.none
            : (proven ??= this.#provenEnds(states, ways)).get(index);
      const way = certain ?? state.none;
      diagnostics[file]!.push(
        createDiagnostic(
          certain !== undefined ? DiagnosticSeverity.Error : DiagnosticSeverity.Warning,
          certain !== undefined ? "TSV070" : "TSV071",
          certain === SESSION_START
            ? "This 'end' has no call to return to, because the session starts in 'main.tease' without one. Use 'exit' to finish the session, or 'goto' to continue in another file."
            : certain !== undefined
              ? `This 'end' has no call to return to when the 'goto' on ${this.#where(certain, file)} leads here. Write 'call' instead of 'goto' there to come back after it, or ${fix}.`
              : way === SESSION_START
                ? `This 'end' has no call to return to when the start of the session in 'main.tease' leads here, but the compiler cannot tell whether the script reaches it then. If it does, the 'end' fails. If that can happen, ${fix}.`
                : way !== null
                  ? `This 'end' has no call to return to when the 'goto' on ${this.#where(way, file)} leads here, but the compiler cannot tell whether the script reaches it then. If it does, the 'end' fails. If that can happen, write 'call' instead of 'goto' there, or ${fix}.`
                  : this.#transferAt(state.hidden!) !== undefined
                    ? `The 'goto' on ${this.#where(state.hidden!, file)} picks its file when it runs, so the compiler cannot tell whether this 'end' has a call to return to then. Without one, the 'end' fails. If that 'goto' can lead here, write 'call' instead of 'goto' there, or ${fix}.`
                    : `This 'end' runs later, ${this.#blockAt(state.hidden!, file).when}, so the compiler cannot tell whether it has a call to return to then. Without one, the 'end' fails. If that can happen, ${fix}.`,
          planLocationToSourceSpan(instruction.span),
        ),
      );
    }
    return diagnostics;
  }

  /**
   * long-comment -- invariant: where a block may start, and what waits there
   * Which file calls wait where code runs, from the start of the session (see {@link pendingCallDiagnostics}), with
   * where each timer, media, or button block starts: where `StayingBlocks.start` says while it stays, on the ways from
   * its creation that {@link #staying} follows; and, as others wait while a block runs, after a file call whose file
   * another block, or another copy of it (see {@link #single}), may end (`StayingBlocks.endedBy`). Its `end` ends the
   * file running where it starts, so it has a call to return to when one waits at every such place; and so it has when it
   * belongs to a file entry that a call waits below wherever it is created, as the block goes with that entry (`owner`,
   * see {@link CallsWaiting}): the file that runs, or for code in a block's frame the entry of that block. A block's
   * `goto` to a label goes on in that entry. The block's code then runs with calls waiting, and else as code that may
   * have none, by the instruction that created it (`hidden`).
   */
  #blockRuns(ways: ComputedWays): readonly (CallsWaiting | null)[] {
    const count = this.plan.instructions.length;
    const code = count + ways.hubs.length;
    const { stays, staying } = this.#blocksStaying(ways);
    // The nodes: the code, where the blocks start that each place leads to as one that stays on, by whether they
    // outlive their file entry, and each block where an instruction creates it.
    const runs = (outlives: boolean): number => code + (outlives ? stays.nodeCount : 0);
    const gates: { readonly creator: number; readonly entry: number; readonly block: number }[] =
      [];
    const gatesAt = new Map<number, number[]>();
    this.plan.instructions.forEach((_, index) => {
      if (this.#reached[index] === 0) return;
      for (const block of this.#flow.handlersOf(index)) {
        const definition = this.#flow.functionById(block);
        if (definition === undefined) continue;
        const list = gatesAt.get(index) ?? [];
        list.push(gates.length);
        gatesAt.set(index, list);
        gates.push({ creator: index, entry: definition.entryInstruction, block });
      }
    });
    const firstGate = code + 2 * stays.nodeCount;
    const unknown: BlockRuns = { kind: "runs", unsafe: true, behind: NOTHING };
    const solved = solveForward<BlockState, string>(
      {
        nodeCount: firstGate + gates.length,
        successors: (node) => {
          if (node < code) {
            const out = this.#computedSuccessors(ways, node, false);
            if (node < count) {
              if (staying.start(node) === "created")
                for (const gate of gatesAt.get(node) ?? [])
                  out.push({ node: firstGate + gate, edge: "run" });
              else
                out.push(
                  { node: runs(false) + node, edge: "run" },
                  { node: runs(true) + node, edge: "run" },
                );
              if (this.#calls(node))
                out.push(
                  { node: runs(false) + node + 1, edge: "called" },
                  { node: runs(true) + node + 1, edge: "called" },
                );
            }
            for (const gate of gatesAt.get(node) ?? [])
              out.push({ node: firstGate + gate, edge: "created" });
            return out;
          }
          if (node < firstGate) {
            const outlives = node >= runs(true);
            const at = node - runs(outlives);
            const out = [
              ...stays.staysBefore[at]!,
              ...(outlives ? stays.outlivesBefore[at]! : []),
            ].map((previous) => ({
              node: runs(outlives) + previous,
              edge: stays.enders.has(at) ? "left" : "back",
            }));
            for (const gate of gatesAt.get(at) ?? [])
              if (this.#blocksOf(at).outlive === outlives)
                out.push({ node: firstGate + gate, edge: "runs" });
            return out;
          }
          return [{ node: gates[node - firstGate]!.entry, edge: "block" }];
        },
        join: joinBlockStates,
        equals: sameBlockStates,
        transfer: (node, edge, state) => {
          switch (edge) {
            case "run": {
              const start = staying.start(node);
              if (state.kind !== "calls" || start === null) return null;
              const run: BlockRuns = {
                kind: "runs",
                unsafe: withoutSomeCall(state),
                behind: NOTHING,
              };
              return start === "created" ? { kind: "gate", owner: null, run } : run;
            }
            case "called": {
              // The blocks that stay past the call may start while the called file runs, and the call waits then.
              const ended = staying.endedBy(node);
              if (state.kind !== "calls" || ended === null) return null;
              return {
                kind: "runs",
                unsafe: false,
                behind: withoutSomeCall(state) ? ended : NOTHING,
              };
            }
            case "back":
              return state;
            case "left": {
              // A run already behind a block stays behind that one.
              if (state.kind !== "runs" || !state.unsafe) return state;
              const ender = stays.enders.get(node - runs(node >= runs(true)))!;
              const left: Behind = { ender, waiter: SEVERAL_BLOCKS };
              return { ...state, unsafe: false, behind: joinBehind(state.behind, left) };
            }
            case "created":
              return state.kind === "calls"
                ? { kind: "gate", created: true, owner: state.owner, run: null }
                : null;
            case "runs":
              return state.kind === "runs"
                ? { kind: "gate", created: false, owner: null, run: state }
                : null;
            case "block": {
              if (state.kind !== "gate" || state.owner === null || state.run === null) return null;
              const { creator, block } = gates[node - firstGate]!;
              const { unsafe, behind } = state.run;
              // A block of a file entry that a call waits below whenever it is created goes with that entry, so it
              // starts only while the call waits.
              const owner = state.owner;
              const called = owner.none === null && owner.hidden === null;
              const outlives = this.#blocksOf(creator).outlive;
              const first = (other: number | null): boolean =>
                other === null || (other === block && this.#single(creator, ways));
              const alone = first(behind.ender) || first(behind.waiter);
              const runs: Calls = {
                none: null,
                hidden: (!called || outlives) && (unsafe || !alone) ? creator : null,
                waiting: true,
              };
              // What the block creates, and where its `goto` to a label goes on, belong to the same entry; once the
              // session left it, which it may have for a block that outlives it, that entry takes the place of the
              // file that runs.
              const own: Calls = called ? owner : { none: null, hidden: creator, waiting: true };
              return { kind: "calls", ...runs, owner: outlives ? joinCalls(own, runs) : own };
            }
            case "goto":
              // A `goto` to a label goes on in the entry that the code belongs to, which a block's is its own.
              return state.kind === "calls"
                ? { kind: "calls", ...state.owner, owner: state.owner }
                : null;
          }
          return state.kind === "calls" ? this.#waitingAfter(node, edge, state) : null;
        },
      },
      [
        [
          this.plan.files[0]!.startInstruction,
          {
            kind: "calls",
            none: SESSION_START,
            hidden: null,
            waiting: false,
            owner: { none: SESSION_START, hidden: null, waiting: false },
          },
        ],
        // Once a block returns, the code it interrupted goes on, wherever that was.
        ...stays.unknown.flatMap((index) =>
          [false, true].map((outlives) => [runs(outlives) + index, unknown] as const),
        ),
      ],
    );
    return solved
      .slice(0, code)
      .map((state) => (state !== null && state.kind === "calls" ? state : null));
  }

  /**
   * The calls that wait after `node` along `edge`, from those that wait at it (see {@link pendingCallDiagnostics}). The
   * file that a transfer starts runs as its own entry, which what it creates belongs to.
   */
  #waitingAfter(node: number, edge: string, state: CallsWaiting): CallsWaiting {
    const transfer = this.#transferAt(node);
    if (transfer === undefined || (edge !== "transfer" && edge !== "computed")) return state;
    const calls: Calls =
      transfer.mode === "call"
        ? { none: null, hidden: null, waiting: true }
        : // A goto keeps the calls that wait; with none, the file it starts has none either.
          edge === "transfer"
          ? {
              none: state.none === null ? null : node,
              hidden: state.hidden,
              waiting: state.waiting,
            }
          : {
              none: null,
              hidden: state.none !== null || state.hidden !== null ? node : null,
              waiting: state.waiting,
            };
    return { kind: "calls", ...calls, owner: calls };
  }

  /**
   * Whether at most one copy of a block that the instruction `creator` creates stays at a time, so that no copy starts
   * where another left: a block that runs once at a time (`CreatedBlocks.once`), where the instruction runs at most once
   * in a session (see {@link #runsAgain}).
   */
  #single(creator: number, ways: ComputedWays): boolean {
    return this.#blocksOf(creator).once && this.#runsAgain(ways)[creator] === 0;
  }

  /**
   * For each instruction, whether it may run more than once in a session: where a way within its function, block, or
   * file entry leads from it back to it, as in a loop or after a `goto` back to a label, and where what it is in may
   * start more than once: a function that two calls that can run call, or one that may run more than once; a file that
   * two transfers that can run, or one that may run more than once, may start, and `main.tease` once any may; a block;
   * and a label that a `goto` outside the file's top level, such as a block's, leads to. Found once for `ways`, without
   * native recursion.
   */
  #runsAgain(ways: ComputedWays): Uint8Array {
    const facts = this.#transfers?.ways === ways ? this.#transfers : undefined;
    if (facts?.again !== undefined) return facts.again;
    const count = this.plan.instructions.length;
    // The ways within a function, block, or file entry, as a label `goto` takes them.
    const within = (index: number): number[] =>
      this.#ways(index).flatMap(({ node, edge }) =>
        node === null || edge === "transfer" || edge === "computed" || edge === "call"
          ? []
          : [node],
      );
    const again = onCycles(count, within);
    const fileAt = new Map(this.plan.files.map((file, index) => [file.entryInstruction, index]));
    // The starts of each function and file entry, which make it start more than once from two on.
    const starts = new Map<number, number>([[this.plan.files[0]!.entryInstruction, 1]]);
    const begins = (entry: number): boolean => {
      const started = (starts.get(entry) ?? 0) + 1;
      starts.set(entry, started);
      return started === 2;
    };
    // The function and file entries that an instruction may start.
    const startsOf = (index: number): number[] => {
      const instruction = this.plan.instructions[index]!;
      if (callsFunction(instruction)) {
        const entry = this.#flow.functionById(instruction.functionId)?.entryInstruction;
        return entry === undefined ? [] : [entry];
      }
      if (!("destination" in instruction)) return [];
      const target = ways.targets.get(index)?.node;
      if (target !== undefined) return target < count ? [target] : [...ways.hubs[target - count]!];
      return this.#ways(index).flatMap(({ node, edge }) =>
        edge === "transfer" && node !== null && fileAt.has(node) ? [node] : [],
      );
    };
    const work: number[] = [];
    const mark = (index: number): void => {
      if (again[index] === 2) return;
      again[index] = 2;
      work.push(index);
    };
    for (const definition of this.plan.functions)
      if (definition.handler !== null) mark(definition.entryInstruction);
    this.plan.instructions.forEach((_, index) => {
      if (this.#reached[index] === 0) return;
      for (const { node, edge } of this.#ways(index))
        if (edge === "goto" && this.#flow.functionOf(index) !== null) mark(node!);
      for (const entry of startsOf(index)) if (begins(entry)) mark(entry);
    });
    // On a way within a region, a cycle runs again without what follows it doing so.
    this.plan.instructions.forEach((_, index) => {
      if (again[index] === 1 && this.#reached[index] === 1)
        for (const entry of startsOf(index)) mark(entry);
    });
    for (let index = work.pop(); index !== undefined; index = work.pop()) {
      for (const next of within(index)) mark(next);
      if (this.#reached[index] === 1) for (const entry of startsOf(index)) mark(entry);
    }
    if (facts !== undefined) facts.again = again;
    return again;
  }

  #blocksOf(index: number): CreatedBlocks {
    const instruction = this.plan.instructions[index];
    if (instruction === undefined || !("captures" in instruction))
      throw new Error(`Instruction ${index} creates no block.`);
    switch (instruction.kind) {
      case "startTimer":
        return {
          once: !instruction.repeat,
          startByLine: !(
            instruction.destinationTemporary === null &&
            positiveConstantDuration(instruction.duration, instruction.unit)
          ),
          outlive: instruction.persist,
          when: (line) => `from the timer on ${line}`,
          stop: "stop the timer",
        };
      case "playMedia":
        return {
          once: instruction.repeat.kind === "once" && instruction.destinationTemporary === null,
          startByLine: true,
          outlive: true,
          when: (line) => `from the media on ${line}`,
          stop: "stop the media",
        };
      case "showPermanentButton":
        return {
          once: true,
          startByLine: false,
          outlive: instruction.persist,
          when: (line) => `when the button on ${line} is pressed`,
          stop: "remove the button",
        };
    }
  }

  #goesBy(index: number, ...edges: readonly FlowEdge["kind"][]): boolean {
    return this.#flow.successors(index).some(({ edge }) => edges.includes(edge.kind));
  }

  #transferAt(index: number): TransferInstruction | undefined {
    const instruction = this.plan.instructions[index];
    return instruction !== undefined && "destination" in instruction ? instruction : undefined;
  }

  /** Whether the code goes elsewhere for good at `index`: by a `goto`, an `end` or an `exit`, not by a file call. */
  #leaves(index: number): boolean {
    const transfer = this.#transferAt(index);
    return transfer === undefined
      ? this.#goesBy(index, "goto", "end", "exit")
      : transfer.mode === "goto";
  }

  /** Whether the instruction at `index` calls a file, which runs with that call waiting. */
  #calls(index: number): boolean {
    return this.#transferAt(index)?.mode === "call";
  }

  /**
   * long-comment -- invariant: how long a block stays after its creation (V30 §27, §28)
   * The ways on which a block stays once an instruction created it, which it then may run at (see {@link #blockRuns}),
   * over the instructions, the hubs of computed targets, and one node, `ended`, for what follows an `end`. A
   * non-persistent timer or button belongs to the file entry that created it, which a `goto` or the entry's `end`
   * leaves (V30 §27, §28), so it stays on the ways on in that entry: past a file call to what follows it, which the
   * called file's `end` returns to, and from a function's return to what follows each call of it. A block that
   * outlives its file entry (`CreatedBlocks.outlive`) also stays on a `goto`, into the files of a computed `goto`,
   * and from an `end` to what follows each file call. A block returns to wherever it interrupted the code, and a
   * transfer in a block's frame (see {@link #blockFrames}) leaves the file that runs, not the entry the block belongs to,
   * so after such a place, in `unknown`, a block may stay anywhere. What outlives its file entry also stays on such a
   * transfer of another block, wherever one may start: by the node `elsewhere`, and one for each block that has some.
   */
  #staying(ways: ComputedWays): Staying {
    const count = this.plan.instructions.length;
    const { inBlocks } = this.#blockFrames(ways);
    const ended = count + ways.hubs.length;
    const elsewhere = ended + 1;
    // For each node, the ways on which every block stays, and those on which only one that outlives its file does.
    const all: number[][] = Array.from({ length: elsewhere + 1 }, () => []);
    const outliving: number[][] = Array.from({ length: elsewhere + 1 }, () => []);
    const calls: number[][] = Array.from({ length: elsewhere + 1 }, () => []);
    const resumes = new Map<number, number[]>();
    const unknown: number[] = [];
    const enders = new Map<number, number>();
    const leaving = new Map<number, number>();
    const leavingOf = (ender: number): number => {
      let node = leaving.get(ender);
      if (node === undefined) {
        node = all.push([]) - 1;
        outliving.push([]);
        calls.push([]);
        outliving[elsewhere]!.push(node);
        leaving.set(ender, node);
        enders.set(node, ender);
      }
      return node;
    };
    this.plan.instructions.forEach((instruction, index) => {
      if (callsFunction(instruction)) {
        const list = resumes.get(instruction.functionId) ?? [];
        list.push(instruction.returnInstruction);
        resumes.set(instruction.functionId, list);
      } else if (this.#calls(index)) outliving[ended]!.push(index + 1);
    });
    for (let index = 0; index < count; index += 1) {
      const call = this.#calls(index);
      if (this.#letsIn(index)) outliving[index]!.push(elsewhere);
      for (const { node, edge } of this.#ways(index)) {
        if (
          inBlocks[index] === 1 &&
          (edge === "goto" ||
            edge === "end" ||
            ((edge === "transfer" || edge === "computed") && !call))
        ) {
          unknown.push(index);
          const target = edge === "end" ? ended : (node ?? ways.targets.get(index)?.node);
          const { handler, id } = this.#flow.functionOf(index)!;
          // A button that outlives the file may be pressed again after its own block left it.
          const ender = handler === "timer" || handler === "media" ? id : SEVERAL_BLOCKS;
          if (target !== undefined) outliving[leavingOf(ender)]!.push(target);
          continue;
        }
        switch (edge) {
          case "transfer":
          case "computed":
            {
              const target = node ?? ways.targets.get(index)?.node;
              if (target !== undefined) (call ? calls : outliving)[index]!.push(target);
            }
            break;
          case "goto":
            outliving[index]!.push(node!);
            break;
          case "end":
            outliving[index]!.push(ended);
            break;
          case "exit":
            break;
          case "return": {
            const definition = this.#flow.functionOf(index);
            if (definition?.handler !== null && definition?.handler !== undefined)
              unknown.push(index);
            else
              for (const resume of resumes.get(definition?.id ?? -1) ?? [])
                all[index]!.push(resume);
            break;
          }
          default:
            if (node !== null) all[index]!.push(node);
        }
      }
    }
    ways.hubs.forEach((entries, hub) => outliving[count + hub]!.push(...entries));
    const nodeCount = all.length;
    const before = (lists: readonly number[][]): number[][] => {
      const result: number[][] = Array.from({ length: nodeCount }, () => []);
      lists.forEach((list, node) => {
        for (const next of list) result[next]!.push(node);
      });
      return result;
    };
    return {
      nodeCount,
      ended,
      enders,
      stays: all,
      outlives: outliving,
      calls,
      staysBefore: before(all),
      outlivesBefore: before(outliving),
      unknown,
    };
  }

  /**
   * Which blocks stay at each place (see {@link #staying}), as `Stay` lists them, with those created there, as a media
   * that is waited for may run its blocks then, and in a called file those that stay in the code that called it. Once
   * one stays where a block returns, every place has several.
   */
  #blocksStayingAt(ways: ComputedWays, stays: Staying): StayingBlocks {
    const { does } = this.#blockFrames(ways);
    const created = (index: number): Stay => {
      const blocks = this.#flow.handlersOf(index);
      if (blocks.length === 0) return NO_STAY;
      // The blocks of one point of a media come due together, as others do while a block waits.
      const every =
        (this.#blocksOf(index).startByLine ? 1 << STARTS_BY_LINE : 0) |
        (blocks.length > 1 ? 1 << LETS_IN : 0);
      return NO_STAY.map((_, what) =>
        blocks
          .filter((block) => ((every | does.get(block)!) & (1 << what)) !== 0)
          .reduce(joinBlocks, null),
      );
    };
    const seeds: (readonly [number, BlocksStaying])[] = [];
    this.plan.instructions.forEach((_, index) => {
      if (this.#reached[index] === 0) return;
      const blocks = created(index);
      if (blocks.every((block) => block === null)) return;
      const outlives = this.#blocksOf(index).outlive;
      const seed: BlocksStaying = outlives
        ? { ...NONE_STAYING, outliving: blocks }
        : { ...NONE_STAYING, kept: blocks };
      for (const next of stays.stays[index]!) seeds.push([next, seed]);
      if (outlives) for (const next of stays.outlives[index]!) seeds.push([next, seed]);
      for (const next of stays.calls[index]!) seeds.push([next, callersOf(seed)]);
    });
    const states = solveForward<BlocksStaying, string>(
      {
        nodeCount: stays.nodeCount,
        successors: (node) => [
          ...stays.stays[node]!.map((next) => ({ node: next, edge: "stays" })),
          ...stays.outlives[node]!.map((next) => ({ node: next, edge: "outlives" })),
          ...stays.calls[node]!.map((next) => ({ node: next, edge: "calls" })),
        ],
        join: (left, right) => ({
          kept: joinStays(left.kept, right.kept),
          outliving: joinStays(left.outliving, right.outliving),
          callers: joinStays(left.callers, right.callers),
        }),
        equals: (left, right) =>
          sameStays(left.kept, right.kept) &&
          sameStays(left.outliving, right.outliving) &&
          sameStays(left.callers, right.callers),
        transfer: (node, edge, state) => {
          if (edge === "stays") return state;
          if (edge === "calls") return callersOf(state);
          // Past a file's `end` its callers' blocks are in the code that called it.
          const callers = node === stays.ended ? NO_STAY : state.callers;
          return state.outliving === NO_STAY && callers === NO_STAY
            ? null
            : { kept: NO_STAY, outliving: state.outliving, callers };
        },
      },
      seeds,
    );
    const all = (index: number): Stay => {
      const state = states[index];
      return state === null || state === undefined
        ? NO_STAY
        : [state.kept, state.outliving, state.callers].reduce(joinStays);
    };
    // What a block left where it returns, which may stay at any place.
    const anywhere = stays.unknown
      .map(all)
      .reduce(joinStays, NO_STAY)
      .map((block) => (block === null ? null : SEVERAL_BLOCKS));
    // What stays at `index`, without `called` as far as no call waits there, which the blocks of a caller need.
    const at = (index: number, called = true): Stay => {
      const state = states[index];
      const here = called
        ? all(index)
        : joinStays(state?.kept ?? NO_STAY, state?.outliving ?? NO_STAY);
      return [created(index), anywhere].reduce(joinStays, here);
    };
    const waits = this.#planWaits();
    const start = (index: number): "any" | "created" | null => {
      if (waits.waitsAt(index)) return "any";
      if (!waits.mayStartBlockWithoutWaitingAt(index)) return null;
      const own = created(index);
      if (own[STARTS_BY_LINE] !== null) return own[LETS_IN] === null ? "created" : "any";
      return at(index)[STARTS_BY_LINE] === null ? null : "any";
    };
    const starting = (index: number, called = true): Stay =>
      start(index) === "created" ? created(index) : at(index, called);
    const count = this.plan.instructions.length;
    let ended: readonly (Behind | null)[] | undefined;
    const solveEnded = (): readonly (Behind | null)[] =>
      solveBackward<Behind, string>({
        nodeCount: count + ways.hubs.length,
        successors: (node) => [
          ...this.#computedSuccessors(ways, node, false),
          ...(node < count && start(node) !== null ? [{ node: null, edge: "start" }] : []),
        ],
        join: joinBehind,
        equals: sameBehind,
        transfer: (node, edge, state) => {
          if (edge === "start") return behind(starting(node), starting(node)[LETS_IN]!);
          if (state === null || !entersFile(edge) || node >= count || !this.#calls(node))
            return state;
          // What starts behind the block that ended the called file may end this one.
          return behind(at(node + 1), state.waiter);
        },
      });
    const endedBy = (index: number): Behind | null => {
      const states = (ended ??= solveEnded());
      return this.#computedSuccessors(ways, index, false)
        .filter(({ edge }) => entersFile(edge))
        .map(({ node }) => states[node] ?? null)
        .reduce(
          (left, right) =>
            left === null || right === null ? (left ?? right) : joinBehind(left, right),
          null,
        );
    };
    return {
      mayLeave: (index) => start(index) !== null && starting(index)[LEAVES] !== null,
      mayLeaveUncalled: (index) =>
        starting(index, false)[LEAVES] !== null &&
        (this.#calls(index) ? endedBy(index) !== null : start(index) !== null),
      start,
      endedBy,
    };
  }

  /**
   * What each block does in its frame, also in the functions it calls (`does`, the bits of a `Stay` by function), and
   * which instructions may run in one (`inBlocks`), where a transfer leaves the file that runs, not the entry that a
   * block it created belongs to. A `goto` counts as doing what the blocks of the code it leads to do to the file that
   * runs, as others come due behind those. Found once for `ways`.
   */
  #blockFrames(ways: ComputedWays): BlockFrames {
    const facts = this.#transfers?.ways === ways ? this.#transfers : undefined;
    if (facts?.frames !== undefined) return facts.frames;
    const count = this.plan.instructions.length;
    // The ways in a block's frame: into the functions it calls and past the files it calls.
    const frame = (index: number): { node: number | null; edge: string }[] =>
      this.#calls(index)
        ? this.#ways(index).filter(({ edge }) => edge === "resume")
        : this.#ways(index);
    const inBlocks = new Uint8Array(count);
    const work: number[] = [];
    const blocks = this.plan.functions.filter(({ handler }) => handler !== null);
    for (const { entryInstruction } of blocks) {
      inBlocks[entryInstruction] = 1;
      work.push(entryInstruction);
    }
    // A transfer ends the block's frame: what follows runs in the file it leads to, or the entry the block belongs to.
    for (let index = work.pop(); index !== undefined; index = work.pop())
      for (const { node, edge } of frame(index))
        if (node !== null && edge !== "transfer" && edge !== "goto" && inBlocks[node] === 0) {
          inBlocks[node] = 1;
          work.push(node);
        }
    // What each node does, and from it on also the files it calls and the blocks it creates: end the session (`LEAVES`),
    // `WAITS`, and in a block's frame what the block does then.
    const at = (node: number): number => {
      if (node >= count) return 0;
      const waits = this.#letsIn(node);
      const block = inBlocks[node] === 1;
      return (
        (this.#goesBy(node, "exit") ? 1 << LEAVES : 0) |
        (waits ? WAITS : 0) |
        (block && waits ? 1 << LETS_IN : 0) |
        (block && this.#goesBy(node, "end") ? 1 << ENDS_FILE : 0)
      );
    };
    const here = (bits: number): { node: null; edge: string }[] =>
      bits === 0 ? [] : [{ node: null, edge: "here" }];
    const comesTo = solveBackward<number, string>({
      nodeCount: count + ways.hubs.length,
      successors: (node) => [...this.#computedSuccessors(ways, node), ...here(at(node))],
      join: (left, right) => left | right,
      equals: (left, right) => left === right,
      transfer: (node, edge, state) => (edge === "here" ? at(node) : state),
    });
    // What the code does that a transfer leads to: all, where the compiler does not know it.
    const into = (index: number): number =>
      this.#ways(index)
        .filter(({ edge }) => entersFile(edge) || edge === "goto")
        .map(({ node }) => node ?? ways.targets.get(index)?.node)
        .reduce<number>((bits, node) => bits | (node === undefined ? -1 : (comesTo[node] ?? 0)), 0);
    const inFrame = (index: number): number => {
      if (this.#leaves(index))
        return (
          (1 << LEAVES) |
          (this.#goesBy(index, "goto") ? 1 << GOES_TO_LABEL : 0) |
          (this.#goesBy(index, "end") ? 1 << ENDS_FILE : 0) |
          (into(index) & ((1 << ENDS_FILE) | (1 << LETS_IN)))
        );
      const called = this.#calls(index) ? into(index) : 0;
      return (
        (called & (1 << LEAVES)) |
        (this.#letsIn(index) || (called & WAITS) !== 0 ? 1 << LETS_IN : 0)
      );
    };
    const from = solveBackward<number, string>({
      nodeCount: count,
      successors: (index) => [
        ...(this.#leaves(index) ? [] : frame(index)),
        ...here(inBlocks[index] === 1 ? inFrame(index) : 0),
      ],
      join: (left, right) => left | right,
      equals: (left, right) => left === right,
      transfer: (index, edge, state) => (edge === "here" ? inFrame(index) : state),
    });
    const does = new Map(
      blocks.map(({ id, entryInstruction }) => [id, from[entryInstruction] ?? 0]),
    );
    const frames = { does, inBlocks };
    if (facts !== undefined) facts.frames = frames;
    return frames;
  }

  /**
   * The `end`s, one or more, that code which every way reaches with no call waiting certainly goes on to, as the `goto`
   * in `if pick { call "scene.tease" } else { goto "scene.tease" }`: whenever that code runs, the run fails at one. Each
   * maps to the way that its message names: such a `goto`, else the way by which that code runs; the earliest of them.
   * Code before a place where a block may leave it (`StayingBlocks.mayLeaveUncalled`) goes on to no `end` for certain.
   */
  #provenEnds(
    states: readonly (CallsWaiting | null)[],
    ways: ComputedWays,
  ): ReadonlyMap<number, number> {
    const proven = new Map<number, number>();
    const endings = this.#endings(ways, this.#blocksStaying(ways).staying.mayLeaveUncalled);
    const seeds: (readonly [number, number])[] = [];
    endings.forEach((ending, index) => {
      const state = states[index];
      if (
        ending === null ||
        ending.leaves ||
        ending.returns ||
        ending.end === null ||
        state === null ||
        state === undefined ||
        !withoutCall(state)
      )
        return;
      seeds.push([index, this.#transferAt(index)?.mode === "goto" ? index : state.none!]);
    });
    if (seeds.length === 0) return proven;
    // From that code along the ways it goes on, as `#endings` follows them, to the ends it may reach.
    const count = this.plan.instructions.length;
    const reached = solveForward<number, string>(
      {
        nodeCount: count + ways.hubs.length,
        successors: (node) => {
          if (node >= count)
            return ways.hubs[node - count]!.map((entry) => ({ node: entry, edge: "hub" }));
          const instruction = this.plan.instructions[node];
          const out: { node: number; edge: string }[] = [];
          for (const { node: next, edge } of this.#ways(node)) {
            if (edge !== "resume" && this.#calls(node)) continue;
            if (edge === "resume" && callsFunction(instruction)) {
              const entry = this.#flow.functionById(instruction.functionId)?.entryInstruction;
              if (entry !== undefined && endings[entry]?.returns !== true) continue;
            }
            const target = next ?? ways.targets.get(node)?.node;
            if (
              target !== undefined &&
              (next !== null || ways.targets.get(node)?.edge === "transfer")
            )
              out.push({ node: target, edge });
          }
          return out;
        },
        join: (left, right) =>
          left === SESSION_START ? right : right === SESSION_START ? left : Math.min(left, right),
        equals: (left, right) => left === right,
        transfer: (_, __, state) => state,
      },
      seeds,
    );
    this.plan.instructions.forEach((_, index) => {
      const way = reached[index];
      if (way !== null && way !== undefined && this.#goesBy(index, "end")) proven.set(index, way);
    });
    return proven;
  }

  /**
   * How the code from each instruction on can stop (see {@link Ending}), by the ways of {@link #ways}: a `goto` of a
   * file goes on in it, a file `call` comes back unless the called file may leave, and a function call goes on after the
   * call where the function may return. A block an instruction creates is no way on, but one that may leave the code it
   * interrupts may run where `interrupted` tells.
   */
  #endings(ways: ComputedWays, interrupted: (index: number) => boolean): (Ending | null)[] {
    const count = this.plan.instructions.length;
    const returning = this.#returningFunctions();
    return solveBackward<Ending, string>({
      nodeCount: count + ways.hubs.length,
      successors: (index) => {
        if (index >= count)
          return ways.hubs[index - count]!.map((entry) => ({ node: entry, edge: "hub" }));
        const out: { node: number | null; edge: string }[] = this.#ways(index).map(
          ({ node, edge }) => {
            if (node !== null || edge === "end" || edge === "return") return { node, edge };
            const target = ways.targets.get(index);
            return target?.edge === "transfer" ? target : { node: null, edge: "leaves" };
          },
        );
        if (interrupted(index)) out.push({ node: null, edge: "leaves" });
        return out;
      },
      join: joinEndings,
      equals: sameEndings,
      transfer: (index, edge, state) => {
        switch (edge) {
          case "end":
            return { end: index, leaves: false, returns: false };
          case "return":
            return RETURNS;
          case "leaves":
            return LEAVING;
          // Into a function: what it does, where its return goes on after the call.
          case "call":
            return state?.returns === true ? { ...state, returns: false } : state;
          case "resume": {
            const instruction = this.plan.instructions[index];
            return !callsFunction(instruction) || returning.has(instruction.functionId)
              ? state
              : null;
          }
          case "transfer":
            // The called file's `end` comes back after the call.
            return !this.#calls(index) ? state : state?.leaves === true ? LEAVING : null;
          default:
            return state;
        }
      },
    });
  }

  /**
   * The ways on from `node` in the graph of `ways`: its own, from a computed target into its file or hub, and from a hub;
   * with `handlers`, also into the blocks that an instruction creates.
   */
  #computedSuccessors(
    ways: ComputedWays,
    node: number,
    handlers = true,
  ): { node: number; edge: string }[] {
    const count = this.plan.instructions.length;
    if (node >= count)
      return ways.hubs[node - count]!.map((entry) => ({ node: entry, edge: "hub" }));
    const out: { node: number; edge: string }[] = handlers
      ? this.#successors(node)
      : this.#ways(node).flatMap(({ node: next, edge }) =>
          next === null ? [] : [{ node: next, edge }],
        );
    const computed = ways.targets.get(node);
    if (computed !== undefined) out.push(computed);
    return out;
  }

  /** The ways of the computed targets `targets` (see {@link #computedWays}), found once. */
  #waysOf(targets: ReadonlyMap<number, ComputedTarget>): ComputedWays {
    if (this.#transfers?.targets !== targets)
      this.#transfers = { targets, ways: this.#computedWays(targets) };
    return this.#transfers.ways;
  }

  /**
   * What a session, which starts at the top of `main.tease`, reaches: the instructions, then the hubs of `ways`. A
   * statement that ADR 0021 rule 1.11 says cannot run leads nowhere, nor does an instruction of `stops`.
   * {@link #reached} starts at every file's top.
   */
  #session(ways: ComputedWays, stops: Iterable<number> = []): readonly (true | null)[] {
    const parked = new Set([...this.parkedStarts(), ...stops]);
    return solveForward<true, string>(
      {
        nodeCount: this.plan.instructions.length + ways.hubs.length,
        successors: (node) => (parked.has(node) ? [] : this.#computedSuccessors(ways, node)),
        join: () => true,
        equals: () => true,
        transfer: () => true,
      },
      [[this.plan.files[0]!.startInstruction, true]],
    );
  }

  /** The first instruction of each statement that ADR 0021 rule 1.11 says cannot run. */
  public parkedStarts(): Set<number> {
    const parked = new Set<number>();
    for (const [statement, range] of this.trace.statements)
      if (
        range.start < range.end &&
        this.ways.cannotRun(this.#flow.fileOf(range.start), statement.span)
      )
        parked.add(range.start);
    return parked;
  }

  /**
   * Where blocks stay (see {@link #staying}), and which of them stay at each place (see {@link #blocksStayingAt}). Found
   * once for `ways`.
   */
  #blocksStaying(ways: ComputedWays): { readonly stays: Staying; readonly staying: StayingBlocks } {
    const facts = this.#transfers?.ways === ways ? this.#transfers : undefined;
    const stays = facts?.stays ?? this.#staying(ways);
    const staying = facts?.staying ?? this.#blocksStayingAt(ways, stays);
    if (facts !== undefined) {
      facts.stays = stays;
      facts.staying = staying;
    }
    return { stays, staying };
  }

  #planWaits(): PlanWaits {
    return (this.#waits ??= planWaits(this.plan));
  }

  /** Whether a block may come due while the code is at the instruction, and start there or once a block that runs returns. */
  #letsIn(index: number): boolean {
    const waits = this.#planWaits();
    return waits.waitsAt(index) || waits.mayStartBlockWithoutWaitingAt(index);
  }

  /**
   * The functions that may return to their caller: those where a way from their start reaches a `return` or the end of
   * the body, on which a call of another function goes on only where that one may return, and a file call goes on
   * unless it is one of `stops`, which never go on. A transfer of the session does not return.
   */
  #returningFunctions(stops?: ReadonlySet<number>): ReadonlySet<number> {
    if (stops === undefined && this.#returning !== undefined) return this.#returning;
    const returning = new Set<number>();
    // The places after the calls of each function that does not return so far, which go on once it may.
    const after = new Map<number, number[]>();
    const reached = new Uint8Array(this.plan.instructions.length);
    const work: number[] = [];
    const reach = (index: number): void => {
      if (reached[index] === 1) return;
      reached[index] = 1;
      work.push(index);
    };
    for (const definition of this.plan.functions) reach(definition.entryInstruction);
    for (let index = work.pop(); index !== undefined; index = work.pop()) {
      const instruction = this.plan.instructions[index]!;
      if (stops?.has(index) === true) continue;
      for (const { node, edge } of this.#ways(index))
        if (edge === "return") {
          const definition = this.#flow.functionOf(index);
          if (definition === null || returning.has(definition.id)) continue;
          returning.add(definition.id);
          for (const next of after.get(definition.id) ?? []) reach(next);
        } else if (edge === "resume" && callsFunction(instruction)) {
          if (returning.has(instruction.functionId)) reach(node!);
          else {
            const list = after.get(instruction.functionId) ?? [];
            list.push(node!);
            after.set(instruction.functionId, list);
          }
        } else if (
          node !== null &&
          edge !== "call" &&
          edge !== "transfer" &&
          edge !== "computed" &&
          edge !== "goto"
        )
          reach(node);
    }
    if (stops === undefined) this.#returning = returning;
    return returning;
  }

  /**
   * The file call that the code from each instruction on certainly makes in the file that runs it (`Ending.end` here):
   * one of `certain`, before the code leaves that file by an `end`, `exit`, or `goto`, or returns from its function.
   * Calls go on as in {@link #endings}; a block that may leave the code it interrupts may run where it waits.
   */
  #certainCalls(
    certain: ReadonlySet<number>,
    targets: () => ReadonlyMap<number, ComputedTarget>,
  ): (Ending | null)[] {
    const ways = this.#waysOf(targets());
    const interrupted = this.#blocksStaying(ways).staying.mayLeave;
    const endings = this.#endings(ways, interrupted);
    const returning = this.#returningFunctions(certain);
    return solveBackward<Ending, string>({
      nodeCount: this.plan.instructions.length,
      successors: (index) => {
        if (certain.has(index)) return [{ node: null, edge: "calls" }];
        if (this.#leaves(index)) return [{ node: null, edge: "leaves" }];
        const calls = this.#calls(index);
        const out: { node: number | null; edge: string }[] = [];
        for (const way of this.#ways(index)) {
          if (!calls || way.edge === "resume") out.push(way);
          // The called file comes back unless it may leave.
          else if (
            way.node === null
              ? ways.targets.get(index)?.edge !== "transfer" ||
                endings[ways.targets.get(index)!.node]?.leaves !== false
              : endings[way.node]?.leaves === true
          )
            out.push({ node: null, edge: "leaves" });
        }
        if (interrupted(index)) out.push({ node: null, edge: "leaves" });
        return out;
      },
      join: joinEndings,
      equals: sameEndings,
      transfer: (index, edge, state) => {
        switch (edge) {
          case "calls":
            return { end: index, leaves: false, returns: false };
          case "return":
            return RETURNS;
          case "leaves":
            return LEAVING;
          case "call":
            return state?.returns === true ? { ...state, returns: false } : state;
          case "resume": {
            const instruction = this.plan.instructions[index];
            return !callsFunction(instruction) || returning.has(instruction.functionId)
              ? state
              : null;
          }
          default:
            return state;
        }
      },
    });
  }

  /**
   * The way of each computed target for the checks of waiting calls and of the files that start (see
   * {@link pendingCallDiagnostics}, {@link unstartedFileWarnings}). A `script(...)` of a path written out names its file,
   * which the checks follow like a file target. Any other target leads to a node of its own after the instructions, a
   * hub, with a way into each file that `targets` gives it, any file without one. The checks follow a target that may
   * start each of its files like a glob, by a `transfer` way, and any other by a `computed` way, which they cannot
   * follow: they do not read the tests that decide which file it names, nor whether it names an existing one, so an
   * error there could reject code that cannot fail. Targets that may start the same files share one hub, by the list of
   * files that `targets` shares, so the ways grow with the files, not with the targets times the files.
   */
  #computedWays(computed: ReadonlyMap<number, ComputedTarget>): ComputedWays {
    const count = this.plan.instructions.length;
    const files = new Map(this.plan.files.map((file, index) => [file.path, index]));
    const targets = new Map<number, { readonly node: number; readonly edge: string }>();
    const hubs: (readonly number[])[] = [];
    // By whether the target may start each file, then by its list of files, `null` for every file.
    const hubOf = [
      new Map<readonly number[] | null, number>(),
      new Map<readonly number[] | null, number>(),
    ] as const;
    const hub = ({ files: picked, certain }: ComputedTarget): number => {
      const known = hubOf[certain ? 1 : 0];
      let node = known.get(picked);
      if (node === undefined) {
        node = count + hubs.length;
        hubs.push(
          (picked ?? this.plan.files.map((_, file) => file)).map(
            (file) => this.plan.files[file]!.entryInstruction,
          ),
        );
        known.set(picked, node);
      }
      return node;
    };
    this.plan.instructions.forEach((instruction, index) => {
      if (!("destination" in instruction) || !("value" in instruction.destination)) return;
      const path = writtenPath(instruction.destination.value);
      if (path !== undefined) {
        const file = typeof path === "string" ? files.get(path) : undefined;
        if (file !== undefined)
          targets.set(index, { node: this.plan.files[file]!.entryInstruction, edge: "transfer" });
        return;
      }
      const target = computed.get(index) ?? ANY_TARGET;
      targets.set(index, { node: hub(target), edge: target.certain ? "transfer" : "computed" });
    });
    return { targets, hubs };
  }

  /**
   * A `goto` to a file of declarations only ends nowhere, so it fails (V30 §29). The name pass reports one whose
   * `script(...)` names its file in text written out, and a tagged pick never picks such a file. For any other computed
   * target, the files that `targets` gives it decide, any file without one: a `goto` whose every such file runs nothing
   * is an error (TSV057, for one file with the name pass's text), and one that may lead to such a file is a warning
   * (TSV074), which the runtime checks (TSR069). Like the name pass, this also reports a `goto` that never runs.
   */
  public computedGotoDiagnostics(
    targets: () => ReadonlyMap<number, ComputedTarget>,
  ): Diagnostic[][] {
    const diagnostics = this.plan.files.map((): Diagnostic[] => []);
    // By the list of files, which targets share: a file of declarations only among them, and whether all are.
    const found = new Map<
      readonly number[] | null,
      { readonly file: number | undefined; readonly all: boolean }
    >();
    this.plan.instructions.forEach((instruction, index) => {
      if (
        !("destination" in instruction) ||
        instruction.mode !== "goto" ||
        !("value" in instruction.destination)
      )
        return;
      const value = instruction.destination.value;
      if (value.kind === "tagQuery" || writtenPath(value) !== undefined) return;
      const files = (targets().get(index) ?? ANY_TARGET).files;
      let empty = found.get(files);
      if (empty === undefined) {
        const candidates = files ?? [...this.plan.files.keys()];
        const nothing = candidates.filter((file) => runsNothing(this.plan, file));
        empty = {
          file: nothing[0],
          all: files !== null && nothing.length > 0 && nothing.length === candidates.length,
        };
        found.set(files, empty);
      }
      if (empty.file === undefined) return;
      const path = this.plan.files[empty.file]!.path;
      const span = planLocationToSourceSpan(value.span);
      diagnostics[this.#flow.fileOf(index)]!.push(
        empty.all
          ? createDiagnostic(
              DiagnosticSeverity.Error,
              "TSV057",
              files!.length === 1
                ? declarationsOnlyMessage(path)
                : `Every file that this 'goto' can lead to, such as '${path}', holds declarations only and runs nothing, so going there would end nowhere. Make the 'goto' lead to a file that runs something.`,
              span,
            )
          : createDiagnostic(
              DiagnosticSeverity.Warning,
              "TSV074",
              `The file of this 'goto' is known only when it runs, so the compiler cannot tell whether it is '${path}', which holds declarations only and runs nothing. If it is, the 'goto' fails. If it can be, make sure the 'goto' leads to a file that runs something.`,
              span,
            ),
      );
    });
    return diagnostics;
  }

  /**
   * long-comment -- invariant: where a call of a running file is certain, and where only the run decides
   * A `call` starts another file, so a call that can start the running file is an error (TSV072, V30 §29). A file's own
   * code, its top level and the functions that not only blocks call, runs in that file, so a call there that can start
   * the file is an error, also where nothing runs it. A global function runs in every
   * file whose code calls it where it can run, also through other global functions, but whether its call runs while
   * such a file runs depends on the run: on its tests and defaults, and on the blocks that may end a wait first. It is an
   * error only where a file's own code that can run calls a global function from which every way certainly makes that
   * call, of that file alone (see {@link #certainCalls}). Else only the run decides, as it does for a tagged pick or
   * reference that the compiler cannot decide, and for code that a timer, media, or button block runs, which runs later,
   * while the file that started it or a file it called runs, or after it. A call that may start a file its code runs in
   * then is a warning (TSV073), and the runtime checks every call (TSR069). `calls` holds each call by its transfer
   * instruction, and `targets` where computed targets may lead.
   */
  public runningFileDiagnostics(
    calls: ReadonlyMap<number, FileCall>,
    targets: () => ReadonlyMap<number, ComputedTarget>,
  ): Diagnostic[][] {
    const diagnostics = this.plan.files.map((): Diagnostic[] => []);
    if (calls.size === 0) return diagnostics;
    // A function or block by its id, a file's top level by `-1 - file`.
    const region = (index: number): number =>
      this.#flow.functionOf(index)?.id ?? -1 - this.#flow.fileOf(index);
    const callees = new Map<number, number[]>();
    // The files each region may run in, and an instruction that starts a block from which it runs later. A pair is
    // found once, then passed on to the functions the region calls: a file as itself, a block's start as `-1 - start`.
    const running = new Map<number, Set<number>>();
    const later = new Map<number, number>();
    // Every call of a function by its region, also one that cannot run.
    const written = new Map<number, number[]>();
    const work: (readonly [number, number])[] = [];
    const runs = (node: number, file: number): void => {
      const files = running.get(node) ?? new Set<number>();
      if (files.has(file)) return;
      files.add(file);
      running.set(node, files);
      work.push([node, file]);
    };
    const runsLater = (node: number, start: number): void => {
      if (later.has(node)) return;
      later.set(node, start);
      work.push([node, -1 - start]);
    };
    const add = (calls: Map<number, number[]>, caller: number, callee: number): void => {
      const list = calls.get(caller);
      if (list === undefined) calls.set(caller, [callee]);
      else list.push(callee);
    };
    this.plan.instructions.forEach((instruction, index) => {
      const calls = callsFunction(instruction);
      if (calls) add(written, region(index), instruction.functionId);
      if (this.#reached[index] === 0) return;
      if (calls) add(callees, region(index), instruction.functionId);
      for (const handler of this.#flow.handlersOf(index)) runsLater(handler, index);
    });
    // The blocks, and the functions they call: a block may run once its file has ended, and may be switched off.
    const inBlocks = new Set<number>();
    for (const { id, handler } of this.plan.functions) if (handler !== null) inBlocks.add(id);
    for (const node of inBlocks) for (const callee of written.get(node) ?? []) inBlocks.add(callee);
    this.plan.files.forEach((_, file) => runs(-1 - file, file));
    for (let pair = work.pop(); pair !== undefined; pair = work.pop()) {
      const [node, fact] = pair;
      for (const callee of callees.get(node) ?? [])
        if (fact >= 0) runs(callee, fact);
        else runsLater(callee, -1 - fact);
    }
    // The calls of a global function that every way through a file that runs certainly makes, which start that file.
    let always: ReadonlySet<number> | undefined;
    const alwaysMade = (): ReadonlySet<number> => {
      const certain = new Set<number>();
      for (const [index, call] of calls)
        if (call.files?.length === 1 && call.starts(call.files[0]!) === true) certain.add(index);
      const reaches = this.#certainCalls(certain, targets);
      const found = new Set<number>();
      this.plan.files.forEach(({ entryInstruction }, file) => {
        const reach = reaches[entryInstruction];
        if (
          this.#reached[entryInstruction] === 1 &&
          reach !== null &&
          reach !== undefined &&
          !reach.leaves &&
          !reach.returns &&
          reach.end !== null &&
          reach.end !== SEVERAL &&
          calls.get(reach.end)?.files?.[0] === file
        )
          found.add(reach.end);
      });
      return found;
    };
    for (const [index, call] of calls) {
      const node = region(index);
      const definition = this.#flow.functionOf(index);
      const global =
        definition?.global === true && definition.handler === null ? definition.name : null;
      const start = later.get(node);
      const known = running.get(node);
      // A function of the file that no code which can run calls, nor a block, is still the file's own code. No value has
      // reached it, so only a file that the source names is certain.
      const own = known === undefined && call.written && global === null && !inBlocks.has(node);
      const files = known ?? new Set(own ? [this.#flow.fileOf(index)] : []);
      let certain: number | undefined;
      let made = false;
      let guarded: number | undefined;
      let possible: number | undefined;
      for (const file of call.files ?? [...files].sort((left, right) => left - right)) {
        if (!files.has(file)) continue;
        const starts = call.starts(file);
        if (starts === true && global === null) {
          certain = file;
          break;
        }
        // The one file it starts, which runs this call on every way through it.
        if (starts === true && (always ??= alwaysMade()).has(index)) {
          certain = file;
          made = true;
          break;
        }
        // In a global function, which is the only code with a certain target left here.
        if (starts === true) guarded ??= file;
        else if (starts === null && known !== undefined) possible ??= file;
      }
      if (
        certain === undefined &&
        guarded === undefined &&
        possible === undefined &&
        start === undefined
      )
        continue;
      const file = this.#flow.fileOf(index);
      const path = (target: number): string => this.plan.files[target]!.path;
      diagnostics[file]!.push(
        certain !== undefined
          ? createDiagnostic(
              DiagnosticSeverity.Error,
              "TSV072",
              made
                ? `This call starts '${path(certain)}', which is already running, because '${path(certain)}' always runs global function '${global!}' up to this call. ${calledFileFix(path(certain), call.form, global)}`
                : calledFileMessage(path(certain), call.form),
              call.span,
            )
          : createDiagnostic(
              DiagnosticSeverity.Warning,
              "TSV073",
              guarded !== undefined
                ? guardedCallMessage(path(guarded), call.form, global!)
                : possible !== undefined
                  ? pickedFileMessage(path(possible), call.form, global)
                  : laterCallMessage(
                      this.#blockAt(start!, file),
                      call.form === "path" && call.files?.length === 1
                        ? path(call.files[0]!)
                        : null,
                    ),
              call.span,
            ),
      );
    }
    return diagnostics;
  }

  /** Where the instruction at `index` stands, as seen from the file `from`: `line 3` or `line 3 of main.tease`. */
  #where(index: number, from: number): string {
    const file = this.#flow.fileOf(index);
    const line = `line ${this.plan.instructions[index]!.span.sl + 1}`;
    return file === from ? line : `${line} of '${this.plan.files[file]!.path}'`;
  }

  /**
   * The block that the instruction at `index` starts, as seen from the file `from`: when it runs, as in "from the timer
   * on line 3", and how to stop it.
   */
  #blockAt(index: number, from: number): { readonly when: string; readonly stop: string } {
    const { when, stop } = this.#blocksOf(index);
    return { when: when(this.#where(index, from)), stop };
  }

  /**
   * The code of a file that no `goto` or `call` which can run from `main.tease` starts never runs (TSV065, #595), on
   * its first statement that runs where it stands; a file of declarations only gets none. A file the host could not
   * load is not in the plan: `referencesRun` tells whether a computed target other than a tagged pick or a `script(...)`
   * of a path written out can run, which may start it.
   */
  public unstartedFileWarnings(
    targets: () => ReadonlyMap<number, ComputedTarget>,
    unreadable: boolean,
  ): { readonly files: Diagnostic[][]; readonly referencesRun: boolean } {
    const diagnostics = this.plan.files.map((): Diagnostic[] => []);
    if (this.plan.files.length < 2 && !unreadable)
      return { files: diagnostics, referencesRun: false };
    const count = this.plan.instructions.length;
    const computed = targets();
    const ways = this.#waysOf(computed);
    const states = this.#session(ways);
    this.plan.files.forEach((file, index) => {
      if (states[file.entryInstruction] !== null || runsNothing(this.plan, index)) return;
      // A start value stands in its file but runs at the start of the session, with those of `main.tease`.
      const first = this.programs[index]!.statements.find((statement) => {
        const range = this.trace.statements.get(statement);
        return (
          range !== undefined &&
          range.start < range.end &&
          range.start >= file.entryInstruction &&
          range.end <= file.rootEndInstruction
        );
      });
      if (first === undefined) return;
      diagnostics[index]!.push(
        createDiagnostic(
          DiagnosticSeverity.Warning,
          "TSV065",
          `${unstartedFileSentence(file.path)} Remove the file, or start the file with a 'goto' or 'call'.`,
          first.span,
        ),
      );
    });
    // A reference other than a `script(...)` of a path written out leads through a hub.
    let referencesRun = false;
    for (const [index, way] of ways.targets)
      if (way.node >= count && computed.get(index)?.tagged !== true && states[index] !== null)
        referencesRun = true;
    return { files: diagnostics, referencesRun };
  }

  /**
   * Whether a session can reach an `exit`, which the project needs (TSV053, ADR 0022 §4.1). A call that cannot run, as in
   * an operand that a comparison skips, leads nowhere here. {@link unstartedFileWarnings} follows it, so that it takes no
   * file that the host could not load for unused.
   */
  public reachesExit(targets: () => ReadonlyMap<number, ComputedTarget>): boolean {
    const calls = new Set<number>();
    this.plan.instructions.forEach((instruction, index) => {
      if (
        callsFunction(instruction) &&
        this.ways.cannotRun(this.#flow.fileOf(index), instruction.span)
      )
        calls.add(index);
    });
    const session = this.#session(this.#waysOf(targets()), calls);
    for (const [statement, { start }] of this.trace.statements)
      if (
        statement.kind === "exitStatement" &&
        session[start] === true &&
        !this.ways.cannotRun(this.#flow.fileOf(start), statement.span)
      )
        return true;
    return false;
  }

  /**
   * The warnings of each file, in source order: the loops with no way out (TSV058), and each run of statements that
   * never run, on its first statement (TSV065, or TSV066 for an `exit`). `constantTests` holds where each file's TSV046
   * warnings stand, which may already report why a branch never runs, and `started` whether something starts the
   * file, which otherwise has a warning that its top level never runs (see {@link unstartedFileWarnings}).
   */
  public warnings(
    constantTests: readonly (readonly SourceSpan[])[],
    started: (file: number) => boolean,
  ): Diagnostic[][] {
    const { diagnostics, closed } = closedLoops(
      this.programs,
      (statement) => this.#runs(statement),
      this.ways,
    );
    // (a statement rule 1.11's list says cannot run never runs for this warning, also where the plan's ways reach it)
    const runs =
      (file: number) =>
      (statement: Statement): boolean | null => {
        const own = this.#runs(statement);
        return own === true && this.ways.cannotRun(file, statement.span) ? false : own;
      };
    this.programs.forEach((program, file) =>
      new UnreachableCode(
        runs(file),
        (statements) => this.#regionRuns(statements),
        closed,
        [...(constantTests[file] ?? [])].sort(
          (left, right) => left.start.offset - right.start.offset,
        ),
        started(file),
        diagnostics[file]!,
      ).report(program),
    );
    for (const list of diagnostics)
      list.sort((left, right) => left.span.start.offset - right.span.start.offset);
    return diagnostics;
  }

  /**
   * Whether the function or block whose statements are `statements` runs: a call or creation that can run reaches it.
   * `null` when none of them has instructions.
   */
  #regionRuns(statements: readonly Statement[]): boolean | null {
    for (const statement of statements) {
      const range = this.trace.statements.get(statement);
      if (range === undefined || range.start === range.end) continue;
      const definition = this.#flow.functionOf(range.start);
      return definition === null || this.#reached[definition.entryInstruction] === 1;
    }
    return null;
  }
}

interface CreatedBlocks {
  /**
   * Whether one copy of a block at a time comes from one run of the instruction: a button takes no click while its
   * block waits to run or runs, and a script that keeps the handle of a media could seek it back.
   */
  readonly once: boolean;
  /**
   * Whether a line may make them due without a wait (ADR 0016, "Where other code runs"): a seek or `stopAudio` a
   * media's, a timer's handle or a length of zero its own.
   */
  readonly startByLine: boolean;
  /** Whether they may run after the file entry that created them ended. */
  readonly outlive: boolean;
  /** When they run, for the instruction at `line`, as in "from the timer on line 3". */
  readonly when: (line: string) => string;
  readonly stop: string;
}

/**
 * Whether a way reaches code with no file call waiting: `none` names one by the `goto` that started the running file
 * without a call, or `SESSION_START`, and `hidden` one by the computed `goto`, or the instruction that creates a block,
 * that may have done so. Both `null`: every way there has a call waiting. The first way found names each. `waiting`:
 * whether a way reaches the code with a call waiting.
 */
interface Calls {
  readonly none: number | null;
  readonly hidden: number | null;
  readonly waiting: boolean;
}

/**
 * The calls that wait where code runs (see `Calls`), below the file that runs and, `owner`, below the file entry that the
 * code belongs to: the one that runs, or for a timer, media, or button block's code the entry that the block belongs
 * to, which a block it creates belongs to too and its `goto` to a label goes on in (V30 §29).
 */
interface CallsWaiting extends Calls {
  readonly kind: "calls";
  readonly owner: Calls;
}

function joinCalls(left: Calls, right: Calls): Calls {
  return {
    none: left.none ?? right.none,
    hidden: left.hidden ?? right.hidden,
    waiting: left.waiting || right.waiting,
  };
}

function sameCalls(left: Calls, right: Calls): boolean {
  return left.none === right.none && left.hidden === right.hidden && left.waiting === right.waiting;
}

/**
 * Where the blocks that an instruction creates start once they stay, as far as an `end` needs (see
 * `Reachability.#blockRuns`): whether such a place may have no call waiting, `unsafe`, and behind which blocks one may
 * start that has none, after the file call whose file those end.
 */
interface BlockRuns {
  readonly kind: "runs";
  readonly unsafe: boolean;
  readonly behind: Behind;
}

/**
 * For a block where an instruction creates it: the calls that wait below the file entry it belongs to where the
 * instruction runs, `null` until it does, and where the block starts then.
 */
interface BlockGate {
  readonly kind: "gate";
  readonly owner: Calls | null;
  readonly run: BlockRuns | null;
}

/** The facts of the analysis of `Reachability.#blockRuns`, by its nodes. */
type BlockState = CallsWaiting | BlockRuns | BlockGate;

function joinBlockStates(left: BlockState, right: BlockState): BlockState {
  if (left.kind === "calls" && right.kind === "calls")
    return { kind: "calls", ...joinCalls(left, right), owner: joinCalls(left.owner, right.owner) };
  if (left.kind === "runs" && right.kind === "runs") return joinRuns(left, right);
  if (left.kind === "gate" && right.kind === "gate")
    return {
      kind: "gate",
      owner:
        left.owner === null
          ? right.owner
          : right.owner === null
            ? left.owner
            : joinCalls(left.owner, right.owner),
      run:
        left.run === null
          ? right.run
          : right.run === null
            ? left.run
            : joinRuns(left.run, right.run),
    };
  throw new Error("A node of the block analysis has states of two kinds.");
}

function joinRuns(left: BlockRuns, right: BlockRuns): BlockRuns {
  return {
    kind: "runs",
    unsafe: left.unsafe || right.unsafe,
    behind: joinBehind(left.behind, right.behind),
  };
}

function sameBlockStates(left: BlockState, right: BlockState): boolean {
  switch (left.kind) {
    case "calls":
      return right.kind === "calls" && sameCalls(left, right) && sameCalls(left.owner, right.owner);
    case "runs":
      return (
        right.kind === "runs" &&
        left.unsafe === right.unsafe &&
        sameBehind(left.behind, right.behind)
      );
    case "gate":
      return (
        right.kind === "gate" &&
        (left.owner === null || right.owner === null
          ? left.owner === right.owner
          : sameCalls(left.owner, right.owner)) &&
        (left.run === null || right.run === null
          ? left.run === right.run
          : sameBlockStates(left.run, right.run))
      );
  }
}

/** What a block may do, as places in a `Stay` and as bits: leave the code it interrupts, */
const LEAVES = 0;
/** among that end the file that runs, */
const ENDS_FILE = 1;
/** or go to a label; */
const GOES_TO_LABEL = 2;
/** let others come due while it runs, which then stand behind it; */
const LETS_IN = 3;
/** and start by a line without a wait (`CreatedBlocks.startByLine`). */
const STARTS_BY_LINE = 4;

/** Which of the blocks that stay at a place may do each thing: one, `SEVERAL_BLOCKS`, or `null` for none. */
type Stay = readonly (number | null)[];

/** More than one block, or more than one copy of a block. */
const SEVERAL_BLOCKS = -1;
const NO_STAY: Stay = Array.from({ length: STARTS_BY_LINE + 1 }, () => null);

function joinBlocks(left: number | null, right: number | null): number | null {
  return left === null ? right : right === null || left === right ? left : SEVERAL_BLOCKS;
}

function joinStays(left: Stay, right: Stay): Stay {
  if (left === NO_STAY) return right;
  if (right === NO_STAY) return left;
  return left.map((block, what) => joinBlocks(block, right[what]!));
}

function sameStays(left: Stay, right: Stay): boolean {
  return left === right || left.every((block, what) => block === right[what]);
}

/**
 * The blocks that stay at a place: those that belong to a file entry, `kept`, those that outlive it, and in a called file
 * those that stay in the code that called it, `callers`, below which a call waits.
 */
interface BlocksStaying {
  readonly kept: Stay;
  readonly outliving: Stay;
  readonly callers: Stay;
}

const NONE_STAYING: BlocksStaying = { kept: NO_STAY, outliving: NO_STAY, callers: NO_STAY };

/** What stays in a file that is called where `staying` does: a `goto` to a label of the caller ends that file (V30 §29). */
function callersOf({ kept, outliving, callers }: BlocksStaying): BlocksStaying {
  const all = [kept, outliving, callers].reduce(joinStays);
  const ends = all.map((block, what) =>
    what === ENDS_FILE ? joinBlocks(block, all[GOES_TO_LABEL]!) : block,
  );
  return { ...NONE_STAYING, callers: all === NO_STAY ? NO_STAY : ends };
}

/** The ways into a file: one named, or one that a computed target picks. */
const entersFile = (edge: string): boolean => edge === "transfer" || edge === "computed";

/**
 * What a block may start behind where a file ended: the block that ended it, `ender`, and one that waited, `waiter`, as
 * others come due only while a block waits. Both as in a `Stay`, and both `null` for nothing.
 */
interface Behind {
  readonly ender: number | null;
  readonly waiter: number | null;
}

const NOTHING: Behind = { ender: null, waiter: null };

const behind = (stay: Stay, waiter: number | null): Behind =>
  waiter === null || stay[ENDS_FILE] === null ? NOTHING : { ender: stay[ENDS_FILE]!, waiter };

function joinBehind(left: Behind, right: Behind): Behind {
  if (left === NOTHING) return right;
  if (right === NOTHING) return left;
  return {
    ender: joinBlocks(left.ender, right.ender),
    waiter: joinBlocks(left.waiter, right.waiter),
  };
}

function sameBehind(left: Behind, right: Behind): boolean {
  return left.ender === right.ender && left.waiter === right.waiter;
}

/** Which blocks stay at each instruction (see `Reachability.#blocksStayingAt`). */
interface StayingBlocks {
  /** Whether a block that may leave the code it interrupts may start at `index`. */
  mayLeave(index: number): boolean;
  /** The same as far as no call waits there, so of no block of a caller; at a call, one that may start in the called file. */
  mayLeaveUncalled(index: number): boolean;
  /**
   * Which blocks may start at `index`, by `planWaits`: any that stays where code waits, or where its line may start one that
   * stays, as another may come due while that one runs and start where it returns; at a timer of no length whose block lets
   * none in, that block alone.
   */
  start(index: number): "any" | "created" | null;
  /** What may end the file that the call at `index` runs, with another behind it: `null` where no block may start in it. */
  endedBy(index: number): Behind | null;
}

/**
 * The ways on which a block stays (see `Reachability.#staying`), by node: those of every block, `stays`, and those of
 * a block that outlives its file entry only, `outlives`, each also backwards; and the places after which a block may
 * stay anywhere, `unknown`.
 */
interface Staying {
  readonly nodeCount: number;
  /** The node for what follows an `end`. */
  readonly ended: number;
  /** By the node for what the transfers of a block lead to, that block, or `SEVERAL_BLOCKS`. */
  readonly enders: ReadonlyMap<number, number>;
  readonly stays: readonly (readonly number[])[];
  readonly outlives: readonly (readonly number[])[];
  /** From a file call into the files it may run, where the blocks of the caller stay while the call waits. */
  readonly calls: readonly (readonly number[])[];
  readonly staysBefore: readonly (readonly number[])[];
  readonly outlivesBefore: readonly (readonly number[])[];
  readonly unknown: readonly number[];
}

/** What the timer, media, and button blocks do in their frames (see `Reachability.#blockFrames`). */
interface BlockFrames {
  readonly does: ReadonlyMap<number, number>;
  readonly inBlocks: Uint8Array;
}

/** What the code of a file may do, as a bit beside those of a `Stay`: let a block come due. */
const WAITS = 1 << (STARTS_BY_LINE + 1);

/** The start of the session, which runs `main.tease` with no call waiting. */
const SESSION_START = -1;

/** Whether every way to code reaches it with no call waiting, also the ways that the compiler cannot follow. */
function withoutCall(state: CallsWaiting): boolean {
  return state.none !== null && state.hidden === null && !state.waiting;
}

/** Whether a way to code may reach it with no call waiting. */
function withoutSomeCall(state: CallsWaiting): boolean {
  return state.none !== null || state.hidden !== null;
}

/**
 * How the code from an instruction on can stop running (see `Reachability.#endings`): at an `end`, the instruction
 * `end`, or `SEVERAL` for more than one, `null` for none; by leaving the code that runs, `leaves`, through an `exit`, a
 * computed target, or a file call that may not come back; and by returning from its function, `returns`. Code that
 * never stops, as a loop with no way out, has no ending.
 */
interface Ending {
  readonly end: number | null;
  readonly leaves: boolean;
  readonly returns: boolean;
}

/** More than one `end` at which code may stop. */
const SEVERAL = -1;
const LEAVING: Ending = { end: null, leaves: true, returns: false };
const RETURNS: Ending = { end: null, leaves: false, returns: true };

/** The ways either of two endings stops: its one `end`, else `SEVERAL` where both have a different one. */
function joinEndings(left: Ending, right: Ending): Ending {
  return {
    end:
      left.end === null || left.end === right.end
        ? right.end
        : right.end === null
          ? left.end
          : SEVERAL,
    leaves: left.leaves || right.leaves,
    returns: left.returns || right.returns,
  };
}

function sameEndings(left: Ending, right: Ending): boolean {
  return left.end === right.end && left.leaves === right.leaves && left.returns === right.returns;
}

/** `text` with its first letter in lower case, to follow "If that can happen, ". */
function lowerFirst(text: string): string {
  return `${text[0]!.toLowerCase()}${text.slice(1)}`;
}

/**
 * What to do about a call that can start `path` while it is running, by how the call names its file: in a file's own
 * code, or in a global function, `global`.
 */
function calledFileFix(path: string, form: FileCall["form"], global: string | null): string {
  return form === "glob"
    ? `Change the pattern so that it does not match '${path}'.`
    : form === "tagged"
      ? `Leave '${path}' out with 'from:', or with a tag that it does not have.`
      : global === null
        ? "To run a part of it and come back, put that part in a function and write the function's name with '()' instead. To continue at a label without coming back, write 'goto' and the label."
        : `Run '${global}' only from files other than '${path}'.`;
}

/** Why a call may not start `path`, the file it stands in (V30 §29): that file is already running. */
function calledFileMessage(path: string, form: FileCall["form"]): string {
  return `This call ${form === "path" ? "starts" : "can pick"} its own file, '${path}', which is already running. ${calledFileFix(path, form, null)}`;
}

/**
 * Why a call in a global function, `global`, may start `path`, a file whose code runs the function: the compiler cannot
 * tell whether that file is running then.
 */
function guardedCallMessage(path: string, form: FileCall["form"], global: string): string {
  return form === "path"
    ? `This call starts '${path}', which runs global function '${global}', so the compiler cannot tell whether '${path}' is already running when the call runs. If it is, the call fails. If that can happen, ${lowerFirst(calledFileFix(path, form, global))}`
    : `This call can pick '${path}', which runs global function '${global}', so the compiler cannot tell whether that file is already running when this call picks it. If it is, the call fails. If that can happen, ${lowerFirst(calledFileFix(path, form, global))}`;
}

/**
 * Why a call whose tagged pick or computed target decides its file when it runs may start `path`: in a file's own code,
 * its own file, and in a global function, `global`, a file whose code runs the function.
 */
function pickedFileMessage(path: string, form: FileCall["form"], global: string | null): string {
  if (form === "tagged")
    return global === null
      ? `This call's tags depend on a value known only when it runs, so the compiler cannot tell whether it can pick its own file, '${path}', which is already running. If it does, the call fails. ${calledFileFix(path, form, global)}`
      : `This call's tags depend on a value known only when it runs, so the compiler cannot tell whether it can pick '${path}', which runs global function '${global}'. If it picks '${path}' while that file is running, the call fails. ${calledFileFix(path, form, global)}`;
  return global === null
    ? `This call's file is known only when it runs, so the compiler cannot tell whether it is its own file, '${path}', which is already running. If it is, the call fails. If it can be, put the part to run in a function and write the function's name with '()' instead.`
    : `This call's file is known only when it runs, so the compiler cannot tell whether it is '${path}', which runs global function '${global}'. If it is, and '${path}' is running then, the call fails. If that can happen, ${lowerFirst(calledFileFix(path, form, global))}`;
}

/**
 * Why a call that a block runs later may start a running file: the block runs while the file that started it or a file
 * it called runs, or after it. `block` says when it runs and how to stop it; `path` is the file the call names, `null`
 * when it picks one.
 */
function laterCallMessage(
  block: { readonly when: string; readonly stop: string },
  path: string | null,
): string {
  return path !== null
    ? `This call runs later, ${block.when}, so the compiler cannot tell whether '${path}' is already running then. If it is, the call fails. If that can happen, ${block.stop} while '${path}' runs, or put what '${path}' does in a function and write the function's name with '()' instead.`
    : `This call runs later, ${block.when}, so the compiler cannot tell whether the file it starts is already running then. If it is, the call fails. If that can happen, ${block.stop} while such a file runs.`;
}

/** Why the code of a file never runs (TSV065, #595), whether or not the host could load the file. */
function unstartedFileSentence(path: string): string {
  return `The code of '${path}' never runs, because no 'goto' or 'call' that can run starts the file.`;
}

/**
 * Why a file or folder that the host could not load is code that never runs (TSV065, #595): no code that can run uses
 * it. The host's reason follows, which says why it cannot be read and what to do.
 */
export function unusedUnreadableMessage(entry: UnreadablePackageFile): string {
  return entry.folder === true
    ? `No code that can run uses a file in the folder '${entry.path}'. Remove the folder, or use the files of '${entry.path}' once the Playroom can read the folder. ${entry.reason}`
    : `${unstartedFileSentence(entry.path)} Remove the file, or start the file with a 'goto' or 'call' once the Playroom can read the file. ${entry.reason}`;
}

/**
 * The one file that a computed target's reference can name, when the references of the project can name only that
 * file (`referenced`, see `referencedFiles` in `compiler/project-flow.ts`): such a target starts it, if it starts a
 * file at all.
 */
export function knownReferenceFile(referenced: readonly number[] | null): number | undefined {
  return referenced?.length === 1 ? referenced[0] : undefined;
}

/** The path of a computed target that is a `script(...)` of a path written out, which names its file; else none. */
function writtenPath(value: ExpressionPlan): LiteralExpressionPlan["value"] | undefined {
  return value.kind === "call" &&
    value.callee.kind === "identifier" &&
    value.callee.name === "script" &&
    value.arguments.length === 1 &&
    value.arguments[0]!.value.kind === "literal"
    ? value.arguments[0]!.value.value
    : undefined;
}

/**
 * For each node of a graph, `1` where a way of `successors` leads from it back to it, else `0`: the nodes of its strongly
 * connected components of more than one node, and those with a way to themselves. Without native recursion.
 */
function onCycles(nodeCount: number, successors: (node: number) => readonly number[]): Uint8Array {
  const cyclic = new Uint8Array(nodeCount);
  const order = new Int32Array(nodeCount).fill(-1);
  const low = new Int32Array(nodeCount);
  const open = new Uint8Array(nodeCount);
  const component: number[] = [];
  let next = 0;
  for (let root = 0; root < nodeCount; root += 1) {
    if (order[root] !== -1) continue;
    const frames: { readonly node: number; readonly edges: readonly number[]; at: number }[] = [];
    const enter = (node: number): void => {
      order[node] = next;
      low[node] = next;
      next += 1;
      component.push(node);
      open[node] = 1;
      frames.push({ node, edges: successors(node), at: 0 });
    };
    enter(root);
    while (frames.length > 0) {
      const frame = frames.at(-1)!;
      if (frame.at < frame.edges.length) {
        const to = frame.edges[frame.at]!;
        frame.at += 1;
        if (to === frame.node) cyclic[to] = 1;
        if (order[to] === -1) enter(to);
        else if (open[to] === 1) low[frame.node] = Math.min(low[frame.node]!, order[to]!);
        continue;
      }
      frames.pop();
      const parent = frames.at(-1);
      if (parent !== undefined) low[parent.node] = Math.min(low[parent.node]!, low[frame.node]!);
      if (low[frame.node] !== order[frame.node]) continue;
      const members = component.splice(component.lastIndexOf(frame.node));
      for (const member of members) {
        open[member] = 0;
        if (members.length > 1) cyclic[member] = 1;
      }
    }
  }
  return cyclic;
}

/** For each index, how many of the entries before it are set; one more count at the end, for all of them. */
function countsBefore(set: Uint8Array): Int32Array {
  const counts = new Int32Array(set.length + 1);
  for (let index = 0; index < set.length; index += 1)
    counts[index + 1] = counts[index]! + set[index]!;
  return counts;
}
