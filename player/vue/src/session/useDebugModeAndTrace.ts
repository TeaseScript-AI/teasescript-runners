import { ref, shallowRef, type Ref } from "vue";
import { BridgeRequestError } from "../../../engine-bridge/client.js";
import type { TracingIntent } from "../../../engine-bridge/player-ops.js";
import type { DebugView, DebugViewRequest } from "../../../debug/debug-view.js";
import {
  admittedDebugView,
  bridgeOf,
  endsQuietly,
  type IssuedDebugView,
  type PlayerBridge,
} from "../../../runtime/player-bridge.js";
import type { PlayerSession } from "../../../runtime/runtime-view.js";
import type { useRuntimeSceneClock } from "./useRuntimeSceneClock";
import type { Origin, useActivationRun } from "./activation/useActivationRun.js";
import { debugModeTransition } from "./debugModeTransition.js";

/*
 * Debug's two switches: the value trace (`debugTracing`, `restartTrace`) and Debug mode, which the script reads; and
 * Debug's views of the session.
 */

/** What Debug mode and the value trace need from the Playroom's session composable. */
interface DebugModeAndTraceHost {
  /** The engine's host now, or `null` before it is ready. */
  readonly bridgeNow: () => PlayerBridge | null;
  readonly isDisposed: () => boolean;
  /** The activation error-stop sink, for an origin's failure. */
  readonly reportActivationError: (origin: Origin, error: unknown) => void;
  /** The page's error reporter, for the page-wide trace's failure. */
  readonly reportPageError: (error: unknown) => void;
  readonly session: Readonly<Ref<PlayerSession | null>>;
  readonly stopped: Readonly<Ref<boolean>>;
  readonly activationRun: ReturnType<typeof useActivationRun>;
  readonly publishOwned: (next: PlayerSession) => PlayerSession | null;
  readonly keepSessionLater: () => void;
  readonly copyToDebugRoom: () => Promise<void>;
  /** The scene clock, read when used. */
  readonly clock: () => ReturnType<typeof useRuntimeSceneClock>;
  /** The room shown, read when used. */
  readonly room: () => Readonly<Ref<"normal" | "debug">>;
  /** Whether the script has its own saved data, read when used. */
  readonly hasNormalStorage: () => boolean;
  /** Whether a restored state is inspected, read when used. */
  readonly inspecting: () => Readonly<Ref<boolean>>;
  /** The prepared Start or Continue, read when used. */
  readonly activation: () => Readonly<Ref<unknown>>;
  /** The activation token now, and the one the shown session was shown under. */
  readonly epoch: () => number;
  readonly shownEpoch: () => number;
  /** Gives a setting to the Start or Continue sent whose session is not shown yet, which applies it before its view. */
  readonly recordBeginningDebugMode: (on: boolean) => void;
  /** Disarms the prepared Start. */
  readonly disarmStart: () => void;
  /** Owes `session` its Debug mode, which the host refused at a draw: sent again once the draw is resolved. */
  readonly oweDebugMode: (session: string) => void;
  /** Ends Debug's rewind's hold, the live session shown again, before Debug turns off. */
  readonly leaveRewind: () => void;
  /**
   * Debug's view of `session` where a loss stopped it (`useLossRecovery`'s `view`), or `undefined` for a session its host
   * answers.
   */
  readonly recoveredView: (
    session: PlayerSession,
    request: DebugViewRequest,
  ) => Promise<DebugView | null> | undefined;
}

