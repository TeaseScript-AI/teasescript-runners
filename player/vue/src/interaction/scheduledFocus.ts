/**
 * Marks where the focus is now, for a focus the Playroom schedules a tick or two on: into the composer, or back to a
 * form field's button. The returned check holds while the focus has not gone to another control since: it is still
 * where it was, on nothing, or in a composer field. A focus whose check fails is dropped, so a scheduled focus never
 * takes the focus from a control that took it meanwhile, such as a form field's button after its commit, or a dialog.
 */
export function focusMark(): () => boolean {
  const from = document.activeElement;
  return () => {
    const now = document.activeElement;
    return (
      now === from ||
      now === null ||
      now === document.body ||
      (now instanceof Element && now.matches("[data-composer-input]"))
    );
  };
}

/**
 * Marks the control that has the focus now. The returned check holds once that control left the page and took the focus
 * with it: not where the player left the focus on nothing or on selected text, nor where something else has it since.
 */
export function releasedFocusMark(): () => boolean {
  const from = document.activeElement;
  return () =>
    from !== null &&
    !from.isConnected &&
    (document.activeElement === null || document.activeElement === document.body);
}
