import { computed, ref, shallowRef, watch, type Ref } from "vue";
import {
  playerLastKnownPlace,
  playerRuntimeCalls,
  playerTemporalContext,
  type PlayerSession,
} from "../../../../runtime/runtime-view.js";
import { bridgeOf, endsQuietly, type PlayerBridge } from "../../../../runtime/player-bridge.js";
import type {
  PrepareResult,
  RandomIntent,
  TracingIntent,
} from "../../../../engine-bridge/player-ops.js";
import type { StartRandom } from "../../../../engine-bridge/ops/session.js";
import type { TemporalContext } from "../../../../../src/index.js";
import type { Problem } from "../../start-and-end/ProblemCard.vue";
import type { PlayerSessionStart, PreparedRelease, StartChoice } from "../sessionStart.js";
import type { useKeptSession } from "../persistence/useKeptSession.js";
import type {
  ContinuedKeep,
  PageRecorder,
} from "../../../../persistence/debug-recording/page-recorder.js";
import {
  useActivationRun,
  type Origin,
  type ReplyHandlers,
  type RunOrigin,
} from "./useActivationRun.js";
import { continueRestored } from "./work/continue.js";
import { recoveryKind, type Recovery, type ShownStatus } from "./recoveryKind.js";
import { workerLossOf, type WorkerLoss } from "./workerLoss.js";
import { errorCode, useRestarts, type LossRecord } from "./restarts.js";
import type { PlayerNotices } from "../../../../presentation/notices.js";
import { stopAt, stopLateStart, type StopPage } from "./work/stop.js";
import {
  commitIncident,
  isSessionTarget,
  sessionOf,
  sessionTarget,
  stoppedSession,
  stopTarget,
  type SessionTarget,
} from "./work/target.js";

/** The session a begin gave, as the scheduler installs it: a Continue's target unwrapped, a Start's session as it is. */
const sessionOfBegun = (begun: PlayerSession | SessionTarget): PlayerSession =>
  isSessionTarget(begun) ? sessionOf(begun) : begun;

/*
 * The activation under way, moved from `usePlayerSession` unchanged: its preparation as Start or Continue, the click
 * that begins it, its begin and completion in its run (`useActivationRun`), and its error stop.
 */

/** What Start and Continue record of the player's click: the zone and presentation, and the wall clock. */
export type TemporalCapture = { temporalContext: TemporalContext; wallClockMs: number };

type Activation = {
  readonly kind: "start" | "continue";
  /**
   * Begins the session; a Start or Continue over the bridge resolves once its first publication is applied. A Start
   * gives the bridge's session, or its promise, unchanged; a Continue gives its work's target. `sent` is called just
   * before the Start or Continue request is sent, its Debug setting already given; `step`, the arm the click took.
   */
  readonly begin: (
    origin: RunOrigin,
    sent: () => void,
    step: boolean,
    chosen?: StartChoice,
  ) => PlayerSession | SessionTarget | Promise<PlayerSession | SessionTarget>;
  /** The restored session Continue goes on with. */
  readonly restored?: PlayerSession;
  /** Its keep, which Debug's recording goes on from (`PageRecorder.begin`). */
  readonly keep?: ContinuedKeep;
  /** The plan it begins, with the host that gave its token: what Debug's random control follows from its click on. */
  readonly held: { readonly plan: string; readonly issuer: PlayerBridge };
  /** Why Start shows instead of Continue, where the page has a reason (`useKeptSession`). */
  readonly outdated?: Problem;
  /** What a Start's click runs before it begins; it begins only where this gives `true` (`useKeptSession`). */
  readonly recheck?: (owns: () => boolean) => Promise<boolean>;
  /**
   * Whether its session is the chat the Playroom showed before (`showSession`'s `sameChat`): only the Continue that
   * recovers from a lost connection.
   */
  readonly sameChat?: true;
};

/** The Playroom's options the activation reads, as `PlayerSessionOptions` documents them. */
export interface SessionActivationOptions {
  readonly recorder?: PageRecorder;
  readonly capabilities?: { readonly camera?: boolean };
  readonly temporalContext?: () => TemporalContext;
}

/** What the activation needs from the Playroom's session composable. */
interface SessionActivationHost {
  readonly options: SessionActivationOptions;
  readonly session: Ref<PlayerSession | null>;
  readonly stopped: Readonly<Ref<boolean>>;
  /** The Playroom's notices, read when used. */
  readonly notices: () => PlayerNotices;
  /** The Playroom's own restart gave way to the stop dialog, over the stopped session it shows (#5955). */
  readonly restartStopped: () => void;
  /** The engine's host now, or `null` before it is ready. */
  readonly bridgeNow: () => PlayerBridge | null;
  /** The current connection once it is ready. */
  readonly currentConnection: () => Promise<PlayerBridge>;
  readonly requireBridge: () => PlayerBridge;
  /** The connection's replacement after a loss (`useEngineConnection`). */
  readonly connection: {
    /** The plan token of the source a replacement prepares again, with its host, or `null` when none can. */
    replaceablePlan(): { readonly plan: string; readonly issuer: PlayerBridge } | null;
    /** Opens a fresh connection, with nothing prepared in it. */
    replace(): Promise<{ readonly host: PlayerBridge }>;
    /** Prepares the remembered source in `host`, a replacement's. */
    prepareAgain(
      host: PlayerBridge,
    ): Promise<{ readonly result: PrepareResult; readonly issuer: PlayerBridge }>;
    /** Gives up the fresh connection of a failed recovery, if it is still the current one. */
    giveUp(candidate: PlayerBridge): void;
  };
  /** Whether a state Debug's rewind restored is shown for inspection. */
  readonly inspecting: () => boolean;
  /** Ends Debug's rewind's hold before a stop: the live session it held shows again, as the one the stop stops. */
  readonly endRewind: () => void;
  readonly isDisposed: () => boolean;
  /** The Playroom's developer diagnostics (`usePlayerSession`'s `diagnostics`). */
  readonly reportDiagnostic: (diagnostic: {
    readonly code: string;
    readonly message: string;
  }) => void;
  /** Shows `next` as the Playroom's, for `origin`, the activation that began it; `sameChat`: the chat shown before. */
  readonly showSession: (
    next: PlayerSession,
    origin: Origin,
    options: { readonly sameChat: boolean },
  ) => void;
  // The owners made after this one, as the activation reaches them: forwarders and getters.
  readonly camera: { open(capability: boolean): Promise<boolean>; release(): void };
  readonly captures: { reset(): void };
  readonly device: { reset(): void };
  readonly primeAudio: () => void;
  /** Whether the script has saved values, read when used. */
  readonly hasScriptStorage: () => boolean;
  readonly loadScriptStorage: () => Promise<void>;
  readonly clearing: () => Readonly<Ref<boolean>>;
  readonly importing: () => Readonly<Ref<boolean>>;
  readonly keptOwner: () => ReturnType<typeof useKeptSession>;
  readonly nextPreparation: () => number;
  readonly debugModeOn: () => boolean;
  /** Applies one Debug setting to the begun session, unshown, in a section of its queue (`debugModeTransition`). */
  readonly settleBeginningDebugMode: (
    next: PlayerSession,
    on: boolean,
    owned: () => boolean,
  ) => Promise<boolean>;
  readonly tracingIntent: () => TracingIntent | undefined;
  readonly adoptRandom: (next: PlayerSession, origin: Origin) => void;
  readonly startRandom: () => StartRandom | undefined;
  readonly random: {
    issuedRandom(): RandomIntent | undefined;
    /** Awaits `held`'s debug form for the control asked for where needed: whether its session gets it (`prepareControl`). */
    prepareControl(held: {
      readonly plan: string;
      readonly issuer: PlayerBridge;
    }): boolean | Promise<boolean>;
    /** Owes session `id` its Debug mode, which its host refused at a draw (`useRandomControl`'s `oweAfterDraw`). */
    oweDebugMode(id: string): void;
    /** Owes session `id` its Continue with `capture`, which its host refused at a draw. */
    oweContinue(id: string, capture: TemporalCapture): void;
  };
  readonly resolveTemporalContext: () => TemporalContext;
}

