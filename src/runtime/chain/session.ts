import { capturedMediaAdmission, type CapturedMediaAdmission } from "../actions/capture.js";
import { awaitEntries, type ChainCalls } from "../entries/await.js";
import {
  type GeneratedLibrary,
  runtimeLibrary,
  type SessionEvent,
  type SessionState,
} from "../entries/library.js";
import {
  unadmittedEnd,
  unadmittedEntries,
  UnadmittedForm,
  type UnadmittedOutcome,
} from "../entries/unadmitted.js";
import { timerEntries } from "../entries/timers.js";
import { transferEntries } from "../entries/transfers.js";
import { fromCanonical, toCanonical } from "../native/values/codec.js";
import { copyNativeValue } from "../native/values/copy.js";
import {
  canonicalSpeaker,
  copySpeakers,
  type NativeSpeaker,
  speakerRoots,
} from "../native/operations/speakers.js";
import type { NativeValue } from "../native/values/native-value.js";
import { catchUpThrough, recordObservation, settleDueTimer } from "../operations/observe-time.js";
import { stopAllMediaForSessionEnd } from "../operations/media-lifecycle.js";
import { mediaLoadReport, type MediaReportOutcome } from "../operations/media-reports.js";
import { captureExternalData } from "../../external-data-capture.js";
import { entryMediaHooks } from "../entries/media.js";
import type { ContinueCaptureOutcome } from "../operations/continue-capture.js";
import { type ActionCompletionOptions, completionTarget } from "../operations/complete-action.js";
import {
  type InteractionUpdateOutcome,
  updatePendingInteraction,
} from "../operations/update-interaction.js";
import type { ActionCompletionOutcomeOf, TimeObservationOutcome } from "../operations/model.js";
import { timerHandlerHoldsCatchUp } from "../operations/timer-lifecycle.js";
import { RuntimeFault, RuntimeSessionError } from "../errors.js";
import type { SettlementOf } from "../actions/model.js";
import {
  type MediaPlaybackProjection,
  mediaPlaybackProjection,
  type StageProjection,
  stageProjection,
} from "../background/media-projection.js";
import { coreClick, type PermanentButtonProjection } from "../background/permanent-buttons.js";
import type { MessagePresentation } from "../../message-presentation.js";
import type { PresentationSettings } from "../../temporal.js";
import { admittedCapabilityBuiltins, type RuntimeCapabilities } from "../host-data/capabilities.js";
import type { RuntimeScriptStorageEntrySnapshot } from "../host-data/script-storage.js";
import { keepMissingName, type MissingName } from "../debug/missing-names.js";
import { stepPlace } from "../debug/step-places.js";
import type { RuntimeSessionCallPath } from "../debug/session-views.js";
import { dropUnreachableRecordsFrom } from "../snapshot/record-collection.js";
import {
  type ActivationRecord,
  SaveRecordNumbering,
  type SavedScope,
} from "../snapshot/save-records.js";
import { createFreshGeneratedState } from "../snapshot/snapshot-construction.js";
import { storageSlots } from "../../storage-slots.js";
import {
  type FreshRuntimeOptions,
  type RuntimeSnapshot,
  type RuntimeStatus,
} from "../snapshot/state.js";
import { haltSession } from "../operations/session-end.js";
import {
  stopAllTimersForSessionEnd,
  timerSpan,
  type TimerAction,
  type TimerHooks,
} from "../operations/timer-lifecycle.js";
import { copyPlainData, publishResult } from "../values/plain-data.js";
import type { SerializableRuntimeValue } from "../../values/value-shapes.js";
import { type GeneratedBuild, inRegion, type Region, regionFacts } from "./build.js";
import {
  activationView,
  type ChainFrame,
  type PlaceOwner,
  chainRoots,
  copyFrame,
  type FrameView,
  frameView,
  type GeneratedState,
  heldReferences,
  runningBlocks,
  runningButtons,
  type SlotValue,
} from "./chain.js";
import {
  copyCreators,
  creatorHooks,
  creatorRoots,
  type Creators,
  emptyCreators,
  pruneCreators,
} from "./creators.js";
import { buttonEntries } from "../entries/buttons.js";
import {
  pressButton,
  type PermanentButtonPressOutcome,
} from "../operations/press-permanent-button.js";
import {
  drive,
  type DriverUnits,
  type FlowBreaks,
  type GeneratedExecution,
  generatedExecution,
  waitingQuestion,
} from "./driver.js";
import {
  firstPosition,
  positionAt,
  rowPosition,
  unitAdmits,
  unitOf,
} from "../random/statement-units.js";
import type { OtherDueWork } from "../operations/timed-work.js";
import type { CompletionSink } from "../operations/catch-up-state.js";
import { pruneRecords } from "./records.js";
import {
  generatedAnswerPresentation,
  generatedButtonProjection,
  generatedCallStack,
  generatedTemporalPresentation,
  generatedView,
  generatedEventStop,
  generatedStatementStop,
  type EventStopView,
  type StatementStopView,
  type GeneratedSessionView,
  recordGeneratedContinueCapture,
} from "./host-operations.js";
import {
  type GeneratedVariables,
  generatedVariables,
  liveTraceOwners,
  shareVariableIdentity,
  type VariableOwner,
} from "./variable-previews.js";
import { type DebugPlace, type ResumePlace, startedPlace } from "../../plan/instruction-places.js";
import { tablePlace } from "./places.js";
import { readGeneratedSave, type SaveRead, writeGeneratedSave } from "./save.js";
import { SessionStops, type StatementUnitHooks } from "./stepping.js";
import {
  type TraceAnchor,
  type RuntimeDebugContext,
  type TraceStore,
  traceStoreOf,
} from "../debug/debug-trace.js";
import { sourcePathOf } from "../scopes/activation-validation.js";
import { GLOBAL_SCOPE_ID } from "../scopes/prepared-references.js";
import { GeneratedTrace, guardedTrace } from "./trace-hooks.js";
import {
  compileRandomPolicy,
  dueRoundUnit,
  RandomControl,
  resumeRequest,
  type UnitReplay,
  withoutPending,
  RandomReplayDivergence,
  RandomSuspension,
  type RandomChoiceReceipt,
  type PausableRandomControlOptions,
  type RandomDecisionRefusal,
  type RandomDrawResolutionOutcome,
  type RandomPolicy,
} from "../random/random-control.js";
import { randomDrawPending } from "../operations/model.js";
import { RuntimeDataError } from "../operations/support.js";
import { completeWaiting, familyEntries } from "./waiting-kinds.js";
import {
  type GeneratedHostMove,
  type GeneratedPlay,
  type GeneratedPlayPoint,
  playThrough,
} from "./play-on.js";
import {
  applyStorageEdit,
  type ExternalStorageEditOutcome,
} from "../operations/external-storage-edit.js";
import type { DebugModeOutcome } from "../operations/debug-mode.js";

export type GeneratedEvent = SessionEvent<GeneratedState>;

/**
 * What `run` gives: the operation's events, detached and frozen, and, in such a build, `unadmitted`
 * when generated code reached a form the generator does not admit yet, which ended the session.
 */
export interface GeneratedRunResult {
  readonly events: readonly GeneratedEvent[];
  readonly unadmitted?: UnadmittedOutcome;
  /** The chosen outcomes the operation accepted, in draw order; absent when none. */
  readonly randomChoices?: readonly RandomChoiceReceipt[];
  /** Why the host's decision at the draw the operation paused at was refused; absent when none was. */
  readonly randomRefusal?: RandomDecisionRefusal;
}

/**
 * A host's random control (`docs/runtime/DEBUGGING.md#controlled-randomness`), answered at once, so `decide` is
 * required, unless `mayPause` lets a ranged timer's round in catch-up pause. At creation, restore and fork it is the
 * session's; at a command, absent keeps the session's, `null` leaves that command's draws natural, and a control
 * replaces the session's for that command.
 */
export interface GeneratedRandomOptions {
  readonly randomControl?: PausableRandomControlOptions | null;
  /** Debug's value trace, which only a debug build's session takes. */
  readonly debugTrace?: RuntimeDebugContext;
}

