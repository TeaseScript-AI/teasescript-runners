import type {
  CapturedMediaAdmission,
  RandomChoiceReceipt,
  RandomControlOptions,
  RandomDrawView,
} from "../../src/playback.js";
import { captureExternalData } from "../../src/external-data-capture.js";
import { CheckpointError, serializeValidatedRuntimeJson } from "../../src/canonical-json.js";

/*
 * The recording of a session of generated code (#3040; design: #3040 comment 54365): an anchor (a save, its build form,
 * Step armed) and each runner command since, with the inputs the engine took and its ending, so that a replay reaches
 * the same state (`generated-replay.ts`), for input that is data: it copies inputs here, not where the engine reads
 * them (#4916). docs/DEBUGGER.md, "Debug export".
 */

/**
 * How the player gave the answer a `completeAction` passed: Enter in the composer (`enter`), its Send button (`send`), a
 * button of the request, clicked or activated by key (`button`), or the key that activates the preselected button from
 * the composer (`preselectedKey`).
 */
export type DebugAnswerInput = "enter" | "send" | "button" | "preselectedKey";

/** A recorded invocation: each runner command the recording keeps, and the switch into the debug form. */
export type RecordedKind =
  | "run"
  | "step"
  | "stepToEvent"
  | "runOn"
  | "observeTime"
  | "completeAction"
  | "updateInteraction"
  | "reportMediaLoad"
  | "pressPermanentButton"
  | "applyExternalStorageEdit"
  | "recordContinueCapture"
  | "setDebugMode"
  | "resumeRandomDraw"
  | "intoDebugForm";

/** A question the engine asked the media store during an answer, and its answer. */
export interface AdmissionQuery {
  readonly reference: string;
  readonly kind: Parameters<CapturedMediaAdmission["holds"]>[1];
  readonly result: boolean;
}

/** An answer's media store: none given, or given and asked these questions in order, none included. */
export type RecordedAdmission =
  | { readonly kind: "absent" }
  | { readonly kind: "present"; readonly queries: readonly AdmissionQuery[] };

/** A decision the host's control gave at a draw, as the engine took it. */
export interface RecordedDecision {
  readonly drawId: number;
  readonly site: string;
  readonly decision: unknown;
}

/** The random control a draw-capable command ran under: its filter, whether it decides, and its decisions. */
export interface RecordedControl {
  readonly filter: unknown;
  readonly decides: boolean;
  readonly decisions: readonly RecordedDecision[];
}

export interface RecordedEvents {
  readonly first: number | null;
  readonly count: number;
}

/** JSON data, as the log keeps what the engine returned. */
export type PlainData =
  null | boolean | number | string | readonly PlainData[] | { readonly [key: string]: PlainData };

/** What an invocation ended in: a result, a throw (with the status it started from), or a form not admitted. */
export type RecordedResult =
  | {
      readonly kind: "returned";
      /** The outcome as plain data, or `null` for a command without one. */
      readonly outcome: PlainData;
      readonly events: RecordedEvents;
      readonly status: string;
      readonly pausedAt: number | null;
      readonly randomChoices: readonly RandomChoiceReceipt[];
      readonly randomRefusal: PlainData;
    }
  | { readonly kind: "thrown"; readonly name: string; readonly status: string }
  | {
      readonly kind: "unadmitted";
      readonly unadmitted: PlainData;
      readonly outcome: PlainData;
      readonly events: RecordedEvents;
      readonly randomChoices: readonly RandomChoiceReceipt[];
      readonly randomRefusal: PlainData;
    };

/**
 * One invocation: its place in the recording (`seq`), the logical call it belongs to (a call that paused and each
 * accepted resolution of it share one), and what the engine was given and gave.
 */
export interface RecordedInvocation {
  readonly seq: number;
  readonly call: number;
  readonly kind: RecordedKind;
  readonly args: readonly unknown[];
  /** How the player gave an answer, for `completeAction`; `null` otherwise. */
  readonly input: DebugAnswerInput | null;
  /** `completeAction`'s media store; `null` for other commands. */
  readonly admission: RecordedAdmission | null;
  /** The control a draw-capable command ran under; `null` without one, and for other commands. */
  readonly control: RecordedControl | null;
  readonly result: RecordedResult;
}

