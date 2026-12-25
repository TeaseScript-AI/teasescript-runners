import {
  computed,
  ref,
  shallowReactive,
  shallowRef,
  watch,
  type InjectionKey,
  type Ref,
  type ShallowRef,
} from "vue";
import { tryOnScopeDispose, useEventListener } from "@vueuse/core";
import type { MediaProgressReport, TimeObservationOutcome } from "../../../../src/index.js";
import type { ClockTicket } from "../../../runtime/clock-ticket.js";
import { BridgeRequestError } from "../../../engine-bridge/client.js";
import { carriesObservation } from "../../../engine-bridge/observed-ops.js";
import type { SessionOp } from "../../../engine-bridge/op-catalogue.js";
import {
  type AnsweringSection,
  bridgeOf,
  endsQuietly,
  refusalCode,
  type SessionSection,
  type SessionRequestOptions,
} from "../../../runtime/player-bridge.js";
import {
  nextPlayerRuntimeCatchUpStepMs,
  nextPlayerRuntimeMediaEventMs,
  pendingPlayerRuntimeStorageWrite,
  playerRuntimeDeadlines,
  playerRuntimeTimers,
  type PlayerSession,
} from "../../../runtime/runtime-view.js";

const DISPLAY_REFRESH_MS = 250;
// A periodic sample is due this much before its period after the last one, so that a frame that comes a fraction of a
// millisecond early is not skipped (#7278); `periodicGapMs` keeps the due this far from a frame on either side too.
const FRAME_SLACK_MS = 1;
// The frames' interval the clock assumes (60 Hz), to tell from the last frame it ran which frame a sample is due at; at
// a higher rate it wakes for a frame of this lattice, which may not be a step's own (#7537).
const FRAME_MS = 1000 / 60;
// The frame count to a due takes a frame up to this much before it for the frame at it: float sums of `FRAME_MS`, and
// browsers' frame times, rounded to a tenth of a millisecond, can fall that far short (#7531). A frame that finds
// nothing due asks for the next.
const FRAME_TIME_ROUNDING_MS = 0.1;
/**
 * Where the clock's timeout wakes it, against the frame a sample is due at, so that the next frame it asks for is that
 * one (#7512): half a frame before it where a frame asked for comes at the next (Chrome on Android, WebKit); this long
 * after it where one comes at once, with the time of the frame last begun (Chromium on a desktop) or about now (Firefox).
 */
const WAKE_AFTER_FRAME_MS = 2;
// A frame that bears a time less than this after the clock woke is taken to have come at once. At 60 Hz the next frame
// bears a later time; at a higher rate it can bear an earlier one, and is taken so too (#7537).
const AT_ONCE_MS = 1;
// Where frames come at once, a sample due within this many frames of the last asks for frames at once: frames still run
// then, and a timeout after its frame gets the next.
const FRAMES_ASKED_AT_ONCE = 2;

/**
 * How long after a periodic sample the next is due: its period less `FRAME_SLACK_MS`, but at least that slack from the
 * 60 Hz frames on either side, so that a frame time early or rounded by a fraction of a millisecond still falls on the
 * same side of the due, and a frame another demand brings in between does not take the step (#7531).
 */
function periodicGapMs(periodMs: number) {
  const gap = periodMs - FRAME_SLACK_MS;
  const frameAtOrAfter = Math.ceil(gap / FRAME_MS) * FRAME_MS;
  return Math.min(
    Math.max(gap, frameAtOrAfter - FRAME_MS + FRAME_SLACK_MS),
    frameAtOrAfter - FRAME_SLACK_MS,
  );
}

/**
 * When a demand on the clock is next due: a period in milliseconds after its last sample, or the scene instant at which
 * what it shows changes (`atSceneMs`); `null`, every `DISPLAY_REFRESH_MS`.
 */
export type SceneTimeCadence = number | { readonly atSceneMs: number } | null;
/**
 * The clock's `refreshWhile`, provided to the presentation that asks for a cadence of its own (a timer's display); it
 * returns the time of the animation frame last sampled for that demand, and the instant the estimate shown was taken.
 */
export const sceneTimeRefresh: InjectionKey<
  (
    holds: () => boolean,
    cadence?: (() => SceneTimeCadence) | null,
  ) => Readonly<Ref<number | null>> & {
    readonly estimateAtMs: () => number;
    readonly asks: Readonly<Ref<boolean>>;
  }
> = Symbol("scene-time-refresh");
/**
 * The least time the clock schedules between an observation and the next one a medium asks for: media that have yet to
 * start or that stall report no progress, so their next event, projected at 1× from the last sample, stays due and is
 * not asked for again sooner than this.
 */
const MEDIA_SAMPLE_MS = 100;
// Browsers fire longer `setTimeout` delays immediately; a later wake-up re-schedules the rest.
const MAX_TIMEOUT_MS = 2 ** 31 - 1;
// How long one task may catch up the events of a late observation before it gives the browser a turn. An observation
// within that time of its next event is on time and observed in one go.
const CATCH_UP_TASK_MS = 10;
// From how far the wall clock counts as ahead of the running one: a second, the smallest part of a time that a Tease
// shows (V30 §35). It keeps the two clocks' rounding out; less than it is not lost, but counts once it adds up to it.
const SLEPT_FROM_MS = 1000;
/** How far the wall clock is ahead of the running clock, which stands still while most devices sleep (#8560). */
const aheadMs = () => Date.now() - performance.now();