/** What `resumeRandomDraw` gives: the finished operation's events and how the request was taken. */
export interface GeneratedResumption extends GeneratedRunResult {
  readonly outcome: RandomDrawResolutionOutcome;
}

/** `resumeRandomDraw`'s options: a command's, and a host's call once the request is admitted. */
export interface GeneratedResumeOptions extends GeneratedRandomOptions {
  /**
   * Called once the request and the options are checked and the request taken, before anything changes; it reads the
   * session, never changes it.
   */
  readonly admitted?: () => void;
}

export interface GeneratedObservation extends GeneratedRunResult {
  readonly outcome: TimeObservationOutcome;
}

/** What `reportMediaLoad` gives: its events and its outcome. */
export interface GeneratedMediaReport extends GeneratedRunResult {
  readonly outcome: MediaReportOutcome;
}

/** What `completeAction` gives: its events and its outcome, its settlements owned by their await's place. */
export interface GeneratedCompletion extends GeneratedRunResult {
  readonly outcome: ActionCompletionOutcomeOf<SettlementOf<PlaceOwner>>;
}

/** What `applyExternalStorageEdit` gives: its event, if it applied, and its outcome. */
export interface GeneratedStorageEdit extends GeneratedRunResult {
  readonly outcome: ExternalStorageEditOutcome;
}

/** What `updateInteraction` gives: no events, and its outcome. */
export interface GeneratedUpdate extends GeneratedRunResult {
  readonly outcome: InteractionUpdateOutcome;
}

/** What `pressPermanentButton` gives: its event, if the click was accepted, and its outcome. */
export interface GeneratedPress extends GeneratedRunResult {
  readonly outcome: PermanentButtonPressOutcome;
}

/** What `recordContinueCapture` gives: no events, and its outcome. */
export interface GeneratedContinueCapture extends GeneratedRunResult {
  readonly outcome: ContinueCaptureOutcome;
}

/** What `setDebugMode` gives: no events, and its outcome. */
export interface GeneratedDebugMode extends GeneratedRunResult {
  readonly outcome: DebugModeOutcome;
}

/** A session as `playOn` works on it, inside its one operation. */
export interface PlayedSession {
  readonly chain: readonly ChainFrame[];
  state(): GeneratedState;
  /** Drops the events so far, so that they do not pile up over the call. */
  drive(): GeneratedRunResult;
  catchUp(): void;
  load(mediaId: unknown, report: unknown): GeneratedMediaReport;
  answer(request: unknown, capturedMedia: CapturedMediaAdmission | undefined): GeneratedCompletion;
}

/** The whole state as detached plain data: the session's fields with its speakers, its globals and its chain. */
export interface GeneratedStateView {
  readonly state: GeneratedState & Pick<RuntimeSnapshot, "speakers">;
  readonly globals: readonly { readonly name: string; readonly value: SerializableRuntimeValue }[];
  readonly chain: readonly FrameView[];
  /** The records of the variables blocks share that the chain names, by their numbers in `chain`. */
  readonly scopes: readonly SavedScope[];
}

const CREATE = Symbol("GeneratedRuntimeSession");
/** Only this module holds it, so that no caller of `playInside` reaches a session's state (ADR 0025). */
const PLAY = Symbol("playOn");

/**
 * What a fork copies of a session: its fields, globals, speakers, chain and creators, sharing nothing with it; a unit's
 * copy shares only the session's globals map, which global-rooted handles keep as their owner (`#copyState`).
 */
interface UnitCopy {
  readonly snapshot: GeneratedState;
  readonly globals: Map<string, NativeValue>;
  readonly speakers: NativeSpeaker[];
  readonly chain: ChainFrame[];
  readonly creators: Creators;
}

/**
 * A session of `build` from a fresh state, with the host's functions `builtins`, admitted by
 * `admittedCapabilityBuiltins`.
 */
export function createFreshGeneratedSession(
  build: GeneratedBuild<GeneratedLibrary>,
  fresh: FreshRuntimeOptions,
  builtins?: RuntimeCapabilities["builtins"],
  options?: GeneratedRandomOptions,
): GeneratedRuntimeSession {
  const policy = randomPolicyOf(build, options) ?? null;
  const admitted = admittedCapabilityBuiltins(builtins);
  const { state, globals, speakers } = freshGeneratedState(build, fresh);
  return new GeneratedRuntimeSession(
    CREATE,
    build,
    state,
    globals,
    speakers,
    [],
    emptyCreators(),
    admitted,
    policy,
  );
}

/** Reads and checks a save's `text` for `build` as `restoreGeneratedSession` does, making no session of it. */
export function checkGeneratedSave(build: GeneratedBuild<GeneratedLibrary>, text: string): void {
  readGeneratedSave(build, text);
}

/**
 * A session of `build` continued from a save's text, or what `readSaveOnce` read of it, read whole (`readGeneratedSave`)
 * before any of it runs. A save holds no host function: the session has the ones `builtins` gives it now, admitted as
 * `createFreshGeneratedSession` admits them. `stepping` arms Step, which no save holds (a recording's anchor does,
 * #3040); a release build has none (`TypeError`).
 */
export function restoreGeneratedSession(
  build: GeneratedBuild<GeneratedLibrary>,
  save: string | SaveRead,
  builtins?: RuntimeCapabilities["builtins"],
  options?: GeneratedRandomOptions,
  stepping = false,
): GeneratedRuntimeSession {
  if (stepping && build.debug === null)
    throw new TypeError("A session of a release build has no statement stops.");
  const policy = randomPolicyOf(build, options) ?? null;
  const admitted = admittedCapabilityBuiltins(builtins);
  const { state, globals, speakers, chain, creators } = readGeneratedSave(build, save);
  return new GeneratedRuntimeSession(
    CREATE,
    build,
    state,
    globals,
    speakers,
    chain,
    creators,
    admitted,
    policy,
    stepping,
  );
}

/** A fresh state of `build`, and its globals' and speakers' native owners. */
export function freshGeneratedState(
  build: Pick<GeneratedBuild<GeneratedLibrary>, "facts">,
  fresh: FreshRuntimeOptions,
): {
  readonly state: GeneratedState;
  readonly globals: Map<string, NativeValue>;
  readonly speakers: NativeSpeaker[];
} {
  const state = createFreshGeneratedState(build.facts, fresh);
  // The globals' native owner is the map; the state's own list stays empty, so a declaration cannot leave it stale.
  const globals = new Map(state.globals.map(({ name, value }) => [name, fromCanonical(value)]));
  return { state: { ...state, globals: [] }, globals, speakers: [] };
}

const NO_NAMES: readonly MissingName[] = Object.freeze([]);

/** What keeps in `kept` each name a play of `build` finds missing, or `null` with Debug off (`SessionState.missing`). */
function missingHook(
  build: Pick<GeneratedBuild<GeneratedLibrary>, "facts" | "places">,
  debugMode: boolean,
  kept: Map<string, MissingName>,
): SessionState["missing"] {
  if (!debugMode) return null;
  return (place, name, there, after) => {
    const whole = tablePlace(build.places, place);
    const at = after === undefined ? whole : stepPlace(build.facts, whole, after);
    keepMissingName(kept, sourcePathOf(build.facts, at.instruction), at.span, name, there);
  };
}

/**
 * The state the library's entries work on in a session of `build`: `snapshot`, `globals` and `speakers`, the build's
 * spans, the delay family's answers and media waits `execution`, its timers' hooks `timers`, `calls` its running
 * region, the host's admitted functions `builtins`, if any. A selective `say` stages on a shallow copy whose generator
 * and speaker warnings, the parts such a `say` changes in place, are copied; any other on a copy of the whole state.
 */
