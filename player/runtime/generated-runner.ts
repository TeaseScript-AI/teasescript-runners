import {
  createFreshGeneratedSession,
  type GeneratedRuntimeSession,
  readSaveOnce,
  restoreGeneratedSession,
  type SaveRead,
} from "../../src/generated-route.js";
import {
  type ActionCompletionOptions,
  capturedMediaAdmission,
  type FreshRuntimeOptions,
  type RandomControlOptions,
  type RuntimeDebugContext,
} from "../../src/playback.js";
import type { PlayerBuild } from "../engine-bridge/build-data.js";
import { keptIdentityOf } from "../persistence/kept-build-identity.js";
import {
  type CallHooks,
  CallRecorder,
  type CallResult,
  type DebugAnswerInput,
  type GeneratedRecording,
  type RecordedKind,
  type RecordedSession,
} from "../debug/generated-recording.js";
import type { PlayNeeds } from "./play-needs.js";
import type { PlayerRunnerView, TraceDelivery } from "./runtime-adapter.js";

/*
 * A session of generated code (`src/runtime/chain/session.ts`) as the runner a session's `PlayerRuntimeEngine` holds.
 * Of its methods, only its save serializes it: `exportSave`. Debug's random control reaches each command that may draw
 * with `mayPause`, and a paused draw resumes by `resumeRandomDraw`. The value trace reaches a traced build's commands
 * only through its host's `TraceDelivery`.
 */

/** A command's random options, as a session of generated code takes them. */
type GeneratedRandomOptions = NonNullable<Parameters<GeneratedRuntimeSession["run"]>[0]>;

/**
 * A build the Worker holds: what a kept session holds of it, and its sessions' runners. The Worker loads this module
 * only with a build (`build-source.ts`), so a Worker that never prepares one never loads it.
 */
export interface HeldBuild {
  /** The text a kept session holds in place of a plan's JSON: the build's code identity and plan revision, canonical. */
  readonly identity: string;
  /** Its plan, as its code names it. */
  readonly plan: string;
  readonly facts: PlayerBuild["facts"];
  readonly needs: PlayNeeds;
  /** A fresh session with `options`, checked by the Start check (`createFreshGeneratedState`). */
  fresh(options: FreshRuntimeOptions): GeneratedPlayerRunner;
  /**
   * A session continued from its save's text, or what `readSave` read of it, read whole before any of it runs; with
   * `stepping`, Step armed, which no save holds (a recording's anchor, `generated-recording.ts`).
   */
  restore(
    save: string | SaveRead,
    options?: { readonly stepping?: boolean },
  ): GeneratedPlayerRunner;
  /**
   * Reads a save's `text` as far as `restore` checks it, its envelope, code identity and checksum, making no session of
   * it: whether only a debug form of the build reads it, and what `restore` reads on from.
   */
  readSave(text: string): SaveRead;
  /** A runner of this build forked from `runner`, a session of the same code in either form. */
  forkFrom(runner: GeneratedPlayerRunner): GeneratedPlayerRunner;
}

export function heldBuild(build: PlayerBuild, needs: PlayNeeds): HeldBuild {
  return Object.freeze({
    identity: keptIdentityOf(build),
    plan: build.code.plan,
    facts: build.facts,
    needs,
    fresh: (options: FreshRuntimeOptions) =>
      new GeneratedPlayerRunner(build, createFreshGeneratedSession(build, options), null),
    restore: (save: string | SaveRead, options: { readonly stepping?: boolean } = {}) =>
      new GeneratedPlayerRunner(
        build,
        restoreGeneratedSession(build, save, undefined, undefined, options.stepping === true),
        null,
      ),
    readSave: (text: string) => readSaveOnce(text, build.code),
    forkFrom: (runner: GeneratedPlayerRunner) => runner.forkInto(build),
  });
}