/** A kind of session work that must follow the clock (`before`). */
export type ClockWork =
  "debugMode" | "randomControl" | "keepCapture" | "sessionExport" | "pageHide" | "audioEnded";

/**
 * What the session must have observed before each kind of work is posted: `settle`, a catch-up under way finishes first
 * as one observation (idle, nothing); `observe`, an observation now, also when idle; `none`, nothing.
 */
const CLOCK_WORK: Readonly<Record<ClockWork, "settle" | "observe" | "none">> = Object.freeze({
  // A setting's change comes no earlier than without a catch-up, with the draws it started with.
  debugMode: "settle",
  randomControl: "settle",
  // Time passed while the page was visible: the session kept when it hides is current.
  keepCapture: "observe",
  // An exported session carries the time passed and the sound played up to the export, as a keep does: between two
  // observations they are not in the session (#6744).
  sessionExport: "observe",
  pageHide: "observe",
  // Media cues follow what was actually played.
  audioEnded: "observe",
});

/**
 * A kind of section work (`section`), and what the session observes at the section's turn, before the work's body:
 * `observeInput` or `observeTime` with the clock's now and media samples, or `none`; `carried`, the same now and
 * samples read at the turn and sent in the body's op itself (`CARRIES_OBSERVATION`), one message (#6970), or an
 * `observeInput` instead where the device slept.
 */
const SECTION_WORK = Object.freeze({
  // `runInput`.
  inputAnswer: "carried",
  // `pressPermanentButton`.
  permanentPress: "observeInput",
  // `resolveRandomDraw` asked for, which a waiting draw's paused clock mostly leaves unobserved.
  drawResolve: "observeInput",
  // `draftInput`: a draft has no observation.
  inputDraft: "none",
  storageEdit: "none",
  storageWriteDone: "none",
  statementTransition: "none",
  // A draw nobody decides, resolved naturally (`settleUncontrolledDraw`): a waiting draw takes no time.
  drawSettle: "none",
  // The lock, stored-files and camera deliveries.
  service: "observeTime",
  mediaLoadObserved: "observeTime",
  mediaLoad: "none",
  // A development-time jump's steps, which carry their own time (`jumpSection`).
  developmentJump: "none",
} as const);
export type SectionWork = keyof typeof SECTION_WORK;

/** Whether `error` is what an op threw in the host, or the host's failure to post its reply. */
const engineError = (error: unknown) =>
  error instanceof BridgeRequestError && error.kind === "engine";

/** Creates the ticket the clock passes straight to the bridge for each section it opens. */
function mintClockTicket(): ClockTicket {
  // EVIDENCE: fixture: `ClockTicket` is type-only, with no runtime key; this value only meets the section APIs' check.
  return {} as ClockTicket;
}

/**
 * Maps monotonic browser time onto persisted scene time, observed at the next deadline, before input and capture, and
 * at page lifecycle changes; it runs on while hidden, and a new or restored session is rebased past an unavailable gap.
 * Observations carry `mediaReports`' progress. A late one without it or a sleep catches up on a copy a task at a time
 * (`catchUp`), adopted in one publication; input, and all else that observes, observes in one go instead.
 */
