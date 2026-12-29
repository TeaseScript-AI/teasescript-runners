import { shallowRef, watch, type Ref } from "vue";
import type { PlayerDebugCall, PlayerSession } from "../../../runtime/runtime-view.js";
import type { RuntimeFailureSnapshot } from "../../../../src/index.js";

/** What the stop dialog tells of a failure that its session's state holds while it shows. */
export interface StopFacts {
  readonly failure: RuntimeFailureSnapshot;
  readonly calls: readonly PlayerDebugCall[];
}

/**
 * The fault of ours whose session the player left with Exit, so that the bell's Details still opens its report: until a
 * session shows again, or the Playroom's own error stops the page and has its own dialog.
 */
export function useLeftFault(
  session: Readonly<Ref<PlayerSession | null>>,
  hostError: Readonly<Ref<string | null>>,
) {
  const left = shallowRef<StopFacts | null>(null);
  watch(
    [session, hostError],
    ([shown, error], [before]) => {
      if ((shown !== null && before === null) || error !== null) left.value = null;
    },
    { flush: "sync" },
  );
  return left;
}
