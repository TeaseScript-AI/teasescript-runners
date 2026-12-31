import { watch, type Ref } from "vue";
import type { HostedStores } from "../../../persistence/player-data/frame-stores.js";
import type { ScriptFailure } from "../start-and-end/ScriptProblems.vue";
import type { PlayerSessionHost } from "../session/usePlayerSession";

/**
 * A hosted room's way back to its parent's hallway (#5853): the end and stop dialogs' Exit asks the parent, which hides
 * the room at once (92775 on #5853) and removes it after its last keep (150999 on #7789).
 */
export interface RoomExit {
  exit(): void;
}

/**
 * The room's side of the hallway's entry and return (docs/DATA-AND-API.md "The parent's port"): it prepares what the
 * player chose in the hallway and says so, and begins it only at the parent's acceptance.
 */
export function hostedRoom(
  stores: Pick<HostedStores, "entry" | "exit" | "room">,
  player: Pick<
    PlayerSessionHost,
    "activation" | "boundRead" | "activate" | "startAnew" | "leaveRoom"
  >,
  failure: Readonly<Ref<ScriptFailure | null>>,
): RoomExit {
  // Ready once the room read the selection its choice was offered at and can do what the player chose there (91351 on
  // #5853, clauses 1 and 2): Start and Restart begin anew, whatever is kept; Continue needs that session. The selection
  // moved: changed. The kept record refused by its reader at Continue: refused. The read refused, or anything else that
  // keeps the room from what was chosen, as a build that did not load or a save that did not restore: failed.
  const decided = watch(
    () => [player.activation.value, player.boundRead.value, failure.value] as const,
    ([activation, bound, failed]) => {
      const read = bound === "refused" && stores.entry !== "continue" ? null : bound;
      if (activation === null && read === null && failed === null) return;
      decided();
      stores.room.prepared(
        read === "changed"
          ? "changed"
          : failed !== null
            ? "failed"
            : (read ??
              (stores.entry !== "continue" || activation === "continue" ? "ready" : "failed")),
      );
    },
  );
  stores.room.onBegin(() => {
    if (stores.entry !== "continue") player.startAnew();
    void player.activate();
  });
  stores.room.onLeave(() => player.leaveRoom());
  return { exit: () => stores.exit() };
}
