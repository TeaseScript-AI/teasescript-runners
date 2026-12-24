import { createHash } from "node:crypto";

import type { PermanentButtonProjection } from "../../../src/runtime/background/permanent-buttons.js";
import type { GeneratedSessionView } from "../../../src/runtime/chain/host-operations.js";
import type { GeneratedRuntimeSession } from "../../../src/runtime/chain/session.js";
import type { InterpreterEvent } from "../../../src/runtime/events.js";
import type { PlayHost } from "./fixtures.js";
import type { MediaProgressReport } from "./generated-side.js";
import { chooseDueSample } from "./sample-time.js";

/**
 * A press the play makes at its first decision once scene time reaches `atMs`, whatever the session's state, or with
 * `stopped` at the first such decision where the session cannot run.
 */
export interface ScheduledPress {
  readonly atMs: number;
  readonly buttonId: number;
  readonly stopped?: true;
}

/** Which option or outcome the play takes where it has a choice. */
export type PlayPolicy = "first" | "last" | { readonly seed: number };

/**
 * When the play observes time: at each deadline it answers (`"deadlines"`), or as a host's wall clock does, at ticks
 * advancing by `ticksMs` in turn whatever is due (`{ ticksMs }`): first before the first run, then whenever the session
 * waits, and once more after it ended. Which of `WallObservation`'s kinds a play's ticks made is added to `seen`.
 * `"due"` is `"deadlines"` with the next due moment observed before an answer (`Play`).
 */
export type PlayClock =
  | "deadlines"
  | "due"
  | { readonly ticksMs: readonly number[]; readonly seen?: Set<WallObservation> };

/**
 * What a wall clock's tick met on the session: a fresh session, a wait it did not reach (nothing settled), a wait it
 * passed so that the run after it starts behind the observed time, or an ended session.
 */
export type WallObservation =
  "before the first run" | "between deadlines" | "ahead of a run" | "after the end";

/** How a play ended: the session halted or failed, a bound was reached, or an action the play does not answer. */
export type PlayEnding = "halted" | "failed" | "bound" | `unanswered: ${string}`;

/** One host operation. */
export type HostOperation =
  | { readonly kind: "run" }
  | {
      readonly kind: "observeTime";
      readonly nowMs: number;
      readonly reports: readonly MediaProgressReport[];
      /** The foreground wait it answers, or `null`; the sides are not given it. */
      readonly answers: number | null;
    }
  | { readonly kind: "completeAction"; readonly request: Readonly<Record<string, unknown>> }
  | { readonly kind: "updateInteraction"; readonly request: Readonly<Record<string, unknown>> }
  | { readonly kind: "reportMediaLoad"; readonly mediaId: number; readonly report: unknown }
  | { readonly kind: "pressPermanentButton"; readonly buttonId: number };

/** A press the play is to make, again once if `executionPending` refused it. */
interface ButtonPress {
  readonly buttonId: number;
  retried: boolean;
}

const LOADED_DURATION_MS = 10_000;
const TEXT = "test";
const TEMPORAL = { date: "2026-07-13", time: "09:30", datetime: "2026-07-13T09:30" } as const;

/** What the play reads of the generated session it decides from. */
export interface PlayedSession extends Pick<
  GeneratedRuntimeSession,
  "mediaPlaybackProjection" | "permanentButtonProjection"
> {
  view(): PlayView;
}

/** The fields of a session's view the play reads. */
export type PlayView = Pick<
  GeneratedSessionView,
  | "status"
  | "runnable"
  | "currentSessionTimeMs"
  | "observedSessionTimeMs"
  | "foregroundAction"
  | "backgroundActions"
  | "suspendedAction"
  | "suspendedAtMs"
  | "randomDraw"
>;

/** A foreground action as the generated view gives it, and an interaction among them. */
type ForegroundAction = NonNullable<PlayView["foregroundAction"]>;
type InteractionAction = Extract<ForegroundAction, { readonly kind: "interaction" }>;

