import { PlanControlFlow } from "../../plan/control-flow.js";
import {
  instructionSourcePath,
  type InstructionPlan,
  type PlanSourceLocation,
} from "../../plan/model.js";
import { HANDLE_KINDS, HANDLE_MEMBERS, handleProperty } from "../../handle-members.js";
import { sourceSpanToPlanLocation } from "../../plan/source-location.js";
import type { SemanticRandomDrawKind } from "../../language-facts.js";
import type { SourceSpan } from "../../source.js";
import { GLOBAL_SCOPE_ID } from "../scopes/prepared-references.js";
import type {
  SerializableRuntimeRange,
  SerializableRuntimeValue,
} from "../../values/value-shapes.js";
import type { RuntimeSnapshot } from "../snapshot/state.js";
import { RUNTIME_DEBUG_TRACE_LIMITS } from "./debug-trace-limits.js";
import { previewOf } from "./debug-preview.js";

export { runtimeDebugPreview } from "./debug-preview.js";

export type RuntimeDebugRecordKind =
  /** `let`, a global, or a speaker got its first value. */
  | "declaration"
  /** `=`, `+=`, or `-=`, also of a property, an index, or a dict key, which gives the whole variable a new version. */
  | "assignment"
  /** A collection method changed a list, set, or dict in place. */
  | "mutation"
  /** A function call's argument, evaluated in the caller. */
  | "argument"
  /** A parameter got its argument or its default. */
  | "parameter"
  /** A `for` loop read its source; each round's variable comes from it. */
  | "loopSource"
  | "loopValue"
  /** A function returned a value to its caller. */
  | "return"
  /** An intermediate value the compiled code keeps between statements, such as a prepared message text. */
  | "temporary"
  /** The accepted answer of a question, choice, button, popup, or photo request, or a button's timeout. */
  | "input"
  | "load"
  /** A `save` or `delete` that changed the session's storage view. */
  | "storage"
  /** A draw from the session random generator. */
  | "random"
  /** The text one `${...}` placeholder added to a string. */
  | "interpolation"
  /** A `say` message, with the event sequence it was emitted with. */
  | "output"
  /**
   * A branch condition, `true` or `false`, that decided which way execution went; the writes on the side it took name
   * it as their `control`.
   */
  | "decision"
  /** `showImage` or `hideImage` set the Stage image. */
  | "image"
  /** A value whose origin the trace did not record; see its detail for why. */
  | "unrecorded";

export type RuntimeDebugRandomOperation = SemanticRandomDrawKind;

/**
 * Why a value has no recorded origin: `external` is supplied by the host, such as a configured global; `beforeDebug`
 * was set before this trace started; `restored` came with a restored checkpoint; `unavailable` may have been recorded
 * once, but older history has been dropped.
 */
export type RuntimeDebugUnrecordedReason = "external" | "beforeDebug" | "restored" | "unavailable";

export type RuntimeDebugRecordDetail =
  | {
      readonly kind: "random";
      readonly operation: RuntimeDebugRandomOperation;
      /** How many values the draw selected among, or `null` for `random()` and `chance`. */
      readonly choices: number | null;
      readonly range: {
        readonly start: number;
        readonly end: number;
        readonly inclusive: boolean;
      } | null;
      /** The number of the first draw since the trace began, counting from 1, and how many draws were made. */
      readonly firstDraw: number;
      readonly draws: number;
      /** The generator state before and after; no live writer gives `null`. */
      readonly stateBefore: number | null;
      readonly stateAfter: number | null;
      /**
       * Whether the host chose the outcome (`docs/runtime/DEBUGGING.md#controlled-randomness`); the generator drew
       * anyway.
       */
      readonly forced: boolean;
    }
  | {
      readonly kind: "input";
      readonly actionId: number;
      readonly actionKind: "interaction" | "capture";
      readonly interactionKind: string | null;
      readonly outcome: "completed" | "timedOut";
    }
  | {
      readonly kind: "load";
      readonly key: string;
      /** Whether the key was stored; when it was not, `defaultEvaluated` tells whether a default ran. */
      readonly found: boolean;
      readonly defaultEvaluated: boolean;
    }
  | {
      readonly kind: "storage";
      readonly key: string;
      readonly deleted: boolean;
      /** Set by a debugging tool's edit (`applyExternalStorageEdit`) rather than by the script. */
      readonly edited: boolean;
    }
  /**
   * The event that showed the text: a `say`, or, for an assignment, a message update, which names its message by the
   * sequence of its `say`.
   */
  | { readonly kind: "output"; readonly eventSequence: number; readonly messageId?: number }
  | {
      readonly kind: "call";
      readonly functionName: string;
      readonly parameter: string | null;
      /** A parameter that got its default value. */
      readonly defaulted: boolean;
    }
  | { readonly kind: "unrecorded"; readonly reason: RuntimeDebugUnrecordedReason };

/** A one-based source location in a package file. */
export interface RuntimeDebugLocation {
  readonly path: string;
  readonly line: number;
  readonly column: number;
  readonly endLine: number;
  readonly endColumn: number;
}

/** A cause of a record. A dependency that is no longer retained shows as expired: its history has been dropped. */
export interface RuntimeDebugDependency {
  readonly id: number;
  readonly retained: boolean;
}

/** A detached, JSON-safe view of one trace record. */
export interface RuntimeDebugRecord {
  readonly id: number;
  readonly epoch: number;
  readonly kind: RuntimeDebugRecordKind;
  /** The variable, function, or storage key the record is about, or `null`. */
  readonly target: string | null;
  readonly location: RuntimeDebugLocation | null;
  readonly sceneTimeMs: number;
  /** The value then, in `say` notation, cut to the preview limit; `null` when the record holds no value. */
  readonly preview: string | null;
  readonly previewTruncated: boolean;
  readonly dependencies: readonly RuntimeDebugDependency[];
  /** Further causes beyond the dependency limit, which were not kept. */
  readonly omittedDependencies: number;
  readonly detail: RuntimeDebugRecordDetail | null;
  /** The variable whose version the record is, for `variableRecord`: a scope ID or `"global"`, and its name. */
  readonly variable: { readonly scope: number | "global"; readonly name: string } | null;
  /**
   * For a write, message, Stage image, or decision: the innermost branch decision of the same call on whose taken side
   * it happened, or `null`. See `docs/runtime/DEBUGGING.md#debug-trace` for the branches.
   */
  readonly control: RuntimeDebugDependency | null;
}

/** How the current epoch began: from Start, from a restored checkpoint, or by attaching to a running session. */
export type RuntimeDebugTraceOrigin = "start" | "restore" | "attach";

export interface RuntimeDebugTraceStatus {
  readonly epoch: number;
  readonly origin: RuntimeDebugTraceOrigin;
  /** `false` after a recording failure, until the next `reset`. */
  readonly recording: boolean;
  readonly failure: string | null;
  readonly records: number;
  /** The oldest and newest retained record IDs, or `null` without records; IDs in between are consecutive. */
  readonly firstRecord: number | null;
  readonly lastRecord: number | null;
  /**
   * The ID the next record gets, also once records were released or dropped: the records that an instruction or an
   * operation makes have the IDs from this value before it up to, but not including, this value after it.
   */
  readonly nextRecord: number;
  readonly accountedBytes: number;
  /** Whether older records of this epoch have been dropped. */
  readonly truncated: boolean;
  /** Random draws recorded in this epoch. */
  readonly draws: number;
  /**
   * The generator state when the epoch began: the session's seed after Start, otherwise the restored or current state.
   * `null` before the first operation.
   */
  readonly rngAnchorState: number | null;
  /**
   * The sequence the first event of this epoch has or will have: earlier messages were shown before the epoch began.
   * `null` before the first operation.
   */
  readonly firstEventSequence: number | null;
  /**
   * Whether this epoch set the Stage image, with `showImage` or `hideImage`: without a `stageImageRecord()`, an image
   * this epoch set had its record dropped, and any other was set before the epoch began.
   */
  readonly stageImageSet: boolean;
}

export interface RuntimeDebugTraceOptions {
  readonly maxRecords?: number;
  readonly maxAccountedBytes?: number;
  /** `false` keeps no value previews: every record's `preview` is `null`. */
  readonly previews?: boolean;
  /**
   * The dependencies a record keeps, a positive integer or `Infinity` for all of them; by default
   * `RUNTIME_DEBUG_TRACE_LIMITS.maxDependencies`.
   */
  readonly maxDependencies?: number;
}