/** Where a recording begins: a save, the build form that wrote it, and whether Step was armed, which no save holds. */
export interface RecordingAnchor {
  readonly save: string;
  readonly form: "release" | "debug";
  readonly stepping: boolean;
}

/**
 * How a recording ends: at the session's state (`live`), frozen where it `failed`, at a call that threw (`thrown`),
 * at a call it `skipped` (one it could not copy exactly, or after which no state could be saved), or `unavailable`
 * where no state can be had (a form not admitted, an unsavable anchor).
 */
export type RecordingEnd = "live" | "failed" | "thrown" | "skipped" | "unavailable";

/** A recording as plain data. */
export interface GeneratedRecording {
  readonly epoch: number;
  readonly anchor: RecordingAnchor | null;
  readonly invocations: readonly RecordedInvocation[];
  /** How many logical calls the invocations make. */
  readonly calls: number;
  readonly endsBy: RecordingEnd;
  /**
   * The save of the state the invocations reach: the session's now, or the one it froze at. After a throw, `null` until
   * a replay of the invocations before it rebuilds it (`generated-replay.ts`), which checks one given against what it
   * rebuilds; `null` too where no state can be had.
   */
  readonly end: string | null;
  /** Whether the invocations replay from the anchor to the end; what ran before the anchor is outside the claim. */
  readonly complete: boolean;
  readonly reason: string | null;
}

/** How much a recording keeps before it starts again at a later anchor; diagnostic retention, not a script limit. */
export interface RecordingLimits {
  readonly calls: number;
  /** UTF-16 code units of what the invocations keep for their replay, as JSON: kind, arguments, inputs and result. */
  readonly codeUnits: number;
}

const DEFAULT_LIMITS: RecordingLimits = { calls: 4096, codeUnits: 2 * 1024 * 1024 };

/** What a recorded command gives the recorder. */
export interface CallResult {
  readonly events: readonly { readonly sequence: number }[];
  readonly outcome?: { readonly kind: string };
  readonly randomChoices?: readonly RandomChoiceReceipt[];
  readonly randomRefusal?: unknown;
  readonly unadmitted?: unknown;
}

/** Where the recorder sits between a command and its inputs: the media store and the random control. */
export interface CallHooks {
  readonly admission: (store: CapturedMediaAdmission) => CapturedMediaAdmission;
  readonly control: <C extends RandomControlOptions>(control: C) => C;
  /** Called by a resolution once the engine has checked it and its options and admits it, before anything changes. */
  readonly admitted: () => void;
}

/** The session around a recorded call, as the recorder reads it. */
export interface RecordedSession {
  /** Whether the session can still be read: `false` once an operation ended it. */
  readable(): boolean;
  status(): string;
  pausedAt(): number | null;
  /** The anchor a recording would begin at now; throws when the state cannot be saved. */
  boundary(): RecordingAnchor;
}

/** The invocations, newest first: a fork shares them, and each commit adds a node. */
interface Node {
  readonly invocation: RecordedInvocation;
  readonly previous: Node | null;
}

/** A recording's whole retained state; a commit replaces it, so a fork keeps it as it was. */
interface Log {
  readonly anchor: RecordingAnchor | null;
  readonly last: Node | null;
  readonly seq: number;
  readonly calls: number;
  readonly codeUnits: number;
  /** The draw the session stands paused at and the logical call that owns it, or `null`. */
  readonly owner: { readonly draw: number; readonly call: number } | null;
  readonly frozen: {
    readonly cause: Exclude<RecordingEnd, "live">;
    readonly end: string | null;
  } | null;
  readonly problem: string | null;
}

/**
 * A call's arguments as captured: the copy the engine and the log both take, or none; past the limit it was given, the
 * copy without its JSON. At a paused draw the engine takes the arguments as given, and the log a copy made once the
 * engine admits the call.
 */
type Captured =
  | { readonly ok: true; readonly value: readonly unknown[]; readonly json: string }
  | { readonly ok: false; readonly overLimit: true; readonly value: readonly unknown[] }
  | { readonly ok: false; readonly overLimit: false };

type Boundary = { readonly anchor: RecordingAnchor } | { readonly failed: string };

