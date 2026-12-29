import type { PlayerEvent } from "../runtime/runtime-adapter.js";
import type {
  PlayerSpeakerPresentation,
  PlayerTranscriptEntryPresentation,
} from "../presentation/model.js";
import { playerRuntimeTranscript } from "../runtime/runtime-view.js";

/**
 * The grey future of Debug's rewind (DEBUGGER.md "Rewind"): the messages of `future`'s events that `shown`'s have not
 * reached, with the speakers they name; `shown`'s events are the first of `future`'s. Each entry is marked `future` and
 * keyed apart from the session's own, which may reuse its sequence.
 */
export function transcriptAfter(
  shown: readonly PlayerEvent[],
  future: readonly PlayerEvent[],
): {
  readonly entries: readonly PlayerTranscriptEntryPresentation[];
  readonly speakers: Readonly<Record<string, PlayerSpeakerPresentation>>;
} {
  const reached = playerRuntimeTranscript(shown).entries.length;
  const later = playerRuntimeTranscript(future);
  return {
    entries: later.entries
      .slice(reached)
      .map((entry) =>
        Object.freeze(
          entry.kind === "message"
            ? { ...entry, id: `future-${entry.id}`, future: true as const }
            : { ...entry, id: `future-${entry.id}` },
        ),
      ),
    speakers: later.speakers,
  };
}