type TraceSpan = PlanSourceLocation | SourceSpan;

/**
 * The store of each context, kept here rather than on the context, so that nothing a host holds reaches a store, which
 * runtime operations hand their state.
 */
const stores = new WeakMap<RuntimeDebugContext, TraceStore>();

/**
 * What a shared draw records into a trace (`expression-rules/draws.ts`, `random/`, a timer's round): its draw whole, by its
 * sampler (`sampled`), and a tag query's read of the photos (`readState`).
 */
export type DrawRecorder = Pick<TraceStore, "readState" | "sampled">;

/** One draw as its sampler took it: what its record holds; the states `null` where the host injected the source. */
interface DrawFacts {
  readonly operation: RuntimeDebugRandomOperation;
  readonly span: TraceSpan | null;
  readonly choices: number | null;
  readonly range: SerializableRuntimeRange | null;
  readonly stateBefore: number | null;
  readonly stateAfter: number | null;
  readonly draws: number;
}

/**
 * A sampler's resolution of its draw: the result, whether the host chose it or a replay restored it (`forced`), and
 * what it selected (`shown`), read only where the record keeps a preview; `null` for a draw that previews nothing.
 */
interface DrawOutcome<T> {
  readonly result: T;
  readonly forced: boolean;
  readonly shown: (() => SerializableRuntimeValue) | null;
}

/**
 * One draw recorded, resolved and settled in one call (#3027 step 7): the branch hands over only its result and what
 * it selected, so it cannot complete or mark another draw's record. Without a trace or a number drawn (`facts`
 * `null`), the resolution alone.
 */
export function sampleDraw<T>(
  trace: DrawRecorder | null,
  facts: DrawFacts | null,
  resolve: () => DrawOutcome<T>,
): T {
  return trace === null || facts === null ? resolve().result : trace.sampled(facts, resolve);
}

/** The store of `context`, or `undefined` for a context of another copy of this module. */
export function traceStoreOf(context: RuntimeDebugContext): TraceStore | undefined {
  return stores.get(context);
}

/**
 * What an operation's trace anchors at: a session of generated code's anchor, a new one after each of its operations,
 * which has no instruction counter (`open`'s `fresh` says whether the session is a Start's that ran nothing yet) and
 * gives the scopes and calls it still has (`#prune`).
 */
export interface TraceAnchor extends Pick<
  RuntimeSnapshot,
  "status" | "rng" | "nextEventSequence" | "currentSessionTimeMs"
> {
  /** The scope IDs and call IDs the session still has, which a pruning keeps the index entries of. */
  owners(): { readonly scopes: ReadonlySet<number>; readonly calls: ReadonlySet<number> };
}

/**
 * An opt-in record of why runtime values have the values they have: a host-owned sidecar that runtime operations
 * receive through their optional `debugTrace` option. It observes values the operation computes anyway; it never
 * evaluates, draws random numbers, or reads storage itself, and it is not part of snapshots, events, or checkpoints.
 * See `docs/runtime/DEBUGGING.md#debug-trace`.
 */
export class RuntimeDebugContext {
  readonly #store: TraceStore;

  public constructor(options: RuntimeDebugTraceOptions = {}) {
    const maxDependencies = options.maxDependencies;
    this.#store = new TraceStore(
      positiveLimit(options.maxRecords, RUNTIME_DEBUG_TRACE_LIMITS.maxRecords),
      positiveLimit(options.maxAccountedBytes, RUNTIME_DEBUG_TRACE_LIMITS.maxAccountedBytes),
      options.previews !== false,
      maxDependencies === Infinity
        ? Infinity
        : positiveLimit(maxDependencies, RUNTIME_DEBUG_TRACE_LIMITS.maxDependencies),
    );
    stores.set(this, this.#store);
  }

  /**
   * Begins a new epoch, dropping every record: `start` before a session starts, `restore` before a restored session
   * runs. The next operation anchors the epoch at its snapshot.
   */
  public reset(origin: "start" | "restore"): void {
    this.#store.reset(origin);
  }

  public status(): RuntimeDebugTraceStatus {
    return this.#store.status();
  }

  /** A retained record of the current epoch, or `null`. */
  public record(id: number): RuntimeDebugRecord | null {
    return this.#store.view(id);
  }

  /**
   * Releases the retained records up to ID `upTo`, which the host has read, except that the version index keeps naming
   * them, so record IDs and dependencies stay those of a trace that releases nothing. `variableRecord` may then give
   * `null` for a scope that the snapshot no longer has. Between operations, also after one threw, and in an instruction
   * observer it releases them; while an operation otherwise runs, as in a builtin, nothing.
   */
  public release(upTo: number): void {
    if (typeof upTo !== "number") throw new TypeError("release takes a record ID.");
    this.#store.release(upTo);
  }

  public outputRecord(eventSequence: number): number | null {
    return this.#store.outputRecord(eventSequence);
  }

  /** The newest retained output records, newest first. */
  public outputs(limit = 20): readonly number[] {
    return this.#store.newest("output", limit);
  }

  /**
   * The `limit` messages whose `say` or text changes the trace retains most recently, newest message first, each as the
   * record of the latest of them: what each message shows now, as far as the trace knows.
   */
  public recentMessages(limit = 20): readonly number[] {
    return this.#store.recentMessages(limit);
  }

  /** The record of a variable's current version: a scope ID from the snapshot, or `"global"`. */
  public variableRecord(scope: number | "global", name: string): number | null {
    return this.#store.current(bindingKey(scope === "global" ? GLOBAL_SCOPE_ID : scope, name));
  }

  /** The record of the current version of a stored key in the session's storage view, if this epoch wrote it. */
  public storageRecord(key: string): number | null {
    return this.#store.current(storageKeyOf(key));
  }

  /** The record of the `showImage` or `hideImage` that set the current Stage image. */
  public stageImageRecord(): number | null {
    return this.#store.stageImage();
  }
}

/** Causes collected while values are evaluated, deduplicated and capped. */
export interface DebugDependencies {
  ids: number[];
  omitted: number;
  /** The IDs as a set, once there are more than a scan checks quickly. */
  seen?: Set<number> | undefined;
  /**
   * IDs that come before `ids`, last first, put in front by a merge. An ID may come again later, where it does not
   * count: `settled` gives the IDs in order, each once.
   */
  front?: number[] | undefined;
}

export function emptyDependencies(): DebugDependencies {
  return { ids: [], omitted: 0 };
}

interface TraceRecord {
  readonly id: number;
  readonly kind: RuntimeDebugRecordKind;
  readonly key: string | null;
  readonly target: string | null;
  readonly instruction: number | null;
  readonly span: PlanSourceLocation | null;
  readonly sceneTimeMs: number;
  preview: string | null;
  previewTruncated: boolean;
  readonly dependencies: readonly number[];
  readonly omitted: number;
  detail: RuntimeDebugRecordDetail | null;
  readonly control: number | null;
  bytes: number;
  /** Further index keys that name this record, dropped with it. */
  aliases: string[] | null;
}

/**
 * What a released record leaves while the version index may still name it: its ID and keys, so that the bounds drop
 * those entries with it, and staging still finds the version it would restore.
 */
class ReleasedRecord {
  public constructor(
    public readonly id: number,
    public readonly key: string | null,
    public aliases: string[] | null,
    public bytes: number,
  ) {}
}

/** A branch decision while execution is on the side it took: `[start, end)` of call frame `frame`. */
interface Decision {
  readonly serial: number;
  readonly frame: number;
  readonly start: number;
  readonly end: number;
  readonly instruction: number;
  readonly sceneTimeMs: number;
  readonly value: boolean;
  readonly deps: DebugDependencies;
  /**
   * The decision it was made inside of, in the same call, while that one is kept: a dropped decision is unlinked from
   * the ones it enclosed, so the kept decisions are all that stays reachable.
   */
  parent: Decision | null;
  /** Whether it is still kept. */
  kept: boolean;
  /** Its record, once a write names it. */
  id: number | null;
}

/** Whether a record of each kind names the decision it happened under. */
const CONTROLLED: Readonly<Record<RuntimeDebugRecordKind, boolean>> = {
  declaration: true,
  assignment: true,
  mutation: true,
  argument: false,
  parameter: false,
  loopSource: false,
  loopValue: false,
  return: true,
  temporary: false,
  input: false,
  load: false,
  storage: true,
  random: false,
  interpolation: false,
  output: true,
  decision: false,
  image: true,
  unrecorded: false,
};