/** A call staged for its commit: what it was given, and the boundary a restart or a skip needs, where one was had. */
interface Staged {
  readonly kind: RecordedKind;
  readonly captured: Captured;
  readonly input: DebugAnswerInput | null;
  readonly admission: RecordedAdmission | null;
  readonly control: RecordedControl | null;
  readonly pendingBefore: number | null;
  readonly boundary: () => Boundary | null;
  readonly problem: string | null;
  /** Whether what it keeps passed what any recording keeps, as measured before it was written. */
  readonly overLimit: boolean;
  readonly result: RecordedResult;
  readonly session: RecordedSession;
}

const RESOLUTION_REFUSALS: ReadonlySet<string> = new Set([
  "noPendingDraw",
  "staleDraw",
  "invalidOutcome",
]);

let nextEpoch = 1;

/** A runner's recording, which `branch` shares with a fork. */
export class CallRecorder {
  readonly #limits: RecordingLimits;
  readonly #epoch: number;
  #log: Log;
  /** Whether a call runs: a call it reaches, as from a decision, is the engine's to refuse, and no record. */
  #active = false;

  private constructor(limits: RecordingLimits, epoch: number, log: Log) {
    this.#limits = limits;
    this.#epoch = epoch;
    this.#log = log;
  }

  /** A recording beginning at `session`'s boundary now; one whose state cannot be saved begins frozen, unavailable. */
  static begin(session: RecordedSession, limits: Partial<RecordingLimits> = {}): CallRecorder {
    const at = boundaryOf(session);
    const log: Log =
      "anchor" in at
        ? emptyLog(at.anchor)
        : {
            ...emptyLog(null),
            frozen: { cause: "unavailable", end: null },
            problem: `The state the recording would begin at cannot be saved: ${at.failed}`,
          };
    return new CallRecorder({ ...DEFAULT_LIMITS, ...limits }, nextEpoch++, log);
  }

  /** A copy that goes on alone from what is committed now, as a fork of its runner does. */
  branch(): CallRecorder {
    return new CallRecorder(this.#limits, this.#epoch, this.#log);
  }

  /**
   * Records the switch into the debug form, `target` forked from `source`: a call of its own that changes no state. A
   * restart before it takes `source`'s boundary; one after it, `target`'s (`#cannotKeep`).
   */
  intoDebugForm(source: RecordedSession, target: RecordedSession): void {
    const log = this.#log;
    if (log.frozen !== null || this.#active) return;
    const pendingBefore = target.pausedAt();
    this.#commit(log, {
      kind: "intoDebugForm",
      captured: { ok: true, value: [], json: "[]" },
      input: null,
      admission: null,
      control: null,
      pendingBefore,
      boundary: () => boundaryOf(source),
      problem: null,
      overLimit: false,
      result: {
        kind: "returned",
        outcome: null,
        events: { first: null, count: 0 },
        status: target.status(),
        pausedAt: pendingBefore,
        randomChoices: [],
        randomRefusal: null,
      },
      session: target,
    });
  }

