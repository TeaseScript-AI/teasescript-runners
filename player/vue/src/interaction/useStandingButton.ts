import { computed, nextTick, ref, shallowRef, watch } from "vue";
import { followQuestionRuns, type QuestionRun } from "../../../runtime/question-run.js";
import type { PlayerSession } from "../../../runtime/runtime-view.js";

/** A press on the button itself, or Space for the preselected one. */
type PressInput = "button" | "preselectedKey";

/** A press of the button of `run`, which no publication up to `revision` can take. */
interface Press {
  readonly run: number;
  readonly input: PressInput;
  readonly revision: number;
  readonly epoch: number;
}

/**
 * Keeps a `showButton` standing whose own time runs out and that the script shows again at once, as at each beat of a
 * metronome (docs/ui/playroom-ui/ANSWER-AND-USE-DIALOGS.md, #8027): the button of one `QuestionRun`. A press that finds
 * its time just run out goes to its next beat, never to a question of another run.
 */
export function useStandingButton(host: {
  readonly session: () => Pick<PlayerSession, "state" | "events" | "revision" | "lineage"> | null;
  /** The session's place in the Playroom: another count is another session, also of the same store. */
  readonly reset: () => number;
  /** Whether Debug's rewind holds the session: a press from before or during it answers nothing after it. */
  readonly held: () => boolean;
  /** The session's activation token (`usePlayerSession`'s `epoch`). */
  readonly epoch: () => number;
  /** What else makes the shown interaction appear anew. */
  readonly resumes: () => number;
  /** Presses the `showButton` shown now, with what the player used. */
  readonly press: (input: PressInput) => void;
}) {
  const follow = followQuestionRuns();
  const run = shallowRef<QuestionRun | null>(null);
  /** When the presented interaction appeared: a press that began earlier does not answer it. */
  const presentedAt = ref(0);
  const controlsKey = ref(0);
  /** The press whose answer is under way, or that was answered last. */
  const sent = shallowRef<Press | null>(null);
  /** The one press that waits for the button's next beat. */
  let owed: Press | null = null;
  /** What the player last pressed with, which a press for the next beat keeps. */
  let used: PressInput = "button";

  const pressNow = (): Press | null =>
    run.value && {
      run: run.value.id,
      input: used,
      revision: host.session()?.revision ?? 0,
      epoch: host.epoch(),
    };
  /** Whether the button of `press` still stands there. */
  const stands = (press: Press) => press.run === run.value?.id && press.epoch === host.epoch();
  /** Gives the press that waits to its button, once a later publication offers that; one whose button is gone ends. */
  function deliver() {
    if (owed === null) return;
    if (!stands(owed)) owed = null;
    else if (!run.value!.between && host.session()!.revision > owed.revision) {
      const { input } = owed;
      owed = null;
      press(input);
    }
  }
  /** Presses the button that stands there: at once, or between two beats once the next one is on offer. */
  function press(input: PressInput) {
    used = input;
    if (run.value?.between) owed = pressNow();
    else host.press(input);
  }

  watch(
    [host.session, () => host.session()?.lineage, host.reset, host.held, host.resumes] as const,
    ([session, lineage, reset, held, resumes], [, oldLineage, oldReset, oldHeld, oldResumes]) => {
      const anew = lineage !== oldLineage || reset !== oldReset || held !== oldHeld;
      const before = run.value;
      const shown = session && follow(session, anew);
      run.value = shown;
      // A block can end the run and leave its question in view, as where it starts a video: the same controls stay.
      const stays =
        shown?.id === before?.id ||
        (!anew && shown !== null && shown.actionId === before?.actionId);
      if (!stays) controlsKey.value = shown?.id ?? 0;
      if (!stays || resumes !== oldResumes) presentedAt.value = performance.now();
      if (owed !== null) void nextTick(deliver);
    },
    { immediate: true },
  );

  return {
    presentedAt,
    /** The key of the interaction's controls: a button that stays, or a question that stays in view, keeps it. */
    controlsKey,
    /** Whether the button stands between two beats, when no interaction shows. */
    between: computed(
      () => run.value?.between === true && !(sent.value !== null && stands(sent.value)),
    ),
    press,
    /** An answer to what is shown is under way: its controls are gone. */
    answering() {
      sent.value = pressNow();
      owed = null;
    },
    /** The answer was refused, so its button stands there again; a press that came too `late` goes to its next beat. */
    refused(late: boolean) {
      if (late) owed = sent.value;
      sent.value = null;
      if (owed !== null) void nextTick(deliver);
    },
  };
}
