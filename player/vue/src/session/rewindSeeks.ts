import type { RecoveryWorker } from "../../../debug/recovery-worker/recovery-client.js";
import { openBridge } from "../../../engine-bridge/client.js";
import type { BuildIdentity } from "../../../engine-bridge/protocol.js";
import type { PageRecorder } from "../../../persistence/debug-recording/page-recorder.js";
import type { RecordingLoss } from "../../../persistence/debug-recording/recording-loss.js";
import { PlayerBridge } from "../../../runtime/player-bridge.js";
import type { PlayerSession } from "../../../runtime/runtime-view.js";

/*
 * Debug's rewind's seeks in a Worker of their own (#3040 row 6, ruling 83880): the first seek of a hold reserves the
 * page's recording as a lost Worker's recovery does (`PageRecorder.reserveSeek`) and lends its cut to one Worker, which
 * reads it once for every seek of the hold; each point found is a session of an engine host of its own there, which the
 * page reaches as a connection of its own.
 */

/** A seek's state for display, and how to let go of it. */
export interface InspectedState {
  readonly session: PlayerSession;
  release(): void;
}

/** What a seek gives: the state, or why there is none (`SeekAnswer`). */
export type SeekResult = InspectedState | "gone" | "failed";

/** What the seeks need of the Playroom. */
export interface RewindSeeksHost {
  readonly recorder: PageRecorder | undefined;
  /** A recovery Worker, or `null` where none can start. */
  readonly openWorker: () => RecoveryWorker | null;
  readonly build: BuildIdentity;
}

export function createRewindSeeks(host: RewindSeeksHost) {
  // The hold's reservation and the Worker it lends the cut to, once its lease was posted; `null` where none could be.
  let lent: {
    readonly loss: RecordingLoss;
    readonly leased: Promise<RecoveryWorker | null>;
  } | null = null;

  /** The Worker of the current hold's lease, reserving the recording at `pinned` for the first seek. */
  function lend(pinned: PlayerSession): Promise<RecoveryWorker | null> {
    const { recorder } = host;
    if (recorder === undefined) return Promise.resolve(null);
    if (lent !== null && recorder.reserves(lent.loss)) return lent.leased;
    // The pin is the store's latest publication, which Return shows: witnessed now, so that the cut reaches it.
    recorder.witness(pinned);
    const loss = recorder.reserveSeek(pinned);
    if (loss === null) return Promise.resolve(null);
    const worker = host.openWorker();
    if (worker === null) {
      void recorder.revokeLoss();
      return Promise.resolve(null);
    }
    const leased = loss.cut.then((cut) => {
      // Ends the Worker, whose seeks then find nothing.
      if (cut === null || lent?.loss !== loss) return (worker.terminate(), null);
      loss.lend({
        returned: worker.returned,
        return: () => worker.return(),
        end: () => worker.terminate(),
      });
      worker.lease(cut.name, cut.through, cut.activation, true);
      return worker;
    });
    lent = { loss, leased };
    return leased;
  }

  return {
    /** Whether the page records on disk, which a seek reads. */
    available: (): boolean => host.recorder?.keepsHistory === true,
    /** The row of the witness of the publication `shown` shows in the recording on disk, or `null`. */
    witnessRow: (shown: PlayerSession): number | null => host.recorder?.witnessRow(shown) ?? null,
    /** Seeks the witness on row `row`, for the hold whose live publication is `pinned`. */
    async seek(row: number, pinned: PlayerSession): Promise<SeekResult> {
      const none = (kind: "gone" | "failed", reason: string): SeekResult => {
        console.error(`[playroom] the rewind found no point (${kind}): ${reason}`);
        return kind;
      };
      const worker = await lend(pinned);
      if (worker === null) return none("failed", "the recording could not be lent at the pin");
      const answer = await worker.seek(row);
      if (answer.kind !== "found") return none(answer.kind, answer.reason ?? "the Worker ended");
      const { client, ready } = openBridge(answer.port, host.build);
      try {
        await ready;
      } catch (error) {
        return none("failed", `its channel did not open: ${String(error)}`);
      }
      const session = new PlayerBridge(client).open(answer.session, answer.introduction);
      return { session, release: () => client.terminate() };
    },
    /** Ends the hold's Worker, its lease asked back first: settles once that read closed or the Worker is gone. */
    end(): Promise<void> {
      const ended = lent;
      lent = null;
      if (ended === null) return Promise.resolve();
      if (host.recorder?.reserves(ended.loss) === true) return host.recorder.revokeLoss();
      return ended.leased.then((worker) => void worker?.terminate());
    },
  };
}

export type RewindSeeks = ReturnType<typeof createRewindSeeks>;