  /**
   * Runs `invoke` once on `session`, with `args` as captured outside a pause and as given at one, through hooks that
   * record the store's answers and the control's decisions; the invocation is discarded when refused before it ran or
   * at a paused draw, else committed by its ending (`#commit`). `input` is how the player gave an answer.
   */
  call<R extends CallResult>(
    session: RecordedSession,
    kind: RecordedKind,
    args: readonly unknown[],
    invoke: (hooks: CallHooks, args: readonly unknown[]) => R,
    input: DebugAnswerInput | null = null,
  ): R {
    const log = this.#log;
    if (log.frozen !== null || this.#active) return invoke(PASS, args);
    const pendingBefore = session.pausedAt();
    const staged: StagedInputs = {
      admission: kind === "completeAction" ? { kind: "absent" } : null,
      queries: [],
      control: null,
      problem: null,
      captured: null,
      boundary: null,
      units: 0,
      overLimit: false,
    };
    // Copies the arguments, and saves the state where their count or size predicts a restart before the call. Past the
    // limit, nothing more of the call is recorded.
    const stage = () => {
      const captured = capture(args, this.#limits.codeUnits);
      staged.captured = captured;
      if (captured.ok) staged.units = captured.json.length;
      else if (captured.overLimit) pastLimit(staged);
      const restarts = captured.ok
        ? this.#overflows(log, !ownedBy(log, kind, pendingBefore), captured.json.length)
        : !captured.overLimit;
      staged.boundary = restarts ? boundaryOf(session) : null;
    };
    // At a paused draw the engine refuses every call but a resolution it admits. Nothing is staged before that: a
    // resolution is staged, its control's filter copied, by `admitted`, so a refused call copies and saves nothing here
    // and gets its arguments as given. Elsewhere the filter is copied as the call is given its control.
    const atPause = pendingBefore !== null;
    if (!atPause) stage();
    const admitted = () => {
      stage();
      copyFilter(staged, this.#limits.codeUnits);
    };
    const hooks = recordingHooks(
      staged,
      !atPause,
      atPause && kind === "resumeRandomDraw" ? admitted : () => {},
      this.#limits.codeUnits,
    );
    const commit = (result: RecordedResult) => {
      const control = recordedControl(staged);
      this.#commit(log, {
        kind,
        captured: (staged.captured ??= capture(args, this.#limits.codeUnits)),
        input,
        admission: staged.admission,
        control,
        pendingBefore,
        boundary: () => staged.boundary,
        problem: staged.problem,
        overLimit: staged.overLimit,
        result,
        session,
      });
    };
    // The result as the log keeps it, each part `kept` once measured within the room left. Past it, or too long for a
    // text (`TSK004`), the call cannot be kept: only its ending is passed on, which decides what follows.
    const projected = (
      project: (kept: (value: unknown) => PlainData) => RecordedResult,
      ending: RecordedResult,
    ): RecordedResult => {
      if (staged.overLimit) return ending;
      let room = this.#limits.codeUnits - staged.units;
      const kept = (value: unknown): PlainData => {
        const units = jsonLength(value, room);
        if (units === null) throw new PastLimit();
        room -= units;
        return plain(value);
      };
      try {
        return project(kept);
      } catch (error) {
        if (!(error instanceof PastLimit || error instanceof CheckpointError)) throw error;
        pastLimit(staged);
        return ending;
      }
    };
    const statusBefore = session.status();
    let result: R;
    this.#active = true;
    try {
      const copy = staged.captured;
      result = invoke(hooks, copy !== null && (copy.ok || copy.overLimit) ? copy.value : args);
    } catch (error) {
      this.#active = false;
      // A call refused before it ran leaves the session readable: no record. One that threw while running ended it.
      if (!session.readable())
        commit({ kind: "thrown", name: errorName(error), status: statusBefore });
      throw error;
    }
    this.#active = false;
    if (result.unadmitted !== undefined) {
      // The session ended: nothing of it can be read, but what the command returned is kept.
      const unadmitted = { kind: "unadmitted", events: eventsOf(result) } as const;
      commit(
        projected(
          (kept) => ({
            ...unadmitted,
            unadmitted: kept(result.unadmitted),
            outcome: result.outcome === undefined ? null : kept(result.outcome),
            randomChoices: result.randomChoices ?? [],
            randomRefusal: result.randomRefusal === undefined ? null : kept(result.randomRefusal),
          }),
          {
            ...unadmitted,
            unadmitted: null,
            outcome: null,
            randomChoices: [],
            randomRefusal: null,
          },
        ),
      );
      return result;
    }
    const pausedAt = session.pausedAt();
    if (pendingBefore !== null && refusedAtPause(kind, result, pendingBefore, pausedAt))
      return result;
    const returned = {
      kind: "returned",
      events: eventsOf(result),
      status: session.status(),
      pausedAt,
    } as const;
    commit(
      projected(
        (kept) => ({
          ...returned,
          outcome: result.outcome === undefined ? null : kept(result.outcome),
          randomChoices: result.randomChoices ?? [],
          randomRefusal: result.randomRefusal === undefined ? null : kept(result.randomRefusal),
        }),
        { ...returned, outcome: null, randomChoices: [], randomRefusal: null },
      ),
    );
    return result;
  }

  /** The recording as plain data, its live end saved from `session` now. */
  read(session: RecordedSession): GeneratedRecording {
    const log = this.#log;
    let end = log.frozen?.end ?? null;
    let reason = log.problem;
    if (log.frozen === null) {
      const at = boundaryOf(session);
      if ("anchor" in at) end = at.anchor.save;
      else reason ??= `The current state cannot be saved: ${at.failed}`;
    }
    const invocations: RecordedInvocation[] = [];
    for (let node = log.last; node !== null; node = node.previous)
      invocations.push(node.invocation);
    invocations.reverse();
    const endsBy = log.frozen?.cause ?? "live";
    return {
      epoch: this.#epoch,
      anchor: log.anchor,
      invocations,
      calls: log.calls,
      endsBy,
      end,
      complete: reason === null && (end !== null || endsBy === "thrown"),
      reason,
    };
  }

  /** Whether keeping a call, a new logical one or not, charged `charge` code units passes a limit. */
  #overflows(log: Log, newCall: boolean, charge: number): boolean {
    return (
      (newCall && log.calls + 1 > this.#limits.calls) ||
      log.codeUnits + charge > this.#limits.codeUnits
    );
  }

  /**
   * Goes on from a call the recording cannot keep, by its ending (#3040 comment 55774, its table). A throw or a form not
   * admitted leaves no state to read, and an input it could not copy no exact record: each freezes it incomplete after
   * `log`. Otherwise it starts again, empty, at the save after the call, frozen there, incomplete, for a failure.
   */
  #cannotKeep(log: Log, staged: Staged): void {
    const { result, session } = staged;
    const freeze = (cause: Exclude<RecordingEnd, "live">, reason: string) => {
      this.#log = {
        ...log,
        frozen: { cause, end: null },
        problem: log.problem ?? staged.problem ?? reason,
      };
    };
    if (result.kind === "thrown")
      return freeze("thrown", "The invocation that threw was larger than the recording keeps.");
    if (result.kind === "unadmitted")
      return freeze(
        "unavailable",
        "An invocation larger than the recording keeps reached a form this runtime does not admit yet.",
      );
    const failed = result.status === "failed";
    if (staged.problem !== null) return freeze(failed ? "failed" : "skipped", staged.problem);
    const at = boundaryOf(session);
    if (!("anchor" in at))
      return freeze(
        failed ? "failed" : "skipped",
        `The state after a call larger than the recording keeps cannot be saved: ${at.failed}`,
      );
    this.#log = failed
      ? {
          ...emptyLog(at.anchor),
          frozen: { cause: "failed", end: at.anchor.save },
          problem: "The invocation that failed was larger than the recording keeps.",
        }
      : emptyLog(at.anchor);
  }

  /**
   * Commits an invocation over `log`, the recording as it stood before it ran (#3040 comment 55774): appended where it
   * fits; else kept as the first record at the save staged before it, where it fits an empty recording; else not kept,
   * and the recording goes on by the call's ending (`#cannotKeep`).
   */
  #commit(log: Log, staged: Staged): void {
    const { kind, captured, input, admission, control, result } = staged;
    if (!captured.ok && !captured.overLimit) {
      const at = staged.boundary();
      this.#log = {
        ...log,
        frozen: { cause: "skipped", end: at !== null && "anchor" in at ? at.anchor.save : null },
        problem: log.problem ?? "A call's arguments could not be copied exactly.",
      };
      return;
    }
    if (!captured.ok || staged.overLimit) return this.#cannotKeep(log, staged);
    const kept = {
      kind,
      input: kind === "completeAction" ? input : null,
      admission,
      control,
      result,
    };
    const charge = chargeOf(captured.json, kept, this.#limits.codeUnits);
    if (charge === null) return this.#cannotKeep(log, staged);
    const owned = ownedBy(log, kind, staged.pendingBefore);
    let base = log;
    let newCall = !owned;
    if (this.#overflows(log, newCall, charge)) {
      const at = staged.boundary();
      if (at === null || !("anchor" in at)) return this.#cannotKeep(log, staged);
      // The invocation starts the recording again, at the state before it; a resolution then is a call of its own.
      base = emptyLog(at.anchor);
      newCall = true;
    }
    const call = newCall ? base.calls + 1 : base.owner!.call;
    // EVIDENCE: invariant: `json` is the canonical JSON of the captured argument list.
    const args = JSON.parse(captured.json) as unknown[];
    const invocation: RecordedInvocation = {
      seq: base.seq + 1,
      call,
      kind,
      args,
      input: kept.input,
      admission,
      control,
      result,
    };
    const pausedAt = result.kind === "returned" ? result.pausedAt : null;
    // A call that pauses owns its draw; one that leaves an earlier pause standing (the form's switch) leaves its owner.
    const owner =
      pausedAt === null
        ? null
        : pausedAt === staged.pendingBefore && newCall
          ? base.owner
          : { draw: pausedAt, call };
    const next: Log = {
      ...base,
      last: { invocation, previous: base.last },
      seq: base.seq + 1,
      calls: base.calls + (newCall ? 1 : 0),
      codeUnits: base.codeUnits + charge,
      owner,
      problem: base.problem ?? staged.problem,
    };
    this.#log = { ...next, ...frozenAfter(next, result, staged.session, staged.problem) };
  }
}