export function generatedSessionState(
  build: Pick<
    GeneratedBuild<GeneratedLibrary>,
    "facts" | "places" | "instructionSpans" | "saySelective" | "placeRegions" | "awaits"
  >,
  snapshot: GeneratedState,
  globals: Map<string, NativeValue>,
  speakers: NativeSpeaker[],
  execution: GeneratedExecution,
  timers: TimerHooks<GeneratedState, TimerAction>,
  calls: Pick<ChainCalls, "region">,
  builtins?: RuntimeCapabilities["builtins"],
  missingNames = new Map<string, MissingName>(),
): SessionState<GeneratedState> {
  return {
    snapshot,
    globals,
    speakers,
    ...(builtins === undefined ? {} : { builtins }),
    heldNameLists: new WeakMap(),
    startValue: null,
    kept: null,
    // The handles the chain's frames hold in their slots, which the session's constructor registers.
    references: [],
    traced: false,
    trace: null,
    // (a field, not a getter, which here slowed every read of a play, also with Debug off)
    missing: missingHook(build, snapshot.debugMode, missingNames),
    events: [],
    span: (place) => tablePlace(build.places, place).span,
    instructionSpan: (place) => tablePlace(build.instructionSpans, place),
    placeInstruction: (place) => tablePlace(build.places, place).instruction,
    randomControl: null,
    here: (place) => inRegion(calls.region, build.placeRegions[place], place, "place"),
    ownAwait: (place, resume) => {
      const instruction = build.places[place]?.instruction;
      if (
        instruction === undefined ||
        startedPlace(instruction) !== resume ||
        !build.awaits.has(resume)
      )
        throw new Error(
          `The entry at place ${place} names the resume place ${String(resume)}, not its own await.`,
        );
    },
    saySelective: (place) => {
      tablePlace(build.places, place);
      return build.saySelective[place];
    },
    catalogs: build.facts,
    stage(selective) {
      const state = this.snapshot;
      return selective
        ? { ...state, rng: { ...state.rng }, warnedSpeakerIds: [...state.warnedSpeakerIds] }
        : copyPlainData(state, "fork");
    },
    commit(staged) {
      Object.assign(this.snapshot, staged);
    },
    halt(span) {
      const state = this.snapshot;
      // Every timer, then every media, stops without an event, and every button goes; their creators go at the
      // operation's end.
      stopAllTimersForSessionEnd(state);
      stopAllMediaForSessionEnd(state);
      haltSession(state, this.events, span);
    },
    execution,
    mediaWaits: execution.mediaWaits,
    timers,
  };
}

/**
 * A session of generated code over a loaded build: its state, its globals' native owner and its frame chain stay
 * private. Its host reads are `host-operations.ts`'s; the other host operations are refused by name, changing
 * nothing. An operation that throws ends the session, and so does a run that reaches
 * `rt.unadmitted`: every later call throws, naming its cause or the form.
 */