/**
 * A Start's seed: 32 bits of the browser's randomness mapped onto the generator's seeds, 1 through 2^32 − 1
 * (docs/RESOURCE-LIMITS.md `runtime.rng-seed-state-domain`); seed 1 is twice as likely as each other one.
 */
function startSeed(): number {
  return 1 + (crypto.getRandomValues(new Uint32Array(1))[0]! % 0xffff_ffff);
}

/**
 * What Technical details say of a restart whose save the fresh engine did not restore: the start page's explanation
 * and its reason, where `useKeptSession` gives one (`outdated`), else that the session could not continue.
 */
function refusalText(outdated: Problem | undefined): string {
  const words = [outdated?.summary?.replaceAll("{start}", "Start"), outdated?.message].filter(
    (text) => !!text,
  );
  return words.length > 0
    ? words.join(" ")
    : "The Playroom couldn't continue this session from where it was saved.";
}

export function useSessionActivation({
  options,
  session,
  stopped,
  notices,
  restartStopped,
  bridgeNow,
  currentConnection,
  requireBridge,
  connection,
  inspecting,
  endRewind,
  isDisposed,
  reportDiagnostic,
  showSession,
  camera,
  captures,
  device,
  primeAudio,
  hasScriptStorage,
  loadScriptStorage,
  clearing,
  importing,
  keptOwner,
  nextPreparation,
  debugModeOn,
  settleBeginningDebugMode,
  tracingIntent,
  adoptRandom,
  startRandom,
  random,
  resolveTemporalContext,
}: SessionActivationHost) {
  // Each activation's diagnostic run, the one owner of what its completions may do.
  const activationRun = useActivationRun({
    report: (origin, error) => reportActivationError(origin, error),
  });
  // The error name of an exception of the Playroom itself, such as one at Start; it stays until the next Start. Such an
  // exception stops the session where it stands (see `stopped`).
  const hostError = ref<string | null>(null);
  // From a Playroom error stop until the host acknowledged it (a round trip with a Worker): input stops, nothing renders.
  // It belongs to the stop `haltingStop` names: only that stop ends it, and a later activation retires it.
  const halting = ref(false);
  let haltingStop = 0;
  // The error name of the latest Playroom error stop, which the player's Stop shows while that stop is pending.
  let pendingStopName: string | null = null;
  function haltUntil(stop: number) {
    haltingStop = stop;
    halting.value = true;
  }
  function endHalting(stop: number) {
    if (stop === haltingStop) halting.value = false;
  }
  /**
   * The Playroom error stop, the activation's one error-stop sink: what shows is what the host ran before the stop. It
   * ends the activation under way; the stopped session is the shown one, else the one still beginning, and input stops
   * at once (`stopped`). The error is `origin`'s: one of a retired activation does nothing (`useActivationRun`).
   */
  function reportActivationError(origin: Origin, error: unknown) {
    // A captured-origin report: the call and debug views capture the origin when asked, a media load batch before it
    // requests a section. A reportable failure must still belong to the shown lineage and pass `admits(origin)` to stop
    // the Playroom. Successful results remain eligible after a same-lineage Continue, through `publishOwned` or the
    // debug view's lineage check.
    if (!activationRun.admits(origin)) return;
    console.error("[playroom] host error", error);
    endRewind();
    const restoring = continuing;
    const starting = sessionBeginning;
    // A stop still waiting for the same Start keeps its error: the first error is the one the stop shows and commits.
    const waiting =
      lateStop !== null && lateStop.starting === starting && lateStop.stop === activationToken
        ? lateStop
        : null;
    const name = waiting?.name ?? (error instanceof Error ? error.name : "Error");
    pendingStopName = name;
    continuing = null;
    const stop = nextEpoch();
    beginning.value = false;
    const shown = session.value ?? restoring;
    // A Continue still beginning beside a shown session runs nothing more either: plain-halted, resource-bound cleanup.
    if (restoring !== null && restoring !== shown) void bridgeOf(restoring).halt(restoring);
    if (shown !== null) {
      stopAt(stopTarget(shown, origin, activationRun), name, stop, origin, stopPage);
      return;
    }
    // Without a session to stop, the run's incident is committed by itself.
    if (starting === null) {
      hostError.value = name;
      commitIncident(origin, name, stop, activationRun);
      return;
    }
    // The late Start's session has one cleanup owner: the stop that waits for it last.
    lateStop = { starting, stop, name };
    stopLateStart(starting, name, stop, origin, {
      ...stopPage,
      target: (begun) => stopTarget(sessionOfBegun(begun), origin, activationRun),
      claimedLater: () =>
        lateStop !== null &&
        lateStop.starting === starting &&
        lateStop.stop !== stop &&
        lateStop.stop === activationToken,
      haltObsolete: (begun) => {
        const late = sessionOfBegun(begun);
        void bridgeOf(late).halt(late);
      },
      incident: () => {
        hostError.value ??= name;
        commitIncident(origin, name, stop, activationRun);
      },
    });
  }
  /** The page operations of the error stop's work, each admitted where it acts (`work/stop.ts`). */
  const stopPage: StopPage = {
    admits: (origin) => activationRun.admits(origin),
    isCurrent: (stop) => stop === activationToken,
    haltUntil,
    endHalting,
    commit: (target, name) => {
      const { final } = stoppedSession(target);
      if (final !== null) showStopped(final);
      hostError.value ??= name;
    },
  };
  /**
   * Shows `final`, what the host last published before a stop, which Debug's recording witnesses as any publication
   * first shown: one that arrived while the stop was pending shows only here.
   */
  function showStopped(final: PlayerSession) {
    session.value = final;
    options.recorder?.witness(final);
  }
  /**
   * The loss of the engine's connection, in its own turn: the error stop at once, with what the host last published,
   * and no halt asked of the dead connection. The activation under way and every committing stop go, and the record is
   * revoked. Returns whether the stopped view's Debug recovery is taken on elsewhere: by the Playroom's own restart
   * (#5955) as it begins or fails (`restartStopped`), or by a held loss's turn (`stopDialogOpened`).
   */
  function lose(error: unknown, heldSince: number | null = null): boolean {
    const name = error instanceof Error ? error.name : "Error";
    if (heldSince === null) console.error("[playroom] host error", error);
    // Already stopped by a loss: the stop's cleanup ran then, so a camera open now is the recovery click's.
    const wasLost = lost.value;
    recoveryBegin = null;
    // A Playroom error stop shows while its dialog is open, which that error coming again does not reopen (#8192). A
    // stop still waiting for the lost engine's acknowledgement commits below, which opens the dialog.
    const pendingError = halting.value ? pendingStopName : null;
    const errorStopped = hostError.value === null ? pendingError !== null : dialogOpen;
    // A loss during the Playroom's own restart is that restart's failure, over the session it was restarting.
    const failedRestart = restarting;
    restarting = null;
    // What the player can recover, decided before the activation's state is cleared (`recoveryKind`).
    const shown = session.value;
    const clicking = beginning.value ? clickKind : null;
    // A click the loss interrupted keeps the check it was to run first.
    const interrupted = beginning.value ? clickRecheck : undefined;
    const recovery =
      failedRestart !== null && !errorStopped && !isDisposed() && replaceable()
        ? ({ kind: "kept" } as const)
        : recoveryKind({
            disposed: isDisposed(),
            replaceable: replaceable(),
            // EVIDENCE: invariant: a shown session's status is one of the runtime's statuses `ShownStatus` names.
            shown: shown === null ? null : (shown.state.status as ShownStatus),
            errorStopped,
            inspecting: inspecting(),
            clicking,
            prepared: activation.value?.kind ?? null,
          });
    nextEpoch();
    continuing = null;
    beginning.value = false;
    const target = session.value;
    if (target !== null) {
      const final = bridgeOf(target).latest(target);
      if (final !== null) showStopped(final);
    }
    halting.value = false;
    if (pendingError !== null) hostError.value ??= pendingError;
    activationRun.revoke();
    lateStop = null;
    const final = session.value;
    const facts = workerLossOf(
      error,
      final === null
        ? null
        : {
            id: final.id,
            revision: final.revision,
            place: playerLastKnownPlace(final),
            calls: playerRuntimeCalls(final),
          },
    );
    if (recovery === null) {
      if (hostError.value === null) workerLoss.value = facts;
      hostError.value ??= name;
      return false;
    }
    lost.value = true;
    lossError.value = { name, message: error instanceof Error ? error.message : String(error) };
    workerLoss.value = facts;
    // The dialog of an error stop gives no facts of a later loss; a click after that error went on from it.
    if (errorStopped && clicking === null) workerLoss.value = null;
    if (wasLost) camera.release();
    if (recovery.kind === "held") {
      recoveryShown.value = null;
      offer.value = null;
      heldLoss = { error, at: Date.now(), restarting: failedRestart, token: activationToken };
      return true;
    }
    const record: LossRecord = {
      error: lossError.value,
      code: errorCode(error),
      facts,
      at: heldSince ?? Date.now(),
      outcome: "stopped",
    };
    const events = final?.events.length ?? 0;
    if (failedRestart !== null) {
      // A loss during the Playroom's own restart is that attempt's failure; the dialog stands over the session.
      record.outcome = "failed";
      restarts.attemptFailed(failedRestart.record, record);
      lossAfter.value = "failedRestart";
      restartStopped();
    } else if (recovery.kind === "kept" && restarts.restartsBySelf(events)) {
      // The session's first loss, or one after it moved on: the Playroom restarts it by itself (#5955).
      record.outcome = "restarting";
      restarts.lost(record, events);
      recoveryShown.value = null;
      offer.value = null;
      void restartBySelf(record);
      return true;
    } else {
      lossAfter.value = recovery.kind === "kept" && restarts.hasRestarted() ? "restart" : null;
      restarts.lost(record, events);
    }
    recoveryShown.value = recovery;
    offer.value = null;
    offerRecheck = recovery.kind === "start" ? interrupted : undefined;
    if (recovery.kind === "start" || recovery.kind === "continue") offer.value = recovery.kind;
    else if (recovery.kind === "kept") {
      // The offer waits for one read of the store, after the keep work under way settled.
      const asked = recovery;
      void keptOwner()
        .keptPointFound()
        .then((found) => {
          if (recoveryShown.value !== asked || isDisposed()) return;
          offer.value = found === true ? "continue" : "start";
          if (typeof found === "object") offerRecheck = found.recheck;
        });
    }
    return failedRestart !== null;
  }
  // Whether the stop dialog is open, which a loss after a Playroom error waits for: `stopDialogOpened` alone writes it.
  let dialogOpen = false;
  /** The loss that waits for the error's dialog to close: its time, the own restart it ended, its activation token. */
  let heldLoss: {
    readonly error: unknown;
    readonly at: number;
    readonly restarting: typeof restarting;
    readonly token: number;
  } | null = null;
  /**
   * The stop dialog opened or closed, told by the shell at once: a loss held behind the error's dialog takes its turn
   * once it closed (#3143).
   */
  function stopDialogOpened(open: boolean) {
    dialogOpen = open;
    const held = heldLoss;
    if (open || held === null) return;
    heldLoss = null;
    if (isDisposed() || held.token !== activationToken) return;
    restarting = held.restarting;
    if (!lose(held.error, held.at)) restartStopped();
  }
  /**
   * The Playroom's own restart after `record`'s loss (#5955): as Continue's click recovers (`activate`, `recover`), from
   * the session's ordinary save, without what only a click may do (priming audio); the stopped session shows meanwhile,
   * taking no input. Without a save to continue from, the dialog offers Start again.
   */
  async function restartBySelf(record: LossRecord) {
    const token = activationToken;
    // A read that fails finds no save, and only the run's own record continues it (`keptPointFound`, #4506): the dialog
    // then offers Start again.
    const found = await keptOwner()
      .keptPointFound()
      .catch(() => false as const);
    if (isDisposed() || token !== activationToken) return;
    if (found !== true) {
      restarts.stopped(record);
      recoveryShown.value = { kind: "kept" };
      offer.value = "start";
      if (typeof found === "object") offerRecheck = found.recheck;
      restartStopped();
      return;
    }
    restarting = { record, token };
    clickKind = "continue";
    clickRecheck = undefined;
    device.reset();
    beginning.value = true;
    const withCamera = options.capabilities?.camera === true && lastStart.value?.camera !== false;
    try {
      const opened = await camera.open(withCamera);
      if (!opened || isDisposed() || token !== activationToken) return;
      captures.reset();
      if (begunInFlight !== null) {
        await begunInFlight;
        if (isDisposed() || token !== activationToken) return;
      }
      await recover("continue", token, sampleClick());
    } finally {
      if (token === activationToken) beginning.value = false;
      if (restarting?.token === token && !lost.value) restarting = null;
    }
  }
  /**
   * The player's Stop of a Tease whose Worker did not answer (docs/ui/playroom-ui/START-RESUME-AND-END-A-SESSION.md "Session end and failure"),
   * once that Worker ended: as at a loss, the activation under way and every committing stop go and the next click
   * replaces the connection, but no stop dialog opens and Start recovers. Returns whether a replacement can prepare the
   * script again; otherwise the Playroom's error stop stands.
   */
  function stopByPlayer(): boolean {
    // A Playroom error stop still waiting for the ended Worker's acknowledgement stands: its error shows now.
    const pendingError = halting.value ? pendingStopName : null;
    recoveryBegin = null;
    nextEpoch();
    continuing = null;
    beginning.value = false;
    halting.value = false;
    activationRun.revoke();
    lateStop = null;
    if (pendingError !== null || isDisposed() || !replaceable()) {
      halting.value = false;
      hostError.value ??= pendingError ?? "BridgeLostError";
      return false;
    }
    lost.value = true;
    lossError.value = null;
    workerLoss.value = null;
    recoveryShown.value = { kind: "start", shown: false };
    offer.value = null;
    return true;
  }
  /**
   * The engine's connection was lost and a fresh one can replace it: the session stopped as at a Playroom error, and the
   * Playroom's own restart (`restartBySelf`) or the player's next Start or Continue first replaces the connection.
   */
  const lost = ref(false);
  /** The error the loss reported, for the stop dialog's Technical details, while `lost` holds. */
  const lossError = shallowRef<{ readonly name: string; readonly message: string } | null>(null);
  /** What the Playroom knew at the loss the stop dialog shows, until a fresh connection or a Start replaces it. */
  const workerLoss = shallowRef<WorkerLoss | null>(null);
  /** The activation token of a recovery's begin until its session shows, or `null`. */
  let recoveryBegin: number | null = null;
  /** What the loss left the player to recover (`recoveryKind`), until a click replaced the connection. */
  const recoveryShown = shallowRef<Exclude<Recovery, { kind: "held" }> | null>(null);
  /** What the stop offers once decided: Continue from the run's own save, or Start again; `null` while it reads. */
  const offer = ref<"start" | "continue" | null>(null);
  /** The check a click on the offered Start runs first, where the offer's read found an import's result unknown. */
  let offerRecheck: ((owns: () => boolean) => Promise<boolean>) | undefined;
  /** The restarts of the session that continues (#5955). */
  const restarts = useRestarts(notices);
  // The session's end, by `exit` or a script error, ends its restarts and their rows, as a new Start and Exit do.
  watch(
    () => session.value?.state.status === "halted" || session.value?.state.status === "failed",
    (ended) => ended && restarts.end(),
  );
  /** The Playroom's own restart under way after a loss, with its record and activation token; else `null`. */
  let restarting: { readonly record: LossRecord; readonly token: number } | null = null;
  /**
   * What the stop dialog's loss came after: a restart that showed its session (`restart`), or the Playroom's own
   * restart that failed (`failedRestart`); `null` for a loss with no restart before it.
   */
  const lossAfter = ref<"restart" | "failedRestart" | null>(null);
  /** Whether the script a replacement prepares again is the one the latest Start runs. */
  const replaceable = () => {
    const issued = connection.replaceablePlan();
    return (
      issued !== null &&
      lastStart.value?.plan === issued.plan &&
      lastStart.value.issuer === issued.issuer
    );
  };
  /**
   * The recovery the page presents: its offer, over the stopped session (`session`) or on the start page (`page`); `null`
   * when nothing is offered, as before the store was read, while its click is under way, after an end, or on a start
   * page that stays as it was.
   */
  const recoveryOffer = computed(() => {
    const recovery = recoveryShown.value;
    const kind = offer.value;
    if (recovery === null || kind === null || beginning.value) return null;
    if (recovery.kind === "kept") return { offer: kind, where: "session" as const };
    if (recovery.kind !== "ended" && recovery.shown) return { offer: kind, where: "page" as const };
    return null;
  });
  // The kind of the Start or Continue the player's click under way began, while `beginning` holds.
  let clickKind: "start" | "continue" = "start";
  /** The check the click under way runs first (`beginClicked`), which a loss during it hands to the recovery. */
  let clickRecheck: ((owns: () => boolean) => Promise<boolean>) | undefined;
  /**
   * The page's error reporter: an exception of the Playroom at a page owner's own event (its interface, the hosted
   * script, Debug's rewind, the page-wide trace and random settings), reported for the activation live at that event.
   * Activation work never takes it: it reports to its own origin (`reportActivationError`).
   */
  function reportPageError(error: unknown) {
    const origin = activationRun.current();
    // Between a loss and the next Start no activation lives to stop: the error is only logged.
    if (!isDisposed() && !activationRun.admits(origin))
      console.error("[playroom] host error", error);
    reportActivationError(origin, error);
  }
  const activation = shallowRef<Activation | null>(null);
  // The plan the click's Start or Continue runs, with the host that gave its token (its recipe's `held`), from the click
  // until its session shows: what Debug's random control follows meanwhile, while neither a prepared activation nor a
  // shown session names it. A replacement, a loss, Stop, an error stop or the unmount ends it (`beginning`).
  const beginningPlan = shallowRef<{ readonly plan: string; readonly issuer: PlayerBridge } | null>(
    null,
  );
  let activationToken = 0;
  // The Debug settings of the Start or Continue sent whose session is not shown yet, in order, from the one it was sent
  // with; its handoff applies them before its view (`startFrom`). The token's move drops them.
  let beginningModes: boolean[] | null = null;
  /**
   * The token's one writer: an error stop, a lost connection and a supersession (a preparation, an activation, an end)
   * each take a new one before they change `halting`, `hostError` or `lost`, so an answer accepted under the previous
   * token sees that its session stopped or was replaced even when the terminal level went back before it looked.
   */
  function nextEpoch(): number {
    activationToken += 1;
    beginningModes = null;
    // The work that must happen as the token moves (`onEpoch`) runs now, not when the level is next read: a stop that a
    // replacement retires before anything looked still ends it. Each piece runs alone; a failure goes to the
    // diagnostics, never to an error stop, which would take another token.
    for (const work of epochWork)
      try {
        work();
      } catch (error) {
        reportDiagnostic({
          code: "epoch-work-failed",
          message: error instanceof Error ? error.message : String(error),
        });
      }
    return activationToken;
  }
  const epochWork = new Set<() => void>();
  // A Continue under way in the host, whose session no other activation may let run on; see `supersede`.
  let continuing: PlayerSession | null = null;
  // The Start or Continue still beginning over the bridge. A later activation begins only once it settled, so the
  // obsolete one's requests are posted before the replacement's. The outcome does not rest on that order:
  // `supersede` halts an obsolete Continue on receipt, and the host refuses its later requests (#2365).
  let begunInFlight: Promise<void> | null = null;
  // The session that Start or Continue is beginning, once the host names it; an error stop stops at it.
  let sessionBeginning: Promise<PlayerSession | SessionTarget> | null = null;
  /** The last error stop that waits for a Start still beginning (`stopLateStart`), with its stop token and error. */
  let lateStop: {
    readonly starting: Promise<PlayerSession | SessionTarget>;
    readonly stop: number;
    readonly name: string;
  } | null = null;
  /**
   * A new activation, preparation or end replaces the one under way: a Continue still beginning is halted in the host,
   * so its queued requests, such as binding an obsolete session to its run, are refused without effect.
   */
  function supersede() {
    nextEpoch();
    nextPreparation();
    // A pending error stop is retired with the activation it stopped; the replacement's input runs.
    halting.value = false;
    const obsolete = continuing;
    continuing = null;
    beginningPlan.value = null;
    if (obsolete !== null) void bridgeOf(obsolete).halt(obsolete);
  }
  // The latest Start, which the start page offers again where no kept session goes on, as after the end dialog or an
  // import that replaced the saved data, and which the debug room's restarts run.
  const lastStart = shallowRef<PlayerSessionStart | null>(null);
  // The source text of each file of the script Start runs, by path, when its host supplied it.
  let scriptSources: ReadonlyMap<string, string> = new Map();
  // A Start waiting for its read of the stored values or for the camera, or a Continue waiting for the camera, already
  // owns its view of the stored values, although its session is not published yet; a restored one may still write them.
  const beginning = ref(false);
  // The prepared Start's arm. The click takes it before any camera or storage wait.
  const startStepping = ref(false);
  /**
   * Shows the explicit Start control for a new session; `create` runs only on activation, so no statement executes
   * on page load and the click is the user activation later audible playback relies on. `sources`, the text of the
   * script's files by path, lets the error dialog show a failing line; a later `prepare` without them keeps them.
   */
  function prepare(create: PlayerSessionStart, sources?: ReadonlyMap<string, string>) {
    lastStart.value = create;
    if (sources !== undefined) scriptSources = sources;
    prepareStart(create);
  }
  /**
   * Shows Start for `create`, with `outdated`, why the kept session cannot continue, on the start page, and `recheck`,
   * what its click runs first.
   */
  function prepareStart(
    create: PlayerSessionStart,
    outdated?: Problem,
    recheck?: (owns: () => boolean) => Promise<boolean>,
  ) {
    supersede();
    beginning.value = false;
    startStepping.value = false;
    // A Continue this Start replaces lets its keep's recording go (`PageRecorder.prepare`).
    void options.recorder?.unprepare();
    // A new session needs its own camera; a superseded acquisition never stays open.
    camera.release();
    activation.value = startRecipe(create, outdated, recheck);
    prepareActivation();
  }
  /** The Start of `create`, with `outdated`, why the kept session cannot continue, and `recheck`, for the start page. */
  function startRecipe(
    create: PlayerSessionStart,
    outdated?: Problem,
    recheck?: (owns: () => boolean) => Promise<boolean>,
  ): Activation {
    return {
      kind: "start",
      held: { plan: create.plan, issuer: create.issuer },
      begin: (origin, sent, step, chosen) => startedSession(create, step, origin, sent, chosen),
      ...(outdated === undefined ? {} : { outdated }),
      ...(recheck === undefined ? {} : { recheck }),
    };
  }
  /**
   * Prepares in a task of its own what the activation would otherwise compute within the click (#1707): the zone the
   * browser's settings name, which Start and Continue still capture anew.
   */
  function prepareActivation() {
    if (options.temporalContext !== undefined) return;
    const token = activationToken;
    setTimeout(() => {
      if (isDisposed() || token !== activationToken) return;
      try {
        playerTemporalContext();
      } catch {
        // Start and Continue capture it themselves and report what fails.
      }
    }, 0);
  }
  /**
   * What Start and Continue record about the player now: the zone and presentation, then the wall clock, sampled last so
   * that resolving the zone does not age it.
   */
  function temporalCapture(): TemporalCapture {
    if (clicked !== null) {
      if ("error" in clicked) throw clicked.error;
      return clicked.capture;
    }
    return sampleTemporalCapture();
  }
  function sampleTemporalCapture(): TemporalCapture {
    const temporalContext = resolveTemporalContext();
    return { temporalContext, wallClockMs: Date.now() };
  }
  /** `temporalCapture()`'s result, sampled once, or what sampling threw. */
  type ClickSample = { readonly capture: TemporalCapture } | { readonly error: unknown };
  function sampleClick(): ClickSample {
    try {
      return { capture: sampleTemporalCapture() };
    } catch (error) {
      return { error };
    }
  }
  /**
   * The capture of the activation's click while its `begin` runs (#1886): Start's options and Continue's `begin` record
   * it through `temporalCapture()`, whatever the activation waited for since the click.
   */
  let clicked: ClickSample | null = null;
  /**
   * Shows the explicit Continue control for a restored session; its execution, time and media resume only then.
   * Continue records the wall clock and the player's zone and presentation as they are now.
   */
  function prepareRestore(restored: PlayerSession, keep?: ContinuedKeep) {
    supersede();
    beginning.value = false;
    camera.release();
    activation.value = continueRecipe(restored, keep);
    options.recorder?.prepare(keep);
    prepareActivation();
  }
  /** The Continue of `restored`, kept as `keep`. */
  function continueRecipe(restored: PlayerSession, keep?: ContinuedKeep): Activation {
    return {
      kind: "continue",
      held: { plan: restored.planToken, issuer: restored.connection },
      begin: (origin, sent) => {
        continuing = restored;
        // Only the activation that began it goes on after each reply: a replaced one touches no run.
        const owner = activationToken;
        return continueRestored(sessionTarget(restored, origin, activationRun), origin, {
          randomIssued: () => random.issuedRandom() !== undefined,
          owned: () => {
            if (isDisposed() || owner !== activationToken || !activationRun.admits(origin))
              throw new Error("A replaced Continue goes no further.");
          },
          capture: () => temporalCapture(),
          tracing: () => tracingIntent(),
          debugModeOn: () => debugModeOn(),
          sent,
          prepareControl: (target) => {
            const continued = sessionOf(target);
            return random.prepareControl({
              plan: continued.planToken,
              issuer: continued.connection,
            });
          },
          adopt: (target, run) => adoptRandom(sessionOf(target), run),
          oweDebugMode: (target) => random.oweDebugMode(sessionOf(target).id),
          oweContinue: (target, capture) => random.oweContinue(sessionOf(target).id, capture),
          quiet: (error) => endsQuietly(error) || isDisposed() || stopped.value,
          report: (run, error) => reportActivationError(run, error),
        });
      },
      restored,
      ...(keep === undefined ? {} : { keep }),
    };
  }
  /**
   * Runs the prepared Start or Continue; call it from the activating click. It first requests the session camera where
   * `withCamera` below says, so any browser permission request happens here, before ordinary script execution; a camera
   * failure never prevents the session from starting. After the engine's connection was lost, the click is the
   * player's choice of what the stop offers; its camera request comes before the connection is replaced (`recover`).
   */
  async function activate(begun?: StartChoice) {
    const pending = activation.value;
    const kind = pending?.kind ?? (lost.value ? (recoveryOffer.value?.offer ?? null) : null);
    if (kind === null || clearing().value || importing().value) return;
    // The click takes the prepared Start's arm, before any wait; a later Debug off leaves it to the handoff.
    const step = pending?.kind === "start" && debugModeOn() && startStepping.value;
    startStepping.value = false;
    activation.value = null;
    // The activation it replaces, such as a Continue still beginning, goes.
    supersede();
    // After a loss, the recovery names its fresh plan once it has one.
    beginningPlan.value = lost.value ? null : (pending?.held ?? null);
    const token = activationToken;
    clickKind = kind;
    clickRecheck = pending?.recheck ?? (lost.value ? offerRecheck : undefined);
    // A Start plays the release latest at its press (#6334): its choice begins now, before any wait, or at its button
    // (`begun`, Debug's Reload and Reset), and is carried.
    const chosen = kind === "start" ? (begun ?? lastStart.value?.fresh?.()) : undefined;
    // docs/SECURITY.md states this gate; a Continue's camera fact is its page's last Start's (`remember`).
    const withCamera = options.capabilities?.camera === true && lastStart.value?.camera !== false;
    // Start reads the stored values again, which another tab may have changed since they were read; Continue goes on
    // with its session's own view of them.
    const reading = kind === "start" && hasScriptStorage();
    // Everything the browser allows only within the player's click runs here, before any await. Retire the
    // previous session first: its elements return to the pool before priming, so the new session never receives an
    // element the browser still blocks. `beginning` keeps the screen on from the click (`useScreenWakeLock`).
    session.value = null;
    device.reset();
    primeAudio();
    beginning.value = true;
    // What it records of the click (#1886) is sampled now, before anything it waits for; with the camera, as at the fork,
    // once the camera answered, and still before the stored values are read or another activation is waited for.
    let sample = withCamera ? null : sampleClick();
    if (!withCamera && !reading) {
      // `takePhoto()` is unconfigured (settled before `open` returns): nothing waits but the host's replies.
      void camera.open(false);
      captures.reset();
      try {
        if (begunInFlight !== null) {
          await begunInFlight;
          if (isDisposed() || token !== activationToken) return;
        }
        await beginClicked(pending, kind, token, sample ?? sampleClick(), step, chosen);
      } finally {
        if (token === activationToken) beginning.value = false;
      }
      return;
    }
    let opened = false;
    let failed = true;
    try {
      opened = await camera.open(withCamera);
      if (opened && !isDisposed() && token === activationToken) sample ??= sampleClick();
      if (opened && reading && !isDisposed() && token === activationToken)
        await loadScriptStorage();
      failed = false;
    } finally {
      // It stays set for a Start that goes on, so the lock asked for in the click is kept; a superseding prepare already
      // reset it for its own activation.
      if (token === activationToken && (failed || !opened || isDisposed())) beginning.value = false;
    }
    // Replaced, re-prepared, or unmounted while it waited: an obsolete session never starts.
    if (!opened || isDisposed() || token !== activationToken) return;
    captures.reset();
    try {
      if (begunInFlight !== null) {
        await begunInFlight;
        if (isDisposed() || token !== activationToken) return;
      }
      await beginClicked(pending, kind, token, sample ?? sampleClick(), step, chosen);
    } finally {
      if (token === activationToken) beginning.value = false;
    }
  }
  /** Begins what the click chose: the prepared activation, or after a loss, the recovery of `kind`. */
  function beginClicked(
    pending: Activation | null,
    kind: "start" | "continue",
    token: number,
    sample: ClickSample,
    step: boolean,
    chosen?: StartChoice,
  ): Promise<void> | void {
    if (lost.value) return recover(kind, token, sample, clickRecheck, chosen);
    if (pending === null) return;
    if (pending.recheck === undefined) return startFrom(pending, sample, step, chosen);
    // What the check offers instead replaces this activation; it issues no store call once this click no longer owns
    // the page (a write already admitted completes, #4524).
    return pending
      .recheck(() => !isDisposed() && token === activationToken)
      .then((goesOn) => {
        if (goesOn && !isDisposed() && token === activationToken)
          return startFrom(pending, sample, step, chosen);
      });
  }
  /**
   * The recovery after a loss, a click's or the Playroom's own (`restartBySelf`). A changed camera fact, or a kept
   * session a click's check refuses, shows Start; a click's failure before the begin offers the choice again. The own
   * restart's failure opens the dialog, with Start again only where another page's save replaced the run's own, else
   * Continue; `lose` decides its form when a connection loss interrupts the restart.
   */
  async function recover(
    kind: "start" | "continue",
    token: number,
    sample: ClickSample,
    recheck?: (owns: () => boolean) => Promise<boolean>,
    chosen?: StartChoice,
  ) {
    const owns = () => !isDisposed() && token === activationToken;
    // The fresh connection this recovery took: the Playroom's once its session shows or the start page offers Start.
    let candidate: PlayerBridge | null = null;
    try {
      await keptOwner().settleKeepWork();
      if (!owns()) return;
      const replacement = await connection.replace();
      candidate = replacement.host;
      // A Start's choice (#6334) settles first, the fresh connection's first preparation: the release it gives, else
      // the remembered source, which a Continue prepares, the lost run's own.
      const chose = kind === "start" && chosen !== undefined ? await chosen(owns) : null;
      if (!owns()) return;
      const offered = lastStart.value?.camera;
      let create: PlayerSessionStart;
      if (chose !== null) {
        adoptChoice(chose);
        beginningPlan.value = { plan: chose.start.plan, issuer: chose.start.issuer };
        create = chose.start;
      } else {
        const prepared = await connection.prepareAgain(replacement.host);
        if (!owns()) return;
        const result = prepared.result.kind === "prepared" ? prepared.result : undefined;
        if (result === undefined || lastStart.value === null)
          throw new Error("The Tease was not prepared again.");
        const { plan } = result;
        keptOwner().rebindScript(plan);
        // A generated build is fetched again and may have changed since: the Start takes the fresh plan's camera fact.
        // If the offered Start omitted the fact, recovery keeps it absent.
        create = {
          ...lastStart.value,
          plan,
          issuer: prepared.issuer,
          ...(offered === undefined ? {} : { camera: result.metadata.camera }),
          keys: result.metadata.keys,
        };
        lastStart.value = create;
        beginningPlan.value = { plan: create.plan, issuer: create.issuer };
      }
      // The click requested the camera, or not, by the offered plan's fact; a plan whose fact differs needs its own
      // Start.
      if (create.camera !== offered) {
        endRecovery();
        prepareStart(create, undefined, recheck);
        return;
      }
      let recipe: Activation;
      if (kind === "continue") {
        const found = await keptOwner().restoreForRecovery();
        if (!owns()) {
          if (found !== null && "session" in found) bridgeOf(found.session).release(found.session);
          return;
        }
        if (found === null || !("session" in found)) {
          // The fresh engine refused the save, left its restore unanswered, or found another page's save in its place:
          // the Playroom's own restart failed. Only that replaced save is gone for good; a refusal may pass, as Debug's
          // form loads again, and its explanation stands in Technical details until a Continue meets it again.
          if (found !== null && restarting?.token === token) {
            failedAttempt(
              restarting,
              new Error(
                found.replaced === true
                  ? "The session saved for this Tease isn't the one that was playing."
                  : refusalText(found.outdated),
              ),
            );
            return ownRestartFailed(found.replaced !== true);
          }
          endRecovery();
          prepareStart(create, found?.outdated, found?.recheck);
          return;
        }
        // The session the loss stopped goes on: its chat is the one shown before.
        beginningPlan.value = { plan: found.session.planToken, issuer: found.session.connection };
        restarts.restoring(found.lostAction);
        recipe = { ...continueRecipe(found.session, found.keep), sameChat: true };
        // Its recording is decided as a reload's Continue's is; a check not read by the click takes a new root.
        options.recorder?.prepare(found.keep);
      } else {
        // A Start offered with a check runs it on the fresh connection; what it offers instead ends the recovery.
        if (recheck !== undefined) {
          const goesOn = await recheck(owns);
          if (isDisposed()) return;
          if (!goesOn) return endRecovery();
          if (!owns()) return;
        }
        recipe = startRecipe(create);
      }
      // The Playroom's own restart keeps the stopped session as it was, taking no input, until the restored one shows.
      if (restarting?.token !== token) endRecovery();
      // Until its session shows, a begin the fresh host refuses offers the same choice again (`beginFailed`).
      recoveryBegin = activationToken;
      // The choice is settled: the Start plays `create`.
      await startFrom(recipe, sample, false, chosen === undefined ? undefined : async () => null);
    } catch (error) {
      if (!owns()) return;
      console.error("[playroom] host error", error);
      const ownRestart = restarting?.token === token ? restarting : null;
      failedAttempt(ownRestart, error);
      if (ownRestart !== null) {
        ownRestartFailed(true);
        return;
      }
      // The click cleared the session: the choice shows again on the start page.
      recoveryShown.value = { kind, shown: true };
      offer.value = kind;
    } finally {
      // Every way out that leaves the Playroom lost (a failure, a refused begin, another loss) gives up what the recovery
      // acquired: its fresh connection, and while it still owns the click, its camera, which no stop releases while the
      // Playroom stays stopped. An unmount gives the connection up at the disposal, which a held reply never reaches.
      if (lost.value) {
        if (candidate !== null) connection.giveUp(candidate);
        if (owns()) camera.release();
      }
    }
  }
  /**
   * An attempt to restart failed by `error`, the Playroom's own (`own`) or the player's: a record of its own, which Details
   * lists, and what the stop dialog names.
   */
  function failedAttempt(own: typeof restarting, error: unknown) {
    const failure = {
      name: error instanceof Error ? error.name : "Error",
      message: error instanceof Error ? error.message : String(error),
    };
    // The Playroom's own restart failed: the dialog over the session it was restarting names why, not the loss. After
    // the player's Stop nothing reported an error yet: this one is what the stop dialog names.
    if (own !== null) lossError.value = null;
    lossError.value ??= failure;
    restarts.attemptFailed(own?.record ?? null, {
      error: failure,
      code: errorCode(error),
      facts: workerLoss.value,
      at: Date.now(),
      outcome: "failed",
    });
  }
  /**
   * The Playroom's own restart failed with an error, or the fresh engine refused or left unanswered the run's own save,
   * or another page's save replaced it (#6393): the dialog over the session it was restarting. While the run's own save
   * is kept (`saved`), "The Playroom couldn't restart this session." with Continue and Exit; else Start again and Exit.
   * A loss during the restart decides its form in `lose`.
   */
  function ownRestartFailed(saved: boolean) {
    restarting = null;
    lossAfter.value = "failedRestart";
    recoveryShown.value = { kind: "kept" };
    offer.value = saved ? "continue" : "start";
    restartStopped();
  }
  /** A begin's failure: the error stop, or, for a recovery's begin, the same offer again, as after a loss. */
  function beginFailed(token: number, origin: Origin, error: unknown) {
    if (recoveryBegin === token) lose(error);
    else reportActivationError(origin, error);
  }
  /**
   * Close of the stop dialog over the session a loss stopped: the start page offers the same recovery in Start's place,
   * as after a recovery click that failed.
   */
  function recoveryToStartPage() {
    const shown = recoveryOffer.value;
    if (shown?.where !== "session") return;
    // Exit leaves the session: its restarts and their rows end.
    restarts.end();
    session.value = null;
    recoveryShown.value = { kind: shown.offer, shown: true };
  }
  /** The connection was replaced: the stop and its offer end. */
  function endRecovery() {
    // A restart of the Playroom's own that ends here, as at a camera fact the fresh plan changed, showed no session: the
    // stopped session it kept shown goes with its work, as the start page takes its place.
    if (restarting !== null) {
      restarts.stopped(restarting.record);
      session.value = null;
    }
    restarting = null;
    lost.value = false;
    lossError.value = null;
    workerLoss.value = null;
    recoveryShown.value = null;
    offer.value = null;
    lossAfter.value = null;
  }
  /**
   * The session `create` starts over the bridge (`start`): its held plan, or the one the press chose (`chosen`, else
   * `fresh` now), prepared here, with the options it reads now, the click's capture among them, and Debug as it is now.
   * It carries its Playroom's random ownership, as only a Start does; a restore takes it at its adoption. `armed`: the
   * click's arm, so the session stops before its first statement.
   */
  function startedSession(
    create: PlayerSessionStart,
    armed: boolean,
    origin: RunOrigin,
    sent: () => void,
    chosen?: StartChoice,
  ): Promise<PlayerSession> {
    // Every Start, in either room, gives its session a seed of its own (#4339); Debug as it is when it is sent.
    const fixed = { ...create.options(), seed: startSeed() };
    const step = armed ? ({ step: true } as const) : undefined;
    const run = (start: PlayerSessionStart) => {
      const begin = () => {
        // After the form's wait, only the activation that began it goes on.
        if (!activationRun.admits(origin))
          return Promise.reject(new Error("A replaced Start goes no further."));
        // A token names a plan only in the host that gave it.
        if (start.issuer !== requireBridge())
          return Promise.reject(
            new Error("The script was prepared in a host the Playroom no longer uses."),
          );
        sent();
        const options = { ...fixed, debugMode: debugModeOn() };
        return requireBridge().start(start.plan, options, true, startRandom(), origin.begin, step);
      };
      // With Choose outcomes on, the Start carries the control for its own plan, given once that plan's debug form is
      // loaded (`useRandomControl`'s `effectiveRandom`): it awaits that form where its reply has not come yet.
      const controlled = random.prepareControl(start);
      return typeof controlled === "boolean" ? begin() : controlled.then(begin);
    };
    // A Start plays the script that is latest at its press (#6334), chosen then (`activate`); another one is prepared
    // now and becomes the page's while this Start still owns the page.
    const token = activationToken;
    const owned = () => !isDisposed() && token === activationToken && activationRun.admits(origin);
    const choice = chosen ?? create.fresh?.();
    if (choice === undefined) return run(create);
    return choice(owned).then((found) => {
      if (!owned()) return Promise.reject(new Error("A replaced Start goes no further."));
      if (found === null) return run(create);
      adoptChoice(found);
      beginningPlan.value = { plan: found.start.plan, issuer: found.start.issuer };
      // The click asked for the camera by the offered plan's fact: a plan whose fact differs needs its own Start.
      if (found.start.camera !== create.camera) {
        prepareStart(found.start);
        return Promise.reject(new Error("A Start of another camera fact goes no further."));
      }
      return run(found.start);
    });
  }
  /** A Start or committed import adopts the same publication for play, media and Worker recovery. */
  function adoptChoice(found: PreparedRelease) {
    keptOwner().rebindScript(found.start.plan);
    found.remember();
    lastStart.value = found.start;
    scriptSources = found.sources;
  }
  // Where the page records, each Start begins a recording of its own, and a Continue goes on in its keep's where it can
  // (docs/DEBUGGER.md "Recording").
  const beginRecording = (pending: Activation): void =>
    options.recorder?.begin(pending.kind === "continue" ? pending.keep : undefined);
  /**
   * Starts the prepared session; an exception of the Playroom while it begins is reported, with what was recorded. A
   * session the host starts at once shows within the activating click; one that begins over the bridge shows once its
   * first publication arrives, unless it was replaced, re-prepared, or unmounted meanwhile.
   */
  function startFrom(
    pending: Activation,
    sample: ClickSample,
    step = false,
    chosen?: StartChoice,
  ): Promise<void> | void {
    const token = activationToken;
    // The engine's host may answer `ready` after the click, which this waits for.
    if (bridgeNow() === null)
      return currentConnection().then(() => {
        if (!isDisposed() && token === activationToken)
          return startFrom(pending, sample, step, chosen);
      });
    hostError.value = null;
    workerLoss.value = null;
    // The activation's run begins before anything of it can fail, retiring the one before it.
    const origin = activationRun.begin(bridgeNow()!);
    const owned = () => !isDisposed() && token === activationToken && activationRun.admits(origin);
    // `beginningModes`, from the request's send on.
    const modes: boolean[] = [];
    const sent = () => {
      if (!owned()) return;
      modes.push(debugModeOn());
      beginningModes = modes;
    };
    let begun: PlayerSession | SessionTarget | Promise<PlayerSession | SessionTarget>;
    // `begin` records the click's capture: it reads it before its first await, a Start in its options.
    clicked = sample;
    beginRecording(pending);
    try {
      begun = pending.begin(origin, sent, step, chosen);
    } catch (error) {
      beginFailed(token, origin, error);
      return;
    } finally {
      clicked = null;
    }
    if (!(begun instanceof Promise)) return started(pending, sessionOfBegun(begun), origin);
    sessionBeginning = begun;
    // Its terminal reaction, the begin's own: the session goes on only for its live activation, while that is still the
    // one begun; an obsolete activation's failure stops nothing, and the session that replaced it goes on.
    const handlers: ReplyHandlers<PlayerSession | SessionTarget> = {
      done: (next) => {
        if (!isDisposed() && token === activationToken)
          started(pending, sessionOfBegun(next), origin);
        return undefined;
      },
      failed: (error) => {
        if (!isDisposed() && token === activationToken) beginFailed(token, origin, error);
        return undefined;
      },
    };
    // The handoff: the settings given meanwhile, in order, then the view, in the same turn as the last one's reply.
    const handoff = async (next: PlayerSession | SessionTarget) => {
      const begunSession = sessionOfBegun(next);
      for (let index = 0; owned() && index < modes.length; index++)
        await settleBeginningDebugMode(begunSession, modes[index]!, owned);
      if (!owned()) return;
      beginningModes = null;
      const current = bridgeOf(begunSession).latest(begunSession) ?? begunSession;
      activationRun.settle(origin, { ok: true, value: current }, handlers);
    };
    const settled = begun
      .then(handoff)
      .catch((error: unknown) => activationRun.settle(origin, { ok: false, error }, handlers));
    begunInFlight = settled;
    void settled.finally(() => {
      if (begunInFlight === settled) begunInFlight = null;
      if (sessionBeginning === begun) sessionBeginning = null;
    });
    return settled;
  }
  function started(pending: Activation, next: PlayerSession, origin: RunOrigin) {
    recoveryBegin = null;
    if (continuing?.id === next.id) continuing = null;
    beginningPlan.value = null;
    // showSession settles pending draws through the live session's queue, which refuses work while lost.
    if (pending.kind === "continue" && restarting?.token === activationToken) {
      restarting = null;
      endRecovery();
    }
    showSession(next, origin, { sameChat: pending.sameChat === true });
    if (pending.kind === "continue") restarts.restarted();
    if (pending.kind === "start") {
      restarts.end();
      keptOwner().forgetKeptPoint();
      keptOwner().forgetPresentation();
    }
  }

  return {
    activationRun,
    /** The plan the click's Start or Continue runs while it begins, before its session shows; else `null`. */
    beginningPlan: (): { readonly plan: string; readonly issuer: PlayerBridge } | null =>
      beginning.value && !isDisposed() ? beginningPlan.value : null,
    hostError,
    lost,
    lossError,
    workerLoss,
    recoveryOffer,
    lossAfter,
    /**
     * Every loss while the page is open, a held one once it took its turn, which the restart rows' Details show, and
     * whether Details is open.
     */
    restartLog: restarts.log,
    restartDetailsOpen: restarts.detailsOpen,
    /** The session ended without a loss: its restarts and their rows go; the page's log stays. */
    endRestarts: () => restarts.end(),
    stopByPlayer,
    recoveryToStartPage,
    stopDialogOpened,
    halting,
    reportActivationError,
    reportPageError,
    lose,
    activation,
    beginning,
    startStepping,
    /** Gives `on` to the Start or Continue sent and not shown yet, if any (`beginningModes`). */
    recordBeginningDebugMode: (on: boolean) => void beginningModes?.push(on),
    lastStart,
    adoptChoice,
    supersede,
    /** The current activation token (`nextEpoch`): an answer's session ended or was replaced when it moved. */
    epoch: (): number => activationToken,
    /**
     * Registers synchronous work for every move of the token (an error stop, a lost connection, a supersession), run
     * inside the move, before the level changes; the returned function removes it. The work calls no session API.
     */
    onEpoch(work: () => void): () => void {
      epochWork.add(work);
      return () => void epochWork.delete(work);
    },
    prepare,
    prepareStart,
    prepareRestore,
    activate,
    temporalCapture,
    /** Remembers the Start a preparation of the script offers, and the source text of its files. */
    remember(create: PlayerSessionStart, sources?: ReadonlyMap<string, string>) {
      lastStart.value = create;
      if (sources !== undefined) scriptSources = sources;
    },
    /** The source text of a file of the script, or `null` when its host did not supply it. */
    scriptSource: (path: string): string | null => scriptSources.get(path) ?? null,
  };
}