const PASS: CallHooks = {
  admission: (store) => store,
  control: (control) => control,
  admitted: () => {},
};

/** What a call's hooks record while it runs. */
interface StagedInputs {
  admission: RecordedAdmission | null;
  /** The media store's answers, once the call is given a store (`admission`). */
  readonly queries: AdmissionQuery[];
  /**
   * The control the call ran under, its filter as given until `copyFilter` copies it before the call runs, when the
   * engine reads it: a decision callback that changes it later changes neither.
   */
  control: {
    filter: { readonly given: unknown } | { readonly copied: unknown };
    readonly decides: boolean;
    readonly decisions: RecordedDecision[];
  } | null;
  problem: string | null;
  /** The arguments as copied, and the anchor saved before the call where keeping it could need one. */
  captured: Captured | null;
  boundary: Boundary | null;
  /**
   * A lower bound on what the call keeps, in code units, as recorded so far: its arguments, filter, media questions and
   * decisions (the commit charges them whole); and whether it passed the limit, after which nothing more is recorded.
   */
  units: number;
  overLimit: boolean;
}

/** A part of a call's result past the room the recording has left. */
class PastLimit extends Error {}

/** Marks `staged` past what any recording keeps, and lets go of what was recorded of it. */
function pastLimit(staged: StagedInputs): void {
  staged.overLimit = true;
  staged.queries.length = 0;
  if (staged.control !== null) staged.control.decisions.length = 0;
}

