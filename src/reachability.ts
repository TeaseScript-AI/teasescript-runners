import type { Program, Statement } from "./ast.js";
import type { LoweringTrace } from "./compiler/compile-program.js";
import { uncalledEnds } from "./block-runs.js";
import { createDiagnostic, DiagnosticSeverity, type Diagnostic } from "./diagnostics.js";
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
import { planWaits } from "./plan/waits.js";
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
  /** For each instruction, 1 at the closing `end` of a file that runs something (see {@link #ways}). */
  readonly #runsOut: Uint8Array;
  /** The ways of the computed targets, found once for the targets the checks share. */
  #transfers:
    | { readonly targets: ReadonlyMap<number, ComputedTarget>; readonly ways: ComputedWays }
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
    this.#runsOut = new Uint8Array(plan.instructions.length);
    plan.files.forEach((file, index) => {
      if (!runsNothing(plan, index)) this.#runsOut[file.rootEndInstruction - 1] = 1;
    });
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
   * code (`node: null`). A play that runs past the end of a file stops there, called or not (V30 §30), so the closing
   * `end` of a file that runs something is an `exit` to every check here.
   */
  #ways(index: number): { readonly node: number | null; readonly edge: FlowEdge["kind"] }[] {
    if (this.#runsOut[index] === 1) return [{ node: null, edge: "exit" }];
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
   * The files whose code can run on past their end, where a play stops (TSV052, V30 §30). A call counts as returning,
   * also of a function that always ends the session (ADR 0022 §4.3), and a block as one that may never run, so the
   * warning may stand where no play comes. It mentions `end` only for the files of `called`, which a call may start.
   */
  public endingWarnings(called: ReadonlySet<number>): Diagnostic[][] {
    return this.plan.files.map(({ rootEndInstruction }, file) => {
      const closing = rootEndInstruction - 1;
      if (this.#runsOut[closing] === 0 || this.#reached[closing] === 0) return [];
      // The statement that the ending belongs below, by the place the lowering gave the closing `end`.
      const { so } = this.plan.instructions[closing]!.span;
      const last = this.programs[file]!.statements.find(({ span }) => span.end.offset === so)!;
      return [
        createDiagnostic(
          DiagnosticSeverity.Warning,
          "TSV052",
          `If the story gets here, it stops, because nothing follows. Write 'exit' to finish the session${
            called.has(file) ? ", or 'end' to go back to the file that called this one" : ""
          }.`,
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
   * waiting, or, in a project without blocks, where code that every way reaches with none waiting certainly goes on to it
   * or to another `end` (see {@link #provenEnds}), also when another way reaches it through a call. Where a way the
   * compiler follows reaches it with none waiting but neither holds, because code before it may leave first, it is a
   * warning (TSV071), and so it is where only a way the compiler cannot follow leads there with none waiting: a computed
   * target whose files `targets` does not decide (see {@link #computedWays}), and a timer, media, or button block that
   * may run while none waits, or lead there then (see {@link #uncalled}). The runtime checks the `end` then (TSR066). The
   * `end` that closes a file's top level is no `end` here but where the file runs nothing, which a `goto` cannot start.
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
    const states = this.#callsWaiting(ways);
    const uncalled = this.#uncalled(ways);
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
      const hidden = state.hidden ?? uncalled.get(index) ?? null;
      if (state.none === null && hidden === null) continue;
      const file = this.#flow.fileOf(index);
      const fix = "use 'exit' or 'goto' here instead of 'end'";
      // The way that the message names: a `goto` that leads here, or the start of the session.
      const certain =
        state.none === null
          ? undefined
          : withoutCall(state)
            ? state.none
            : this.#hasBlocks()
              ? undefined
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
                  : this.#transferAt(hidden!) !== undefined
                    ? `The 'goto' on ${this.#where(hidden!, file)} picks its file when it runs, so the compiler cannot tell whether this 'end' has a call to return to then. Without one, the 'end' fails. If that 'goto' can lead here, write 'call' instead of 'goto' there, or ${fix}.`
                    : `This 'end' runs later, ${this.#blockAt(hidden!, file).when}, so the compiler cannot tell whether it has a call to return to then. Without one, the 'end' fails. If that can happen, ${fix}.`,
          planLocationToSourceSpan(instruction.span),
        ),
      );
    }
    return diagnostics;
  }

  /**
   * Which file calls wait where code runs, from the start of the session (see {@link pendingCallDiagnostics}). The code of
   * a block runs later, and here with a call waiting: {@link #uncalled} says where one may run without.
   */
  #callsWaiting(ways: ComputedWays): readonly (Calls | null)[] {
    return solveForward<Calls, string>(
      {
        nodeCount: this.plan.instructions.length + ways.hubs.length,
        successors: (node) => this.#computedSuccessors(ways, node),
        join: joinCalls,
        equals: sameCalls,
        transfer: (node, edge, state) =>
          edge === "handler" ? CALL_WAITS : this.#waitingAfter(node, edge, state),
      },
      [
        [
          this.plan.files[0]!.startInstruction,
          { none: SESSION_START, hidden: null, waiting: false },
        ],
      ],
    );
  }

  /**
   * The calls that wait after `node` along `edge`, from those that wait at it (see {@link pendingCallDiagnostics}).
   */
  #waitingAfter(node: number, edge: string, state: Calls): Calls {
    const transfer = this.#transferAt(node);
    if (transfer === undefined || (edge !== "transfer" && edge !== "computed")) return state;
    if (transfer.mode === "call") return CALL_WAITS;
    // A goto keeps the calls that wait; with none, the file it starts has none either.
    return edge === "transfer"
      ? { ...state, none: state.none === null ? null : node }
      : {
          ...state,
          none: null,
          hidden: state.none !== null || state.hidden !== null ? node : null,
        };
  }

  #goesBy(index: number, ...edges: readonly FlowEdge["kind"][]): boolean {
    return this.#ways(index).some(({ edge }) => edges.includes(edge));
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
   * The `end`s, one or more, that code which every way reaches with no call waiting certainly goes on to, as the `goto`
   * in `if pick { call "scene.tease" } else { goto "scene.tease" }`: whenever that code runs, the run fails at one. Each
   * maps to the way that its message names: such a `goto`, else the way by which that code runs; the earliest of them.
   * Asked only of a plan without blocks (see {@link #hasBlocks}).
   */
  #provenEnds(states: readonly (Calls | null)[], ways: ComputedWays): ReadonlyMap<number, number> {
    const proven = new Map<number, number>();
    const endings = this.#endings(ways);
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
   * call where the function may return. The plan has no blocks.
   */
  #endings(ways: ComputedWays): (Ending | null)[] {
    const count = this.plan.instructions.length;
    const returning = this.#returningFunctions();
    return solveBackward<Ending, string>({
      nodeCount: count + ways.hubs.length,
      successors: (index) => {
        if (index >= count)
          return ways.hubs[index - count]!.map((entry) => ({ node: entry, edge: "hub" }));
        return this.#ways(index).map(({ node, edge }) => {
          if (node !== null || edge === "end" || edge === "return") return { node, edge };
          const target = ways.targets.get(index);
          return target?.edge === "transfer" ? target : { node: null, edge: "leaves" };
        });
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
   * The ways on from `node` in the graph of `ways`: its own, into the blocks it creates, from a computed target into its
   * file or hub, and from a hub.
   */
  #computedSuccessors(ways: ComputedWays, node: number): { node: number; edge: string }[] {
    const count = this.plan.instructions.length;
    if (node >= count)
      return ways.hubs[node - count]!.map((entry) => ({ node: entry, edge: "hub" }));
    const out = this.#successors(node);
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
   * statement that ADR 0021 rule 1.11 says cannot run leads nowhere, nor does an instruction of `stops`. Without
   * `entersCalls`, a file call leads only to what follows it.
   * {@link #reached} starts at every file's top.
   */
  #session(
    ways: ComputedWays,
    stops: Iterable<number> = [],
    entersCalls = true,
  ): readonly (true | null)[] {
    const parked = new Set([...this.parkedStarts(), ...stops]);
    return solveForward<true, string>(
      {
        nodeCount: this.plan.instructions.length + ways.hubs.length,
        successors: (node) =>
          parked.has(node)
            ? []
            : this.#computedSuccessors(ways, node).filter(
                ({ edge }) => entersCalls || edge === "resume" || !this.#calls(node),
              ),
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
   * Whether the project has a timer, media, or button block. One may leave the code it interrupts wherever that waits,
   * so what code certainly goes on to is not asked then (V30 §30).
   */
  #hasBlocks(): boolean {
    return this.plan.functions.some(({ handler }) => handler !== null);
  }

  /** The `end`s that a block may run with no call to return to (see `uncalledEnds`). */
  #uncalled(ways: ComputedWays): ReadonlyMap<number, number> {
    const count = this.plan.instructions.length;
    const fileAt = new Map(this.plan.files.map((file, index) => [file.entryInstruction, index]));
    const filesOf = (entries: readonly number[]): readonly number[] =>
      entries.map((entry) => fileAt.get(entry)!);
    const hubs = ways.hubs.map(filesOf);
    return uncalledEnds({
      flow: this.#flow,
      waits: planWaits(this.plan),
      ways: (index) => this.#ways(index),
      files: (index) => {
        if (this.#transferAt(index) === undefined) return [];
        const computed = ways.targets.get(index)?.node;
        if (computed !== undefined)
          return computed < count ? filesOf([computed]) : hubs[computed - count]!;
        return filesOf(
          this.#ways(index).flatMap(({ node, edge }) =>
            edge === "transfer" && node !== null ? [node] : [],
          ),
        );
      },
    });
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
   * Calls go on as in {@link #endings}. Asked only of a plan without blocks (see {@link #hasBlocks}).
   */
  #certainCalls(
    certain: ReadonlySet<number>,
    targets: () => ReadonlyMap<number, ComputedTarget>,
  ): (Ending | null)[] {
    const ways = this.#waysOf(targets());
    const endings = this.#endings(ways);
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
   * error only in a project without blocks, where a file's own code that can run calls a global function from which every
   * way certainly makes that call, of that file alone (see {@link #certainCalls}). Else only the run decides, as it does
   * for a tagged pick or reference that the compiler cannot decide, and for code that a timer, media, or button block
   * runs, which runs later, while the file that started it or a file it called runs, or after it. A call that may start a
   * file its code runs in then is a warning (TSV073), and the runtime checks every call (TSR069). `calls` holds each call
   * by its transfer instruction, and `targets` where computed targets may lead.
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
    const hasBlocks = this.#hasBlocks();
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
        if (starts === true && !hasBlocks && (always ??= alwaysMade()).has(index)) {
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
    const where = this.#where(index, from);
    switch (this.plan.instructions[index]!.kind) {
      case "startTimer":
        return { when: `from the timer on ${where}`, stop: "stop the timer" };
      case "playMedia":
        return { when: `from the media on ${where}`, stop: "stop the media" };
      case "showPermanentButton":
        return { when: `when the button on ${where} is pressed`, stop: "remove the button" };
      default:
        throw new Error(`Instruction ${index} creates no block.`);
    }
  }

  /**
   * The code of a file that no `goto` or `call` which can run from `main.tease` starts never runs (TSV065, #595), on
   * its first statement that runs where it stands; a file of declarations only gets none. A file the host could not
   * load is not in the plan: `referencesRun` tells whether a computed target other than a tagged pick or a `script(...)`
   * of a path written out can run, which may start it. A file that starts in `untold` gets none (see {@link warnings}).
   */
  public unstartedFileWarnings(
    targets: () => ReadonlyMap<number, ComputedTarget>,
    unreadable: boolean,
    untold: Reachability | null = null,
  ): { readonly files: Diagnostic[][]; readonly referencesRun: boolean } {
    const diagnostics = this.plan.files.map((): Diagnostic[] => []);
    if (this.plan.files.length < 2 && !unreadable)
      return { files: diagnostics, referencesRun: false };
    const count = this.plan.instructions.length;
    const computed = targets();
    const ways = this.#waysOf(computed);
    const states = this.#session(ways);
    const untoldStates = untold && untold.#session(untold.#waysOf(computed));
    this.plan.files.forEach((file, index) => {
      if (states[file.entryInstruction] !== null || runsNothing(this.plan, index)) return;
      if (untoldStates !== null && untoldStates[file.entryInstruction] !== null) return;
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
   * What a session reaches, where a call that cannot run, as in an operand that a comparison skips, leads nowhere;
   * without `entersCalls` as {@link #session} says. {@link unstartedFileWarnings} follows such calls, so that it takes no
   * file that the host could not load for unused.
   */
  #story(
    targets: () => ReadonlyMap<number, ComputedTarget>,
    entersCalls = true,
  ): readonly (true | null)[] {
    const calls = new Set<number>();
    this.plan.instructions.forEach((instruction, index) => {
      if (
        callsFunction(instruction) &&
        this.ways.cannotRun(this.#flow.fileOf(index), instruction.span)
      )
        calls.add(index);
    });
    return this.#session(this.#waysOf(targets()), calls, entersCalls);
  }

  /**
   * Whether a session can reach a statement, by the ways that the checks follow: a call that gives an argument counts the
   * default that the argument replaces too (ADR 0022 §3.4).
   */
  public sessionReaches(
    targets: () => ReadonlyMap<number, ComputedTarget>,
  ): (statement: Statement) => boolean {
    const session = this.#story(targets);
    return (statement) => {
      const start = this.trace.statements.get(statement)?.start;
      return (
        start !== undefined &&
        session[start] === true &&
        !this.ways.cannotRun(this.#flow.fileOf(start), statement.span)
      );
    };
  }

  /**
   * Whether a session can reach an `exit` (TSV053 where none can, ADR 0022 §4.1), or a place that already tells of the
   * missing one: a jump of `gaps`, to a scene that is not there yet and may have it (TSV082), or, without entering a file
   * call, the end of a file that lacks its ending (TSV052). `reaches` is {@link sessionReaches}' answer.
   */
  public reachesExit(
    targets: () => ReadonlyMap<number, ComputedTarget>,
    reaches: (statement: Statement) => boolean,
    gaps: ReadonlySet<Statement>,
  ): boolean {
    for (const statement of this.trace.statements.keys())
      if ((statement.kind === "exitStatement" || gaps.has(statement)) && reaches(statement))
        return true;
    const uncalled = this.#story(targets, false);
    return this.#runsOut.some((runsOut, index) => runsOut === 1 && uncalled[index] === true);
  }

  /**
   * Each file's warnings, in source order: loops with no way out (TSV058), and the first of each run of statements that
   * never run (TSV065, TSV066). Another warning may say why already: `constantTests` holds where the TSV046 stand,
   * `started` whether the file lacks its own ({@link unstartedFileWarnings}), and code that may run in `untold`, the
   * project where no test that a TSV081 tells of has a known answer, gets no TSV065.
   */
  public warnings(
    constantTests: readonly (readonly SourceSpan[])[],
    started: (file: number) => boolean,
    untold: Reachability | null = null,
  ): Diagnostic[][] {
    const { diagnostics, closed } = closedLoops(
      this.programs,
      (statement) => this.#runs(statement),
      this.ways,
    );
    this.programs.forEach((program, file) =>
      new UnreachableCode(
        (statement) => this.#everRuns(file, statement),
        (statements) => this.#regionRuns(statements),
        closed,
        [...(constantTests[file] ?? [])].sort(
          (left, right) => left.start.offset - right.start.offset,
        ),
        started(file),
        diagnostics[file]!,
        (statement) => untold !== null && untold.#everRuns(file, statement) !== false,
      ).report(program),
    );
    for (const list of diagnostics)
      list.sort((left, right) => left.span.start.offset - right.span.start.offset);
    return diagnostics;
  }

  /** `#runs`, and never where rule 1.11's list says that the statement cannot run, also where the plan's ways reach it. */
  #everRuns(file: number, statement: Statement): boolean | null {
    const own = this.#runs(statement);
    return own === true && this.ways.cannotRun(file, statement.span) ? false : own;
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

/**
 * Whether a way reaches code with no file call waiting: `none` names one by the `goto` that started the running file
 * without a call, or `SESSION_START`, and `hidden` one by the computed `goto` that may have done so. Both `null`: every way there has a call waiting. The first way found names each. `waiting`:
 * whether a way reaches the code with a call waiting.
 */
interface Calls {
  readonly none: number | null;
  readonly hidden: number | null;
  readonly waiting: boolean;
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

/** Where a file call waits on every way. */
const CALL_WAITS: Calls = { none: null, hidden: null, waiting: true };

/** The start of the session, which runs `main.tease` with no call waiting. */
const SESSION_START = -1;

/** Whether every way to code reaches it with no call waiting, also the ways that the compiler cannot follow. */
function withoutCall(state: Calls): boolean {
  return state.none !== null && state.hidden === null && !state.waiting;
}

/**
 * How the code from an instruction on can stop running (see `Reachability.#endings`): at an `end`, the instruction
 * `end`, or `SEVERAL` for more than one, `null` for none; by leaving the code that runs, `leaves`, through an `exit`, the
 * end of a file without its own ending, a computed target, or a file call that may not come back; and by returning from
 * its function, `returns`. Code that never stops, as a loop with no way out, has no ending.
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

/** For each index, how many of the entries before it are set; one more count at the end, for all of them. */
function countsBefore(set: Uint8Array): Int32Array {
  const counts = new Int32Array(set.length + 1);
  for (let index = 0; index < set.length; index += 1)
    counts[index + 1] = counts[index]! + set[index]!;
  return counts;
}