/**
 * Decisions kept at once, with everything they reach; deeper nesting, a long chain of unmatched cases, or decisions of
 * calls that never returned to them drop the oldest.
 */
const MAX_DECISIONS = 256;

interface Stage {
  readonly nextId: number;
  readonly decisionSerial: number;
  readonly draws: number;
  readonly pendingStorage: TraceStore["pendingStorage"];
  readonly stageImageId: number | null;
  readonly stageImageSet: boolean;
  readonly lastRandom: TraceRecord | null;
  readonly versions: Map<string, number | undefined>;
  readonly outputs: number[];
  /** The stage this one is staged inside, such as a `say` inside an instruction that a random draw may undo. */
  readonly outer: Stage | null;
}

/**
 * Bytes counted for a record besides its text, for a version-index entry besides its key, and for a released record
 * that the index still names.
 */
const RECORD_OVERHEAD_BYTES = 160;
const INDEX_OVERHEAD_BYTES = 48;
const RELEASED_RECORD_BYTES = 32;

/** Dependency lists up to this length are deduplicated by a scan; an uncapped longer one uses a set. */
const SCANNED_DEPENDENCIES = 32;

/**
 * The recorder behind a `RuntimeDebugContext`. Every recording method is guarded: a failure stops recording and is
 * reported in `status()`, and never reaches the script's execution.
 */
export class TraceStore {
  /**
   * The queue from `#head` on: released records up to `#retained`, as stubs while the index may name them and empty
   * slots otherwise, then retained records. Dropped slots before `#head` are emptied so their data can be released.
   */
  #records: (TraceRecord | ReleasedRecord | undefined)[] = [];
  #head = 0;
  #retained = 0;
  #nextId = 1;
  #bytes = 0;
  #versions = new Map<string, number>();
  /** The index size at which a release prunes it next: twice what the last pruning left. */
  #pruneAt = 0;
  #outputs = new Map<number, number>();
  #stageImageId: number | null = null;
  #stageImageSet = false;
  pendingStorage: {
    readonly actionId: number;
    readonly key: string;
    readonly value: SerializableRuntimeValue;
    readonly instruction: number;
    readonly deps: DebugDependencies;
    readonly control: number | null;
  } | null = null;
  #lastRandom: TraceRecord | null = null;
  #stage: Stage | null = null;
  /** Whether an operation records now, from `open` to `close`. */
  #operating = false;

  #epoch = 0;
  #origin: RuntimeDebugTraceOrigin = "attach";
  #pendingOrigin: "start" | "restore" | null = null;
  #truncated = false;
  #draws = 0;
  #rngAnchorState: number | null = null;
  #firstEventSequence: number | null = null;
  #failure: string | null = null;
  /** Its `plan` is the one the trace records. */
  #flow: PlanControlFlow | null = null;
  /** The file of each instruction whose location a view gave, by index: finding one searches the plan's files. */
  #paths: string[] = [];
  #last: WeakRef<TraceAnchor> | null = null;

  /** Where records are attributed now: an instruction, and the call frame that runs it when the engine runs it. */
  #instruction: number | null = null;
  #frame: number | null = null;
  #sceneTimeMs = 0;
  /** Decisions whose taken side execution may still be on, innermost last. */
  #decisions: Decision[] = [];
  #decisionSerial = 0;
  /** The collector of the value being evaluated now. */
  acc: DebugDependencies = emptyDependencies();

  public constructor(
    private readonly maxRecords: number,
    private readonly maxBytes: number,
    private readonly previews: boolean,
    private readonly maxDependencies: number,
  ) {}

  reset(origin: "start" | "restore"): void {
    this.#operating = false;
    this.#clear();
    this.#epoch += 1;
    this.#pendingOrigin = origin;
    this.#last = null;
    this.#failure = null;
  }

