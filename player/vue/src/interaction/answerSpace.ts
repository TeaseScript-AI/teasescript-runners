interface AnswerSpaceState {
  readonly pacing: boolean;
  readonly preselected: boolean;
  readonly inertSpace: boolean;
  /** When the waiting interaction appeared, as a `performance.now()` time. */
  readonly presentedAt: number;
  readonly pacedAt: number;
}

/**
 * What Space does in the empty answer field and on the conversation (docs/ui/playroom-ui/ANSWER-AND-USE-DIALOGS.md, "Input growth,
 * focus, and keyboard behavior"): it skips the message, activates the preselected button, does nothing, or, with
 * `null`, leaves the key to the composer. Activating takes a fresh press, one that began after the interaction
 * appeared and is no held key's repeat; with `freshOnly`, so does skipping.
 */
export function answerSpace(
  state: AnswerSpaceState,
  press: Pick<KeyboardEvent, "repeat" | "timeStamp">,
  freshOnly: boolean,
): "skip" | "activate" | "inert" | null {
  const freshAfter = (time: number) => !press.repeat && press.timeStamp >= time;
  if (state.pacing) return !freshOnly || freshAfter(state.pacedAt) ? "skip" : "inert";
  if (state.preselected) return freshAfter(state.presentedAt) ? "activate" : "inert";
  return state.inertSpace ? "inert" : null;
}