/** A session of generated code as a Playroom runner. */
class GeneratedPlayerRunner {
  readonly #session: GeneratedRuntimeSession;
  readonly #build: PlayerBuild;
  /** What each command that may draw is given: Debug's random control, or `undefined` for none. */
  #random: GeneratedRandomOptions | undefined;
  /**
   * Its host's delivery of the value trace, which `forkInto` and `fork` carry, so that an adopted catch-up copy keeps its
   * session's identity; a release copy's commands are never delivered one (`debug`). `null` for none.
   */
  #trace: TraceDelivery | null = null;
  /** Its recording (`generated-recording.ts`), which `fork` and `forkInto` carry on; `null` for none. */
  #recorder: CallRecorder | null = null;
  /** How the player gave the answer the commands being made pass, while `answeredBy` runs them; else `null`. */
  #input: DebugAnswerInput | null = null;
  /** The session as its recorder reads it. */
  readonly #recorded: RecordedSession = {
    readable: () => !this.#session.ended(),
    status: () => this.#session.standing().status,
    pausedAt: () => this.#session.standing().pendingDraw,
    // The save, its form and Step armed, from this one runner at this one boundary.
    boundary: () => ({
      save: this.exportSave(),
      form: this.#build.debug === null ? "release" : "debug",
      stepping: this.#session.stepping(),
    }),
  };

  constructor(
    build: PlayerBuild,
    session: GeneratedRuntimeSession,
    random: GeneratedRandomOptions | null,
  ) {
    this.#build = build;
    this.#session = session;
    this.#random = random ?? undefined;
  }

  get programFacts() {
    return this.#build.facts;
  }

  /** Whether its session is of a debug build, which also takes Debug's value trace (#3027 step 7). */
  get debug(): boolean {
    return this.#build.debug !== null;
  }

  /** Gives its commands Debug's value trace through `delivery` from the next one on; `null` for none. */
  deliverTrace(delivery: TraceDelivery | null): void {
    this.#trace = delivery;
  }

  run() {
    return this.#record("run", [], (hooks) =>
      this.#traced((trace) => this.#session.run(this.#with(trace, hooks))),
    );
  }

  step() {
    return this.#record("step", [], (hooks) =>
      this.#traced((trace) => this.#session.step(this.#with(trace, hooks))),
    );
  }

  stepToEvent() {
    return this.#record("stepToEvent", [], (hooks) =>
      this.#traced((trace) => this.#session.stepToEvent(this.#with(trace, hooks))),
    );
  }

  runOn() {
    return this.#record("runOn", [], (hooks) =>
      this.#traced((trace) => this.#session.runOn(this.#with(trace, hooks))),
    );
  }

  statementStop() {
    return this.#session.statementStop();
  }

  eventStop() {
    return this.#session.eventStop();
  }

  stepping() {
    return this.#session.stepping();
  }

  standing() {
    return this.#session.standing();
  }

  forkInto(build: PlayerBuild): GeneratedPlayerRunner {
    const runner = new GeneratedPlayerRunner(
      build,
      this.#session.forkInto(build),
      this.#random ?? null,
    );
    runner.#trace = this.#trace;
    runner.#recorder = this.#recorder?.branch() ?? null;
    if (build.debug !== null && this.#build.debug === null)
      runner.#recorder?.intoDebugForm(this.#recorded, runner.#recorded);
    return runner;
  }

  observeTime(nowMs: number, reports: readonly unknown[] = []) {
    return this.#record("observeTime", [nowMs, reports], (hooks, [time, given]) =>
      this.#traced((trace) => this.#session.observeTime(time, given, this.#with(trace, hooks))),
    );
  }

  recordContinueCapture(capture: unknown) {
    return this.#record("recordContinueCapture", [capture], (_hooks, [captured]) =>
      this.#traced((trace) => this.#session.recordContinueCapture(captured, given(trace))),
    );
  }

  /** Where the session stands, with the actions its running blocks suspended. */
  view(): PlayerRunnerView {
    return this.#session.view();
  }

  stageProjection() {
    return this.#session.stageProjection();
  }

  mediaPlaybackProjection() {
    return this.#session.mediaPlaybackProjection();
  }

  permanentButtonProjection() {
    return this.#session.permanentButtonProjection();
  }

  callStack() {
    return this.#session.callStack();
  }

  temporalPresentation() {
    return this.#session.temporalPresentation();
  }

  answerPresentation() {
    return this.#session.answerPresentation();
  }

  /**
   * Which draws Debug decides from the next command on; one it answers `suspend` pauses where the session offers a pause
   * (`mayPause`), and elsewhere ends the session by its named fault. `null` leaves every draw natural.
   */
  setRandomControl(control: RandomControlOptions | null): void {
    this.#random =
      control === null
        ? undefined
        : { randomControl: Object.freeze({ ...control, mayPause: true }) };
  }

  fork(): GeneratedPlayerRunner {
    const runner = new GeneratedPlayerRunner(
      this.#build,
      this.#session.fork(),
      this.#random ?? null,
    );
    runner.#trace = this.#trace;
    runner.#recorder = this.#recorder?.branch() ?? null;
    return runner;
  }

  /** The session's save, which a kept session holds (`SaveNotAdmitted` for content not saved yet). */
  exportSave(): string {
    return this.#session.exportSave();
  }

  /** The script's saved values as the session holds them. */
  savedValues() {
    return this.#session.savedValues();
  }

  /** Begins its recording at its state now (#3040); one whose state cannot be saved begins frozen, unavailable. */
  beginRecording(): void {
    this.#recorder = CallRecorder.begin(this.#recorded);
  }

  /** Its recording as plain data, or `null` without one. */
  recording(): GeneratedRecording | null {
    return this.#recorder?.read(this.#recorded) ?? null;
  }

  /** Runs `answer` with `input`, how the player gave the answer, recorded on each `completeAction` it makes. */
  answeredBy<T>(input: DebugAnswerInput | null, answer: () => T): T {
    const outer = this.#input;
    this.#input = input;
    try {
      return answer();
    } finally {
      this.#input = outer;
    }
  }

  /**
   * An answer to an ask, a reading time's skip, a capture's photo, a file conversion's or a lock step's answer, or a
   * storage write's acknowledgement; the session checks an image's and each made file against `capturedMedia`.
   */
  completeAction(
    request: unknown,
    options: Pick<ActionCompletionOptions, "capturedMedia"> & { readonly debugTrace?: never } = {},
  ) {
    refuseTrace(options);
    return this.#record(
      "completeAction",
      [request],
      (hooks, [answer]) => {
        // The runtime's own check first; the recorder answers through the store it admits.
        const store = capturedMediaAdmission(options.capturedMedia);
        const admitted =
          store === undefined ? options : { ...options, capturedMedia: hooks.admission(store) };
        return this.#traced((trace) =>
          this.#session.completeAction(answer, { ...admitted, ...given(trace) }),
        );
      },
      this.#input,
    );
  }

  /** A form's edit or an import's draft, which the session checks (`updatePendingInteraction`). */
  updateInteraction(request: unknown) {
    return this.#record("updateInteraction", [request], (_hooks, [update]) =>
      this.#traced((trace) => this.#session.updateInteraction(update, given(trace))),
    );
  }

  /** A medium's load report, which the session checks (`mediaLoadReport`). */
  reportMediaLoad(mediaId: unknown, report: unknown) {
    return this.#record("reportMediaLoad", [mediaId, report], (hooks, [medium, loaded]) =>
      this.#traced((trace) =>
        this.#session.reportMediaLoad(medium, loaded, this.#with(trace, hooks)),
      ),
    );
  }

  /** A click on a shown button, which the session checks, queues and answers (`pressButton`). */
  pressPermanentButton(buttonId: unknown) {
    return this.#record("pressPermanentButton", [buttonId], (_hooks, [button]) =>
      this.#traced((trace) => this.#session.pressPermanentButton(button, given(trace))),
    );
  }

  applyExternalStorageEdit(edit: unknown) {
    return this.#record("applyExternalStorageEdit", [edit], (_hooks, [change]) =>
      this.#traced((trace) => this.#session.applyExternalStorageEdit(change, given(trace))),
    );
  }

  /**
   * What the script's `debugMode` reads from now on, which the session's `setDebugMode` checks. The trace is
   * not delivered: the change records no value trace, and the session's epoch goes on past it.
   */
  setDebugMode(enabled: unknown) {
    return this.#record("setDebugMode", [enabled], (_hooks, [value]) =>
      this.#session.setDebugMode(value),
    );
  }

  /** Resolves the draw the session is paused at and resumes the command it interrupted, which may pause again. */
  resumeRandomDraw(request: unknown) {
    return this.#record("resumeRandomDraw", [request], (hooks, [resolution]) =>
      this.#traced((trace) =>
        this.#session.resumeRandomDraw(resolution, {
          ...this.#with(trace, hooks),
          admitted: hooks.admitted,
        }),
      ),
    );
  }

  /** The variables and active calls Debug's Variables view lists, read without changing the session. */
  debugVariables() {
    return this.#session.variables();
  }

  missingNames(from: number) {
    return this.#session.missingNames(from);
  }

  #traced<R>(command: (debugTrace: RuntimeDebugContext | undefined) => R): R {
    return this.debug && this.#trace !== null ? this.#trace.run(command) : command(undefined);
  }

  /**
   * Makes `command` as `kind` with `args`, recorded when the runner records: then it takes the arguments as the recorder
   * captured them, and the hooks that record what it is given.
   */
  #record<R extends CallResult>(
    kind: RecordedKind,
    args: readonly unknown[],
    command: (hooks: CallHooks, args: readonly unknown[]) => R,
    input: DebugAnswerInput | null = null,
  ): R {
    const recorder = this.#recorder;
    return recorder === null
      ? command(UNRECORDED, args)
      : recorder.call(this.#recorded, kind, args, command, input);
  }

  /** A draw-capable command's options: the random control through the recorder's hook, and the delivered trace. */
  #with(
    debugTrace: RuntimeDebugContext | undefined,
    hooks: CallHooks,
  ): GeneratedRandomOptions | undefined {
    const control = this.#random?.randomControl;
    const random =
      control === undefined || control === null
        ? this.#random
        : { ...this.#random, randomControl: hooks.control(control) };
    return debugTrace === undefined ? random : { ...random, debugTrace };
  }
}

const UNRECORDED: CallHooks = {
  admission: (store) => store,
  control: (control) => control,
  admitted: () => {},
};

/**
 * Debug's value trace beside a command's arguments: what the runner gives its session from its host's delivery
 * (`given`), and what `completeAction` refuses from its caller (`refuseTrace`).
 */
interface TraceOption {
  readonly debugTrace?: RuntimeDebugContext;
}

/** A delivered trace as the options of a command that takes nothing else. */
const given = (debugTrace: RuntimeDebugContext | undefined): TraceOption =>
  debugTrace === undefined ? {} : { debugTrace };

/**
 * A trace given beside an answer's options: a session of generated code takes its trace only from its host's delivery
 * (`deliverTrace`), so that no publication holds a recorder. The type refuses one written there, this one that a
 * variable of a wider type carries.
 */
function refuseTrace(options: TraceOption): void {
  if (options.debugTrace !== undefined)
    throw new TypeError(
      "A session of generated code takes Debug's value trace from its host's delivery, not as debugTrace.",
    );
}

export type { GeneratedPlayerRunner };
