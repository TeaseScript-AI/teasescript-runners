import { onScopeDispose, watch } from "vue";
import {
  activePlayerRuntimeInteraction,
  playerShownInteraction,
  type PlayerSession,
} from "../../../runtime/runtime-view.js";

type Publication = Pick<PlayerSession, "state" | "events" | "revision" | "lineage">;

/** Whether an event shows the player a new or changed message of the Tease. The Stage is read from the state. */
const SHOWS_MESSAGE = {
  say: true,
  messageUpdated: true,
  messageRemoved: true,
  playerTranscript: false,
  permanentButtonPressed: false,
  actionRequested: false,
  actionCompleted: false,
  scriptStorageEdited: false,
  developerWarning: false,
  runtimeFailure: false,
  exit: false,
} as const satisfies Record<Publication["events"][number]["kind"], boolean>;

/**
 * Whether `now` shows the player something that `then`, an earlier publication of its session, did not: a new or changed
 * message, or another picture or video.
 */
function showsNews(then: Publication, now: Publication): boolean {
  const [from, to] = [then.state.stage, now.state.stage];
  if (from.image !== to.image || from.videoMediaId !== to.videoMediaId) return true;
  const { events } = now;
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const { kind, sequence } = events[index]!;
    if (sequence < then.state.nextEventSequence) return false;
    if (SHOWS_MESSAGE[kind]) return true;
  }
  return false;
}

/**
 * One input's wait for the engine to take it, asked again after each publication in which the engine refused it: `true`
 * once its question can be answered, `false` once the input counts no more.
 */
export type QuestionTurn = () => boolean | Promise<boolean>;

/**
 * Keeps the player's input for the question it was made for until that can be answered (#8513). While a block of the
 * script only waits unseen, the question stays in view (`playerShownInteraction`), but the engine takes no answer
 * (V30 §27, "The interrupted action is inert while the block runs"). The input waits in the page alone: no save has it.
 */
export function useQuestionTurn(host: {
  /** The shown session. */
  readonly session: () => Publication | null;
  /** The session's activation token (`usePlayerSession`'s `epoch`), a reader; what moves it also changes the session. */
  readonly epoch: () => number;
  /** Whether Debug's rewind holds the session: a hold that begins or ends meanwhile ends the wait. */
  readonly held: () => boolean;
}) {
  const waiting = new Set<() => void>();
  let disposed = false;
  const wake = () => {
    for (const look of waiting) look();
  };
  watch([host.session, host.held], wake);
  onScopeDispose(() => {
    disposed = true;
    wake();
  });

  /**
   * Begins the turn of an input for the question `actionId`, made now. It ends where that question leaves the view, and,
   * unless `pastNews`, where the Tease shows something new first: the player had not seen that when they answered.
   */
  return function begin(actionId: number, pastNews: boolean): QuestionTurn {
    const begun = host.session();
    const [epoch, held] = [host.epoch(), host.held()];
    let tried = -1;
    /** `null` while the question stays in view and cannot be answered, or not later than when it was last tried. */
    function offered(): boolean | null {
      const session = host.session();
      if (
        disposed ||
        begun === null ||
        session?.lineage !== begun.lineage ||
        host.epoch() !== epoch ||
        host.held() !== held ||
        playerShownInteraction(session.state)?.actionId !== actionId ||
        (!pastNews && showsNews(begun, session))
      )
        return false;
      if (activePlayerRuntimeInteraction(session.state) === null || session.revision <= tried)
        return null;
      tried = session.revision;
      return true;
    }
    return () =>
      offered() ??
      new Promise((resolve) => {
        const look = () => {
          const now = offered();
          if (now === null) return;
          waiting.delete(look);
          resolve(now);
        };
        waiting.add(look);
      });
  };
}
