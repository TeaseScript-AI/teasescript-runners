/**
 * The keys of the Playroom's keyboard shortcuts in the empty composer and on the conversation
 * (docs/ui/playroom-ui/ANSWER-AND-USE-DIALOGS.md, "Input growth, focus, and keyboard
 * behavior"). Each is a `KeyboardEvent.key` and its `aria-keyshortcuts` name. Both are Space, one key whose meaning
 * there `answerSpace` decides.
 */
export const playerKeys = Object.freeze({
  /** Settles a skippable pacing gate. */
  skipPacing: Object.freeze({ key: " ", name: "Space" }),
  /** Activates the preselected button: a `showButton`, or the button that `prefill:` preselects. */
  preselectedButton: Object.freeze({ key: " ", name: "Space" }),
});