/**
 * The deterministic schedule of a play, decided from the generated session it is given (`playGenerated`). Each step
 * drains runnable work first, then reports media loads, then may press a permanent button, then under `"due"` may
 * observe the next due moment, then answers the foreground action. Time never passes the scene-time bound.
 */
export class Play {
  readonly #session: PlayedSession;
  readonly #host: PlayHost;
  readonly #policy: PlayPolicy;
  readonly #answersBound: number;
  readonly #sceneTimeBoundMs: number;
  #random: number;
  #answers = 0;
  /** The scene time at which the play first saw each media segment playing: progress counts from there. */
  readonly #segmentStarts = new Map<string, number>();
  readonly #loadsReported = new Set<number>();
  /** Form edits still to make, for the form action they belong to. */
  #edits: {
    readonly actionId: number;
    readonly requests: Array<Readonly<Record<string, unknown>>>;
  } | null = null;
  #waits = 0;
  #lastForeground: number | null = null;
  #press: ButtonPress | null = null;
  /** The presses the play is given to make, each once scene time reaches its `atMs`; the next one's index. */
  readonly #presses: readonly ScheduledPress[];
  #pressed = 0;
  /**
   * Given `"shown"`, at each stop it presses each idle button it has not pressed (an outcome other than
   * `executionPending`), except one its own block led to (`again`), one of a block it pressed `pressesPerBlock` times
   * (`limited`), and one whose press it gave up since its last accepted answer or time observation.
   */
  readonly #pressShown: boolean;
  readonly #pressedIds = new Set<number>();
  readonly #again = new Set<number>();
  readonly #pressesPerBlock: number;
  readonly #blockPresses = new Map<number, number>();
  readonly #limited = new Set<number>();
  /** Each button's block; for a button a block's run may have shown, the blocks that led to it. */
  readonly #blocks = new Map<number, number>();
  readonly #causes = new Map<number, ReadonlySet<number>>();
  /** The buttons whose blocks may have run since the last stop (busy there, or pressed since); the highest ID seen. */
  readonly #running = new Set<number>();
  #seenId = 0;
  readonly #givenUp = new Set<number>();
  /** Whether the last operation was a press of `#presses`. */
  #scheduled = false;
  /** An input refused with `executionPending`, kept across the runs that drain work until an answer is accepted. */
  #pending: HostOperation | null = null;
  #lastObserved: { readonly nowMs: number; readonly answers: number | null } | null = null;
  readonly #clock: PlayClock;
  /** A wall clock's last tick, and how many ticks it made. */
  #wallMs = 0;
  #ticks = 0;
  #observedEnd = false;
  /** The status the session had when the play chose its last observation. */
  #observedFrom: string | null = null;
  /**
   * Under `"due"`: the answers at its last due observation, whether the last operation was one, how many it made, and
   * the answers at its last count of unresolved windows and how many it counted.
   */
  #dueAtAnswers = -1;
  #dueMade = false;
  readonly #dueSamples: number[] = [];
  #unresolvedAtAnswers = -1;
  #unresolved = 0;

  public constructor(
    session: PlayedSession,
    host: PlayHost,
    policy: PlayPolicy,
    /** Without `pressesPerBlock`, a pressing play has no budget per block; the own-block rule still holds. */
    end: {
      readonly answers: number;
      readonly sceneTimeMs: number;
      readonly pressesPerBlock?: number;
    },
    clock: PlayClock = "deadlines",
    presses: readonly ScheduledPress[] | "shown" = [],
  ) {
    this.#session = session;
    this.#pressShown = presses === "shown";
    this.#presses = presses === "shown" ? [] : presses;
    this.#clock = clock;
    this.#host = host;
    this.#policy = policy;
    this.#answersBound = end.answers;
    this.#sceneTimeBoundMs = end.sceneTimeMs;
    this.#pressesPerBlock = end.pressesPerBlock ?? Infinity;
    this.#random = typeof policy === "object" ? policy.seed >>> 0 || 1 : 1;
  }

  /** The first operation: a run, or a wall clock's first tick, ahead of the fresh session's scene time. */
  public first(): HostOperation {
    if (typeof this.#clock === "string") return { kind: "run" };
    const first = this.#observe(0, null);
    return typeof first === "string" ? { kind: "run" } : first;
  }

  /** How many foreground actions have completed: the session's `actionCompleted` events of foreground kinds. */
  public get answers(): number {
    return this.#answers;
  }

  /** How many buttons a play pressing what is shown left unpressed because their own block led to them. */
  public get again(): number {
    return this.#again.size;
  }

  /** How many buttons a play pressing what is shown left unpressed because their block had its `pressesPerBlock`. */
  public get limited(): number {
    return this.#limited.size;
  }

  /** Under `"due"`: how many of its due observations were accepted. */
  public get dueObservations(): number {
    return this.#dueSamples.length;
  }

  /** Under `"due"`: the times of its accepted due observations, in order. */
  public get dueSamples(): readonly number[] {
    return this.#dueSamples;
  }

  /** Under `"due"`: how many block-producing works the sample rule left without a sample (unresolved windows). */
  public get dueUnresolved(): number {
    return this.#unresolved;
  }

  /**
   * The next operation after `done`, whose outcome the session gave, or how the play ends. An outcome that refuses an
   * answer ends the play as unanswered, except `executionPending`, after which runnable work drains and the answer is
   * decided again; the same input refused that way again, with only draining runs between, ends the play.
   */
  public next(
    done: HostOperation,
    outcome: unknown,
    events: readonly InterpreterEvent[],
  ): HostOperation | PlayEnding {
    const kind = outcomeKind(outcome);
    if (this.#dueMade && kind === "observed" && done.kind === "observeTime")
      this.#dueSamples.push(done.nowMs);
    this.#dueMade = false;
    // Every operation may settle foreground actions: an answer, a time observation, a load report, or a run whose
    // catch-up ends a wait.
    const completed = events.filter(completesForegroundAction).length;
    this.#answers += completed;
    if (done.kind === "observeTime") this.#seeWallObservation(completed);
    if (this.#scheduled) {
      // A given press is made once, whatever its outcome.
      this.#scheduled = false;
      this.#pressed += 1;
      return this.#decide();
    }
    if (kind === "executionPending" && done.kind === "pressPermanentButton") {
      // A press refused for pending work (a block to run, or scene time behind the observed time) is made again once
      // after the work drains, then given up; a pressing play's, until its next accepted answer or time observation.
      if (this.#press === null || this.#press.retried) {
        this.#press = null;
        if (this.#pressShown) this.#givenUp.add(done.buttonId);
      } else this.#press.retried = true;
    } else if (kind === "executionPending") {
      if (this.#pending !== null && sameOperation(this.#pending, done))
        return `unanswered: ${operationLabel(done)}`;
      this.#pending = done;
    } else {
      if (done.kind !== "run") this.#pending = null;
      const refused = this.#accept(done, kind);
      if (refused !== null) return refused;
    }
    return this.#decide();
  }

  /** Takes an accepted operation's effect on the schedule; an answer refused another way ends the play. */
  #accept(done: HostOperation, kind: string | null): PlayEnding | null {
    switch (done.kind) {
      case "completeAction":
        if (kind !== "completed") return `unanswered: ${operationLabel(done)}`;
        this.#givenUp.clear();
        return null;
      case "updateInteraction":
        if (kind !== "updated" && kind !== "unchanged") return "unanswered: form";
        this.#edits?.requests.shift();
        return null;
      case "observeTime":
        if (kind !== "observed") return "unanswered: time";
        this.#lastObserved = { nowMs: done.nowMs, answers: done.answers };
        this.#givenUp.clear();
        return null;
      case "reportMediaLoad":
        this.#loadsReported.add(done.mediaId);
        return null;
      case "pressPermanentButton":
        this.#press = null;
        if (!this.#pressShown) return null;
        this.#pressedIds.add(done.buttonId);
        if (kind === "pressed") {
          this.#running.add(done.buttonId);
          const block = this.#blocks.get(done.buttonId);
          if (block !== undefined)
            this.#blockPresses.set(block, (this.#blockPresses.get(block) ?? 0) + 1);
        }
        return null;
      case "run":
        return null;
    }
  }

  #decide(): HostOperation | PlayEnding {
    const view = this.#session.view();
    const scheduled = this.#presses[this.#pressed];
    if (
      scheduled !== undefined &&
      view.currentSessionTimeMs >= scheduled.atMs &&
      (scheduled.stopped !== true || !view.runnable)
    ) {
      this.#scheduled = true;
      return { kind: "pressPermanentButton", buttonId: scheduled.buttonId };
    }
    if (view.status === "halted" || view.status === "failed") {
      if (typeof this.#clock === "string" || this.#observedEnd) return view.status;
      this.#observedEnd = true;
      const after = this.#observe(0, null);
      return typeof after === "string" ? view.status : after;
    }
    if (view.runnable) return { kind: "run" };
    const now = view.currentSessionTimeMs;
    if (this.#answers >= this.#answersBound || now >= this.#sceneTimeBoundMs) return "bound";
    const media = this.#session.mediaPlaybackProjection();
    for (const item of media) {
      if (item.state === "running" && item.loaded) {
        const key = `${item.mediaId}/${item.segment}`;
        if (!this.#segmentStarts.has(key)) this.#segmentStarts.set(key, now);
      }
      if (!item.loaded && !this.#loadsReported.has(item.mediaId))
        return {
          kind: "reportMediaLoad",
          mediaId: item.mediaId,
          report: { kind: "loaded", durationMs: LOADED_DURATION_MS },
        };
    }
    const action = view.foregroundAction;
    if (action !== null && action.actionId !== this.#lastForeground) {
      this.#lastForeground = action.actionId;
      this.#waits += 1;
      if (typeof this.#policy === "object" && this.#waits % 3 === 0 && !this.#pressShown) {
        const button = this.#session.permanentButtonProjection().find((shown) => !shown.busy);
        if (button !== undefined) this.#press = { buttonId: button.buttonId, retried: false };
      }
    }
    if (this.#press !== null) {
      const buttonId = this.#press.buttonId;
      if (
        this.#session
          .permanentButtonProjection()
          .some((shown) => shown.buttonId === buttonId && !shown.busy)
      )
        return { kind: "pressPermanentButton", buttonId };
      this.#press = null;
    }
    if (this.#pressShown) {
      this.#press = this.#shownPress(view, this.#session.permanentButtonProjection());
      if (this.#press !== null)
        return { kind: "pressPermanentButton", buttonId: this.#press.buttonId };
    }
    if (action === null)
      return this.#observe(this.#nextTimerDeadline() ?? this.#sceneTimeBoundMs, null);
    return this.#dueFirst(view, action) ?? this.#answer(action);
  }

  /**
   * Under `"due"`, before it answers an action time does not settle, at most once since the last answer: an observation
   * that reaches the first block the runtime's read names (`runtimeBlockWork`), at the sample `chooseDueSample` chooses;
   * none while a random draw is pending. A choice the runtime's checks of the sample refuse throws. Otherwise `null`.
   */
  #dueFirst(view: PlayView, action: ForegroundAction): HostOperation | PlayEnding | null {
    if (this.#clock !== "due" || this.#dueAtAnswers === this.#answers) return null;
    if (!answeredByCompletion(action)) return null;
    const { operation, unresolved } = chooseDueSample(view, this.#sceneTimeBoundMs);
    if (unresolved > 0 && this.#unresolvedAtAnswers !== this.#answers) {
      this.#unresolvedAtAnswers = this.#answers;
      this.#unresolved += unresolved;
    }
    if (operation === null) return null;
    this.#dueAtAnswers = this.#answers;
    this.#dueMade = true;
    return { kind: "observeTime", ...operation, answers: null };
  }

  /** The first of `buttons` a pressing play presses now, or `null`; it notes first what led to the new buttons. */
  #shownPress(view: PlayView, buttons: readonly PermanentButtonProjection[]): ButtonPress | null {
    for (const action of view.backgroundActions)
      if (action.kind === "permanentButton")
        this.#blocks.set(action.button.buttonId, action.button.handlerFunctionId);
    // A button new since the last stop was shown by the blocks that may have run, or by what led to them.
    const causing = new Set<number>();
    for (const ran of this.#running) {
      for (const cause of this.#causes.get(ran) ?? []) causing.add(cause);
      causing.add(this.#blocks.get(ran)!);
    }
    this.#running.clear();
    for (const { buttonId, busy } of buttons) {
      if (buttonId > this.#seenId) {
        if (causing.size > 0) this.#causes.set(buttonId, causing);
        this.#seenId = buttonId;
      }
      if (busy) this.#running.add(buttonId);
    }
    for (const { buttonId, busy } of buttons) {
      if (busy || this.#pressedIds.has(buttonId) || this.#givenUp.has(buttonId)) continue;
      const block = this.#blocks.get(buttonId)!;
      if (this.#causes.get(buttonId)?.has(block)) this.#again.add(buttonId);
      else if ((this.#blockPresses.get(block) ?? 0) >= this.#pressesPerBlock)
        this.#limited.add(buttonId);
      else return { buttonId, retried: false };
    }
    return null;
  }

  #answer(action: ForegroundAction): HostOperation | PlayEnding {
    const complete = (payload: Readonly<Record<string, unknown>>): HostOperation => ({
      kind: "completeAction",
      request: { actionId: action.actionId, actionKind: action.kind, payload },
    });
    switch (action.kind) {
      case "delay":
      case "chatPacingGate":
        return this.#observe(action.deadlineMs, action.actionId);
      case "mediaPlayback":
        return this.#observe(this.#mediaEnd(action.mediaId), action.actionId);
      case "interaction":
        return this.#interaction(action);
      case "storageWrite":
        return complete({ kind: this.#pick(["stored", "failed"]) });
      case "capture":
        return complete(
          this.#pick(["captured", "unavailable"]) === "captured"
            ? {
                kind: "captured",
                media: { kind: "image", reference: this.#host.freshReference("photo") },
              }
            : { kind: "unavailable", reason: "denied" },
        );
      case "fileStore":
        return complete(
          action.operation === "store"
            ? {
                kind: "stored",
                references: action.files.map(() => this.#host.freshReference("file")),
              }
            : action.operation === "read"
              ? { kind: "read", files: action.references.map((name) => this.#host.fileBytes(name)) }
              : {
                  kind: "hashed",
                  hashes: action.references.map((name) => this.#host.fileHash(name)),
                },
        );
      case "lock": {
        const payload = this.#host.lockAnswer(action);
        return payload === null ? "unanswered: lock" : complete(payload);
      }
    }
  }

  #interaction(action: InteractionAction): HostOperation {
    const base = {
      actionId: action.actionId,
      actionKind: "interaction",
      interactionKind: action.interactionKind,
    };
    const complete = (payload: Readonly<Record<string, unknown>>): HostOperation => ({
      kind: "completeAction",
      request: { ...base, payload },
    });
    const ui = action.ui;
    switch (ui.kind) {
      case "form": {
        if (this.#edits?.actionId !== action.actionId)
          this.#edits = { actionId: action.actionId, requests: this.#formEdits(ui.fields) };
        const update = this.#edits.requests[0];
        return update === undefined
          ? complete({ kind: "submit" })
          : { kind: "updateInteraction", request: { ...base, update } };
      }
      case "choice":
        return complete({ kind: "selectedOption", optionIndex: this.#index(ui.options.length) });
      case "text":
        return complete({ kind: "submittedText", submittedText: TEXT });
      case "number":
        return complete({ kind: "submittedText", submittedText: "1" });
      case "temporal":
        return complete({ kind: "submittedText", submittedText: TEMPORAL[ui.temporalKind] });
      case "image":
        return complete({ kind: "image", reference: this.#host.freshReference("image") });
      default:
        break;
    }
    switch (action.interactionKind) {
      case "password":
        return complete({ kind: "submittedPassword", hash: sha256(TEXT) });
      case "url":
        return complete({ kind: "opened" });
      case "export":
        return complete({ kind: "close" });
      case "import":
        return complete(this.#index(2) === 0 ? { kind: "import", text: TEXT } : { kind: "cancel" });
      default:
        // A button or a popup.
        return complete({ kind: "activate" });
    }
  }

  /** Every field of a form given a value: an option selected, or a typed value edited, drafted and committed. */
  #formEdits(
    fields: Extract<InteractionAction["ui"], { kind: "form" }>["fields"],
  ): Array<Readonly<Record<string, unknown>>> {
    const edits: Array<Readonly<Record<string, unknown>>> = [];
    for (const field of fields) {
      const fieldId = field.id;
      if (field.kind === "boolean" || field.kind === "cycle") {
        edits.push({
          kind: "select",
          fieldId,
          optionIndex: this.#index(field.options?.length ?? 2),
        });
        continue;
      }
      const text =
        field.kind === "text"
          ? TEXT
          : field.kind === "integer" || field.kind === "number"
            ? String(numberWithin(field.min, field.max, field.kind === "integer"))
            : TEMPORAL[field.kind];
      edits.push(
        { kind: "edit", fieldId },
        { kind: "draft", fieldId, text },
        { kind: "commit", fieldId },
      );
    }
    return edits;
  }

  /**
   * A time observation at `atMs`, or a wall clock's next tick, never past the bound, with progress for every running, loaded medium's current
   * segment, counted from where the play first saw that segment playing. A time the same wait was already observed at
   * goes to the bound instead; observed there again, time no longer moves the play, which ends unanswered.
   */
  #observe(atMs: number, answers: number | null): HostOperation | PlayEnding {
    let nowMs = Math.min(
      typeof this.#clock === "string" ? atMs : this.#tick(),
      this.#sceneTimeBoundMs,
    );
    const last = this.#lastObserved;
    if (last !== null && last.answers === answers && nowMs <= last.nowMs) {
      if (last.nowMs >= this.#sceneTimeBoundMs) return "unanswered: time";
      nowMs = this.#sceneTimeBoundMs;
    }
    const reports: MediaProgressReport[] = [];
    for (const item of this.#session.mediaPlaybackProjection()) {
      const start = this.#segmentStarts.get(`${item.mediaId}/${item.segment}`);
      if (item.state !== "running" || !item.loaded || start === undefined) continue;
      const progressMs = Math.min(Math.max(0, nowMs - start), item.terminalProgressMs ?? Infinity);
      reports.push({ mediaId: item.mediaId, segment: item.segment, progressMs });
    }
    return { kind: "observeTime", nowMs, reports, answers };
  }

  /** Adds what a wall clock's tick met to its `seen`. */
  #seeWallObservation(completed: number): void {
    if (typeof this.#clock === "string" || this.#clock.seen === undefined) return;
    const seen = this.#clock.seen;
    const view = this.#session.view();
    if (this.#observedFrom === "ready") seen.add("before the first run");
    else if (this.#observedFrom === "halted" || this.#observedFrom === "failed")
      seen.add("after the end");
    else if (completed === 0) seen.add("between deadlines");
    else if (view.runnable && view.currentSessionTimeMs < view.observedSessionTimeMs)
      seen.add("ahead of a run");
  }

  /** A wall clock's next tick. */
  #tick(): number {
    if (typeof this.#clock === "string")
      throw new Error("A play observing deadlines has no wall clock.");
    const ticks = this.#clock.ticksMs;
    this.#observedFrom = this.#session.view().status;
    this.#wallMs += ticks[this.#ticks % ticks.length]!;
    this.#ticks += 1;
    return this.#wallMs;
  }

  /**
   * When a media wait can end: its segment's end if it runs and that end is known; otherwise (an endless medium, or one
   * paused, which progress does not move) the earliest timer deadline, else the bound.
   */
  #mediaEnd(mediaId: number): number {
    const item = this.#session.mediaPlaybackProjection().find((shown) => shown.mediaId === mediaId);
    const start =
      item === undefined ? undefined : this.#segmentStarts.get(`${mediaId}/${item.segment}`);
    if (item?.state === "running" && item.terminalProgressMs !== null && start !== undefined)
      return start + item.terminalProgressMs;
    return this.#nextTimerDeadline() ?? this.#sceneTimeBoundMs;
  }

  #nextTimerDeadline(): number | null {
    let earliest: number | null = null;
    for (const action of this.#session.view().backgroundActions) {
      if (action.kind !== "timer" || action.timer.state !== "running") continue;
      const deadline = action.timer.deadlineMs;
      if (deadline !== null && (earliest === null || deadline < earliest)) earliest = deadline;
    }
    return earliest;
  }

  #pick<T>(choices: readonly [T, T]): T {
    return choices[this.#index(2)]!;
  }

  /** The option the policy takes of `count`: the first, the last, or a draw of the seeded generator (xorshift32). */
  #index(count: number): number {
    if (this.#policy === "first") return 0;
    if (this.#policy === "last") return count - 1;
    let x = this.#random;
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    this.#random = x >>> 0;
    return this.#random % count;
  }
}

function numberWithin(min: number | null, max: number | null, integer: boolean): number {
  const low = min === null ? null : integer ? Math.ceil(min) : min;
  const high = max === null ? null : integer ? Math.floor(max) : max;
  if (low !== null && low > 1) return low;
  if (high !== null && high < 1) return high;
  return 1;
}

function sha256(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

/**
 * Whether `event` completes a foreground action, which the play counts as an answer. A timer, medium or button settling
 * is not one; a kind added later fails to compile here until it is classified.
 */
export function completesForegroundAction(event: InterpreterEvent): boolean {
  if (event.kind !== "actionCompleted") return false;
  const kind = event.settlement.actionKind;
  switch (kind) {
    case "delay":
    case "interaction":
    case "chatPacingGate":
    case "mediaPlayback":
    case "storageWrite":
    case "capture":
    case "fileStore":
    case "lock":
      return true;
    case "timer":
    case "media":
    case "permanentButton":
      return false;
    default: {
      const unhandled: never = kind;
      throw new Error("A settled action has no classification.", { cause: unhandled });
    }
  }
}

/**
 * Whether the play answers `action` by completing it, not by observing time; a kind added later fails to compile here
 * until it is classified.
 */
function answeredByCompletion(action: ForegroundAction): boolean {
  const kind = action.kind;
  switch (kind) {
    case "interaction":
    case "storageWrite":
    case "capture":
    case "fileStore":
    case "lock":
      return true;
    case "delay":
    case "chatPacingGate":
    case "mediaPlayback":
      return false;
    default: {
      const unhandled: never = kind;
      throw new Error("A foreground action has no classification.", { cause: unhandled });
    }
  }
}

export function outcomeKind(outcome: unknown): string | null {
  return typeof outcome === "object" &&
    outcome !== null &&
    "kind" in outcome &&
    typeof outcome.kind === "string"
    ? outcome.kind
    : null;
}

function operationLabel(operation: HostOperation): string {
  if (operation.kind !== "completeAction") return operation.kind;
  const request = operation.request;
  return typeof request.interactionKind === "string"
    ? request.interactionKind
    : String(request.actionKind);
}

function sameOperation(left: HostOperation, right: HostOperation): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}
