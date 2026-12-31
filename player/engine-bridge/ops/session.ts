import type {
  ContinueCaptureOutcome,
  MediaProgressReport,
  RuntimeScriptStorageEntrySnapshot,
  TemporalContext,
  RuntimePlayerProfileInput,
} from "../../../src/playback.js";
import {
  adoptPlayerRuntimeCatchUp,
  beginPlayerRuntimeCatchUp,
  continuePlayerRuntimeSession,
  createGeneratedPlayerSession,
  dropPlayerRuntimeCatchUp,
  intoPlayerRuntimeDebugForm,
  observePlayerRuntimeTime,
  playerRuntimeKeptStateJson,
  playerRuntimeMissingNames,
  setPlayerRuntimeRandomControl,
  skipPlayerRuntimePacing,
  stepPlayerRuntimeCatchUp,
  type CatchUpProgress,
  stepPlayerRuntimeTime,
  type PlayerCompletionOutcome,
  type PlayerRuntimeCatchUp,
  type PlayerRuntimeSession,
} from "../../runtime/runtime-adapter.js";
import { playerRuntimePacingGate } from "../../runtime/runtime-view.js";
import { GeneratedSessionRefused } from "../../runtime/generated-session-refused.js";
import { isValidEpochMilliseconds } from "../../../src/temporal.js";
import {
  absentOr,
  everyItem,
  exactly,
  isPlainRecord,
  isRecord,
  isStringArray,
  isTime,
} from "../argument-checks.js";
import { publicationFacts } from "../instruction-facts.js";
import { type PlayerOpsContext, type RecordedSelection } from "../player-ops.js";
import {
  alignRandom,
  isRandomIntent,
  ownedRandom,
  type RandomIntent,
  type RandomState,
} from "../connection-state.js";
import type { RandomControlOptions } from "../../../src/playback.js";
import { planMetadata, type PlanMetadata } from "../plan-facts.js";
import { NO_MARKS, marksAfterEdit, type HistoryMarks } from "../../debug/debug-history-marks.js";
import type { CallViewReply, Introduction, Publication, StopReply } from "../session-protocol.js";
import {
  advanceExportObservation,
  ensureRun,
  isRunBegin,
  RetiredRunError,
  isStopArguments,
  runIncident,
  type RunBegin,
  type StopArguments,
  type ObservedSession,
  type SessionObservation,
} from "../recording/export-observation.js";
import type { BridgeOp, BridgeOps, HostSession, OpOutcome } from "../worker-host.js";
import type { SaveCapture } from "../save-spacing.js";
import type { HeldBuild } from "../../runtime/generated-runner.js";
import type { SessionTrace } from "../trace-ownership.js";
import { debugFormOf } from "./debug-form.js";

/** What adopting an op's result session did (`HeldSession.adoptResult`). */
export type Adoption =
  | { readonly kind: "same" }
  | { readonly kind: "kept" }
  | { readonly kind: "published"; readonly view: Publication };

const SAME: Adoption = Object.freeze({ kind: "same" });
const KEPT: Adoption = Object.freeze({ kind: "kept" });

/**
 * A session the host holds: the adapter's session at its latest publication, and how many of its events the host has
 * handed out (the cursor every publication starts from). A late observation's catch-up stays inside it.
 */
let nextHistoryKey = 1;

export class HeldSession implements HostSession, ObservedSession {
  #current: PlayerRuntimeSession;
  #delivered = 0;
  /** How many of the names it found missing the host has handed out. */
  #missingDelivered = 0;
  readonly #connection: PlayerOpsContext;
  /** The late observation being caught up on a copy of the runner, or `null`; see `endCatchUp`. */
  #catchUp: PlayerRuntimeCatchUp | null = null;
  /**
   * The Playroom whose random control the session runs with (`RandomState.owner`): the one that started it, or that
   * adopted it (`adoptRandom`); `null` for a session nobody holds, as a restore until its adoption, or a Continue's
   * session it released (`releaseRandom`) until its kept draw went on.
   */
  #owner: number | null;
  /** The random control the session's engine runs with now. */
  #control: RandomControlOptions | null;
  /** The loaded debug form the session was last brought into under a control, so that later ops do not ask again. */
  #formChecked: HeldBuild | null = null;
  /** Whether the main side views the session's calls (`viewCalls`): its publications then carry the call view. */
  viewingCalls = false;
  /**
   * The session's marks (`HistoryMarks`): given at its construction, by every route that makes one, and changed only by
   * an applied storage edit (`marksEdited`). Every publication carries them.
   */
  #marks: HistoryMarks;
  /** The key naming this session's event log (`HistoryPosition.log`), which its introduction carries. */
  readonly historyKey = `l${nextHistoryKey++}`;
  /** The diagnostic run the session belongs to (`ExportObservation`), bound as it is made; `null` outside any run. */
  run: number | null = null;
  /** The session's latest publication as the run's lifecycle observes it. */
  observation: SessionObservation | null = null;
  /**
   * The session's identity for Debug's value trace (`trace-ownership.ts`), which its runner is delivered, through its
   * fork into the debug form too: a Start allocates it before the session's first command, any other route here.
   */
  readonly trace: SessionTrace;

