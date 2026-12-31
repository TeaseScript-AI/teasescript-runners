import { shallowRef, watch, type Ref } from "vue";
import type { PlayerDebugCall, PlayerSession } from "../../../runtime/runtime-view.js";
import type { RuntimeFailureSnapshot } from "../../../../src/index.js";

/** What the stop dialog and its report tell of a failed session, all as it was at the stop: a new release has others. */
export interface StopFacts {
  readonly failure: RuntimeFailureSnapshot;
  /** The calls the error happened in, innermost first. */
  readonly calls: readonly PlayerDebugCall[];
  /** The Tease's title, or its package's name where it has none. */
  readonly tease: string;
  /** Asks for the source text of the failing file; `null` where the host has none or gave no answer. */
  readonly source: () => Promise<string | null>;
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
