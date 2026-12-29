import { computed } from "vue";
import { tryOnScopeDispose } from "@vueuse/core";
import { transcriptAfter } from "../../../../debug/debug-history.js";
import { answerRenderKey } from "../../../../runtime/runtime-view.js";
import type { PlayerSessionHost } from "../../session/usePlayerSession";

/**
 * Debug's rewind (DEBUGGER.md "Rewind") while the Debug features run: its points with the answers each got, the hold's
 * phase and position, and Back, Forward and Return. The Playroom's rewind owner (`rewindOwner.ts`), which outlives this
 * scope, decides them; the scope's end is Debug off, which returns first, or the Playroom's disposal (`endWithPlayer`).
 */
export function useDebugRewind(player: PlayerSessionHost) {
  const { owner } = player.rewind;
  // Set when the Playroom itself unmounts, which ends the rewind as its disposal, not as Debug off.
  let withPlayer = false;
  // Set when Debug off was told while a hold stood (`endWithDebugOff`): the scope's later end tells nothing more.
  let told = false;
  owner.debugOn();
  tryOnScopeDispose(() => {
    if (told) return;
    if (withPlayer) owner.disposal();
    else owner.debugOff();
  });

  return {
    /** The points, each with the row of the answer the live session gave it, and the point shown, while one is. */
    state: computed(() => {
      // The rows of the live session's answers, by the interaction they answer: one pass over its transcript. A point's
      // state shows the same rows for the answers before it.
      const live = owner.pinned.value ?? player.session.value;
      const answers = new Map<string, { readonly rowId: string }>();
      for (const entry of live?.transcriptEntries ?? [])
        if (entry.kind === "message" && entry.renderKey !== undefined)
          answers.set(entry.renderKey, { rowId: entry.id });
      const position = owner.phase.value === "reviewing" ? owner.position.value : null;
      return {
        points: owner.points.value.map((point, id) => ({
          id,
          response: answers.get(answerRenderKey(point.actionId)) ?? null,
        })),
        /** The point shown: how many points come before it, and whether one comes after. */
        inspection:
          position === null
            ? null
            : { points: position.point - 1, canForward: position.point < position.of },
      };
    }),
    /** While the hold stands: loading a point, or reviewing one; else `null`. */
    phase: owner.phase,
    /** The point shown or sought, 1-based, and how many there are. */
    position: owner.position,
    /**
     * The grey future: the live session's messages the state shown has not reached, or `null`. It stays while the next
     * point loads, so a refused Forward leaves the point as it was.
     */
    future: computed(() => {
      const pinned = owner.pinned.value;
      const shown = player.session.value;
      return owner.phase.value === null || pinned === null || shown === null
        ? null
        : transcriptAfter(shown.events, pinned.events);
    }),
    /** Whether a seek runs now, or the hold's release waits. */
    busy: owner.busy,
    /** Whether the hold's release began and waits: Back to live shows its progress. */
    releasing: owner.releasing,
    /** The last refusal, or `null`: cleared when another Back begins. */
    problem: owner.problem,
    /** Goes back to the point at index `point`. */
    back: (point: number) => owner.back(point),
    /** Goes to the point after the one shown. */
    forward: () => owner.forward(),
    /** Shows the live session again, as it was: also while a point loads, which cancels it. */
    returnToLive: () => owner.returnToLive(),
    /** Marks the coming end of these features as the Playroom's unmount; `usePlayerDebug` calls it as it unmounts. */
    endWithPlayer: () => {
      withPlayer = true;
    },
    /** Debug off while a hold stands: its release begins now; these features end once it committed. */
    endWithDebugOff: () => {
      told = true;
      owner.debugOff();
    },
  };
}

export type DebugRewind = ReturnType<typeof useDebugRewind>;