export function useDebugModeAndTrace({
  bridgeNow,
  isDisposed,
  reportActivationError,
  reportPageError,
  session,
  stopped,
  activationRun,
  publishOwned,
  keepSessionLater,
  copyToDebugRoom,
  clock,
  room,
  hasNormalStorage,
  inspecting,
  activation,
  epoch,
  shownEpoch,
  recordBeginningDebugMode,
  disarmStart,
  oweDebugMode,
  leaveRewind,
  recoveredView,
}: DebugModeAndTraceHost) {
  // The value trace Debug last asked for (`setDebugTracing`; DEBUGGER.md "Playroom Debug"). `traceId` names the host's
  // trace once the host answered one.
  const debugTracing = ref(false);
  const traceId = shallowRef<number | null>(null);
  // Counts this Playroom's tracing changes, so a reply of an older one sets no `traceId`.
  let tracingToggles = 0;
  // Whether `debugTracing` waits to be sent, until the host is reachable. Only the latest setting goes, and only while
  // this Playroom lives.
  let pendingTracing = false;
  // This Playroom's newest tracing intent sent, with its serial from the connection (`nextTracingIntent`), which both
  // tracing requests carry (`TracingIntent`).
  let lastIssued: TracingIntent | undefined;
  /** This Playroom's newest tracing intent sent, or `undefined` before any. */
  const tracingIntent = () => lastIssued;
  /** Sends tracing `on`, with the connection's next serial. */
  function issueTracing(host: PlayerBridge, on: boolean) {
    const intent = { on, intent: host.nextTracingIntent() };
    lastIssued = intent;
    return host.client.request("debugTracing", intent);
  }
  /** Sends the pending tracing setting, while this Playroom lives. */
  function flushTracing(host: PlayerBridge) {
    if (!pendingTracing || isDisposed()) return;
    pendingTracing = false;
    const toggle = tracingToggles;
    issueTracing(host, debugTracing.value).then(
      (reply) => {
        const now = reply.result.traceId;
        if (toggle === tracingToggles && !isDisposed()) traceId.value = now;
      },
      (error: unknown) => {
        if (!endsQuietly(error) && !isDisposed()) reportPageError(error);
      },
    );
  }
  /**
   * A Debug view of the shown session, made in the host (`debugView`), from its value trace or, without one, from what
   * the session holds, or for a session a loss stopped at, of its recovered point: the reply names the revision and
   * trace it shows, which its caller compares on arrival. `null` without a shown session, or for one that no longer
   * shows or the host no longer holds; it never rejects. Counts go as `admittedDebugView` admits them.
   */
  function debugView(
    request: DebugViewRequest,
    issuer: PlayerSession["lineage"] | null = null,
  ): Promise<IssuedDebugView | null> {
    const current = session.value;
    if (current === null) return Promise.resolve(null);
    // The recovered runner numbers its calls as it replayed them: of the page counts, globals' alone apply to it.
    const recovered = recoveredView(current, admittedDebugView(current, request, null));
    if (recovered !== undefined)
      return recovered.then((view) =>
        view === null || session.value !== current ? null : { ...view, issuer: current.lineage },
      );
    // Its origin is the activation live as it is asked: a captured-origin report (`reportActivationError`).
    const origin = activationRun.current();
    return bridgeOf(current)
      .debugView(current, request, issuer)
      .then(
        (view) => (session.value?.lineage === current.lineage ? view : null),
        (error: unknown) => {
          // A session the host released meanwhile has nothing to read; any other failure is the Playroom's error stop,
          // as an op's failure is.
          const gone = error instanceof BridgeRequestError && error.name === "SessionGoneError";
          if (
            !endsQuietly(error) &&
            !gone &&
            !isDisposed() &&
            !stopped.value &&
            session.value?.lineage === current.lineage
          )
            reportActivationError(origin, error);
          return null;
        },
      );
  }
  // Whether Debug is on, which the script reads as `debugMode`.
  let debugMode = false;
  /**
   * Turns Debug on or off for the script. For a script with storage, on in the normal room goes on in the debug room
   * (`copyToDebugRoom`). Off disarms the prepared Start, and the shown session's transition (`debugModeTransition`) runs it
   * on from a statement stop or an armed Step; a Start or Continue sent and not shown yet applies it before its view.
   */
  function setDebugMode(enabled: boolean) {
    if (enabled === debugMode) return;
    if (!enabled) leaveRewind();
    // A catch-up under way finishes first, as one observation, so the change comes no earlier than without it.
    clock().before("debugMode");
    debugMode = enabled;
    if (!enabled) disarmStart();
    recordBeginningDebugMode(enabled);
    if (enabled && room().value === "normal" && hasNormalStorage()) void copyToDebugRoom();
    else applyDebugMode(activationRun.current());
  }
  /**
   * Gives the running session the current Debug state, in a section of its queue behind its admitted work, while the
   * activation, epoch and lineage that showed it own the UI. One that waits for Continue takes it at Continue, and a
   * state Debug's rewind shows for inspection once it is adopted or the session it left is back.
   */
  function applyDebugMode(origin: Origin) {
    const current = session.value;
    if (current === null) return;
    const token = epoch();
    const owned = () =>
      !isDisposed() &&
      activationRun.admits(origin) &&
      epoch() === token &&
      shownEpoch() === token &&
      !inspecting().value &&
      !stopped.value &&
      activation().value === null &&
      session.value?.lineage === current.lineage;
    if (!owned()) return;
    const on = debugMode;
    void clock()
      .section("statementTransition", current, owned, (section) =>
        debugModeTransition(
          section,
          on,
          owned,
          (next) => void publishOwned(next),
          () => oweDebugMode(current.id),
        ),
      )
      .then(
        (changed) => {
          if (changed && owned()) keepSessionLater();
        },
        (error: unknown) => {
          if (!endsQuietly(error) && owned()) reportActivationError(origin, error);
        },
      );
  }

  /**
   * Asks the host to turn Debug's value trace on or off (the return surface's `setDebugTracing`); an unmounted Playroom
   * changes nothing.
   */
  function setDebugTracing(on: boolean) {
    // A change of Debug's waits for no rewind: one is refused while the rewind holds the session.
    if (isDisposed() || on === debugTracing.value || inspecting().value) return;
    debugTracing.value = on;
    traceId.value = null;
    tracingToggles += 1;
    pendingTracing = true;
    if (bridgeNow() !== null) flushTracing(bridgeNow()!);
  }

  return {
    debugTracing,
    traceId,
    tracingIntent,
    flushTracing,
    debugView,
    setDebugTracing,
    setDebugMode,
    applyDebugMode,
    /** Whether Debug is on, which the script reads as `debugMode`. */
    debugModeOn: () => debugMode,
    /** Drops the tracing setting waiting to be sent: the host is unreachable or lost. */
    dropPending() {
      pendingTracing = false;
    },
    /**
     * A fresh connection replaced the lost one: what was issued to the lost host is forgotten, and the tracing setting
     * goes to the fresh one once it is ready; a reply of the lost one sets nothing.
     */
    reconnected() {
      lastIssued = undefined;
      tracingToggles += 1;
      traceId.value = null;
      pendingTracing = debugTracing.value;
    },
    /**
     * Asks, at this Playroom's disposal, for its trace off on `bridge`, if any, when its last tracing request asked for
     * on.
     */
    dispose(bridge: PlayerBridge | null) {
      // A setting not yet sent goes nowhere; a connection already lost takes nothing.
      pendingTracing = false;
      if (lastIssued?.on && bridge !== null) issueTracing(bridge, false).catch(() => {});
      lastIssued = undefined;
    },
  };
}