export function useRuntimeSceneClock(
  session: ShallowRef<PlayerSession | null>,
  mediaReports: () => readonly MediaProgressReport[] = () => [],
  /** While it holds, scene time stands at the last observation and nothing is observed; rebase when it ends. */
  paused: Readonly<Ref<boolean>> = ref(false),
  /** Whether a late observation may catch up on a copy; otherwise it is one observation. */
  copies: () => boolean = () => true,
  /**
   * Shows what an observation or catch-up over the bridge published once its reply arrived, if the session it observed
   * still owns the UI; the Playroom's publication boundary. Returns the publication shown, or `null` when it does not.
   */
  publishLater: (next: PlayerSession) => PlayerSession | null = (next) => {
    if (session.value?.lineage !== next.lineage) return null;
    session.value = bridgeOf(next).latest(next);
    return session.value;
  },
  /**
   * The reporter of the run current now, for an engine error of the clock's own work, which stops that run; `null`
   * recovers from it as from any failure, by scheduling again.
   */
  failure: () => ((error: unknown) => void) | null = () => null,
) {
  let origin = performance.now();
  /** How far ahead the wall clock was when the clock of the session of `lineage` last followed it. */
  let followed: { readonly lineage: object | null; aheadMs: number } = {
    lineage: null,
    aheadMs: aheadMs(),
  };
  const displayTimeMs = ref(0);
  /** The instant at which `displayTimeMs` was taken: a frame's time, or the moment it was set otherwise. */
  let estimateAtMs = origin;
  function estimate(sceneMs: number, atMs: number) {
    estimateAtMs = atMs;
    displayTimeMs.value = sceneMs;
  }
  // The late observation being caught up on a copy of the session in the host, which goes on in its own tasks. Each
  // one has its generation: `cancel`, disposal and a new session advance it, so a late continuation does nothing. An
  // observation has its generation too (`whileLive`): a later observation (which cancels), `cancel` and disposal retire
  // it.
  let pending: {
    readonly generation: number;
    readonly session: PlayerSession;
    readonly report: ((error: unknown) => void) | null;
  } | null = null;
  let generation = 0;
  let nextTask: MessagePort | null = null;
  let disposed = false;
  // The latest observation admitted (`observing`) and not yet settled: the lineage of the session it observes, and
  // whether its section has reached its turn. Its release, by itself alone, reconciles the wake (`observing`'s
  // `finally`).
  let requested: { readonly lineage: object; phase: "waiting" | "sent" } | null = null;
  // The lineage of a session the host refused as stopped or lost, which no automatic observation or wake asks for any
  // more. Not its ID: a fresh host gives the session restored in its place the same one (#8141).
  let unavailable: object | null = null;
  // P: the basis an automatic observation's retry carried when the host refused both its sends on it, with that host (a
  // fresh host issues the same ids). While the stored basis equals it, no automatic observation is sent (two sends at
  // most); a newer shown publication (`scheduleWakeUp`) or an opportunity with a newer basis resumes them. One
  // applied to the store only schedules nothing, and a lost delivery is not recovered here (#2263).
  let failedAutomaticBasis: {
    readonly connection: PlayerSession["connection"];
    readonly id: string;
    readonly revision: number;
  } | null = null;
  /** Whether `basis` is the host, session and revision whose automatic observations that host refused. */
  const parked = (basis: PlayerSession) =>
    failedAutomaticBasis !== null &&
    failedAutomaticBasis.connection === basis.connection &&
    failedAutomaticBasis.id === basis.id &&
    failedAutomaticBasis.revision === basis.revision;

  /**
   * Whether an opportunity (`catchUp`) or a barrier (`before`, `end`, a recovery) opens its own observation. While the
   * admitted one is unsettled, an opportunity opens none; a barrier opens none only while that one still waits for its
   * turn with no catch-up under way, as it then reads the clock after the barrier was asked. `observe()` always opens
   * one.
   */
  function admits(kind: "opportunity" | "barrier"): boolean {
    const own = requested;
    if (own === null || own.lineage !== session.value?.lineage) return true;
    return kind === "barrier" && (own.phase !== "waiting" || pending !== null);
  }

  /** The newest publication of `shown`'s session that the page holds. */
  const basisOf = (shown: PlayerSession) => bridgeOf(shown).latest(shown) ?? shown;

  function sceneTimeMs(current: PlayerSession, now = performance.now()): number {
    if (paused.value) return current.state.observedSessionTimeMs;
    return Math.max(current.state.observedSessionTimeMs, now - origin);
  }

  /** How long the device slept since the Tease's clock last followed, in whole milliseconds; a clock set back is none. */
  function sleptMs(): number {
    const ms = Math.round(aheadMs() - followed.aheadMs);
    return ms >= SLEPT_FROM_MS ? ms : 0;
  }

  /**
   * Sends `op` with the clock's now, the media samples and the sleep, all read here. The sleep counts as followed only
   * once the engine observed with it: one it refused, as while a draw waits, goes with the next observation.
   */
  async function sendObservation(
    section: SessionSection,
    op: "observeTime" | "observeInput",
    options: SessionRequestOptions = {},
  ): Promise<TimeObservationOutcome> {
    const from = followed;
    const slept = sleptMs();
    const observe = { atMs: sceneTimeMs(section.session), media: mediaReports() };
    const outcome = await section.send(
      op,
      slept === 0 ? observe : { ...observe, sleptMs: slept },
      options,
    );
    if (outcome.kind === "observed") from.aheadMs += slept;
    return outcome;
  }

  /**
   * Continues from `current`'s persisted time, the shown session's by default: after a session starts or is restored,
   * and for the publication that leaves a statement stop, before it shows. A sleep counts from here for another session,
   * whose clock was just captured; one that goes on keeps what it has not followed.
   */
  function rebase(current = session.value) {
    if (!current) return;
    const now = performance.now();
    origin = now - current.state.observedSessionTimeMs;
    if (current.lineage !== followed.lineage)
      followed = { lineage: current.lineage, aheadMs: aheadMs() };
    estimate(current.state.observedSessionTimeMs, now);
  }

  /** Drops a catch-up under way; the session stays as it is. */
  function cancel() {
    nextTask?.close();
    nextTask = null;
    generation += 1;
    if (pending !== null) {
      const { session: caughtUp } = pending;
      void bridgeOf(caughtUp)
        .request(caughtUp, "dropCatchUp", null)
        .catch(() => {});
    }
    pending = null;
  }

  /** Whether `own` is still the catch-up under way, on the session shown. */
  const current = (own: NonNullable<typeof pending>) =>
    !disposed &&
    pending === own &&
    own.generation === generation &&
    session.value?.lineage === own.session.lineage;

  /** The session `shown` is, when it still owns the UI: the newest publication shown of its lineage, else `null`. */
  function owned(shown: PlayerSession): PlayerSession | null {
    return !disposed && session.value?.lineage === shown.lineage ? session.value : null;
  }

  /** An observation the clock admitted: the generation it was made in, and the session it observes. */
  interface Observation {
    readonly generation: number;
    readonly session: PlayerSession;
  }

  /**
   * Runs `effect`, what the completion of `observation` does (publish, schedule, recover), only while the observation
   * is live: not retired by a later observation, `cancel` or disposal, and its session still shown; else gives
   * `otherwise`. The one lifetime decision: every completion of an observation, success or failure, goes through it,
   * but an engine error, which belongs to the run that asked (`observing`).
   */
  function whileLive<T>(observation: Observation, effect: () => T, otherwise: T): T {
    const live =
      !disposed &&
      observation.generation === generation &&
      session.value?.lineage === observation.session.lineage;
    return live ? effect() : otherwise;
  }

  /**
   * Observes now and the media samples in a section of the shown session, at its own queue turn, dropping a catch-up
   * under way. Resolves with the session's latest publication while it owns the UI, else `null` (a basis refused twice,
   * the second from the store's latest revision; a stopped or lost session); paused, it observes nothing and resolves
   * with the shown session. The reply shows only while the session owns the UI, so a caller rechecks after it awaits.
   */
  function observe(): Promise<PlayerSession | null> {
    return observing(null);
  }

  /**
   * `observe` for a caller that needs no result: a live observation's failure is recovered here and the clock goes on;
   * an engine error stops the run that asked (`failure`), as the host may have lost only its reply, which no later
   * observation recovers (#2263). A barrier the admitted observation stands for (`admits`) opens none of its own.
   */
  function requestObservation(automatic = false): void {
    if (admits("barrier"))
      void observing(() => scheduleWakeUp(session.value), automatic, failure());
  }

  /**
   * An observation, with `recover` for its failure, or `null` to reject with it; the admitted one (`requested`) until it
   * settles. A later observation, `cancel`, a new session or disposal retires it, which withdraws its effects (`whileLive`) but never its barrier: once admitted, it
   * sends at its turn unless the Playroom was disposed, the clock holds, or its session is no longer shown, so the work
   * queued behind it (as the keep's capture behind the hidden page's observation) follows an observation.
   */
  async function observing(
    recover: (() => void) | null,
    /** Whether the clock asked for it itself (a deadline, a medium's next event, a dropped catch-up), not a caller. */
    automatic = false,
    /** The reporter of the run that asked, for an engine error (`requestObservation`), or `null`. */
    report: ((error: unknown) => void) | null = null,
  ): Promise<PlayerSession | null> {
    const shown = session.value;
    if (!shown || disposed || unavailable === shown.lineage) return null;
    if (paused.value) return shown;
    const admitted: NonNullable<typeof requested> = { lineage: shown.lineage, phase: "waiting" };
    requested = admitted;
    // The basis the refused retry carried, when the host refused both sends.
    let refusedBasis: number | null = null;
    try {
      cancel();
      const observation: Observation = { generation, session: shown };
      let outcome: TimeObservationOutcome | "skipped" | null;
      // With `recover`, nothing below rejects: every failure, the media samples' too, is decided here.
      try {
        outcome = await bridgeOf(shown).section(shown, mintClockTicket(), async (section) => {
          admitted.phase = "sent";
          if (disposed || paused.value || owned(shown) === null) return "skipped";
          // The time and media this observation covers are read as it is sent, at its turn: a slow reply delays the
          // observation, not the time it reports.
          try {
            return await sendObservation(section, "observeTime");
          } catch (error) {
            if (refusalCode(error) !== "basis") throw error;
            // Another publication applied before this turn: once more, from the store's latest revision, read once here
            // as the basis this request carries and its refusal names, whatever a publication changes meanwhile.
            const basis = section.session.revision;
            try {
              return await sendObservation(section, "observeTime", { basis });
            } catch (again) {
              if (refusalCode(again) !== "basis") throw again;
              refusedBasis = basis;
              return null;
            }
          }
        });
      } catch (error) {
        if (endsQuietly(error)) {
          if (owned(shown) !== null) unavailable = shown.lineage;
          return null;
        }
        // The run that asked stops while its session shows, also once a later observation or a pause retired this one:
        // neither retires the run (#2263).
        if (report !== null && engineError(error)) {
          if (owned(shown) !== null) report(error);
          return null;
        }
        return whileLive(
          observation,
          () => {
            if (recover === null) throw error;
            recover();
            return null;
          },
          null,
        );
      }
      if (outcome === null) return null;
      if (outcome === "skipped" || outcome.kind !== "observed") return owned(shown);
      return whileLive(observation, () => publishLater(shown), owned(shown));
    } finally {
      // The release of the admitted observation, however it ended: unless a newer one was admitted since, the clock
      // reconciles the wake with the session it shows now, without anything remembering what it consumed. What was due
      // gets a wake, unless the session ended or holds, or both sends of its own automatic observation were refused on
      // their basis and the latest stored basis still equals the retry's (P).
      if (requested === admitted) {
        requested = null;
        if (automatic && refusedBasis !== null && basisOf(shown).revision === refusedBasis)
          failedAutomaticBasis = {
            connection: shown.connection,
            id: shown.id,
            revision: refusedBasis,
          };
        if (admitted.lineage === session.value?.lineage) scheduleWakeUp(session.value);
      }
    }
  }

  /**
   * Runs `body` in a section of `current` opened for `work`, with what `SECTION_WORK` says to observe at its turn: `null`
   * once `owned` fails or the session was refused as stopped or lost; paused, the section's session, as for a `none`
   * row; where the body's first op carries the observation (`carrying`), the section's session before it. The body runs
   * whatever the observation and decides what `null` means. Throws for a kind the table lacks.
   */
  function section<T>(
    work: SectionWork,
    current: PlayerSession,
    owned: () => boolean,
    body: (section: SessionSection, observed: PlayerSession | null) => Promise<T>,
  ): Promise<T> {
    if (!Object.hasOwn(SECTION_WORK, work))
      throw new Error(`No section work is named ${String(work)}.`);
    const needs = SECTION_WORK[work];
    return bridgeOf(current).section(current, mintClockTicket(), async (opened) => {
      if (needs === "none") return body(opened, opened.session);
      if (needs !== "carried") return body(opened, await observeIn(opened, needs, owned));
      // An input op's reply does not say whether the engine recorded a sleep, so an observation of its own takes it, and
      // the op carries none: one read after that reply would count the wait for it as time the player took.
      if (sleptMs() > 0) return body(opened, await observeIn(opened, "observeInput", owned));
      const carried = carrying(opened, owned);
      try {
        return await body(carried.section, carried.observed);
      } finally {
        // No op carried the observation, so nothing publishes the catch-up's end: the wake plans again.
        if (carried.unsent()) scheduleWakeUp(session.value);
      }
    });
  }

  /**
   * A `carried` section at its turn: the section, whose first op carries the clock's now and media samples read at the
   * turn (`observe`); its session before that observation, or `null` once `owned` fails; and whether a catch-up was
   * dropped with no op sent. Paused, nothing is observed. A first op outside `CARRIES_OBSERVATION` throws unsent.
   */
  function carrying(
    opened: SessionSection,
    owned: () => boolean,
  ): {
    readonly section: SessionSection;
    readonly observed: PlayerSession | null;
    readonly unsent: () => boolean;
  } {
    const unsent = () => false;
    if (!owned()) return { section: opened, observed: null, unsent };
    if (paused.value) return { section: opened, observed: opened.session, unsent };
    cancel();
    const observe = { atMs: sceneTimeMs(opened.session), media: mediaReports() };
    let first = true;
    // EVIDENCE: invariant: forwards each call as its caller paired op and arguments; input sections send answers too.
    const answering = opened as AnsweringSection;
    const send = (op: SessionOp, args: unknown, options: SessionRequestOptions = {}) => {
      const carries = first;
      if (carries && !carriesObservation(op))
        throw new Error(`A carried section's first op carries no observation: ${op}.`);
      first = false;
      // EVIDENCE: invariant: `op` and `args` are the pair its caller made; a carrying op admits `observe` (`CarryingOp`).
      return answering.send<SessionOp>(
        op as never,
        (carries ? { ...(args as object), observe } : args) as never,
        options,
      );
    };
    return {
      // EVIDENCE: invariant: `send` takes every call `SessionSection` pairs, forwarded as it is.
      section: {
        send,
        get session() {
          return opened.session;
        },
      } as SessionSection,
      observed: opened.session,
      unsent: () => first,
    };
  }

  /** `section`'s observation, `op`, in `opened` at its turn. */
  async function observeIn(
    opened: SessionSection,
    op: "observeTime" | "observeInput",
    owned: () => boolean,
  ): Promise<PlayerSession | null> {
    if (!owned()) return null;
    if (paused.value) return opened.session;
    cancel();
    let outcome: TimeObservationOutcome;
    try {
      outcome = await sendObservation(opened, op);
    } catch (error) {
      // Refused as stopped, or lost with the Worker: the session no longer owns the UI.
      if (endsQuietly(error)) return null;
      throw error;
    }
    if (!owned()) return null;
    if (outcome.kind === "observed" && publishLater(opened.session) === null) return null;
    return opened.session;
  }

  /**
   * Posts what `work` needs (`CLOCK_WORK`) into the shown session's queue, so the host runs it before the work posted
   * next. Throws for a kind the table does not hold, whatever the clock's state.
   */
  function before(work: ClockWork): void {
    if (!Object.hasOwn(CLOCK_WORK, work))
      throw new Error(`No clock work is named ${String(work)}.`);
    const needs = CLOCK_WORK[work];
    if (needs === "observe" || (needs === "settle" && pending !== null)) requestObservation();
  }

  /**
   * Observes at a deadline or another opportunity, without the result being needed at once. An observation on time, or
   * one with a sleep or with media progress, measured now, is one observation. A late one catches up on a copy of the
   * session in the host, one task at a time, and publishes nothing until the session adopts the copy; if the session
   * was used meanwhile, the copy is gone and the session observes in one go.
   */
  function catchUp() {
    const shown = session.value;
    if (!shown || paused.value || disposed) return;
    if (unavailable === shown.lineage || !admits("opportunity")) return;
    if (pending !== null) {
      if (copies()) return void step(pending);
      // Debug started meanwhile: Debug follows every observation as it happens.
      return requestObservation(true);
    }
    const basis = basisOf(shown);
    if (parked(basis)) return;
    const targetMs = sceneTimeMs(shown);
    const reports = mediaReports();
    const stepMs = nextPlayerRuntimeCatchUpStepMs(shown.state);
    if (
      reports.length > 0 ||
      sleptMs() > 0 ||
      !copies() ||
      stepMs === null ||
      targetMs - stepMs <= CATCH_UP_TASK_MS
    )
      return requestObservation(true);
    const own = { generation, session: shown, report: failure() };
    pending = own;
    void (async () => {
      try {
        await bridgeOf(shown).request(shown, "beginCatchUp", { targetMs });
      } catch {
        return void end(own, false);
      }
      if (current(own)) await step(own);
    })();
  }

  /** One task of the catch-up `own`: its own request, so input and acknowledgements can come between tasks. */
  async function step(own: NonNullable<typeof pending>): Promise<void> {
    if (!current(own)) return;
    let result: "more" | "done" | "dropped";
    try {
      result = await bridgeOf(own.session).request(own.session, "stepCatchUp", {
        budgetMs: CATCH_UP_TASK_MS,
      });
    } catch {
      result = "dropped";
    }
    if (!current(own)) return;
    // The next task goes on. A message, unlike a timer, is neither clamped nor throttled while the page is hidden,
    // where late observations mostly come from.
    if (result === "more") {
      nextTask?.close();
      nextTask = inNextTask(() => void step(own));
      return;
    }
    if (result === "dropped") return end(own, false);
    let adopted = false;
    try {
      ({ adopted } = await bridgeOf(own.session).request(own.session, "adoptCatchUp", null));
    } catch (error) {
      // As an observation's (`observing`): an adoption whose reply was lost leaves the host ahead (#2263).
      if (own.report !== null && engineError(error) && owned(own.session) !== null)
        own.report(error);
      adopted = false;
    }
    if (current(own)) end(own, adopted);
  }

  /**
   * Ends the catch-up `own` and schedules from the latest session: an adopted copy publishes; a dropped or refused one
   * leaves the session to observe in one go, as today's "the copy is gone" does.
   */
  function end(own: NonNullable<typeof pending>, adopted: boolean) {
    if (pending !== own) return;
    pending = null;
    nextTask?.close();
    nextTask = null;
    if (disposed || session.value?.lineage !== own.session.lineage) return;
    if (adopted) publishLater(own.session);
    else requestObservation(true);
  }

  let wakeUp: ReturnType<typeof setTimeout> | undefined;
  function scheduleWakeUp(current: PlayerSession | null) {
    if (wakeUp !== undefined) clearTimeout(wakeUp);
    wakeUp = undefined;
    // A completion after disposal arms nothing.
    if (disposed) return;
    // A catch-up belongs to its session and runs only while nothing holds; any other publication leaves it to notice
    // whether the session was used meanwhile.
    if (pending !== null && (paused.value || pending.session.lineage !== current?.lineage))
      cancel();
    if (unavailable !== null && unavailable !== current?.lineage) unavailable = null;
    if (!current || unavailable === current.lineage) return;
    const now = performance.now();
    estimate(sceneTimeMs(current, now), now);
    if (paused.value || pending !== null) return;
    // P: parked while the latest stored basis equals the refused retry's; a shown publication that changes it schedules
    // again.
    const basis = basisOf(current);
    if (failedAutomaticBasis !== null && !parked(basis)) failedAutomaticBasis = null;
    if (failedAutomaticBasis !== null) return;
    // A queued timer or media block waits for a pending storage write, and catch-up holds at its due time: an overdue
    // deadline cannot progress until the acknowledgement, whose published session schedules again. Without a queued
    // block, deadlines are observed as usual.
    if (pendingPlayerRuntimeStorageWrite(current.state) && current.state.queuedBlocks > 0) return;
    // What is due next: a deadline of the session's timed work, or the next media event, which only reported progress
    // brings (projected at 1× from the last sample). Nothing else that the session's state names comes due before then,
    // so no observation is made sooner (#6744).
    const due = [...playerRuntimeDeadlines(current.state)];
    const mediaMs = nextPlayerRuntimeMediaEventMs(current.state);
    if (mediaMs !== null)
      due.push(Math.max(mediaMs, current.state.observedSessionTimeMs + MEDIA_SAMPLE_MS));
    if (due.length === 0) return;
    const delay = Math.min(...due) - sceneTimeMs(current);
    wakeUp = setTimeout(catchUp, Math.min(MAX_TIMEOUT_MS, Math.max(0, delay)));
  }
  watch([session, paused], () => scheduleWakeUp(session.value), { immediate: true });
  tryOnScopeDispose(() => {
    disposed = true;
    requested = null;
    unavailable = null;
    failedAutomaticBasis = null;
    generation += 1;
    if (wakeUp !== undefined) clearTimeout(wakeUp);
    wakeUp = undefined;
    nextTask?.close();
    nextTask = null;
    pending = null;
  });

  const timers = computed(() =>
    session.value ? playerRuntimeTimers(session.value.state, displayTimeMs.value) : [],
  );
  // Presentation estimates only; canonical scene time advances through observations. A presentation that shows the time
  // keeps the estimate current while it asks, such as a timer's display or a Debug countdown, each at a cadence of its
  // own or `DISPLAY_REFRESH_MS`. Samples are taken at animation frames, at the frame's own time, so that a frame draws
  // the place worked out for it (#7278).
  /** One `refreshWhile`; `frame` is its last sample since it began to hold. */
  type Demand = {
    holds: () => boolean;
    cadence: (() => SceneTimeCadence) | null;
    frame: ShallowRef<number | null>;
  };
  /** A held demand's due: a period, or its own scene instant. */
  type Due = number | { readonly atSceneMs: number };
  const sameDue = (left: Due | undefined, right: Due) =>
    typeof right === "number"
      ? left === right
      : typeof left === "object" && left.atSceneMs === right.atSceneMs;
  const demands = shallowReactive(new Set<Demand>());
  /** Whether scene time advances: a session is shown and nothing holds the clock. */
  const advances = () => !paused.value && session.value !== null;
  /** The demands that hold, each with its due; none while scene time stands still or there is no session. */
  function holding() {
    const held = new Map<Demand, Due>();
    if (!advances()) return held;
    for (const demand of demands)
      if (demand.holds()) held.set(demand, demand.cadence?.() ?? DISPLAY_REFRESH_MS);
    return held;
  }
  // Each held period's schedule: when it is next due, and the demands at it. A demand holding the period on keeps its
  // due, so that one arriving, leaving or changing moves no other's frames (#7278). A demand at a scene instant is due
  // alone, at the first frame whose scene time reaches it.
  type Schedule = { due: number; members: Demand[] };
  let schedules = new Map<number, Schedule>();
  let instants = new Map<Demand, number>();
  /** The demands that held, each with its due, when the schedules were last reconciled. */
  let held = new Map<Demand, Due>();
  /** Reconciles the schedules with the demands that hold now; whether they or their dues changed. */
  function replan(): boolean {
    const before = held;
    held = holding();
    if (
      held.size === before.size &&
      [...held].every(([demand, due]) => sameDue(before.get(demand), due))
    )
      return false;
    const next = new Map<number, Schedule>();
    instants = new Map();
    for (const [demand, due] of held) {
      // A demand that holds anew starts afresh: its earlier samples belong to its earlier hold.
      if (!before.has(demand)) demand.frame.value = null;
      if (typeof due !== "number") {
        instants.set(demand, due.atSceneMs);
        continue;
      }
      const schedule = next.get(due) ?? { due: Infinity, members: [] };
      schedule.members.push(demand);
      next.set(due, schedule);
    }
    for (const [every, schedule] of next) {
      const continued = schedule.members.some((demand) => before.get(demand) === every);
      // Otherwise its first frame is due its interval after the earliest sample of its demands; one without, at once.
      const earliest = Math.min(...schedule.members.map(({ frame }) => frame.value ?? -Infinity));
      schedule.due =
        (continued ? schedules.get(every)?.due : undefined) ?? earliest + periodicGapMs(every);
    }
    schedules = next;
    // From a stop, sample at once, as a stopped estimate may be long stale.
    if (before.size === 0 && held.size > 0 && session.value) {
      const now = performance.now();
      estimate(sceneTimeMs(session.value, now), now);
    }
    return true;
  }
  let frame: number | undefined;
  /** The time of the last animation frame the clock ran, which places the frames to come. */
  let lastFrameMs: number | undefined;
  /** When the clock's timeout last woke it, until the frame it asked for; and whether that frame came at once. */
  let wokeAtMs: number | undefined;
  let framesComeAtOnce = false;
  let wait: ReturnType<typeof setTimeout> | undefined;
  /** The due the timeout `wait` is armed for. */
  let waitFor: number | undefined;
  function stopSampling() {
    if (frame !== undefined) cancelAnimationFrame(frame);
    clearTimeout(wait);
    frame = undefined;
    wait = undefined;
    waitFor = undefined;
    wokeAtMs = undefined;
  }
  /**
   * Asks for the frame at which the next sample is due: the first at or after the due, as `FRAME_TIME_ROUNDING_MS` says,
   * counted in whole `FRAME_MS` from the last frame; a timeout wakes the clock by it, as `WAKE_AFTER_FRAME_MS` says. A
   * frame asked for already stays where the due asks for a frame now, and is given up where it asks for a timeout (a due
   * read again after its sample).
   */
  function nextSample() {
    if (schedules.size === 0 && instants.size === 0) return stopSampling();
    const due = nextDue();
    let dueFrameMs = due;
    let frames: number | undefined;
    if (lastFrameMs !== undefined) {
      frames = Math.max(0, Math.ceil((due - lastFrameMs - FRAME_TIME_ROUNDING_MS) / FRAME_MS));
      dueFrameMs = lastFrameMs + frames * FRAME_MS;
    }
    const near = framesComeAtOnce && frames !== undefined && frames <= FRAMES_ASKED_AT_ONCE;
    const leftMs =
      dueFrameMs + (framesComeAtOnce ? WAKE_AFTER_FRAME_MS : -FRAME_MS / 2) - performance.now();
    const asksFrame = near || leftMs <= 0;
    if (frame !== undefined) {
      if (asksFrame) return;
      cancelAnimationFrame(frame);
      frame = undefined;
      wokeAtMs = undefined;
    }
    if (wait !== undefined && waitFor === due) return;
    clearTimeout(wait);
    wait = undefined;
    waitFor = undefined;
    if (asksFrame) frame = requestAnimationFrame(onFrame);
    else {
      waitFor = due;
      wait = setTimeout(() => {
        wait = undefined;
        waitFor = undefined;
        wokeAtMs = performance.now();
        frame = requestAnimationFrame(onFrame);
      }, leftMs);
    }
  }
  /** When the next sample is due, in the time of `performance.now()`: a scene instant at the origin's. */
  function nextDue() {
    return Math.min(
      ...[...schedules.values()].map((schedule) => schedule.due),
      ...[...instants.values()].map((atSceneMs) => origin + atSceneMs),
    );
  }
  /**
   * Serves each schedule and instant due at this frame, once; one sample serves them all. A scene instant is due where
   * the frame's scene time reaches it, as the display reads that time. A demand's next instant comes with the new
   * estimate, through the watch on `holding`, which gives up the frame asked for meanwhile.
   */
  function onFrame(frameMs: number) {
    frame = undefined;
    const current = session.value;
    if (!current) return stopSampling();
    lastFrameMs = frameMs;
    if (wokeAtMs !== undefined) framesComeAtOnce = frameMs < wokeAtMs + AT_ONCE_MS;
    wokeAtMs = undefined;
    const sceneMs = sceneTimeMs(current, frameMs);
    let sampled = false;
    for (const [every, schedule] of schedules) {
      if (frameMs < schedule.due) continue;
      schedule.due = frameMs + periodicGapMs(every);
      for (const { frame } of schedule.members) frame.value = frameMs;
      sampled = true;
    }
    for (const [demand, atSceneMs] of instants) {
      if (sceneMs < atSceneMs) continue;
      demand.frame.value = frameMs;
      sampled = true;
    }
    if (sampled) estimate(sceneMs, frameMs);
    nextSample();
  }
  watch(
    holding,
    () => {
      if (replan()) nextSample();
    },
    { immediate: true },
  );
  tryOnScopeDispose(stopSampling);
  /**
   * Keeps the display estimate refreshing while `holds()` and scene time advances, until the calling scope ends: when
   * `cadence()` says, read again as it changes and after each sample, else (`null`) every `DISPLAY_REFRESH_MS`. Returns
   * the time of the animation frame last sampled for it since it began to hold, `null` before the first, and the
   * instant the estimate shown was taken (`estimateAtMs`); `asks`, whether the clock samples for it now.
   */
  function refreshWhile(holds: () => boolean, cadence: (() => SceneTimeCadence) | null = null) {
    const demand: Demand = { holds, cadence, frame: shallowRef(null) };
    demands.add(demand);
    tryOnScopeDispose(() => demands.delete(demand));
    return Object.assign(
      computed(() => demand.frame.value),
      { estimateAtMs: () => estimateAtMs, asks: computed(() => advances() && holds()) },
    );
  }

  // Showing the page again is an observation opportunity; scene time never pauses. Hiding it is the Playroom's: it
  // observes before it keeps the session (`before("keepCapture")`), in its own handler. `pagehide` is an opportunity
  // only: it keeps nothing and promises no completion before the page is suspended.
  useEventListener(document, "visibilitychange", () => {
    if (document.visibilityState !== "hidden") catchUp();
  });
  useEventListener(window, "pagehide", () => before("pageHide"));
  useEventListener(window, "pageshow", catchUp);

  return {
    timers,
    observe,
    before,
    section,
    catchUp,
    rebase,
    /** Drops a catch-up under way; the session stays as it is. */
    cancel,
    /** Whether no catch-up and no observation is admitted and unsettled. */
    quiet: () => pending === null && requested === null,
    /** The display estimate of scene time; it refreshes only while something presented needs it. */
    displayTimeMs: computed(() => displayTimeMs.value),
    refreshWhile,
  };
}

/** Runs `task` in a task of its own after this one; closing the returned port cancels it. */
function inNextTask(task: () => void): MessagePort {
  const channel = new MessageChannel();
  channel.port1.onmessage = () => {
    channel.port1.close();
    task();
  };
  channel.port2.postMessage(null);
  return channel.port1;
}