/**
 * Hooks that record into `staged` what the engine was given: the media store's answers and the control's decisions;
 * the control's filter is copied as it is given where `copiesFilter`, and `admitted` stages a resolution the engine
 * admits. Nothing is recorded once the call passes `limit` code units: it cannot be kept.
 */
function recordingHooks(
  staged: StagedInputs,
  copiesFilter: boolean,
  admitted: () => void,
  limit: number,
): CallHooks {
  return {
    admitted,
    admission: (store) => {
      staged.admission = { kind: "present", queries: staged.queries };
      return {
        holds: (reference, mediaKind) => {
          let result: boolean;
          try {
            result = store.holds(reference, mediaKind);
          } catch (error) {
            staged.problem ??= "The media store failed during a recorded call.";
            throw error;
          }
          if (!staged.overLimit) {
            const query = { reference, kind: mediaKind, result };
            const units = jsonLength(query, limit - staged.units);
            if (units === null) pastLimit(staged);
            else {
              staged.units += units;
              staged.queries.push(query);
            }
          }
          return result;
        },
      };
    },
    control: (given) => {
      const decisions: RecordedDecision[] = [];
      staged.control = {
        filter: { given: given.filter },
        decides: given.decide !== undefined,
        decisions,
      };
      if (copiesFilter) copyFilter(staged, limit);
      const decide = given.decide;
      if (decide === undefined) return given;
      return {
        ...given,
        decide: (draw: RandomDrawView) => {
          let answer: ReturnType<typeof decide>;
          try {
            answer = decide(draw);
          } catch (error) {
            staged.problem ??= "The random decision callback failed during a recorded call.";
            throw error;
          }
          // Past what any recording keeps, the engine reads the answer as it would unrecorded.
          if (staged.overLimit) return answer;
          const copied = capture([answer], limit - staged.units - draw.site.length);
          if (!copied.ok && !copied.overLimit)
            staged.problem ??= "A random decision could not be copied exactly.";
          if (!copied.ok && copied.overLimit) {
            pastLimit(staged);
            return answer;
          }
          staged.units += draw.site.length + (copied.ok ? copied.json.length : 0);
          decisions.push({
            drawId: draw.drawId,
            site: draw.site,
            decision: copied.ok ? copied.value[0] : null,
          });
          // EVIDENCE: invariant: the engine reads the copy as it would read the answer, and checks it itself.
          return copied.ok ? (copied.value[0] as typeof answer) : answer;
        },
      };
    },
  };
}

