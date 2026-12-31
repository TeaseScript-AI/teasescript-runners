/**
 * Every unit of work the analysis does is charged as it runs and the total checked against the program's allowance at
 * each charge, so an analysis stops at the unit that crosses it and is refused (`TypeAnalysisRefused`, ADR 0021 rule
 * 1.10, #2801); each unit before it is counted to the place that spent it, so the refusal can name the heaviest.
 */

/** The allowance every program has, however small. */
export const WORK_FLOOR = 30_000_000;

/** The allowance per syntax node of a larger program. */
export const WORK_PER_NODE = 256;

/**
 * The statement nesting the analysis proves; realistic scripts nest about ten deep. A program with a statement nested
 * deeper is refused before its analysis (#2801): the pipeline itself handles depth 10,000.
 */
export const NESTING_LIMIT = 256;

export function allowanceFor(syntaxNodes: number): number {
  return Math.max(WORK_FLOOR, WORK_PER_NODE * syntaxNodes);
}

export type WorkCounter =
  // the program's size, charged once as setup
  | "syntaxNodes"
  // the view of identity calls (#2493, `identity-view.ts`): each value its walks visit, none without an identity function
  | "identitySteps"
  // the graph: nodes, edges, regions, the call graph, liveness and returnability
  | "graphNodes"
  | "graphEdges"
  | "graphScan"
  | "callGraphSteps"
  | "enclosingTags"
  | "fileLookups"
  | "fnLookups"
  | "liveSteps"
  | "regionWalks"
  | "returnabilityRounds"
  | "returnabilityVisits"
  // dominators, loop lists, `edom` and `hdom`
  | "domSteps"
  | "domOrder"
  // the indexes built once (regions, definitions, owner sets, the global site list, handlers, admission's lists)
  | "indexSteps"
  | "defs"
  | "ownerSteps"
  // the reaching definition over a key and its prefixes (X2)
  | "defScan"
  | "defSortElements"
  | "rdQueries"
  | "rdWalk"
  | "parentStackSteps"
  // binary searches in sorted position lists (X6's own events, X7's handler events, the contract's entries)
  | "eventSteps"
  // the contract per demanded path and its source indexes
  | "invSteps"
  // #5087: the presence query's own work: each function entry, entry, group, copied element and joined part
  | "objectSteps"
  // what the literal indexes, their identities and structures keep, charged before they keep it: each entry, scheduled
  // task and element of a sorted copy, and each text (a signature, a structure) by its size; and each path, key or
  // composite key the core makes past `SHORT` (`keptText` and the helpers beside it)
  | "literalUnits"
  // the exact path per read and the value per (D, path)
  | "exactQueries"
  | "exactValues"
  // the demand solver: frames, resumptions and strongly connected components
  | "frames"
  | "yields"
  | "sccMembers"
  | "sccDeps"
  | "sccRounds"
  | "sccReruns"
  // items and the operator table
  | "mergeItems"
  | "sigItems"
  | "operatorSteps"
  // the checks of consumers and admission, evaluated and skipped by the quiet path; admission's passes after the first (A6,
  // and for another set of stores into nothing), and those after a pass in which a decision stopped
  | "checks"
  | "checksSkipped"
  | "rejectPasses"
  | "stopPasses"
  // the units of a request's analyses that ended because its receivers own other reads, counted apart in the next one,
  // which has its own allowance
  | "ownershipAttempt"
  // admission's copies: alias keys, signatures and groups; the eligibility index; the quiet proofs of a
  // class; the member visits a proof that is not quiet makes; the structure levels
  | "aliasSteps"
  | "eligibility"
  | "quietProofs"
  | "c1Visits"
  | "structureSteps"
  // the list join check's composition of an operand's parts (#1310): each entry and open path of the smaller part
  | "partVisits"
  // the writers the result names
  | "evidence"
  // what a decision's stop forgets by (#1403), counted apart (`countApart`): each demand's reader, each key a demand
  // asked whether it stopped
  | "readerRecords"
  | "stopAsks"
  // #2768: the root's walks for its regions (the source's calls, the screen, the widening) and each unit a region's
  // own ledger counts, debited here (`WorkLedger`'s `debit`)
  | "regionSteps"
  | "regionWork"
  // #2768 step 3a: each call's binding into its callee's environment and the screen of the program's functions, and
  // each environment answered; an attempt with environments that met a refusal, counted apart in the analysis without
  // them (`backend.ts`)
  | "applications"
  | "environments"
  | "environmentAttempt"
  // #7245: the per-call relation (`invocations/arrivals.ts`): each call bound, each statement and expression read for
  // reach, each writer lookup, each combination followed and kept
  | "arrivals"
  // #7927: the moment table's walk (`moments/`): each node visited, each value and map made, each fact indexed for it
  | "momentSteps"
  // the units of the route's analyses before this one, counted apart in it (`LaterAnalysis`)
  | "earlierAnalyses";

