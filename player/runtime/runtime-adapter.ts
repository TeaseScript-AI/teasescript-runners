import {
  RuntimeSessionError,
  type ActionCompletionOutcome,
  type ContinueCaptureOutcome,
  type DebugModeOutcome,
  type ExternalStorageEditOutcome,
  type InstructionPlan,
  type MediaLoadReport,
  type MediaPlaybackProjection,
  type MediaProgressReport,
  type MediaReportOutcome,
  type StageProjection,
  type PermanentButtonPressOutcome,
  type PermanentButtonProjection,
  type PresentationSettings,
  type ProgramFacts,
  type UnreadablePackageFile,
  type CapturedMediaAdmission,
  type CaptureUnavailableReason,
  type RuntimeLockNotice,
  type MissingName,
  type RuntimeScriptStorageEntrySnapshot,
  type RuntimeSessionCall,
  type RuntimeSessionVariablePreviews,
  type SerializableRuntimeValue,
  type TemporalContext,
  type TimeObservationOutcome,
  type InteractionUpdateOutcome,
  type RandomControlOptions,
  type RandomDrawRequest,
  type RandomDrawResolutionOutcome,
  textSha256,
  validateObservation,
} from "../../src/playback.js";
import type { ProjectImageFile, ProjectSourceFile } from "../../src/index.js";
import {
  activeInteraction,
  appendTranscript,
  choiceOptionId,
  DEFAULT_SPEAKERS,
  nextPlayerRuntimeCatchUpStepMs,
  playerRuntimeAtStopOrHold,
  nextPlayerRuntimeEventMs,
  playerRuntimeAwaitsHost,
  playerRuntimePacingGate,
  type PlayerInteraction,
  type PlayerPacingGate,
  type PlayerSessionView,
} from "./runtime-view.js";
import { routeComposerText } from "../../src/interaction-completion.js";
import type { DebugAnswerInput, GeneratedRecording } from "../debug/generated-recording.js";
import type { GeneratedPlayerRunner } from "./generated-runner.js";

import type {
  ActionCompletionOutcomeOf,
  EventStopView,
  ForegroundActionOf,
  GeneratedSessionView,
  InterpreterEventOf,
  InterruptibleActionOf,
  PendingActionOf,
  RuntimePlayerProfileInput,
  RuntimeDebugContext,
  RuntimeSessionCallPath,
  SettlementOf,
  StatementStopView,
} from "../../src/playback.js";

import type { MessagePresentation } from "../../src/message-presentation.js";
import type {
  PlayerSpeakerPresentation,
  PlayerTranscriptEntryPresentation,
} from "../presentation/model.js";

/**
 * An event as the Playroom reads it: a delay's, a reading time's or an ask's records carry the engine's owner fields,
 * a generated session's place, which the Playroom never reads.
 * Where an action is in the script is a publication's facts.
 */
export type PlayerEvent = InterpreterEventOf<object, object>;

/** `completeAction`'s outcome: its settlement carries the engine's owner fields, as `PlayerEvent`'s do. */
export type PlayerCompletionOutcome = ActionCompletionOutcomeOf<SettlementOf<object>>;

/** What a running block interrupted: a delay or reading time carries the engine's owner fields. */
export type PlayerInterruption = Omit<
  GeneratedSessionView["interruptions"][number],
  "suspendedAction"
> & { readonly suspendedAction: InterruptibleActionOf<object> | null };

/**
 * Where a session stands, as its runner views it (`GeneratedSessionView`): its position is its top frame's place. Its
 * delays, reading times and asks carry the engine's owner fields, as `PlayerEvent`'s do.
 */
export type PlayerRunnerView = Omit<
  GeneratedSessionView,
  "foregroundAction" | "backgroundActions" | "interruptions"
> & {
  readonly foregroundAction: ForegroundActionOf<object> | null;
  readonly backgroundActions: readonly PendingActionOf<object>[];
  readonly interruptions: readonly PlayerInterruption[];
};

/**
 * What one publication of a session shows: the engine's operational view with the Stage, media, permanent buttons,
 * active calls, and date and time presentation, as detached, frozen data that later operations never change.
 */
export type PlayerRuntimeState = PlayerRunnerView & {
  readonly stage: StageProjection;
  readonly media: readonly MediaPlaybackProjection[];
  readonly permanentButtons: readonly PermanentButtonProjection[];
  /** Each active call where it stands in the source, with no frame identity or scope depth (`RuntimeSessionCallPath`). */
  readonly calls: readonly RuntimeSessionCallPath[];
  readonly temporalPresentation: PresentationSettings;
  /** How the player's answer shows if it completes now, which the Playroom's predicted line takes. */
  readonly answerPresentation: MessagePresentation;
};

export interface PlayerRuntimeSession extends PlayerSessionView {
  /** The engine's side keeps the full state, active calls included; a publication carries the critical view. */
  readonly state: PlayerRuntimeState;
  /** What a play reads of its script (`src/plan/program-facts.ts`). */
  readonly programFacts: ProgramFacts;
  /** The engine-owned runner of the session; only this adapter's functions operate it. */
  readonly engine: PlayerRuntimeEngine;
  /**
   * As published: where a session of a debug build stands among its statements, and whether Step is armed; `null` for a
   * release build's (#3027).
   */
  readonly statementSteps: PlayerStatementSteps | null;
}

/**
 * A debug build's statement stop or event hold, if any (never both), and whether the session stops at the next
 * statement it reaches.
 */
export interface PlayerStatementSteps {
  readonly stop: StatementStopView | null;
  readonly event: EventStopView | null;
  readonly stepping: boolean;
}

/** A publication as its engine reads it. */
type PlayerRuntimePublication = Pick<PlayerRuntimeSession, "revision">;

/**
 * How a host gives a session of generated code's commands Debug's value trace: `run` calls `command` once, with the
 * trace it records into or `undefined`, and returns what it returns (`player/engine-bridge/trace-ownership.ts`).
 */
export interface TraceDelivery {
  run<R>(command: (debugTrace: RuntimeDebugContext | undefined) => R): R;
}

/** What an engine call gives: its events, and its outcome. */
interface PlayerRunnerResult<Outcome> {
  readonly events: readonly PlayerEvent[];
  readonly outcome: Outcome;
}

/**
 * The engine-owned runtime session behind a Playroom session's publications
 * (`docs/runtime/EXECUTION.md#runtime-sessions`). Once an operation changed the state, one made from an earlier
 * publication throws. When an engine call throws, the session ends; its next use throws the original error again. A
 * call cannot start while another runs. A late observation may catch up on a copy of the runner, which it adopts or drops.
 */
export class PlayerRuntimeEngine {
  #runtime: GeneratedPlayerRunner;
  /** The latest publication. */
  #revision: number;
  /** The first publication that shows the current state; it and every later one share it. */
  #current: number;
  #thrown: { readonly error: unknown } | null = null;
  /** Whether a call runs; the runner is busy then, so a call it reaches would only throw and end it. */
  #calling = false;
  /**
   * A copy of the runner that a late observation catches up on (`beginPlayerRuntimeCatchUp`) and the state it copied;
   * `null` without one. A call or publication on the session's own runner, its random control or a new copy drops it.
   */
  #copy: { readonly runtime: GeneratedPlayerRunner; readonly from: number } | null = null;