/** How a commit leaves the recording frozen: at a throw, a form not admitted, a failure, or an input it could not copy. */
function frozenAfter(
  next: Log,
  result: RecordedResult,
  session: RecordedSession,
  problem: string | null,
): Pick<Log, "frozen" | "problem"> {
  if (result.kind === "thrown")
    return { frozen: { cause: "thrown", end: null }, problem: next.problem };
  if (result.kind === "unadmitted")
    return {
      frozen: { cause: "unavailable", end: null },
      problem: next.problem ?? "Generated code reached a form this runtime does not admit yet.",
    };
  if (result.status === "failed") {
    const at = boundaryOf(session);
    return "anchor" in at
      ? { frozen: { cause: "failed", end: at.anchor.save }, problem: next.problem }
      : {
          frozen: { cause: "failed", end: null },
          problem: next.problem ?? `The state at the error cannot be saved: ${at.failed}`,
        };
  }
  if (problem !== null) return { frozen: { cause: "skipped", end: null }, problem: next.problem };
  return { frozen: null, problem: next.problem };
}

function emptyLog(anchor: RecordingAnchor | null): Log {
  return {
    anchor,
    last: null,
    seq: 0,
    calls: 0,
    codeUnits: 0,
    owner: null,
    frozen: null,
    problem: null,
  };
}

/** Whether `kind` at draw `pendingBefore` resolves the draw a logical call of `log` owns, and so extends that call. */
function ownedBy(log: Log, kind: RecordedKind, pendingBefore: number | null): boolean {
  return kind === "resumeRandomDraw" && pendingBefore !== null && log.owner?.draw === pendingBefore;
}

/**
 * Copies the filter of the control `staged` saw, before its call runs; one that cannot be copied is a problem, and one
 * past the room `limit` leaves a call that cannot be kept.
 */
function copyFilter(staged: StagedInputs, limit: number): void {
  const seen = staged.control;
  if (seen === null || !("given" in seen.filter)) return;
  const { given } = seen.filter;
  const copied =
    given === undefined || staged.overLimit ? null : capture([given], limit - staged.units);
  if (copied?.ok === true) staged.units += copied.json.length;
  else if (copied?.overLimit === true) pastLimit(staged);
  else if (copied !== null)
    staged.problem ??= "A random control's filter could not be copied exactly.";
  seen.filter = { copied: copied?.ok === true ? copied.value[0] : null };
}

/** The control `staged` saw, as its call keeps it. */
function recordedControl(staged: StagedInputs): RecordedControl | null {
  const seen = staged.control;
  if (seen === null) return null;
  if ("given" in seen.filter)
    staged.problem ??= "A random control's filter was not copied before its call ran.";
  return {
    filter: "copied" in seen.filter ? seen.filter.copied : null,
    decides: seen.decides,
    decisions: seen.decisions,
  };
}

/** `session`'s boundary, or why it cannot be had. */
function boundaryOf(session: RecordedSession): Boundary {
  try {
    return { anchor: session.boundary() };
  } catch (error) {
    return { failed: error instanceof Error ? error.message : String(error) };
  }
}

/**
 * `args` captured once, as the engine's own capture reads outside data; the log keeps their canonical JSON, written
 * only once measured within `limit` code units.
 */
