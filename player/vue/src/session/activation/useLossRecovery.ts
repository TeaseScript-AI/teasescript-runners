import { computed, shallowRef, watch, type Ref } from "vue";
import type { DebugView, DebugViewRequest } from "../../../../debug/debug-view.js";
import type { RecoveryWorker } from "../../../../debug/recovery-worker/recovery-client.js";
import type { PageRecorder } from "../../../../persistence/debug-recording/page-recorder.js";
import type {
  LossCut,
  RecordingLoss,
} from "../../../../persistence/debug-recording/recording-loss.js";
import type { RecoveredAt } from "../../../../debug/recovery-worker/recovery-protocol.js";
import type { PlayerSession } from "../../../../runtime/runtime-view.js";

/*
 * Debug after a lost engine Worker (docs/DEBUGGER.md "Recording"; #3040 design round 11): the loss reserves the page's
 * recording, Debug's first view of the stopped session it does not hold (`useDebugView`) starts one recovery Worker on
 * its cut, and Debug then reads that Worker's point only where it is exactly the publication the page shows.
 */

/** What recovery needs from the Playroom's session composable. */
interface LossRecoveryHost {
  readonly recorder: PageRecorder | undefined;
  /** A recovery Worker, or `null` where none can start. */
  readonly openWorker: () => RecoveryWorker | null;
  readonly session: Readonly<Ref<PlayerSession | null>>;
  /** The activation token now (`nextEpoch`). */
  readonly epoch: () => number;
  /** The room shown. */
  readonly room: () => "normal" | "debug";
}

/** One loss's reservation, the session it stopped at, and the Worker recovering it once Debug asked. */
interface Held {
  readonly loss: RecordingLoss;
  readonly session: PlayerSession;
  readonly epoch: number;
  readonly room: "normal" | "debug";
  worker: RecoveryWorker | null;
}

export function useLossRecovery(host: LossRecoveryHost) {
  // The loss reserved, until revoked.
  const held = shallowRef<Held | null>(null);
  // The loss whose recovery Worker is searching for its point, until it is shown or comes to nothing.
  const searching = shallowRef<Held | null>(null);
  /** The loss whose recovered point Debug reads: its reservation's, while the page shows that session. */
  const inspected = shallowRef<Held | null>(null);
  // The stopped session whose search ended without its point, while the page shows it.
  const unavailable = shallowRef<PlayerSession | null>(null);

  /** The search for `reserved`'s point ended without it, the reservation still held: its point is unavailable. */
  function unfound(reserved: Held): void {
    if (held.value !== reserved) return;
    unavailable.value = reserved.session;
    void revoke();
  }

  /** Whether recovered point `point` of `cut` is introduced: everything the loss saw still stands. */
  const introduces = (reserved: Held, cut: LossCut, point: RecoveredAt): boolean =>
    held.value === reserved &&
    host.recorder?.reserves(reserved.loss) === true &&
    host.epoch() === reserved.epoch &&
    host.room() === reserved.room &&
    host.session.value === reserved.session &&
    point.witness === cut.witness &&
    point.revision === reserved.session.revision;

  /**
   * Starts the reservation's recovery Worker, which reads its cut once settled and then recovers its point. The search
   * ends with the Worker's point, or without one however the Worker ends, from its start on (`RecoveryWorker`).
   */
  function start(reserved: Held): void {
    const worker = host.openWorker();
    if (worker === null) return;
    reserved.worker = worker;
    searching.value = reserved;
    let lent: LossCut | null = null;
    void worker.recovered.then((point) => {
      if (searching.value === reserved) searching.value = null;
      if (point !== null && lent !== null && introduces(reserved, lent, point))
        inspected.value = reserved;
      else unfound(reserved);
    });
    void reserved.loss.cut.then((cut) => {
      // Ends the Worker, whose search then ends without a point.
      if (cut === null || held.value !== reserved) return worker.terminate();
      lent = cut;
      reserved.loss.lend({
        returned: worker.returned,
        return: () => worker.return(),
        end: () => worker.terminate(),
      });
      worker.lease(cut.name, cut.through, cut.activation);
    });
  }

  /**
   * Revokes the loss's reservation, if any: Debug reads it no more, and its Worker ends once its read closed or it is
   * gone, or once the cut it waits for comes to nothing (`start`).
   */
  function revoke(): Promise<void> {
    const reserved = held.value;
    held.value = null;
    searching.value = null;
    inspected.value = null;
    return reserved !== null && host.recorder?.reserves(reserved.loss) === true
      ? host.recorder.revokeLoss()
      : Promise.resolve();
  }
  // The stopped session no longer shown, as when the loss's dialog gives way to the start page: nothing is left to view.
  watch(host.session, (shown) => {
    if (held.value !== null && shown !== held.value.session) void revoke();
    if (shown !== unavailable.value) unavailable.value = null;
  });

  return {
    /**
     * Where Debug's recovery stands: a loss reserved, its point being searched for, that point inspected, or not found
     * for the session shown; else `null`.
     */
    stage: computed(() =>
      inspected.value !== null
        ? "inspected"
        : searching.value !== null
          ? "searching"
          : unavailable.value !== null && unavailable.value === host.session.value
            ? "unavailable"
            : held.value !== null
              ? "reserved"
              : null,
    ),
    /**
     * The engine's Worker was lost while the Playroom shows `shown`, after the loss's final witnessing: the recording is
     * reserved for its recovery (`PageRecorder.reserveLoss`); the reservation the recorder revokes ends here too.
     */
    lost(shown: PlayerSession | null): void {
      void revoke();
      const loss = shown === null ? null : (host.recorder?.reserveLoss(shown) ?? null);
      if (loss === null || shown === null) return;
      const reserved: Held = {
        loss,
        session: shown,
        epoch: host.epoch(),
        room: host.room(),
        worker: null,
      };
      held.value = reserved;
      void loss.revoked.then(() => {
        if (held.value === reserved) held.value = null;
        if (searching.value === reserved) searching.value = null;
        if (inspected.value === reserved) inspected.value = null;
      });
    },
    revoke,
    /**
     * Debug's view `request` of `session` where it is the session a loss stopped at: the recovered point's, untraced, or
     * `null` until then, the first ask starting its recovery; `undefined` for any other session, which its host answers.
     */
    view(session: PlayerSession, request: DebugViewRequest): Promise<DebugView | null> | undefined {
      const reserved = held.value;
      if (reserved === null || reserved.session !== session) return undefined;
      if (inspected.value === reserved && reserved.worker !== null)
        return reserved.worker.view(request).then((made) => {
          // A point without a view is none to show: its Loading goes, as after a search without one.
          if (made === null && inspected.value === reserved) {
            inspected.value = null;
            unfound(reserved);
          }
          return made;
        });
      if (reserved.worker === null) start(reserved);
      return Promise.resolve(null);
    },
  };
}
