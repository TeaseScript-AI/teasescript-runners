import type { RecordingCaptureReply } from "../../../../engine-bridge/session-protocol.js";
import type { PlayerBridge } from "../../../../runtime/player-bridge.js";
import type { PlayerSession } from "../../../../runtime/runtime-view.js";

/*
 * The recording up to a Playroom error, one per activation (`useActivationRun`), which a debug export of the stopped
 * session selects: its first settled outcome stays across later stops. When it is captured and how it is let go are
 * `stopped`'s and `retire`'s. The host captures a session of generated code's recording (#3040).
 */

/** The failure recording's state: none yet, a capture under way, or its settled outcome with its ticket. */
type FailureState =
  | { readonly kind: "none" }
  | { readonly kind: "pending"; readonly settled: Promise<void> }
  | { readonly kind: "captured"; readonly bridge: PlayerBridge; readonly ticket: string }
  | { readonly kind: "unavailable" };

const NONE: FailureState = { kind: "none" };
const UNAVAILABLE: FailureState = { kind: "unavailable" };

export function useFailureRecording() {
  let state: FailureState = NONE;
  /** Whether its activation retired: terminal, nothing captures or lands any more. */
  let retired = false;

  /**
   * Settles the capture under way with `reply`, or with `null` for a capture that failed or was lost: the one place a
   * capture's outcome lands. A capture that settles after retirement, or after a first outcome, releases its ticket.
   */
  function settle(bridge: PlayerBridge, reply: RecordingCaptureReply | null): void {
    const ticket = reply?.kind === "captured" ? reply.ticket : null;
    if (retired || state.kind !== "pending") {
      if (ticket !== null) void bridge.releaseRecording(ticket).catch(() => {});
      return;
    }
    state = ticket === null ? UNAVAILABLE : { kind: "captured", bridge, ticket };
  }

  return {
    /**
     * Captures the recording of `stopped`, the session a Playroom error stopped, once per activation: a later stop keeps the
     * first capture. Sent right after the stop's halt, so the host captures after the work the stop lets finish.
     */
    stopped(stopped: PlayerSession): void {
      if (retired || state.kind !== "none") return;
      const bridge = stopped.connection;
      const settled = bridge.read(stopped, "captureRecording").then(
        (reply) => settle(bridge, reply),
        () => settle(bridge, null),
      );
      state = { kind: "pending", settled };
    },
    /**
     * The recording a debug export selects, once a capture under way settled: the failure's ticket; `none` when it
     * settled unavailable, which never means the recorder's later recording; `current` when no Playroom error captured.
     */
    async selection(): Promise<
      "current" | "none" | { readonly bridge: PlayerBridge; readonly ticket: string }
    > {
      if (state.kind === "pending") await state.settled;
      // The settlement replaced the state; `state` is read again here.
      const settled: FailureState = state;
      if (settled.kind === "captured") return settled;
      return settled.kind === "unavailable" ? "none" : "current";
    },
    /** Retires the activation's failure recording for good, at the next activation or the Playroom's disposal. */
    retire(): void {
      retired = true;
      if (state.kind === "captured")
        void state.bridge.releaseRecording(state.ticket).catch(() => {});
      state = NONE;
    },
  };
}