/**
 * The units a kept text of `length` UTF-16 code units costs: about its size in 8-byte words, a header of
 * two and one per eight code units, so a short key costs about what an entry does and a long path or signature its
 * length.
 */
export function textUnits(length: number): number {
  return (length + 23) >> 3;
}

/** The length of a path's text, its steps joined by dots, before it is made. */
export function pathTextLength(path: readonly string[]): number {
  let length = Math.max(0, path.length - 1);
  for (const step of path) length += step.length;
  return length;
}

/**
 * The paths and keys the core makes, each through one of these helpers or the key helpers of `definitions.ts`. A text
 * or array a structure keeps (a map's key, a set's member, an entry's path or key) is made by a kept helper
 * (`keptText`, `keptKey`, …), which charges its size to `literalUnits` before it makes it, so a literal's depth,
 * breadth or names reach the allowance before the heap; one a step only looks up or passes on is made by its plain twin
 * (`pathText`, `keyOf`, …), which charges nothing: its making is the step's own work. Up to `SHORT` code units or
 * elements ride on the unit of the step that makes them, so an ordinary path costs nothing more; beyond it a text costs
 * a unit per eight code units and an array a unit per element, about their size in 8-byte words.
 */
const SHORT = 32;

/** Charges `units` of what the core keeps (`literalUnits`): the one charge of the literal work. */
export function keep(work: WorkLedger, units: number): void {
  if (units > 0) work.charge("literalUnits", units);
}

/** Charges a text of `length` code units about to be kept (see `SHORT`). */
export function keepText(work: WorkLedger, length: number): void {
  if (length > SHORT) keep(work, (length - SHORT + 7) >> 3);
}

/** Charges an array of `length` elements about to be kept (see `SHORT`). */
function keepArray(work: WorkLedger, length: number): void {
  if (length > SHORT) keep(work, length - SHORT);
}

/** A path's text, its steps joined by dots. */
export function pathText(path: readonly string[]): string {
  return path.join(".");
}

/** `pathText`, charged before it is made. */
export function keptText(work: WorkLedger, path: readonly string[]): string {
  keepText(work, pathTextLength(path));
  return pathText(path);
}

/** A path's text one `step` longer (a label or a prefix's text). */
export function stepText(text: string, step: string): string {
  return `${text}.${step}`;
}

/** A part of a composite key: a text, a number, a flag, or a path (its text). */
type Part = string | number | boolean | readonly string[];

/** `parts` joined by bars (a composite key), each path among them by dots. */
export function joinParts(...parts: readonly Part[]): string {
  return parts.map((part) => (typeof part === "object" ? pathText(part) : String(part))).join("|");
}

/** `joinParts`, charged before it is made. */
export function keptParts(work: WorkLedger, ...parts: readonly Part[]): string {
  let length = parts.length - 1;
  for (const part of parts)
    length += typeof part === "object" ? pathTextLength(part) : String(part).length;
  keepText(work, length);
  return joinParts(...parts);
}

/** The steps of a path written as text (the empty text none). */
export function splitPath(text: string): string[] {
  return text === "" ? [] : text.split(".");
}

/** `splitPath`, charged before the steps are made. */
export function keptSplit(work: WorkLedger, text: string): string[] {
  keepText(work, text.length);
  return splitPath(text);
}

/** The steps of `parts` in one new array (a path or an evaluation key extended). */
export function joinSteps<T>(...parts: readonly (readonly T[])[]): T[] {
  const steps: T[] = [];
  for (const part of parts) for (const step of part) steps.push(step);
  return steps;
}

/** `joinSteps`, charged before it is made. */
export function keptSteps<T>(work: WorkLedger, ...parts: readonly (readonly T[])[]): T[] {
  let length = 0;
  for (const part of parts) length += part.length;
  keepArray(work, length);
  return joinSteps(...parts);
}

