import { nextTick, ref, watch, type Ref } from "vue";
import { tryOnScopeDispose, useEventListener } from "@vueuse/core";
import { MessageUpdateAnnouncer } from "../../../presentation/message-update-announcer.js";
import type { PlayerTranscriptEntryPresentation } from "../../../presentation/model.js";
import { newSince, type ReadMark } from "../../../runtime/new-rows.js";
import type { PlayerSession } from "../../../runtime/runtime-view.js";
import { nameOf, sameGroup } from "./transcriptPresentation";

/**
 * How long nothing is announced after a key, an edit or the return to a hidden page: at each a screen reader falls
 * silent or says where the player is, and drops what waits. Orca lost what came at the return itself.
 */
const QUIET_MS = 1_500;

/** What was read of one game: how far, and the visible text of each script message as the player last saw it, by row. */
interface GameRead {
  mark: ReadMark | undefined;
  readonly seen: Map<number, string>;
}

/** The visible text of a script's message, also one of `player`; `null` for an answer, or once it was removed. */
function scriptText(entry: PlayerTranscriptEntryPresentation): string | null {
  return entry.kind === "message" && entry.contentSequence !== undefined && entry.removed !== true
    ? entry.text
    : null;
}

/**
 * The text of the Playroom's status region for the messages that live play brings, changes and removes
 * (docs/ui/playroom-ui/READ-AND-SCROLL-THE-CONVERSATION.md "Message presentation and provenance"). A game shown for the
 * first time speaks nothing of its history, and one that Debug's rewind returns to only what it had not shown yet.
 */
export function useMessageUpdateAnnouncements(player: {
  readonly session: Readonly<Ref<PlayerSession | null>>;
  readonly rooms: { readonly current: Readonly<Ref<"normal" | "debug">> };
}): Readonly<Ref<string>> {
  const text = ref("");
  // A region that already holds a text says nothing when it gets the same one: it empties first, and takes the text at
  // the next tick unless another announcement or a reset came in between, which this counts.
  let spoken = 0;
  const announcer = new MessageUpdateAnnouncer({
    now: () => Date.now(),
    schedule: (callback, delayMs) => {
      const timeout = setTimeout(callback, delayMs);
      return () => clearTimeout(timeout);
    },
    announce: (message) => {
      const turn = ++spoken;
      text.value = "";
      void nextTick(() => {
        if (turn === spoken) text.value = message;
      });
    },
    sameGroup: (heard, row) => sameGroup(player.session.value?.transcriptEntries ?? [], heard, row),
  });
  const games = new WeakMap<PlayerSession["lineage"], GameRead>();
  let shown: PlayerSession["lineage"] | null = null;

  function read(session: PlayerSession): GameRead {
    const known = games.get(session.lineage);
    if (known !== undefined) return known;
    const game: GameRead = { mark: undefined, seen: new Map() };
    session.transcriptEntries.forEach((entry, row) => {
      const visible = scriptText(entry);
      if (visible !== null) game.seen.set(row, visible);
    });
    games.set(session.lineage, game);
    return game;
  }

  function silence() {
    announcer.reset();
    spoken += 1;
    text.value = "";
  }

  watch(
    player.session,
    (session) => {
      if (session === null || session.lineage !== shown) {
        silence();
        shown = session?.lineage ?? null;
      }
      if (session === null) return;
      const game = read(session);
      const { rows, mark } = newSince(session, game.mark);
      game.mark = mark;
      for (const { row, added } of rows) {
        const entry = session.transcriptEntries[row]!;
        const speaker = nameOf(session.speakers, entry);
        const visible = scriptText(entry);
        const before = game.seen.get(row);
        if (visible === null) game.seen.delete(row);
        else game.seen.set(row, visible);
        if (added) {
          if (visible !== null) announcer.add(row, speaker, visible);
        } else if (before !== undefined) announcer.update(row, speaker, before, visible);
      }
    },
    { immediate: true, flush: "sync" },
  );
  // The debug room goes on with the normal room's session: what still waits was shown there.
  watch(player.rooms.current, silence, { flush: "sync" });

  // A screen reader passes over what a hidden page says.
  const hidden = () => document.visibilityState === "hidden";
  announcer.hold(hidden());
  useEventListener(document, "visibilitychange", () => {
    if (!hidden()) announcer.quietUntil(Date.now() + QUIET_MS);
    announcer.hold(hidden());
  });

  // Enter and Space answer or go on, and the reply is not to wait; where they write in a field, its edit follows.
  useEventListener(
    document,
    "keydown",
    ({ key }) =>
      announcer.quietUntil(
        key === "Enter" || key === " " ? Number.NEGATIVE_INFINITY : Date.now() + QUIET_MS,
      ),
    { capture: true },
  );
  useEventListener(document, "input", () => announcer.quietUntil(Date.now() + QUIET_MS), {
    capture: true,
  });
  tryOnScopeDispose(() => announcer.reset());
  return text;
}