  constructor(
    session: PlayerRuntimeSession,
    readonly planToken: string,
    connection: PlayerOpsContext,
    marks: HistoryMarks,
    owner: number | null = null,
    control: RandomControlOptions | null = null,
    trace: SessionTrace = connection.trace.session(),
  ) {
    this.#current = session;
    this.#connection = connection;
    this.#marks = marks;
    this.#owner = owner;
    this.#control = control;
    this.trace = trace;
    session.engine.runtimeAt(session).deliverTrace(trace);
    // Every route that makes a session binds it to the Playroom's current run before it publishes.
    this.bindRun();
  }

  /** Binds the session to the connection's current run, as it is made and as Continue hands an existing one over. */
  bindRun(): void {
    const owner = this.#connection.exportObservation;
    advanceExportObservation(owner, { kind: "bindSession", session: this, run: owner.current });
  }

  /**
   * The session at its latest publication, made ready for an op: its owner's random control reaches it here. A release
   * session under a control or a trace forks into its plan's debug form once loaded, as Step does. A fork or a changed
   * control ends a catch-up in flight, so no copy outlives the session's next op. Every op that runs the session takes
   * it here; only `adoptCatchUp` adopts a copy, from `publication`.
   */
  sessionForOperation(): PlayerRuntimeSession {
    // A session nobody holds runs with none; one of a Playroom that ended keeps its own, which decides nothing.
    const owned = ownedRandom(this.#connection.random, this.#owner);
    const control = owned !== null ? owned.control : this.#owner === null ? null : this.#control;
    const tracing = this.#connection.trace.on;
    const { status } = this.#current.state;
    if (status === "halted" || status === "failed") return this.#current;
    const form =
      control === null && !tracing
        ? null
        : (this.#connection.plans.get(this.planToken)?.debugForm.loaded ?? null);
    const forked =
      form !== null &&
      form !== this.#formChecked &&
      intoPlayerRuntimeDebugForm(this.#current, (runner) => form.forkFrom(runner));
    if (form !== null) this.#formChecked = form;
    if (forked || control !== this.#control) {
      const catchUp = this.endCatchUp();
      if (catchUp !== null) dropPlayerRuntimeCatchUp(catchUp);
      setPlayerRuntimeRandomControl(this.#current, control);
      this.#control = control;
    }
    return this.#current;
  }

  /** The session left the host: its trace epoch and armed restore go with it (`ConnectionTrace.retire`). */
  retired(): void {
    this.#connection.trace.retire(this.trace);
  }

  /** The Playroom whose random control the session runs with, or `null`. */
  get owner(): number | null {
    return this.#owner;
  }

  /**
   * Gives the session `owner`'s random control from its next operation on, as Start and Continue do; `null` gives up
   * any, as a Continue's restored session does until its kept draw went on naturally.
   */
  adopt(owner: number | null): void {
    this.#owner = owner;
  }

  /**
   * The session at its latest publication as it is, changing nothing: for adopting a catch-up and Debug's read of a
   * session of generated code.
   */
  get publication(): PlayerRuntimeSession {
    return this.#current;
  }

  /** The session's marks now. */
  get marks(): HistoryMarks {
    return this.#marks;
  }

  /** Records an applied storage edit at the session's observed time, in the edit's own host step. */
  marksEdited(): void {
    this.#marks = marksAfterEdit(this.#marks, this.#current.state.observedSessionTimeMs);
  }

  /** The catch-up in flight, or `null`. */
  get catchUp(): PlayerRuntimeCatchUp | null {
    return this.#catchUp;
  }

  /** Begins `catchUp`; one in flight must have ended first (`endCatchUp`). */
  beginCatchUp(catchUp: PlayerRuntimeCatchUp): void {
    this.#catchUp = catchUp;
  }

  /**
   * Ends the catch-up in flight and returns it, or `null`: the only way one ends, which every op that ends or replaces
   * one calls before it calls `sessionForOperation`.
   */
  endCatchUp(): PlayerRuntimeCatchUp | null {
    const catchUp = this.#catchUp;
    this.#catchUp = null;
    return catchUp;
  }

  get revision(): number {
    return this.#current.revision;
  }

  /** How many of the session's events the host has handed out: the events a capture of its state goes with. */
  get delivered(): number {
    return this.#delivered;
  }

  /**
   * Debug's replay installed the session from a save of its recording (`replay-host.ts`), before its first op: the host
   * had handed out its first `delivered` events.
   */
  installedAt(delivered: number): void {
    this.#delivered = delivered;
  }

  /** What the session's latest publication shows the player (`publish`), handing out nothing. */
  presentation(): Pick<Publication, "state" | "facts" | "callView" | "marks" | "incident"> {
    const { calls, ...state } = this.#current.state;
    return {
      state: Object.freeze(state),
      facts: publicationFacts(this.#current, this.viewingCalls),
      callView: this.viewingCalls ? Object.freeze({ calls }) : null,
      marks: this.#marks,
      incident: runIncident(this.#connection.exportObservation, this.run),
    };
  }

  /** Whether an op made from `basis` may run, by the adapter's rule (`PlayerRuntimeEngine.accepts`). */
  accepts(basis: number | null): boolean {
    return basis === null || this.#current.engine.accepts(basis);
  }

  /** Whether the session's runner ended with a call that threw; its next use throws that error again. */
  get broken(): boolean {
    return this.#current.engine.broken;
  }

  /** Whether the script ended at the session's latest publication: halted or failed. */
  get ended(): boolean {
    const { status } = this.#current.state;
    return status === "halted" || status === "failed";
  }

  /**
   * The save of the session's latest publication for Debug's recording (`SaveSpacing`), or `null`: none of a session
   * whose catch-up or debug form load is in flight or whose script ended.
   */
  capture(): SaveCapture | null {
    if (this.#catchUp !== null || this.ended) return null;
    const { random, trace, plans } = this.#connection;
    const held = plans.get(this.planToken);
    const cell = held?.debugForm.cell ?? { kind: "empty" };
    if (cell.kind === "loading") return null;
    const runner = this.#current.engine.runtimeAt(this.#current);
    return {
      json: playerRuntimeKeptStateJson(this.#current),
      revision: this.revision,
      delivered: this.#delivered,
      context: {
        version: 1,
        owner: this.#owner,
        planToken: this.planToken,
        marks: this.#marks,
        viewingCalls: this.viewingCalls,
        random: {
          intent: random.intent,
          owner: random.owner,
          control: random.control !== null,
          bound: this.#control !== null,
          settings: [...random.settings],
          history: random.history.snapshot(),
          forgotAt: random.forgotAt,
        },
        trace: { on: trace.on, intent: trace.intent, armed: trace.armed(this.trace) },
        form: {
          debug: runner.debug,
          cell:
            cell.kind === "available"
              ? {
                  kind: "available",
                  reference: cell.artifact.digest,
                  sidecar: cell.artifact.sidecar,
                }
              : cell,
        },
        release:
          held === undefined || held.artifact === null
            ? null
            : { origin: held.artifact.origin, reference: held.artifact.digest },
        stepping: runner.stepping(),
        lowest: this.#current.engine.lowest,
      },
    };
  }

  /**
   * Makes `next` the session's latest publication without handing it out: what it shows reaches the main side with the
   * next publication.
   */
  keep(next: PlayerRuntimeSession): void {
    this.#current = next;
  }

  /**
   * Makes `next` the latest publication and hands it out: its critical state, revision, the events after the cursor,
   * and the call view while the main side views the session's calls.
   */
  publish(next: PlayerRuntimeSession): Publication {
    this.#current = next;
    const from = this.#delivered;
    const through = next.events.length;
    this.#delivered = through;
    const owner = this.#connection.exportObservation;
    advanceExportObservation(owner, {
      kind: "publication",
      session: this,
      revision: next.revision,
      eventsThrough: through,
    });
    const { state, facts, callView, marks, incident } = this.presentation();
    const missingNames = playerRuntimeMissingNames(next, this.#missingDelivered);
    this.#missingDelivered += missingNames.length;
    return Object.freeze({
      revision: next.revision,
      state,
      from,
      eventsThrough: through,
      events: next.events.slice(from),
      facts,
      callView,
      marks,
      diagnostic: Object.freeze({ run: this.run, stop: null }),
      incident,
      // The engine's host keeps no rewind history: no publication changes one.
      history: [],
      ...(missingNames.length === 0 ? {} : { missingNames }),
    });
  }

  /**
   * Adopts `next`, the session an op returned: the session itself changes nothing (`same`); another of the same
   * revision is kept without publishing (`kept`); a new revision is published once, with the events after the cursor
   * (`published`). The UI never received a same-revision publication: the main side's store drops one whose revision
   * is not newer than its own (`SessionStore.apply`).
   */
  adoptResult(next: PlayerRuntimeSession): Adoption {
    if (next === this.#current) return SAME;
    if (next.revision === this.#current.revision) {
      this.keep(next);
      return KEPT;
    }
    return { kind: "published", view: this.publish(next) };
  }

  /** The latest publication's call view, with its facts: with the calls when `calls`, else none. */
  callView(calls: boolean): CallViewReply {
    const current = this.#current;
    return Object.freeze({
      revision: current.revision,
      facts: publicationFacts(current, calls),
      callView: calls ? Object.freeze({ calls: current.state.calls }) : null,
    });
  }

  /** Whether `args` are a Playroom error stop's (`StopArguments`); a plain halt, as of a superseded session, has none. */
  checkStop(args: unknown): args is StopArguments {
    return isStopArguments(args);
  }

  /**
   * A Playroom error stop of this session arrived. The stopped session is the
   * stop's run's, also a Continue's restored session the error stopped before Continue handed it over (`bindRun`).
   * `false` for a stop of a run that ended, which changes nothing and is refused (`halt`); a plain halt is admitted.
   */
  stopRequested(args: unknown): boolean {
    if (!isStopArguments(args)) return true;
    const owner = this.#connection.exportObservation;
    // The stop's run begins here when the host has not seen it, as when its Continue failed before its handoff.
    if (!ensureRun(owner, args)) return false;
    advanceExportObservation(owner, { kind: "bindSession", session: this, run: args.run });
    return (
      advanceExportObservation(owner, { kind: "stopRequested", stop: args }).kind === "admitted"
    );
  }

  /**
   * What `halt`'s acknowledgement carries: the call view of the publication the stop froze, viewed or not; for a Playroom
   * error stop, also its diagnostic identity and the run's incident, which the stop commits now, as the work running at
   * it settled. A stop whose run ended meanwhile commits nothing and carries the call view only.
   */
  atStop(args: unknown = null): CallViewReply | StopReply {
    // The stop is acknowledged once the work running at it settled: a restore it armed and nothing took goes now.
    this.#connection.trace.stopped(this.trace);
    const view = this.callView(true);
    if (!isStopArguments(args)) return view;
    const committed = advanceExportObservation(this.#connection.exportObservation, {
      kind: "stopCommitted",
      stop: args,
      session: this.observation,
    });
    if (committed.kind !== "incident") return view;
    const { incident } = committed;
    // The run's first stop is its incident; a later one does not change it.
    return Object.freeze({
      ...view,
      diagnostic: Object.freeze({ run: args.run, stop: args.stop }),
      incident,
    });
  }

  /** The session's first publication, from cursor 0, with its fixed fields; nothing was handed out before it. */
  introduce(metadata: PlanMetadata | null): Introduction {
    this.#delivered = 0;
    const publication = this.publish(this.sessionForOperation());
    return Object.freeze({
      ...publication,
      from: 0,
      planToken: this.planToken,
      metadata,
      keys: this.#connection.plans.get(this.planToken)!.build.facts.keys,
      liveEventSequence: this.#current.liveEventSequence,
      historyKey: this.historyKey,
    });
  }
}

/** The data options of a Start, as `start` takes them. */
export interface StartOptions {
  /** The session's generator seed; without one the engine's default (`FreshRuntimeOptions.seed`). */
  readonly seed?: number;
  readonly scriptStorage?: readonly RuntimeScriptStorageEntrySnapshot[];
  readonly persistentScriptStorage?: boolean;
  readonly temporalContext?: TemporalContext;
  readonly wallClockMs?: number;
  readonly debugMode?: boolean;
  readonly storedFiles?: readonly string[];
  readonly playerProfile?: RuntimePlayerProfileInput;
}

const START_OPTIONS = [
  "seed",
  "scriptStorage",
  "persistentScriptStorage",
  "temporalContext",
  "wallClockMs",
  "debugMode",
  "storedFiles",
  "playerProfile",
];

/**
 * What `start`'s check admits (`isStartOptions`, `isStartRandom`, `isRunBegin`): the options' shape only, with the
 * seed as a number and the storage entries, temporal context and profile as records, which the engine validates as it
 * starts the session. The entries and temporal context are `object`, for `ContinueAdmitted`'s reason.
 */
export interface StartArguments {
  readonly plan: string;
  readonly options: {
    readonly seed?: number;
    readonly scriptStorage?: readonly object[];
    readonly persistentScriptStorage?: boolean;
    readonly temporalContext?: object;
    readonly wallClockMs?: number;
    readonly debugMode?: boolean;
    readonly storedFiles?: readonly string[];
    readonly playerProfile?: Record<string, unknown>;
  };
  readonly recording: boolean;
  readonly random?: StartRandom;
  readonly run?: RunBegin;
  /** Debug Start (#3027): the session in its debug form, stopped before its first statement. */
  readonly debug?: { readonly step: true };
}

/**
 * What `continue`'s check admits: the capture's temporal context as any record, which the engine validates. `object`,
 * not `Record<string, unknown>`: an interface such as `TemporalContext` has no index signature and does not assign to
 * one; the check still refuses arrays (`isRecord`).
 */
export interface ContinueAdmitted {
  readonly capture: { readonly wallClockMs: number; readonly temporalContext: object };
}

/** A wall clock's moment: whole epoch milliseconds within the engine's years 0000–9999, also before 1970. */
const isEpochTime = (value: unknown): value is number =>
  typeof value === "number" && isValidEpochMilliseconds(value);

/**
 * The shape of `start`'s options, a plain record (a `Date` or a `Map` is none); the engine validates their content as it
 * starts the session.
 */
function isStartOptions(value: unknown): value is StartArguments["options"] {
  return (
    isPlainRecord(value) &&
    exactly(value, [], START_OPTIONS) &&
    absentOr(value, "seed", (seed) => typeof seed === "number") &&
    absentOr(value, "scriptStorage", (entries) => everyItem(entries, isRecord)) &&
    absentOr(value, "persistentScriptStorage", (on) => typeof on === "boolean") &&
    absentOr(value, "temporalContext", isRecord) &&
    absentOr(value, "wallClockMs", isEpochTime) &&
    absentOr(value, "debugMode", (on) => typeof on === "boolean") &&
    absentOr(value, "storedFiles", isStringArray) &&
    absentOr(value, "playerProfile", isRecord)
  );
}

const isMediaReport = (value: unknown): boolean =>
  isRecord(value) &&
  exactly(value, ["mediaId", "segment", "progressMs"]) &&
  typeof value.mediaId === "number" &&
  typeof value.segment === "number" &&
  typeof value.progressMs === "number";

/** A time observation: the scene time `atMs` and the media progress played, as `observeTime` takes them. */
export interface Observation {
  readonly atMs: number;
  readonly media: readonly MediaProgressReport[];
}

/** An observation in an op of its own, which alone reports a sleep: its reply says whether the engine recorded it. */
export interface ClockObservation extends Observation {
  /** How far the wall clock ran on while the page's running clock stood still, in whole milliseconds; absent for none. */
  readonly sleptMs?: number;
}

const observes = (value: Record<string, unknown>): boolean =>
  isTime(value.atMs) && everyItem(value.media, isMediaReport);

const isObservation = (value: unknown): value is Observation =>
  isRecord(value) && exactly(value, ["atMs", "media"]) && observes(value);

const isClockObservation = (value: unknown): value is ClockObservation =>
  isRecord(value) &&
  exactly(value, ["atMs", "media"], ["sleptMs"]) &&
  observes(value) &&
  absentOr(value, "sleptMs", (ms) => isTime(ms) && Number.isSafeInteger(ms));

/**
 * Whether `args` has exactly `keys`, and at most the time observation the page made at the op's section turn
 * (`observe`): the one check an op that carries it (`CARRIES_OBSERVATION`) admits it by (#6970).
 */
export const admitsObservation = (args: Record<string, unknown>, keys: readonly string[]) =>
  exactly(args, keys, ["observe"]) && absentOr(args, "observe", isObservation);

/**
 * The session an op that carries an observation runs on: with `observe`, the held session after it, which ends a
 * catch-up in flight as `observeTime` does and is published only with the op's own outcome; else the held session.
 */
export function observedForOperation(
  held: HeldSession,
  observe: Observation | undefined,
): PlayerRuntimeSession {
  if (observe === undefined) return held.sessionForOperation();
  held.endCatchUp();
  return observePlayerRuntimeTime(held.sessionForOperation(), observe.atMs, observe.media).session;
}

/** What a session op works on: the session the request names, as the host holds it. */
function heldOf(session: { readonly value: HostSession } | null): HeldSession {
  // EVIDENCE: validation: every session the Playroom's ops add is a HeldSession, and the host passes an existing one.
  return session!.value as HeldSession;
}

/** Whether an op's error left the runner ended (reported, not deleting the session, whose last publication stays). */
const runnerEnded = (_error: unknown, session: HostSession | null): boolean =>
  session instanceof HeldSession && session.broken;

/** A session op's outcome: `result`, with the publication of `next` when it is a new revision (`adoptResult`). */
export function publishing<R>(
  held: HeldSession,
  next: PlayerRuntimeSession,
  result: R,
): OpOutcome<R> {
  const adoption = held.adoptResult(next);
  if (adoption.kind !== "published") return { result, view: null };
  return { result, eventsThrough: adoption.view.eventsThrough, view: adoption.view };
}

/**
 * An op of an existing session, which reads its basis unless `readsBasis` is false. `Sent`, what a caller sends, is the
 * admitted `A` unless the op names a narrower one (`BridgeOp`).
 */
export function sessionOp<A, R, Sent extends A = A>(
  checkArguments: (args: unknown) => args is A,
  run: (held: HeldSession, args: A) => OpOutcome<R> | Promise<OpOutcome<R>>,
  readsBasis = true,
): BridgeOp<A, R, "existing", Sent> {
  return {
    session: "existing",
    readsBasis,
    checkArguments,
    run: (args, _sessions, session) => run(heldOf(session), args),
    ended: runnerEnded,
  };
}

/*
 * The session ops: Start, Continue, time (observe, step, catch-up) and pacing skip, and the run's binding. Each but
 * the binding wraps the adapter's function of the same work; `basis` is the revision the caller acted on.
 */
/** A time observation at `atMs`, with the media progress played; a basis an op since replaced refuses it. */
const observeTime = sessionOp(
  (args): args is ClockObservation => isClockObservation(args),
  (held, args) => {
    const { atMs, media, sleptMs } = args;
    held.endCatchUp();
    const result = observePlayerRuntimeTime(held.sessionForOperation(), atMs, media, sleptMs);
    return publishing(held, result.session, result.outcome);
  },
);

export function sessionOps(context: PlayerOpsContext) {
  return {
    ...sessionRunOps(context),
    ...sessionInputOps(),
    ...catchUpOps(context),
  } satisfies BridgeOps;
}

/** The session's run: its start and continuation, its call view and its binding to the page's run. */
function sessionRunOps(context: PlayerOpsContext) {
  /** The recording of the Start being made, until its session is held; what a first command's throw keeps. */
  let attempt: RecordedSelection | null = null;
  return {
    start: {
      session: "none",
      checkArguments: (args): args is StartArguments =>
        isRecord(args) &&
        exactly(args, ["plan", "options", "recording"], ["random", "run", "debug"]) &&
        typeof args.plan === "string" &&
        isStartOptions(args.options) &&
        typeof args.recording === "boolean" &&
        absentOr(args, "random", isStartRandom) &&
        absentOr(args, "run", isRunBegin) &&
        absentOr(
          args,
          "debug",
          (debug) => isRecord(debug) && exactly(debug, ["step"]) && debug.step === true,
        ),
      run: (args, sessions) => {
        // `recording` is the page's, and asks for nothing: the host records every Start.
        const { plan, options, random, run, debug } = args;
        // The Start's run begins before its session, which binds to it; a Start of a run that ended starts nothing.
        if (run !== undefined && !ensureRun(context.exportObservation, run))
          throw new RetiredRunError(run.run);
        const heldPlan = context.plans.get(plan);
        if (heldPlan === undefined) throw new Error(`No plan '${plan}' is held.`);
        // The Start's Playroom owns its session from its first statement, under the newest intent it carries.
        const control = startRandom(context.random, random);
        // A Start while Debug traces traces from its first statement, in the debug form where its plan has one.
        const tracing = context.trace.on;
        // The check admits the storage entries, temporal context and profile as any records.
        // EVIDENCE: validation: the engine validates them.
        const data = options as StartOptions;
        const started = (build: HeldBuild) => {
          attempt = null;
          const runner = build.fresh(data);
          if (control !== null) runner.setRandomControl(control);
          // The session's trace identity, before its first command: the Start's epoch becomes the connection's once
          // the runtime anchored it, and goes again if its reply is not posted (`ConnectionTrace.deliver`).
          const trace = context.trace.session();
          runner.deliverTrace(trace);
          // Each Start's recording begins at its fresh state, before its first command, and replaces the connection's
          // (#3040): provisionally, its delivery's; a throw keeps it only through `keptOnError`.
          runner.beginRecording();
          attempt = { planToken: plan, session: null, recording: () => runner.recording() };
          context.recorded.set(attempt);
          const held = new HeldSession(
            createGeneratedPlayerSession(runner, debug === undefined ? {} : { step: true }),
            plan,
            context,
            NO_MARKS,
            random?.owner ?? null,
            control,
            trace,
          );
          const id = sessions.add(held);
          attempt = null;
          context.recorded.set(selectionOf(held));
          const view = held.introduce(null);
          return { result: null, session: id, eventsThrough: view.eventsThrough, view };
        };
        if (debug === undefined && control === null && !tracing) return started(heldPlan.build);
        // A session under a control or a trace runs the debug form, where an author's draw can pause and the trace
        // records; where the Tease has none or its load fails it keeps the release form, untraced, and under a control
        // its first author's draw on Ask ends it by the named fault.
        if (debug === undefined)
          return debugFormOf(context, plan)
            .catch(() => null)
            .then((form) => {
              if (run !== undefined && !ensureRun(context.exportObservation, run))
                throw new RetiredRunError(run.run);
              return started(form?.kind === "available" ? form.build : heldPlan.build);
            });
        return debugFormOf(context, plan).then((form) => {
          if (form.kind === "unavailable") throw new GeneratedSessionRefused(form.reason);
          // A diagnostic halt of another session, taken while the form loaded, may have begun a newer run.
          if (run !== undefined && !ensureRun(context.exportObservation, run))
            throw new RetiredRunError(run.run);
          return started(form.build);
        });
      },
      // A Start whose first command threw keeps its attempt's recording, frozen at the throw, once its error crossed.
      keptOnError: () => {
        const kept = attempt;
        attempt = null;
        return kept === null ? null : () => context.recorded.hold(kept);
      },
    } satisfies BridgeOp<StartArguments, null, "none">,
    continue: sessionOp<
      ContinueAdmitted,
      ContinueCaptureOutcome,
      {
        readonly capture: {
          readonly wallClockMs: number;
          readonly temporalContext: TemporalContext;
        };
      }
    >(
      (args): args is ContinueAdmitted =>
        isRecord(args) &&
        exactly(args, ["capture"]) &&
        isRecord(args.capture) &&
        exactly(args.capture, ["wallClockMs", "temporalContext"]) &&
        isEpochTime(args.capture.wallClockMs) &&
        isRecord(args.capture.temporalContext),
      (held, args) => {
        // EVIDENCE: validation: the engine validates the temporal context, which the check admits as any record.
        const { capture } = args as {
          readonly capture: {
            readonly wallClockMs: number;
            readonly temporalContext: TemporalContext;
          };
        };
        const result = continuePlayerRuntimeSession(held.sessionForOperation(), capture);
        return publishing(held, result.session, result.outcome);
      },
    ),
    // Starts or ends the call view of the session's publications (the view projection). Its reply is the latest
    // publication's call view, which the main side merges into the publication of the same revision; it publishes
    // nothing.
    viewCalls: sessionOp(
      (args): args is { readonly on: boolean } =>
        isRecord(args) && exactly(args, ["on"]) && typeof args.on === "boolean",
      (held, args) => {
        const { on } = args;
        held.viewingCalls = on;
        return { result: held.callView(on), view: null };
      },
      false,
    ),
    beginRecording: sessionOp(
      (args): args is RunBegin | null => args === null || isRunBegin(args),
      (held, args) => {
        // Continue hands over a session the Playroom held already: it begins Continue's run, which the session joins.
        const run = args;
        if (run !== null && !ensureRun(context.exportObservation, run))
          throw new RetiredRunError(run.run);
        held.bindRun();
        // Continue's recording begins at the restored state, before its capture, and replaces the connection's (#3040).
        // A catch-up copy carries the recording it began from: it goes, as at a change of control.
        const session = held.sessionForOperation();
        const catchUp = held.endCatchUp();
        if (catchUp !== null) dropPlayerRuntimeCatchUp(catchUp);
        session.engine.beginRecording(session);
        context.recorded.set(selectionOf(held));
        return { result: null, view: null };
      },
    ),
  };
}

/** The session's inputs and time: an input's observation, a time step, a pacing skip. */
function sessionInputOps() {
  return {
    observeTime,
    // The observation the input chain makes first, which reads no basis.
    observeInput: { ...observeTime, readsBasis: false },
    stepTime: sessionOp(
      (args): args is { readonly targetMs: number } =>
        isRecord(args) && exactly(args, ["targetMs"]) && isTime(args.targetMs),
      (held, args) => {
        const { targetMs } = args;
        held.endCatchUp();
        const next = stepPlayerRuntimeTime(held.sessionForOperation(), targetMs);
        return publishing(held, next, { moved: next !== held.sessionForOperation() });
      },
    ),
    skipPacing: sessionOp(
      (args): args is { readonly actionId: number; readonly observe?: Observation } =>
        isRecord(args) &&
        admitsObservation(args, ["actionId"]) &&
        typeof args.actionId === "number",
      (held, args): OpOutcome<PlayerCompletionOutcome | null> => {
        const { actionId, observe } = args;
        const session = observedForOperation(held, observe);
        // The gate the caller saw, after the observation it carries: input never targets another action.
        if (playerRuntimePacingGate(session)?.actionId !== actionId)
          return publishing(held, session, null);
        held.endCatchUp();
        const result = skipPlayerRuntimePacing(session);
        return result === null
          ? publishing(held, session, null)
          : publishing(held, result.session, result.outcome);
      },
      // Input: its staleness is the gate's action ID, checked above, not a basis, as for the input ops.
      false,
    ),
  };
}

/**
 * A catch-up begun, stepped, adopted or dropped. A step goes on while its time budget lasts, or, under Debug's replay,
 * for the steps its recorded receipt names (`PlayerOpsContext.catchUpQuota`).
 */
function catchUpOps(context: PlayerOpsContext) {
  return {
    beginCatchUp: sessionOp(
      (args): args is { readonly targetMs: number } =>
        isRecord(args) && exactly(args, ["targetMs"]) && isTime(args.targetMs),
      (held, args) => {
        const { targetMs } = args;
        const replaced = held.endCatchUp();
        if (replaced !== null) dropPlayerRuntimeCatchUp(replaced);
        // No copy for a debug build's session: the step then answers "dropped", and the page observes whole.
        const catchUp = beginPlayerRuntimeCatchUp(held.sessionForOperation(), targetMs);
        if (catchUp !== null) held.beginCatchUp(catchUp);
        return { result: null, view: null };
      },
    ),
    stepCatchUp: sessionOp(
      (args): args is { readonly budgetMs: number } =>
        isRecord(args) && exactly(args, ["budgetMs"]) && isTime(args.budgetMs),
      (held, args): OpOutcome<"more" | "done" | "dropped"> => {
        const { budgetMs } = args;
        const catchUp = held.catchUp;
        if (catchUp === null) return { result: "dropped", view: null };
        // A duration on the host's own clock: after each step the catch-up goes on while it lasts.
        const until = performance.now() + budgetMs;
        const progress: CatchUpProgress = { steps: 0, boundary: null };
        const quota = context.catchUpQuota;
        // A recorded yield came at the gate after its last step; any other end came with the gate still open.
        const more =
          quota === null
            ? () => performance.now() < until
            : quota.boundary === "yield"
              ? () => progress.steps < quota.steps
              : () => progress.steps <= quota.steps;
        const step = stepPlayerRuntimeCatchUp(catchUp, more, progress);
        if (step === "dropped") held.endCatchUp();
        // The steps it took and where it returned, recorded with the reply in Debug's recording.
        return {
          result: step,
          view: null,
          progress: progress.steps,
          ...(progress.boundary === null ? {} : { boundary: progress.boundary }),
        };
      },
      false,
    ),
    adoptCatchUp: sessionOp(
      (args): args is null => args === null,
      (held) => {
        // The copy began from the session as `sessionForOperation` gave it (`beginCatchUp`): it is adopted on the
        // publication as it is.
        const catchUp = held.endCatchUp();
        const adopted =
          catchUp === null ? null : adoptPlayerRuntimeCatchUp(held.publication, catchUp);
        if (adopted === null) return { result: { adopted: false }, view: null };
        const view = held.publish(adopted);
        return { result: { adopted: true }, eventsThrough: view.eventsThrough, view };
      },
      false,
    ),
    dropCatchUp: sessionOp(
      (args): args is null => args === null,
      (held) => {
        const dropped = held.endCatchUp();
        if (dropped !== null) dropPlayerRuntimeCatchUp(dropped);
        return { result: null, view: null };
      },
      false,
    ),
  };
}

/**
 * The random part of work that begins a session: the Playroom that starts it, whose session it is from its first
 * statement, and its newest random intent, which the host aligns to first.
 */
export interface StartRandom {
  readonly owner: number;
  readonly intent?: RandomIntent;
}

const isStartRandom = (value: unknown): value is StartRandom =>
  isRecord(value) &&
  exactly(value, ["owner"], ["intent"]) &&
  typeof value.owner === "number" &&
  Number.isSafeInteger(value.owner) &&
  value.owner >= 1 &&
  absentOr(value, "intent", (intent) => isRandomIntent(intent) && intent.owner === value.owner);

/** Aligns to a Start's random intent; the control its owner's session starts with, or `null`. */
function startRandom(
  random: RandomState,
  start: StartRandom | undefined,
): RandomControlOptions | null {
  if (start === undefined) return null;
  if (start.intent !== undefined) alignRandom(random, start.intent);
  return ownedRandom(random, start.owner)?.control ?? null;
}

/** A held session's introduction, with its plan's metadata when the plan is its own. */
export function introduction(
  held: HeldSession,
  context: PlayerOpsContext,
  own: boolean,
): Introduction {
  const build = context.plans.get(held.planToken)?.build;
  return held.introduce(own && build !== undefined ? planMetadata(build) : null);
}

/** `held`'s recording as the connection reads it: its runner's now, through each replacement and adoption. */
function selectionOf(held: HeldSession): RecordedSelection {
  return {
    planToken: held.planToken,
    session: held,
    recording: () => held.publication.engine.recording(),
  };
}