export class GeneratedRuntimeSession {
  readonly #build: GeneratedBuild<GeneratedLibrary>;
  readonly #state: SessionState<GeneratedState>;
  readonly #execution: GeneratedExecution;
  readonly #chain: ChainFrame[];
  /** Who started each timer a block may still run for (`creators.ts`). */
  readonly #creators: Creators;
  readonly #flow: FlowBreaks;
  readonly #calls: ChainCalls;
  readonly #files: readonly Region[];
  readonly #functions: Readonly<Record<number, Region>>;
  readonly #blocks: Readonly<Record<number, Region>>;
  readonly #stops: SessionStops | null;
  /** The names found missing with Debug on (`keepMissingName`), as a fork takes them over and no save holds them. */
  readonly #missingNames = new Map<string, MissingName>();
  /** The host's random control for every command that gives none, or `null`. */
  readonly #randomPolicy: RandomPolicy | null;
  #operating = false;
  /**
   * Whether the session has not started, its chain empty: a Start's, or paused before its first instruction (#4637). A
   * trace's epoch begins there as `start` (#3027 step 7).
   */
  #fresh: boolean;
  /** The trace the running operation records into, or `null`: its random control and units stage with it. */
  #recording: TraceStore | null = null;
  /**
   * What a trace's operation anchors at (`TraceAnchor`), a new one after each operation, traced or not: a trace
   * goes on in its epoch only from the operation it last recorded.
   */
  #anchor: TraceAnchor;
  /** What an operation threw, which ended the session, or `null`. */
  #thrown: { readonly error: unknown } | null = null;
  /** The form generated code stopped at, which ended the session, or `null`. */
  #unadmitted: UnadmittedOutcome | null = null;
  /**
   * The author's unit that runs (#3027, step 6): the frame at the stop or unit row it began at, that place and its
   * slots, the registry's length, a copy of the state where its undo takes one (`statement-units.ts`), and whether
   * nothing ran before it (#4637); else `null`.
   */
  #unit: {
    readonly frame: ChainFrame;
    readonly place: ResumePlace | DebugPlace;
    readonly slots: readonly SlotValue[];
    readonly references: number;
    readonly copy: UnitCopy | null;
    readonly unstarted: boolean;
  } | null = null;
  /** Whether the drive that runs began with no frame and has entered no region at a stop or unit row yet. */
  #unstarted = false;
  /** The driver's and the stops' hooks for author units, installed while an operation's control may pause. */
  readonly #units: DriverUnits & StatementUnitHooks = {
    ask: (mark) => {
      this.#endUnit();
      return this.#unitAt(mark) !== null;
    },
    unit: (row) => {
      this.#endUnit();
      return this.#unitAt(rowPosition(this.#build.debug!, row)) !== null;
    },
    enter: (frame) => this.#enterUnit(frame),
    leave: () => this.#endUnit(),
    pause: (error) => this.#pauseUnit(error),
  };

  /** Sessions come from `createFreshGeneratedSession`, `restoreGeneratedSession` and `fork`. */
  public constructor(
    token: typeof CREATE,
    build: GeneratedBuild<GeneratedLibrary>,
    snapshot: GeneratedState,
    globals: Map<string, NativeValue>,
    speakers: NativeSpeaker[],
    chain: ChainFrame[],
    creators: Creators,
    builtins: RuntimeCapabilities["builtins"],
    randomPolicy: RandomPolicy | null,
    /** Step armed as a restore found it, running nothing (`restoreGeneratedSession`). */
    stepping = false,
    flow: FlowBreaks | null = null,
  ) {
    if (token !== CREATE)
      throw new TypeError("Create a session of generated code with createFreshGeneratedSession.");
    this.#build = build;
    this.#randomPolicy = randomPolicy;
    this.#chain = chain;
    this.#creators = creators;
    this.#flow = flow ?? {
      count: 0,
      asked: runningBlocks(chain).map(() => true),
      question: waitingQuestion(snapshot, chain),
    };
    this.#calls = { chain, request: null, region: 0 };
    this.#execution = generatedExecution(
      build,
      speakers,
      chain,
      () => this.#state.trace,
      (due, current, events) => {
        const control = this.#state.randomControl;
        // Under a control that may pause, a ranged round is a unit a pause undoes (`dueRoundUnit`); without a control it
        // settles as it always did.
        if (control === null) this.#settleRound(due, current, events, null);
        else
          dueRoundUnit(
            control,
            current,
            this.#state.events,
            this.#recording,
            due.action.timer.range !== null,
            () => this.#settleRound(due, current, events, control),
          );
      },
    );
    this.#state = generatedSessionState(
      build,
      snapshot,
      globals,
      speakers,
      this.#execution,
      creatorHooks(this.#execution, chain),
      this.#calls,
      builtins,
      this.#missingNames,
    );
    // A session that runs on holds the handles its frames hold, bottom frame first; an ended one runs nothing.
    if (snapshot.status !== "failed" && snapshot.status !== "halted")
      for (const frame of chain)
        this.#state.references.push(...heldReferences(frame, regionFacts(build, frame)));
    // Assigned into the library, not spread, so that its getter `pending` stays a getter.
    const rt: GeneratedLibrary = Object.assign(runtimeLibrary(this.#state), {
      ...awaitEntries(this.#state, build, this.#calls),
      ...familyEntries({ state: this.#state, build, calls: this.#calls, creators }),
      ...transferEntries(this.#state, build, this.#calls, creators),
      ...timerEntries(this.#state, build, this.#calls, creators),
      ...buttonEntries(this.#state, build, this.#calls, creators),
      ...(build.unadmitted ? unadmittedEntries() : {}),
    });
    this.#stops =
      build.debug === null
        ? null
        : new SessionStops(build.debug, build.events!, build, this.#calls, this.#state);
    // A restored or forked chain's openings, bound before its first read.
    this.#stops?.bind(chain);
    if (stepping) this.#stops!.intent = "step";
    this.#fresh = chain.length === 0;
    this.#anchor = this.#newAnchor();
    const parts = this.#stops === null ? build.program(rt) : build.program(rt, this.#stops);
    this.#files = parts.files;
    this.#functions = parts.functions;
    this.#blocks = parts.blocks ?? {};
  }

  /** A timer's due round, settled by `settleDueTimer` with the session's hooks and `control`. */
  #settleRound(
    due: Extract<OtherDueWork<PlaceOwner>, { readonly kind: "timer" }>,
    current: GeneratedState,
    events: CompletionSink<PlaceOwner>,
    control: RandomControl | null,
  ): void {
    settleDueTimer(
      current,
      due.action,
      due.deadlineMs,
      timerSpan(this.#build.facts, due.action.owningInstruction),
      events,
      this.#state.timers,
      // The operation's trace records the round's visit and its draw (#3027 step 7).
      this.#recording,
      control,
    );
  }

  /**
   * Runs the chain until it stops: at an await whose action is pending, at the session's end, halted or failed, or in a
   * debug build stepping, before the next statement. At a statement stop or an event hold it runs nothing: only `step`,
   * `stepToEvent` and `runOn` go on from one. At a stop the session holds the handles its frames hold; a fault, `exit`,
   * an unadmitted form or an internal error drops every one.
   */
  public run(options?: GeneratedRandomOptions): GeneratedRunResult {
    return this.#operate(
      noArguments,
      () => (this.#held() || this.#paused() ? { events: this.#state.events } : this.#drive()),
      options,
    );
  }

  /**
   * Step: from now on the session stops before each statement it reaches. At a statement stop or an event hold it goes
   * on to the next stop; anywhere else it runs nothing, so the next `run` stops at the first statement it reaches. A
   * release build's session has no statement stops, a `TypeError` that changes nothing.
   */
  public step(options?: GeneratedRandomOptions): GeneratedRunResult {
    return this.#operate(
      () => {
        if (this.#stops === null)
          throw new TypeError("A session of a release build has no statement stops.");
      },
      () => {
        if (this.#paused()) return { events: this.#state.events };
        this.#stops!.intent = "step";
        return this.#held() ? this.#releaseAndDrive() : { events: this.#state.events };
      },
      options,
    );
  }

  /**
   * Step to event (#3027, #4388): from a statement stop or an event hold too, runs until an event is committed, then to
   * where the next command can start: an event hold, a statement stop, a wait, an await its last settlement settled, or
   * the session's end. Step stays armed after it. A release build's session has no event holds, a `TypeError` that
   * changes nothing.
   */
  public stepToEvent(options?: GeneratedRandomOptions): GeneratedRunResult {
    return this.#operate(
      () => {
        if (this.#stops === null)
          throw new TypeError("A session of a release build has no event holds.");
      },
      () => {
        if (this.#paused()) return { events: this.#state.events };
        const stops = this.#stops!;
        stops.intent = "event";
        try {
          return this.#releaseAndDrive();
        } finally {
          stops.intent = "step";
        }
      },
      options,
    );
  }

  /** Run: from now on the session stops at no statement, and it runs as `run` does, from a stop or a hold too. */
  public runOn(options?: GeneratedRandomOptions): GeneratedRunResult {
    return this.#operate(
      noArguments,
      () => {
        if (this.#paused()) return { events: this.#state.events };
        if (this.#stops !== null) this.#stops.intent = "run";
        return this.#releaseAndDrive();
      },
      options,
    );
  }

  /**
   * Resolves the draw the session is paused at, `{ drawId, outcome }` with `"natural"` or a chosen outcome, and
   * finishes the operation the draw interrupted: the unit runs again from its start and takes the resolution at the
   * draw. A request that does not fit the paused draw changes nothing.
   */
  public resumeRandomDraw(request: unknown, options?: GeneratedResumeOptions): GeneratedResumption {
    // The options read and checked once, in `#operate`'s order, before the host's call; the operation runs on them.
    const { taken, context, policy } = this.#read(() => {
      const context = this.#traceOf(options);
      const taken = resumeRequest(this.#state.snapshot.randomControl, request);
      return { taken, context, policy: randomPolicyOf(this.#build, options) };
    });
    if (!("refused" in taken)) options?.admitted?.();
    return this.#read(() =>
      this.#run(
        () => {
          if ("refused" in taken) return { events: [], outcome: taken.refused };
          const { pending, resolution } = taken;
          const state = this.#state.snapshot;
          state.randomControl = withoutPending(state.randomControl!, resolution);
          const stops = this.#stops;
          const events = this.#state.events;
          let driven: GeneratedRunResult;
          try {
            const root = pending.root;
            if (root === "executeInstruction")
              throw new Error("A generated session never pauses in executeInstruction.");
            const resumed = (): GeneratedRunResult => {
              // An author's unit is the instruction the drive enters first, at its stop or unit row, where no block may
              // start; the unit's end checks the replay before anything after it runs.
              if (pending.unit === "instruction") {
                const driven = this.#drive();
                this.#state.randomControl!.assertReplayDone();
                return driven;
              }
              // A round's unit is the catch-up that reached it: it reaches the draw as recorded before the interrupted
              // command goes on, so no block starts first.
              const before = () => pending.eventsBefore || events.length > 0;
              catchUpThrough(state, events, null, this.#execution, root, before);
              this.#state.randomControl!.assertReplayDone();
              return root === "dueWork" || state.randomControl?.pending != null
                ? { events }
                : this.#drive();
            };
            driven =
              root === "dueWork" || stops === null
                ? resumed()
                : stops.resume(root, pending.eventsBefore, resumed);
          } catch (error) {
            if (error instanceof RandomReplayDivergence)
              throw new RuntimeDataError("TSR101", error.message);
            throw error;
          }
          return {
            ...driven,
            outcome: { kind: "resolved", forced: resolution !== "natural" } as const,
          };
        },
        context,
        policy,
        // Only a session that has not started rebuilds its whole journal at the draw (#4637); the running form is #4840.
        () =>
          "refused" in taken
            ? null
            : { ...taken.replay, whole: this.#state.snapshot.status === "ready" },
      ),
    );
  }

  /** Whether the session stands at a paused draw, where nothing runs until `resumeRandomDraw` resolves it. */
  #paused(): boolean {
    return this.#state.snapshot.randomControl?.pending != null;
  }

  /**
   * Whether the session stands at a statement stop, an event hold or, paused at an author's draw, a unit row: its
   * running top frame at a negative place.
   */
  #held(): boolean {
    return this.#state.snapshot.status === "running" && (this.#chain.at(-1)?.place ?? 0) < 0;
  }

  /** Takes an event hold the top frame stands at, then drives; a statement stop the region itself goes on from. */
  #releaseAndDrive(): GeneratedRunResult {
    this.#stops?.release(this.#chain.at(-1));
    return this.#drive();
  }

  /** An unadmitted form ends the session with its outcome. */
  #drive(): GeneratedRunResult {
    this.#unstarted = this.#chain.length === 0;
    try {
      drive({
        state: this.#state,
        flow: this.#flow,
        execution: this.#execution,
        chain: this.#chain,
        calls: this.#calls,
        build: this.#build,
        files: this.#files,
        functions: this.#functions,
        blocks: this.#blocks,
        creators: this.#creators,
        stops: this.#stops,
        units: this.#stops?.units === this.#units ? this.#units : null,
      });
    } catch (error) {
      this.#unit = null;
      this.#state.references.length = 0;
      if (!(error instanceof UnadmittedForm)) throw error;
      this.#unadmitted = error.outcome;
      return { events: this.#state.events, unadmitted: this.#unadmitted };
    }
    return { events: this.#state.events };
  }

  /**
   * The unit position `position` (a mark's, or a unit row's after them) starts under the running control, or `null`.
   */
  #unitAt(position: number) {
    const control = this.#state.randomControl;
    if (control === null || !control.tracking) return null;
    const unit = unitOf(this.#build.debug!, position);
    return unit !== null && control.mayPauseIn(unit.instruction, unit.rounds) ? unit : null;
  }

  /** Begins the unit of the stop or unit row `frame` stands at, if its instruction starts one. */
  #enterUnit(frame: ChainFrame): void {
    if (frame.place >= 0) return;
    const unstarted = this.#unstarted;
    this.#unstarted = false;
    const position = positionAt(this.#build.debug!, frame.place);
    if (position === undefined) return;
    const unit = this.#unitAt(position);
    if (unit === null) return;
    const copy = unit.copy ? this.#copyState(true) : null;
    if (
      !this.#state.randomControl!.beginUnit(
        this.#state.snapshot,
        this.#state.events,
        this.#recording,
        (instruction, kind) => unitAdmits(unit, instruction, kind),
      )
    )
      return;
    this.#unit = {
      frame,
      place: frame.place,
      slots: frame.slots.slice(),
      references: this.#state.references.length,
      copy,
      unstarted: unstarted && position === firstPosition(this.#build.facts, this.#build.debug!),
    };
  }

  /** Ends the author's unit that runs, if any. */
  #endUnit(): void {
    if (this.#unit === null) return;
    this.#unit = null;
    this.#state.randomControl?.endUnit(this.#recording);
  }

  /**
   * A region threw `error` in an author's unit: a draw that paused there undoes the unit, the session standing at its
   * stop or unit row as before it, or unstarted (#4637), with the draw pending. A script fault ends the unit,
   * its replay checked (`TSR101` when it has not replayed as recorded); any other error discards it.
   * Whether it paused.
   */
  #pauseUnit(error: unknown): boolean {
    const open = this.#unit;
    const control = this.#state.randomControl;
    this.#unit = null;
    if (open === null || control === null) return false;
    if (error instanceof RuntimeFault) {
      control.endUnit(this.#recording);
      return false;
    }
    if (!(error instanceof RandomSuspension)) {
      control.discardUnit(this.#recording);
      return false;
    }
    control.abortUnit(error, this.#state.snapshot, this.#state.events, this.#recording);
    if (open.copy !== null) this.#adopt(open.copy);
    else {
      open.frame.place = open.place;
      open.frame.slots.length = 0;
      open.frame.slots.push(...open.slots);
      this.#state.references.length = open.references;
    }
    // Undone before its first instruction, the session has not started (#4637).
    if (open.unstarted) {
      this.#chain.length = 0;
      this.#state.references.length = 0;
      this.#state.snapshot.status = "ready";
    }
    const stops = this.#stops!;
    const root = stops.pausedCommand();
    const snapshot = this.#state.snapshot;
    snapshot.randomControl = {
      forcedChoices: snapshot.randomControl?.forcedChoices ?? 0,
      pending: {
        draw: error.draw,
        unit: "instruction",
        root,
        instructionBudget: null,
        instructionsUsed: null,
        eventsBefore:
          root === "stepToEvent" && (stops.committedBefore || this.#state.events.length > 0),
        forced: error.journal.forced,
        builtinResults: error.journal.builtinResults,
      },
    };
    return true;
  }

  /**
   * A copy of the whole state, as a fork takes it. A unit's copy (`inPlace`) is made the session's again by `#adopt`,
   * which refills the session's own globals: a prepared reference rooted at a global keeps that map as its owner.
   */
  #copyState(inPlace: boolean): UnitCopy {
    const globals = new Map<string, NativeValue>();
    for (const [name, value] of this.#state.globals) globals.set(name, copyNativeValue(value));
    const records = new Map<object, object>();
    const owner = inPlace ? this.#state.globals : globals;
    const chain = this.#chain.map((frame) =>
      copyFrame(frame, regionFacts(this.#build, frame), records, owner),
    );
    const creators = copyCreators(this.#creators, records);
    for (const [index, frame] of this.#chain.entries()) shareVariableIdentity(frame, chain[index]!);
    for (const [record, copy] of records)
      // EVIDENCE: invariant: `records` maps each activation or scope record to its copy (`copyActivation`, `copyScope`).
      shareVariableIdentity(record as VariableOwner, copy as VariableOwner);
    return {
      snapshot: copyPlainData(this.#state.snapshot, "fork"),
      globals,
      speakers: copySpeakers(this.#state.speakers),
      chain,
      creators,
    };
  }

  /** Makes `copy` the session's state, in place, and the registry the handles its frames hold. */
  #adopt(copy: UnitCopy): void {
    // As `RandomControl.abortUnit` puts back its copy: a session's fields have the same keys throughout.
    Object.assign(this.#state.snapshot, copy.snapshot);
    this.#state.globals.clear();
    for (const [name, value] of copy.globals) this.#state.globals.set(name, value);
    this.#state.speakers.splice(0, this.#state.speakers.length, ...copy.speakers);
    this.#chain.splice(0, this.#chain.length, ...copy.chain);
    for (const table of ["timers", "buttons", "media"] as const) {
      this.#creators[table].clear();
      for (const [id, creator] of copy.creators[table]) this.#creators[table].set(id, creator);
    }
    this.#state.references.length = 0;
    for (const frame of this.#chain)
      this.#state.references.push(...heldReferences(frame, regionFacts(this.#build, frame)));
  }

  /**
   * Observes scene time and the playback progress of running media, and catches up toward it: no code runs.
   */
  public observeTime(
    nowMs: unknown,
    reports: unknown = [],
    options?: GeneratedRandomOptions,
  ): GeneratedObservation {
    return this.#operate(
      noArguments,
      () => {
        const state = this.#state.snapshot;
        const refusal = recordObservation(state, nowMs, reports);
        if (refusal !== null) return { events: [], outcome: refusal };
        // At a statement stop code can run, so the catch-up settles nothing: Step or Run releases the stop first.
        catchUpThrough(state, this.#state.events, null, this.#execution);
        return {
          events: this.#state.events,
          outcome: { kind: "observed", currentSessionTimeMs: state.currentSessionTimeMs } as const,
        };
      },
      options,
    );
  }

  /**
   * Answers the action `completionTarget` picks, which makes the refusals of the target, by its family's row
   * (`waiting-kinds.ts`), which refuses a payload its check refuses (`invalidPayload`). No code runs: the frame stays at
   * its await or re-entry until `run`, a result held for its consumer. A `debugTrace` records the answer; an
   * `instructionTrace` is refused by name first, changing nothing; then `options.capturedMedia` is checked.
   */
  public completeAction(
    request: unknown,
    options: ActionCompletionOptions & { readonly instructionTrace?: boolean } = {},
  ): GeneratedCompletion {
    let capturedMedia: CapturedMediaAdmission | undefined;
    return this.#operate(
      () => {
        if (options.instructionTrace !== undefined)
          throw new TypeError(
            "A session of generated code takes no instructionTrace for an answer.",
          );
        capturedMedia = capturedMediaAdmission(options.capturedMedia);
      },
      () => this.#answer(request, capturedMedia),
      options,
    );
  }

  /** `completeAction`'s answer to this session's state, inside an operation. */
  #answer(
    request: unknown,
    capturedMedia: CapturedMediaAdmission | undefined,
  ): GeneratedCompletion {
    const state = this.#state.snapshot;
    const execution = this.#execution;
    const target = completionTarget<PlaceOwner>(state, request, {
      parkedActions: () => execution.parkedActions(state),
      blockMayStart: () => execution.nextBlock(state) !== null,
      settlementOutcome: (settlement) => settlement,
    });
    if ("outcome" in target) return { events: [], outcome: target.outcome };
    const { active, value } = target;
    const parked = execution.parkedActions(state);
    return completeWaiting(active, value, {
      state,
      speakers: this.#state.speakers,
      facts: this.#build.facts,
      awaits: this.#build.awaits,
      reentries: this.#build.reentries,
      execution,
      parked,
      capturedMedia,
      trace: this.#state.trace,
    });
  }

  /**
   * Runs `play` as one operation of `session`, for `playOn` alone. A static and not a `static` block or a method of the
   * session: a method would put `playOn` into every bundle, and a block grew the Playroom's (#7751).
   */
  public static playInside<R extends GeneratedRunResult>(
    token: typeof PLAY,
    session: GeneratedRuntimeSession,
    check: () => void,
    play: (inside: PlayedSession) => R,
  ): R {
    if (token !== PLAY) throw new TypeError("Play a session on with playOn.");
    return session.#operate(
      () => {
        if (session.#build.debug !== null)
          throw new TypeError("playOn takes no session of a debug build.");
        if (session.#randomPolicy?.pauses === true)
          throw new TypeError("playOn takes no session whose random control has mayPause.");
        check();
      },
      () =>
        play({
          chain: session.#chain,
          state: () => session.#state.snapshot,
          drive: () => {
            session.#state.events = [];
            const driven = session.#drive();
            session.#countChoices();
            return driven;
          },
          catchUp: () =>
            void catchUpThrough(
              session.#state.snapshot,
              session.#state.events,
              null,
              session.#execution,
            ),
          load: (mediaId, report) => session.#reportMedia(mediaId, report),
          answer: (request, capturedMedia) => session.#answer(request, capturedMedia),
        }),
    );
  }

  /**
   * Changes one key of script storage from outside, recorded as an edit no statement caused. No code runs.
   */
  public applyExternalStorageEdit(
    edit: unknown,
    options: { readonly debugTrace?: RuntimeDebugContext } = {},
  ): GeneratedStorageEdit {
    return this.#operate(
      noArguments,
      () =>
        applyStorageEdit(
          this.#state.snapshot,
          edit,
          this.#execution.parkedActions(this.#state.snapshot),
          (key, stored) =>
            this.#state.trace?.storageEdited(
              storageSlots(this.#build.facts.keys).nameOf(key) ?? key,
              stored,
            ),
        ),
      options,
    );
  }

  /**
   * Edits the pending form or import (`updatePendingInteraction`). No code runs and no event is made; a `debugTrace`
   * records nothing and goes on past it.
   */
  public updateInteraction(
    request: unknown,
    options: { readonly debugTrace?: RuntimeDebugContext } = {},
  ): GeneratedUpdate {
    return this.#operate(
      noArguments,
      () => {
        const state = this.#state.snapshot;
        const execution = this.#execution;
        const outcome = updatePendingInteraction(state, request, {
          parkedActions: () => execution.parkedActions(state),
          blockMayStart: () => execution.nextBlock(state) !== null,
        });
        return { events: [], outcome };
      },
      options,
    );
  }

  /**
   * The host's load report for media `mediaId`: no code runs. An accepted report is recorded at the observed time and
   * the session catches up; any other outcome changes nothing. At a statement stop, one whose drain would let a block
   * start, which no statement stop admits, is `executionPending`, decided on a copy (#4396).
   */
  public reportMediaLoad(
    mediaId: unknown,
    report: unknown,
    options?: GeneratedRandomOptions,
  ): GeneratedMediaReport {
    return this.#operate(
      noArguments,
      () => {
        if (
          generatedStatementStop(
            this.#state.snapshot,
            this.#chain,
            this.#build.facts,
            this.#build.debug,
          ) !== null
        ) {
          // Captured once, so the copy's question and the session's answer read the same report; one that cannot be
          // captured is refused as invalid by both.
          const captured = captureExternalData(report);
          const value = captured.ok ? captured.value : null;
          const copy = this.#forkOnto(this.#build);
          const outcome = copy.#reportMedia(mediaId, value).outcome;
          if (
            outcome.kind === "accepted" &&
            typeof mediaId === "number" &&
            copy.#execution.nextBlock(copy.#state.snapshot) !== null
          )
            return { events: [], outcome: { kind: "executionPending", mediaId } };
          return this.#reportMedia(mediaId, value);
        }
        return this.#reportMedia(mediaId, report);
      },
      options,
    );
  }

  /** `reportMediaLoad`'s report applied to this session's state, inside an operation. */
  #reportMedia(mediaId: unknown, report: unknown): GeneratedMediaReport {
    const state = this.#state.snapshot;
    const outcome = mediaLoadReport(
      this.#build.facts,
      state,
      mediaId,
      report,
      this.#state.events,
      entryMediaHooks(this.#state),
      () => this.#execution.nextBlock(state) !== null,
    );
    if (outcome.kind !== "accepted") return { events: [], outcome };
    catchUpThrough(state, this.#state.events, null, this.#execution);
    return { events: this.#state.events, outcome };
  }

  /**
   * A click on a shown button (`pressButton`): no code runs; an accepted click is queued or admitted, its block run
   * when it can start. A press records nothing of its own; its block's start is the driver's
   * (`startChainBlock`).
   */
  public pressPermanentButton(
    buttonId: unknown,
    options: { readonly debugTrace?: RuntimeDebugContext } = {},
  ): GeneratedPress {
    return this.#operate(
      noArguments,
      () => {
        const state = this.#state.snapshot;
        const execution = this.#execution;
        const paused = randomDrawPending(state);
        if (paused !== null) return { events: [], outcome: paused };
        return pressButton(this.#build.facts, state, buttonId, {
          running: runningButtons(this.#chain),
          mayStart: () => execution.nextBlock(state) !== null,
          held: () => timerHandlerHoldsCatchUp<PlaceOwner>(state),
          parked: execution.parkedActions(state),
          entry: ({ button }, dueAtMs) => coreClick(button, dueAtMs),
        });
      },
      options,
    );
  }

  public view(): GeneratedSessionView {
    return this.#read(() =>
      generatedView(this.#state.snapshot, this.#chain, this.#execution, this.#flow),
    );
  }

  public statementStop(): StatementStopView | null {
    return this.#read(() =>
      generatedStatementStop(
        this.#state.snapshot,
        this.#chain,
        this.#build.facts,
        this.#build.debug,
      ),
    );
  }

  /** The event hold a running session's top frame stands at, detached and frozen; else `null`. */
  public eventStop(): EventStopView | null {
    return this.#read(() =>
      generatedEventStop(this.#state.snapshot, this.#chain, this.#build, this.#execution),
    );
  }

  /** Whether Step is armed: the session stops at the next statement it reaches; never for a release build's. */
  public stepping(): boolean {
    return this.#read(() => this.#stops?.intent === "step");
  }

  /**
   * The names found missing while Debug was on since the session began or was restored, but for the first `from`, in the
   * order the script asked; a fork's begin with its original's.
   */
  public missingNames(from = 0): readonly MissingName[] {
    return this.#read(() => {
      if (!Number.isSafeInteger(from) || from < 0)
        throw new TypeError("missingNames takes a count of names from 0.");
      return from < this.#missingNames.size
        ? [...this.#missingNames.values()].slice(from)
        : NO_NAMES;
    });
  }

  /** Its status and the draw it stands paused at, read without the copies its view makes (a recording's, #3040). */
  public standing(): { readonly status: RuntimeStatus; readonly pendingDraw: number | null } {
    return this.#read(() => ({
      status: this.#state.snapshot.status,
      pendingDraw: this.#state.snapshot.randomControl?.pending?.draw.drawId ?? null,
    }));
  }

  /** Whether an operation ended it, by a throw or a form not admitted, after which its operations throw. */
  public ended(): boolean {
    return this.#thrown !== null || this.#unadmitted !== null;
  }

  /**
   * Sets what the script's `debugMode` reads from now on, by the rules of `operations/debug-mode.ts`: a boolean, while
   * the session has not ended; the same value too. No code runs and no event is made. A boolean changes no
   * reachability, so it skips `#operate`'s pruning.
   */
  public setDebugMode(enabled: unknown): GeneratedDebugMode {
    return this.#read(() => {
      const state = this.#state.snapshot;
      const outcome: GeneratedDebugMode["outcome"] =
        randomDrawPending(state) ??
        (typeof enabled !== "boolean"
          ? { kind: "invalidRequest", message: "debugMode must be set to a boolean." }
          : state.status === "halted" || state.status === "failed"
            ? { kind: "invalidState", status: state.status }
            : { kind: "set", enabled });
      if (outcome.kind === "set") {
        state.debugMode = outcome.enabled;
        this.#state.missing = missingHook(this.#build, outcome.enabled, this.#missingNames);
      }
      return copyPlainData({ events: [], outcome }, "publish");
    });
  }

  // The host's reads and Continue's capture, over the state's fields and the chain (`host-operations.ts`).

  public callStack(): readonly RuntimeSessionCallPath[] {
    return this.#read(() => generatedCallStack(this.#build.facts, this.#chain));
  }

  public temporalPresentation(): PresentationSettings {
    return this.#read(() => generatedTemporalPresentation(this.#state.snapshot));
  }

  public answerPresentation(): MessagePresentation {
    return this.#read(() => generatedAnswerPresentation(this.#state.speakers, this.#build.facts));
  }

  public stageProjection(): StageProjection {
    return this.#read(() => stageProjection(this.#state.snapshot));
  }

  public mediaPlaybackProjection(): readonly MediaPlaybackProjection[] {
    return this.#read(() => mediaPlaybackProjection(this.#state.snapshot));
  }

  public permanentButtonProjection(): readonly PermanentButtonProjection[] {
    return this.#read(() => generatedButtonProjection(this.#state.snapshot, this.#chain));
  }

  /** The host's continue capture; a `debugTrace` records nothing and goes on past it. */
  public recordContinueCapture(
    capture: unknown,
    options: { readonly debugTrace?: RuntimeDebugContext } = {},
  ): GeneratedContinueCapture {
    return this.#operate(
      noArguments,
      () => ({
        events: this.#state.events,
        outcome: recordGeneratedContinueCapture(this.#state.snapshot, this.#execution, capture),
      }),
      options,
    );
  }

  /**
   * The whole state as detached plain data, its values canonical. An activation record's bindings are converted and
   * published once, and every frame that shares the record shows that one view; a handle and a shared record's slot
   * name a record by its number in chain order, as a save does, the shared records' bindings in `scopes`.
   */
  public inspectState(): GeneratedStateView {
    return this.#read(() => {
      const views = new Map<ActivationRecord, FrameView["bindings"]>();
      const reuse = new Map<object, object | null>();
      const records = new SaveRecordNumbering();
      const chain = this.#chain.map((frame) => {
        let bindings = views.get(frame.activation);
        if (bindings === undefined) {
          bindings = activationView(frame.activation);
          views.set(frame.activation, bindings);
          reuse.set(bindings, null);
        }
        records.activation(frame.activation);
        return frameView(frame, regionFacts(this.#build, frame), bindings, records);
      });
      return publishResult(
        {
          state: withSpeakers(this.#state.snapshot, this.#state.speakers),
          globals: [...this.#state.globals].map(([name, value]) => ({
            name,
            value: toCanonical(value),
          })),
          chain,
          scopes: records.writeScopes(),
        },
        reuse,
      );
    });
  }

  /** What Debug's Variables view lists of the session (`generatedVariables`), read without changing anything. */
  public variables(): GeneratedVariables {
    return this.#read(() =>
      generatedVariables(
        this.#build,
        this.#state.globals,
        this.#state.snapshot.liveMessages,
        this.#chain,
        this.#creators,
      ),
    );
  }

  /** A copy of the script's saved values as the session holds them, which `exportSave` writes too; by key, each once. */
  public savedValues(): readonly RuntimeScriptStorageEntrySnapshot[] {
    return this.#read(() => copyPlainData(this.#state.snapshot.scriptStorage, "publish"));
  }

  /**
   * The session's save at its stop, its text (`writeGeneratedSave`): not started yet, waiting, running on after a
   * settlement, at a statement stop or an event hold, paused at an author's draw at a unit row or before its first
   * instruction, or ended.
   * Content this runtime does not save yet is refused as `SaveNotAdmitted`, the session unchanged.
   */
  public exportSave(): string {
    return this.#read(() =>
      writeGeneratedSave(this.#build, {
        state: this.#state.snapshot,
        globals: this.#state.globals,
        speakers: this.#state.speakers,
        chain: this.#chain,
        creators: this.#creators,
      }),
    );
  }

  /**
   * An independent session at the same stop: the state's plain data, the frames' slots, the globals and the speakers'
   * properties copied, each record once through one map over the chain and the creators of timers, buttons and media,
   * each handle a new one on the copied owners (`copyFrame`), as the chain README's "Each operation" says. It shares the
   * build and host functions, and each copied frame and record keeps its original's key in Debug's Variables view.
   */
  public fork(options?: GeneratedRandomOptions): GeneratedRuntimeSession {
    return this.#read(() => this.#forkOnto(this.#build, this.#policyFor(this.#build, options)));
  }

  /**
   * `fork` onto `build`, a build of this session's code in either form (`code` equal, else a `TypeError`), its own
   * included. A session at a statement stop, an event hold or a unit row, or paused at an author's draw, also with no
   * frame, forks only by `fork`; the copy keeps what `step` and `runOn` last asked for where both builds have
   * statement stops.
   */
  public forkInto(
    build: GeneratedBuild<GeneratedLibrary>,
    options?: GeneratedRandomOptions,
  ): GeneratedRuntimeSession {
    return this.#read(() => {
      const { code } = this.#build;
      if (
        build.code.plan !== code.plan ||
        build.code.generator !== code.generator ||
        build.code.runtimeAbi !== code.runtimeAbi
      )
        throw new TypeError("A session forks only onto a build of its own code.");
      if (this.#held() || this.#state.snapshot.randomControl?.pending?.unit === "instruction")
        throw new TypeError(
          "A session at a statement stop, an event hold or a unit row, or paused at an author's draw, forks only by fork, onto its own build.",
        );
      const root = this.#state.snapshot.randomControl?.pending?.root;
      if (build.debug === null && (root === "step" || root === "stepToEvent"))
        throw new TypeError(
          "A session paused at a draw in Step or Step to event forks only onto a debug build.",
        );
      return this.#forkOnto(build, this.#policyFor(build, options));
    });
  }

  /** The policy a fork onto `build` takes: the one `options` gives, `null` included, else this session's. */
  #policyFor(
    build: GeneratedBuild<GeneratedLibrary>,
    options: GeneratedRandomOptions | undefined,
  ): RandomPolicy | null {
    const given = randomPolicyOf(build, options);
    return given === undefined ? this.#randomPolicy : given;
  }

  #forkOnto(
    build: GeneratedBuild<GeneratedLibrary>,
    randomPolicy: RandomPolicy | null = null,
  ): GeneratedRuntimeSession {
    const { snapshot, globals, speakers, chain, creators } = this.#copyState(false);
    const forked = new GeneratedRuntimeSession(
      CREATE,
      build,
      snapshot,
      globals,
      speakers,
      chain,
      creators,
      this.#state.builtins,
      randomPolicy,
      false,
      { ...this.#flow, asked: [...this.#flow.asked] },
    );
    if (forked.#stops !== null && this.#stops !== null) forked.#stops.intent = this.#stops.intent;
    for (const [read, missing] of this.#missingNames) forked.#missingNames.set(read, missing);
    return forked;
  }

  /**
   * Reads and checks the options and the arguments once, a refusal changing nothing, then runs one operation on them
   * (`#run`).
   */
  #operate<R extends GeneratedRunResult>(
    check: () => void,
    operate: () => R,
    options?: GeneratedRandomOptions,
    replay: () => UnitReplay | null = () => null,
  ): R {
    return this.#read(() => {
      const context = this.#traceOf(options);
      check();
      return this.#run(operate, context, randomPolicyOf(this.#build, options), replay);
    });
  }

  /**
   * Runs one operation, in a read, under the checked trace `context` and `policy`, with a new event list, drops the
   * creators nothing needs (`pruneCreators`) on the state it kept, the shared fields nothing may read (`pruneRecords`)
   * and the records nothing reaches any more, and publishes its result. Anything thrown by the
   * operation ends the session.
   */
  #run<R extends GeneratedRunResult>(
    operate: () => R,
    context: RuntimeDebugContext | undefined,
    policy: RandomPolicy | null | undefined,
    replay: () => UnitReplay | null,
  ): R {
    const active = policy === undefined ? this.#randomPolicy : policy;
    this.#state.events = [];
    const replayed = replay();
    const store = context === undefined ? undefined : traceStoreOf(context);
    const recording =
      store !== undefined && store.open(this.#build.facts, this.#anchor, this.#fresh)
        ? store
        : null;
    this.#recording = recording;
    // Installed for every policy, an empty filter's too, so that each draw's origin is checked; it marks a chosen
    // outcome on its draw's record, and a unit stages its records.
    const control =
      active === null && replayed === null
        ? null
        : new RandomControl(this.#build.facts, active, replayed);
    if (control !== null)
      control.forcedBefore = this.#state.snapshot.randomControl?.forcedChoices ?? 0;
    this.#state.randomControl = control;
    // A debug build's author units run while the control may pause or a resumed unit replays (#3027, step 6).
    if (this.#stops !== null) this.#stops.units = control?.tracking === true ? this.#units : null;
    const trace =
      recording === null
        ? null
        : guardedTrace(
            new GeneratedTrace(
              recording,
              this.#build,
              this.#chain,
              () => this.#state.snapshot.currentSessionTimeMs,
              () => this.#state,
            ),
            (reason) => recording.fail(reason),
          );
    this.#state.trace = trace;
    this.#state.traced = trace !== null;
    if (this.#stops !== null) this.#stops.trace = trace;
    try {
      let done = operate();
      if (control !== null && (control.receipts.length > 0 || control.refusal !== null)) {
        if (control.receipts.length > 0) {
          this.#countChoices();
          done = { ...done, randomChoices: Object.freeze([...control.receipts]) };
        }
        if (control.refusal !== null) done = { ...done, randomRefusal: control.refusal };
      }
      pruneCreators(this.#creators, this.#state.snapshot, this.#chain);
      pruneRecords(this.#chain, (frame) => regionFacts(this.#build, frame), this.#creators);
      dropUnreachableRecordsFrom(this.#state.snapshot, this.#roots());
      this.#anchor = this.#newAnchor();
      recording?.close(this.#anchor);
      this.#fresh = this.#chain.length === 0;
      return copyPlainData(done, "publish");
    } catch (error) {
      this.#anchor = this.#newAnchor();
      recording?.abandon();
      this.#thrown = { error };
      throw error;
    } finally {
      this.#state.randomControl = null;
      this.#state.trace = null;
      this.#recording = null;
      this.#state.traced = false;
      if (this.#stops !== null) this.#stops.trace = null;
      if (this.#stops !== null) this.#stops.units = null;
      this.#unit = null;
    }
  }

  /** Adds the running operation's choices to the state's count, once each. */
  #countChoices(): void {
    const control = this.#state.randomControl;
    if (control === null || control.counted === control.receipts.length) return;
    const state = this.#state.snapshot;
    state.randomControl = {
      forcedChoices:
        (state.randomControl?.forcedChoices ?? 0) + control.receipts.length - control.counted,
      pending: state.randomControl?.pending ?? null,
    };
    control.counted = control.receipts.length;
  }

  /** An anchor for the state as it stands now, reading the state's fields when the trace asks. */
  #newAnchor(): TraceAnchor {
    const snapshot = this.#state.snapshot;
    const chain = this.#chain;
    const creators = this.#creators;
    const build = this.#build;
    return {
      get status() {
        return snapshot.status;
      },
      get rng() {
        return snapshot.rng;
      },
      get nextEventSequence() {
        return snapshot.nextEventSequence;
      },
      get currentSessionTimeMs() {
        return snapshot.currentSessionTimeMs;
      },
      owners: () => liveTraceOwners(build, chain, creators, GLOBAL_SCOPE_ID),
    };
  }

  /**
   * Every value a script can reach: each frame's, the globals' and the speakers' properties; and a handle of
   * each queued or running block's timer or media, whose settled record its block's restore and transfers read.
   */
  *#roots(): Generator<unknown, void, undefined> {
    const walked = new Set<object>();
    yield* chainRoots(this.#chain, (frame) => regionFacts(this.#build, frame), walked);
    yield* creatorRoots(this.#creators, walked);
    yield* this.#state.globals.values();
    yield* speakerRoots(this.#state.speakers);
    for (const invocation of this.#state.snapshot.pendingTimerHandlers)
      if ("timerId" in invocation) yield { kind: "timerHandle", timerId: invocation.timerId };
      else if ("mediaId" in invocation) yield { kind: "mediaHandle", mediaId: invocation.mediaId };
    for (const { interruption } of runningBlocks(this.#chain))
      if ("timerId" in interruption) yield { kind: "timerHandle", timerId: interruption.timerId };
      else if ("mediaId" in interruption)
        yield { kind: "mediaHandle", mediaId: interruption.mediaId };
  }

  /**
   * The trace `options` gives, read once; one a release build is given (#3027 step 7) is refused by name, before an
   * operation's own checks and before anything runs.
   */
  #traceOf(options: GeneratedRandomOptions | undefined): RuntimeDebugContext | undefined {
    const context = options?.debugTrace;
    if (context !== undefined && this.#build.debug === null)
      throw new TypeError("A session of a release build takes no debugTrace.");
    return context;
  }

  #read<T>(read: () => T): T {
    if (this.#thrown !== null)
      throw new RuntimeSessionError(
        "This session of generated code ended when one of its operations threw.",
        { cause: this.#thrown.error },
      );
    if (this.#unadmitted !== null) throw new RuntimeSessionError(unadmittedEnd(this.#unadmitted));
    if (this.#operating)
      throw new RuntimeSessionError(
        "An operation of a session of generated code cannot start while another one runs.",
      );
    this.#operating = true;
    try {
      return read();
    } finally {
      this.#operating = false;
    }
  }
}

/** Plays `session` on through its waits in one operation, `host` giving a move at each stop until `null`. */
export function playOn(
  session: GeneratedRuntimeSession,
  host: (point: GeneratedPlayPoint) => GeneratedHostMove | null,
  options: Pick<ActionCompletionOptions, "capturedMedia"> = {},
): GeneratedPlay {
  let capturedMedia: CapturedMediaAdmission | undefined;
  return GeneratedRuntimeSession.playInside(
    PLAY,
    session,
    () => {
      capturedMedia = capturedMediaAdmission(options.capturedMedia);
    },
    (inside) => playThrough(inside, host, capturedMedia),
  );
}

/**
 * The random policy `options` gives for `build`'s play, checked before anything runs: `undefined` when it gives no
 * `randomControl`, `null` for `null`.
 */
function randomPolicyOf(
  build: GeneratedBuild<GeneratedLibrary>,
  options: GeneratedRandomOptions | undefined,
): RandomPolicy | null | undefined {
  if (options === undefined) return undefined;
  if (typeof options !== "object" || options === null)
    throw new TypeError("The options of a session of generated code must be an object.");
  // Read once: the policy is made of what this read gave.
  const { randomControl } = options;
  if (randomControl === undefined) return undefined;
  if (randomControl === null) return null;
  return compileRandomPolicy(build.facts, randomControl);
}

/** The arguments of an operation that takes none. */
function noArguments(): void {}

/** `state` with the speakers' canonical form at a snapshot's place, after the globals: the state a session gives. */
function withSpeakers(
  state: GeneratedState,
  speakers: readonly NativeSpeaker[],
): GeneratedState & Pick<RuntimeSnapshot, "speakers"> {
  const given: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(state)) {
    given[key] = value;
    if (key === "globals") given.speakers = speakers.map(canonicalSpeaker);
  }
  // EVIDENCE: invariant: a session's state holds `globals`, after which the speakers are written.
  return given as GeneratedState & Pick<RuntimeSnapshot, "speakers">;
}
