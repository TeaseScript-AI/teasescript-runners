import { useIntervalFn } from "@vueuse/core";
import { watch, type Ref } from "vue";
import {
  playerRuntimeDeadlines,
  playerRuntimeWaits,
  type PlayerSession,
} from "../../../../runtime/runtime-view.js";

/**
 * The moments besides a newly presented interaction at which the session's save is renewed (ADR 0027 decision 1):
 * after an answer, when a long wait or a sound begins, at intervals while time runs or once the session changed, and
 * when an error of the Playroom stopped it.
 */
export type KeepMoment = "answer" | "wait" | "sound" | "interval" | "change" | "stop";

/** The interval, and the length from which a wait counts as long: the owner's figure (#5955). */
const KEEP_INTERVAL_MS = 5_000;

interface KeepMomentsHost {
  readonly session: Readonly<Ref<PlayerSession | null>>;
  readonly inspecting: Readonly<Ref<boolean>>;
  /** Whether the session runs or waits. */
  readonly live: Readonly<Ref<boolean>>;
  /** Whether the scene clock holds: an inspected state, a stop, a draw or a statement stop. */
  readonly held: Readonly<Ref<boolean>>;
  /** Whether an error of the Playroom stopped the session, whose last publication shows. */
  readonly errorStopped: Readonly<Ref<boolean>>;
  /** Keeps the shown session for `moment`. */
  readonly keep: (moment: KeepMoment) => void;
}

/** The long waits and the sounds that play, each by its action or media instance. */
function timedOf(current: PlayerSession) {
  return {
    longWaits: new Set(
      playerRuntimeWaits(current.state)
        .filter((wait) => wait.lengthMs >= KEEP_INTERVAL_MS)
        .map((wait) => wait.actionId),
    ),
    // A sound plays once it loaded: a save before then would hold it unloaded, at no position.
    sounds: new Set(
      current.state.media
        .filter((media) => media.loaded && media.state === "running")
        .map((media) => media.mediaId),
    ),
  };
}

/**
 * Renews the shown session's save at the time-driven moments: a long wait or a sound that begins, and an interval until
 * the session ends, the page shown or not. Where no time runs, as while a sound loads or a question stands, the
 * interval keeps only a session that changed since; it runs on while the clock holds, and keeps nothing then.
 * `answered` is the answer's moment.
 */
export function useKeepMoments({
  session,
  inspecting,
  live,
  held,
  errorStopped,
  keep,
}: KeepMomentsHost) {
  let seen: {
    lineage: PlayerSession["lineage"] | null;
    longWaits: Set<number>;
    sounds: Set<number>;
  } = { lineage: null, longWaits: new Set(), sounds: new Set() };
  watch(session, (current) => {
    if (current === null || inspecting.value) return;
    const timed = timedOf(current);
    // A session shown anew (Start, Continue) is kept as it shows, its waits and sounds included.
    const same = current.lineage === seen.lineage;
    const sound = same && [...timed.sounds].some((id) => !seen.sounds.has(id));
    const wait = same && [...timed.longWaits].some((id) => !seen.longWaits.has(id));
    seen = { lineage: current.lineage, ...timed };
    if (sound || wait) keep(sound ? "sound" : "wait");
  });
  const timeRuns = ({ state }: PlayerSession) =>
    playerRuntimeDeadlines(state).length > 0 ||
    state.media.some((media) => media.loaded && media.state === "running");
  const interval = useIntervalFn(
    () => {
      if (session.value === null || held.value) return;
      keep(timeRuns(session.value) ? "interval" : "change");
    },
    KEEP_INTERVAL_MS,
    { immediate: false },
  );
  watch(live, (now) => (now ? interval.resume() : interval.pause()), { immediate: true });
  watch(errorStopped, (now) => {
    if (now) keep("stop");
  });
  return {
    /** The player's answer was admitted: its save follows. */
    answered: () => keep("answer"),
  };
}