  /** `lowest`: the earliest publication an operation may be made from, the latest by default (`accepts`). */
  public constructor(runtime: GeneratedPlayerRunner, revision: number, lowest = revision) {
    this.#runtime = runtime;
    this.#revision = revision;
    this.#current = lowest;
  }

  /** Whether an operation made from publication `revision` may run, as `runtimeAt` decides. */
  accepts(revision: number): boolean {
    return revision >= this.#current && revision <= this.#revision;
  }

  /** The earliest publication an operation may still be made from, inclusive (`accepts`). */
  get lowest(): number {
    return this.#current;
  }

  /** Whether a call threw since the runner was built: its next use throws that error again. */
  get broken(): boolean {
    return this.#thrown !== null;
  }

  /** The runner for publication `at`; after a call threw, that call's error again. */
  runtimeAt(at: PlayerRuntimePublication): GeneratedPlayerRunner {
    if (at.revision < this.#current || at.revision > this.#revision)
      throw new Error("This Playroom session was replaced by a newer one; use the latest.");
    if (this.#thrown !== null) throw this.#thrown.error;
    return this.#runtime;
  }

  /** Makes one engine call on publication `at`'s runner. */
  call<
    R extends {
      readonly events: readonly PlayerEvent[];
      readonly outcome?: { readonly kind: string };
    },
  >(
    at: PlayerRuntimePublication,
    invoke: (
      runtime: GeneratedPlayerRunner,
      admission: (store: CapturedMediaAdmission) => CapturedMediaAdmission,
    ) => R,
  ): R {
    if (this.#calling)
      throw new RuntimeSessionError(
        "A Playroom session call cannot start while another call of the same session runs.",
      );
    this.#dropCopy();
    const runtime = this.runtimeAt(at);
    this.#calling = true;
    try {
      return invoke(runtime, (store) => store);
    } catch (error) {
      if (ended(runtime)) this.#thrown = { error };
      throw error;
    } finally {
      this.#calling = false;
    }
  }

  /**
   * Publishes what the session shows after the calls made through publication `from`, as the next revision; `changed`
   * says whether those calls may have changed the state, which ends the use of earlier publications.
   */
  publish(
    from: PlayerRuntimePublication,
    changed = true,
  ): {
    readonly revision: number;
    readonly state: PlayerRuntimeState;
    readonly statementSteps: PlayerStatementSteps | null;
  } {
    this.#dropCopy();
    const runtime = this.runtimeAt(from);
    this.#revision += 1;
    if (changed) this.#current = this.#revision;
    return {
      revision: this.#revision,
      state: shownState(runtime),
      statementSteps: statementStepsOf(runtime),
    };
  }

  /** What publication `at` shows, read again. */
  stateAt(at: PlayerRuntimePublication): PlayerRuntimeState {
    return shownState(this.runtimeAt(at));
  }

  /** Publication `at`'s statement steps, read again. */
  statementStepsAt(at: PlayerRuntimePublication): PlayerStatementSteps | null {
    return statementStepsOf(this.runtimeAt(at));
  }

  /** The save of publication `at`'s session, as `exportSave` writes and checks it. */
  exportSave(at: PlayerRuntimePublication): string {
    return this.runtimeAt(at).exportSave();
  }

  /** The script's saved values as publication `at`'s session holds them. */
  savedValues(at: PlayerRuntimePublication): ReturnType<GeneratedPlayerRunner["savedValues"]> {
    return this.runtimeAt(at).savedValues();
  }

  /**
   * Begins the recording of publication `at`'s runner at its state (#3040), dropping a catch-up copy, which carries the
   * recording it began from.
   */
  beginRecording(at: PlayerRuntimePublication): void {
    const runtime = this.runtimeAt(at);
    this.#dropCopy();
    runtime.beginRecording();
  }

  /** The runner's recording, also after a call threw, which froze it there; `null` without one. */
  recording(): GeneratedRecording | null {
    return this.#runtime.recording();
  }

  /** Runs `answer`, whose calls of the session's runner pass an answer the player gave by `input`. */
  answeredBy<T>(input: DebugAnswerInput | null, answer: () => T): T {
    return this.#runtime.answeredBy(input, answer);
  }

  /** Publication `at`'s variables with its active calls. */
  debugVariables(
    at: PlayerRuntimePublication,
  ): ReturnType<GeneratedPlayerRunner["debugVariables"]> {
    return this.runtimeAt(at).debugVariables();
  }

  /** Changes which random draws the host decides or pauses at, for publication `at`'s runner. */
  setRandomControl(at: PlayerRuntimePublication, randomControl: RandomControlOptions | null): void {
    this.#dropCopy();
    this.runtimeAt(at).setRandomControl(randomControl);
  }

  /**
   * A copy of publication `at`'s runner for a late observation to catch up on; the session's own runner stays as it is.
   */
  copy(at: PlayerRuntimePublication): GeneratedPlayerRunner {
    const runtime = this.runtimeAt(at).fork();
    this.#dropCopy();
    this.#copy = { runtime, from: this.#current };
    return runtime;
  }

  /**
   * Makes one engine call on copy `runtime`; `null` once the copy was dropped. A call that throws drops the copy, and
   * the session stays as it was.
   */
  callCopy<
    R extends {
      readonly events: readonly PlayerEvent[];
      readonly outcome?: { readonly kind: string };
    },
  >(runtime: GeneratedPlayerRunner, invoke: (runtime: GeneratedPlayerRunner) => R): R | null {
    const copy = this.#copy;
    if (copy?.runtime !== runtime) return null;
    if (this.#calling)
      throw new RuntimeSessionError(
        "A Playroom session call cannot start while another call of the same session runs.",
      );
    this.#calling = true;
    try {
      return invoke(runtime);
    } catch (error) {
      this.#dropCopy();
      throw error;
    } finally {
      this.#calling = false;
    }
  }

  /** What copy `runtime` shows now, or `null` once it was dropped. */
  copyView(runtime: GeneratedPlayerRunner): PlayerRunnerView | null {
    return this.#copy?.runtime === runtime ? runtime.view() : null;
  }

  /**
   * Makes copy `runtime` the session's runner after publication `at`, if the session published no change since it was
   * copied. `false` when the copy was dropped.
   */
  adopt(at: PlayerRuntimePublication, runtime: GeneratedPlayerRunner): boolean {
    const copy = this.#copy;
    if (copy?.runtime !== runtime) return false;
    if (this.#current !== copy.from) {
      this.#dropCopy();
      return false;
    }
    this.runtimeAt(at);
    this.#copy = null;
    this.#runtime = runtime;
    return true;
  }

  /** Drops copy `runtime`, if it is still the session's copy. */
  drop(runtime: GeneratedPlayerRunner): void {
    if (this.#copy?.runtime === runtime) this.#dropCopy();
  }

  /**
   * Makes `make(runner)`, a fork of publication `at`'s runner, the session's runner: the first Step's switch to the
   * debug form. A copy in flight is dropped by the call that follows, as by any call.
   */
  replace(
    at: PlayerRuntimePublication,
    make: (runtime: GeneratedPlayerRunner) => GeneratedPlayerRunner,
  ): void {
    this.#runtime = make(this.runtimeAt(at));
  }

  #dropCopy(): void {
    this.#copy = null;
  }
}

/** What a session shows, as detached, frozen data. */
function shownState(runtime: GeneratedPlayerRunner): PlayerRuntimeState {
  return Object.freeze({
    ...runtime.view(),
    stage: runtime.stageProjection(),
    media: runtime.mediaPlaybackProjection(),
    permanentButtons: runtime.permanentButtonProjection(),
    calls: runtime.callStack(),
    temporalPresentation: runtime.temporalPresentation(),
    answerPresentation: runtime.answerPresentation(),
  });
}

function statementStepsOf(runtime: GeneratedPlayerRunner): PlayerStatementSteps | null {
  if (!runtime.debug) return null;
  return Object.freeze({
    stop: runtime.statementStop(),
    event: runtime.eventStop(),
    stepping: runtime.stepping(),
  });
}

/**
 * Whether `runtime` can no longer be read, as after one of its operations threw; one that refused malformed arguments
 * stays readable.
 */
function ended(runtime: GeneratedPlayerRunner): boolean {
  try {
    runtime.view();
    return false;
  } catch {
    return true;
  }
}

export interface PlayerRuntimeSessionOptions {
  /** The script's stored values from the host's storage provider. */
  readonly scriptStorage?: readonly RuntimeScriptStorageEntrySnapshot[];
  /**
   * Whether the host persists script storage. Then every `save` and `delete` waits until the host reports the write
   * through `completePlayerRuntimeStorageWrite`; otherwise storage is session-local.
   */
  readonly persistentScriptStorage?: boolean;
  /** The player's zone and date and time presentation, captured when the session starts. */
  readonly temporalContext?: TemporalContext;
  /** The UTC wall clock when the session starts, in epoch milliseconds. */
  readonly wallClockMs?: number;
  /** Whether the session starts in Debug, which the script reads as `debugMode`; `false` by default. */
  readonly debugMode?: boolean;
  /**
   * Which random draws the host decides or pauses at from Start (`docs/runtime/DEBUGGING.md#controlled-randomness`).
   */
  readonly randomControl?: RandomControlOptions;
  /** The references of the stored files the stored values hold, which the host's file store vouches for (V30 §33). */
  readonly storedFiles?: readonly string[];
  /** The player's person fields, which the script reads as `playerProfile` (V30 §37); none by default. */
  readonly playerProfile?: RuntimePlayerProfileInput;
}

/**
 * A session's save plus an in-memory presentation cache; only checkpointJson is canonical save data.
 */
export interface PlayerRuntimeRestorePoint {
  readonly checkpointJson: string;
  readonly events: readonly PlayerEvent[];
}

export interface PlayerRuntimeControlResult<
  T = PlayerCompletionOutcome | TimeObservationOutcome | InteractionUpdateOutcome,
> {
  readonly session: PlayerRuntimeSession;
  readonly outcome: T;
}

/**
 * The `.tease` files of a package, its images, and the files the host could not load; a session starts at the top of
 * `main.tease` (ADR 0022).
 */
export interface PlayerProject {
  readonly files: readonly ProjectSourceFile[];
  /** The package images that tag queries search; none by default. */
  readonly images?: readonly ProjectImageFile[];
  /** The package files and folders the host could not load, which compiling reports; none by default. */
  readonly unreadableFiles?: readonly UnreadablePackageFile[];
}

/** A diagnostic as the Playroom lists it: the file or image it belongs to, its one-based line and column, its message. */
export interface PlayerScriptDiagnostic {
  readonly path: string;
  readonly line: number;
  readonly column: number;
  readonly severity: "error" | "warning" | "info";
  readonly code: string;
  readonly message: string;
}

/** The plan of a script, or `null` when it does not compile; with every diagnostic of its files and images. */
export interface PlayerCompilation {
  readonly plan: InstructionPlan | null;
  readonly diagnostics: readonly PlayerScriptDiagnostic[];
}

/**
 * Starts a session of generated code from `runner`: its first run published. Its value trace, if any, comes from
 * `runner`'s host delivery (`TraceDelivery`), and a random control given to `runner` first governs it from its first
 * statement.
 */
export function createGeneratedPlayerSession(
  runner: GeneratedPlayerRunner,
  start: { readonly step?: true } = {},
): PlayerRuntimeSession {
  const session = emptySession(runner);
  // Debug Start: Step before the first run, which then stops before the first statement (#3027).
  const operation = session.engine.call(session, (current) => {
    if (start.step === true) current.step();
    return current.run();
  });
  return publish(appendRuntimeEvents(session, operation.events));
}

/**
 * Step: the session stops at the next statement, from a stop or, from anywhere else, at the first one it reaches. A
 * release build's session is first forked into its debug form by `into` (`HeldBuild.forkFrom`).
 */
export function stepPlayerRuntimeSession(
  session: PlayerRuntimeSession,
  into: (runner: GeneratedPlayerRunner) => GeneratedPlayerRunner,
): PlayerRuntimeSession {
  intoPlayerRuntimeDebugForm(session, into);
  const operation = session.engine.call(session, (runtime) => runtime.step());
  return publish(appendRuntimeEvents(session, operation.events));
}

/**
 * A release build's session forked into its debug form by `into` (`HeldBuild.forkFrom`), the same state under the same
 * publication; a debug build's stays as it is. Whether it forked.
 */
export function intoPlayerRuntimeDebugForm(
  session: PlayerRuntimeSession,
  into: (runner: GeneratedPlayerRunner) => GeneratedPlayerRunner,
): boolean {
  if (session.engine.runtimeAt(session).debug) return false;
  session.engine.replace(session, into);
  return true;
}

/**
 * Step to event (#3027 step 4): the chain's command, then the session's run under the Step it leaves armed, so the
 * session never ends running with nothing held. A release build's session is first forked into its debug form by
 * `into`, as for Step.
 */
export function stepToEventPlayerRuntimeSession(
  session: PlayerRuntimeSession,
  into: (runner: GeneratedPlayerRunner) => GeneratedPlayerRunner,
): PlayerRuntimeSession {
  intoPlayerRuntimeDebugForm(session, into);
  const operation = session.engine.call(session, (runtime) => runtime.stepToEvent());
  // The command's events are presented only once the run ran, in one publication.
  const continuation = session.engine.call(session, (runtime) => runtime.run());
  const next = appendRuntimeEvents(session, operation.events);
  return publish(appendRuntimeEvents(next, continuation.events));
}

/** Run: a session of a debug build stops at no statement any more and runs on; a release build's is left as it is. */
export function runOnPlayerRuntimeSession(session: PlayerRuntimeSession): PlayerRuntimeSession {
  if (!session.engine.runtimeAt(session).debug) return session;
  const operation = session.engine.call(session, (current) => current.runOn());
  return publish(appendRuntimeEvents(session, operation.events));
}

/**
 * Continues a kept session of generated code from `runner`, restored from its save, with the `events` that led to it:
 * nothing runs.
 */
export function restoreGeneratedPlayerSession(
  runner: GeneratedPlayerRunner,
  events: readonly PlayerEvent[],
): PlayerRuntimeSession {
  const session = emptySession(runner, runner.view().nextEventSequence);
  return publish(appendRuntimeEvents(session, events));
}

/**
 * A session of generated code installed from `runner`, restored from a save of Debug's recording, at its recorded
 * publication `revision`, accepting operations made from `lowest` on, with the `events` that led to it (#3040 design
 * round 10): nothing runs, and nothing is published.
 */
export function installGeneratedPlayerSession(
  runner: GeneratedPlayerRunner,
  events: readonly PlayerEvent[],
  revision: number,
  lowest: number,
): PlayerRuntimeSession {
  const session = emptySession(runner, runner.view().nextEventSequence, revision, lowest);
  return appendRuntimeEvents(session, events);
}

/** The session's save, as its checkpoint, and its events. */
export function createPlayerRuntimeRestorePoint(
  session: PlayerRuntimeSession,
): PlayerRuntimeRestorePoint {
  return Object.freeze({
    checkpointJson: session.engine.exportSave(session),
    events: Object.freeze([...session.events]),
  });
}

/** The state a kept session holds: its save, which only a session of generated code has. */
export function playerRuntimeKeptStateJson(session: PlayerRuntimeSession): string {
  return session.engine.exportSave(session);
}

/** The script's saved values that state holds. */
export const playerRuntimeSavedValues = (session: PlayerRuntimeSession) =>
  session.engine.savedValues(session);

/**
 * What Debug's Variables view lists for the session: its variables with bounded previews, read now, and its active
 * calls with their frame identity, from its runner.
 */
export function playerRuntimeDebugVariables(session: PlayerRuntimeSession): {
  readonly variables: RuntimeSessionVariablePreviews;
  readonly calls: readonly RuntimeSessionCall[];
} {
  return session.engine.debugVariables(session);
}

/** The names a play in Debug found missing so far, but for the first `from` (`GeneratedRuntimeSession.missingNames`). */
export function playerRuntimeMissingNames(
  session: PlayerRuntimeSession,
  from: number,
): readonly MissingName[] {
  return session.engine.runtimeAt(session).missingNames(from);
}

/** How the Playroom answers a pending `takePhoto()`. */
export type PlayerCaptureAnswer =
  | { readonly kind: "captured"; readonly reference: string }
  | { readonly kind: "unavailable"; readonly reason: CaptureUnavailableReason };

/**
 * Answers a pending capture and continues on success. A captured reference is accepted only when `capturedMedia`
 * vouches for it. On `executionPending` the host runs the session and offers the same answer again.
 */
export function answerPlayerRuntimeCapture(
  session: PlayerRuntimeSession,
  actionId: number,
  answer: PlayerCaptureAnswer,
  capturedMedia?: CapturedMediaAdmission,
): PlayerRuntimeControlResult<PlayerCompletionOutcome> {
  const payload =
    answer.kind === "captured"
      ? { kind: "captured", media: { kind: "image", reference: answer.reference } }
      : { kind: "unavailable", reason: answer.reason };
  const request = { actionId, actionKind: "capture", payload };
  const operation = session.engine.call(session, (runtime, admission) =>
    runtime.completeAction(
      request,
      capturedMedia === undefined ? {} : { capturedMedia: admission(capturedMedia) },
    ),
  );
  return Object.freeze({
    session: applyOperation(session, operation, "completed"),
    outcome: operation.outcome,
  });
}

/**
 * The Playroom's answer to a file store: the stored files' references, the read files' Base64, the hashed files' SHA-256
 * as 64 lowercase hexadecimal digits, or a failure.
 */
export type PlayerFileStoreAnswer =
  | { readonly kind: "stored"; readonly references: readonly string[] }
  | { readonly kind: "read"; readonly files: readonly string[] }
  | { readonly kind: "hashed"; readonly hashes: readonly string[] }
  | { readonly kind: "failed" };

/**
 * Answers a pending file store and continues on success. A stored file's reference is accepted only when
 * `capturedMedia` vouches for it. On `executionPending` the host runs the session and offers the same answer again.
 */
export function answerPlayerRuntimeFileStore(
  session: PlayerRuntimeSession,
  actionId: number,
  answer: PlayerFileStoreAnswer,
  capturedMedia?: CapturedMediaAdmission,
): PlayerRuntimeControlResult<PlayerCompletionOutcome> {
  const request = { actionId, actionKind: "fileStore", payload: answer };
  const operation = session.engine.call(session, (runtime, admission) =>
    runtime.completeAction(
      request,
      capturedMedia === undefined ? {} : { capturedMedia: admission(capturedMedia) },
    ),
  );
  return Object.freeze({
    session: applyOperation(session, operation, "completed"),
    outcome: operation.outcome,
  });
}

/**
 * The Playroom's answer to a lock step (V30 §13): a lock as Base64 or a locked stored file, an opened text or file of its
 * type, that it did not open, that it failed, or that it must ask the player; or the dialog's submission or cancel.
 */
export type PlayerLockAnswer =
  | { readonly kind: "locked"; readonly text: string }
  | { readonly kind: "locked"; readonly file: string }
  | { readonly kind: "opened"; readonly text: string }
  | { readonly kind: "opened"; readonly file: string; readonly type: string }
  | { readonly kind: "notOpened" }
  | { readonly kind: "failed"; readonly reason: "unreadable" | "unavailable" }
  | { readonly kind: "ask"; readonly notice?: RuntimeLockNotice }
  | { readonly kind: "submitted" }
  | { readonly kind: "cancelled" };

/**
 * Answers a pending lock step and continues on success. A stored file is accepted only when `capturedMedia` vouches for
 * it. On `executionPending` the host runs the session and offers the same answer again.
 */
export function answerPlayerRuntimeLock(
  session: PlayerRuntimeSession,
  actionId: number,
  answer: PlayerLockAnswer,
  capturedMedia?: CapturedMediaAdmission,
): PlayerRuntimeControlResult<PlayerCompletionOutcome> {
  const request = { actionId, actionKind: "lock", payload: answer };
  const operation = session.engine.call(session, (runtime, admission) =>
    runtime.completeAction(
      request,
      capturedMedia === undefined ? {} : { capturedMedia: admission(capturedMedia) },
    ),
  );
  return Object.freeze({
    session: applyOperation(session, operation, "completed"),
    outcome: operation.outcome,
  });
}

function actionRequest(
  action: PlayerInteraction | PlayerPacingGate,
  payload: Record<string, unknown>,
) {
  return {
    actionId: action.actionId,
    actionKind: action.kind,
    ...(action.kind === "interaction" ? { interactionKind: action.interactionKind } : {}),
    payload,
  };
}

export function submitPlayerRuntimeComposer(
  session: PlayerRuntimeSession,
  submittedText: string,
): PlayerRuntimeControlResult<PlayerCompletionOutcome | InteractionUpdateOutcome> | null {
  const action = activeInteraction(session.state);
  const route = routeComposerText(action, submittedText);
  if (route === null || action === null) return null;
  switch (route.kind) {
    case "complete":
      return completePlayerAction(session, action, { ...route.payload });
    // A password is answered with the SHA-256 of what was typed, as hashText gives it; the text itself goes nowhere.
    case "password":
      return completePlayerAction(session, action, {
        kind: "submittedPassword",
        hash: textSha256(route.text),
      });
    case "imageSkip":
      return skipPlayerRuntimeImage(session);
    case "formCommit":
      return commitPlayerRuntimeFormField(session, route.text);
    case "formSubmit":
      return submitPlayerRuntimeForm(session);
    case "formCancel":
      return cancelPlayerRuntimeForm(session);
    case "formStep":
      return stepPlayerRuntimeFormField(session, route.fieldId);
  }
}

/**
 * Answers the pending `askImage` with an image the trusted store holds, and continues on success. The runtime accepts
 * only a reference `capturedMedia` vouches for.
 */
export function answerPlayerRuntimeImage(
  session: PlayerRuntimeSession,
  reference: string,
  capturedMedia: CapturedMediaAdmission,
): PlayerRuntimeControlResult<PlayerCompletionOutcome> | null {
  const action = activeInteraction(session.state);
  if (action?.ui.kind !== "image") return null;
  const request = {
    actionId: action.actionId,
    actionKind: "interaction",
    interactionKind: "image",
    payload: { kind: "image", reference },
  };
  const operation = session.engine.call(session, (runtime, admission) =>
    runtime.completeAction(request, { capturedMedia: admission(capturedMedia) }),
  );
  return Object.freeze({
    session: applyOperation(session, operation, "completed"),
    outcome: operation.outcome,
  });
}

type FormControlResult = PlayerRuntimeControlResult<
  InteractionUpdateOutcome | PlayerCompletionOutcome
>;

/**
 * Brings the form's draft up to the composer's text before another edit, so the edit commits what the player typed.
 * Returns the refusal when the draft is not taken, or the session to continue with.
 */
function withComposerDraft(
  session: PlayerRuntimeSession,
  draft: string | undefined,
): { readonly session: PlayerRuntimeSession } | FormControlResult {
  const action = activeInteraction(session.state);
  const editor = action?.form?.editor ?? null;
  if (action === null || editor === null || draft === undefined || draft === editor.text)
    return { session };
  const result = updatePlayerRuntimeInteraction(session, action, {
    kind: "draft",
    fieldId: editor.fieldId,
    text: draft,
  });
  return result.outcome.kind === "updated" || result.outcome.kind === "unchanged"
    ? { session: result.session }
    : result;
}

/** Runs `next` on the session after the composer's draft is taken, or returns the draft's refusal. */
function afterDraft(
  session: PlayerRuntimeSession,
  draft: string | undefined,
  next: (session: PlayerRuntimeSession) => FormControlResult | null,
): FormControlResult | null {
  const drafted = withComposerDraft(session, draft);
  return "outcome" in drafted ? drafted : next(drafted.session);
}

/**
 * Advances a form field one step: a toggle switches, a cycle shows its next option, wrapping around, and a typed field
 * opens in the composer. Each edit names what it selects, so a repeated report changes nothing more. `draft` is the
 * composer's text, which the field being edited takes first. With `option`, the field shows that option instead of its
 * next one; the engine refuses an index the field does not have.
 */
export function stepPlayerRuntimeFormField(
  session: PlayerRuntimeSession,
  fieldId: string,
  draft?: string,
  option: number | null = null,
): FormControlResult | null {
  return afterDraft(session, draft, (current) => {
    const action = activeInteraction(current.state);
    if (action?.ui.kind !== "form" || action.form === undefined) return null;
    const index = action.ui.fields.findIndex((field) => field.id === fieldId);
    const field = action.ui.fields[index];
    const value = action.form.values[index];
    if (field === undefined) return null;
    if (option !== null)
      return updatePlayerRuntimeInteraction(current, action, {
        kind: "select",
        fieldId,
        optionIndex: option,
      });
    if (field.kind !== "boolean" && field.kind !== "cycle")
      return updatePlayerRuntimeInteraction(current, action, { kind: "edit", fieldId });
    let optionIndex: number;
    if (field.kind === "cycle" && typeof value === "number")
      optionIndex = (value + 1) % field.options.length;
    else if (field.kind === "boolean" && typeof value === "boolean")
      optionIndex =
        field.options === null
          ? value
            ? 0
            : 1
          : field.options.findIndex((option) => option.value === !value);
    else return null;
    return updatePlayerRuntimeInteraction(current, action, {
      kind: "select",
      fieldId,
      optionIndex,
    });
  });
}

/** Commits the composer's text as the edited field's value; blank text unsets an optional field. */
export function commitPlayerRuntimeFormField(
  session: PlayerRuntimeSession,
  draft: string,
): FormControlResult | null {
  return afterDraft(session, draft, (current) => {
    const action = activeInteraction(current.state);
    const editor = action?.form?.editor ?? null;
    if (action === null || editor === null) return null;
    return updatePlayerRuntimeInteraction(current, action, {
      kind: "commit",
      fieldId: editor.fieldId,
    });
  });
}

/** Back or Escape: closes the composer's field and drops its text, keeping the field's value. */
export function dismissPlayerRuntimeFormField(
  session: PlayerRuntimeSession,
): FormControlResult | null {
  const action = activeInteraction(session.state);
  const editor = action?.form?.editor ?? null;
  if (action === null || editor === null) return null;
  return updatePlayerRuntimeInteraction(session, action, {
    kind: "dismiss",
    fieldId: editor.fieldId,
  });
}

/** Clear: leaves the edited optional field without a value. */
export function clearPlayerRuntimeFormField(
  session: PlayerRuntimeSession,
): FormControlResult | null {
  const action = activeInteraction(session.state);
  const editor = action?.form?.editor ?? null;
  if (action === null || editor === null) return null;
  return updatePlayerRuntimeInteraction(session, action, {
    kind: "clear",
    fieldId: editor.fieldId,
  });
}

/**
 * Keeps the form's draft equal to the composer's text, so a save holds what was typed. The text belongs to one action's
 * field: while another form or field is presented, such as one a block opened, nothing changes.
 */
export function draftPlayerRuntimeForm(
  session: PlayerRuntimeSession,
  target: { readonly actionId: number; readonly fieldId: string },
  draft: string,
): FormControlResult | null {
  const action = activeInteraction(session.state);
  const editor = action?.form?.editor ?? null;
  if (
    action === null ||
    editor === null ||
    action.actionId !== target.actionId ||
    editor.fieldId !== target.fieldId ||
    draft === editor.text
  )
    return null;
  return updatePlayerRuntimeInteraction(session, action, {
    kind: "draft",
    fieldId: editor.fieldId,
    text: draft,
  });
}

/** Submits the pending form with its answers, after the composer's draft, then continues the session. */
export function submitPlayerRuntimeForm(
  session: PlayerRuntimeSession,
  draft?: string,
): FormControlResult | null {
  return afterDraft(session, draft, (current) => {
    const action = activeInteraction(current.state);
    if (action?.ui.kind !== "form") return null;
    return completePlayerAction(current, action, { kind: "submit" });
  });
}

/** Cancels the whole form, dropping every edit and the text being typed; the form returns `null`. */
export function cancelPlayerRuntimeForm(session: PlayerRuntimeSession): FormControlResult | null {
  const action = activeInteraction(session.state);
  if (action?.ui.kind !== "form" || action.ui.cancel === null) return null;
  return completePlayerAction(session, action, { kind: "cancel" });
}

function updatePlayerRuntimeInteraction(
  session: PlayerRuntimeSession,
  action: PlayerInteraction,
  update: Record<string, unknown>,
): PlayerRuntimeControlResult<InteractionUpdateOutcome> {
  const request = {
    actionId: action.actionId,
    actionKind: "interaction",
    interactionKind: action.interactionKind,
    update,
  };
  const operation = session.engine.call(session, (runtime) => runtime.updateInteraction(request));
  return Object.freeze({
    session: applyOperation(session, operation, null),
    outcome: operation.outcome,
  });
}

/** Skips the pending `askImage` written with `allowSkip: true`, which answers `null`, and continues on success. */
export function skipPlayerRuntimeImage(
  session: PlayerRuntimeSession,
): PlayerRuntimeControlResult<PlayerCompletionOutcome> | null {
  const action = activeInteraction(session.state);
  if (action?.ui.kind !== "image" || !action.ui.allowSkip) return null;
  return completePlayerAction(session, action, { kind: "skip" });
}

/** Closes the presented popup, which continues the script. */
export function closePlayerRuntimePopup(
  session: PlayerRuntimeSession,
): PlayerRuntimeControlResult<PlayerCompletionOutcome> | null {
  const action = activeInteraction(session.state);
  if (action?.interactionKind !== "popup") return null;
  return completePlayerAction(session, action, { kind: "activate" });
}

/** Closes the presented `exportText` dialog, which continues the script; copying and downloading leave it open. */
export function closePlayerRuntimeExport(
  session: PlayerRuntimeSession,
): PlayerRuntimeControlResult<PlayerCompletionOutcome> | null {
  const action = activeInteraction(session.state);
  if (action?.interactionKind !== "export") return null;
  return completePlayerAction(session, action, { kind: "close" });
}

export function importPlayerRuntimeText(
  session: PlayerRuntimeSession,
  text: string,
): PlayerRuntimeControlResult<PlayerCompletionOutcome> | null {
  const action = activeInteraction(session.state);
  if (action?.interactionKind !== "import") return null;
  return completePlayerAction(session, action, { kind: "import", text });
}

export function cancelPlayerRuntimeImport(
  session: PlayerRuntimeSession,
): PlayerRuntimeControlResult<PlayerCompletionOutcome> | null {
  const action = activeInteraction(session.state);
  if (action?.interactionKind !== "import") return null;
  return completePlayerAction(session, action, { kind: "cancel" });
}

/**
 * Keeps the import's draft equal to its field's text, so a checkpoint holds what the player has not imported yet. The
 * text belongs to one action: while another is presented, such as a block's question, nothing changes.
 */
export function draftPlayerRuntimeImport(
  session: PlayerRuntimeSession,
  actionId: number,
  text: string,
): PlayerRuntimeControlResult<InteractionUpdateOutcome> | null {
  const action = activeInteraction(session.state);
  if (
    action?.interactionKind !== "import" ||
    action.actionId !== actionId ||
    text === action.importDraft
  )
    return null;
  return updatePlayerRuntimeInteraction(session, action, { kind: "draft", text });
}

export function activatePlayerRuntimeButton(
  session: PlayerRuntimeSession,
): PlayerRuntimeControlResult<PlayerCompletionOutcome> | null {
  const action = activeInteraction(session.state);
  if (action?.interactionKind !== "button") return null;
  return completePlayerAction(session, action, { kind: "activate" });
}

export function selectPlayerRuntimeChoice(
  session: PlayerRuntimeSession,
  optionId: string,
): PlayerRuntimeControlResult<PlayerCompletionOutcome> | null {
  const action = activeInteraction(session.state);
  if (action?.interactionKind !== "choice" || action.ui.kind !== "choice") return null;
  const optionIndex = action.ui.options.findIndex(
    (_option, index) => choiceOptionId(action.actionId, index) === optionId,
  );
  if (optionIndex === -1) return null;
  return completePlayerAction(session, action, { kind: "selectedOption", optionIndex });
}

export function skipPlayerRuntimePacing(
  session: PlayerRuntimeSession,
): PlayerRuntimeControlResult<PlayerCompletionOutcome> | null {
  const action = playerRuntimePacingGate(session);
  if (action === null) return null;
  return completePlayerAction(session, action, { kind: "skip" });
}

/**
 * Records the wall clock and the player's zone and presentation when a restored session continues, then runs it as
 * Start does, so a ready session resumes without waiting for an observation. The capture applies from the session's
 * observed time on; call it before the scene clock resumes.
 */
export function continuePlayerRuntimeSession(
  session: PlayerRuntimeSession,
  capture: { readonly wallClockMs: number; readonly temporalContext: TemporalContext },
): PlayerRuntimeControlResult<ContinueCaptureOutcome> {
  const operation = session.engine.call(session, (runtime) =>
    runtime.recordContinueCapture(capture),
  );
  return Object.freeze({
    session: applyOperation(session, operation, "recorded"),
    outcome: operation.outcome,
  });
}

/**
 * Observes scene time and media progress; a running medium without a report made none. `sleptMs`, how far the wall clock
 * ran on while scene time stood still, moves the Tease's clock on first. Both are taken or neither, so that `observed`
 * says that the clock followed: a waiting draw refuses each, and the observation is checked before the sleep is
 * recorded. Only a sleep past the year 9999 is refused alone.
 */
export function observePlayerRuntimeTime(
  session: PlayerRuntimeSession,
  currentSessionTimeMs: number,
  mediaReports: readonly MediaProgressReport[] = [],
  sleptMs = 0,
): PlayerRuntimeControlResult<TimeObservationOutcome> {
  if (sleptMs > 0 && validateObservation(currentSessionTimeMs, mediaReports).kind === "valid") {
    const slept = session.engine.call(session, (runtime) =>
      runtime.recordContinueCapture({ sleptMs }),
    );
    session = applyOperation(session, slept, null);
  }
  const operation = session.engine.call(session, (runtime) =>
    runtime.observeTime(currentSessionTimeMs, mediaReports),
  );
  // A settlement, a queued timer expiry block or a media block the observation made due may make execution eligible;
  // `run` returns at once otherwise.
  return Object.freeze({
    session: applyOperation(session, operation, "observed"),
    outcome: operation.outcome,
  });
}

/**
 * One step of a development time jump (#615) toward `targetMs`: an ordinary observation at the next timed event as
 * `nextPlayerRuntimeEventMs` finds it, or at `targetMs` when that comes first, with running loaded media playing on
 * at 1×. Returns the session itself once time reached the target, or while `playerRuntimeAwaitsHost`.
 */
export function stepPlayerRuntimeTime(
  session: PlayerRuntimeSession,
  targetMs: number,
): PlayerRuntimeSession {
  const { state } = session;
  if (playerRuntimeAtStopOrHold(state)) return session;
  if (state.observedSessionTimeMs >= targetMs || playerRuntimeAwaitsHost(state)) return session;
  const stepMs = Math.min(targetMs, nextPlayerRuntimeEventMs(state) ?? targetMs);
  const result = observePlayerRuntimeTime(session, stepMs, playingMediaReports(state, stepMs));
  return result.outcome.kind === "observed" ? result.session : session;
}

/**
 * Development time jump (#615): advances scene time to `targetMs` in steps of `stepPlayerRuntimeTime`. Blocks,
 * timeouts and continuations therefore run in scene-time order, and a block's change to playback or its request to
 * the host applies before later events, exactly as when the Playroom observes each event on time; a session with jumps
 * is a normal session. The jump stops early while `playerRuntimeAwaitsHost`; call it again once the host answered.
 */
export function advancePlayerRuntimeTime(
  session: PlayerRuntimeSession,
  targetMs: number,
): PlayerRuntimeSession {
  let current = session;
  for (let next = stepPlayerRuntimeTime(current, targetMs); next !== current;) {
    current = next;
    next = stepPlayerRuntimeTime(current, targetMs);
  }
  return current;
}

/**
 * A late observation of scene time `targetMs`, caught up in steps on a copy of a session's runner: the session itself
 * stays as it is and publishes nothing of the catch-up until it adopts the copy (`adoptPlayerRuntimeCatchUp`). Any
 * operation on the session meanwhile, such as input, drops the copy. The copy is the session's engine's.
 */
export interface PlayerRuntimeCatchUp {
  readonly targetMs: number;
  /** The copy, which only this adapter's functions operate. */
  readonly runtime: GeneratedPlayerRunner;
  readonly engine: PlayerRuntimeEngine;
  /** The events of its steps, which the session shows once it adopts the copy. */
  readonly events: PlayerEvent[];
}

/**
 * Starts catching up `session` to scene time `targetMs` on a copy of its runner; `null`, no copy, for a session of a
 * debug build, which a late observation reaches whole (#3027).
 */
export function beginPlayerRuntimeCatchUp(
  session: PlayerRuntimeSession,
  targetMs: number,
): PlayerRuntimeCatchUp | null {
  if (session.engine.runtimeAt(session).debug) return null;
  return Object.freeze({
    targetMs,
    runtime: session.engine.copy(session),
    engine: session.engine,
    events: [],
  });
}

/**
 * Catches up as `observePlayerRuntimeTime` does, without media progress, at each timed event before the target and at
 * it, each with its run, while `more()` holds (samples and event order may differ, #4207). A host wait takes the rest
 * at once; a pausing draw ends it. `"done"`: adoptable; `"dropped"`: an operation, a failure, a throw. `progress` counts
 * its observations and names where it returned (`"yield"` after a step, a `"throw"`, else `"terminal"`), for replay.
 */
export function stepPlayerRuntimeCatchUp(
  catchUp: PlayerRuntimeCatchUp,
  more: () => boolean,
  progress: CatchUpProgress = { steps: 0, boundary: null },
): "more" | "done" | "dropped" {
  const { engine, runtime, targetMs, events } = catchUp;
  progress.boundary = "terminal";
  try {
    for (;;) {
      const state = engine.copyView(runtime);
      if (state === null) return "dropped";
      if (state.observedSessionTimeMs >= targetMs || state.randomDraw !== null) return "done";
      // A failure stands where one observation of the target stands it, with all of it observed: the session repeats
      // it.
      if (state.status === "failed") {
        engine.drop(runtime);
        return "dropped";
      }
      const nextMs = nextPlayerRuntimeCatchUpStepMs(state);
      const stepMs = nextMs !== null && nextMs < targetMs ? nextMs : targetMs;
      const observed = engine.callCopy(runtime, (copy) => copy.observeTime(stepMs, []));
      if (observed === null) return "dropped";
      progress.steps += 1;
      for (const event of observed.events) events.push(event);
      if (observed.outcome.kind !== "observed") return "done";
      const ran = engine.callCopy(runtime, (copy) => copy.run());
      if (ran === null) return "dropped";
      for (const event of ran.events) events.push(event);
      const after = engine.copyView(runtime);
      if (after !== null && !playerRuntimeAwaitsHost(after) && !more()) {
        progress.boundary = "yield";
        return "more";
      }
    }
  } catch {
    // The copy ended with the call that threw; the same observation on the session itself meets the same error.
    progress.boundary = "throw";
    return "dropped";
  }
}

/** What a catch-up's step took (`stepPlayerRuntimeCatchUp`): its counted steps, and where it returned. */
export interface CatchUpProgress {
  steps: number;
  boundary: "yield" | "terminal" | "throw" | null;
}

/**
 * The session after it adopts the copy of `catchUp` in one publication, with the events of its steps; `null` when the
 * copy was dropped, such as after an operation on the session since it was copied.
 */
export function adoptPlayerRuntimeCatchUp(
  session: PlayerRuntimeSession,
  catchUp: PlayerRuntimeCatchUp,
): PlayerRuntimeSession | null {
  if (session.engine !== catchUp.engine || !session.engine.adopt(session, catchUp.runtime))
    return null;
  return publish(appendRuntimeEvents(session, catchUp.events));
}

/** Drops the copy of `catchUp`; the session stays as it is. */
export function dropPlayerRuntimeCatchUp(catchUp: PlayerRuntimeCatchUp): void {
  catchUp.engine.drop(catchUp.runtime);
}

/** Progress of every running loaded media at scene time `atMs`, playing on at 1× from its last sample. */
function playingMediaReports(state: PlayerRuntimeState, atMs: number): MediaProgressReport[] {
  const reports: MediaProgressReport[] = [];
  for (const action of state.backgroundActions) {
    if (action.kind !== "media" || action.media.state !== "running" || !action.media.loaded)
      continue;
    const last = action.media.points.at(-1)!;
    if (atMs > last.atMs)
      reports.push({
        mediaId: action.media.mediaId,
        segment: action.media.segment,
        progressMs: last.progressMs + (atMs - last.atMs),
      });
  }
  return reports;
}

/** Reports whether the Playroom could load a media source, and its duration when it could. */
export function reportPlayerRuntimeMediaLoad(
  session: PlayerRuntimeSession,
  mediaId: number,
  report: MediaLoadReport,
): PlayerRuntimeControlResult<MediaReportOutcome> {
  const operation = session.engine.call(session, (runtime) =>
    runtime.reportMediaLoad(mediaId, report),
  );
  return Object.freeze({
    session: applyOperation(session, operation, "accepted"),
    outcome: operation.outcome,
  });
}

/**
 * Applies a debugging tool's edit of one script-storage key to the session's view (`applyExternalStorageEdit`):
 * `value: null` removes the key. It runs no instruction, so nothing continues; the host persists the edit first.
 */
export function applyPlayerRuntimeStorageEdit(
  session: PlayerRuntimeSession,
  edit: { readonly key: string; readonly value: SerializableRuntimeValue },
): PlayerRuntimeControlResult<ExternalStorageEditOutcome> {
  const operation = session.engine.call(session, (runtime) =>
    runtime.applyExternalStorageEdit(edit),
  );
  return Object.freeze({
    session: applyOperation(session, operation, null),
    outcome: operation.outcome,
  });
}

/** Sets what the script's `debugMode` reads from now on; it runs nothing. */
export function setPlayerRuntimeDebugMode(
  session: PlayerRuntimeSession,
  enabled: boolean,
): PlayerRuntimeControlResult<DebugModeOutcome> {
  const operation = session.engine.call(session, (runtime) => runtime.setDebugMode(enabled));
  return Object.freeze({
    session: applyOperation(session, operation, null),
    outcome: operation.outcome,
  });
}

/** Clicks a permanent button, then runs the session, which starts the button's block. */
export function pressPlayerRuntimePermanentButton(
  session: PlayerRuntimeSession,
  buttonId: number,
): PlayerRuntimeControlResult<PermanentButtonPressOutcome> {
  const operation = session.engine.call(session, (runtime) =>
    runtime.pressPermanentButton(buttonId),
  );
  return Object.freeze({
    session: applyOperation(session, operation, "pressed"),
    outcome: operation.outcome,
  });
}

/**
 * Changes which random draws the host decides or pauses at (`docs/runtime/DEBUGGING.md#controlled-randomness`); `null`
 * leaves every draw natural. It changes no state; a draw already paused stays paused.
 */
export function setPlayerRuntimeRandomControl(
  session: PlayerRuntimeSession,
  randomControl: RandomControlOptions | null,
): void {
  session.engine.setRandomControl(session, randomControl);
}

/**
 * Resolves the random draw the session is paused at, naturally or with a chosen outcome, and finishes the engine call
 * it interrupted.
 */
export function resumePlayerRuntimeRandomDraw(
  session: PlayerRuntimeSession,
  request: RandomDrawRequest,
): PlayerRuntimeControlResult<RandomDrawResolutionOutcome> {
  const operation = session.engine.call(session, (runtime) => runtime.resumeRandomDraw(request));
  // A resolved draw may leave the script runnable, as when it paused a time observation.
  return Object.freeze({
    session: applyOperation(session, operation, "resolved"),
    outcome: operation.outcome,
  });
}

function completePlayerAction(
  session: PlayerRuntimeSession,
  action: PlayerInteraction | PlayerPacingGate,
  payload: Record<string, unknown>,
): PlayerRuntimeControlResult<PlayerCompletionOutcome> {
  const request = actionRequest(action, payload);
  const operation = session.engine.call(session, (runtime) => runtime.completeAction(request));
  return Object.freeze({
    session: applyOperation(session, operation, "completed"),
    outcome: operation.outcome,
  });
}

/**
 * Reports whether the host persisted a pending write, then continues execution. A failed write keeps the previous
 * value and the runtime reports warning TSW014. A report for a write that is no longer pending changes nothing.
 */
export function completePlayerRuntimeStorageWrite(
  session: PlayerRuntimeSession,
  actionId: number,
  stored: boolean,
): PlayerRuntimeControlResult<PlayerCompletionOutcome> {
  const request = {
    actionId,
    actionKind: "storageWrite",
    payload: { kind: stored ? "stored" : "failed" },
  };
  const operation = session.engine.call(session, (runtime) => runtime.completeAction(request));
  return Object.freeze({
    session: applyOperation(session, operation, "completed"),
    outcome: operation.outcome,
  });
}

/**
 * Publishes one runtime operation; when its outcome is `continueOn`, the run that the operation makes eligible follows
 * it first.
 */
function applyOperation(
  session: PlayerRuntimeSession,
  operation: PlayerRunnerResult<{ readonly kind: string }>,
  continueOn: string | null,
): PlayerRuntimeSession {
  if (operation.outcome.kind !== continueOn)
    return publish(
      appendRuntimeEvents(session, operation.events),
      !REFUSALS.has(operation.outcome.kind),
    );
  // The continuation runs on the same engine-owned state before anything publishes. It returns at once when nothing is
  // runnable. The operation's events are presented only once it ran: when it throws, the publication before the
  // operation, which never showed them, stays shown, and the session's next use throws again.
  const continuation = session.engine.call(session, (runtime) => runtime.run());
  const next = appendRuntimeEvents(session, operation.events);
  return publish(appendRuntimeEvents(next, continuation.events));
}

/**
 * The outcomes of a refused operation, which changes nothing (`docs/runtime/EXECUTION.md#runtime-sessions`), so that
 * earlier publications stay usable after it; any other outcome may have changed the state.
 */
const REFUSALS: ReadonlySet<string> = new Set<
  | ActionCompletionOutcome["kind"]
  | TimeObservationOutcome["kind"]
  | InteractionUpdateOutcome["kind"]
  | ContinueCaptureOutcome["kind"]
  | MediaReportOutcome["kind"]
  | ExternalStorageEditOutcome["kind"]
  | PermanentButtonPressOutcome["kind"]
  | RandomDrawResolutionOutcome["kind"]
  | DebugModeOutcome["kind"]
>([
  "alreadySettled",
  "staleAction",
  "unknownAction",
  "suspendedAction",
  "wrongActionKind",
  "invalidPayload",
  "executionPending",
  "invalidObservation",
  "unchanged",
  "invalidCapture",
  "ignored",
  "unknownMedia",
  "invalidReport",
  "invalidEdit",
  "invalidRequest",
  "invalidState",
  "storageWritePending",
  "busy",
  "removedButton",
  "unknownButton",
  "randomDrawPending",
  "noPendingDraw",
  "staleDraw",
  "invalidOutcome",
]);

/** The next publication of the session: a new revision with what it shows now. */
function publish(session: PlayerRuntimeSession, changed = true): PlayerRuntimeSession {
  return Object.freeze({ ...session, ...session.engine.publish(session, changed) });
}

/** A session over `runtime` before its first publication, revision 0, or at `revision` from `lowest` on. */
function emptySession(
  runtime: GeneratedPlayerRunner,
  liveEventSequence = 0,
  revision = 0,
  lowest = revision,
): PlayerRuntimeSession {
  const engine = new PlayerRuntimeEngine(runtime, revision, lowest);
  return Object.freeze({
    programFacts: runtime.programFacts,
    engine,
    revision,
    state: engine.stateAt({ revision }),
    statementSteps: engine.statementStepsAt({ revision }),
    liveEventSequence,
    events: [],
    transcriptEntries: [],
    transcriptMessageRows: new Map(),
    transcriptRemovedRows: [],
    transcriptRevision: 0,
    speakers: { ...DEFAULT_SPEAKERS },
  });
}

function appendRuntimeEvents(
  session: PlayerRuntimeSession,
  events: readonly PlayerEvent[],
): PlayerRuntimeSession {
  if (events.length === 0) return Object.freeze(session);
  // EVIDENCE: emptySession creates an unfrozen adapter-owned speaker accumulator for every session.
  const speakers = session.speakers as Record<string, PlayerSpeakerPresentation>;
  // EVIDENCE: emptySession creates an unfrozen adapter-owned event accumulator for every session.
  const retainedEvents = session.events as PlayerEvent[];
  // EVIDENCE: emptySession creates an unfrozen adapter-owned transcript accumulator for every session.
  const transcriptEntries = session.transcriptEntries as PlayerTranscriptEntryPresentation[];
  // EVIDENCE: emptySession creates an unfrozen adapter-owned transcript index for every session.
  const messageRows = session.transcriptMessageRows as Map<number, number>;
  // EVIDENCE: emptySession creates an unfrozen adapter-owned list of removed rows for every session.
  const removedRows = session.transcriptRemovedRows as number[];
  for (const event of events) retainedEvents.push(event);
  appendTranscript(transcriptEntries, messageRows, removedRows, speakers, events);
  return Object.freeze({
    ...session,
    events: retainedEvents,
    transcriptEntries,
    transcriptRevision: session.transcriptRevision + 1,
    speakers,
  });
}