function capture(args: readonly unknown[], limit: number): Captured {
  let value: readonly unknown[];
  try {
    const captured = captureExternalData(args);
    if (!captured.ok || !Array.isArray(captured.value)) return { ok: false, overLimit: false };
    value = captured.value;
  } catch {
    return { ok: false, overLimit: false };
  }
  if (jsonLength(value, limit) === null) return { ok: false, overLimit: true, value };
  try {
    return { ok: true, value, json: serializeValidatedRuntimeJson(value) };
  } catch (error) {
    if (error instanceof CheckpointError && error.info.code === "TSK004")
      return { ok: false, overLimit: true, value };
    return { ok: false, overLimit: false };
  }
}

/**
 * What an invocation keeps for its replay, in code units: its arguments' `json` and the rest beside them, measured
 * without writing it; `null` past `limit`.
 */
function chargeOf(
  json: string,
  kept: Omit<RecordedInvocation, "seq" | "call" | "args">,
  limit: number,
): number | null {
  const rest = jsonLength(kept, limit - json.length);
  return rest === null ? null : json.length + rest;
}

/**
 * The length of the JSON `JSON.stringify` writes for plain data `value`, counted without writing it; `null` once it
 * passes `limit`, so no more than `limit` of it is read.
 */
function jsonLength(value: unknown, limit: number): number | null {
  let length = 0;
  const pending: unknown[] = [value];
  while (pending.length > 0) {
    const current = pending.pop();
    if (typeof current === "string") length += textLength(current, limit - length);
    else if (typeof current === "number")
      length += Number.isFinite(current) ? String(current).length : 4;
    else if (typeof current === "boolean") length += current ? 4 : 5;
    else if (current === null || typeof current !== "object") length += 4;
    else if (Array.isArray(current)) {
      length += 2;
      for (let i = 0; i < current.length && length <= limit; i++) {
        if (i > 0) length++;
        pending.push(current[i]);
      }
    } else {
      length += 2;
      let entries = 0;
      for (const key in current) {
        if (length > limit) break;
        // EVIDENCE: `current` is a non-array object: plain data whose own keys are read as JSON reads them.
        const entry = (current as Record<string, unknown>)[key];
        if (!Object.hasOwn(current, key) || entry === undefined || typeof entry === "function")
          continue;
        length += (entries++ > 0 ? 1 : 0) + textLength(key, limit - length) + 1;
        pending.push(entry);
      }
    }
    if (length > limit) return null;
  }
  return length;
}

/** The length of `text` as a JSON string, read no further than past `room`. */
function textLength(text: string, room: number): number {
  let length = 2;
  if (text.length + length > room) return text.length + length;
  for (let i = 0; i < text.length && length <= room; i++) {
    const code = text.charCodeAt(i);
    if (code === 0x22 || code === 0x5c || (code >= 0x08 && code <= 0x0d && code !== 0x0b))
      length += 2;
    else if (code < 0x20) length += 6;
    else if (code >= 0xd800 && code <= 0xdbff && (text.charCodeAt(i + 1) & 0xfc00) === 0xdc00) {
      length += 2;
      i++;
    } else if (code >= 0xd800 && code <= 0xdfff) length += 6;
    else length += 1;
  }
  return length;
}

/** Plain data the engine returned, as the log keeps it. */
function plain(value: unknown): PlainData {
  const data: PlainData = JSON.parse(serializeValidatedRuntimeJson(value));
  return data;
}

function eventsOf(result: CallResult): RecordedEvents {
  return { first: result.events[0]?.sequence ?? null, count: result.events.length };
}

/**
 * Whether the engine refused a call made while draw `paused` was pending: a resolution it did not take, or any other
 * call that left the session where it stood (`randomDrawPending`, an outcome checked before the pause, as
 * `updateInteraction`'s `invalidPayload`, or a drive that ran nothing).
 */
function refusedAtPause(
  kind: RecordedKind,
  result: CallResult,
  paused: number,
  pausedAt: number | null,
): boolean {
  const outcome = result.outcome?.kind;
  if (kind === "resumeRandomDraw") return outcome !== undefined && RESOLUTION_REFUSALS.has(outcome);
  return result.events.length === 0 && pausedAt === paused;
}

const errorName = (error: unknown): string => (error instanceof Error ? error.name : "Error");