/** `steps` from `start` to `end` in one new array (a path's rest or a prefix of it), charged before it is made. */
export function keptSlice<T>(
  work: WorkLedger,
  steps: readonly T[],
  start: number,
  end = steps.length,
): T[] {
  keepArray(work, end - start);
  return steps.slice(start, end);
}

/**
 * `steps`, made elsewhere (a fresh array a producer returned, which cannot know whether its caller keeps it), charged
 * as kept here, where a structure keeps it.
 */
export function keptArray<T>(work: WorkLedger, steps: readonly T[]): readonly T[] {
  keepArray(work, steps.length);
  return steps;
}

/** Which limit an analysis reached: the work allowance, the statement nesting or the read depth. */
export type BudgetLimit = "work" | "nesting" | "read-depth";

const LIMIT_NAMES: Readonly<Record<BudgetLimit, string>> = {
  work: "work allowance",
  nesting: "nesting limit",
  "read-depth": "read-depth limit",
};

/**
 * A demand that crossed its allowance: the solver gives it up between two steps of its computations, so no computation
 * is cut midway.
 */
export class DemandExhausted extends Error {
  public constructor() {
    super("A demand exceeded its allowance.");
    this.name = "DemandExhausted";
  }
}

/**
 * Work that would pass a ceiling a caller set (`WorkLedger.capped`), such as a narrowing slot query's own steps, never
 * the analysis's allowance; the charge that would pass it is not made.
 */
export class CapReached extends Error {
  public constructor() {
    super("The work passed the ceiling its caller set.");
    this.name = "CapReached";
  }
}

/** The analysis's stop at a limit, which refuses it (`analysisRefusal`, `stop-diagnostics.ts`). */
export class BudgetExhausted extends Error {
  public constructor(public readonly limit: BudgetLimit) {
    super(`The analysis exceeded its ${LIMIT_NAMES[limit]}.`);
    this.name = "BudgetExhausted";
  }
}

/**
 * A regional ledger's write to the compile's (#2768): `units` it counts, charged there, or with `finishing` its finishing
 * work as it runs, carried there (`WorkLedger.carry`); a retry's `record` is not written.
 */
export type Debit = (units: number, finishing?: boolean) => void;

/**
 * The work of one analysis. Charged counters change only through `charge`, which adds to the total too, so they always
 * sum to the total. Until the analysis stops, each unit is also counted to its spender (`spender`: 0 for setup, else a
 * callable's number); after the stop (`stop`) the ledger only counts the finishing work (`finishing`), never stopping
 * it again.
 */
export class WorkLedger {
  readonly #counts = new Map<WorkCounter, number>();
  #total = 0;
  #stopped: BudgetLimit | null = null;
  /** Work counted as finishing work, the analysis not stopped (`finishing`'s callback). */
  #apart = false;
  /** The units a question counted apart has left before it stops the analysis (`aside`), `null` outside one. */
  #aside: number | null = null;
  #finishing = 0;
  /** The finishing work by counter: `apart`'s, after the stop and an earlier attempt's `record` (`apartCounts`). */
  readonly #apartCounts = new Map<WorkCounter, number>();
  /** Units charged while building an index the program shares (`shared`), outermost builds only. */
  #shared = 0;
  #sharing = false;
  /** Whether the open shared window is a `sharedStructure` build's. */
  #structural = false;
  /** A `sharedSteps` build's start, while it runs: `own` stands there, repeats included. */
  #window: { readonly total: number; readonly repeated: number } | null = null;
  /** Units a demand counts for work the program did once for every reader (`repeat`). */
  #repeated = 0;
  readonly #spent: number[] = [0];
  #spender = 0;

  /**
   * `debit`: a regional ledger's write to the compile's (#2768): each unit it charges is charged there too, which can
   * raise the compile's stop and returns nothing (after that stop, carried there); each unit it counts as finishing work
   * is carried there.
   */
  readonly #debit: Debit | null;

  public constructor(
    public readonly allowance: number,
    debit: Debit | null = null,
  ) {
    this.#debit = debit;
  }

