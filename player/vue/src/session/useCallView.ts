import { watch, type Ref } from "vue";
import { tryOnScopeDispose } from "@vueuse/core";
import { type PlayerSession } from "../../../runtime/runtime-view.js";
import { bridgeOf, endsQuietly, refusalCode } from "../../../runtime/player-bridge.js";
import type { Origin } from "./activation/useActivationRun.js";

/*
 * Debug's call view (the view projection), moved from `usePlayerSession` unchanged: who asks for the shown session's
 * active calls, and the requests that follow the shown lineage while anyone does.
 */

/** What the call view needs from the Playroom's session composable. */
interface CallViewHost {
  readonly session: Readonly<Ref<PlayerSession | null>>;
  readonly stopped: Readonly<Ref<boolean>>;
  readonly isDisposed: () => boolean;
  readonly publishOwned: (next: PlayerSession) => PlayerSession | null;
  /** The activation live now, which a call view request's failure stops. */
  readonly currentOrigin: () => Origin;
  /** The activation error-stop sink. */
  readonly reportActivationError: (origin: Origin, error: unknown) => void;
  /**
   * The lineage of the live session Debug's rewind holds, or `null`; reactive. Its call view stays as it is until the
   * hold ends, and a demand that begins meanwhile is asked for then.
   */
  readonly held: () => PlayerSession["lineage"] | null;
}

export function useCallView({
  session,
  stopped,
  isDisposed,
  publishOwned,
  currentOrigin,
  reportActivationError,
  held,
}: CallViewHost) {
  // The call view (the view projection): Debug's Now view and the error dialog read the active calls, which only
  // publications of a session whose calls are viewed carry. While any demand stands, the shown session's calls are
  // viewed; the view moves with the shown lineage, as Debug's rewind and Return move it, and ends with the last demand.
  // A stopped session needs no request: its stop's acknowledgement froze it with its call view.
  let callDemands = 0;
  let callViewed: PlayerSession | null = null;
  // The held live session whose call view stays on while another shows (#3040 ruling 83880: its intent is kept).
  let kept: PlayerSession | null = null;
  function viewCalls(target: PlayerSession, on: boolean) {
    // Its origin is the activation live as it is asked: a captured-origin report (`reportActivationError`).
    const origin = currentOrigin();
    void bridgeOf(target)
      .viewCalls(target, on)
      .then(
        (merged) => {
          if (merged !== null) publishOwned(merged);
        },
        (error) => {
          // A stopped or released session, or a lost Worker, takes no call view: the stop or the loss reports itself, and
          // nothing ends further.
          if (endsQuietly(error) || refusalCode(error) === "session") return;
          if (!isDisposed() && !stopped.value && session.value?.lineage === target.lineage)
            reportActivationError(origin, error);
        },
      );
  }
  function followCallView() {
    const shown = isDisposed() || stopped.value || callDemands === 0 ? null : session.value;
    if (kept !== null && kept.lineage !== held() && kept.lineage !== shown?.lineage) {
      if (!stopped.value) viewCalls(kept, false);
      kept = null;
    }
    if (callViewed !== null && callViewed.lineage !== shown?.lineage) {
      if (callViewed.lineage === held()) kept = callViewed;
      else if (!stopped.value) viewCalls(callViewed, false);
      callViewed = null;
    }
    if (shown !== null && callViewed === null) {
      if (kept?.lineage === shown.lineage) {
        callViewed = shown;
        kept = null;
      } else if (shown.lineage !== held()) {
        callViewed = shown;
        viewCalls(shown, true);
      }
    }
  }
  watch([() => session.value?.lineage, stopped, held], followCallView);
  tryOnScopeDispose(() => {
    callDemands = 0;
    followCallView();
  });
  /** Asks for the shown session's call view until `release`, which only the first call of does anything. */
  function demandCallView(): { release(): void } {
    callDemands += 1;
    followCallView();
    let released = false;
    return {
      release() {
        if (released) return;
        released = true;
        callDemands -= 1;
        followCallView();
      },
    };
  }
  return { demandCallView };
}
