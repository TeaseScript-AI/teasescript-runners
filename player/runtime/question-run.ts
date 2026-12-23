import type { PlayerEvent } from "./runtime-adapter.js";
import {
  activePlayerRuntimeInteraction,
  type PlayerInteraction,
  type PlayerSessionView,
} from "./runtime-view.js";

/**
 * A question as the player sees it: one interaction, or a `showButton` whose own time runs out with each time the
 * script shows it again at once, as at each beat of a metronome (docs/ui/playroom-ui/ANSWER-AND-USE-DIALOGS.md, #8027).
 */
export interface QuestionRun {
  /** Another run has another number, also where the same interaction begins it. */
  readonly id: number;
  /** Whether its interaction can be answered now, not between two beats or while a block interrupts it. */
  readonly live: boolean;
}

/** An interaction as its request asks it. */
interface Question {
  readonly actionId: number;
  /** The text of its `showButton`; `null` for another interaction. */
  readonly label: string | null;
  /** The sequence of the event that asked it. */
  readonly askedAt: number;
}

/** A run's number and its last question. */
type Run = Pick<QuestionRun, "id"> & Question;

const questionOf = ({ actionId, ui, requestEventSequence }: PlayerInteraction): Question => ({
  actionId,
  label: ui.kind === "button" ? ui.buttonLabel : null,
  askedAt: requestEventSequence,
});

/**
 * Whether a button stays while the script does `action`, or waits for it without the player seeing that: a sound's start
 * and a save. A new kind fails the type check until it is put here, and one unknown at run time ends the button.
 */
function staysDuring(action: Extract<PlayerEvent, { kind: "actionRequested" }>["action"]): boolean {
  switch (action.kind) {
    case "timer":
    case "permanentButton":
    case "storageWrite":
      return true;
    case "media":
      return action.media.media !== "video";
    case "mediaPlayback":
      return action.until === "loaded";
    case "interaction":
    case "delay":
    case "chatPacingGate":
    case "capture":
    case "fileStore":
    case "lock":
      return false;
  }
}

/** Whether a button can stay past `event`, which asks no question; new kinds as in `staysDuring`. */
function staysPast(event: PlayerEvent): boolean {
  switch (event.kind) {
    case "say":
    case "messageUpdated":
    case "messageRemoved":
    case "permanentButtonPressed":
    case "developerWarning":
    case "scriptStorageEdited":
      return true;
    case "actionRequested":
      return staysDuring(event.action);
    case "actionCompleted":
      return (
        event.settlement.actionKind !== "interaction" ||
        event.settlement.settlementKind === "timedOut"
      );
    case "playerTranscript":
    case "exit":
    case "runtimeFailure":
      return false;
  }
}

/**
 * Whether `next` reads as `left` does but for its numbers, as on a button that counts. One without a letter is another
 * text: a number alone can be what the player waits for.
 */
function onlyCounts(left: string, next: string): boolean {
  const uncounted = (text: string) => text.replace(/\d+/gu, "0");
  return /\p{L}/u.test(next) && uncounted(next) === uncounted(left);
}

/**
 * Whether `next`, which the event at `index` asks, can be the next beat of the button `left`: that one's own time ran
 * out, and it reads the same, or only counts and nothing was said since it was asked. The events from the one request to
 * the other prove it, also those from before the page showed anything; where one is missing, it is another question.
 * That the same statement asks both, the engine's count tells.
 */
function isNextBeat(
  left: Question,
  next: Question,
  events: readonly PlayerEvent[],
  index: number,
): boolean {
  if (left.label === null || next.label === null) return false;
  const same = next.label === left.label;
  if (!same && !onlyCounts(left.label, next.label)) return false;
  let ranOut = false;
  for (let sequence = next.askedAt - 1; sequence > left.askedAt; sequence -= 1) {
    const event = events[index - (next.askedAt - sequence)];
    if (event?.sequence !== sequence) return false;
    if (event.kind === "say" && !same) return false;
    if (event.kind === "actionCompleted" && event.settlement.actionId === left.actionId)
      ranOut = event.settlement.settlementKind === "timedOut";
  }
  return ranOut;
}

/** `run` after the event at `index`: with its next beat, or `null` where that event ends it. */
function after(run: Run, events: readonly PlayerEvent[], index: number): Run | null {
  const event = events[index]!;
  if (event.kind !== "actionRequested" || event.action.kind !== "interaction")
    return staysPast(event) ? run : null;
  const next = questionOf(event.action);
  return isNextBeat(run, next, events, index) ? { id: run.id, ...next } : null;
}

/**
 * Follows one session's publications: each call gives the run `session` shows, or `null`. A run goes on only where the
 * engine counted no break of the flow (`FlowBreaks`) and every event since the last publication lets it, so a press
 * goes on alike whether publications come one by one or together. `anew` starts over with the shown interaction, as for
 * another session.
 */
export function followQuestionRuns(): (
  session: Pick<PlayerSessionView, "state" | "events">,
  anew: boolean,
) => QuestionRun | null {
  let run: Run | null = null;
  let runs = 0;
  /** The last publication's end of the events, and how often the flow had broken by then. */
  let next = 0;
  let breaks = 0;

  return ({ state, events }, anew) => {
    if (anew || state.flowBreaks !== breaks) run = null;
    if (run !== null) {
      let index = events.length;
      while (index > 0 && events[index - 1]!.sequence >= next) index -= 1;
      // The publications share their list of events, so a later one's can be in it.
      for (; run !== null && next < state.nextEventSequence; index += 1, next += 1)
        run = events[index]?.sequence === next ? after(run, events, index) : null;
    }
    next = state.nextEventSequence;
    breaks = state.flowBreaks;
    const shown = activePlayerRuntimeInteraction(state);
    if (shown !== null) {
      if (shown.actionId !== run?.actionId) run = { id: (runs += 1), ...questionOf(shown) };
    } else if (
      run?.label === null ||
      state.status !== "waiting" ||
      state.foregroundAction === null ||
      !staysDuring(state.foregroundAction)
    )
      run = null;
    return run && { id: run.id, live: shown !== null };
  };
}