  open(plan: InstructionPlan, snapshot: TraceAnchor, fresh?: boolean): boolean {
    if (this.#failure !== null) return false;
    try {
      const continues =
        this.#pendingOrigin === null &&
        this.#flow?.plan === plan &&
        this.#last?.deref() === snapshot;
      if (!continues) {
        // Another plan, an anchor that is not the last result, or an explicit reset: earlier links cannot be trusted.
        const origin = this.#pendingOrigin ?? (fresh === true ? "start" : "attach");
        // A reset already began the epoch.
        if (this.#pendingOrigin === null) {
          this.#clear();
          this.#epoch += 1;
        }
        this.#origin = origin;
        this.#pendingOrigin = null;
        this.#flow = new PlanControlFlow(plan);
        this.#rngAnchorState = snapshot.rng.state;
        this.#firstEventSequence = snapshot.nextEventSequence;
      }
      this.#sceneTimeMs = snapshot.currentSessionTimeMs;
      this.#instruction = null;
      this.acc = emptyDependencies();
      this.#operating = true;
      return true;
    } catch (error) {
      this.#fail(error);
      return false;
    }
  }

  close(snapshot: TraceAnchor): void {
    this.#operating = false;
    if (this.#failure !== null) return;
    this.#last = new WeakRef(snapshot);
    while (this.#stage !== null) this.#endStage(this.#stage);
  }

  /** Ends an operation that threw: its records stay as far as it got, and the stages it left open end. */
  abandon(): void {
    this.#operating = false;
    if (this.#failure !== null) return;
    while (this.#stage !== null) this.#endStage(this.#stage);
  }

  #clear(): void {
    this.#records = [];
    this.#head = 0;
    this.#retained = 0;
    this.#bytes = 0;
    this.#versions = new Map();
    this.#pruneAt = 0;
    this.#outputs = new Map();
    this.#stageImageId = null;
    this.#stageImageSet = false;
    this.pendingStorage = null;
    this.#lastRandom = null;
    this.#stage = null;
    this.#truncated = false;
    this.#draws = 0;
    this.#rngAnchorState = null;
    this.#firstEventSequence = null;
    this.#flow = null;
    this.#paths = [];
    this.#decisions = [];
    this.acc = emptyDependencies();
  }

  /** A generated session's handoff went wrong; the trace fails, the play goes on. */
  fail(reason: string): void {
    if (this.#failure === null) this.#fail(new Error(reason));
  }

  #fail(error: unknown): void {
    this.#failure = error instanceof Error ? error.message : String(error);
    this.#records = [];
    this.#head = 0;
    this.#retained = 0;
    this.#bytes = 0;
    this.#versions = new Map();
    this.#outputs = new Map();
    this.#stageImageId = null;
    this.#stage = null;
    this.#decisions = [];
  }

  /**
   * Attributes the following records to an instruction at a scene time, with a fresh collector. The engine also passes
   * the call `frame` running the instruction: a decision of that call ends once execution is outside the side it took.
   */
  at(instruction: number | null, sceneTimeMs: number, frame: number | null = null): void {
    this.#instruction = instruction;
    this.#frame = frame;
    this.#sceneTimeMs = sceneTimeMs;
    this.acc = emptyDependencies();
    if (frame === null || instruction === null || this.#decisions.length === 0) return;
    // Running calls have increasing IDs, the running one the highest, so a decision of a higher ID belongs to a call
    // that returned. Compacted in place: this runs for every instruction.
    const decisions = this.#decisions;
    let kept = 0;
    for (const decision of decisions)
      if (
        decision.frame < frame ||
        (decision.frame === frame && decision.start <= instruction && instruction < decision.end)
      )
        decisions[kept++] = decision;
      else decision.kept = false;
    if (kept === decisions.length) return;
    decisions.length = kept;
    this.#unlinkDropped();
  }

  /**
   * A `jumpIfFalse` at the current instruction decided `value`, with the condition's causes collected. Taken, it runs
   * up to its `target`; not taken, it runs from `target` up to where the jump just before it skips to, when that jump
   * ends the taken side of the same construct: an if with an else, a switch case, or an `or`. A nested construct's jump
   * does not enclose the condition's `span`, so it never counts.
   */
  branch(value: boolean, target: number, span: PlanSourceLocation): void {
    const index = this.#instruction;
    const flow = this.#flow;
    if (this.#failure !== null || index === null || this.#frame === null || flow === null) return;
    try {
      if (value) {
        this.#decide(value, index + 1, target);
        return;
      }
      const [skip] = flow.successors(target - 1);
      if (skip?.edge.kind !== "jump" || skip.target === null || skip.target <= target) return;
      if (encloses(flow.plan.instructions[target - 1]!.span, span))
        this.#decide(value, target, skip.target);
    } catch (error) {
      this.#fail(error);
    }
  }

  /** A `while` condition at the current instruction was true: this round runs up to the loop's `end`. */
  loopRound(end: number): void {
    const index = this.#instruction;
    if (this.#failure !== null || index === null || this.#frame === null) return;
    try {
      this.#decide(true, index + 1, end);
    } catch (error) {
      this.#fail(error);
    }
  }

  #decide(value: boolean, start: number, end: number): void {
    if (start >= end) return;
    this.#decisionSerial += 1;
    this.#decisions.push({
      serial: this.#decisionSerial,
      frame: this.#frame!,
      start,
      end,
      instruction: this.#instruction!,
      sceneTimeMs: this.#sceneTimeMs,
      value,
      deps: copyDependencies(this.acc),
      parent: this.#innermost(),
      kept: true,
      id: null,
    });
    if (this.#decisions.length > MAX_DECISIONS) {
      this.#decisions.shift()!.kept = false;
      this.#unlinkDropped();
    }
  }

  /** Unlinks kept decisions from dropped ones, which leaves the dropped ones unreachable and unrecordable. */
  #unlinkDropped(): void {
    for (const decision of this.#decisions)
      if (decision.parent !== null && !decision.parent.kept) decision.parent = null;
  }

  /** The innermost decision of the running call; `at` keeps only those whose taken side holds the instruction. */
  #innermost(): Decision | null {
    if (this.#frame === null) return null;
    for (let index = this.#decisions.length - 1; index >= 0; index -= 1)
      if (this.#decisions[index]!.frame === this.#frame) return this.#decisions[index]!;
    return null;
  }

  /** The record of the innermost decision of the running call, recorded with the decisions around it on first use. */
  #control(): number | null {
    const innermost = this.#innermost();
    if (innermost === null) return null;
    const unrecorded: Decision[] = [];
    let decision: Decision | null = innermost;
    while (decision !== null && decision.id === null) {
      unrecorded.push(decision);
      decision = decision.parent;
    }
    for (let index = unrecorded.length - 1; index >= 0; index -= 1) {
      const outer = unrecorded[index]!;
      outer.id = this.#append(
        "decision",
        null,
        null,
        outer.value,
        true,
        outer.deps,
        null,
        null,
        outer.parent?.id ?? null,
        outer,
      );
    }
    return innermost.id;
  }

  /** Collects into a fresh collector and returns the previous one, for `pop`. */
  push(): DebugDependencies {
    const previous = this.acc;
    this.acc = emptyDependencies();
    return previous;
  }

  /** Returns to `previous`, adding what was collected meanwhile to it, and returns what was collected. */
  pop(previous: DebugDependencies): DebugDependencies {
    const inner = this.acc;
    this.acc = previous;
    if (this.#failure === null) addAll(previous, inner, this.#limit());
    return inner;
  }

  /**
   * Makes `deps` the collector of the frame being evaluated after `child` finished, which it adds. Into an empty
   * collector, the finished child's causes move instead of being copied, and a few causes go in front of a child's many
   * instead of the many after the few. A merge therefore costs the shorter side, so an expression nested on either side
   * collects in work proportional to its causes.
   */
  focus(deps: DebugDependencies, child: DebugDependencies | null, merge: boolean): void {
    if (child !== null && merge && this.#failure === null) {
      if (deps.ids.length > 0 || deps.front !== undefined || deps.omitted > 0) {
        if (child !== deps && precedes(deps, child, this.#limit())) {
          prepend(deps, child);
          adopt(deps, child);
        } else addAll(deps, child, this.#limit());
      } else if (child !== deps) adopt(deps, child);
    }
    this.acc = deps;
  }

  /** Replaces what the current value depends on by one record that already depends on it. */
  replace(id: number | null): void {
    if (id === null) return;
    this.acc.ids.length = 0;
    this.acc.omitted = 0;
    this.acc.seen = undefined;
    this.acc.front = undefined;
    this.acc.ids.push(id);
  }

  /**
   * A read of a binding that already has a recorded version, added to the current collector: `false` when none names
   * it, for the caller to read it with its value (`readBinding`), which only then needs a preview. A failed trace
   * reads nothing and answers `true`.
   */
  readKnownBinding(scopeId: number, name: string): boolean {
    if (this.#failure !== null) return true;
    const id = this.#versions.get(bindingKey(scopeId, name));
    if (id === undefined) return false;
    this.#add(this.acc, id);
    return true;
  }

  readBinding(scopeId: number, name: string, value: SerializableRuntimeValue): void {
    this.#read(bindingKey(scopeId, name), name, value);
  }

  /** A read of a temporary that has a recorded version (`readKnownBinding`'s counterpart). */
  readKnownTemporary(callFrameId: number, temporaryId: number): boolean {
    if (this.#failure !== null) return true;
    const id = this.#versions.get(temporaryKey(callFrameId, temporaryId));
    if (id === undefined) return false;
    this.#add(this.acc, id);
    return true;
  }

  readTemporary(callFrameId: number, temporaryId: number, value: SerializableRuntimeValue): void {
    this.#read(temporaryKey(callFrameId, temporaryId), null, value);
  }

  readStorage(key: string): boolean {
    // A key longer than a preview is never indexed, so it is not looked up either.
    if (this.#failure !== null || key.length > RUNTIME_DEBUG_TRACE_LIMITS.maxPreviewCharacters)
      return false;
    const id = this.#versions.get(storageKeyOf(key));
    if (id !== undefined) this.#add(this.acc, id);
    return id !== undefined;
  }

  #read(key: string, target: string | null, value: SerializableRuntimeValue): void {
    if (this.#failure !== null) return;
    try {
      let id = this.#versions.get(key);
      if (id === undefined) id = this.#unrecorded(key, target, value);
      this.#add(this.acc, id);
    } catch (error) {
      this.#fail(error);
    }
  }

  #unrecorded(key: string | null, target: string | null, value: SerializableRuntimeValue): number {
    const reason: RuntimeDebugUnrecordedReason = this.#truncated
      ? "unavailable"
      : this.#origin === "start"
        ? "external"
        : this.#origin === "restore"
          ? "restored"
          : "beforeDebug";
    return this.#append(
      "unrecorded",
      key,
      target,
      value,
      true,
      emptyDependencies(),
      null,
      Object.freeze({ kind: "unrecorded", reason }),
    );
  }

  /** Records a value written to `key` (or to nothing) with the current collector as its causes. */
  write(
    kind: RuntimeDebugRecordKind,
    key: string | null,
    target: string | null,
    value: SerializableRuntimeValue,
    span: TraceSpan | null = null,
    detail: RuntimeDebugRecordDetail | null = null,
    deps: DebugDependencies = this.acc,
    control?: number | null,
  ): number | null {
    if (this.#failure !== null) return null;
    try {
      return this.#append(kind, key, target, value, true, deps, span, detail, control);
    } catch (error) {
      this.#fail(error);
      return null;
    }
  }

  writeBinding(
    kind: RuntimeDebugRecordKind,
    scopeId: number,
    name: string,
    value: SerializableRuntimeValue,
    detail: RuntimeDebugRecordDetail | null = null,
    deps: DebugDependencies = this.acc,
    span: TraceSpan | null = null,
  ): number | null {
    return this.write(kind, bindingKey(scopeId, name), name, value, span, detail, deps);
  }

  writeTemporary(
    callFrameId: number,
    temporaryId: number,
    value: SerializableRuntimeValue,
    kind: RuntimeDebugRecordKind = "temporary",
    detail: RuntimeDebugRecordDetail | null = null,
  ): number | null {
    return this.write(kind, temporaryKey(callFrameId, temporaryId), null, value, null, detail);
  }

  /**
   * A temporary that only copies one value: it gets that value's record instead of a record of its own, so a chain of
   * compiled copies does not stand between a value and its cause.
   */
  copyTemporary(callFrameId: number, temporaryId: number, value: SerializableRuntimeValue): void {
    if (this.#failure !== null) return;
    const ids = settled(this.acc);
    if (ids.length !== 1 || this.acc.omitted !== 0) {
      this.writeTemporary(callFrameId, temporaryId, value);
      return;
    }
    if (!this.alias(temporaryKey(callFrameId, temporaryId), ids[0]!))
      this.writeTemporary(callFrameId, temporaryId, value);
  }

  /** Makes `key` name retained record `id` too; `false` when that record is no longer retained. */
  alias(key: string, id: number | null): boolean {
    if (this.#failure !== null || id === null) return false;
    try {
      const source = this.#find(id);
      if (source === undefined) return false;
      if (this.#versions.get(key) === source.id) return true;
      // The alias is accounted to its record, so it is dropped with it and counts toward the bounds.
      (source.aliases ??= []).push(key);
      const bytes = 16 + key.length * 2;
      source.bytes += bytes;
      this.#bytes += bytes;
      this.#index(key, source.id);
      this.#evict();
      return true;
    } catch (error) {
      this.#fail(error);
      return false;
    }
  }

  /**
   * A change of runtime state outside variables, such as a speaker or timer (`base`): one property, the timed
   * properties that a timer or media method changes, or the whole state. The change sets what it covers, so it does not
   * depend on the version it replaces, except for state that `accumulates`, such as the tagged photos. Gives the
   * change's record.
   */
  writeState(
    kind: "declaration" | "assignment" | "mutation",
    base: string,
    part: StatePart,
    target: string,
    value: SerializableRuntimeValue,
    span: TraceSpan | null = null,
    accumulates = false,
  ): number | null {
    if (this.#failure !== null) return null;
    const key = partKey(base, part);
    if (accumulates) {
      const previous = this.#versions.get(key);
      if (previous !== undefined) this.#add(this.acc, previous);
    }
    return this.write(kind, key, target, value, span);
  }

  /**
   * A read of runtime state outside variables, of one `property` or, with `null`, of the state as a whole: the newest
   * recorded change that sets it. With `unknown`, an unrecorded state reads as an unrecorded origin; otherwise it adds
   * nothing, because the value naming the state already explains its creation.
   */
  readState(
    base: string,
    property: string | null,
    target: string | null,
    value: SerializableRuntimeValue,
    unknown: boolean,
  ): void {
    if (this.#failure !== null) return;
    try {
      let id = this.#versions.get(base);
      const newer = (key: string) => {
        const candidate = this.#versions.get(key);
        if (candidate !== undefined && (id === undefined || candidate > id)) id = candidate;
      };
      if (property !== null) newer(partKey(base, { property }));
      if (property === null || TIMED_PROPERTIES.has(property)) newer(partKey(base, "timed"));
      if (id !== undefined) this.#add(this.acc, id);
      else if (unknown) this.#add(this.acc, this.#unrecorded(base, target, value));
    } catch (error) {
      this.#fail(error);
    }
  }

  /** Points `key` at record `id`, undone with a rolled-back stage. */
  #index(key: string, id: number): void {
    const stage = this.#stage;
    if (stage !== null && !stage.versions.has(key)) {
      stage.versions.set(key, this.#versions.get(key));
      this.#bytes += undoBytes(key);
    }
    if (!this.#versions.has(key)) this.#bytes += INDEX_OVERHEAD_BYTES + key.length * 2;
    this.#versions.set(key, id);
  }

  argument(
    callFrameId: number,
    functionName: string,
    parameter: string,
    value: SerializableRuntimeValue,
    deps: DebugDependencies,
  ): void {
    this.write(
      "argument",
      argumentKey(callFrameId, parameter),
      parameter,
      value,
      null,
      Object.freeze({ kind: "call", functionName, parameter, defaulted: false }),
      deps,
    );
  }

  /** A supplied parameter, which depends only on its argument. */
  suppliedParameter(
    callFrameId: number,
    scopeId: number,
    functionName: string,
    parameter: string,
    value: SerializableRuntimeValue,
  ): void {
    if (this.#failure !== null) return;
    const deps = emptyDependencies();
    this.#readKey(deps, argumentKey(callFrameId, parameter), parameter, value);
    this.writeBinding(
      "parameter",
      scopeId,
      parameter,
      value,
      Object.freeze({ kind: "call", functionName, parameter, defaulted: false }),
      deps,
    );
  }

  /** Adds the current version of `key` to `deps`, first recording that it is unknown when it is. */
  #readKey(
    deps: DebugDependencies,
    key: string | null,
    target: string | null,
    value: SerializableRuntimeValue,
  ): void {
    try {
      const id = key === null ? undefined : this.#versions.get(key);
      this.#add(deps, id ?? this.#unrecorded(key, target, value));
    } catch (error) {
      this.#fail(error);
    }
  }

  /** A loop variable of one round, which comes from the loop's source as read when the loop started. */
  loopValue(
    loopKey: string,
    // A session of generated code gives its source's preview only where no loop source record names it (#3027 step 7).
    source: SerializableRuntimeValue | (() => SerializableRuntimeValue),
    scopeId: number,
    name: string,
    value: SerializableRuntimeValue,
  ): void {
    if (this.#failure !== null) return;
    const deps = emptyDependencies();
    this.#readKey(
      deps,
      loopKey,
      null,
      typeof source === "function" ? (this.#versions.has(loopKey) ? null : source()) : source,
    );
    this.writeBinding("loopValue", scopeId, name, value, null, deps);
  }

  random(
    operation: RuntimeDebugRandomOperation,
    span: TraceSpan | null,
    choices: number | null,
    range: SerializableRuntimeRange | null,
    stateBefore: number | null,
    stateAfter: number | null,
    draws = 1,
  ): void {
    if (this.#failure !== null) return;
    try {
      const firstDraw = this.#draws + 1;
      this.#draws += draws;
      const id = this.#append(
        "random",
        null,
        null,
        null,
        false,
        emptyDependencies(),
        span,
        Object.freeze({
          kind: "random",
          operation,
          choices,
          range:
            range === null
              ? null
              : Object.freeze({ start: range.start, end: range.end, inclusive: range.inclusive }),
          firstDraw,
          draws,
          stateBefore,
          stateAfter,
          forced: false,
        }),
      );
      this.#lastRandom = this.#retainedRecord(id) ?? null;
      this.#add(this.acc, id);
    } catch (error) {
      this.#fail(error);
    }
  }

  /** A sampler's draw (`sampleDraw`): its record, then its resolution, then that record's forced mark and preview. */
  sampled<T>(facts: DrawFacts, resolve: () => DrawOutcome<T>): T {
    this.random(
      facts.operation,
      facts.span,
      facts.choices,
      facts.range,
      facts.stateBefore,
      facts.stateAfter,
      facts.draws,
    );
    const record = this.#lastRandom;
    // A fault or a pause in the resolution keeps the natural draw's record.
    const outcome = resolve();
    if (record === null || this.#failure !== null || this.#find(record.id) !== record)
      return outcome.result;
    if (outcome.forced && record.detail?.kind === "random")
      record.detail = Object.freeze({ ...record.detail, forced: true });
    if (outcome.shown !== null) {
      let shown: SerializableRuntimeValue | null = null;
      // The selection is read only for the preview, under the trace's guard, as its formatting is.
      if (this.previews)
        try {
          shown = outcome.shown();
        } catch (error) {
          this.#fail(error);
          return outcome.result;
        }
      this.#lastRandom = record;
      this.randomResult(shown);
    }
    return outcome.result;
  }

  /** The value the last draw selected or produced. */
  randomResult(value: SerializableRuntimeValue): void {
    const record = this.#lastRandom;
    if (this.#failure !== null || record === null) return;
    if (!this.previews) {
      this.#lastRandom = null;
      return;
    }
    try {
      const preview = previewOf(value);
      const grown = 2 * (preview.text.length - (record.preview?.length ?? 0));
      record.preview = preview.text;
      record.previewTruncated = preview.truncated;
      record.bytes += grown;
      this.#bytes += grown;
      this.#lastRandom = null;
      this.#evict();
    } catch (error) {
      this.#fail(error);
    }
  }

  /** The text one `${...}` placeholder added: its causes were collected in `child`; the string depends on it. */
  interpolation(child: DebugDependencies, text: string, span: TraceSpan): void {
    const id = this.write("interpolation", null, null, text, span, null, child);
    if (id !== null) this.#add(this.acc, id);
  }

  load(
    key: string,
    found: boolean,
    defaultEvaluated: boolean,
    value: SerializableRuntimeValue,
    span: TraceSpan,
  ): void {
    if (this.#failure !== null) return;
    this.replace(
      this.write(
        "load",
        null,
        clip(key),
        value,
        span,
        Object.freeze({ kind: "load", key: clip(key), found, defaultEvaluated }),
      ),
    );
  }

  /** A write to the session's storage view: the script's, or a debugging tool's edit, which has no causes. */
  storage(
    key: string,
    value: SerializableRuntimeValue,
    edited = false,
    control: number | null | undefined = undefined,
  ): void {
    // A key longer than a preview is not indexed: a later load of it shows no recorded save.
    this.write(
      "storage",
      key.length > RUNTIME_DEBUG_TRACE_LIMITS.maxPreviewCharacters ? null : storageKeyOf(key),
      clip(key),
      value,
      null,
      Object.freeze({ kind: "storage", key: clip(key), deleted: value === null, edited }),
      edited ? emptyDependencies() : this.acc,
      edited ? null : control,
    );
  }

  /** A persistent write waits for the host; its causes and the decision it happens under wait with it. */
  awaitStorage(actionId: number, key: string, value: SerializableRuntimeValue): void {
    if (this.#failure !== null || this.#instruction === null) return;
    try {
      this.pendingStorage = {
        actionId,
        key,
        value,
        instruction: this.#instruction,
        deps: copyDependencies(this.acc),
        control: this.#control(),
      };
    } catch (error) {
      this.#fail(error);
    }
  }

  storageSettled(actionId: number, stored: boolean): void {
    const pending = this.pendingStorage;
    if (this.#failure !== null || pending?.actionId !== actionId) return;
    this.pendingStorage = null;
    if (!stored) return;
    this.#instruction = pending.instruction;
    this.acc = pending.deps;
    this.storage(pending.key, pending.value, false, pending.control);
  }

  output(eventSequence: number, text: string, deps: DebugDependencies): void {
    const id = this.write(
      "output",
      null,
      null,
      text,
      null,
      Object.freeze({ kind: "output", eventSequence }),
      deps,
    );
    // An output larger than the budget is dropped at once and gets no index entry.
    if (id === null || this.#find(id) === undefined) return;
    this.#outputs.set(eventSequence, id);
    this.#stage?.outputs.push(eventSequence);
  }

  /**
   * A `.text` write that gave the message whose state is `base` new text, emitted as event `eventSequence`: the new
   * version of its text, with the causes collected so far. The output record of that event, which explains the message
   * as it shows from then on; it is no message of its own.
   */
  messageText(
    base: string,
    messageId: number,
    value: string,
    span: TraceSpan,
    eventSequence: number,
  ): void {
    const id = this.write(
      "assignment",
      partKey(base, { property: "text" }),
      "message.text",
      value,
      span,
      Object.freeze({ kind: "output", eventSequence, messageId }),
    );
    if (id === null || this.#find(id) === undefined) return;
    this.#outputs.set(eventSequence, id);
    this.#stage?.outputs.push(eventSequence);
  }

  /**
   * A `remove()` that took the message whose state is `base`, with the text `text`, out of the conversation, emitted as
   * event `eventSequence`: the output record of that event, which explains why the message no longer shows (#836).
   */
  messageRemoved(
    base: string,
    messageId: number,
    text: string,
    span: TraceSpan,
    eventSequence: number,
  ): void {
    const id = this.write(
      "mutation",
      partKey(base, "whole"),
      "message.removed",
      text,
      span,
      Object.freeze({ kind: "output", eventSequence, messageId }),
    );
    if (id === null || this.#find(id) === undefined) return;
    this.#outputs.set(eventSequence, id);
    this.#stage?.outputs.push(eventSequence);
  }

  image(value: SerializableRuntimeValue): void {
    const id = this.write("image", null, "Stage image", value);
    // A record larger than the budget is dropped at once, so the image has none.
    if (id !== null) this.#stageImageId = this.#find(id) === undefined ? null : id;
    this.#stageImageSet = true;
  }

  /**
   * Starts staging: records until `commit` disappear with `rollback`, as the staged runtime state does. Staged records
   * count toward the bounds like any others.
   */
  stage(): Stage | null {
    if (this.#failure !== null) return null;
    const stage: Stage = {
      nextId: this.#nextId,
      decisionSerial: this.#decisionSerial,
      draws: this.#draws,
      pendingStorage: this.pendingStorage,
      stageImageId: this.#stageImageId,
      stageImageSet: this.#stageImageSet,
      lastRandom: this.#lastRandom,
      versions: new Map(),
      outputs: [],
      outer: this.#stage,
    };
    this.#stage = stage;
    return stage;
  }

  /** Keeps a stage's records. Inside another stage they become that stage's, which may still undo them. */
  commit(stage: Stage | null): void {
    if (stage === null || this.#stage !== stage) return;
    const outer = stage.outer;
    if (outer === null) this.#endStage(stage);
    else {
      this.#stage = outer;
      // The outer stage undoes a key to the version before it; a key it has not changed yet takes this stage's.
      for (const [key, previous] of stage.versions) {
        if (outer.versions.has(key)) this.#bytes -= undoBytes(key);
        else outer.versions.set(key, previous);
      }
      outer.outputs.push(...stage.outputs);
    }
    if (this.#failure !== null) return;
    try {
      this.#evict();
    } catch (error) {
      this.#fail(error);
    }
  }

  rollback(stage: Stage | null): void {
    if (stage === null || this.#stage !== stage) return;
    this.#endStage(stage);
    if (this.#failure !== null) return;
    try {
      // Staged records still retained are the newest; older ones the bounds dropped meanwhile stay dropped.
      while (this.#records.length > this.#retained && this.#records.at(-1)!.id >= stage.nextId)
        this.#bytes -= this.#records.pop()!.bytes;
      this.#nextId = stage.nextId;
      // Staged decisions are undone with the state they steered; a decision recorded meanwhile is recorded anew.
      for (const decision of this.#decisions)
        if (decision.serial > stage.decisionSerial) decision.kept = false;
      this.#decisions = this.#decisions.filter((decision) => decision.kept);
      this.#unlinkDropped();
      for (const decision of this.#decisions)
        if (decision.id !== null && decision.id >= stage.nextId) decision.id = null;
      this.#draws = stage.draws;
      this.pendingStorage = stage.pendingStorage;
      this.#stageImageId =
        stage.stageImageId !== null && this.#find(stage.stageImageId) !== undefined
          ? stage.stageImageId
          : null;
      this.#stageImageSet = stage.stageImageSet;
      this.#lastRandom =
        stage.lastRandom !== null && this.#find(stage.lastRandom.id) === stage.lastRandom
          ? stage.lastRandom
          : null;
      for (const [key, id] of stage.versions) {
        const indexed = this.#versions.has(key);
        if (id !== undefined && this.#find(id) !== undefined) {
          if (!indexed) this.#bytes += INDEX_OVERHEAD_BYTES + key.length * 2;
          this.#versions.set(key, id);
        } else if (indexed) {
          this.#versions.delete(key);
          this.#bytes -= INDEX_OVERHEAD_BYTES + key.length * 2;
        }
      }
      for (const sequence of stage.outputs) this.#outputs.delete(sequence);
    } catch (error) {
      this.#fail(error);
    }
  }

  #append(
    kind: RuntimeDebugRecordKind,
    key: string | null,
    target: string | null,
    value: SerializableRuntimeValue,
    hasValue: boolean,
    deps: DebugDependencies,
    span: TraceSpan | null,
    detail: RuntimeDebugRecordDetail | null,
    // By default, the decision a kind that names one happened under.
    control: number | null = CONTROLLED[kind] ? this.#control() : null,
    // Where and when a decision recorded on first use was made.
    decided: Decision | null = null,
  ): number {
    const preview = hasValue && this.previews ? previewOf(value) : null;
    const record: TraceRecord = {
      id: this.#nextId,
      kind,
      key,
      target,
      instruction: decided?.instruction ?? this.#instruction,
      span: span === null || "sl" in span ? span : sourceSpanToPlanLocation(span),
      sceneTimeMs: decided?.sceneTimeMs ?? this.#sceneTimeMs,
      preview: preview?.text ?? null,
      previewTruncated: preview?.truncated ?? false,
      dependencies: Object.freeze([...settled(deps)]),
      omitted: deps.omitted,
      detail,
      control,
      bytes: 0,
      aliases: null,
    };
    record.bytes = recordBytes(record);
    this.#nextId += 1;
    this.#records.push(record);
    this.#bytes += record.bytes;
    if (key !== null) this.#index(key, record.id);
    this.#evict();
    return record.id;
  }

  /**
   * Drops the oldest records, released ones too, with the index entries that still name them, until the trace fits its
   * bounds.
   */
  #evict(): void {
    while (
      this.#records.length > this.#head &&
      (this.#records.length - this.#head > this.maxRecords || this.#bytes > this.maxBytes)
    ) {
      const record = this.#records[this.#head];
      this.#records[this.#head] = undefined;
      this.#head += 1;
      this.#truncated = true;
      // A released record that the index no longer named left nothing else.
      if (record === undefined) continue;
      this.#bytes -= record.bytes;
      for (const key of record.aliases === null ? [record.key] : [record.key, ...record.aliases]) {
        if (key === null) continue;
        if (this.#versions.get(key) === record.id) {
          this.#versions.delete(key);
          this.#bytes -= INDEX_OVERHEAD_BYTES + key.length * 2;
        }
        this.#forgetUndo(key, record.id);
      }
      if (record instanceof ReleasedRecord) continue;
      if (record.detail?.kind === "output") this.#outputs.delete(record.detail.eventSequence);
      if (this.#stageImageId === record.id) this.#stageImageId = null;
      if (this.#lastRandom === record) this.#lastRandom = null;
    }
    if (this.#retained < this.#head) this.#retained = this.#head;
    // Compact the queue once its dropped prefix is longer than 1024 records and than what it keeps.
    if (this.#head > 1024 && this.#head * 2 > this.#records.length) {
      this.#records = this.#records.slice(this.#head);
      this.#retained -= this.#head;
      this.#head = 0;
    }
  }

  release(upTo: number): void {
    // A running instruction or an open stage may still alias, read again, or roll back to what they recorded.
    if (this.#failure !== null || this.#stage !== null || this.#operating) return;
    try {
      while (this.#retained < this.#records.length && this.#retainedAt(this.#retained).id <= upTo) {
        const record = this.#retainedAt(this.#retained);
        this.#bytes -= record.bytes;
        const stub = this.#named(record)
          ? new ReleasedRecord(record.id, record.key, record.aliases, RELEASED_RECORD_BYTES)
          : undefined;
        this.#records[this.#retained] = stub;
        if (stub !== undefined) this.#bytes += stub.bytes;
        if (record.detail?.kind === "output") this.#outputs.delete(record.detail.eventSequence);
        if (this.#stageImageId === record.id) this.#stageImageId = null;
        if (this.#lastRandom === record) this.#lastRandom = null;
        this.#retained += 1;
      }
      // Between operations, the last one's result.
      const state = this.#last?.deref();
      if (state !== undefined && this.#versions.size >= this.#pruneAt) this.#prune(state);
    } catch (error) {
      this.#fail(error);
    }
  }

  /**
   * Drops the index entries of the variables of scopes that `state` no longer has, and of the temporaries, arguments,
   * and loops of calls that ended. Scope and call IDs are never used again, so nothing reads those entries any more. A
   * released record that the index no longer names goes with them. Pruning waits until the index has doubled, so it
   * costs about as much as the entries added meanwhile.
   */
  #prune(state: TraceAnchor): void {
    const { scopes, calls } = state.owners();
    // Where the records that the dropped entries named stand in the queue, each looked at once below.
    const places = new Set<number>();
    for (const [key, id] of this.#versions) {
      const owners =
        key[0] === "b" ? scopes : key[0] === "t" || key[0] === "a" || key[0] === "l" ? calls : null;
      // A key of these kinds begins with its scope or call ID: `b12:name`, `t3:5`.
      if (owners === null || owners.has(Number.parseInt(key.slice(1), 10))) continue;
      this.#versions.delete(key);
      this.#bytes -= INDEX_OVERHEAD_BYTES + key.length * 2;
      const index = this.#records.length - (this.#nextId - id);
      if (index >= this.#head) places.add(index);
    }
    for (const index of places) {
      const record = this.#records[index];
      if (record === undefined) continue;
      // The list keeps each key that still names the record once: `alias` lists a key again after it named another
      // record. So a later pruning looks at no entry it looked at before, except the index entries naming the record.
      if (record.aliases !== null) {
        const aliases = [...new Set(record.aliases)].filter(
          (key) => this.#versions.get(key) === record.id,
        );
        record.aliases = aliases.length > 0 ? aliases : null;
      }
      if (record instanceof ReleasedRecord && !this.#named(record)) {
        this.#records[index] = undefined;
        this.#bytes -= record.bytes;
      }
    }
    this.#pruneAt = 2 * this.#versions.size;
  }

  /** Whether the version index names `record`, by its key or an alias. */
  #named(record: TraceRecord | ReleasedRecord): boolean {
    return (
      (record.key !== null && this.#versions.get(record.key) === record.id) ||
      (record.aliases?.some((key) => this.#versions.get(key) === record.id) ?? false)
    );
  }

  /**
   * Keeps a stage's undo entries bounded by what the trace retains: once `key` is no longer indexed and its earlier
   * version is gone, rollback has nothing to restore or remove for it. A key the stage indexes again records a new
   * entry.
   */
  #forgetUndo(key: string, dropped: number): void {
    for (let stage = this.#stage; stage !== null; stage = stage.outer) {
      const undo = stage.versions;
      if (!undo.has(key)) continue;
      const previous = undo.get(key);
      const gone =
        previous === undefined || previous === dropped || this.#find(previous) === undefined;
      if (!gone) continue;
      if (this.#versions.has(key)) undo.set(key, undefined);
      else {
        undo.delete(key);
        this.#bytes -= undoBytes(key);
      }
    }
  }

  /** Ends a stage: its undo entries stop counting, and its outer stage, if any, is the current one again. */
  #endStage(stage: Stage): void {
    this.#stage = stage.outer;
    for (const key of stage.versions.keys()) this.#bytes -= undoBytes(key);
  }

  #limit(): number {
    return this.maxDependencies;
  }

  #add(deps: DebugDependencies, id: number): void {
    addDependency(deps, id, this.#limit());
  }

  /** A record in the queue, retained or released, or `undefined` once it is gone. */
  #find(id: number): TraceRecord | ReleasedRecord | undefined {
    // IDs are consecutive in the queue, up to the last one given: rollback reuses the IDs it removes. Dropped records
    // before the head are gone.
    const index = this.#records.length - (this.#nextId - id);
    if (index < this.#head) return undefined;
    const record = this.#records[index];
    return record?.id === id ? record : undefined;
  }

  /** The record at `index`, which is `#retained` or after it. */
  #retainedAt(index: number): TraceRecord {
    // EVIDENCE: invariant: the slots from `#retained` on hold retained records.
    return this.#records[index] as TraceRecord;
  }

  #retainedRecord(id: number): TraceRecord | undefined {
    const record = this.#find(id);
    return record instanceof ReleasedRecord ? undefined : record;
  }

  current(key: string): number | null {
    return this.#versions.get(key) ?? null;
  }

  outputRecord(eventSequence: number): number | null {
    return this.#outputs.get(eventSequence) ?? null;
  }

  stageImage(): number | null {
    return this.#stageImageId;
  }

  recentMessages(limit: number): readonly number[] {
    // The first record of a message from the newest one back is its latest; one per message, up to `limit` messages.
    const latest = new Map<number, number>();
    for (
      let index = this.#records.length - 1;
      index >= this.#retained && latest.size < limit;
      index -= 1
    ) {
      const record = this.#retainedAt(index);
      if (record.detail?.kind !== "output") continue;
      const messageId = record.detail.messageId ?? record.detail.eventSequence;
      if (!latest.has(messageId)) latest.set(messageId, record.id);
    }
    return Object.freeze(
      [...latest].sort(([left], [right]) => right - left).map(([, record]) => record),
    );
  }

  newest(kind: RuntimeDebugRecordKind, limit: number): readonly number[] {
    const ids: number[] = [];
    for (
      let index = this.#records.length - 1;
      index >= this.#retained && ids.length < limit;
      index -= 1
    ) {
      const record = this.#retainedAt(index);
      if (record.kind === kind) ids.push(record.id);
    }
    return Object.freeze(ids);
  }

  view(id: number): RuntimeDebugRecord | null {
    const record = this.#retainedRecord(id);
    if (record === undefined) return null;
    const plan = this.#flow?.plan ?? null;
    const span =
      record.span ??
      (record.instruction === null || plan === null
        ? null
        : (plan.instructions[record.instruction]?.span ?? null));
    return Object.freeze({
      id: record.id,
      epoch: this.#epoch,
      kind: record.kind,
      target: record.target,
      location:
        span === null || plan === null || record.instruction === null
          ? null
          : Object.freeze({
              path: (this.#paths[record.instruction] ??= instructionSourcePath(
                plan,
                record.instruction,
              )),
              line: span.sl + 1,
              column: span.sc + 1,
              endLine: span.el + 1,
              endColumn: span.ec + 1,
            }),
      sceneTimeMs: record.sceneTimeMs,
      preview: record.preview,
      previewTruncated: record.previewTruncated,
      dependencies: Object.freeze(
        record.dependencies.map((dependency) =>
          Object.freeze({
            id: dependency,
            retained: this.#retainedRecord(dependency) !== undefined,
          }),
        ),
      ),
      omittedDependencies: record.omitted,
      detail: record.detail,
      variable: variableOf(record.key),
      control:
        record.control === null
          ? null
          : Object.freeze({
              id: record.control,
              retained: this.#retainedRecord(record.control) !== undefined,
            }),
    });
  }

  status(): RuntimeDebugTraceStatus {
    return Object.freeze({
      epoch: this.#epoch,
      origin: this.#pendingOrigin ?? this.#origin,
      recording: this.#failure === null,
      failure: this.#failure,
      records: this.#records.length - this.#retained,
      firstRecord: this.#records[this.#retained]?.id ?? null,
      lastRecord: this.#records.length > this.#retained ? this.#records.at(-1)!.id : null,
      nextRecord: this.#nextId,
      accountedBytes: this.#bytes,
      truncated: this.#truncated,
      draws: this.#draws,
      rngAnchorState: this.#rngAnchorState,
      firstEventSequence: this.#firstEventSequence,
      stageImageSet: this.#stageImageSet,
    });
  }
}

export function bindingKey(scopeId: number, name: string): string {
  return `b${scopeId}:${name}`;
}

function temporaryKey(callFrameId: number, temporaryId: number): string {
  return `t${callFrameId}:${temporaryId}`;
}

function argumentKey(callFrameId: number, parameter: string): string {
  return `a${callFrameId}:${parameter}`;
}

/**
 * Runtime state that values are read from besides variables: a speaker's properties, a timer, media, or permanent
 * button, the camera view, the catalog of tagged photos, `debugMode`, and each field of the player profile, by its
 * name.
 */
export function stateKey(
  kind:
    | "speaker"
    | "timer"
    | "media"
    | "button"
    | "message"
    | "camera"
    | "photos"
    | "debugMode"
    | "playerProfile",
  id: number | string = 0,
): string {
  return `x${kind}:${id}`;
}

/** The part of a state a change sets; see `TraceStore.writeState`. */
export type StatePart = { readonly property: string } | "timed" | "whole";

/** Properties of a timer or media handle that its pause, resume, and stop methods change (see `HandleProperty`). */
const TIMED_PROPERTIES: ReadonlySet<string> = new Set(
  HANDLE_KINDS.flatMap((kind) =>
    Object.keys(HANDLE_MEMBERS[kind].properties).filter(
      (name) => handleProperty(kind, name)?.timed === true,
    ),
  ),
);

function partKey(base: string, part: StatePart): string {
  return part === "whole" ? base : part === "timed" ? `${base}#timed` : `${base}.${part.property}`;
}

export function loopKey(callFrameId: number, loopId: number): string {
  return `l${callFrameId}:${loopId}`;
}

function storageKeyOf(key: string): string {
  return `s${key}`;
}

function addDependency(deps: DebugDependencies, id: number, limit: number): void {
  const ids = deps.ids;
  if (
    deps.seen === undefined &&
    (ids.length < SCANNED_DEPENDENCIES || limit <= SCANNED_DEPENDENCIES)
  ) {
    if (ids.includes(id)) return;
  } else if ((deps.seen ??= new Set(ids)).has(id)) return;
  if ((deps.seen?.size ?? ids.length) >= limit) {
    deps.omitted += 1;
    return;
  }
  ids.push(id);
  deps.seen?.add(id);
}

function addAll(target: DebugDependencies, source: DebugDependencies, limit: number): void {
  for (const id of settled(source)) addDependency(target, id, limit);
  target.omitted += source.omitted;
}

/** The IDs of `deps` in order, each once; puts `front` in place first. */
function settled(deps: DebugDependencies): number[] {
  const front = deps.front;
  if (front === undefined) return deps.ids;
  const ids: number[] = [];
  const placed = new Set<number>();
  const place = (id: number) => {
    if (placed.has(id)) return;
    placed.add(id);
    ids.push(id);
  };
  for (let index = front.length - 1; index >= 0; index -= 1) place(front[index]!);
  for (const id of deps.ids) place(id);
  deps.ids = ids;
  deps.front = undefined;
  return ids;
}

/** The IDs `deps` holds, an ID that `front` repeats counted again. */
function held(deps: DebugDependencies): number {
  return deps.ids.length + (deps.front?.length ?? 0);
}

/**
 * Whether `deps` should go in front of `child` rather than `child` after `deps`: when `child` is long and holds more,
 * and the two together stay within the limit, so the result is the same.
 */
function precedes(deps: DebugDependencies, child: DebugDependencies, limit: number): boolean {
  const length = held(child);
  return (
    limit > SCANNED_DEPENDENCIES &&
    length > SCANNED_DEPENDENCIES &&
    length > held(deps) &&
    (deps.seen?.size ?? deps.ids.length) + (child.seen?.size ?? child.ids.length) <= limit
  );
}

/** Puts the IDs of `deps` in front of those of `child`, in work proportional to `deps`. */
function prepend(deps: DebugDependencies, child: DebugDependencies): void {
  const seen = (child.seen ??= new Set(child.ids));
  const front = (child.front ??= []);
  // `front` holds IDs last first: those of `deps` from its last back to its first.
  for (let index = deps.ids.length - 1; index >= 0; index -= 1) {
    front.push(deps.ids[index]!);
    seen.add(deps.ids[index]!);
  }
  for (const id of deps.front ?? []) {
    front.push(id);
    seen.add(id);
  }
  child.omitted += deps.omitted;
}

/** Moves what `child` holds into `deps`, which holds nothing of its own any longer, and leaves `child` empty. */
function adopt(deps: DebugDependencies, child: DebugDependencies): void {
  deps.ids = child.ids;
  deps.omitted = child.omitted;
  deps.seen = child.seen;
  deps.front = child.front;
  child.ids = [];
  child.omitted = 0;
  child.seen = undefined;
  child.front = undefined;
}

/** Bytes counted for a stage's undo entry of `key`, which it keeps while the stage lasts. */
function undoBytes(key: string): number {
  return INDEX_OVERHEAD_BYTES + key.length * 2;
}

/** Text the trace keeps as a label, cut like a preview. */
function clip(text: string): string {
  return text.length > RUNTIME_DEBUG_TRACE_LIMITS.maxPreviewCharacters
    ? text.slice(0, RUNTIME_DEBUG_TRACE_LIMITS.maxPreviewCharacters)
    : text;
}

function encloses(outer: PlanSourceLocation, inner: PlanSourceLocation): boolean {
  return outer.so <= inner.so && inner.eo <= outer.eo;
}

function copyDependencies(deps: DebugDependencies): DebugDependencies {
  return { ids: [...settled(deps)], omitted: deps.omitted };
}

function variableOf(
  key: string | null,
): { readonly scope: number | "global"; readonly name: string } | null {
  if (key === null || !key.startsWith("b")) return null;
  const separator = key.indexOf(":");
  const scope = Number(key.slice(1, separator));
  return Object.freeze({
    scope: scope === GLOBAL_SCOPE_ID ? ("global" as const) : scope,
    name: key.slice(separator + 1),
  });
}

function recordBytes(record: TraceRecord): number {
  return (
    RECORD_OVERHEAD_BYTES +
    2 * ((record.preview?.length ?? 0) + (record.target?.length ?? 0) + (record.key?.length ?? 0)) +
    8 * (record.dependencies.length + (record.control === null ? 0 : 1))
  );
}

function positiveLimit(value: number | undefined, fallback: number): number {
  return value !== undefined && Number.isSafeInteger(value) && value > 0 ? value : fallback;
}