  /**
   * Charges `units` of work to `counter`; throws `BudgetExhausted` when the total then exceeds the allowance. After the
   * stop, counts them as finishing work.
   */
  public charge(counter: WorkCounter, units = 1): void {
    if (this.#sealed)
      throw new Error(
        `Work charged (${counter}) after the route settled its answer (#3979, #7643).`,
      );
    if (this.#stopped !== null || this.#apart) {
      this.#finishing += units;
      this.#apartCounts.set(counter, (this.#apartCounts.get(counter) ?? 0) + units);
      this.#debit?.(units, true);
      if (this.#aside !== null && (this.#aside -= units) < 0) throw new BudgetExhausted("work");
      return;
    }
    if (this.#ceiling !== null && this.#total + units > this.#ceiling) {
      // (once: the caller's records after it are charged as any work)
      this.#ceiling = null;
      throw new CapReached();
    }
    this.#counts.set(counter, (this.#counts.get(counter) ?? 0) + units);
    this.#total += units;
    this.#spent[this.#spender] = (this.#spent[this.#spender] ?? 0) + units;
    this.#debit?.(units);
    if (this.#total > this.allowance) throw new BudgetExhausted("work");
  }

  public get total(): number {
    return this.#total;
  }

  /**
   * What its regions counted that was not charged here (`carry`): their finishing work, and a debit's units after a stop
   * it saved; counted to no allowance and no counter.
   */
  #carried = 0;

  /**
   * Counts `units` a region counted that are not charged here (its finishing work, or a debit's after a saved stop), and
   * carries them on to this ledger's parent.
   */
  public carry(units: number): void {
    if (this.#sealed)
      throw new Error("Work carried after the route settled its answer (#3979, #7643).");
    this.#carried += units;
    this.#debit?.(units, true);
  }

  /**
   * Counts `units` an earlier attempt at the same request counted (a retry's record) as finishing work, passing none to
   * the parent, which was debited and carried them as they ran.
   */
  public record(counter: WorkCounter, units: number): void {
    this.#finishing += units;
    this.#apartCounts.set(counter, (this.#apartCounts.get(counter) ?? 0) + units);
  }

  /**
   * Every unit counted, as an attempt reports it: the total, the finishing work (an earlier attempt's `record`
   * included) and what its regions counted that was not charged here (`carry`), each unit once.
   */
  public get whole(): number {
    return this.#total + this.#finishing + this.#carried;
  }

  /** Whether the route sealed the ledger (`seal`): its answer settled, nothing may be charged. */
  #sealed = false;

  /**
   * Seals the ledger once the route has settled the answer it publishes (#7643): the published
   * result's known values then read stored data alone (`ReadKinds`), so any later charge is a defect, never a refusal.
   */
  public seal(): void {
    this.#sealed = true;
  }

  /** The ceiling `capped` set on the total, or `null`. */
  #ceiling: number | null = null;

  /**
   * Runs `callback` with at most `units` more charged to the total: a charge that would pass that throws `CapReached`
   * instead of being made, and the ceiling is lifted, so what the caller charges after it is counted as any work.
   */
  public capped<T>(units: number, callback: () => T): T {
    const outer = this.#ceiling;
    this.#ceiling = this.#total + units;
    try {
      return callback();
    } finally {
      this.#ceiling = outer;
    }
  }

  /** The limit the analysis stopped at, from then on, or `null`. */
  public get stopped(): BudgetLimit | null {
    return this.#stopped;
  }

  /** Stops the analysis at `limit`: from now on its work only finishes (the first limit stays). */
  public stop(limit: BudgetLimit): void {
    this.#stopped ??= limit;
  }

  /** The work after the stop: the finishing path's. */
  public get finishing(): number {
    return this.#finishing;
  }

  /**
   * Runs `callback`, the first build of an index every later read of the program shares: its units count to the
   * analysis as any, but to no demand's allowance, as the read that happened to ask first did not make them its own
   * work.
   */
  public shared<T>(callback: () => T): T {
    if (this.#sharing) return callback();
    const [before, repeated] = [this.#total, this.#repeated];
    this.#sharing = true;
    try {
      return callback();
    } finally {
      this.#sharing = false;
      this.#shared += this.#total - before;
      this.#repeated = repeated;
    }
  }

  /**
   * #1323: `shared` for a generator, the demands it yields and what they run included: a read made for a group's
   * provenance counts to the total and never to the decision that asked
   * (docs/specifications/type-inference-accepted-record/solver-and-work.md#r4-349). While it runs the asker's `own`
   * stands where it began, so no allowance is spent or checked by it; inside another shared build it is that build's.
   */
  public *sharedSteps<Y, R, N>(steps: Generator<Y, R, N>): Generator<Y, R, N> {
    if (this.#sharing) return yield* steps;
    this.#sharing = true;
    this.#window = { total: this.#total, repeated: this.#repeated };
    try {
      return yield* steps;
    } finally {
      this.closeShared();
    }
  }

  /**
   * #2289: a shared build of structure, a literal's view, body or index: its own steps count to the total
   * and never to the decision that first asked, as `sharedSteps`'s do, but each read it yields runs outside the build,
   * charged to the decision that asks as any read is, so no demand runs inside it. Inside another shared build it is
   * that build's.
   */
  public *sharedStructure<Y, R, N>(steps: Generator<Y, R, N>): Generator<Y, R, N> {
    if (this.#sharing) return yield* steps;
    const shared = (resume: () => IteratorResult<Y, R>): IteratorResult<Y, R> => {
      this.#openStructure();
      try {
        return resume();
      } finally {
        this.closeShared();
      }
    };
    let step = shared(() => steps.next());
    while (step.done !== true) {
      const yielded = step.value;
      let answer: N;
      try {
        answer = yield yielded;
      } catch (error) {
        step = shared(() => steps.throw(error));
        continue;
      }
      step = shared(() => steps.next(answer));
    }
    return step.value;
  }

  #openStructure(): void {
    this.#sharing = true;
    this.#structural = true;
    this.#window = { total: this.#total, repeated: this.#repeated };
  }

  /**
   * #2289: `callback`, a read a structure build makes without yielding it (a contract's identity or snapshot of a
   * value), run outside the open `sharedStructure` window: charged to the decision that asks, as a yielded read is.
   */
  public outside<T>(callback: () => T): T {
    if (!this.#structural) return callback();
    this.closeShared();
    try {
      return callback();
    } finally {
      this.#openStructure();
    }
  }

  /** `outside` for a generator's steps: each of them run outside the window, what it yields passed on. */
  public *outsideSteps<Y, R, N>(steps: Generator<Y, R, N>): Generator<Y, R, N> {
    let step = this.outside(() => steps.next());
    while (step.done !== true) {
      const answer: N = yield step.value;
      step = this.outside(() => steps.next(answer));
    }
    return step.value;
  }

  /**
   * Ends an open `sharedSteps` build: its units counted as shared, what its readers repeated dropped.
   */
  public closeShared(): void {
    const window = this.#window;
    if (window === null) return;
    this.#window = null;
    this.#sharing = false;
    this.#structural = false;
    this.#shared += this.#total - window.total;
    this.#repeated = window.repeated;
  }

  /**
   * Whether a shared build is open (`shared`, `sharedSteps`, or a `sharedStructure` window): its units count as shared
   * once it ends (`own`).
   */
  public get sharing(): boolean {
    return this.#sharing;
  }

  /**
   * The analysis's units outside `shared` builds, with what its readers repeat (`repeat`): what a demand's allowance
   * measures.
   */
  public get own(): number {
    const window = this.#window;
    return window === null
      ? this.#total - this.#shared + this.#repeated
      : window.total - this.#shared + window.repeated;
  }

  /**
   * #1573: `units` of work a reader would charge to make again what the program made once for every reader of it (a
   * shared class's leaves walked from one value), counted to the reader's demand and spender as that charge would be,
   * but to no counter and not to the total, which count the work once: so where each reader made it, each demand stops
   * where it stopped then, and the analysis's work is what it does. Nothing after the stop or apart, as `charge`
   * counts finishing work there; inside a `shared` build, to its spender alone.
   */
  public repeat(units: number): void {
    if (this.#stopped !== null || this.#apart) return;
    this.#repeated += units;
    this.#spent[this.#spender] = (this.#spent[this.#spender] ?? 0) + units;
  }

  /**
   * Runs `callback` as finishing work without a stop, counted apart and never stopping it but past `aside`'s allowance.
   * Inside another `apart` callback it stays apart to that callback's end.
   */
  public apart<T>(callback: () => T): T {
    const outer = this.#apart;
    this.#apart = true;
    try {
      return callback();
    } finally {
      this.#apart = outer;
    }
  }

  /** `apart` for a question that may cost as much as an analysis: past an allowance of its own it stops the analysis. */
  public aside<T>(callback: () => T): T {
    this.#aside = this.allowance;
    try {
      return this.apart(callback);
    } finally {
      this.#aside = null;
    }
  }

  /** Who the next units are counted to: 0 for setup, a callable's number otherwise. */
  public get spender(): number {
    return this.#spender;
  }

  public set spender(spender: number) {
    this.#spender = spender;
  }

  /** The units each spender spent before the stop, by its number (unset numbers spent none). */
  public spent(): readonly number[] {
    return this.#spent;
  }

  /** Whether `counts` holds units of this counter, excluding finishing work. */
  public charged(counter: WorkCounter): boolean {
    return this.count(counter) > 0;
  }

  /** The units charged to one counter, finishing work not among them. */
  public count(counter: WorkCounter): number {
    return this.#counts.get(counter) ?? 0;
  }

  /** The charged counters with their units, in the order they were first charged. */
  public counts(): ReadonlyMap<WorkCounter, number> {
    return new Map(this.#counts);
  }

  /** The finishing work's counters with their units (`apart`'s and after the stop), in the order first counted. */
  public apartCounts(): ReadonlyMap<WorkCounter, number> {
    return new Map(this.#apartCounts);
  }
}

/** `units` charged to `counter` apart from the allowance (`WorkLedger.apart`): counted, never stopping the analysis. */
export function countApart(work: WorkLedger, counter: WorkCounter, units = 1): void {
  work.apart(() => work.charge(counter, units));
}

/**
 * The levels of a read chain one run of native calls follows, past which the analysis stops (`read-depth`): a read's
 * projections, a level each whether read nested or walked in one loop (`Values.#chainRead`, `chainAt`); an operation's
 * answer at a path starts a new chain (`inline`, #1572). Its technical ground: `docs/RESOURCE-LIMITS.md`,
 * `compiler.core-read-depth`.
 */
export const READ_DEPTH_LIMIT = 1_024;

/** Throws `BudgetExhausted` when a read chain `depth` levels deep exceeds the read-depth limit. */
export function checkReadDepth(depth: number): void {
  if (depth > READ_DEPTH_LIMIT) throw new BudgetExhausted("read-depth");
}

let workRecords = false;

/**
 * Test-only: runs `callback` with every solver and consumers' walk made inside it recording the work of each demand
 * (`Solver.demandWork`, `Consumers.reads`); a compile records none. What is charged is the same either way.
 */
export function withWorkRecords<T>(callback: () => T): T {
  const outer = workRecords;
  workRecords = true;
  try {
    return callback();
  } finally {
    workRecords = outer;
  }
}

/** An empty record inside `withWorkRecords`, else `null`: nothing is recorded. */
export function workRecord<T>(): T[] | null {
  return workRecords ? [] : null;
}

/** The allowance a test imposes on every analysis started inside `withTestAllowance`, or `null`. */
let testAllowance: number | null = null;
let testDemandAllowance: number | null = null;

export function demandAllowanceFor(nodes: number): number {
  return testDemandAllowance ?? WORK_PER_NODE * nodes;
}

/** Test-only: runs `callback` with `allowance` as every demand's allowance (`demandAllowanceFor`). */
export function withTestDemandAllowance<T>(allowance: number, callback: () => T): T {
  if (testDemandAllowance !== null) throw new Error("A test demand allowance is already active.");
  testDemandAllowance = allowance;
  try {
    return callback();
  } finally {
    testDemandAllowance = null;
  }
}

/**
 * The ledger of an analysis of a program with `syntaxNodes` parsed nodes: a test's allowance, else the work limit the
 * host gave (`typeAnalysisWorkLimit`, validated by the compiler), else `allowanceFor`'s.
 */
export function ledgerFor(
  syntaxNodes: number,
  limit?: number,
  debit: Debit | null = null,
): WorkLedger {
  return new WorkLedger(testAllowance ?? limit ?? allowanceFor(syntaxNodes), debit);
}

/**
 * Test-only: runs `callback` with `allowance` as the allowance of every ledger `ledgerFor` makes inside it, so a test
 * can reach the budget's limits with small programs, also through a compile that passes no options down.
 */
export function withTestAllowance<T>(allowance: number, callback: () => T): T {
  if (testAllowance !== null) throw new Error("A test allowance is already active.");
  testAllowance = allowance;
  try {
    return callback();
  } finally {
    testAllowance = null;
  }
}
